//! Passive, credential-scoped observations. Never copy a provider header into a status message.
use std::sync::{Arc, Mutex};

use anima_core::primitives::now_millis;
use reqwest::header::HeaderMap;

use crate::transport::{parse_reset_millis, parse_rfc3339};

const MAX_AGE_MS: u64 = 5 * 60 * 1_000;
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
const END_OF_YEAR_9999_MS: u64 = 253_402_300_799_999;

/// One reported subscription window or token rate limit, never a billing balance.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RateLimit {
    pub observed_at_ms: u64,
    pub resets_at_ms: Option<u64>,
    pub used_percent: Option<f64>,
    pub window_minutes: Option<u32>,
    pub remaining_tokens: Option<u64>,
    pub limit_tokens: Option<u64>,
}

/// Share across requests for one credential only. Clones observe the same latest response.
#[derive(Clone, Debug, Default)]
pub struct RateLimits(Arc<Mutex<Vec<RateLimit>>>);

impl RateLimits {
    /// Recent windows that have not reset since the response arrived.
    pub fn current(&self) -> Vec<RateLimit> {
        self.current_at(now_millis())
    }

    fn current_at(&self, now: u64) -> Vec<RateLimit> {
        let Ok(mut limits) = self.0.lock() else {
            return Vec::new();
        };
        limits.retain(|limit| {
            now.checked_sub(limit.observed_at_ms)
                .is_some_and(|age| age < MAX_AGE_MS)
                && limit.resets_at_ms.is_none_or(|at| at > now)
        });
        limits.clone()
    }

    pub(crate) fn observe(&self, provider: &str, response: &reqwest::Response) {
        let status = response.status();
        if status.is_success() || status == reqwest::StatusCode::TOO_MANY_REQUESTS {
            self.record(provider, response.headers(), now_millis());
        } else if matches!(status.as_u16(), 401 | 403) {
            if let Ok(mut current) = self.0.lock() {
                current.clear();
            }
        }
    }

    fn record(&self, provider: &str, headers: &HeaderMap, now: u64) {
        let windows = if provider == "chatgpt" {
            ["primary", "secondary"]
                .into_iter()
                .filter_map(|name| subscription(headers, name, now))
                .collect()
        } else {
            tokens(headers, provider, now).into_iter().collect()
        };
        if let Ok(mut current) = self.0.lock() {
            *current = windows;
        }
    }
}

fn text<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let value = headers.get(name)?.to_str().ok()?.trim();
    (!value.is_empty() && value.len() <= 64).then_some(value)
}

fn subscription(headers: &HeaderMap, name: &str, now: u64) -> Option<RateLimit> {
    let field = |suffix: &str| text(headers, &format!("x-codex-{name}-{suffix}"));
    let percent = field("used-percent")?.parse::<f64>().ok()?;
    if !(0.0..=100.0).contains(&percent) {
        return None;
    }
    let window_minutes = field("window-minutes")
        .map(str::parse::<u32>)
        .transpose()
        .ok()?;
    let reset = field("reset-at").map(str::parse::<u64>).transpose().ok()?;
    if window_minutes == Some(0)
        || (percent == 0.0 && window_minutes.is_none() && reset.is_none())
        || reset.is_some_and(|s| s > END_OF_YEAR_9999_MS / 1_000)
    {
        return None;
    }
    Some(RateLimit {
        observed_at_ms: now,
        resets_at_ms: reset.map(|s| s * 1_000),
        window_minutes,
        used_percent: Some(percent),
        ..RateLimit::default()
    })
}

