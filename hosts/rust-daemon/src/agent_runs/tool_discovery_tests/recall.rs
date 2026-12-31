//! A chat keeps the tools it found, without looking them up or trusting them again.
use super::*;

fn find_and_save() -> Vec<Step> {
    vec![
        Step::Tools(vec![call("find", "search_tools", "query", "memory_add")]),
        Step::Tools(vec![call("save", "memory_add", "content", "First note")]),
        Step::Text(vec!["Saved"]),
    ]
}

#[tokio::test]
async fn the_next_message_starts_with_found_tools_and_repeats_the_same_beginning() {
    let model = ScriptedModel::new(
        find_and_save()
            .into_iter()
            .chain([
                Step::Tools(vec![call("again", "memory_add", "content", "Second note")]),
                Step::Text(vec!["Saved again"]),
                Step::Text(vec!["Another chat"]),
            ])
            .collect(),
    );
    let (coordinator, id) = coordinator_with(model.clone()).await;
    configure(&coordinator, &id, true).await;
    for (chat, input) in [
        ("chat:recall", "Save my first note"),
        ("chat:recall", "Save my second note"),
        ("chat:other", "Hello"),
    ] {
        let outcome = coordinator
            .run(chat_request(&id, chat, input))
            .await
            .unwrap();
        assert_eq!(outcome.result.status, "success");
    }

    let configs = model.configs();
    let requests = model.requests();
    assert_eq!(requests.len(), 6);
    assert!(configs[3].allows_tool("memory_add"));
    assert!(!configs[5].allows_tool("memory_add"), "only its own chat");
    let fixed = |index: usize| requests[index].cacheable_system().unwrap().0;
    for next in 2..5 {
        assert_eq!(configs[next].tools, configs[1].tools, "request {next}");
        assert_eq!(fixed(next), fixed(1), "request {next}");
        let earlier = &requests[next - 1].messages;
        assert!(requests[next].messages.len() > earlier.len());
        for (earlier, later) in earlier.iter().zip(&requests[next].messages) {
            assert_eq!(earlier.role, later.role, "request {next}");
            assert_eq!(earlier.content.text, later.content.text, "request {next}");
        }
    }
}

#[tokio::test]
async fn a_tool_removed_between_messages_is_not_offered_again() {
    let model = ScriptedModel::new(
        find_and_save()
            .into_iter()
            .chain([
                Step::Tools(vec![call("again", "memory_add", "content", "Refused note")]),
                Step::Text(vec!["Not available"]),
            ])
            .collect(),
    );
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let mut config = configure(&coordinator, &id, true).await;
    coordinator
        .run(chat_request(&id, "chat:recall-removed", "Save my note"))
        .await
        .unwrap();
    config
        .tools
        .as_mut()
        .unwrap()
        .retain(|tool| tool.name != "memory_add");
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(&id, config);
    coordinator
        .run(chat_request(&id, "chat:recall-removed", "Save another"))
        .await
        .unwrap();

    assert!(!model.configs()[3].allows_tool("memory_add"));
    let state = coordinator.state.read().await;
    let notes = state.memory.read().await.snapshot().memories;
    assert!(notes.iter().any(|note| note.content == "First note"));
    assert!(!notes.iter().any(|note| note.content == "Refused note"));
}
