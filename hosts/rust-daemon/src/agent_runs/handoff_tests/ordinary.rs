use super::{call, write, Fixture};
use crate::agent_runs::action_receipts::OutcomeAdmission;
use anima_core::{DataValue, TaskStatus, ToolCall};

fn read(id: &str, file: &str) -> ToolCall {
    call(id, "read_file", &[("file_path", file)])
}

fn save(id: &str, file: &str, content: &str) -> ToolCall {
    call(
        id,
        "write_file",
        &[("file_path", file), ("content", content)],
    )
}

#[tokio::test]
async fn ordinary_chat_rechecks_both_notes_and_accepts_a_fresh_read() {
    let f = Fixture::new().await;
    let minutes = f.workspace.join("minutes.txt");
    std::fs::write(&minutes, "Book the courtyard").unwrap();
    std::fs::write(f.workspace.join("actions.txt"), "Lila owes the estimate").unwrap();
    let first = f.execute(read("minutes", "minutes.txt")).await;
    assert_eq!(first.data.unwrap().text, "     1| Book the courtyard");
    let actions = f.execute(read("actions", "actions.txt")).await;
    assert_eq!(actions.status, TaskStatus::Success);

    std::fs::write(&minutes, "Book the library").unwrap();
    let stale = f
        .execute(save("stale", "brief.txt", "Book the courtyard"))
        .await;
    assert!(stale
        .error
        .as_deref()
        .is_some_and(|s| s.contains("re-read")));
    assert!(!f.workspace.join("brief.txt").exists());
    f.execute(read("again", "minutes.txt")).await;
    for file in ["brief.txt", "reply.txt"] {
        let result = f.execute(save(file, file, "Book the library")).await;
        assert_eq!(result.status, TaskStatus::Success, "{:?}", result.error);
    }
}

#[tokio::test]
async fn only_the_returned_pages_bind_a_write_and_a_complete_reread_refreshes_them() {
    let f = Fixture::new().await;
    f.quote("shipping RM15\nchangeable\nitems RM510");
    for (id, offset) in [("top", 0.0), ("tail", -1.0)] {
        let mut page = read(id, "quote.txt");
        page.args.insert("offset".into(), DataValue::Number(offset));
        page.args.insert("limit".into(), DataValue::Number(1.0));
        let data = f.execute(page).await.data.unwrap();
        assert!(data.metadata.unwrap().contains_key("readFileNextLine"));
    }
    f.quote("shipping RM15\nunseen edit\nitems RM510");
    assert_eq!(
        f.execute(save("current", "reply.txt", "RM525"))
            .await
            .status,
        TaskStatus::Success
    );
    f.quote("shipping RM15\nunseen edit\nitems RM600");
    assert!(f
        .execute(save("obsolete", "draft.txt", "RM525"))
        .await
        .error
        .is_some());
    assert!(!f.workspace.join("draft.txt").exists());
    f.execute(read("refresh", "quote.txt")).await;
    assert_eq!(
        f.execute(save("updated", "draft.txt", "RM615"))
            .await
            .status,
        TaskStatus::Success
    );
}

#[tokio::test]
async fn writing_a_read_target_retires_only_its_own_old_page() {
    let f = Fixture::new().await;
    f.quote("RM525");
    std::fs::write(f.reply(), "").unwrap();
    for file in ["quote.txt", "reply.txt"] {
        assert_eq!(
            f.execute(read(file, file)).await.status,
            TaskStatus::Success
        );
    }
    for (id, file) in [("rewrite", "reply.txt"), ("copy", "draft.txt")] {
        assert_eq!(
            f.execute(save(id, file, "RM525")).await.status,
            TaskStatus::Success
        );
    }
    f.quote("RM600");
    assert!(f
        .execute(save("stale", "reply.txt", "old"))
        .await
        .error
        .is_some());
    assert_eq!(std::fs::read_to_string(f.reply()).unwrap(), "RM525");
}

#[tokio::test]
async fn explicit_selection_rechecks_other_ordinary_notes_and_stays_single_use() {
    let f = Fixture::new().await;
    f.quote("RM525");
    let a = f.workspace.join("actions.txt");
    std::fs::write(&a, "draft only").unwrap();
    f.execute(read("actions", "actions.txt")).await;
    let selected = f.select("selected").await;
    std::fs::write(&a, "check shipping").unwrap();
    assert!(f
        .execute(write("stale", &[&selected]))
        .await
        .error
        .is_some());
    assert!(!f.reply().exists());
    f.execute(read("refreshed", "actions.txt")).await;
    assert!(f
        .execute(save("fallback", "reply.txt", "wrong"))
        .await
        .error
        .is_some());
    assert_eq!(
        f.execute(write("draft", &[&selected])).await.status,
        TaskStatus::Success
    );
    assert!(f
        .execute(write("duplicate", &[&selected]))
        .await
        .error
        .is_some());
}

