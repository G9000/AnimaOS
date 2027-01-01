//! Tools a chat already found or used stay on offer for its next message.
//! The chat's own visible messages are the only record, so a cleared or
//! compacted chat forgets them. This selects schemas and grants nothing: each
//! request and call still passes the current permission and readiness checks.
use super::{RunToolCatalog, DESCRIBE, MAX_SCHEMA_BYTES, SEARCH};
use anima_core::{DataValue, Message, MessageRole};
use std::collections::{BTreeMap, BTreeSet};

impl RunToolCatalog {
    pub(crate) fn recall_from_chat(&self, messages: &[Message]) {
        if !self.discovery_enabled {
            return;
        }
        // Why: repeating the chat's steps in order keeps the tools its last message ended with.
        for (mention, name) in named_in_chat(messages) {
            let fits = self
                .entries
                .get(&name)
                .is_some_and(|entry| entry.bytes <= MAX_SCHEMA_BYTES);
            // Why: using a tool on offer does not renew its place during a run either.
            if fits && !(mention == Mention::Called && self.is_hydrated(&name)) {
                self.hydrate(&[name]);
            }
        }
    }

    fn is_hydrated(&self, name: &str) -> bool {
        self.hydrated
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .iter()
            .any(|current| current == name)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mention {
    Found,
    Called,
}

/// Every tool the chat found or called, in order, with repeats.
fn named_in_chat(messages: &[Message]) -> Vec<(Mention, String)> {
    let mut names = Vec::new();
    let mut searches = BTreeSet::new();
    for message in messages {
        let Some(metadata) = &message.content.metadata else {
            continue;
        };
        match message.role {
            MessageRole::Assistant => {
                let Some(DataValue::Array(calls)) = metadata.get("toolCalls") else {
                    continue;
                };
                for call in calls {
                    let DataValue::Object(call) = call else {
                        continue;
                    };
                    match (text(call, "name"), text(call, "id"), call.get("args")) {
                        (Some(SEARCH), Some(id), _) => {
                            searches.insert(id);
                        }
                        (Some(DESCRIBE), _, Some(DataValue::Object(args))) => {
                            names.extend(
                                text(args, "name").map(|name| (Mention::Found, name.to_owned())),
                            );
                        }
                        (Some(name), ..) => names.push((Mention::Called, name.to_owned())),
                        _ => {}
                    }
                }
            }
            MessageRole::Tool
                if text(metadata, "toolCallId").is_some_and(|id| searches.remove(id)) =>
            {
                let result: serde_json::Value =
                    serde_json::from_str(&message.content.text).unwrap_or_default();
                names.extend(
                    result["tools"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|tool| tool["name"].as_str())
                        .map(|name| (Mention::Found, name.to_owned())),
                );
            }
            _ => {}
        }
    }
    names
}

fn text<'a>(values: &'a BTreeMap<String, DataValue>, key: &str) -> Option<&'a str> {
    match values.get(key)? {
        DataValue::String(value) => Some(value),
        _ => None,
    }
}
