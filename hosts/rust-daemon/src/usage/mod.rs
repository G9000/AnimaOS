//! Usage records (spec §11): one row per model call, priced when written.
//! Run-step rows are derived from the terminal run record; secondary calls
//! (titles, compaction, profile) are recorded by their callers.

pub(crate) mod evaluation;
pub(crate) mod metered;
pub(crate) mod pricing;
pub(crate) mod summary;

use anima_core::{TokenUsage, TokenUsageStatus};
use serde::{Deserialize, Serialize};

use crate::runs::{RunRecord, RunSource};
pub(crate) use pricing::{price_call, PricingOverride};

pub(crate) const DEFAULT_USAGE_RANGE_DAYS: u64 = 30;
pub(crate) const MAX_USAGE_RANGE_DAYS: u64 = 366;
pub(crate) const DEFAULT_RECORDS_LIMIT: usize = 50;
pub(crate) const MAX_RECORDS_LIMIT: usize = 200;
pub(crate) const USAGE_SCAN_PAGE: usize = 2_000;
pub(crate) const MAX_SUMMARY_ROWS: usize = 200_000;
pub(crate) const MAX_SESSION_GROUPS: usize = 20;
pub(crate) const MAX_CSV_ROWS: usize = 100_000;
pub(crate) const USAGE_QUEUE_MAX: usize = 10_000;
pub(crate) const HISTORY_USAGE_BATCH: usize = 500;

/// What made a model call.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum UsageSource {
    Chat,
    Telegram,
    Discord,
    Email,
    Automation,
    Job,
    Helper,
    Api,
    Title,
    Compaction,
    Profile,
    /// The autonomy smart check judging a risky command.
    Approval,
    SideQuestion,
    /// Fresh tool-free baseline/candidate skill trials.
    SkillEvaluation,
    /// Complete isolated task comparisons explicitly started by the owner.
    TaskRegression,
}

impl UsageSource {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::Telegram => "telegram",
            Self::Discord => "discord",
            Self::Email => "email",
            Self::Automation => "automation",
            Self::Job => "job",
            Self::Helper => "helper",
            Self::Api => "api",
            Self::Title => "title",
            Self::Compaction => "compaction",
            Self::Profile => "profile",
            Self::Approval => "approval",
            Self::SideQuestion => "side_question",
            Self::SkillEvaluation => "skill_evaluation",
            Self::TaskRegression => "task_regression",
        }
    }
}

impl From<RunSource> for UsageSource {
    fn from(source: RunSource) -> Self {
        match source {
            RunSource::Web => Self::Chat,
            RunSource::Api => Self::Api,
            RunSource::Telegram => Self::Telegram,
            RunSource::Discord => Self::Discord,
            RunSource::Email => Self::Email,
            RunSource::Schedule => Self::Automation,
            RunSource::Job => Self::Job,
            RunSource::Delegation | RunSource::Peer => Self::Helper,
        }
    }
}

/// How a record's cost was found.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PricingSource {
    Table,
    Override,
    Free,
    Subscription,
    Unknown,
}

impl PricingSource {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Table => "table",
            Self::Override => "override",
            Self::Free => "free",
            Self::Subscription => "subscription",
            Self::Unknown => "unknown",
        }
    }
}

/// Calls beyond the step limit grouped by fallback model and reporting status.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct FallbackUsage {
    provider: String,
    model: String,
    usage: TokenUsage,
    coverage: UsageCoverage,
}

impl FallbackUsage {
    pub(crate) fn record(
        groups: &mut Vec<Self>,
        (provider, model): (&str, &str),
        usage: &TokenUsage,
        status: Option<TokenUsageStatus>,
    ) {
        let mut coverage = UsageCoverage::default();
        if let Some(status) = status {
            coverage.record(status);
        }
        if let Some(group) = groups.iter_mut().find(|group| {
            group.provider == provider && group.model == model && group.coverage.status() == status
        }) {
            group.usage.saturating_add(usage);
            group.coverage.add(coverage);
        } else {
            groups.push(Self {
                provider: provider.to_owned(),
                model: model.to_owned(),
                usage: usage.clone(),
                coverage,
            });
        }
    }
}

