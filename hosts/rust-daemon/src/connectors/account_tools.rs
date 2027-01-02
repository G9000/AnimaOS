//! Built-in tools that come with an owner's connected account. Connecting
//! grants them, disconnecting removes them, and a permission preset keeps them.
use anima_core::AgentConfigUpdate;

use tokio::sync::Mutex;

use super::chat_apps;
use crate::{
    app::SharedDaemonState,
    permissions::PermissionMode,
    state::{DaemonState, UpdateAgentError},
};

pub(crate) const MAIL: &[&str] = &["mail_list_messages", "mail_create_draft"];
pub(crate) const CALENDAR: &[&str] = &[
    "calendar_list_events",
    "calendar_create_event",
    "calendar_update_event",
    "calendar_delete_event",
];

pub(crate) const DISCORD: &[&str] = &[chat_apps::DISCORD_READ, chat_apps::DISCORD_CHANGE];
pub(crate) const TELEGRAM: &[&str] = &[chat_apps::TELEGRAM_READ, chat_apps::TELEGRAM_CHANGE];

pub(crate) fn has_discord(state: &DaemonState, agent: &str) -> bool {
    state
        .discord_connectors
        .values()
        .any(|record| record.agent_id == agent && record.deleted_at_ms.is_none())
}

pub(crate) fn has_telegram(state: &DaemonState, agent: &str) -> bool {
    state
        .connectors
        .values()
        .any(|record| record.agent_id == agent && record.deleted_at_ms.is_none())
}

pub(crate) fn has_mail(state: &DaemonState, agent: &str) -> bool {
    state.mail_records.values().any(|record| {
        !record.deleted
            && record.connector.agent_id == agent
            && record.connector.status != "pairing"
    })
}

fn has_calendar(state: &DaemonState, agent: &str) -> bool {
    state.calendar_connectors.values().any(|record| {
        record.agent_id == agent
            && record.enabled
            && record.deleted_at_ms.is_none()
            && (record.pending_auth.is_none() || record.account_label.is_some())
    })
}

/// The account tools a permission preset must carry for this agent.
pub(crate) fn for_mode(
    state: &DaemonState,
    agent: &str,
    mode: PermissionMode,
) -> Vec<&'static str> {
    let mail = has_mail(state, agent).then_some(MAIL);
    let calendar = has_calendar(state, agent).then_some(CALENDAR);
    let discord = has_discord(state, agent).then_some(DISCORD);
    let telegram = has_telegram(state, agent).then_some(TELEGRAM);
    [mail, calendar, discord, telegram]
        .into_iter()
        .flatten()
        .flatten()
        .copied()
        .filter(|name| mode.allows_account_tool(name))
        .collect()
}

pub(super) fn update(
    state: &mut DaemonState,
    agent: &str,
    names: &[&str],
    connected: bool,
) -> Result<(), UpdateAgentError> {
    let config = state
        .get_agent(agent)
        .ok_or(UpdateAgentError::NotFound)?
        .state
        .config;
    let mode = PermissionMode::of(&config);
    // Keep other grants as they are, including tools from connected servers.
    let mut tools = config.tools.unwrap_or_default();
    tools.retain(|tool| !names.contains(&tool.name.as_str()));
    if connected {
        let permitted = names
            .iter()
            .copied()
            .filter(|name| mode.is_none_or(|mode| mode.allows_account_tool(name)));
        tools.extend(
            state
                .tool_registry
                .resolve_descriptors(permitted)
                .map_err(UpdateAgentError::InvalidTools)?,
        );
    }
    state.update_agent(
        agent,
        AgentConfigUpdate {
            tools: Some(tools),
            ..Default::default()
        },
    )?;
    Ok(())
}

/// Matches one agent's chat-app tools to what it is connected to. The
/// connection itself is already saved, so a failure here is only logged; the
/// next start repairs it.
pub(super) async fn sync_chat_app(
    state: &SharedDaemonState,
    transaction: &Mutex<()>,
    agent: &str,
    names: &[&str],
) {
    let connected = {
        let state = state.read().await;
        if names == DISCORD {
            has_discord(&state, agent)
        } else {
            has_telegram(&state, agent)
        }
    };
    grant(state, transaction, vec![(agent, names, connected)]).await;
}