#[tokio::test]
async fn explicit_reread_can_refresh_an_ordinary_page_after_a_grant_change() {
    let f = Fixture::new().await;
    f.quote("RM500");
    f.execute(read("ordinary", "quote.txt")).await;
    {
        let mut state = f.coordinator.state.write().await;
        let original = state.get_agent(&f.run.agent_id).unwrap().state.config;
        let mut revoked = original.clone();
        revoked
            .tools
            .as_mut()
            .unwrap()
            .retain(|tool| tool.name != "read_file");
        state.restore_agent_config(&f.run.agent_id, revoked);
        state.restore_agent_config(&f.run.agent_id, original);
    }
    assert!(f
        .execute(save("old", "reply.txt", "old"))
        .await
        .error
        .is_some());
    assert!(!f.reply().exists());
    let fresh = f.select("fresh").await;
    assert_eq!(
        f.execute(write("current", &[&fresh])).await.status,
        TaskStatus::Success
    );
}

#[tokio::test]
async fn a_pending_ordinary_save_cannot_skip_a_change_or_a_new_selection() {
    use super::super::test_support::{ask_before_writes, decision, pending_approvals};
    use crate::approvals::ApprovalDecisionKind;
    for new_selection in [false, true] {
        let f = std::sync::Arc::new(Fixture::new().await);
        f.quote("RM524");
        f.execute(read("ordinary", "quote.txt")).await;
        f.coordinator
            .state
            .write()
            .await
            .approvals
            .set_policy(&f.run.agent_id, ask_before_writes());
        let writing = {
            let f = f.clone();
            tokio::spawn(async move { f.execute(save("pending", "reply.txt", "RM524")).await })
        };
        let pending = pending_approvals(&f.coordinator, 1).await.remove(0);
        if new_selection {
            f.select("new-selection").await;
        } else {
            f.quote("RM925");
        }
        f.coordinator
            .decide_approval(&pending.id, decision(ApprovalDecisionKind::AllowOnce, 1))
            .await
            .unwrap();
        assert!(writing.await.unwrap().error.is_some());
        assert!(!f.reply().exists());
    }
}

#[tokio::test]
async fn file_reads_calculations_and_discovery_do_not_contend_for_file_repair() {
    let f = Fixture::new().await;
    let cancel = anima_core::CancelSignal::new();
    let journal = super::RunActionJournal::new(
        &f.coordinator.state,
        f.coordinator.control_plane_transactions(),
        f.run.clone(),
        cancel.clone(),
        None,
    );
    journal.revalidate().await.unwrap();
    let _busy = f.coordinator.state.write().await;
    let inputs = [
        read("read", "quote.txt"),
        call("sum", "calculate", &[("expression", "500+24")]),
        call("search", "search_tools", &[("query", "files")]),
        call("describe", "describe_tool", &[("name", "write_file")]),
        call("offer", crate::second_opinion::OFFER_TOOL, &[]),
    ];
    for input in &inputs {
        assert!(matches!(
            journal.outcome_write_witness(input),
            Ok(OutcomeAdmission::Ready(None))
        ));
    }
    for name in ["write_file", "edit_file", "multi_edit", "mail_send", "bash"] {
        let effect = call("mutation", name, &[("file_path", "reply.txt")]);
        assert!(matches!(
            journal.outcome_write_witness(&effect),
            Ok(OutcomeAdmission::Busy)
        ));
    }
    cancel.cancel();
    for input in &inputs {
        assert!(journal.outcome_write_witness(input).is_err());
    }
}

