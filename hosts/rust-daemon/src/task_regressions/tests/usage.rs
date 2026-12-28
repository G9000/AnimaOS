use super::*;
use anima_core::TokenUsageStatus;

struct ReportingModel {
    final_usage: TokenUsage,
    attested: Option<TokenUsage>,
}

#[async_trait]
impl ModelAdapter for ReportingModel {
    fn provider(&self) -> &str {
        "openai"
    }

    fn single_attempt_contract(&self) -> bool {
        true
    }

    async fn generate(
        &self,
        _: &AgentConfig,
        _: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        Err("This evidence test requires streaming".into())
    }

    async fn stream(
        &self,
        _: &AgentConfig,
        _: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        sink.emit(ModelStreamFrame::Served {
            provider: "openai".into(),
            model: "reported-test-model".into(),
            reason: "in-process accounting fixture".into(),
        })
        .await?;
        if let Some(usage) = &self.attested {
            sink.complete_usage(usage.clone()).await?;
        }
        sink.emit(ModelStreamFrame::Final(ModelGenerateResponse {
            content: Content::default(),
            tool_calls: None,
            usage: self.final_usage.clone(),
            stop_reason: ModelStopReason::End,
        }))
        .await?;
        Err("Intentional failure after counters, before trial eligibility".into())
    }
}

#[tokio::test]
async fn task_regressions_usage_status_survives_failed_retirement_once() {
    use TokenUsageStatus::{Known, Partial, Unknown};
    let zero = TokenUsage::default();
    for (final_usage, attested, expected) in [
        (zero.clone(), None, Unknown),
        (zero.clone(), Some(zero.clone()), Known),
        (NumericModel::usage(), None, Partial),
        (NumericModel::usage(), Some(zero), Partial),
    ] {
        let adapter = Arc::new(ReportingModel {
            final_usage: final_usage.clone(),
            attested,
        });
        let harness = Harness::with_adapter(Arc::new(NumericModel::default()), adapter).await;
        let request = harness.request(numeric_suite(), "usage-evidence").await;
        let started = harness.service.start(request).await.unwrap();
        let report = harness.retired(&started.id).await;
        assert_eq!(report.status, RunStatus::Inconclusive);
        assert!(!report.usage_complete && report.comparison.is_none());
        let rows = {
            let state = harness.state.read().await;
            let run = &state.task_regressions.runs[0];
            assert!(run.usage_attestations.is_empty());
            let rows = state.history.pending_usage();
            assert_eq!(rows.len(), 1);
            assert_eq!(run.usage_rows, [rows[0].id.clone()]);
            rows
        };
        assert_eq!(rows[0].model, "reported-test-model");
        assert_eq!(rows[0].total_tokens, final_usage.total_tokens);
        assert_eq!(rows[0].usage_status, Some(expected));
        assert_usage_flushes_once(&harness, &usage_ids(&rows)).await;
    }
}
