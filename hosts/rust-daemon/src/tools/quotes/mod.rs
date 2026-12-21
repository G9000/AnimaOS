//! An explicit, single-order comparison in a direct owner conversation.
//! The only possible actions are native reads of the two requested paths.
pub(crate) mod first_task;
mod parse;
mod report;
mod source;
#[cfg(test)]
mod tests;

use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use anima_core::{
    runtime::LocalTurn, CancelSignal, Content, DataValue, TaskResult, TaskStatus, ToolCall,
    ToolDescriptor,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};

use super::{credential_paths, handoff, workspace_bytes::WorkspaceBytes};
use crate::{
    agent_runs::chat_controls::validate_owner_chat,
    app::SharedDaemonState,
    attachments::documents::{source_read::read_retained, MAX_DOCUMENT_INPUT_BYTES},
    runs::{ActionStatus, RunLink, RunRecord, RunSource},
    state::DaemonState,
};
pub(super) use parse::reader;
use parse::{Offer, Request};
use report::Row;

const UNAVAILABLE: &str = "The comparison is unavailable. Compare the current files again.";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Report {
    generation: u64,
    workspace: Option<String>,
    rows: [Row; 2],
}

pub(crate) struct Turn {
    state: SharedDaemonState,
    link: RunLink,
    request: Request,
    cancel: CancelSignal,
    grants: Option<uuid::Uuid>,
    report: Mutex<Report>,
}

fn call_id(index: usize) -> String {
    format!("quote-source-{}", index + 1)
}

impl Turn {
    pub(crate) async fn prepare(
        state: &SharedDaemonState,
        run: &RunRecord,
        cancel: CancelSignal,
    ) -> Option<Arc<Self>> {
        let input = run.effective_input();
        if !input.attachment_ids.is_empty()
            || input.skill.is_some()
            || input.document_edit_context.is_some()
            || run.recovery_of.is_some()
        {
            return None;
        }
        let request = Request::parse(&input.text)?;
        let link = RunLink {
            agent_id: run.agent_id.clone(),
            session_id: run.session_id.clone(),
            run_id: run.id.clone(),
        };
        let guard = state.read().await;
        let session = validate_owner_chat(&guard, &link).ok()?;
        let workspace = guard
            .workspace
            .as_ref()
            .and_then(|w| crate::tool_results::workspace_key(&w.root_path).ok());
        let report = Report {
            generation: session.clear_generation,
            workspace,
            rows: request.paths.clone().map(|path| Row {
                path,
                version: None,
                offer: Offer::default(),
            }),
        };
        Some(Arc::new(Self {
            state: state.clone(),
            request,
            cancel,
            grants: guard.handoff_grants.get(&link.agent_id).copied(),
            link,
            report: Mutex::new(report),
        }))
    }

    pub(crate) fn paths(&self) -> &[String; 2] {
        &self.request.paths
    }

    pub(super) fn observe(&self, call: &ToolCall, result: &mut TaskResult<Content>) {
        let Some(content) = result
            .data
            .as_mut()
            .filter(|_| result.status == TaskStatus::Success && result.error.is_none())
        else {
            return;
        };
        let source = source::capture(call, content);
        // Keep raw supplier text out of subsequent model context.
        *content = Content {
            text: "Read local quote for comparison.".into(),
            ..Default::default()
        };
        let Some(source) = source else { return };
        let Some(index) = self.paths().iter().enumerate().position(|(i, path)| {
            call.id == call_id(i)
                && call.name == reader(path)
                && matches!(call.args.get("file_path"), Some(DataValue::String(p)) if p == path)
        }) else {
            return;
        };
        let offer = Offer::extract(&source, &self.request);
        let mut report = self.report.lock().unwrap_or_else(|e| e.into_inner());
        report.rows[index].version = Some(source.sha256);
        report.rows[index].offer = offer;
    }

    pub(crate) fn snapshot(&self) -> Box<Report> {
        Box::new(
            self.report
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
        )
    }
}