fn tokens(headers: &HeaderMap, provider: &str, now: u64) -> Option<RateLimit> {
    let (limit, remaining, reset) = if provider == "anthropic" {
        (
            "anthropic-ratelimit-tokens-limit",
            "anthropic-ratelimit-tokens-remaining",
            "anthropic-ratelimit-tokens-reset",
        )
    } else {
        (
            "x-ratelimit-limit-tokens",
            "x-ratelimit-remaining-tokens",
            "x-ratelimit-reset-tokens",
        )
    };
    let limit = text(headers, limit)?.parse::<u64>().ok()?;
    let remaining = text(headers, remaining)?.parse::<u64>().ok()?;
    if limit == 0 || limit > MAX_SAFE_INTEGER || remaining > limit {
        return None;
    }
    let resets_at_ms = match text(headers, reset) {
        None => None,
        Some(value) if provider == "anthropic" => Some(parse_rfc3339(value)?.checked_mul(1_000)?),
        Some(value) => Some(now.checked_add(parse_reset_millis(value)?)?),
    };
    if resets_at_ms.is_some_and(|ms| ms > END_OF_YEAR_9999_MS) {
        return None;
    }
    Some(RateLimit {
        observed_at_ms: now,
        resets_at_ms,
        remaining_tokens: Some(remaining),
        limit_tokens: Some(limit),
        ..RateLimit::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_expire_independently_at_reset_or_five_minutes() {
        let mut headers = HeaderMap::new();
        headers.insert("x-codex-primary-used-percent", "0".parse().unwrap());
        headers.insert("x-codex-primary-window-minutes", "300".parse().unwrap());
        headers.insert("x-codex-primary-reset-at", "10".parse().unwrap());
        headers.insert("x-codex-secondary-used-percent", "92.7".parse().unwrap());
        let limits = RateLimits::default();
        limits.record("chatgpt", &headers, 1_000);
        assert_eq!(limits.current_at(9_999).len(), 2);
        assert_eq!(limits.current_at(10_000).len(), 1);
        assert_eq!(limits.current_at(10_000)[0].used_percent, Some(92.7));
        assert!(limits.current_at(1_000 + MAX_AGE_MS).is_empty());
    }

    #[test]
    fn claude_token_headers_use_absolute_reset_time_and_ignore_request_limits() {
        let mut headers = HeaderMap::new();
        headers.insert("anthropic-ratelimit-tokens-limit", "5000".parse().unwrap());
        headers.insert("anthropic-ratelimit-tokens-remaining", "0".parse().unwrap());
        headers.insert(
            "anthropic-ratelimit-tokens-reset",
            "1970-01-01T00:01:20Z".parse().unwrap(),
        );
        headers.insert(
            "anthropic-ratelimit-requests-remaining",
            "27".parse().unwrap(),
        );
        let limits = RateLimits::default();
        limits.record("anthropic", &headers, 10_000);
        let limit = limits.current_at(10_000)[0];
        assert_eq!(limit.remaining_tokens, Some(0));
        assert_eq!(limit.resets_at_ms, Some(80_000));
        assert!(limits.current_at(80_000).is_empty());
    }

    #[test]
    fn malformed_or_absent_headers_never_report_a_balance() {
        let limits = RateLimits::default();
        let mut headers = HeaderMap::new();
        headers.insert("x-codex-primary-used-percent", "NaN".parse().unwrap());
        headers.insert("x-codex-secondary-used-percent", "101".parse().unwrap());
        limits.record("chatgpt", &headers, 123);
        assert!(limits.current_at(123).is_empty());
        headers.insert("x-codex-primary-used-percent", "0".parse().unwrap());
        limits.record("chatgpt", &headers, 123);
        assert!(limits.current_at(123).is_empty());
        headers.insert("x-ratelimit-limit-tokens", "90".parse().unwrap());
        headers.insert("x-ratelimit-remaining-tokens", "91".parse().unwrap());
        limits.record("openai", &headers, 123);
        assert!(limits.current_at(123).is_empty());
        headers.insert("x-ratelimit-remaining-tokens", "15".parse().unwrap());
        headers.insert("x-ratelimit-reset-tokens", "6m24ms".parse().unwrap());
        limits.record("openai", &headers, 123);
        assert_eq!(limits.current_at(123)[0].resets_at_ms, Some(360_147));
        limits.record("openai", &HeaderMap::new(), 124);
        assert!(limits.current_at(124).is_empty());
    }
}
