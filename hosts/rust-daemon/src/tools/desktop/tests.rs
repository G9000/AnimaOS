use super::*;
use crate::agent_runs::test_support::companion_config;
use crate::agent_runs::tool_scope::{select, Scope};
use crate::permissions::PermissionMode;
use std::collections::BTreeMap;

#[path = "privacy_tests.rs"]
mod privacy_tests;

fn desktop_config() -> anima_core::AgentConfig {
    let mut config = companion_config("desktop");
    config.tools = Some(
        ToolRegistry::new()
            .resolve_descriptors([OBSERVE, ACT])
            .unwrap(),
    );
    PermissionMode::Custom.store(&mut config);
    config
}

#[test]
fn desktop_requires_explicit_custom_or_unrestricted_grants_and_owner_chat() {
    let mut config = desktop_config();
    let direct = Scope {
        owner_chat: true,
        ..Scope::default()
    };
    let desktop_names = |config: &anima_core::AgentConfig, scope| {
        select(config, &[], scope)
            .into_iter()
            .filter(|tool| is_tool(&tool.name))
            .map(|tool| tool.name)
            .collect::<Vec<_>>()
    };
    assert_eq!(desktop_names(&config, direct).len(), 2);
    for scope in [
        Scope::default(),
        Scope {
            delegated: true,
            ..direct
        },
        Scope {
            peers: true,
            ..direct
        },
        Scope {
            helper_completion: true,
            ..direct
        },
        Scope {
            workflow_job: true,
            ..direct
        },
    ] {
        assert!(desktop_names(&config, scope).is_empty());
    }
    for mode in [
        PermissionMode::ReadOnly,
        PermissionMode::Operate,
        PermissionMode::FullAccess,
    ] {
        mode.store(&mut config);
        assert!(desktop_names(&config, direct).is_empty());
        assert!(!mode.tool_names().unwrap().iter().any(|name| is_tool(name)));
    }
    PermissionMode::Unrestricted.store(&mut config);
    assert_eq!(desktop_names(&config, direct).len(), 2);
    assert!(desktop_names(
        &config,
        Scope {
            delegated: true,
            ..direct
        }
    )
    .is_empty());
    assert!(desktop_names(&config, Scope::default()).is_empty());
    PermissionMode::Custom.store(&mut config);
    config
        .tools
        .as_mut()
        .unwrap()
        .retain(|tool| tool.name == ACT);
    assert!(desktop_names(&config, direct).is_empty());
    config.tools = Some(ToolRegistry::new().resolve_descriptors([OBSERVE]).unwrap());
    assert_eq!(desktop_names(&config, direct), [OBSERVE]);
}

fn observed() -> Observation {
    Observation {
        id: "fresh".into(),
        snapshot: Snapshot {
            window: Window {
                handle: 1249435,
                process_id: 91,
                started: "birth".into(),
                runtime_id: "native-id".into(),
                title: "Test window".into(),
                application: "Fixture".into(),
            },
            controls: vec![
                Control {
                    runtime_id: "native-button".into(),
                    role: "Button".into(),
                    name: "Apply".into(),
                    value: None,
                    toggle_state: None,
                    is_selected: None,
                    can_invoke: true,
                    can_edit: false,
                },
                Control {
                    runtime_id: "native-edit".into(),
                    role: "Edit".into(),
                    name: "Name".into(),
                    value: Some("previous".into()),
                    toggle_state: None,
                    is_selected: None,
                    can_invoke: false,
                    can_edit: true,
                },
            ],
            truncated: false,
        },
    }
}

fn request(name: &str, args: &[(&str, &str)]) -> ToolCall {
    ToolCall {
        id: "tool-1".into(),
        name: name.into(),
        args: BTreeMap::from_iter(
            args.iter()
                .map(|(k, v)| ((*k).to_owned(), DataValue::String((*v).into()))),
        ),
    }
}

