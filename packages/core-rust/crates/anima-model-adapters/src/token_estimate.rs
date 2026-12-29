//! Offline model-boundary counts. A tokenizer counts ordinary text, not
//! provider-internal chat framing, image patches, cached tokens or charges.
use std::collections::BTreeMap;
use std::sync::Mutex;

use anima_core::{
    AgentConfig, ContextTokenEstimator, LockRecover, Message, MessageRole, ToolDescriptor,
    MESSAGE_OVERHEAD_TOKENS,
};
use anima_service_adapters::{document_content::document_rendered_bytes, document_visuals};
use sha2::{Digest, Sha256};

use crate::catalog::{resolve_provider, ProviderKind};
use crate::common::{assistant_tool_calls_json, tool_call_id, ToolFormat};

// Cap the tokenizer's temporary token vector and reuse repeated blocks of
// large logs. Only very long strings can incur a boundary approximation.
const BLOCK_BYTES: usize = 64 * 1024;
const CACHE_ENTRIES: usize = 256;
// Dimensions and provider detail levels are unknown before host hydration.
// Reserve a planning allowance, never tokenize a data URI as ordinary text.
const IMAGE_RESERVE: u64 = 4_096;

/// Counts system text and the tool schemas actually advertised on each call.
/// A bounded, per-runtime cache retains digests and counts, never source text.
pub struct ModelTokenEstimator {
    format: ToolFormat,
    o200k: bool,
    vision: bool,
    counts: Mutex<BTreeMap<[u8; 32], u64>>,
}

impl ModelTokenEstimator {
    pub fn for_config(config: &AgentConfig) -> Self {
        let provider = crate::canonical_provider_id(config.provider.as_deref().unwrap_or_default());
        let format = match provider {
            Some("chatgpt") => ToolFormat::Responses,
            Some(id) => match resolve_provider(id).map(|entry| entry.kind) {
                Some(ProviderKind::Anthropic) => ToolFormat::Anthropic,
                Some(ProviderKind::Google) => ToolFormat::Google,
                _ => ToolFormat::ChatCompletions,
            },
            None => ToolFormat::ChatCompletions,
        };
        // Stay on the portable estimate for unknown and compatible providers.
        // A custom server can reuse an OpenAI model name with another tokenizer.
        let o200k = matches!(provider, Some("openai" | "chatgpt"))
            && provider
                .and_then(|id| crate::model_info(id, &config.model))
                .is_some_and(|info| {
                    ["gpt-5", "gpt-4.1", "gpt-4o", "o1", "o3", "o4-mini"]
                        .iter()
                        .any(|family| info.model_prefix.starts_with(family))
                });
        Self {
            format,
            o200k,
            vision: crate::model_supports_images(
                config.provider.as_deref().unwrap_or_default(),
                &config.model,
            ),
            counts: Mutex::new(BTreeMap::new()),
        }
    }

    fn count(&self, mut text: &str) -> u64 {
        if !self.o200k {
            // UTF-8 byte length keeps the fallback responsive to non-ASCII text.
            return (text.len() as u64).div_ceil(4);
        }
        let mut tokens = 0;
        while text.len() > BLOCK_BYTES {
            let mut cut = BLOCK_BYTES;
            while !text.is_char_boundary(cut) {
                cut -= 1;
            }
            // A natural line boundary avoids splitting a word or code symbol.
            if let Some(end) = text[..cut].rfind('\n').filter(|&i| i >= BLOCK_BYTES / 2) {
                cut = end + 1;
            }
            tokens += self.count_block(&text[..cut]);
            text = &text[cut..];
        }
        tokens + self.count_block(text)
    }

    fn count_block(&self, text: &str) -> u64 {
        if text.len() < 256 {
            return tiktoken_rs::o200k_base_singleton().count_ordinary(text) as u64;
        }
        let key: [u8; 32] = Sha256::digest(text.as_bytes()).into();
        if let Some(count) = self.counts.lock_recover().get(&key) {
            return *count;
        }
        let count = tiktoken_rs::o200k_base_singleton().count_ordinary(text) as u64;
        let mut cache = self.counts.lock_recover();
        if cache.len() >= CACHE_ENTRIES {
            // Evict one digest rather than losing every other cached count.
            cache.pop_first();
        }
        cache.insert(key, count);
        count
    }
}

impl ContextTokenEstimator for ModelTokenEstimator {
    fn stable_message_costs(&self) -> bool {
        true
    }

    fn message_tokens(&self, message: &Message) -> u64 {
        let content = &message.content;
        let extra = match message.role {
            MessageRole::Assistant => match assistant_tool_calls_json(message) {
                Ok(Some(calls)) => self.count(&serde_json::Value::Array(calls).to_string()),
                Ok(None) => 0,
                Err(_) => {
                    return anima_service_adapters::ServiceTokenEstimator::raw_message_tokens(
                        message,
                    )
                }
            },
            MessageRole::Tool => self.count(&tool_call_id(message)),
            MessageRole::User => content
                .attachments
                .iter()
                .flatten()
                .filter(|a| a.attachment_type == anima_core::AttachmentType::Image)
                .map(|a| {
                    if self.vision {
                        IMAGE_RESERVE
                    } else {
                        self.count(&crate::image_reference_text(
                            &a.name,
                            &a.data,
                            "the model cannot view this image",
                        ))
                    }
                })
                .sum(),
            MessageRole::System => 0,
        };
        self.text_tokens(&content.text)
            .saturating_add(extra)
            .saturating_add(document_rendered_bytes(content) as u64)
            .saturating_add(document_visuals::reserved_tokens(content))
    }