#[async_trait::async_trait]
impl LocalTurn for Turn {
    fn calls(&self, tools: &[ToolDescriptor]) -> Vec<ToolCall> {
        self.paths()
            .iter()
            .enumerate()
            .filter_map(|(i, path)| {
                let name = reader(path);
                tools.iter().any(|t| t.name == name).then(|| ToolCall {
                    name: name.into(),
                    id: call_id(i),
                    args: BTreeMap::from([(
                        "file_path".to_string(),
                        DataValue::String(path.clone()),
                    )]),
                })
            })
            .collect()
    }

    async fn reply(&self) -> Content {
        let report = self.snapshot();
        let Some(view) = report.review(&self.state, &self.link, "", Some(self)).await else {
            return Content {
                text: UNAVAILABLE.to_string(),
                ..Default::default()
            };
        };
        let mut text = view.markdown;
        if let Some(draft) = view.draft {
            text.push_str("\n\n**Unsent local reply**\n\n");
            text.push_str(&draft);
        }
        Content {
            text,
            metadata: Some(BTreeMap::from([(
                "quoteComparison".to_string(),
                DataValue::Bool(true),
            )])),
            ..Default::default()
        }
    }
}

struct Access {
    root: Option<PathBuf>,
    paths: [Option<String>; 2],
}

impl Report {
    fn access(&self, state: &DaemonState, link: &RunLink, active: Option<&Turn>) -> Option<Access> {
        let agent = state.agents.get(&link.agent_id)?;
        let run = state.runs.get(&link.run_id)?;
        let session = state.sessions.get(&link.agent_id, &link.session_id)?;
        if run.agent_id != link.agent_id
            || run.session_id != link.session_id
            || !matches!(run.source, RunSource::Web | RunSource::Api)
            || run.parent_run_id.is_some()
            || run.system_followup.unwrap_or(false)
            || crate::agent_runs::is_helper_config(agent.config())
            || session.archived
            || session.pending_clear_run_id.is_some()
            || session.clear_generation != self.generation
            || state.pending_history_deletions.iter().any(|d| {
                d.agent_id == link.agent_id
                    && d.session_id
                        .as_deref()
                        .is_none_or(|id| id == link.session_id)
            })
            || crate::projects::current_authorized_witness(state, run).is_err()
        {
            return None;
        }
        if let Some(turn) = active {
            validate_owner_chat(state, link).ok()?;
            if state.handoff_grants.get(&link.agent_id).copied() != turn.grants {
                return None;
            }
        } else if !run.status.is_terminal()
            || run.quote_comparison.as_deref() != Some(self)
            || run.reply_message_id.is_none()
        {
            return None;
        }
        let current = Request::parse(&run.effective_input().text)?;
        let root = state.workspace.as_ref().map(|w| w.root_path.clone());
        let paths = std::array::from_fn(|i| {
            let row = &self.rows[i];
            let name = reader(&row.path);
            let receipt = run.action_receipts.iter().any(|r| {
                r.status == ActionStatus::Succeeded
                    && r.tool_call_id == call_id(i)
                    && r.name == name
            });
            (row.version.is_some()
                && row.path == current.paths[i]
                && receipt
                && agent.config().allows_tool(name)
                && state.tool_registry.lookup(name).is_some())
            .then(|| row.path.clone())
        });
        Some(Access { root, paths })
    }

