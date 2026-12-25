use std::collections::BTreeMap;
use std::sync::OnceLock;
use std::time::Duration;

use anima_core::{AgentState, Content, DataValue, Message, TaskResult, ToolCall};
use futures::future::BoxFuture;
use reqwest::header::{ACCEPT, CONTENT_TYPE, USER_AGENT};
use reqwest::Url;
use serde_json::Value;

use super::ToolExecutionContext;

pub(crate) mod ssrf;
#[cfg(test)]
use ssrf::reject_ip as reject_ssrf_ip;
use ssrf::reject_url as reject_ssrf_url;

/// Hard cap on bytes streamed from a `web_fetch` response. Independent of the
/// caller's `max_length`, which only governs character-count truncation of
/// the decoded text and is applied AFTER the body is read. Without this, a
/// hostile or runaway server can stream gigabytes before truncation.
const WEB_FETCH_MAX_BYTES: usize = 4 * 1024 * 1024;
const WATCH_MAX_BYTES: usize = 256 * 1024;

/// Reusable HTTP clients. Building a fresh `reqwest::Client` per request
/// allocates a new connection pool and re-initialises TLS state.
static WEB_FETCH_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn web_fetch_client() -> Result<&'static reqwest::Client, String> {
    if let Some(client) = WEB_FETCH_CLIENT.get() {
        return Ok(client);
    }
    let client = ssrf::client_builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| format!("web_fetch client init failed: {error}"))?;
    let _ = WEB_FETCH_CLIENT.set(client);
    Ok(WEB_FETCH_CLIENT
        .get()
        .expect("web_fetch client just installed"))
}

/// Fetch a bounded JSON document from its exact public watch URL.
pub(crate) async fn fetch_watch_json(url: &str) -> Result<Value, ()> {
    let url = Url::parse(url).map_err(|_| ())?;
    reject_ssrf_url(&url).map_err(|_| ())?;
    if url.scheme() != "https" {
        return Err(());
    }
    let response = ssrf::client_builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| ())?
        .get(url)
        .header(USER_AGENT, "animaos/0.1")
        .header(ACCEPT, "application/json")
        .header(reqwest::header::CACHE_CONTROL, "no-cache")
        .send()
        .await
        .map_err(|_| ())?;
    if !response.status().is_success() {
        return Err(());
    }
    let (bytes, truncated) = read_capped_bytes(response, WATCH_MAX_BYTES)
        .await
        .map_err(|_| ())?;
    if truncated {
        return Err(());
    }
    serde_json::from_slice(&bytes).map_err(|_| ())
}

