//! Tools a chat already found or used stay on offer for its next message.
//! The chat's own visible messages are the only record, so a cleared or
//! compacted chat forgets them. This selects schemas and grants nothing: each
//! request and call still passes the current permission and readiness checks.
use super::{RunToolCatalog, DESCRIBE, ESSENTIALS, MAX_SCHEMA_BYTES, SEARCH};
use anima_core::{DataValue, Message, MessageRole};
use std::collections::{BTreeMap, BTreeSet};

impl RunToolCatalog {
    pub(crate) fn recall_from_chat(&self, messages: &[Message]) {
        if !self.discovery_enabled {
            return;
        }
        let names: Vec<_> = named_in_chat(messages)
            .into_iter()
            .filter(|name| !ESSENTIALS.contains(&name.as_str()))
            .filter(|name| {
                self.entries
                    .get(name)
                    .is_some_and(|entry| entry.bytes <= MAX_SCHEMA_BYTES)
            })
            .collect();
        // Oldest first, so the usual limits drop the least recent ones.
        self.hydrate(&names);
    }
}

/// Every tool the chat found or called, in order, with repeats.
fn named_in_chat(messages: &[Message]) -> Vec<String> {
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
                            names.extend(text(args, "name").map(str::to_owned));
                        }
                        (Some(name), ..) => names.push(name.to_owned()),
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
                        .map(str::to_owned),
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
