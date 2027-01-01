//! Recheck host-owned identities without copying run inputs, replies or file contents.
use std::collections::BTreeMap;
use std::path::PathBuf;

use anima_core::outcomes::{OutcomeCriterion, OutcomeStatus, OutcomeVerdict};
use anima_core::skill_learning::{SkillExperience, SkillUseStatus};
use serde::Serialize;

use crate::control_plane_store::ControlPlaneStoreConfig;
use crate::runs::{RunRecord, RunStatus};
use crate::skills::{package, service::blocking, skill_hash, SkillError, SkillRecord, SkillStatus};
use crate::state::DaemonState;

pub(super) fn digest(value: impl Serialize) -> String {
    skill_hash(&serde_json::to_vec(&value).expect("serializable skill feedback identity"))
}

fn profile(state: &DaemonState) -> String {
    match state
        .control_plane_store
        .as_ref()
        .map(|store| store.store())
    {
        Some(ControlPlaneStoreConfig::Json(path)) => {
            digest(("json", path.as_os_str().as_encoded_bytes()))
        }
        Some(ControlPlaneStoreConfig::Postgres(pool)) => {
            let options = pool.connect_options();
            digest((
                "postgres",
                options.get_host(),
                options.get_port(),
                options.get_database(),
                options.get_username(),
            ))
        }
        Some(ControlPlaneStoreConfig::Owned { .. }) => unreachable!(),
        None => digest("local-memory"),
    }
}

pub(super) fn session_scope(
    state: &DaemonState,
    workspace: &str,
    run: &RunRecord,
) -> Option<String> {
    let agent = state.agents.get(&run.agent_id)?;
    let session = state.sessions.get(&run.agent_id, &run.session_id)?;
    if session.pending_clear_run_id.is_some()
        || run.parent_run_id.is_some()
        || run.async_helper.is_some()
        || crate::agent_runs::is_helper_config(agent.config())
        || !crate::learning::owner_source(state, run)
        || state.pending_history_deletions.iter().any(|row| {
            row.agent_id == run.agent_id
                && row
                    .session_id
                    .as_ref()
                    .is_none_or(|id| id == &run.session_id)
        })
    {
        return None;
    }
    Some(digest((
        "skill-owner-v1",
        profile(state),
        workspace,
        &run.agent_id,
        &run.session_id,
        session.created_at_ms,
        session.clear_generation,
        session.saved_binding_revision,
    )))
}

pub(crate) fn binding(
    state: &DaemonState,
    workspace: &str,
    run: &RunRecord,
    record: &SkillRecord,
    entry: &SkillExperience,
) -> Option<String> {
    if entry.agent_id != run.agent_id
        || entry.session_id != run.session_id
        || entry.run_id != run.id
        || !record.enabled
        || !crate::community_bundles::runnable_skill(state, &record.slug)
        || (run.effective_input().skill.as_ref() != Some(&record.slug)
            && !state
                .agents
                .get(&run.agent_id)?
                .config()
                .allows_tool("load_skill"))
    {
        return None;
    }
    let scope = session_scope(state, workspace, run)?;
    Some(digest((
        scope,
        &run.id,
        run.created_at_ms,
        run.source,
        &run.source_ref,
        &record.slug,
        &entry.version,
        entry.loaded_at_ms,
    )))
}

pub(in crate::skills) fn eligible(
    state: &DaemonState,
    workspace: &str,
    run: &RunRecord,
    record: &SkillRecord,
    entry: &SkillExperience,
) -> bool {
    let status = match run.status {
        RunStatus::Completed => SkillUseStatus::Completed,
        RunStatus::Failed => SkillUseStatus::Failed,
        RunStatus::Cancelled | RunStatus::Interrupted => SkillUseStatus::Cancelled,
        _ => return false,
    };
    entry.status == status
        && entry.feedback_scope.is_some()
        && entry.feedback_scope == binding(state, workspace, run, record, entry)
}

pub(in crate::skills) async fn lookup(
    state: &crate::app::SharedDaemonState,
    id: &str,
) -> Result<Option<RunRecord>, SkillError> {
    let history = {
        let guard = state.read().await;
        if let Some(run) = guard.runs.get(id) {
            return Ok(Some(run.clone()));
        }
        guard.history.store()
    };
    history
        .get_run(id)
        .await
        .map_err(|_| SkillError::Unavailable("Skill feedback history is unavailable".into()))
}