    async fn review<'a>(
        &'a self,
        state: &SharedDaemonState,
        link: &'a RunLink,
        message: &'a str,
        active: Option<&Turn>,
    ) -> Option<report::Comparison<'a>> {
        let access = self.access(&*state.read().await, link, active)?;
        let workspace = self.workspace.clone();
        let cancel = active.map_or_else(CancelSignal::new, |turn| turn.cancel.clone());
        let root = access.root.clone();
        let paths = access.paths.clone();
        let mut versions = read_retained(
            move || {
                let Some(root) = root else {
                    return [None, None];
                };
                let Ok(ws) = WorkspaceBytes::open(&root) else {
                    return [None, None];
                };
                if workspace.as_deref()
                    != Some(
                        crate::tool_results::canonical_workspace_key(&ws.canonical_root).as_str(),
                    )
                {
                    return [None, None];
                }
                paths.map(|path| {
                    let path = path?;
                    credential_paths::check_path(&root, &path).ok()?;
                    let limit = if reader(&path) == "read_document" {
                        MAX_DOCUMENT_INPUT_BYTES as usize
                    } else {
                        handoff::MAX_RESULT
                    };
                    let bytes = ws.read_file_snapshot(&path, limit).ok()?;
                    Some(handoff::digest(&bytes))
                })
            },
            &cancel,
            tokio::time::Instant::now() + Duration::from_secs(5),
        )
        .await
        .unwrap_or_default();
        let guard = state.read().await;
        let after = self.access(&guard, link, active)?;
        if after.root != access.root
            || (active.is_none()
                && guard.runs.get(&link.run_id)?.reply_message_id.as_deref() != Some(message))
        {
            return None;
        }
        for (version, path) in versions.iter_mut().zip(after.paths) {
            if path.is_none() {
                *version = None;
            }
        }
        let today = Utc::now()
            .with_timezone(&guard.owner_time_zone.effective())
            .date_naive();
        Some(report::render(
            &link.run_id,
            message,
            &self.rows,
            versions,
            today,
        ))
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, utoipa::ToSchema)]
pub(crate) struct SourceVersion {
    pub(crate) path: String,
    pub(crate) version: String,
}

fn retained<'a>(
    state: &'a DaemonState,
    agent: &str,
    id: &str,
) -> Option<(RunLink, &'a Report, &'a str)> {
    let run = state.runs.get(id).filter(|r| r.agent_id == agent)?;
    let link = RunLink {
        agent_id: agent.to_owned(),
        session_id: run.session_id.clone(),
        run_id: id.to_owned(),
    };
    Some((
        link,
        run.quote_comparison.as_deref()?,
        run.reply_message_id.as_deref()?,
    ))
}

/// Recheck the live file versions using only paths from the original successful reads.
pub(crate) async fn verified_sources(
    state: &SharedDaemonState,
    agent: &str,
    run: &str,
    message: &str,
) -> Option<[SourceVersion; 2]> {
    let (link, report) = {
        let guard = state.read().await;
        let (link, report, reply) = retained(&guard, agent, run)?;
        if reply != message {
            return None;
        }
        (link, report.clone())
    };
    let view = report.review(state, &link, message, None).await?;
    view.draft.as_ref()?;
    let source = |i: usize| {
        Some(SourceVersion {
            path: view.sources[i].path.to_owned(),
            version: view.sources[i].version?.to_owned(),
        })
    };
    Some([source(0)?, source(1)?])
}

/// Check scope again under the same lock as the draft transition.
pub(crate) fn permits_sources(
    state: &DaemonState,
    agent: &str,
    run: &str,
    message: &str,
    sources: &[SourceVersion; 2],
) -> bool {
    let Some((link, report, reply)) = retained(state, agent, run) else {
        return false;
    };
    let Some(access) = report.access(state, &link, None) else {
        return false;
    };
    let today = Utc::now()
        .with_timezone(&state.owner_time_zone.effective())
        .date_naive();
    reply == message
        && sources.iter().enumerate().all(|(i, source)| {
            let row = &report.rows[i];
            access.paths[i].as_ref() == Some(&source.path)
                && row.version.as_ref() == Some(&source.version)
                && row.offer.expiry.as_ref().is_none_or(|e| e.value >= today)
        })
}

pub(crate) async fn owner_report(
    state: &SharedDaemonState,
    agent_id: String,
    run_id: String,
) -> Option<serde_json::Value> {
    let (link, report, message) = {
        let guard = state.read().await;
        let (link, report, reply) = retained(&guard, &agent_id, &run_id)?;
        (link, report.clone(), reply.to_owned())
    };
    let view = report.review(state, &link, &message, None).await?;
    let mut value = serde_json::to_value(&view).ok()?;
    let guard = state.read().await;
    report.access(&guard, &link, None)?;
    if let Some(draft) = crate::connectors::mail::review_for_quote(&guard, &run_id, &message) {
        let mut snapshot = draft.clone();
        if view.draft.is_none() {
            snapshot.to.clear();
            snapshot.subject.clear();
            snapshot.body.clear();
        }
        value["mailDraft"] = serde_json::to_value(snapshot).ok()?;
    }
    Some(value)
}