    fn text_tokens(&self, text: &str) -> u64 {
        self.count(text).saturating_add(MESSAGE_OVERHEAD_TOKENS)
    }

    fn tool_tokens(&self, tools: &[ToolDescriptor]) -> u64 {
        self.format
            .schemas(tools)
            .map_or(0, |schemas| self.text_tokens(&schemas.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(provider: &str, model: &str) -> AgentConfig {
        serde_json::from_value(serde_json::json!({
            "name": "test", "model": model, "provider": provider
        }))
        .unwrap()
    }

    #[test]
    fn ordinary_counts_match_o200k_reference_and_never_parse_special_tokens() {
        // Independent reference: tiktoken 0.14.0, get_encoding("o200k_base").encode_ordinary.
        for provider in ["chatgpt", "openai"] {
            let meter = ModelTokenEstimator::for_config(&config(provider, "gpt-5.4"));
            for (sample, expected) in [
                ("Hello, world!", 4),
                ("東京から大阪まで、新幹線で行きます。", 13),
                ("Résumé — 你好 👩🏽‍💻", 11),
                ("Какая погода в Москве?", 7),
                ("const value = map.get(key) ?? 42;", 11),
                ("<|endoftext|>", 7),
                ("مرحبا بالعالم", 4),
            ] {
                assert_eq!(meter.count(sample), expected, "{provider} {sample}");
            }
        }
        assert!(!ModelTokenEstimator::for_config(&config("custom", "gpt-5.4")).o200k);
        assert!(!ModelTokenEstimator::for_config(&config("openai", "unknown")).o200k);
    }

    #[test]
    fn image_inputs_reserve_space_only_for_user_images_and_do_not_count_base64_as_text() {
        let mut message = Message {
            id: "image".into(),
            agent_id: "agent".into(),
            room_id: "room".into(),
            role: MessageRole::User,
            created_at_ms: 0,
            content: anima_core::Content {
                text: "see image".into(),
                attachments: Some(vec![anima_core::Attachment {
                    name: "a.png".into(),
                    attachment_type: anima_core::AttachmentType::Image,
                    mime_type: Some("image/png".into()),
                    data: format!("data:image/png;base64,{}", "A".repeat(160_000)),
                }]),
                metadata: None,
            },
        };
        let meter = ModelTokenEstimator::for_config(&config("openai", "gpt-5.4"));
        let base = meter.text_tokens(&message.content.text);
        assert_eq!(meter.message_tokens(&message), base + IMAGE_RESERVE);
        let text_only = ModelTokenEstimator::for_config(&config("custom", "text-only"));
        let overhead =
            text_only.message_tokens(&message) - text_only.text_tokens(&message.content.text);
        assert!((1..100).contains(&overhead));
        message.role = MessageRole::Assistant;
        assert_eq!(meter.message_tokens(&message), base);
    }

    #[test]
    fn large_results_are_bounded_and_repeated_blocks_do_not_fill_the_cache() {
        let meter = ModelTokenEstimator::for_config(&config("openai", "gpt-4o"));
        let repeated = "o".repeat(BLOCK_BYTES * 16);
        assert_eq!(meter.count(&repeated), (repeated.len() / 8) as u64);
        assert_eq!(meter.counts.lock_recover().len(), 1);
        // A multibyte code point straddles the byte ceiling.
        let unicode = format!("{}東京", "x".repeat(BLOCK_BYTES - 1));
        let exact = tiktoken_rs::o200k_base_singleton().count_ordinary(&unicode) as u64;
        assert!(meter.count(&unicode).abs_diff(exact) <= 2);
        assert_eq!(
            ModelTokenEstimator::for_config(&config("custom", "x")).count(&unicode),
            (unicode.len() as u64).div_ceil(4)
        );
    }

    #[test]
    fn repeated_text_reuses_bounded_counts_and_changes_invalidate_them() {
        let meter = ModelTokenEstimator::for_config(&config("openai", "gpt-4o"));
        let start = "hello ".repeat(500);
        assert_eq!(meter.count(&start), meter.count(&start));
        assert_eq!(meter.counts.lock_recover().len(), 1);
        assert_ne!(
            meter.count(&start),
            meter.count(&format!("{start}more detail here"))
        );
        for index in 0..260 {
            meter.count(&format!("{} {index}", "a ".repeat(150)));
        }
        assert_eq!(meter.counts.lock_recover().len(), CACHE_ENTRIES);
        assert_eq!(meter.tool_tokens(&[]), 0);
    }
}
