use super::*;
use anima_core::{Content, DataValue, Message, MessageRole};
use std::collections::BTreeMap;

fn data(value: serde_json::Value) -> DataValue {
    match value {
        serde_json::Value::Object(fields) => DataValue::Object(object(fields)),
        serde_json::Value::Array(items) => DataValue::Array(items.into_iter().map(data).collect()),
        serde_json::Value::String(text) => DataValue::String(text),
        _ => DataValue::Null,
    }
}

fn object(fields: serde_json::Map<String, serde_json::Value>) -> BTreeMap<String, DataValue> {
    fields
        .into_iter()
        .map(|(key, value)| (key, data(value)))
        .collect()
}

fn message(role: MessageRole, text: &str, metadata: serde_json::Value) -> Message {
    let serde_json::Value::Object(metadata) = metadata else {
        unreachable!()
    };
    Message {
        id: "message".into(),
        agent_id: "agent".into(),
        room_id: "catalog-session".into(),
        content: Content {
            text: text.into(),
            attachments: None,
            metadata: Some(object(metadata)),
        },
        role,
        created_at_ms: 1,
    }
}

fn called(id: &str, name: &str, args: serde_json::Value) -> Message {
    message(
        MessageRole::Assistant,
        "",
        serde_json::json!({"toolCalls":[{"id":id, "name":name, "args":args}]}),
    )
}

fn answered(id: &str, text: &str) -> Message {
    message(
        MessageRole::Tool,
        text,
        serde_json::json!({"toolCallId":id}),
    )
}

#[tokio::test]
async fn a_chat_recalls_found_described_and_called_tools_only() {
    let (_state, _, _, catalog) = fixture(&[
        "calculate",
        "read_file",
        "write_file",
        "grep",
        "todo_write",
        "memory_search",
    ])
    .await;
    let start = catalog.visible_tool_names();
    catalog.recall_from_chat(&[]);
    assert_eq!(catalog.visible_tool_names(), start);
    catalog.recall_from_chat(&[
        called("find", "search_tools", serde_json::json!({"query":"file"})),
        answered(
            "find",
            r#"{"tools":[{"name":"write_file"},{"name":"missing_tool"}]}"#,
        ),
        called("exact", "describe_tool", serde_json::json!({"name":"grep"})),
        called("use", "read_file", serde_json::json!({"path":"a.txt"})),
        // Another tool's output cannot bring a tool in.
        answered("use", r#"{"tools":[{"name":"todo_write"}]}"#),
        answered("unknown", r#"{"tools":[{"name":"todo_write"}]}"#),
        called("broken", "search_tools", serde_json::json!({"query":"x"})),
        answered("broken", "Search failed"),
    ]);
    let mut expected = start;
    expected.extend(["write_file", "grep", "read_file"].map(String::from));
    assert_eq!(catalog.visible_tool_names(), expected);
}

#[tokio::test]
async fn a_recalled_tool_still_needs_current_permission() {
    use crate::approvals::{ApprovalPolicy, PolicyAction, RiskClass};
    let used = [called("use", "write_file", serde_json::json!({}))];
    let request = anima_core::ToolCall {
        id: "again".into(),
        name: "write_file".into(),
        args: BTreeMap::new(),
    };
    let (state, agent, run, catalog) = fixture(&["write_file", "grep"]).await;
    catalog.recall_from_chat(&used);
    assert!(catalog.visible_tool_names().contains("write_file"));
    state.write().await.approvals.set_policy(
        &agent.id,
        ApprovalPolicy::default().with(RiskClass::Write, PolicyAction::Deny),
    );
    assert!(!catalog.visible_tool_names().contains("write_file"));

    let (state, agent, run_only, mut catalog) = fixture(&["write_file", "grep"]).await;
    catalog.recall_from_chat(&used);
    Arc::get_mut(&mut catalog)
        .unwrap()
        .prepare_owner(&*state.read().await, "Use only grep for this task");
    assert!(!catalog.visible_tool_names().contains("write_file"));
    assert!(catalog
        .check_call(&agent, &run_only, &request)
        .await
        .is_err());
    assert_ne!(run.run_id, run_only.run_id);
}

#[tokio::test]
async fn the_next_message_starts_with_the_tools_the_last_one_ended_with() {
    let names = [
        "calculate",
        "read_file",
        "write_file",
        "glob",
        "grep",
        "list_dir",
        "edit_file",
        "todo_write",
        "memory_add",
    ];
    let (_state, agent, run, last) = fixture(&names).await;
    let mut chat = Vec::new();
    for (step, name) in names.iter().enumerate() {
        if step == names.len() - 1 {
            chat.push(called("use", names[0], serde_json::json!({})));
        }
        last.describe(&agent, &run, name).await.unwrap();
        chat.push(called(
            name,
            "describe_tool",
            serde_json::json!({"name":name}),
        ));
    }
    let (_state, _, _, next) = fixture(&names).await;
    next.recall_from_chat(&chat);
    assert_eq!(next.visible_tool_names(), last.visible_tool_names());
    assert!(!next.visible_tool_names().contains(names[0]));
}

#[tokio::test]
async fn controls_offered_on_every_request_take_no_place() {
    let names = [
        "calculate",
        "read_file",
        "write_file",
        "glob",
        "grep",
        "list_dir",
        "edit_file",
        "todo_write",
        "manage_chat_goal",
        "rename_chat",
    ];
    let (_state, _, _, catalog) = fixture(&names).await;
    catalog.recall_from_chat(&names.map(|name| called(name, name, serde_json::json!({}))));
    for name in &names[..8] {
        assert!(catalog.visible_tool_names().contains(*name), "{name}");
    }
}

#[tokio::test]
async fn recall_keeps_the_most_recent_tools_within_the_usual_limit() {
    let names = [
        "calculate",
        "read_file",
        "write_file",
        "glob",
        "grep",
        "list_dir",
        "edit_file",
        "todo_write",
        "memory_add",
        "memory_search",
    ];
    let (_state, _, _, catalog) = fixture(&names).await;
    catalog.recall_from_chat(&names.map(|name| called(name, name, serde_json::json!({}))));
    let visible = catalog.visible_tool_names();
    assert!(!visible.contains("calculate"));
    // Always offered, so it takes no place from the eight recalled tools.
    assert!(visible.contains("memory_search"));
    for name in &names[1..9] {
        assert!(visible.contains(*name), "{name}");
    }
}
