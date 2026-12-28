//! Exact inspections are held only by one run's cloned approval gates. The
//! control plane can revoke their authority without storing any command there.

use std::sync::{Arc, Mutex};

use anima_core::{DataValue, ToolCall};

use crate::agent_runs::action_receipts::RunActionJournal;
use crate::agent_runs::chat_controls::validate_owner_chat;
use crate::agent_runs::AgentRunCoordinator;
use crate::live::MAX_LIVE_TOOL_CARDS;
use crate::permissions::PermissionMode;
use crate::runs::RunLink;
use crate::state::DaemonState;
use crate::tools::command_binding::CommandBinding;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct RunScope {
    authority: uuid::Uuid,
    owner_messages: usize,
}

impl RunScope {
    pub(crate) fn current(state: &DaemonState, run: &RunLink) -> Option<Self> {
        let authority = state.approvals.run_authority(run)?;
        validate_owner_chat(state, run).ok()?;
        let config = state.agents.get(&run.agent_id)?.config();
        if !config.allows_tool("bash")
            || !PermissionMode::permits(config, "bash")
            || !state.execution.allows_host_execution_for(config)
        {
            return None;
        }
        Some(Self {
            authority,
            owner_messages: state.runs.get(&run.run_id)?.pending_steers.len(),
        })
    }
}

impl super::ApprovalRequest {
    pub(crate) fn can_allow_run(&self, state: &DaemonState, now_ms: u64) -> bool {
        let Some(scope) = self.run_scope else {
            return false;
        };
        let run = RunLink {
            agent_id: self.agent_id.clone(),
            session_id: self.session_id.clone(),
            run_id: self.run_id.clone(),
        };
        self.is_pending()
            && now_ms < self.expires_at_ms
            && RunScope::current(state, &run) == Some(scope)
    }
}

struct Inspection {
    scope: RunScope,
    call: ToolCall,
    binding: Arc<CommandBinding>,
}

#[derive(Clone, Default)]
pub(super) struct RunApprovals(Arc<Mutex<Vec<Inspection>>>);

/// One foreground dispatch. The retained identity has no witness of its own,
/// so the next call must supply a fresh receipt and obtain live authority.
pub(crate) struct InspectionWitness {
    coordinator: AgentRunCoordinator,
    journal: RunActionJournal,
    grants: RunApprovals,
    inspection: Inspection,
}

impl std::fmt::Debug for InspectionWitness {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("InspectionWitness").finish_non_exhaustive()
    }
}

/// The worker holds this only across native launch. Failed launches drop it
/// without creating a grant, and waiting for a process never holds the lock.
pub(crate) struct InspectionLaunch {
    _authority: tokio::sync::OwnedRwLockReadGuard<DaemonState>,
    witness: Arc<InspectionWitness>,
}

impl InspectionLaunch {
    pub(crate) fn started(self) {
        let Inspection {
            scope,
            call,
            binding,
        } = &self.witness.inspection;
        self.witness.grants.remember(*scope, call, binding);
    }
}

impl InspectionWitness {
    pub(crate) fn authorize(
        self: &Arc<Self>,
        launching: bool,
    ) -> Result<Option<InspectionLaunch>, String> {
        let Inspection { scope, call, .. } = &self.inspection;
        #[cfg(test)]
        if launching {
            self.coordinator.pause_inspection_spawn(&call.id)?;
        }
        let authority = self
            .coordinator
            .inspection_authority(&self.journal, *scope, call)?;
        Ok(launching.then(|| InspectionLaunch {
            _authority: authority,
            witness: Arc::clone(self),
        }))
    }
}

impl RunApprovals {
    pub(super) fn bind(
        &self,
        coordinator: &AgentRunCoordinator,
        journal: &RunActionJournal,
        scope: RunScope,
        call: &ToolCall,
        binding: &Arc<CommandBinding>,
    ) -> Arc<CommandBinding> {
        binding.with_inspection(InspectionWitness {
            coordinator: coordinator.clone(),
            journal: journal.clone(),
            grants: self.clone(),
            inspection: Inspection {
                scope,
                call: call.clone(),
                binding: Arc::clone(binding),
            },
        })
    }