#[tokio::test]
async fn a_busy_moment_delays_a_tool_call_and_keeps_later_refusals() {
    use crate::approvals::{ApprovalPolicy, PolicyAction, RiskClass};
    use crate::runs::{ActionStatus, RunStopRequest};
    for change in ["nothing", "tool", "policy", "stop", "cancel"] {
        let f = Fixture::new().await;
        let state = f.coordinator.state.clone();
        let run = f.run.clone();
        let cancel = f.context.cancel.clone().unwrap();
        let (done, mut waited) = tokio::sync::oneshot::channel();
        f.context
            .rpc_journal()
            .unwrap()
            .run_before_next_witness(move || {
                let mut guard = state.try_write_owned().unwrap();
                tokio::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                    match change {
                        "tool" => {
                            let runtime = guard.agents.get_mut(&run.agent_id).unwrap();
                            let mut config = runtime.config().clone();
                            config
                                .tools
                                .as_mut()
                                .unwrap()
                                .retain(|tool| tool.name != "write_file");
                            runtime.replace_config(config);
                        }
                        "policy" => {
                            guard.approvals.set_policy(
                                &run.agent_id,
                                ApprovalPolicy::default()
                                    .with(RiskClass::Write, PolicyAction::Deny),
                            );
                        }
                        "stop" => {
                            guard.runs.get_mut(&run.run_id).unwrap().stop = Some(RunStopRequest {
                                requested_at_ms: anima_core::primitives::now_millis(),
                            })
                        }
                        "cancel" => cancel.cancel(),
                        _ => {}
                    }
                    drop(guard);
                    done.send(()).unwrap();
                });
            });
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            f.execute(save("busy", "reply.txt", "RM524")),
        )
        .await
        .unwrap();
        assert!(waited.try_recv().is_ok(), "{change}");
        let allowed = change == "nothing";
        assert_eq!(
            result.status == TaskStatus::Success,
            allowed,
            "{change}: {:?}",
            result.error
        );
        assert_eq!(f.reply().exists(), allowed, "{change}");
        let state = f.coordinator.state.read().await;
        let receipts = &state.runs.get(&f.run.run_id).unwrap().action_receipts;
        assert_eq!(receipts.len(), 1, "{change}");
        assert_eq!(
            receipts[0].status,
            if allowed {
                ActionStatus::Succeeded
            } else {
                ActionStatus::Failed
            },
            "{change}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn tools_asked_for_together_finish_while_the_app_is_busy() {
    let f = Fixture::new().await;
    f.quote("RM500");
    let state = f.coordinator.state.clone();
    let transactions = f.coordinator.control_plane_transactions();
    let busy = tokio::spawn(async move {
        loop {
            {
                let _transaction = transactions.lock().await;
                let _state = state.write().await;
                tokio::time::sleep(std::time::Duration::from_millis(2)).await;
            }
            tokio::time::sleep(std::time::Duration::from_millis(3)).await;
        }
    });
    let saves = (0..6).map(|index| {
        let id = index.to_string();
        save(&id, &format!("{id}.txt"), "RM500")
    });
    let calls = saves.chain([read("read", "quote.txt")]);
    let results = futures::future::join_all(calls.map(|call| f.execute(call))).await;
    busy.abort();
    for result in results {
        assert_eq!(result.status, TaskStatus::Success, "{:?}", result.error);
    }
}

#[tokio::test]
async fn selecting_a_note_cannot_drop_it_from_a_write_that_only_cites_another_note() {
    let f = Fixture::new().await;
    f.quote("RM525");
    std::fs::write(f.workspace.join("other.txt"), "Lila").unwrap();
    assert_eq!(
        f.execute(read("plain", "quote.txt")).await.status,
        TaskStatus::Success
    );
    f.select("not-included").await;
    let other = super::reference(
        &f.execute(call(
            "other",
            "read_file",
            &[("file_path", "other.txt"), ("for_use", "write_file")],
        ))
        .await,
    );
    f.quote("RM600");
    assert!(f.execute(write("stale", &[&other])).await.error.is_some());
    assert!(!f.reply().exists());
    let fresh = f.select("refresh").await;
    assert_eq!(
        f.execute(write("both", &[&other, &fresh])).await.status,
        TaskStatus::Success
    );
}

#[cfg(windows)]
#[tokio::test]
async fn ordinary_chat_checks_again_at_checkpoint_publication() {
    let mut f = Fixture::new().await;
    let sid = win_custody::current_user_sid_string().unwrap();
    win_custody::SecurityDescriptor::from_sddl(&format!("D:P(A;OICI;FA;;;{sid})(A;OICI;FA;;;SY)"))
        .unwrap()
        .apply_to_tree(f._temp.path(), true)
        .unwrap();
    let store = f._temp.path().join("checkpoints");
    f.coordinator.state.write().await.checkpoint_root = Some(store.clone());
    let source = f.workspace.join("quote.txt");
    f.context = f
        .context
        .with_checkpoint_root(Some(store))
        .with_checkpoint_validation_hook(move || {
            std::fs::write(source, "RM900").unwrap();
        });
    f.quote("RM500");
    let first = f.execute(read("first", "quote.txt")).await;
    assert_eq!(first.status, TaskStatus::Success);
    let stale = f.execute(save("stale", "reply.txt", "RM500")).await;
    assert!(stale
        .error
        .as_deref()
        .is_some_and(|s| s.contains("re-read")));
    assert!(!f.reply().exists());
}