/// Agents connected before these tools existed get them once their owner has
/// chosen a preset. A Custom list is the owner's own and stays as it is.
pub(crate) async fn restore_chat_apps(state: &SharedDaemonState, transaction: &Mutex<()>) {
    let missing: Vec<(String, &[&str])> = {
        let state = state.read().await;
        let mut agents: Vec<_> = state.agents.keys().cloned().collect();
        agents.sort();
        agents
            .into_iter()
            .flat_map(|agent| [(agent.clone(), DISCORD), (agent, TELEGRAM)])
            .filter(|(agent, names)| {
                let config = state.agents[agent].config();
                let Some(mode) = PermissionMode::of(config) else {
                    return false;
                };
                mode != PermissionMode::Custom
                    && for_mode(&state, agent, mode)
                        .iter()
                        .any(|name| names.contains(name) && !config.allows_tool(name))
            })
            .collect()
    };
    let changes = missing
        .iter()
        .map(|(agent, names)| (agent.as_str(), *names, true))
        .collect();
    grant(state, transaction, changes).await;
}

async fn grant(
    state: &SharedDaemonState,
    transaction: &Mutex<()>,
    changes: Vec<(&str, &[&str], bool)>,
) {
    if changes.is_empty() {
        return;
    }
    let _transaction = transaction.lock().await;
    let (previous, persist) = {
        let mut state = state.write().await;
        let mut previous = Vec::new();
        for (agent, names, connected) in changes {
            let before = state
                .agents
                .get(agent)
                .and_then(|runtime| runtime.config().tools.clone());
            match update(&mut state, agent, names, connected) {
                Ok(()) => previous.push((agent.to_owned(), before)),
                Err(error) => tracing::warn!(?error, "chat app tools were not updated"),
            }
        }
        if previous.is_empty() {
            return;
        }
        (previous, state.control_plane_persist_request())
    };
    if persist.save().await.is_err() {
        tracing::warn!("chat app tools could not be saved");
        let mut state = state.write().await;
        for (agent, tools) in previous.into_iter().rev() {
            let _ = state.update_agent(
                &agent,
                AgentConfigUpdate {
                    tools: Some(tools.unwrap_or_default()),
                    ..Default::default()
                },
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::json;
    use tokio::sync::RwLock;

    use super::*;
    use crate::{app::SharedDaemonState, routes::agents::handle_update_agent};

    async fn connected_agent() -> (SharedDaemonState, String) {
        let mut state = DaemonState::new();
        let mut config = crate::agent_runs::test_support::companion_config("accounts");
        config.tools = Some(state.tool_registry.resolve_descriptors(["bash"]).unwrap());
        let id = state.create_agent(config).unwrap().state.id;
        let mail = json!({
            "connector": {
                "id": "mail", "agentId": id, "type": "gmail", "accountLabel": "a@example.test",
                "status": "active", "createdAtMs": 1, "updatedAtMs": 1
            },
            "messages": [], "deleted": false, "authGeneration": "first"
        });
        let calendar = json!({
            "id": "calendar", "agentId": id, "accountLabel": "a@example.test",
            "authorizationGeneration": "first", "createdAtMs": 1, "updatedAtMs": 1
        });
        state
            .mail_records
            .insert("mail".into(), serde_json::from_value(mail).unwrap());
        state
            .calendar_connectors
            .insert("calendar".into(), serde_json::from_value(calendar).unwrap());
        (Arc::new(RwLock::new(state)), id)
    }

    async fn granted(state: &SharedDaemonState, id: &str) -> Vec<String> {
        let config = state.read().await.get_agent(id).unwrap().state.config;
        MAIL.iter()
            .chain(CALENDAR)
            .filter(|name| config.allows_tool(name))
            .map(|name| (*name).to_owned())
            .collect()
    }

    async fn patch(state: &SharedDaemonState, id: &str, body: serde_json::Value) {
        handle_update_agent(id, serde_json::to_vec(&body).unwrap(), state)
            .await
            .unwrap();
    }

    const READS: [&str; 2] = ["mail_list_messages", "calendar_list_events"];

    #[tokio::test]
    async fn presets_keep_connected_accounts_and_read_only_keeps_only_their_reads() {
        let (state, id) = connected_agent().await;
        let all: Vec<_> = MAIL.iter().chain(CALENDAR).copied().collect();
        for (mode, expected) in [
            ("operate", all.clone()),
            ("read_only", READS.to_vec()),
            ("full_access", all.clone()),
        ] {
            patch(&state, &id, json!({"permissionMode": mode})).await;
            assert_eq!(granted(&state, &id).await, expected, "{mode}");
        }
        let config = state.read().await.get_agent(&id).unwrap().state.config;
        assert!(PermissionMode::permits(&config, "mail_create_draft"));
        // Custom is the owner's exact list.
        patch(
            &state,
            &id,
            json!({"permissionMode": "custom", "tools": ["bash", "mail_list_messages"]}),
        )
        .await;
        assert_eq!(granted(&state, &id).await, ["mail_list_messages"]);
    }

    #[tokio::test]
    async fn read_only_refuses_account_changes_even_with_a_saved_grant() {
        let (state, id) = connected_agent().await;
        patch(&state, &id, json!({"permissionMode": "read_only"})).await;
        let config = state.read().await.get_agent(&id).unwrap().state.config;
        for name in MAIL.iter().chain(CALENDAR) {
            assert_eq!(
                PermissionMode::permits(&config, name),
                READS.contains(name),
                "{name}"
            );
        }
        update(&mut *state.write().await, &id, CALENDAR, true).unwrap();
        assert_eq!(granted(&state, &id).await, READS);
    }

    async fn chat_agent(mode: Option<&str>) -> (SharedDaemonState, String) {
        let (state, id) = connected_agent().await;
        if let Some(mode) = mode {
            // Why: only Custom takes a list; the other modes choose their own tools.
            let body = match mode {
                "custom" => json!({"permissionMode": mode, "tools": ["bash"]}),
                _ => json!({ "permissionMode": mode }),
            };
            patch(&state, &id, body).await;
        }
        let telegram = json!({
            "id": "t1", "agentId": id, "roomId": "telegram:t1", "bot": {"id": "12"},
            "createdAtMs": 1, "updatedAtMs": 1
        });
        let telegram = serde_json::from_value(telegram).unwrap();
        state.write().await.connectors.insert("t1".into(), telegram);
        (state, id)
    }

    async fn chat_tools(state: &SharedDaemonState, id: &str) -> Vec<&'static str> {
        let config = state.read().await.get_agent(id).unwrap().state.config;
        TELEGRAM
            .iter()
            .chain(DISCORD)
            .copied()
            .filter(|name| config.allows_tool(name))
            .collect()
    }

    #[tokio::test]
    async fn an_agent_connected_before_an_update_gets_its_chat_tools() {
        let lock = Mutex::new(());
        for (mode, expected) in [
            (Some("operate"), TELEGRAM.to_vec()),
            (Some("full_access"), TELEGRAM.to_vec()),
            (Some("read_only"), vec!["telegram_read"]),
            // Why: these lists belong to the owner.
            (Some("custom"), vec![]),
            (None, vec![]),
        ] {
            let (state, id) = chat_agent(mode).await;
            restore_chat_apps(&state, &lock).await;
            assert_eq!(chat_tools(&state, &id).await, expected, "{mode:?}");
        }
    }

    #[tokio::test]
    async fn chat_tools_come_and_go_with_the_connection() {
        let lock = Mutex::new(());
        let (state, id) = chat_agent(Some("custom")).await;
        sync_chat_app(&state, &lock, &id, TELEGRAM).await;
        assert_eq!(chat_tools(&state, &id).await, TELEGRAM);
        let record = |state: &mut DaemonState| {
            state.connectors.get_mut("t1").unwrap().deleted_at_ms = Some(2);
        };
        record(&mut *state.write().await);
        sync_chat_app(&state, &lock, &id, TELEGRAM).await;
        assert!(chat_tools(&state, &id).await.is_empty());
        let config = state.read().await.get_agent(&id).unwrap().state.config;
        assert!(config.allows_tool("bash"));
    }

    #[tokio::test]
    async fn a_disconnected_account_adds_nothing_to_a_preset() {
        let (state, id) = connected_agent().await;
        {
            let mut state = state.write().await;
            state.mail_records.get_mut("mail").unwrap().deleted = true;
            let calendar = state.calendar_connectors.get_mut("calendar").unwrap();
            calendar.deleted_at_ms = Some(2);
        }
        patch(&state, &id, json!({"permissionMode": "operate"})).await;
        assert!(granted(&state, &id).await.is_empty());
    }

    #[tokio::test]
    async fn connecting_and_disconnecting_changes_only_that_accounts_tools() {
        let (state, id) = connected_agent().await;
        let mut state = state.write().await;
        update(&mut state, &id, MAIL, true).unwrap();
        update(&mut state, &id, CALENDAR, true).unwrap();
        update(&mut state, &id, CALENDAR, true).unwrap();
        update(&mut state, &id, CALENDAR, false).unwrap();
        let tools = state.get_agent(&id).unwrap().state.config.tools.unwrap();
        let names: Vec<_> = tools.iter().map(|tool| tool.name.as_str()).collect();
        assert_eq!(names, ["bash", "mail_list_messages", "mail_create_draft"]);
    }
}