#[test]
fn desktop_action_is_bound_to_the_latest_control_and_pattern() {
    let mut snapshot = observed();
    let mut click = request(
        ACT,
        &[
            ("observationId", "fresh"),
            ("controlId", "c1"),
            ("action", "invoke"),
        ],
    );
    assert_eq!(snapshot.action(&click).unwrap().index, 0);
    click
        .args
        .insert("controlId".into(), DataValue::String("c2".into()));
    assert_eq!(snapshot.action(&click).unwrap_err(), INVALID);
    click
        .args
        .insert("action".into(), DataValue::String("set_value".into()));
    click
        .args
        .insert("value".into(), DataValue::String("Alice".into()));
    assert_eq!(snapshot.action(&click).unwrap().value, Some("Alice"));
    click
        .args
        .insert("handle".into(), DataValue::String("foreign".into()));
    assert_eq!(snapshot.action(&click).unwrap_err(), INVALID);
    click.args.remove("handle");
    for value in [
        "line\nbreak",
        "unsafe\u{202e}change",
        "hidden\u{2060}joiner",
        "hidden\u{034f}joiner",
        "soft\u{00ad}hyphen",
        "line\u{2028}separator",
        "paragraph\u{2029}separator",
        "password=private",
        &"a".repeat(513),
    ] {
        click
            .args
            .insert("value".into(), DataValue::String(value.into()));
        assert_eq!(snapshot.action(&click).unwrap_err(), INVALID);
    }
    click
        .args
        .insert("value".into(), DataValue::String("Alice".into()));
    snapshot.snapshot.controls[1].value = Some("password=private".into());
    assert_eq!(snapshot.action(&click).unwrap_err(), INVALID);
    snapshot.id.clear();
    assert_eq!(snapshot.action(&click).unwrap_err(), STALE);
}

#[test]
fn desktop_snapshot_binds_toggle_and_selection_state_to_approval() {
    let mut view = observed();
    let control = &mut view.snapshot.controls[0];
    control.toggle_state = Some(ToggleState::Off);
    control.is_selected = Some(false);
    let before = view.snapshot.clone();
    let result: serde_json::Value = serde_json::from_str(&view.result()).unwrap();
    assert_eq!(result["controls"][0]["toggleState"], "Off");
    assert_eq!(result["controls"][0]["isSelected"], false);
    assert!(result["controls"][1].get("toggleState").is_none());
    view.snapshot.controls[0].toggle_state = Some(ToggleState::On);
    assert_ne!(before, view.snapshot);
    view.snapshot.controls[0].toggle_state = Some(ToggleState::Off);
    view.snapshot.controls[0].is_selected = Some(true);
    assert_ne!(before, view.snapshot);
}

#[test]
fn desktop_selection_is_local_and_approval_is_single_flight() {
    let turn = Arc::new(Turn::default());
    assert!(turn.review(&request(OBSERVE, &[("handle", "41")])).is_err());
    let read = request(OBSERVE, &[]);
    let pending = turn.review(&read).unwrap();
    assert!(turn.review(&read).is_err());
    drop(pending);
    turn.view.lock().unwrap().observed = Some(observed());
    let pending = turn
        .review(&request(
            ACT,
            &[
                ("observationId", "fresh"),
                ("action", "invoke"),
                ("controlId", "c1"),
            ],
        ))
        .unwrap();
    assert_eq!(
        pending.call.args["control"],
        DataValue::String("Button: Apply".into())
    );
    assert_eq!(
        pending.call.args["target"],
        DataValue::String("Fixture (PID 91) — Test window".into())
    );
    pending.close();
    drop(pending);
    assert!(turn.review(&read).is_err());
}

#[test]
fn desktop_observation_drops_sensitive_controls_without_renumbering_safe_controls() {
    let mut view = observed();
    view.snapshot.window.title = "File password=private".into();
    view.snapshot.controls[0].name = "password=labelprivate".into();
    let result = view.result();
    assert!(!result.contains("private"));
    assert!(!result.contains("\"c1\""));
    assert!(result.contains("\"c2\""));
    view.snapshot.controls[1].value = Some("password=valueprivate".into());
    let result = view.result();
    assert!(!result.contains("private"));
    assert!(!result.contains("\"c2\""));
}