pub(super) fn execute_web_fetch(
    _context: ToolExecutionContext,
    _agent: AgentState,
    _user_message: Message,
    tool_call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let url = match tool_call.args.get("url") {
            Some(DataValue::String(value)) if !value.trim().is_empty() => value.trim().to_string(),
            _ => return TaskResult::error("web_fetch url must be a non-empty string", 0),
        };

        let max_length = match tool_call.args.get("max_length") {
            Some(DataValue::Number(value))
                if value.is_finite() && *value >= 1.0 && value.fract() == 0.0 =>
            {
                *value as usize
            }
            Some(DataValue::Number(_)) | Some(_) => {
                return TaskResult::error("web_fetch max_length must be a positive integer", 0);
            }
            None => 10_000,
        };

        match fetch_web_text(&url, max_length).await {
            Ok((text, content_type)) => {
                let mut metadata = BTreeMap::new();
                metadata.insert("url".into(), DataValue::String(url));
                if !content_type.is_empty() {
                    metadata.insert("contentType".into(), DataValue::String(content_type));
                }

                TaskResult::success(
                    Content {
                        text,
                        attachments: None,
                        metadata: Some(metadata),
                    },
                    0,
                )
            }
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

async fn fetch_web_text(url: &str, max_length: usize) -> Result<(String, String), String> {
    let parsed = Url::parse(url).map_err(|error| format!("web_fetch invalid URL: {error}"))?;
    reject_ssrf_url(&parsed)?;

    let client = web_fetch_client()?;
    let response = client
        .get(parsed)
        .header(USER_AGENT, "animaos/0.1")
        .header(ACCEPT, "text/html,application/json,text/plain,*/*")
        .send()
        .await
        .map_err(|error| format!("web_fetch request failed: {error}"))?;

    if !response.status().is_success() {
        let status = response.status();
        let reason = status.canonical_reason().unwrap_or("request failed");
        return Err(format!("HTTP {}: {}", status.as_u16(), reason));
    }

    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();

    let (raw_bytes, byte_truncated) = read_capped_bytes(response, WEB_FETCH_MAX_BYTES).await?;
    let body = String::from_utf8_lossy(&raw_bytes).into_owned();

    let mut text = if content_type.contains("application/json") {
        match serde_json::from_str::<serde_json::Value>(&body) {
            Ok(json) => serde_json::to_string_pretty(&json)
                .map_err(|error| format!("web_fetch json formatting failed: {error}"))?,
            Err(error) => return Err(format!("web_fetch json parse failed: {error}")),
        }
    } else {
        body
    };

    if content_type.contains("text/html") {
        text = strip_html_text(&text);
    }

    if text.chars().count() > max_length {
        text = format!(
            "{}\n...[truncated]",
            text.chars().take(max_length).collect::<String>()
        );
    } else if byte_truncated {
        text.push_str("\n...[response exceeded byte limit; truncated]");
    }

    Ok((text, content_type))
}

async fn read_capped_bytes(
    mut response: reqwest::Response,
    max_bytes: usize,
) -> Result<(Vec<u8>, bool), String> {
    let mut buffer =
        Vec::with_capacity(response.content_length().unwrap_or(0).min(max_bytes as u64) as usize);
    let mut truncated = false;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("web_fetch body read failed: {error}"))?
    {
        if buffer.len() + chunk.len() > max_bytes {
            let remaining = max_bytes.saturating_sub(buffer.len());
            buffer.extend_from_slice(&chunk[..remaining]);
            truncated = true;
            break;
        }
        buffer.extend_from_slice(&chunk);
    }
    Ok((buffer, truncated))
}

pub(super) fn strip_html_text(input: &str) -> String {
    let without_scripts = strip_html_block(input, "script");
    let without_styles = strip_html_block(&without_scripts, "style");
    let mut output = String::with_capacity(without_styles.len());
    let mut inside_tag = false;
    let mut pending_space = false;

    for ch in without_styles.chars() {
        match ch {
            '<' => {
                inside_tag = true;
                pending_space = true;
            }
            '>' => {
                inside_tag = false;
                pending_space = true;
            }
            _ if inside_tag => {}
            _ if ch.is_whitespace() => pending_space = true,
            _ => {
                if pending_space && !output.is_empty() {
                    output.push(' ');
                }
                output.push(ch);
                pending_space = false;
            }
        }
    }

    output.trim().to_string()
}

fn strip_html_block(input: &str, tag_name: &str) -> String {
    let lowercase = input.to_ascii_lowercase();
    let open_tag = format!("<{tag_name}");
    let close_tag = format!("</{tag_name}>");
    let mut output = String::with_capacity(input.len());
    let mut cursor = 0;

    while let Some(relative_start) = lowercase[cursor..].find(&open_tag) {
        let start = cursor + relative_start;
        output.push_str(&input[cursor..start]);

        let Some(relative_end) = lowercase[start..].find(&close_tag) else {
            return output;
        };

        cursor = start + relative_end + close_tag.len();
    }

    output.push_str(&input[cursor..]);
    output
}

#[cfg(test)]
mod ssrf_hardening_regressions {
    use super::*;

    #[test]
    fn ssrf_hardening_rejects_special_purpose_addresses() {
        for address in [
            "0.1.2.3",
            "192.0.2.1",
            "198.18.0.1",
            "198.51.100.1",
            "203.0.113.1",
            "240.0.0.1",
            "168.63.129.16",
            "2001:db8::1",
            "64:ff9b::7f00:1",
            "2002:7f00:1::",
        ] {
            assert!(
                reject_ssrf_ip(address.parse().unwrap()).is_err(),
                "{address} must never be a web-fetch destination"
            );
        }
    }
}
