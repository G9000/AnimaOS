//! Any Discord bot endpoint, over the same fixed origin, credentials and pacing.
use super::*;
use crate::connectors::chat_apps::MAX_UPLOAD_BYTES;

/// File transfers take longer than ordinary calls.
const TRANSFER_TIMEOUT: Duration = Duration::from_secs(120);
/// Some routes have limits of several minutes, such as renaming a channel.
/// Only a wait this short may hold back the bot's other traffic.
const SHARED_WAIT_MS: u64 = 5_000;

/// Discord reads the audit reason as percent-encoded text.
fn encoded_reason(reason: &str) -> String {
    reason
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}

/// Files live on Discord's own hosts; nothing else is fetched here.
pub(super) fn media_url(url: &str) -> Result<Url, DiscordTransportError> {
    let url = Url::parse(url).map_err(|_| DiscordTransportError::InvalidInput)?;
    let known = matches!(
        url.host_str(),
        Some("cdn.discordapp.com" | "media.discordapp.net")
    );
    if url.scheme() != "https"
        || !known
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(DiscordTransportError::InvalidInput);
    }
    Ok(url)
}

async fn read_body(
    response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, DiscordTransportError> {
    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(part) = stream.next().await {
        let part = part.map_err(|_| DiscordTransportError::Transport)?;
        if bytes.len().saturating_add(part.len()) > limit {
            return Err(DiscordTransportError::ResponseTooLarge);
        }
        bytes.extend_from_slice(&part);
    }
    Ok(bytes)
}

impl DiscordClient {
    pub(super) async fn call_api(
        &self,
        token: &DiscordBotToken,
        request: &ApiRequest,
    ) -> Result<ApiReply, DiscordTransportError> {
        let changing = request.method != Method::GET;
        let key: [u8; 32] = Sha256::digest(token.expose().as_bytes()).into();
        self.pace(key).await?;
        let mut url = self.base.clone();
        url.path_segments_mut()
            .map_err(|_| DiscordTransportError::Configuration)?
            .pop_if_empty()
            .extend(&request.segments);
        let auth = Zeroizing::new(format!("Bot {}", token.expose()));
        let mut header =
            HeaderValue::from_str(&auth).map_err(|_| DiscordTransportError::InvalidInput)?;
        header.set_sensitive(true);
        let mut http = self
            .client
            .request(request.method.clone(), url)
            .header(AUTHORIZATION, header);
        if !request.query.is_empty() {
            http = http.query(&request.query);
        }
        if let Some(reason) = &request.reason {
            http = http.header("X-Audit-Log-Reason", encoded_reason(reason));
        }
        http = match &request.body {
            // Why: Discord refuses a change without a length.
            ApiBody::Empty if changing => http.body(Vec::new()),
            ApiBody::Empty => http,
            ApiBody::Json(body) => http.json(body),
            ApiBody::Form(form) => {
                let (content_type, bytes) = form.encode();
                http.header(reqwest::header::CONTENT_TYPE, content_type)
                    .timeout(TRANSFER_TIMEOUT)
                    .body(bytes)
            }
        };
        // Why: once a change was sent, a lost answer does not mean it did not happen.
        let lost = |error| {
            if changing {
                DiscordTransportError::Uncertain
            } else {
                error
            }
        };
        let response = http.send().await.map_err(|error| {
            if error.is_connect() {
                // Why: never sent, so there is nothing uncertain about it.
                DiscordTransportError::Transport
            } else {
                lost(DiscordTransportError::Transport)
            }
        })?;
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        let bytes = read_body(response, RESPONSE_LIMIT).await.map_err(lost)?;
        if status == 429 {
            #[derive(Deserialize)]
            struct Rate {
                retry_after: f64,
                #[serde(default)]
                global: bool,
            }
            let rate = serde_json::from_slice::<Rate>(&bytes).ok();
            let global = rate.as_ref().is_some_and(|rate| rate.global);
            let delay = rate
                .as_ref()
                .and_then(|rate| seconds_ms(rate.retry_after))
                .max(header_delay(&headers))
                .unwrap_or(60_000);
            if global || delay <= SHARED_WAIT_MS {
                self.defer(key, delay).await;
            }
            return Err(DiscordTransportError::RateLimited {
                retry_after_ms: delay,
                global,
            });
        }
        if status >= 500 {
            return Err(lost(DiscordTransportError::HttpStatus { status }));
        }
        let data = if bytes.is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::from_slice(&bytes)
                .unwrap_or_else(|_| String::from_utf8_lossy(&bytes).into_owned().into())
        };
        Ok(ApiReply { status, data })
    }

    pub(super) async fn read_media(
        &self,
        url: &str,
    ) -> Result<(String, Vec<u8>), DiscordTransportError> {
        let url = media_url(url)?;
        let name = url
            .path_segments()
            .and_then(|mut parts| parts.next_back())
            .filter(|name| !name.is_empty())
            .unwrap_or("file")
            .to_owned();
        // Why: no bot credentials: file links carry their own signature.
        let response = self
            .client
            .get(url)
            .timeout(TRANSFER_TIMEOUT)
            .send()
            .await
            .map_err(|_| DiscordTransportError::Transport)?;
        let status = response.status().as_u16();
        if !response.status().is_success() {
            return Err(DiscordTransportError::HttpStatus { status });
        }
        Ok((name, read_body(response, MAX_UPLOAD_BYTES).await?))
    }
}
