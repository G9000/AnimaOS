use super::DaemonState;
use crate::app::SharedDaemonState;
use crate::memory_store::MemoryMutation;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AgentLifecycle {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) personality_undo: BTreeMap<String, PersonalityUndo>,
    #[serde(default)]
    pub(crate) archived: BTreeSet<String>,
    #[serde(default)]
    pub(crate) resets: BTreeMap<String, ResetRecord>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct PersonalityUndo {
    pub(crate) content: String,
    pub(crate) revision: String,
}

impl AgentLifecycle {
    pub(crate) fn is_empty(&self) -> bool {
        self.personality_undo.is_empty() && self.archived.is_empty() && self.resets.is_empty()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ResetRecord {
    pub(crate) token: String,
    pub(crate) stage: ResetStage,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) private_ids: Vec<String>,
    pub(crate) main_session_id: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ResetStage {
    Memory,
    Personality,
    Complete,
}

impl DaemonState {
    fn lifecycle_owner<'a>(&'a self, id: &'a str) -> &'a str {
        self.agents
            .get(id)
            .and_then(|runtime| crate::agent_runs::config_helper_parent(runtime.config()))
            .unwrap_or(id)
    }

    pub(crate) fn is_agent_archived(&self, id: &str) -> bool {
        self.agent_lifecycle
            .archived
            .contains(self.lifecycle_owner(id))
    }

    pub(crate) fn is_agent_paused(&self, id: &str) -> bool {
        let owner = self.lifecycle_owner(id);
        self.agent_lifecycle.archived.contains(owner)
            || self
                .agent_lifecycle
                .resets
                .get(owner)
                .is_some_and(|r| r.stage != ResetStage::Complete)
    }

    pub(crate) fn agent_helpers(&self, id: &str) -> Vec<String> {
        let mut helpers: Vec<_> = self
            .agents
            .values()
            .filter(|runtime| crate::agent_runs::config_helper_parent(runtime.config()) == Some(id))
            .map(|runtime| runtime.id().to_string())
            .collect();
        helpers.sort_unstable();
        helpers
    }

    pub(crate) fn agent_work_in_progress(&self, id: &str) -> bool {
        use crate::jobs::AgentJobStatus;
        self.in_flight_runs(id) > 0
            || self.runs.has_active_assignment(id)
            || self.learning.has_active_agent(id)
            || self.memory_maintenance.has_active_agent(id)
            || self.task_regressions.has_active_agent(id)
            || self.mail_drafts.values().any(|draft| {
                draft.state == crate::connectors::mail::DraftState::Sending
                    && self
                        .mail_records
                        .get(&draft.connector_id)
                        .is_some_and(|row| row.connector.agent_id == id)
            })
            || self.calendar_writes.values().any(|write| {
                write.agent_id == id
                    && write.sending_since_ms.is_some()
                    && !write.state.is_terminal()
            })
            || self.jobs.values().any(|job| {
                job.agent_id == id
                    && matches!(
                        job.status,
                        AgentJobStatus::Running | AgentJobStatus::PendingDelegations
                    )
            })
    }

    pub(crate) fn agent_delivery_in_progress(&self, id: &str) -> bool {
        use crate::connectors::discord::model::DiscordDeliveryState;
        self.outbound
            .values()
            .any(|record| record.agent_id == id && !record.delivery_state.is_settled())
            || self.discord_outbound.values().any(|record| {
                record.agent_id == id
                    && (record.delivery_state.awaits_delivery()
                        || record.delivery_state == DiscordDeliveryState::Sending)
            })
            || self
                .inbound
                .values()
                .any(|record| record.agent_id == id && !record.processing_state.is_terminal())
            || self
                .discord_inbound
                .values()
                .any(|record| record.agent_id == id && !record.processing_state.is_terminal())
    }

    pub(crate) fn clear_memory_history(&mut self, id: &str, erase: bool) {
        self.memory_maintenance
            .sources
            .retain(|_, source| source.agent_id != id);
        self.memory_maintenance
            .operations
            .retain(|_, op| op.agent_id != id);
        if erase {
            self.memory_maintenance.policies.remove(id);
        }
        self.learning.clear_memory_sources(id, erase);
    }

    pub(crate) fn resume_removed_agent_records(&mut self) {
        let removed: BTreeSet<_> = self
            .pending_history_deletions
            .iter()
            .filter(|d| d.session_id.is_none() && !self.agents.contains_key(&d.agent_id))
            .map(|d| d.agent_id.clone())
            .collect();
        for id in removed {
            self.erase_removed_agent_records(&id);
        }
    }

    /// Idempotent after durable roster removal. The history deletion receipt
    /// remains pending until this change and the private store both commit.
    pub(crate) fn erase_removed_agent_records(&mut self, id: &str) {
        if self.agents.contains_key(id) {
            return;
        }
        self.agent_lifecycle.archived.remove(id);
        self.agent_lifecycle.resets.remove(id);
        self.clear_memory_history(id, true);
        self.skills.erase_agent_proposals(id);
        self.task_regressions.erase_agent(id);
        self.approvals.erase_agent(id);
        self.autonomy.restore(id, None);
        self.legacy_process_grants
            .retain(|grant| grant.agent_id != id);
        self.tool_grants_applied.remove(id);
        self.clarifications.erase_agent(id);
        self.standing_intents
            .intents
            .retain(|_, item| item.agent_id != id);
        self.standing_intents
            .changes
            .retain(|_, item| item.after.agent_id != id);
        self.standing_intents
            .admissions
            .retain(|item| item.agent_id != id);
        self.doctor
            .repairs
            .retain(|_, repair| repair.before.agent_id != id);
        self.automation_events.erase_agent(id);
        self.schedule_fires.erase_agent(id);
        self.published_files.erase_agent_drafts(id);
        self.calendar_writes
            .retain(|_, record| record.agent_id != id);
        self.calendar_connectors
            .retain(|_, record| record.agent_id != id);
        let mail_ids: BTreeSet<_> = self
            .mail_records
            .iter()
            .filter(|(_, record)| record.connector.agent_id == id)
            .map(|(key, _)| key.clone())
            .collect();
        self.mail_drafts
            .retain(|_, draft| !mail_ids.contains(&draft.connector_id));
        self.mail_records.retain(|key, _| !mail_ids.contains(key));
        self.inbound.retain(|_, r| r.agent_id != id);
        self.outbound.retain(|_, r| r.agent_id != id);
        self.discord_inbound.retain(|_, r| r.agent_id != id);
        self.discord_outbound.retain(|_, r| r.agent_id != id);
        self.jobs.retain(|_, job| job.agent_id != id);
        self.workflows.retain(|_, workflow| workflow.agent_id != id);
        self.workflow_templates
            .retain(|_, template| template.agent_id != id);
        self.account_workflows
            .rules
            .retain(|_, rule| rule.agent_id != id);
        self.account_workflows
            .events
            .retain(|event| event.agent_id != id);
        self.connected_search
            .sources
            .retain(|_, source| source.agent_id != id);
        self.skill_ledger.retain(|entry| entry.agent_id != id);
        self.skill_evaluations
            .reports
            .retain(|report| report.agent_id != id);
    }
}

/// A reset retries its original cohort. Permanent erasure instead sweeps all
/// current private records, including old superseded and archived notes.
pub(crate) async fn erase_memory(
    daemon: &SharedDaemonState,
    id: &str,
    reset_ids: Option<&[String]>,
) -> Result<(), String> {
    let (memory, embeddings, storage, workspace, publications) = {
        let state = daemon.read().await;
        state.ensure_profile_owned().map_err(|e| e.to_string())?;
        if state.memory_publications_unavailable.is_some() {
            return Err(
                "Local publication storage is unavailable. Restore it and resume cleanup.".into(),
            );
        }
        (
            state.memory_handle(),
            state.memory_embeddings_handle(),
            state.memory_store_config(),
            state.workspace.as_ref().map(|w| w.root_path.clone()),
            state.memory_publications.clone(),
        )
    };
    let mut manager = memory.write().await;
    let ids = manager
        .private_memory_ids(id)
        .into_iter()
        .filter(|key| reset_ids.is_none_or(|cohort| cohort.binary_search(key).is_ok()))
        .collect::<Vec<_>>();
    if let Some(publications) = publications {
        let agent = id.to_string();
        let cohort = reset_ids.map(<[String]>::to_vec);
        publications
            .db(move |store| store.erase_local(&agent, cohort.as_deref()))
            .await
            .map_err(|_| {
                "Local publication cleanup is pending. Wait for any active publication and resume."
                    .to_string()
            })?;
    }
    if !ids.is_empty() {
        let mut mutation = MemoryMutation::new(&mut manager);
        mutation.erase_private_memories(id, &ids);
        embeddings.write().await.remove_memories(&ids)?;
        mutation
            .persist_local_erasure(storage.as_ref())
            .await
            .map_err(|e| format!("Memory cleanup could not be verified. {e}"))?;
    }
    if ids.iter().any(|key| manager.get_ref(key).is_some()) {
        return Err("Some private notes are still present. Resume cleanup.".into());
    }
    if let Some(store) = storage.as_ref() {
        let saved = crate::memory_store::load_memory_snapshot(store)
            .await
            .map_err(|e| format!("Could not verify the saved memory store. {e}"))?;
        let residue = match saved {
            None => !ids.is_empty(),
            Some(snapshot) => snapshot.memories.iter().any(|row| {
                row.agent_id == id
                    && row.scope != anima_memory::MemoryScope::Shared
                    && reset_ids.is_none_or(|approved| approved.binary_search(&row.id).is_ok())
            }),
        };
        if residue {
            return Err(
                "Private memory cleanup could not be verified on disk. Resume cleanup.".into(),
            );
        }
    }
    crate::core_memory::files::write_copies_checked(workspace.as_deref(), &manager, id).map_err(
        |e| format!("The memory store is clear, but generated memory files need cleanup. {e}"),
    )?;
    Ok(())
}
