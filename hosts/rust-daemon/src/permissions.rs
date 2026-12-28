//! Owner choices live with the agent, independent of local runtime availability.
use anima_core::{AgentConfig, DataValue};
use serde::{Deserialize, Serialize};

use crate::approvals::{
    autonomy::{AgentAutonomy, AutonomyMode},
    ApprovalPolicy, PolicyAction,
};
use crate::state::DaemonState;

// Only owner routes write this field. A legacy tools list never opts into host execution.
pub(crate) const MODE_KEY: &str = "_animaOwnerPermissionModeV1";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PermissionMode {
    ReadOnly,
    Operate,
    FullAccess,
    Custom,
}

const INSPECTION: &[&str] = &[
    "memory_search",
    "recent_memories",
    "get_current_time",
    "calculate",
    "search_conversations",
    "read_conversation_window",
    "load_skill",
    "skill_history",
    "list_automations",
    "check_automation_status",
    "clarify",
    "read_file",
    "list_dir",
    "glob",
    "grep",
    "todo_read",
    "web_search",
    "web_fetch",
    "search_tools",
    "describe_tool",
    "read_tool_result",
    "browser_navigate",
    "browser_observe",
];

/// Reads from an account the owner connected to this agent.
const ACCOUNT_READS: &[&str] = &["mail_list_messages", "calendar_list_events"];

const OPERATIONS: &[&str] = &[
    "memory_add",
    "memory_update",
    "write_file",
    "edit_file",
    "multi_edit",
    "todo_write",
    "propose_skill",
    "remove_skill",
    "undo_skill",
    "propose_plan",
    "create_automation",
    "pause_automation",
    "complete_reminder",
    "snooze_reminder",
    "bash",
    "bg_start",
    "bg_output",
    "bg_stop",
    "bg_list",
    "bg_wait",
    "app_start",
    "app_send",
    "app_read",
    "app_stop",
    "app_list",
    "acp_start",
    "acp_prompt",
    "acp_read",
    "acp_cancel",
    "acp_stop",
    "acp_list",
    "generate_image",
    "edit_image",
    "execute_code",
    "execution_targets",
    "execution_status",
    "execution_run",
    "browser_act",
    "browser_transfer",
];

const COLLABORATION: &[&str] = &[
    "list_workspace_agents",
    "send_message",
    "broadcast_message",
    "delegate_to_agent",
    "spawn_helper_async",
    "spawn_helpers",
    "wait_helper_runs",
    "list_helper_runs",
    "steer_helper",
    "stop_helper",
    "connected_search",
    "create_workflow",
    "list_workflows",
    "save_workflow_template",
    "list_workflow_templates",
    "run_workflow_template",
];

impl PermissionMode {
    pub(crate) fn of(config: &AgentConfig) -> Option<Self> {
        let DataValue::String(value) = config.settings.as_ref()?.additional.get(MODE_KEY)? else {
            return None;
        };
        match value.as_str() {
            "read_only" => Some(Self::ReadOnly),
            "operate" => Some(Self::Operate),
            "full_access" => Some(Self::FullAccess),
            "custom" => Some(Self::Custom),
            _ => None,
        }
    }

    pub(crate) fn store(self, config: &mut AgentConfig) {
        let name = match self {
            Self::ReadOnly => "read_only",
            Self::Operate => "operate",
            Self::FullAccess => "full_access",
            Self::Custom => "custom",
        };
        config
            .settings
            .get_or_insert_with(Default::default)
            .additional
            .insert(MODE_KEY.into(), DataValue::String(name.into()));
    }

    pub(crate) fn tool_names(self) -> Option<Vec<String>> {
        let groups: &[&[&str]] = match self {
            Self::ReadOnly => &[INSPECTION],
            Self::Operate => &[INSPECTION, OPERATIONS],
            Self::FullAccess => &[INSPECTION, OPERATIONS, COLLABORATION],
            Self::Custom => return None,
        };
        Some(
            groups
                .iter()
                .flat_map(|group| group.iter().map(|name| (*name).to_owned()))
                .collect(),
        )
    }

