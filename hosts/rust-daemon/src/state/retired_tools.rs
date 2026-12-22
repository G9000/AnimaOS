use super::ControlPlaneSnapshot;
use anima_core::AgentConfig;

// Only a saved profile may contain these names. Keep this list out of the
// tool registry so a new request for any of them still fails validation.
const REMOVED: &[&str] = &[
    "apply_document_edit",
    "calendar_create_event",
    "calendar_delete_event",
    "calendar_list_events",
    "calendar_update_event",
    "create_discord_channel",
    "create_discord_thread",
    "delete_discord_channel",
    "delete_discord_channel_permission",
    "drive_read",
    "drive_search",
    "exa_search",
    "follow_discord_announcement",
    "get_discord_channel",
    "get_discord_channel_permissions",
    "import_github_skill",
    "inspect_office_document",
    "list_discord_channels",
    "list_discord_threads",
    "mail_create_draft",
    "mail_list_messages",
    "manage_discord_thread_members",
    "microsoft_files_read",
    "propose_document_edit",
    "read_discord_thread",
    "read_document",
    "read_document_source",
    "rename_discord_thread",
    "reorder_discord_channels",
    "send_discord_file",
    "set_discord_channel_permissions",
    "set_discord_voice_status",
    "update_discord_channel",
    "update_discord_thread",
    "write_document",
];

pub(crate) fn was_removed(name: &str) -> bool {
    REMOVED.contains(&name)
}

fn strip(config: &mut AgentConfig) {
    if let Some(tools) = &mut config.tools {
        tools.retain(|tool| !was_removed(&tool.name));
    }
}

pub(super) fn migrate(snapshot: &mut ControlPlaneSnapshot) {
    for agent in &mut snapshot.agents {
        strip(&mut agent.state.config);
    }
    for swarm in &mut snapshot.swarms {
        strip(&mut swarm.config.manager);
        for worker in &mut swarm.config.workers {
            strip(worker);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retired_names_have_no_call_handler_or_discoverable_schema() {
        let registry = crate::tools::ToolRegistry::new();
        for name in REMOVED {
            assert!(registry.lookup(name).is_none(), "{name} can still execute");
            assert!(
                registry.descriptor(name).is_none(),
                "{name} is still registered"
            );
        }
        for name in [
            "bash",
            "execute_code",
            "app_start",
            "app_send",
            "app_read",
            "app_stop",
            "acp_start",
            "acp_prompt",
            "acp_read",
            "acp_cancel",
            "acp_stop",
            "browser_navigate",
            "browser_act",
            "browser_observe",
            "read_file",
            "write_file",
        ] {
            assert!(registry.descriptor(name).is_some(), "missing {name}");
        }
    }
}