    pub(super) fn covers(
        &self,
        scope: RunScope,
        call: &ToolCall,
        binding: &CommandBinding,
    ) -> bool {
        let Ok(mut grants) = self.0.lock() else {
            return false;
        };
        let mut covered = false;
        grants.retain(|grant| {
            if grant.scope != scope {
                return false;
            }
            if grant.call.name != call.name || grant.call.args != call.args {
                return true;
            }
            covered = grant.binding.ensure_unchanged(binding).is_ok();
            covered
        });
        covered
    }

    pub(super) fn remember(&self, scope: RunScope, call: &ToolCall, binding: &Arc<CommandBinding>) {
        let Ok(mut grants) = self.0.lock() else {
            return;
        };
        grants.retain(|grant| {
            grant.scope == scope && (grant.call.name != call.name || grant.call.args != call.args)
        });
        if grants.len() < MAX_LIVE_TOOL_CARDS {
            grants.push(Inspection {
                scope,
                call: call.clone(),
                binding: Arc::clone(binding),
            });
        }
    }
}

pub(super) fn eligible(call: &ToolCall, binding: &CommandBinding) -> bool {
    if call.name != "bash"
        || !call
            .args
            .iter()
            .all(|(key, value)| match (key.as_str(), value) {
                ("command", DataValue::String(_)) => true,
                ("cwd", DataValue::String(path)) => {
                    !path.is_empty()
                        && path.len() <= 512
                        && path.bytes().all(|b| b.is_ascii_graphic())
                }
                ("timeout", DataValue::Number(n)) => n.is_finite() && *n >= 1.0 && n.fract() == 0.0,
                _ => false,
            })
    {
        return false;
    }
    let Some(DataValue::String(command)) = call.args.get("command") else {
        return false;
    };
    binding.binds_inspection(command)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_approval_binds_the_full_call_and_discards_changed_executable_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let shell = dir
            .path()
            .join(if cfg!(windows) { "bash.exe" } else { "bash" });
        std::fs::write(&shell, b"first shell").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let capture = || {
            Arc::new(
                CommandBinding::capture_shell(
                    shell.to_str().unwrap(),
                    &["-c".into()],
                    "pwd",
                    dir.path(),
                )
                .unwrap(),
            )
        };
        let original = capture();
        let grants = RunApprovals::default();
        let scope = RunScope {
            authority: uuid::Uuid::new_v4(),
            owner_messages: 0,
        };
        let mut call = ToolCall {
            id: "one".into(),
            name: "bash".into(),
            args: [("command".into(), DataValue::String("pwd".into()))].into(),
        };
        grants.remember(scope, &call, &original);
        call.id = "two".into();
        assert!(grants.clone().covers(scope, &call, &capture()));
        assert!(!RunApprovals::default().covers(scope, &call, &original));
        for name in ["bg_start", "desktop_act", "desktop_observe"] {
            let different = ToolCall {
                name: name.into(),
                ..call.clone()
            };
            assert!(!grants.covers(scope, &different, &original));
        }
        let mut changed = call.clone();
        changed
            .args
            .insert("timeout".into(), DataValue::Number(1000.0));
        assert!(!grants.covers(scope, &changed, &original));
        std::fs::write(&shell, b"second shell").unwrap();
        assert!(!grants.covers(scope, &call, &capture()));
        assert!(!grants.covers(scope, &call, &original));
        grants.remember(scope, &call, &original);
        let revoked = RunScope {
            authority: uuid::Uuid::new_v4(),
            ..scope
        };
        assert!(!grants.covers(revoked, &call, &original));
        assert!(!grants.covers(scope, &call, &original));
    }
}
