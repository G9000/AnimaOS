//! Per-call evidence survives an evaluation consumer rejecting late output.
use anima_core::{ModelStreamFrame, TokenUsage, TokenUsageStatus};

#[derive(Default)]
pub(crate) struct EvaluationUsage {
    observed: bool,
    partial: TokenUsage,
    final_usage: Option<TokenUsage>,
    attested: Option<TokenUsage>,
}

impl EvaluationUsage {
    pub(crate) fn observe(&mut self, frame: &ModelStreamFrame) {
        self.observed = true;
        match frame {
            ModelStreamFrame::Usage(usage) if usage != &TokenUsage::default() => {
                self.partial = usage.clone();
            }
            ModelStreamFrame::Final(response) => self.final_usage = Some(response.usage.clone()),
            _ => {}
        }
    }

    pub(crate) fn attest(&mut self, usage: TokenUsage) {
        self.attested = Some(usage);
    }

    pub(crate) fn matched_final(&self) -> bool {
        self.final_usage.is_some() && self.final_usage == self.attested
    }

    /// A missing Final cannot qualify a trial, but a retiring producer can
    /// still attest its counters. No evidence at all can mean pre-dispatch failure.
    pub(crate) fn report(&self) -> Option<(&TokenUsage, TokenUsageStatus)> {
        if !self.observed && self.attested.is_none() {
            return None;
        }
        let counters = self
            .final_usage
            .as_ref()
            .filter(|usage| **usage != TokenUsage::default())
            .or(self.attested.as_ref())
            .unwrap_or(&self.partial);
        let matching = self
            .attested
            .as_ref()
            .filter(|_| self.final_usage.is_none() || self.matched_final());
        Some((counters, counters.reporting_status(matching)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anima_core::{Content, ModelGenerateResponse, ModelStopReason};
    use TokenUsageStatus::{Known, Partial, Unknown};

    fn terminal(usage: TokenUsage) -> ModelStreamFrame {
        ModelStreamFrame::Final(ModelGenerateResponse {
            content: Content::default(),
            tool_calls: None,
            usage,
            stop_reason: ModelStopReason::End,
        })
    }

    #[test]
    fn evaluation_usage_needs_evidence_and_matching_final_counters() {
        let zero = TokenUsage::default();
        let counts = TokenUsage {
            prompt_tokens: 7,
            completion_tokens: 3,
            total_tokens: 10,
            cached_prompt_tokens: 4,
            reasoning_tokens: 2,
        };
        let mut data = EvaluationUsage::default();
        assert_eq!(data.report(), None);
        data.observe(&ModelStreamFrame::TextDelta("hello".into()));
        assert_eq!(data.report(), Some((&zero, Unknown)));
        data.observe(&terminal(counts.clone()));
        assert_eq!(data.report(), Some((&counts, Partial)));
        data.attest(TokenUsage {
            reasoning_tokens: 1,
            ..counts.clone()
        });
        assert!(!data.matched_final());
        assert_eq!(data.report(), Some((&counts, Partial)));
        data.attest(counts.clone());
        assert!(data.matched_final());
        assert_eq!(data.report(), Some((&counts, Known)));
    }

    #[test]
    fn evaluation_usage_preserves_partial_counts_and_distinguishes_attested_zero() {
        let zero = TokenUsage::default();
        let partial = TokenUsage {
            prompt_tokens: 7,
            ..TokenUsage::default()
        };
        let mut data = EvaluationUsage::default();
        data.observe(&ModelStreamFrame::Usage(partial.clone()));
        data.observe(&ModelStreamFrame::Usage(zero.clone()));
        data.observe(&terminal(zero.clone()));
        assert_eq!(data.report(), Some((&partial, Partial)));
        data.attest(partial.clone());
        assert!(!data.matched_final());
        assert_eq!(data.report(), Some((&partial, Partial)));
        data.attest(zero.clone());
        assert_eq!(data.report(), Some((&zero, Known)));
        assert!(data.matched_final());

        let mut no_final = EvaluationUsage::default();
        no_final.attest(zero.clone());
        assert_eq!(no_final.report(), Some((&zero, Known)));
        assert!(!no_final.matched_final());
    }
}
