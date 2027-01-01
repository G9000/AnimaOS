//! The owner's second-opinion choices: whether agents may offer one on a
//! reply worth checking, and who gives it. Off until the owner turns it on.
use serde::{Deserialize, Serialize};

/// The tool an agent calls to mark the reply it is about to write.
pub(crate) const OFFER_TOOL: &str = "offer_second_opinion";

/// Who gives a second opinion. Every reviewer starts fresh: it sees the
/// question and the answer, never the rest of the chat, and has no tools.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Reviewer {
    /// The model the chat itself uses.
    #[default]
    SameModel,
    /// One model for every chat.
    Model { provider: String, model: String },
    /// Another of the owner's agents, with its own model and personality.
    Agent { agent_id: String },
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SecondOpinionSettings {
    /// Agents may offer a second opinion on replies worth checking.
    pub(crate) enabled: bool,
    #[serde(default)]
    pub(crate) reviewer: Reviewer,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::DaemonState;

    #[test]
    fn choices_survive_a_restart_and_an_older_save_loads_as_off() {
        let mut source = DaemonState::new();
        let chosen = SecondOpinionSettings {
            enabled: true,
            reviewer: Reviewer::Agent {
                agent_id: "agent-2".into(),
            },
        };
        source.set_second_opinion(Some(chosen.clone()));
        let mut payload = serde_json::to_value(source.control_plane_snapshot()).unwrap();
        assert_eq!(
            payload["secondOpinion"],
            serde_json::json!({"enabled": true, "reviewer": {"kind": "agent", "agentId": "agent-2"}})
        );
        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(serde_json::from_value(payload.clone()).unwrap())
            .unwrap();
        assert_eq!(restored.second_opinion(), chosen);

        payload.as_object_mut().unwrap().remove("secondOpinion");
        restored
            .restore_control_plane_snapshot(serde_json::from_value(payload).unwrap())
            .unwrap();
        assert_eq!(restored.second_opinion(), SecondOpinionSettings::default());
        assert!(!restored.second_opinion().enabled);
    }
}