#[test]
fn desktop_observation_omits_native_identifiers() {
    let result = observed().result();
    assert!(
        !result.contains("native-") && !result.contains("1249435") && !result.contains("birth")
    );
    assert!(result.contains("set_value"));
    assert!(result.contains("invoke"));
}

#[cfg(windows)]
mod native {
    use super::*;
    use crate::agent_runs::test_support::{
        decision, gated_context, ledger_run, pending_approvals, tool_input,
    };
    use crate::agent_runs::AgentRunCoordinator;
    use crate::approvals::{ApprovalDecisionKind, ApprovalPolicy, PolicyAction, RiskClass};
    use crate::runs::RunLink;
    use crate::state::DaemonState;
    use tokio::io::{AsyncBufReadExt, BufReader};
    use tokio::sync::RwLock;

    struct Owner {
        coordinator: AgentRunCoordinator,
        context: ToolExecutionContext,
        link: RunLink,
        agent: AgentState,
        state: crate::app::SharedDaemonState,
    }

    impl Owner {
        async fn new() -> Self {
            let mut daemon = DaemonState::new();
            daemon.execution = Arc::new(
                crate::execution_backends::ExecutionService::default()
                    .with_host_execution_for_test(),
            );
            let agent = daemon.create_agent(desktop_config()).unwrap().state;
            daemon.approvals.set_policy(
                &agent.id,
                ApprovalPolicy::default().with(RiskClass::Exec, PolicyAction::Allow),
            );
            let state = Arc::new(RwLock::new(daemon));
            let coordinator = AgentRunCoordinator::new(state.clone(), Arc::new(Semaphore::new(2)));
            let link = ledger_run(&coordinator, &agent.id, "chat:desktop").await;
            let cancel = state.read().await.live.runs().register(&link.run_id).cancel;
            let journal = RunActionJournal::new(
                &state,
                coordinator.control_plane_transactions(),
                link.clone(),
                cancel.clone(),
                None,
            );
            let context = gated_context(&coordinator, &link, cancel)
                .await
                .with_standing_owner_turn(true)
                .with_desktop(true)
                .with_action_journal(journal);
            Self {
                coordinator,
                context,
                link,
                agent,
                state,
            }
        }

        fn start(&self, mut call: ToolCall) -> tokio::task::JoinHandle<TaskResult<Content>> {
            call.id = uuid::Uuid::new_v4().to_string();
            let context = self.context.clone();
            let agent = self.agent.clone();
            let input = tool_input(&agent.id, &self.link.session_id);
            tokio::spawn(async move { context.execute_tool(agent, input, call).await })
        }

        async fn decide(&self, kind: ApprovalDecisionKind) {
            let request = pending_approvals(&self.coordinator, 1).await.remove(0);
            assert!(!request.arguments_truncated && request.arguments.contains("target"));
            self.coordinator
                .decide_approval(&request.id, decision(kind, request.revision))
                .await
                .unwrap();
        }

        async fn allow(&self, call: ToolCall) -> TaskResult<Content> {
            let pending = self.start(call);
            self.decide(ApprovalDecisionKind::AllowOnce).await;
            pending.await.unwrap()
        }

        async fn observe(&self) -> serde_json::Value {
            let result = self.allow(request(OBSERVE, &[])).await;
            assert_eq!(result.error, None);
            let text = result.data.unwrap().text;
            assert!(!text.to_lowercase().contains("sentinel"));
            serde_json::from_str(&text).unwrap()
        }
    }

    #[tokio::test]
    async fn desktop_receipt_survives_a_sibling_approval_but_never_a_different_call() {
        let owner = Owner::new().await;
        let journal = owner.context.action_journal.as_ref().unwrap();
        let mut call = request(OBSERVE, &[]);
        journal.begin(&call).await.unwrap();
        owner
            .state
            .write()
            .await
            .runs
            .get_mut(&owner.link.run_id)
            .unwrap()
            .status = crate::runs::RunStatus::AwaitingApproval;
        authority(journal, &call, true).await.unwrap();
        call.id = "unapproved".into();
        assert!(authority(journal, &call, true).await.is_err());
    }

