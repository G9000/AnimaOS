//! Ordinary owner reads are implicit inputs to later file writes. Keep the
//! version of the returned page, without issuing a reference or changing it.
#[cfg(test)]
mod tests;

use super::{
    digest, path, permitted, References, Scope, Selection, Step, ToolExecutionContext, FILE, REREAD,
};
use crate::tools::filesystem::search::{read_range, resolve_read_path, FileRange};
use crate::tools::workspace::{canonical_workspace_root, normalized_relative_path};
use crate::tools::workspace_bytes::WorkspaceBytes;
use anima_core::{AgentState, DataValue, ToolCall};
use std::collections::BTreeMap;
use std::io::{BufReader, Cursor};
use std::path::Path;
use std::sync::Arc;

pub(super) enum Witness {
    Reference(String),
    Page { offset: isize, limit: usize },
}

// Each entry requires a journaled read. The action receipt limit bounds this map.
pub(super) type Pages = BTreeMap<(String, isize, usize), Arc<Selection>>;

pub(super) fn input(call: &ToolCall) -> Result<&str, String> {
    match call.args.get("file_path") {
        Some(DataValue::String(value)) if !value.trim().is_empty() => Ok(value.trim()),
        _ => Err(REREAD.into()),
    }
}

impl References {
    pub(in crate::tools) fn file_written(&self, call: &ToolCall, guard: &Selection) {
        if let (Ok(file), Ok(mut book)) = (input(call), self.0.lock()) {
            book.pages
                .retain(|(name, _, _), page| name != file || !guard.covers(page));
        }
    }
}

impl Selection {
    pub(super) fn covers(&self, page: &Selection) -> bool {
        page.steps
            .keys()
            .all(|id| self.steps.contains_key(id) || self.refreshes.contains(id))
    }

    // A reread only supersedes an older page for a write that actually uses
    // this reference. Parallel or later reads have distinct receipt IDs.
    pub(super) fn note_refresh(&mut self, call: &ToolCall, pages: &Pages) -> Result<(), String> {
        let file = path(call)?;
        let offset = match call.args.get("offset") {
            Some(DataValue::Number(value)) => *value as isize,
            _ => 0,
        };
        let limit = match call.args.get("limit") {
            Some(DataValue::Number(value)) => Some(*value as usize),
            _ => None,
        };
        for ((name, start, count), page) in pages {
            if name == file
                && (offset == 0 && limit.is_none()
                    || offset == *start && limit.is_none_or(|n| n == *count))
            {
                self.refreshes.extend(page.steps.keys().cloned());
            }
        }
        Ok(())
    }
}

pub(super) async fn for_read(
    context: &ToolExecutionContext,
    agent: &AgentState,
) -> Result<Option<Selection>, String> {
    let Some(journal) = &context.action_journal else {
        return Ok(None);
    };
    if context.approvals.is_none()
        || context.has_upstream_tool_origin()
        || context.rpc_fence.is_some()
        || context.goal_check_run
        || !agent.config.allows_tool(FILE)
        || crate::agent_runs::is_helper_config(&agent.config)
    {
        return Ok(None);
    }
    journal
        .with_source_state(|state| {
            let run = journal.bound_run();
            // An unconfigured API run can use the filesystem fallback. Losing a
            // previously configured workspace must still fail scope capture.
            if (state.workspace.is_none() && context.workspace_root.is_none())
                || crate::agent_runs::chat_controls::validate_owner_chat(state, run).is_err()
                || !permitted(context, state, run, FILE)
            {
                return Ok(None);
            }
            let scope = Scope::capture(context, state, FILE)?;
            if run.agent_id != agent.id || !permitted(context, state, run, "read_file") {
                return Err(REREAD.into());
            }
            Ok(Some(Selection::new(scope, state)))
        })
        .await
}

fn version(page: &FileRange) -> String {
    format!("{}:{:?}", digest(page.text.as_bytes()), page.next_line)
}

pub(in crate::tools) async fn observe(
    context: &ToolExecutionContext,
    call: &ToolCall,
    page: &FileRange,
    offset: isize,
    limit: usize,
) -> Result<(), String> {
    let Some(admission) = context.handoff.as_deref() else {
        return Ok(());
    };
    let journal = context.action_journal.as_ref().ok_or(REREAD)?;
    let mut selection = admission.clone();
    let file = input(call)?;
    let step = Arc::new(Step {
        call: call.clone(),
        witness: Witness::Page { offset, limit },
        approved: context.action_approved,
        version: version(page),
    });
    journal
        .with_source_state(|state| {
            selection.validate(context, state)?;
            if !permitted(context, state, &selection.scope.run, &call.name) {
                return Err(REREAD.into());
            }
            selection.steps.insert(call.id.clone(), step);
            let mut book = journal.handoffs.0.lock().map_err(|_| REREAD)?;
            if offset == 0 && page.next_line.is_none() {
                book.pages.retain(|(name, _, _), _| name != file);
            }
            book.pages
                .insert((file.to_owned(), offset, limit), Arc::new(selection));
            Ok(())
        })
        .await
}

pub(super) async fn for_write(
    context: &ToolExecutionContext,
    mut selection: Option<Selection>,
) -> Result<Option<Selection>, String> {
    let Some(journal) = &context.action_journal else {
        return Ok(selection);
    };
    {
        let book = journal.handoffs.0.lock().map_err(|_| REREAD)?;
        if book.selected && selection.is_none() {
            return Err(REREAD.into());
        }
        for page in book.pages.values() {
            if selection.as_ref().is_some_and(|s| s.covers(page)) {
                continue;
            }
            if page.workspace_lease.is_cancelled() {
                return Err(REREAD.into());
            }
            match &mut selection {
                None => selection = Some(page.as_ref().clone()),
                Some(combined) if combined.scope == page.scope => {
                    combined.steps.extend(page.steps.clone());
                }
                Some(_) => return Err(REREAD.into()),
            }
        }
    }
    if let Some(guard) = &selection {
        guard.recheck(context).await?;
    }
    Ok(selection)
}

impl Step {
    pub(super) fn local_version(&self, root: &Path) -> Result<String, String> {
        let Witness::Page { offset, limit } = self.witness else {
            return Ok(digest(&super::snapshot(root, path(&self.call)?)?));
        };
        let input = input(&self.call)?;
        let resolved = resolve_read_path(root, input).map_err(|_| REREAD)?;
        let canonical = canonical_workspace_root(root, "read_file").map_err(|_| REREAD)?;
        let relative = normalized_relative_path(&canonical, &resolved).map_err(|_| REREAD)?;
        let file = WorkspaceBytes::open(&canonical)
            .and_then(|workspace| workspace.open_regular(&relative))
            .map_err(|_| REREAD)?;
        let page =
            read_range(BufReader::new(file), input, offset, limit, false).map_err(|_| REREAD)?;
        Ok(version(&page))
    }

    pub(super) fn attachment_version(&self, bytes: &[u8]) -> Result<String, String> {
        match self.witness {
            Witness::Page { offset, limit } => {
                read_range(Cursor::new(bytes), "", offset, limit, false)
                    .map(|page| version(&page))
                    .map_err(|_| REREAD.into())
            }
            Witness::Reference(_) => Ok(digest(bytes)),
        }
    }
}
