//! Owner-only inventory. A local check never opens a connection, invokes an agent tool or confers a grant.
use std::collections::{BTreeMap, BTreeSet};

use super::{ChatToolCapability, Serialize, ToSchema, ToolDescriptor};
use crate::{routes::capabilities::RuntimeCapabilityObservation, state::DaemonState};

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatReadiness {
    checked_at_ms: u64,
    tools: Vec<ToolReadiness>,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
struct ToolReadiness {
    name: String,
    origin: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    connection_id: Option<String>,
    installed: bool,
    configured: bool,
    permitted: bool,
    verified: bool,
    stale: bool,
    available: bool,
    approval: Option<&'static str>,
    check: &'static str,
    reason: Option<&'static str>,
    repair: Option<&'static str>,
}

struct Setup {
    check: &'static str,
    configured: bool,
    verified: bool,
    stale: bool,
    problem: Option<&'static str>,
    repair: &'static str,
}

impl Setup {
    fn local(check: &'static str, problem: Option<&'static str>) -> Self {
        Self {
            check,
            configured: problem.is_none(),
            verified: problem.is_none(),
            stale: false,
            problem,
            repair: "refresh",
        }
    }

    fn connector(check: &'static str, active: bool, stale: bool, problem: &'static str) -> Self {
        Self {
            check,
            configured: active,
            verified: false,
            stale: !active && stale,
            problem: (!active).then_some(problem),
            repair: "connections",
        }
    }
}

fn mail_setup(state: &DaemonState, agent: &str) -> Setup {
    let records = state
        .mail_records
        .values()
        .filter(|r| !r.deleted && r.connector.agent_id == agent);
    let manager = state
        .mail_manager
        .as_ref()
        .and_then(|m| m.upgrade())
        .is_some();
    let active = manager && records.clone().any(|r| r.connector.status == "active");
    let stale = records
        .clone()
        .any(|r| r.connector.last_synced_at_ms.is_some() || r.connector.status == "reauthRequired");
    let mut setup = Setup::connector(
        "Local mail account and last successful sync",
        active,
        stale,
        "Connect or reauthorize a mail account for this agent.",
    );
    setup.verified = active
        && records.into_iter().any(|r| {
            r.connector.status == "active"
                && r.connector
                    .last_synced_at_ms
                    .is_some_and(|ms| ms >= r.connector.updated_at_ms)
        });
    setup
}

fn calendar_setup(state: &DaemonState, agent: &str) -> Setup {
    let calendars = state
        .calendar_connectors
        .values()
        .filter(|c| c.agent_id == agent && c.deleted_at_ms.is_none());
    let active = state.has_calendar_manager()
        && calendars
            .clone()
            .any(|c| c.is_active() && !c.reauth_required);
    Setup::connector(
        "Local calendar authorization",
        active,
        calendars.into_iter().any(|c| c.reauth_required),
        "Connect or reauthorize a calendar for this agent.",
    )
}

pub(crate) fn candidate_configured(state: &DaemonState, agent: &str, name: &str) -> bool {
    native_setup(state, agent, name, || {
        crate::routes::capabilities::runtime_observation(state).image_setup_problem()
    })
    .configured
}

fn native_setup(
    state: &DaemonState,
    agent: &str,
    name: &str,
    image_problem: impl FnOnce() -> Option<&'static str>,
) -> Setup {
    match name {
        "mail_list_messages" | "mail_create_draft" => mail_setup(state, agent),
        "calendar_list_events"
        | "calendar_create_event"
        | "calendar_update_event"
        | "calendar_delete_event" => {
            calendar_setup(state, agent)
        }
        "discord_read" | "discord_change" => Setup::connector(
            "Connected Discord bot",
            state
                .discord_connectors
                .values()
                .any(|record| record.agent_id == agent && record.is_active()),
            false,
            "Connect a Discord bot for this agent, or turn it back on.",
        ),
        "telegram_read" | "telegram_change" => Setup::connector(
            "Connected Telegram bot",
            state
                .connectors
                .values()
                .any(|record| record.agent_id == agent && record.is_active()),
            false,
            "Connect a Telegram bot for this agent.",
        ),
        crate::tools::account_action::NAME => {
            let mail = mail_setup(state, agent);
            let calendar = calendar_setup(state, agent);
            Setup::connector(
                "Current mail or calendar connection and change from this run",
                mail.configured || calendar.configured,
                mail.stale || calendar.stale,
                "Connect or reauthorize a mail or calendar account for this agent.",
            )
        }
        "connected_search" => Setup {
            verified: false,
            repair: "connections",
            ..Setup::local(
                "Owner-selected search sources",
                (!crate::connected_search::has_enabled_source(state, agent))
                    .then_some("Enable a connected source for search."),
            )
        },
        _ if crate::tools::desktop::is_tool(name) => Setup {
            verified: false,
            ..Setup::local(
                "Windows desktop controls",
                (!crate::tools::desktop::available(&state.execution)).then_some(
                    "Desktop access needs a local Windows daemon with host execution and Windows PowerShell.",
                ),
            )
        },
        _ if crate::tools::requires_host_execution(name) => {
            let problem = if !state.execution.supports_host_execution() {
                Some("Host execution is disabled by the daemon operator.")
            } else if !state
                .agents
                .get(agent)
                .is_some_and(|runtime| state.execution.allows_host_execution_for(runtime.config()))
            {
                return Setup {
                    repair: "permissions",
                    ..Setup::local(
                        "Agent permissions",
                        Some("Choose Operate or grant commands in Custom to run local programs."),
                    )
                };
            } else if matches!(name, "bash" | "bg_start" | "acp_start" | "app_start")
                && !anima_process::Custody::supports_strong()
            {
                Some("This host cannot stop every child process. Use a Windows host or a Linux host with supported PID namespaces.")
            } else if name == "execute_code"
                && state.tool_rpc_service.configuration_status() != "configured"
            {
                Some("The local code interpreter is unavailable.")
            } else {
                None
            };
            Setup::local("Local host execution settings", problem)
        }
        _ if crate::tools::is_browser_tool(name) => Setup::local(
            "Local browser runtime configuration",
            (!state
                .browser_service
                .as_ref()
                .is_some_and(|s| s.runtime_available()))
            .then_some(
                state
                    .browser_setup_problem
                    .unwrap_or("The browser runtime is unavailable on this daemon."),
            ),
        ),
        _ if crate::images::is_tool(name) => Setup {
            verified: false,
            ..Setup::local("Local image storage and provider setup", image_problem())
        },
        _ => Setup::local("Registered local handler and current chat grant", None),
    }
}

pub(super) fn inspect(
    state: &DaemonState,
    agent: &str,
    runtime: &RuntimeCapabilityObservation,
    current: &[ToolDescriptor],
    tools: &mut [ChatToolCapability],
    next_owner_turn: bool,
) -> ChatReadiness {
    let mut inventory = BTreeMap::new();
    for name in state.tool_registry.tool_names() {
        let setup = native_setup(state, agent, &name, || runtime.image_setup_problem());
        inventory.insert(name, (None, setup));
    }
    // A disconnected server may still have a saved grant for the next turn.
    // Never add it to the execution ceiling or treat it as a verified binding.
    let mut saved = BTreeSet::new();
    let denied =
        crate::mcp::McpToolAccess::for_agent(state, agent) == crate::mcp::McpToolAccess::Denied;
    if let Ok(publication) = state.mcp_publication.read() {
        for (key, known) in &publication.known {
            if key.0 != agent {
                continue;
            }
            let connection = state
                .mcp_registry
                .connections
                .get(&known.connection_id)
                .filter(|c| c.agent_id == agent);
            let configured = connection.is_some_and(|c| c.enabled);
            let live = configured
                && publication.live.get(key).is_some_and(|binding| {
                    binding.connection_id == known.connection_id
                        && binding.tool == known.tool
                        && connection.is_some_and(|c| c.version == binding.version)
                });
            if next_owner_turn
                && !denied
                && !live
                && state.agents[agent]
                    .config()
                    .tools
                    .as_ref()
                    .is_some_and(|grants| grants.contains(&known.tool.tool_descriptor()))
            {
                saved.insert(key.1.clone());
            }
            let setup = Setup {
                check: "Live MCP connection and exact tool schema",
                configured,
                verified: live && !denied,
                stale: !live && !denied,
                problem: if denied {
                    Some("The current owner policy blocks MCP access.")
                } else {
                    (!live).then_some("Reconnect the server or review its changed tools.")
                },
                repair: if denied { "permissions" } else { "mcp" },
            };
            inventory.insert(key.1.clone(), (Some(known.connection_id.clone()), setup));
        }
    }
    let mut granted = BTreeMap::new();
    for tool in tools {
        inventory.entry(tool.name.clone()).or_insert_with(|| {
            (
                None,
                Setup::local(
                    "Captured tool registration",
                    Some("This tool is no longer installed."),
                ),
            )
        });
        granted.insert(tool.name.clone(), tool);
    }
    let rows = inventory
        .into_iter()
        .map(|(name, (connection_id, setup))| {
            let tool = granted.remove(&name);
            let mcp = name.starts_with("mcp_");
            let approval = if mcp && denied {
                Some("deny")
            } else {
                tool.as_ref().map(|t| t.approval)
            };
            let descriptor = current.iter().find(|t| t.name == name);
            let installed = if mcp {
                connection_id.is_some()
            } else {
                state.tool_registry.lookup(&name).is_some()
            };
            let changed = !mcp
                && descriptor.is_some_and(|d| {
                    !state
                        .agents
                        .get(agent)
                        .is_some_and(|actor| state.tool_registry.matches_native(d, actor.config()))
                });
            let permitted = !changed
                && approval != Some("deny")
                && (saved.contains(&name) || tool.as_ref().is_some_and(|t| t.available));
            let stale = setup.stale
                || changed
                || !installed
                || tool
                    .as_ref()
                    .is_some_and(|t| !t.available && t.approval != "deny");
            let available = permitted && !stale && setup.configured && tool.is_some();
            let (reason, repair) = if let Some(problem) = setup.problem {
                (Some(problem), Some(setup.repair))
            } else if stale {
                (
                    Some("This turn's grant or tool definition has changed. Start a new turn."),
                    Some("refresh"),
                )
            } else if !permitted {
                if descriptor.is_some() && tool.is_none() {
                    (
                        Some("Newly granted tools become available on the next turn."),
                        Some("refresh"),
                    )
                } else {
                    (
                        Some("This chat does not permit the tool."),
                        Some(if mcp { "mcp" } else { "permissions" }),
                    )
                }
            } else {
                (None, None)
            };
            if let Some(tool) = tool {
                tool.available = available;
                tool.reason = reason;
                if mcp && denied {
                    tool.approval = "deny";
                }
            }
            ToolReadiness {
                name,
                origin: if mcp { "mcp" } else { "native" },
                connection_id,
                installed,
                configured: setup.configured,
                permitted,
                verified: available && setup.verified,
                stale,
                available,
                approval,
                check: setup.check,
                reason,
                repair,
            }
        })
        .collect();
    ChatReadiness {
        checked_at_ms: anima_core::primitives::now_millis(),
        tools: rows,
    }
}