pub(in crate::skills) struct Packages {
    pub workspace: String,
    hashes: BTreeMap<String, String>,
}

impl Packages {
    pub async fn read(root: PathBuf, slugs: Vec<String>) -> Result<Self, SkillError> {
        blocking(move || {
            let workspace =
                crate::tool_results::workspace_key(&root).map_err(SkillError::Unavailable)?;
            let hashes = slugs
                .into_iter()
                .filter_map(|slug| {
                    let package = package::read_package(&root, &slug).ok()??;
                    Some((slug, package.hash()))
                })
                .collect();
            Ok(Self { workspace, hashes })
        })
        .await?
    }

    pub fn stale(&self, record: &SkillRecord, entry: &SkillExperience) -> bool {
        entry.stale
            || entry.version != record.approved_hash
            || record.status != SkillStatus::Active
            || self.hashes.get(&record.slug) != Some(&entry.version)
    }
}

pub(super) fn output_check(run: &RunRecord) -> Option<super::OutputCheck> {
    let outcome = run.outcome.as_ref()?;
    outcome.validate().ok()?;
    let iteration = outcome.iterations.last()?;
    if outcome.root_run_id != run.id
        || outcome.task_sha256 != crate::outcomes::task_hash(run)
        || iteration.semantic_sha256 != outcome.semantic_sha256()
        || outcome.terminal_reply_sha256.as_ref() != Some(&iteration.reply_sha256)
    {
        return None;
    }
    let mut checks = iteration
        .observations
        .iter()
        .filter(|observation| {
            outcome.definition.criteria.iter().any(|criterion| {
                criterion.id() == observation.criterion_id
                    && (criterion.path().is_some()
                        || matches!(criterion, OutcomeCriterion::ArchivedInspection { .. }))
            })
        })
        .map(|observation| observation.verdict);
    let first = checks.next()?;
    let verdict = checks.fold(first, |left, right| match (left, right) {
        (OutcomeVerdict::NotMet, _) | (_, OutcomeVerdict::NotMet) => OutcomeVerdict::NotMet,
        (OutcomeVerdict::Inconclusive, _) | (_, OutcomeVerdict::Inconclusive) => {
            OutcomeVerdict::Inconclusive
        }
        _ => OutcomeVerdict::Met,
    });
    // Failed checks can withhold the reply. Only a committed reply can earn a passing verdict.
    if outcome.terminal_reply_sha256 != run.reply_sha256 {
        let withheld = run.status == RunStatus::Failed
            && run.stop.is_none()
            && run.reply_message_id.is_none()
            && run.reply_sha256.is_none()
            && matches!(
                outcome.status,
                OutcomeStatus::Exhausted | OutcomeStatus::NeedsReview
            );
        if !withheld || verdict == OutcomeVerdict::Met {
            return None;
        }
    }
    Some(super::OutputCheck {
        report_sha256: outcome.report_sha256.clone()?,
        verdict,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runs::{RunSource, RunStart};
    use serde_json::json;

    #[test]
    fn feedback_saved_in_a_chat_that_left_a_project_keeps_its_scope() {
        let mut state = DaemonState::new();
        let agent = state
            .create_agent(crate::agent_runs::test_support::companion_config("Owner"))
            .unwrap()
            .state
            .id;
        state.sessions.insert(
            serde_json::from_value(json!({
                "id": "chat:old", "agentId": agent, "kind": "chat", "origin": "web",
                "title": "Old chat", "titleSource": "owner", "createdAtMs": 1,
                "lastActivityAtMs": 1, "projectBindingRevision": 4,
            }))
            .unwrap(),
        );
        let run = RunRecord::running(
            RunStart {
                agent_id: agent.clone(),
                session_id: "chat:old".into(),
                source: RunSource::Web,
                source_ref: None,
                idempotency_key: None,
                text: "Hello".into(),
                model: "fixture".into(),
                provider: None,
                parent_run_id: None,
            },
            1,
        );
        let saved = digest((
            "skill-owner-v1",
            digest("local-memory"),
            "workspace",
            &agent,
            "chat:old",
            1u64,
            0u64,
            4u64,
        ));
        assert_eq!(session_scope(&state, "workspace", &run), Some(saved));
    }
}
