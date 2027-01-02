//! Any Telegram bot method, and files people send the bot.
use super::*;
use crate::connectors::chat_apps::{ApiBody, ApiReply};

/// Telegram's own ceiling for files a bot may download.
pub(crate) const MAX_DOWNLOAD_BYTES: usize = 20 * 1024 * 1024;

impl TelegramClient {
    pub(crate) async fn call(
        &self,
        token: &TelegramBotToken,
        method: &str,
        body: &ApiBody,
    ) -> Result<ApiReply, TelegramTransportError> {
        let request = self.client.post(self.endpoint(token, method)?);
        let request = match body {
            ApiBody::Empty => request.json(&EmptyRequest {}),
            ApiBody::Json(body) => request.json(body),
            ApiBody::Form(form) => {
                let (content_type, bytes) = form.encode();
                request
                    .header(reqwest::header::CONTENT_TYPE, content_type)
                    .body(bytes)
            }
        };
        let timeout = if matches!(body, ApiBody::Form(_)) {
            self.config.transfer_timeout
        } else {
            self.config.request_timeout
        };
        let response = request
            .timeout(timeout)
            .send()
            .await
            .map_err(map_reqwest_error)?;
        let status = response.status().as_u16();
        let bytes = read_body(response, self.config.max_response_bytes).await?;
        // Why: every answer has the same shape, including Telegram's refusals.
        let data =
            serde_json::from_slice(&bytes).map_err(|_| TelegramTransportError::InvalidResponse)?;
        Ok(ApiReply { status, data })
    }

    pub(crate) async fn download(
        &self,
        token: &TelegramBotToken,
        file_id: &str,
    ) -> Result<(String, Vec<u8>), TelegramTransportError> {
        #[derive(Serialize)]
        struct GetFile<'a> {
            file_id: &'a str,
        }
        #[derive(Deserialize)]
        struct File {
            #[serde(default)]
            file_size: Option<u64>,
            #[serde(default)]
            file_path: Option<String>,
        }
        let file: File = self
            .post(
                token,
                "getFile",
                &GetFile { file_id },
                self.config.request_timeout,
            )
            .await?;
        if file
            .file_size
            .is_some_and(|size| size > MAX_DOWNLOAD_BYTES as u64)
        {
            return Err(TelegramTransportError::ResponseTooLarge);
        }
        let path = file
            .file_path
            .filter(|path| {
                !path.is_empty() && !path.split('/').any(|part| matches!(part, "" | "." | ".."))
            })
            .ok_or(TelegramTransportError::InvalidResponse)?;
        let mut url = self.base_url.clone();
        let bot_segment = Zeroizing::new(format!("bot{}", token.expose()));
        url.path_segments_mut()
            .map_err(|_| TelegramTransportError::Configuration)?
            .pop_if_empty()
            .push("file")
            .push(&bot_segment)
            .extend(path.split('/'));
        let response = self
            .client
            .get(url)
            .timeout(self.config.transfer_timeout)
            .send()
            .await
            .map_err(map_reqwest_error)?;
        if !response.status().is_success() {
            return Err(TelegramTransportError::HttpStatus {
                status: response.status().as_u16(),
            });
        }
        let name = path.rsplit('/').next().unwrap_or("file").to_owned();
        Ok((name, read_body(response, MAX_DOWNLOAD_BYTES).await?))
    }
}

async fn read_body(response: Response, limit: usize) -> Result<Vec<u8>, TelegramTransportError> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(TelegramTransportError::ResponseTooLarge);
    }
    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(map_reqwest_error)?;
        if bytes.len().saturating_add(chunk.len()) > limit {
            return Err(TelegramTransportError::ResponseTooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
