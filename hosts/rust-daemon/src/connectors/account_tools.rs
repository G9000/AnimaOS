//! Built-in tools that come with an owner's connected account. Connecting
//! grants them, disconnecting removes them, and a permission preset keeps them.
use anima_core::AgentConfigUpdate;

use crate::{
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
    [mail, calendar]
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