    #[tokio::test]
    async fn desktop_denial_never_opens_picker_and_ends_turn_access_even_with_exec_allow() {
        let owner = Owner::new().await;
        let pending = owner.start(request(OBSERVE, &[]));
        owner.decide(ApprovalDecisionKind::Deny).await;
        assert!(pending.await.unwrap().error.is_some());
        let retry = owner.start(request(OBSERVE, &[])).await.unwrap();
        assert_eq!(retry.error.as_deref(), Some(CLOSED));
        let state = owner.state.read().await;
        assert!(state.approvals.pending().is_empty());
        assert!(state
            .runs
            .get(&owner.link.run_id)
            .unwrap()
            .action_receipts
            .is_empty());
    }

    #[tokio::test]
    async fn desktop_grant_revocation_while_reviewing_prevents_dispatch() {
        let owner = Owner::new().await;
        owner
            .context
            .desktop
            .as_ref()
            .unwrap()
            .view
            .lock()
            .unwrap()
            .observed = Some(observed());
        let pending = owner.start(request(OBSERVE, &[]));
        pending_approvals(&owner.coordinator, 1).await;
        owner
            .state
            .write()
            .await
            .update_agent(
                &owner.agent.id,
                anima_core::AgentConfigUpdate {
                    tools: Some(vec![]),
                    ..Default::default()
                },
            )
            .unwrap();
        owner.decide(ApprovalDecisionKind::AllowOnce).await;
        assert!(pending.await.unwrap().error.is_some());
        let state = owner.state.read().await;
        assert!(state
            .runs
            .get(&owner.link.run_id)
            .unwrap()
            .action_receipts
            .is_empty());
    }

    fn target(view: &serde_json::Value, name: &str, value: Option<&str>) -> ToolCall {
        let control = view["controls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["name"] == name)
            .unwrap();
        let mut call = request(
            ACT,
            &[
                ("observationId", view["observationId"].as_str().unwrap()),
                ("controlId", control["controlId"].as_str().unwrap()),
                (
                    "action",
                    if value.is_some() {
                        "set_value"
                    } else {
                        "invoke"
                    },
                ),
            ],
        );
        if let Some(text) = value {
            call.args
                .insert("value".into(), DataValue::String(text.into()));
        }
        call
    }

    async fn fixture(frame: bool) -> (tokio::process::Child, String) {
        use std::process::Stdio;
        let mut peer = tokio::process::Command::new(windows::powershell().unwrap())
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-STA",
                "-Command",
                include_str!("fixture.ps1"),
            ])
            .env("ANIMA_TEST_FRAME", if frame { "1" } else { "0" })
            .creation_flags(0x08000000)
            .stdout(Stdio::piped())
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(peer.stdout.take().unwrap()).lines();
        let first = tokio::time::timeout(std::time::Duration::from_secs(15), lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        (peer, first)
    }