/// Separate counters allow concurrent runs, rollback and capped step lists
/// to preserve coverage without treating a numeric zero as an absence.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct UsageCoverage {
    known: u64,
    partial: u64,
    unknown: u64,
}

impl UsageCoverage {
    pub(crate) fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    pub(crate) fn status(self) -> Option<TokenUsageStatus> {
        if self.partial > 0 || (self.known > 0 && self.unknown > 0) {
            Some(TokenUsageStatus::Partial)
        } else if self.unknown > 0 {
            Some(TokenUsageStatus::Unknown)
        } else if self.known > 0 {
            Some(TokenUsageStatus::Known)
        } else {
            None
        }
    }

    pub(crate) fn record(&mut self, status: TokenUsageStatus) {
        let count = match status {
            TokenUsageStatus::Known => &mut self.known,
            TokenUsageStatus::Partial => &mut self.partial,
            TokenUsageStatus::Unknown => &mut self.unknown,
        };
        *count = count.saturating_add(1);
    }

    pub(crate) fn add(&mut self, other: Self) {
        self.known = self.known.saturating_add(other.known);
        self.partial = self.partial.saturating_add(other.partial);
        self.unknown = self.unknown.saturating_add(other.unknown);
    }

    pub(crate) fn subtract(&mut self, other: Self) {
        self.known = self.known.saturating_sub(other.known);
        self.partial = self.partial.saturating_sub(other.partial);
        self.unknown = self.unknown.saturating_sub(other.unknown);
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UsageRecord {
    pub(crate) id: String,
    pub(crate) agent_id: String,
    pub(crate) session_id: Option<String>,
    pub(crate) run_id: Option<String>,
    pub(crate) source: UsageSource,
    pub(crate) provider: String,
    pub(crate) model: String,
    pub(crate) prompt_tokens: u64,
    pub(crate) completion_tokens: u64,
    pub(crate) cached_prompt_tokens: u64,
    pub(crate) reasoning_tokens: u64,
    pub(crate) total_tokens: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) usage_status: Option<TokenUsageStatus>,
    /// Micro-USD; `None` when the call could not be priced.
    pub(crate) cost_micros: Option<u64>,
    pub(crate) pricing_source: PricingSource,
    pub(crate) duration_ms: u64,
    pub(crate) created_at_ms: u64,
}

impl UsageRecord {
    pub(crate) fn reporting_status(&self) -> TokenUsageStatus {
        self.usage_status.unwrap_or(if self.total_tokens > 0 {
            TokenUsageStatus::Known
        } else {
            TokenUsageStatus::Unknown
        })
    }
}

/// Where and when one model call happened.
#[derive(Clone, Debug)]
pub(crate) struct UsageCall {
    pub(crate) id: String,
    pub(crate) agent_id: String,
    pub(crate) session_id: Option<String>,
    pub(crate) run_id: Option<String>,
    pub(crate) source: UsageSource,
    pub(crate) provider: String,
    pub(crate) model: String,
    pub(crate) duration_ms: u64,
    pub(crate) created_at_ms: u64,
}

/// Builds a record from one call's `TokenUsage`, priced with [`price_call`].
#[cfg(test)]
pub(crate) fn usage_record(
    call: &UsageCall,
    usage: &TokenUsage,
    overrides: &[PricingOverride],
) -> UsageRecord {
    usage_record_with_status(call, usage, None, overrides)
}

pub(crate) fn usage_record_with_status(
    call: &UsageCall,
    usage: &TokenUsage,
    status: Option<TokenUsageStatus>,
    overrides: &[PricingOverride],
) -> UsageRecord {
    let (cost_micros, pricing_source) = price_call(&call.provider, &call.model, usage, overrides);
    let cost_micros = match (status, pricing_source) {
        (
            Some(TokenUsageStatus::Unknown | TokenUsageStatus::Partial),
            PricingSource::Table | PricingSource::Override,
        ) => None,
        _ => cost_micros,
    };
    UsageRecord {
        id: call.id.clone(),
        agent_id: call.agent_id.clone(),
        session_id: call.session_id.clone(),
        run_id: call.run_id.clone(),
        source: call.source,
        provider: call.provider.clone(),
        model: call.model.clone(),
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        cached_prompt_tokens: usage.cached_prompt_tokens,
        reasoning_tokens: usage.reasoning_tokens,
        total_tokens: usage.total_tokens,
        usage_status: status,
        cost_micros,
        pricing_source,
        duration_ms: call.duration_ms,
        created_at_ms: call.created_at_ms,
    }
}

fn saturating_sub(total: &TokenUsage, used: &TokenUsage) -> TokenUsage {
    TokenUsage {
        prompt_tokens: total.prompt_tokens.saturating_sub(used.prompt_tokens),
        completion_tokens: total
            .completion_tokens
            .saturating_sub(used.completion_tokens),
        total_tokens: total.total_tokens.saturating_sub(used.total_tokens),
        cached_prompt_tokens: total
            .cached_prompt_tokens
            .saturating_sub(used.cached_prompt_tokens),
        reasoning_tokens: total.reasoning_tokens.saturating_sub(used.reasoning_tokens),
    }
}

/// One row per retained step. Beyond the cap, keep fallback charges separate
/// from the primary's remainder. Legacy runs only have the primary remainder.
pub(crate) fn usage_records_for_run(
    run: &RunRecord,
    overrides: &[PricingOverride],
) -> Vec<UsageRecord> {
    let provider = run.provider.clone().unwrap_or_else(|| "unknown".into());
    let source = UsageSource::from(run.source);
    let fallback_ms = run.started_at_ms.unwrap_or(run.created_at_ms);
    // A step a fallback model answered is priced at that model; any other
    // step (including one saved before fallbacks) at the run's own.
    let call = |id: String,
                duration_ms: u64,
                created_at_ms: u64,
                served: Option<(&String, &String)>| UsageCall {
        id,
        agent_id: run.agent_id.clone(),
        session_id: Some(run.session_id.clone()),
        run_id: Some(run.id.clone()),
        source,
        provider: served.map_or_else(|| provider.clone(), |(provider, _)| provider.clone()),
        model: served.map_or_else(|| run.model.clone(), |(_, model)| model.clone()),
        duration_ms,
        created_at_ms,
    };

    let mut records = Vec::new();
    let mut accounted = TokenUsage::default();
    let mut remainder = run.usage_coverage;
    for step in &run.steps {
        accounted.saturating_add(&step.usage);
        if let Some(status) = step.usage_status {
            let mut included = UsageCoverage::default();
            included.record(status);
            remainder.subtract(included);
        } else if step.usage == TokenUsage::default() {
            continue;
        }
        let at_ms = if step.at_ms == 0 {
            fallback_ms
        } else {
            step.at_ms
        };
        records.push(usage_record_with_status(
            &call(
                step.step_id.clone(),
                step.duration_ms,
                at_ms,
                step.provider.as_ref().zip(step.model.as_ref()),
            ),
            &step.usage,
            step.usage_status,
            overrides,
        ));
    }
    let at_ms = run.finished_at_ms.unwrap_or(fallback_ms);
    for (index, group) in run.fallback_overflow.iter().enumerate() {
        accounted.saturating_add(&group.usage);
        remainder.subtract(group.coverage);
        records.push(usage_record_with_status(
            &call(
                format!("{}:rest:{}", run.id, index + 1),
                0,
                at_ms,
                Some((&group.provider, &group.model)),
            ),
            &group.usage,
            group.coverage.status(),
            overrides,
        ));
    }
    let rest = saturating_sub(&run.usage, &accounted);
    if rest.total_tokens > 0 || !remainder.is_empty() {
        records.push(usage_record_with_status(
            &call(format!("{}:rest", run.id), 0, at_ms, None),
            &rest,
            remainder.status(),
            overrides,
        ));
    }
    records
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runs::{RunStart, RunStepUsage};

    fn tokens(prompt: u64, completion: u64) -> TokenUsage {
        TokenUsage {
            prompt_tokens: prompt,
            completion_tokens: completion,
            total_tokens: prompt + completion,
            ..TokenUsage::default()
        }
    }

    fn step(id: &str, usage: TokenUsage, at_ms: u64, duration_ms: u64) -> RunStepUsage {
        RunStepUsage {
            step_id: id.into(),
            usage,
            usage_status: None,
            at_ms,
            duration_ms,
            provider: None,
            model: None,
            fallback_reason: None,
        }
    }

    fn served_by(mut step: RunStepUsage, provider: &str, model: &str) -> RunStepUsage {
        step.provider = Some(provider.into());
        step.model = Some(model.into());
        step.fallback_reason = Some("was rate limited".into());
        step
    }

    fn run(source: RunSource) -> RunRecord {
        let mut run = RunRecord::running(
            RunStart {
                agent_id: "agent-a".into(),
                session_id: "chat:a".into(),
                source,
                source_ref: None,
                idempotency_key: None,
                text: "hi".into(),
                model: "claude-fable-5-1".into(),
                provider: Some("anthropic".into()),
                parent_run_id: None,
            },
            1_000,
        );
        run.id = "run_1".into();
        run.finished_at_ms = Some(9_000);
        run
    }

    #[test]
    fn usage_reporting_preserves_legacy_rows_and_capped_incomplete_calls() {
        let mut run = run(RunSource::Web);
        run.steps = vec![step("run_1:1", tokens(10, 5), 1_000, 5)];
        run.usage = tokens(10, 5);
        let legacy = usage_records_for_run(&run, &[]).remove(0);
        let json = serde_json::to_value(&legacy).unwrap();
        assert!(json.get("usageStatus").is_none());
        assert_eq!(serde_json::from_value::<UsageRecord>(json).unwrap(), legacy);
        run.steps[0].usage_status = Some(TokenUsageStatus::Known);
        run.usage_coverage.record(TokenUsageStatus::Known);
        run.usage_coverage.record(TokenUsageStatus::Unknown);
        let records = usage_records_for_run(&run, &[]);
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].total_tokens, 15);
        assert_eq!(records[0].cost_micros, legacy.cost_micros);
        assert_eq!(records[1].id, "run_1:rest");
        assert_eq!(records[1].usage_status, Some(TokenUsageStatus::Unknown));
        assert_eq!(records[1].cost_micros, None);
        run.usage_coverage.record(TokenUsageStatus::Known);
        run.usage.saturating_add(&tokens(1, 2));
        let rest = usage_records_for_run(&run, &[]).pop().unwrap();
        assert_eq!(rest.total_tokens, 3);
        assert_eq!(rest.usage_status, Some(TokenUsageStatus::Partial));
    }

    #[test]
    fn run_steps_become_one_record_each_with_the_runs_context() {
        let mut run = run(RunSource::Schedule);
        run.steps = vec![
            step("run_1:1", tokens(10, 5), 2_000, 300),
            step("run_1:2", tokens(20, 6), 0, 0),
        ];
        run.usage = tokens(30, 11);
        let records = usage_records_for_run(&run, &[]);
        assert_eq!(records.len(), 2);
        let first = &records[0];
        assert_eq!(first.id, "run_1:1");
        assert_eq!(first.agent_id, "agent-a");
        assert_eq!(first.session_id.as_deref(), Some("chat:a"));
        assert_eq!(first.run_id.as_deref(), Some("run_1"));
        assert_eq!(first.source, UsageSource::Automation);
        assert_eq!(
            (first.provider.as_str(), first.model.as_str()),
            ("anthropic", "claude-fable-5-1")
        );
        assert_eq!(
            (
                first.prompt_tokens,
                first.completion_tokens,
                first.total_tokens
            ),
            (10, 5, 15)
        );
        assert_eq!((first.created_at_ms, first.duration_ms), (2_000, 300));
        assert_eq!(first.pricing_source, PricingSource::Table);
        assert!(first.cost_micros.is_some());
        assert_eq!(
            records[1].created_at_ms, 1_000,
            "a step without timing falls back to the run's start"
        );

        run.provider = None;
        let records = usage_records_for_run(&run, &[]);
        assert_eq!(records[0].provider, "unknown");
        assert_eq!(records[0].pricing_source, PricingSource::Unknown);
        assert_eq!(records[0].cost_micros, None);
    }

    #[test]
    fn steps_answered_by_a_fallback_are_priced_at_the_fallback_model() {
        let mut run = run(RunSource::Web);
        run.steps = vec![
            served_by(
                step("run_1:1", tokens(1_000, 500), 2_000, 10),
                "openai",
                "gpt-x",
            ),
            served_by(
                step("run_1:2", tokens(1_000, 500), 3_000, 10),
                "anthropic",
                "claude-sonnet-5-5",
            ),
        ];
        run.usage = tokens(2_000, 1_000);
        let records = usage_records_for_run(&run, &[]);
        assert_eq!(records.len(), 2);
        assert_eq!(
            (records[0].provider.as_str(), records[0].model.as_str()),
            ("openai", "gpt-x")
        );
        assert_eq!(
            (records[1].provider.as_str(), records[1].model.as_str()),
            ("anthropic", "claude-sonnet-5-5")
        );
        let at_run_model = usage_record(
            &UsageCall {
                id: "x".into(),
                agent_id: "agent-a".into(),
                session_id: None,
                run_id: None,
                source: UsageSource::Chat,
                provider: "anthropic".into(),
                model: "claude-sonnet-5-5".into(),
                duration_ms: 0,
                created_at_ms: 0,
            },
            &tokens(1_000, 500),
            &[],
        );
        assert_eq!(
            records[1].cost_micros, at_run_model.cost_micros,
            "priced with the model that answered, not the run's"
        );
        assert_eq!(records[1].pricing_source, at_run_model.pricing_source);
    }

    #[test]
    fn old_steps_without_a_model_use_the_run_model() {
        let mut run = run(RunSource::Web);
        run.steps = vec![
            step("run_1:1", tokens(10, 5), 2_000, 10),
            served_by(step("run_1:2", tokens(10, 5), 3_000, 10), "openai", "gpt-x"),
        ];
        run.usage = tokens(20, 10);
        let records = usage_records_for_run(&run, &[]);
        assert_eq!(
            (records[0].provider.as_str(), records[0].model.as_str()),
            ("anthropic", "claude-fable-5-1")
        );
        assert_eq!(
            (records[1].provider.as_str(), records[1].model.as_str()),
            ("openai", "gpt-x")
        );
    }

    #[test]
    fn a_step_saved_before_fallbacks_still_reads() {
        // A fallback step's JSON carries the model fields; a legacy row
        // lacks them, and a step the primary answered writes none.
        let saved = serde_json::to_value(step("run_1:1", tokens(1, 1), 1, 2)).unwrap();
        assert!(saved.get("provider").is_none() && saved.get("fallbackReason").is_none());
        let step: RunStepUsage = serde_json::from_value(saved).unwrap();
        assert_eq!(step.provider, None);
        assert_eq!(step.model, None);
        assert_eq!(step.fallback_reason, None);

        let step = served_by(step, "openai", "gpt-x");
        let saved = serde_json::to_value(&step).unwrap();
        assert_eq!(saved["fallbackReason"], "was rate limited");
        assert_eq!(serde_json::from_value::<RunStepUsage>(saved).unwrap(), step);
    }

    #[test]
    fn a_zero_usage_step_makes_no_record() {
        let mut run = run(RunSource::Web);
        run.steps = vec![
            step("run_1:1", TokenUsage::default(), 2_000, 10),
            step("run_1:2", tokens(4, 1), 3_000, 10),
        ];
        run.usage = tokens(4, 1);
        let records = usage_records_for_run(&run, &[]);
        assert_eq!(
            records.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["run_1:2"]
        );
    }

    #[test]
    fn steps_past_the_cap_add_one_remainder_row() {
        let mut run = run(RunSource::Web);
        run.steps = vec![
            step("run_1:1", tokens(10, 10), 2_000, 1),
            step("run_1:2", tokens(10, 10), 3_000, 1),
            step("run_1:3", tokens(10, 10), 4_000, 1),
        ];
        run.usage = tokens(70, 30);
        let records = usage_records_for_run(&run, &[]);
        assert_eq!(records.len(), 4);
        let rest = records.last().unwrap();
        assert_eq!(rest.id, "run_1:rest");
        assert_eq!(rest.total_tokens, 40);
        assert_eq!((rest.prompt_tokens, rest.completion_tokens), (40, 0));
        assert_eq!((rest.duration_ms, rest.created_at_ms), (0, 9_000));
        assert_eq!(rest.source, UsageSource::Chat);
        assert_eq!(
            records.iter().map(|r| r.total_tokens).sum::<u64>(),
            run.usage.total_tokens,
            "totals match the run"
        );
    }

    #[test]
    fn no_remainder_when_the_steps_account_for_the_total() {
        let mut run = run(RunSource::Web);
        run.steps = vec![step("run_1:1", tokens(10, 10), 2_000, 1)];
        run.usage = tokens(10, 10);
        assert_eq!(usage_records_for_run(&run, &[]).len(), 1);
        run.usage = tokens(5, 5);
        assert_eq!(
            usage_records_for_run(&run, &[]).len(),
            1,
            "a run total below its steps saturates to no remainder"
        );
    }

    #[test]
    fn run_source_maps_to_usage_source() {
        for (source, expected) in [
            (RunSource::Web, UsageSource::Chat),
            (RunSource::Api, UsageSource::Api),
            (RunSource::Telegram, UsageSource::Telegram),
            (RunSource::Email, UsageSource::Email),
            (RunSource::Schedule, UsageSource::Automation),
            (RunSource::Job, UsageSource::Job),
            (RunSource::Delegation, UsageSource::Helper),
            (RunSource::Peer, UsageSource::Helper),
        ] {
            assert_eq!(UsageSource::from(source), expected);
        }
        assert_eq!(UsageSource::Compaction.as_str(), "compaction");
        assert_eq!(
            serde_json::to_value(UsageSource::Automation).unwrap(),
            "automation"
        );
    }

    #[test]
    fn constants() {
        assert_eq!(DEFAULT_USAGE_RANGE_DAYS, 30);
        assert_eq!(MAX_USAGE_RANGE_DAYS, 366);
        assert_eq!(DEFAULT_RECORDS_LIMIT, 50);
        assert_eq!(MAX_RECORDS_LIMIT, 200);
        assert_eq!(USAGE_SCAN_PAGE, 2_000);
        assert_eq!(MAX_SUMMARY_ROWS, 200_000);
        assert_eq!(MAX_SESSION_GROUPS, 20);
        assert_eq!(MAX_CSV_ROWS, 100_000);
        assert_eq!(USAGE_QUEUE_MAX, 10_000);
        assert_eq!(HISTORY_USAGE_BATCH, 500);
    }

    #[test]
    fn a_record_serializes_camel_case_with_null_for_absent_values() {
        let record = usage_record(
            &UsageCall {
                id: "u1".into(),
                agent_id: "a".into(),
                session_id: None,
                run_id: None,
                source: UsageSource::Title,
                provider: "chatgpt".into(),
                model: "gpt-5".into(),
                duration_ms: 5,
                created_at_ms: 7,
            },
            &tokens(1, 1),
            &[],
        );
        let json = serde_json::to_value(&record).unwrap();
        assert_eq!(json["sessionId"], serde_json::Value::Null);
        assert_eq!(json["costMicros"], serde_json::Value::Null);
        assert_eq!(json["pricingSource"], "subscription");
        assert_eq!(json["source"], "title");
        assert_eq!(serde_json::from_value::<UsageRecord>(json).unwrap(), record);
    }
}
