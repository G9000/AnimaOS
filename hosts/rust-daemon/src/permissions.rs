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
    Unrestricted,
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
const ACCOUNT_READS: &[&str] = &[
    "mail_list_messages",
    "calendar_list_events",
    crate::connectors::chat_apps::DISCORD_READ,
    crate::connectors::chat_apps::TELEGRAM_READ,
];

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

// Keep new capabilities opt-in until their grants and audit paths have been reviewed.
const AUTONOMOUS_TOOLS: &[&str] = &[
    "desktop_observe",
    "desktop_act",
    "memory_share_status",
    "memory_share",
    "memory_remove",
    "memory_consolidate",
    "doctor_report",
    "doctor_repairs",
    "doctor_repair",
    "doctor_undo",
    "list_standing_intents",
    "create_standing_intent",
    "update_standing_intent",
    "cancel_standing_intent",
    "undo_standing_intent",
    "checkpoint_list",
    "checkpoint_restore",
    "todo_list",
    "update_automation",
    "resume_automation",
    "delete_automation",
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
            "unrestricted" => Some(Self::Unrestricted),
            "custom" => Some(Self::Custom),
            _ => None,
        }
    }

    pub(crate) fn store(self, config: &mut AgentConfig) {
        let name = match self {
            Self::ReadOnly => "read_only",
            Self::Operate => "operate",
            Self::FullAccess => "full_access",
            Self::Unrestricted => "unrestricted",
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
            Self::Unrestricted => &[INSPECTION, OPERATIONS, COLLABORATION, AUTONOMOUS_TOOLS],
            Self::Custom => return None,
        };
        Some(
            groups
                .iter()
                .flat_map(|group| group.iter().map(|name| (*name).to_owned()))
                .collect(),
        )
    }

    pub(crate) fn is_inspection_tool(name: &str) -> bool {
        INSPECTION.contains(&name) || ACCOUNT_READS.contains(&name)
    }

    pub(crate) fn permits(config: &AgentConfig, name: &str) -> bool {
        if name == crate::tools::account_action::NAME {
            return Self::of(config) == Some(Self::Unrestricted)
                && crate::tools::account_action::SOURCES
                    .iter()
                    .any(|tool| config.allows_tool(tool));
        }
        if crate::tools::desktop::is_tool(name) {
            return matches!(Self::of(config), Some(Self::Custom | Self::Unrestricted))
                && config.allows_tool("desktop_observe")
                && config.allows_tool(name);
        }
        Self::of(config) != Some(Self::ReadOnly) || Self::is_inspection_tool(name)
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
        confirm_unrestricted: bool,
    ) -> Result<(), &'static str> {
        if (mode == Some(Self::Unrestricted)) != confirm_unrestricted {
            return Err(
                "Unrestricted requires a separate local owner confirmation (confirmUnrestricted)",
            );
        }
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
            Self::FullAccess | Self::Unrestricted => {
                AutonomyMode::Free.preset().expect("Free has a policy")
            }
            Self::Custom => custom.unwrap_or_else(|| {
                if creating {
                    AutonomyMode::Strict.preset().expect("Strict has a policy")
                } else {
                    state.approvals.policy(id)
                }
            }),
        };
        self.apply_local_policy(state, id, policy)
    }

    pub(crate) fn apply_local_policy(
        self,
        state: &mut DaemonState,
        id: &str,
        policy: ApprovalPolicy,
    ) -> PermissionUndo {
        let mut record = state.autonomy_of(id);
        record.mode = match self {
            Self::Unrestricted => AutonomyMode::Unrestricted,
            Self::FullAccess => AutonomyMode::Free,
            _ => AutonomyMode::Custom,
        };
        PermissionUndo {
            autonomy: state.autonomy.set(record),
            policy: state.set_approval_policy(id, policy),
        }
    }
}

/// Rechecked while the connector locks the single-use draft for dispatch.
pub(crate) fn permits_autonomous_account_action(
    state: &DaemonState,
    run: &crate::runs::RunLink,
    original_tool: &str,
) -> bool {
    let Some(agent) = state.agents.get(&run.agent_id) else {
        return false;
    };
    let policy = state.approvals.policy(&run.agent_id);
    crate::tools::account_action::SOURCES.contains(&original_tool)
        && agent.config().allows_tool(original_tool)
        && PermissionMode::of(agent.config()) == Some(PermissionMode::Unrestricted)
        && state.autonomy_of(&run.agent_id).mode == AutonomyMode::Unrestricted
        && policy.write == PolicyAction::Allow
        && policy.network == PolicyAction::Allow
        && !state.is_agent_paused(&run.agent_id)
        && crate::agent_runs::chat_controls::validate_owner_chat(state, run).is_ok()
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
