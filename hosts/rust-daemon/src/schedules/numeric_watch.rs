//! Scheduled public JSON observations that do not invoke a model.

use std::collections::BTreeMap;

use anima_core::{Content, DataValue, Message, MessageRole, ToolCall};
use serde::{Deserialize, Serialize};
use serde_json::{Number, Value};

use super::{
    goal_checks::GoalCheck, ScheduleError, ScheduleOutcomeStatus, ScheduledPromptRecord,
    SchedulerInner,
};
use crate::approvals::Verdict;
use crate::state::DaemonState;

const MAX_WATCH_MS: u64 = 30 * 24 * 60 * 60 * 1000;
const MAX_NUMBER: f64 = 1_000_000_000_000.0;
pub(crate) const EXPIRED: &str = "watch_expired";
pub(crate) const UNREADABLE: &str = "watch_source_unreadable";
pub(crate) const ACCESS: &str = "watch_access_unavailable";

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NumericWatch {
    url: String,
    pointer: String,
    operator: Operator,
    threshold: Number,
    pub(crate) expires_at_ms: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Operator {
    Below,
    AtMost,
    Above,
    AtLeast,
}

impl NumericWatch {
    pub(super) fn capture(
        value: &DataValue,
        record: &ScheduledPromptRecord,
    ) -> Result<Self, ScheduleError> {
        let invalid = || {
            ScheduleError::Invalid("A watch requires a public HTTPS JSON URL, a JSON pointer, a numeric comparison, and an expiry within 30 days that follows the first check")
        };
        let DataValue::Object(fields) = value else {
            return Err(invalid());
        };
        let (
            Some(DataValue::String(url)),
            Some(DataValue::String(pointer)),
            Some(DataValue::String(operator)),
            Some(DataValue::Number(threshold)),
            Some(expires_at_ms),
        ) = (
            fields.get("url"),
            fields.get("pointer"),
            fields.get("operator"),
            fields.get("threshold"),
            super::goal_checks::number(fields.get("expiresAtMs"), (1_u64 << 53) - 1),
        )
        else {
            return Err(invalid());
        };
        if fields.len() != 5 {
            return Err(invalid());
        }
        let operator = match operator.as_str() {
            "below" => Operator::Below,
            "atMost" => Operator::AtMost,
            "above" => Operator::Above,
            "atLeast" => Operator::AtLeast,
            _ => return Err(invalid()),
        };
        let watch = Self {
            url: Self::source_url(url).map_err(|_| invalid())?.to_string(),
            pointer: pointer.clone(),
            operator,
            threshold: Number::from_f64(*threshold).ok_or_else(invalid)?,
            expires_at_ms,
        };
        if !watch.valid_for(record) || watch.expires_at_ms <= record.next_due_at_ms {
            return Err(invalid());
        }
        Ok(watch)
    }

    fn source_url(raw: &str) -> Result<reqwest::Url, ()> {
        if raw.len() > 2048 {
            return Err(());
        }
        let url = reqwest::Url::parse(raw).map_err(|_| ())?;
        if url.scheme() != "https" || url.fragment().is_some() {
            return Err(());
        }
        crate::tools::web::ssrf::reject_url(&url).map_err(|_| ())?;
        Ok(url)
    }

    pub(super) fn valid_for(&self, record: &ScheduledPromptRecord) -> bool {
        !matches!(record.trigger, super::ScheduleTrigger::Event { .. })
            && self.expires_at_ms > record.created_at_ms
            && self.expires_at_ms - record.created_at_ms <= MAX_WATCH_MS
            && Self::source_url(&self.url).is_ok()
            && self.pointer.starts_with('/')
            && self.pointer.len() <= 256
            && !self.pointer.chars().any(char::is_control)
            && self
                .threshold
                .as_f64()
                .is_some_and(|v| v.abs() <= MAX_NUMBER)
    }

    pub(super) fn permitted(&self, state: &DaemonState, record: &ScheduledPromptRecord) -> bool {
        let Some(agent) = state.agents.get(&record.agent_id) else {
            return false;
        };
        // Scheduled polls use durable policy and rules, without chat allowances.
        let call = ToolCall {
            id: String::new(),
            name: "web_fetch".into(),
            args: BTreeMap::from([("url".into(), DataValue::String(self.url.clone()))]),
        };
        agent.config().allows_tool("web_fetch")
            && crate::approvals::evaluate(
                &state.approvals.policy(&record.agent_id),
                &state.approvals.rules_for(&record.agent_id),
                &[],
                &call,
            ) == Verdict::Allow
    }

    pub(crate) fn condition(&self) -> String {
        let relation = match self.operator {
            Operator::Below => "below",
            Operator::AtMost => "at or below",
            Operator::Above => "above",
            Operator::AtLeast => "at or above",
        };
        format!(
            "{} is {relation} {} at {}",
            self.pointer, self.threshold, self.url
        )
    }

    fn observe(&self, document: &Value) -> Observation {
        let Some(number) = document.pointer(&self.pointer).and_then(Value::as_number) else {
            return Observation::Failed(UNREADABLE);
        };
        let Some(observed) = number.as_f64().filter(|v| v.abs() <= MAX_NUMBER) else {
            return Observation::Failed(UNREADABLE);
        };
        let Some(threshold) = self.threshold.as_f64() else {
            return Observation::Failed(UNREADABLE);
        };
        let matches = match self.operator {
            Operator::Below => observed < threshold,
            Operator::AtMost => observed <= threshold,
            Operator::Above => observed > threshold,
            Operator::AtLeast => observed >= threshold,
        };
        if matches {
            Observation::Match(number.clone())
        } else {
            Observation::NoMatch
        }
    }
}

enum Observation {
    Match(Number),
    NoMatch,
    Expired,
    Failed(&'static str),
}

pub(super) fn expired(record: &ScheduledPromptRecord, now: u64) -> bool {
    record
        .goal_check
        .as_ref()
        .and_then(|check| check.watch.as_ref())
        .is_some_and(|watch| now >= watch.expires_at_ms)
}

fn current_claim(state: &DaemonState, record: &ScheduledPromptRecord) -> bool {
    state.schedules.get(&record.id).is_some_and(|saved| {
        super::unresolved_occurrence(saved) && saved.last_fired == record.last_fired
    })
}

pub(super) async fn run(
    inner: &SchedulerInner,
    record: &ScheduledPromptRecord,
    check: &GoalCheck,
    watch: &NumericWatch,
    now: u64,
) -> Result<(), ScheduleError> {
    let allowed = {
        let state = inner.state.read().await;
        current_claim(&state, record)
            && check.current(&state, &record.agent_id)
            && state.schedules[&record.id]
                .goal_check
                .as_ref()
                .is_some_and(|saved| !saved.cancelled)
            && watch.permitted(&state, record)
    };
    let observed = if expired(record, now.max(super::now_ms())) {
        Observation::Expired
    } else if !allowed {
        Observation::Failed(ACCESS)
    } else {
        match fetch(inner, &watch.url).await {
            Ok(document) => watch.observe(&document),
            Err(()) => Observation::Failed(UNREADABLE),
        }
    };

    let _transaction = inner.runs.control_plane_transaction().await;
    let mut state = inner.state.write().await;
    if !current_claim(&state, record) {
        return Ok(());
    }
    let finished = now.max(super::now_ms());
    let (status, code) = if !check.current(&state, &record.agent_id)
        || state.schedules[&record.id]
            .goal_check
            .as_ref()
            .is_some_and(|saved| saved.cancelled)
    {
        (ScheduleOutcomeStatus::Stopped, None)
    } else if expired(record, finished) {
        (ScheduleOutcomeStatus::Silent, Some(EXPIRED))
    } else if !watch.permitted(&state, record) {
        (ScheduleOutcomeStatus::Failed, Some(ACCESS))
    } else {
        match observed {
            Observation::Match(number) => {
                stage_match(&mut state, record, check, watch, &number, finished);
                (ScheduleOutcomeStatus::Spoke, None)
            }
            Observation::NoMatch => (ScheduleOutcomeStatus::Silent, None),
            Observation::Expired => (ScheduleOutcomeStatus::Silent, Some(EXPIRED)),
            Observation::Failed(code) => (ScheduleOutcomeStatus::Failed, Some(code)),
        }
    };
    let undo = state
        .record_automation_outcome(
            &record.id,
            super::ScheduleSafeOutcome {
                status,
                occurred_at_ms: finished,
                error_code: code.map(str::to_owned),
            },
            None,
            finished,
        )
        .ok_or(ScheduleError::NotFound)?;
    let posts = state.take_side_posts();
    if state.control_plane_persist_request().save().await.is_err() {
        state.revert_side_posts(posts);
        state.undo_automation_outcome(undo);
        return Err(ScheduleError::Persistence);
    }
    state.publish_saved_side_posts(posts);
    state.publish_automation_updated(&record.agent_id, &record.id, false);
    Ok(())
}

async fn fetch(_inner: &SchedulerInner, url: &str) -> Result<Value, ()> {
    #[cfg(test)]
    if let Some(result) = _inner.watch_test_response.lock().await.take() {
        return Ok(result);
    }
    crate::tools::web::fetch_watch_json(url).await
}

fn stage_match(
    state: &mut DaemonState,
    record: &ScheduledPromptRecord,
    check: &GoalCheck,
    watch: &NumericWatch,
    number: &Number,
    now: u64,
) {
    let Some(session) = state.sessions.get(&record.agent_id, &check.session_id) else {
        return;
    };
    let Some(fire) = &record.last_fired else {
        return;
    };
    let text = format!(
        "Watch matched. The observed value was {number}. [Source](<{}>)",
        watch.url
    );
    let metadata = BTreeMap::from([
        ("goalId".into(), DataValue::String(check.goal_id.clone())),
        ("automationId".into(), DataValue::String(record.id.clone())),
        ("body".into(), DataValue::String(text.clone())),
    ]);
    let message = Message {
        id: format!("watch-match:{}", fire.run_idempotency_key),
        room_id: session.room_id().into(),
        agent_id: record.agent_id.clone(),
        role: MessageRole::Assistant,
        created_at_ms: now,
        content: Content {
            text,
            metadata: Some(metadata),
            ..Default::default()
        },
    };
    state.stage_side_post(&record.agent_id, &check.session_id, message);
}