    pub(crate) fn permits(config: &AgentConfig, name: &str) -> bool {
        if crate::tools::desktop::is_tool(name) {
            return Self::of(config) == Some(Self::Custom)
                && config.allows_tool("desktop_observe")
                && config.allows_tool(name);
        }
        Self::of(config) != Some(Self::ReadOnly)
            || INSPECTION.contains(&name)
            || ACCOUNT_READS.contains(&name)
    }

    pub(crate) fn allows_account_tool(self, name: &str) -> bool {
        self != Self::ReadOnly || ACCOUNT_READS.contains(&name)
    }

    pub(crate) fn policy_for_call(
        config: &AgentConfig,
        name: &str,
        mut policy: ApprovalPolicy,
    ) -> ApprovalPolicy {
        // Browser reads share the legacy execution class with clicks and transfers.
        if matches!(name, "browser_navigate" | "browser_observe")
            && Self::of(config) == Some(Self::ReadOnly)
        {
            policy.exec = policy.network;
        }
        policy
    }

    pub(crate) fn validate(
        mode: Option<Self>,
        policy: Option<ApprovalPolicy>,
        has_tools: bool,
    ) -> Result<(), &'static str> {
        match mode {
            Some(Self::Custom) if !has_tools => {
                Err("Custom permissions require an explicit tools list")
            }
            Some(Self::Custom) => Ok(()),
            _ if policy.is_some() => Err("permissionPolicy requires Custom permissions"),
            Some(_) if has_tools => Err("A permission preset already selects its tools"),
            _ => Ok(()),
        }
    }

    pub(crate) fn apply(
        self,
        state: &mut DaemonState,
        id: &str,
        custom: Option<ApprovalPolicy>,
        creating: bool,
    ) -> PermissionUndo {
        use PolicyAction::{Allow, Ask, Deny};
        let mut record = state.autonomy_of(id);
        let policy = match self {
            Self::ReadOnly => ApprovalPolicy {
                write: Deny,
                exec: Deny,
                network: Allow,
                delegate: Deny,
            },
            Self::Operate => ApprovalPolicy {
                write: Allow,
                exec: Ask,
                network: Allow,
                delegate: Ask,
            },
            Self::FullAccess => AutonomyMode::Free.preset().expect("Free has a policy"),
            Self::Custom => custom.unwrap_or_else(|| {
                if creating {
                    AutonomyMode::Strict.preset().expect("Strict has a policy")
                } else {
                    state.approvals.policy(id)
                }
            }),
        };
        record.mode = if self == Self::FullAccess {
            AutonomyMode::Free
        } else {
            AutonomyMode::Custom
        };
        PermissionUndo {
            autonomy: state.autonomy.set(record),
            policy: state.set_approval_policy(id, policy),
        }
    }
}

pub(crate) struct PermissionUndo {
    autonomy: Option<AgentAutonomy>,
    policy: Option<ApprovalPolicy>,
}

impl PermissionUndo {
    pub(crate) fn restore(self, state: &mut DaemonState, id: &str) {
        state.autonomy.restore(id, self.autonomy);
        state.restore_approval_policy(id, self.policy);
    }
}

impl DaemonState {
    fn revoke_blocked_programs(&self, agent_id: &str, policy: ApprovalPolicy) {
        if policy.exec == PolicyAction::Deny
            && self.approvals.policy(agent_id).exec != PolicyAction::Deny
        {
            crate::tools::process::revoke_all(&self.process_manager, agent_id);
        }
    }

    pub(crate) fn set_approval_policy(
        &mut self,
        agent_id: &str,
        policy: ApprovalPolicy,
    ) -> Option<ApprovalPolicy> {
        self.revoke_blocked_programs(agent_id, policy);
        self.approvals.set_policy(agent_id, policy)
    }

    pub(crate) fn restore_approval_policy(
        &mut self,
        agent_id: &str,
        previous: Option<ApprovalPolicy>,
    ) {
        self.revoke_blocked_programs(agent_id, previous.unwrap_or_default());
        self.approvals.restore_policy(agent_id, previous);
    }
}
