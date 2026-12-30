//! Provider metadata only. No completion, caller-supplied address, or redirects.
use std::collections::HashSet;
use std::time::Duration;

use anima_model_adapters::ProviderDefinition;
use reqwest::StatusCode;
use serde_json::Value;

use super::catalog::{CatalogModel, CatalogState};
use super::{ProviderChecks, MAX_MODEL_CHARS, MAX_PROBE_BYTES, PROBE_TIMEOUT};

const HOSTED_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_HOSTED_BYTES: usize = 4 * MAX_PROBE_BYTES;
const MAX_MODELS: usize = 512;

pub(super) struct Listing {
    pub models: Vec<CatalogModel>,
    pub truncated: bool,
}

impl ProviderChecks {
    pub(super) async fn discover(
        &self,
        definition: &ProviderDefinition,
        key: Option<&str>,
    ) -> Result<Listing, CatalogState> {
        let base = self.base_url(definition);
        let base = base.trim_end_matches('/');
        let url = match definition.id {
            "ollama" => format!("{}/api/tags", base.strip_suffix("/v1").unwrap_or(base)),
            "anthropic" => format!("{base}/v1/models?limit=1000"),
            "google" => format!("{base}/v1beta/models?pageSize=1000"),
            _ => format!("{base}/models"),
        };
        let (timeout, maximum) = if definition.requires_key {
            (HOSTED_TIMEOUT, MAX_HOSTED_BYTES)
        } else {
            (PROBE_TIMEOUT, MAX_PROBE_BYTES)
        };
        let mut request = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(timeout)
            .build()
            .map_err(|_| CatalogState::Unavailable)?
            .get(url);
        if let Some(key) = key {
            request = match definition.id {
                "anthropic" => request
                    .header("x-api-key", key)
                    .header("anthropic-version", "2023-06-01"),
                "google" => request.header("x-goog-api-key", key),
                _ => request.bearer_auth(key),
            };
        }
        let mut response = request.send().await.map_err(failure)?;
        match response.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err(CatalogState::Auth),
            StatusCode::TOO_MANY_REQUESTS | StatusCode::PAYMENT_REQUIRED => {
                return Err(CatalogState::Limited)
            }
            status if !status.is_success() => return Err(CatalogState::Unavailable),
            _ => {}
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(failure)? {
            if bytes.len() + chunk.len() > maximum {
                return Err(CatalogState::Unavailable);
            }
            bytes.extend_from_slice(&chunk);
        }
        let body = serde_json::from_slice(&bytes).map_err(|_| CatalogState::Unavailable)?;
        parse_models(definition.id, &body, key)
    }
}

fn failure(error: reqwest::Error) -> CatalogState {
    if error.is_timeout() {
        CatalogState::Timeout
    } else {
        CatalogState::Unreachable
    }
}

fn parse_models(provider: &str, body: &Value, key: Option<&str>) -> Result<Listing, CatalogState> {
    let (list, name) = match provider {
        "ollama" | "google" => ("models", "name"),
        _ => ("data", "id"),
    };
    let rows = body[list].as_array().ok_or(CatalogState::Unavailable)?;
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    let mut recognized = rows.is_empty();
    let mut truncated = body["has_more"].as_bool() == Some(true)
        || body["nextPageToken"]
            .as_str()
            .is_some_and(|page| !page.is_empty());
    for row in rows {
        let Some(id) = row[name].as_str() else {
            continue;
        };
        let id = if provider == "google" {
            id.strip_prefix("models/").unwrap_or(id)
        } else {
            id
        };
        if id.is_empty()
            || id.trim() != id
            || id == "__custom__"
            || id.chars().count() > MAX_MODEL_CHARS
            || id.chars().any(char::is_control)
            || key.is_some_and(|secret| !secret.is_empty() && id.contains(secret))
        {
            continue;
        }
        recognized = true;
        if !chat_candidate(provider, id, row) || !seen.insert(id) {
            continue;
        }
        if models.len() == MAX_MODELS {
            truncated = true;
            break;
        }
        let window = [
            "max_model_len",
            "context_length",
            "max_input_tokens",
            "inputTokenLimit",
            "context_window",
        ]
        .iter()
        .find_map(|field| u32::try_from(row[*field].as_u64()?).ok().filter(|n| *n > 0));
        models.push(CatalogModel::new(provider, id, window));
    }
    if !recognized {
        return Err(CatalogState::Unavailable);
    }
    Ok(Listing { models, truncated })
}

fn chat_candidate(provider: &str, id: &str, row: &Value) -> bool {
    if provider == "google"
        && !row["supportedGenerationMethods"]
            .as_array()
            .is_some_and(|methods| methods.iter().any(|method| method == "generateContent"))
    {
        return false;
    }
    if row
        .pointer("/capabilities/completion_chat")
        .and_then(Value::as_bool)
        == Some(false)
        || row
            .pointer("/architecture/output_modalities")
            .and_then(Value::as_array)
            .is_some_and(|outputs| !outputs.iter().any(|mode| mode == "text"))
        || row
            .pointer("/details/family")
            .and_then(Value::as_str)
            .is_some_and(|family| family.to_ascii_lowercase().contains("bert"))
    {
        return false;
    }
    let lower = id.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    ![
        "embed",
        "rerank",
        "moderation",
        "transcribe",
        "realtime",
        "text-to-speech",
        "-tts",
        "-audio",
    ]
    .iter()
    .any(|fragment| name.contains(fragment))
        && ![
            "dall-e",
            "gpt-image",
            "tts-",
            "whisper-",
            "sora-",
            "imagen-",
            "veo-",
        ]
        .iter()
        .any(|prefix| name.starts_with(prefix))
        && !matches!(
            row["type"].as_str(),
            Some("embedding" | "image" | "audio" | "rerank")
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn google_model_ids_round_trip_to_the_generation_adapter() {
        let list = json!({"models": [
            {"name":"models/gemini-chat","supportedGenerationMethods":["generateContent"],"inputTokenLimit":32000},
            {"name":"models/lookup","supportedGenerationMethods":["embedContent"]},
            {"name":"models/unknown"}
        ]});
        let Listing { models, truncated } = parse_models("google", &list, None).unwrap();
        assert!(!truncated);
        assert!(
            parse_models("google", &json!({"models":[],"nextPageToken":"next"}), None)
                .unwrap()
                .truncated
        );
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "gemini-chat");
        assert_eq!(models[0].context_window_tokens, Some(32000));
    }

    #[test]
    fn lists_are_bounded_and_metadata_cannot_make_non_chat_models_selectable() {
        let mut data = vec![
            json!({"id":"not-a-chat","capabilities":{"completion_chat":false}}),
            json!({"id":"draw","architecture":{"output_modalities":["image"]}}),
            json!({"id":"a".repeat(201)}),
            json!({"id":"UPSTREAM-secret"}),
            json!({"id":"serve/Chat","max_model_len":-1}),
        ];
        data.extend((0..MAX_MODELS).map(|n| json!({"id":format!("chat-{n}")})));
        let Listing { models, truncated } =
            parse_models("vllm", &json!({"data":data}), Some("secret")).unwrap();
        assert!(truncated);
        assert!(
            parse_models("anthropic", &json!({"data":[],"has_more":true}), None)
                .unwrap()
                .truncated
        );
        assert_eq!(models.len(), MAX_MODELS);
        assert_eq!(models[0].id, "serve/Chat");
        assert_eq!(models[0].context_window_tokens, None);
        assert!(parse_models("vllm", &json!({"data":[{}]}), None).is_err());
    }
}