    #[tokio::test]
    #[ignore = "exercises Windows UI Automation on a private non-input desktop"]
    async fn desktop_real_window_value_invoke_and_readback() {
        if std::env::var_os("ANIMA_TEST_DESKTOP").is_none() {
            let module = module_path!().split_once("::").unwrap().1;
            let shell = windows::powershell().unwrap();
            let home = shell.parent().unwrap();
            let system = home.ancestors().nth(2).unwrap();
            let root = system.parent().unwrap();
            let profile = tempfile::tempdir().unwrap();
            let status = tokio::process::Command::new(&shell)
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    include_str!("isolated-test.ps1"),
                ])
                .env_clear()
                .env("SystemRoot", root)
                .env("WINDIR", root)
                .env("PATH", system)
                .env("PSModulePath", home.join("Modules"))
                .envs(
                    ["TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA"]
                        .map(|name| (name, profile.path())),
                )
                .current_dir(profile.path())
                .env("ANIMA_TEST_EXE", std::env::current_exe().unwrap())
                .env(
                    "ANIMA_TEST_CASE",
                    format!("{module}::desktop_real_window_value_invoke_and_readback"),
                )
                .creation_flags(0x08000000)
                .kill_on_drop(true)
                .status()
                .await
                .unwrap();
            profile.close().unwrap();
            assert!(status.success(), "isolated desktop check failed");
            return;
        }
        let (mut frame, ready) = fixture(true).await;
        assert_eq!(ready, "ready");
        let (mut peer, target_window) = fixture(false).await;
        let window: Window = serde_json::from_str(&target_window).unwrap();
        assert_eq!(peer.id(), Some(window.process_id));
        let owner = Owner::new().await;
        let turn = owner.context.desktop.as_ref().unwrap();
        // Inject the test peer identity, never an interactive owner's picker or window list.
        turn.view.lock().unwrap().observed = Some(Observation {
            id: String::new(),
            snapshot: Snapshot {
                window,
                controls: vec![],
                truncated: false,
            },
        });
        let initial = owner.observe().await;
        for name in ["Multiline notes", "WPF notes"] {
            let notes = initial["controls"]
                .as_array()
                .unwrap()
                .iter()
                .find(|item| item["name"] == name)
                .expect("the fixture exposes its multiline field");
            assert_eq!(notes["actions"], serde_json::json!([]), "{name}");
        }
        let label = "Anima — 你好";
        let edit = target(&initial, "Test field", Some(label));
        let result = owner.allow(edit.clone()).await;
        assert_eq!(result.error, None);
        assert_eq!(
            owner.start(edit).await.unwrap().error.as_deref(),
            Some(STALE)
        );
        let updated = owner.observe().await;
        assert!(updated["controls"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["value"] == label));
        let has_toggle_state = |view: &serde_json::Value, state: &str| {
            view["controls"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["name"] == "Include details" && c["toggleState"] == state)
        };
        assert!(has_toggle_state(&updated, "Off"));
        let pending = owner.start(target(&updated, "Apply test field", None));
        pending_approvals(&owner.coordinator, 1).await;
        let toggle = std::env::temp_dir().join(format!(
            "{}.toggle",
            std::env::var("ANIMA_TEST_DESKTOP").unwrap()
        ));
        std::fs::write(&toggle, b"toggle").unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while toggle.try_exists().unwrap() {
                tokio::time::sleep(std::time::Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("fixture should confirm the checkbox changed during review");
        owner.decide(ApprovalDecisionKind::AllowOnce).await;
        assert_eq!(pending.await.unwrap().error.as_deref(), Some(STALE));
        let updated = owner.observe().await;
        assert!(has_toggle_state(&updated, "On"));
        assert!(updated["controls"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["name"] == "Waiting"));
        let click = target(&updated, "Apply test field", None);
        let result = owner.allow(click).await;
        assert_eq!(result.error, None);
        let saved = owner.observe().await;
        let button = target(&saved, "Apply test field", None);
        assert!(saved["controls"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["name"] == format!("Saved 1 {label}")));
        turn.view
            .lock()
            .unwrap()
            .observed
            .as_mut()
            .unwrap()
            .snapshot
            .controls[0]
            .name = "Stale field".into();
        assert_eq!(owner.allow(button).await.error.as_deref(), Some(STALE));
        let checked = owner.observe().await;
        assert!(checked["controls"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["name"] == format!("Saved 1 {label}")));
        let button = target(&checked, "Apply test field", None);
        turn.view
            .lock()
            .unwrap()
            .observed
            .as_mut()
            .unwrap()
            .snapshot
            .window
            .runtime_id
            .push_str(".changed");
        assert_eq!(owner.allow(button).await.error.as_deref(), Some(CLOSED));
        assert!(turn.view.lock().unwrap().closed);
        assert!(!owner.context.cancel.as_ref().unwrap().is_cancelled());
        {
            let state = owner.state.read().await;
            let run = state.runs.get(&owner.link.run_id).unwrap();
            let receipt = run.action_receipts.last().unwrap();
            assert_eq!(receipt.name, ACT);
            assert_eq!(receipt.status, crate::runs::ActionStatus::Failed);
        }
        peer.kill().await.unwrap();
        frame.kill().await.unwrap();
    }
}
