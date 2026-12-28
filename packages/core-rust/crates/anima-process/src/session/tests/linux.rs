use super::*;

fn available() -> bool {
    let supported = AppSession::supports_contained_start();
    assert!(
        supported || std::env::var_os("ANIMA_TEST_REQUIRE_PID_NAMESPACE").is_none(),
        "the Linux integration run requires child PID namespaces"
    );
    supported
}

#[tokio::test]
async fn contained_terminal_keeps_its_tty_cwd_environment_and_exit_code() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = sh(r#"test -t 0 && test -t 1 || exit 8
           printf 'started\n' > marker
           printf 'input? '
           read -r name
           echo "heard $name TERM=$TERM PAGER=$PAGER"
           /usr/bin/stty size
           exit 17"#);
    config.cwd = dir.path().into();
    config.env.push(("PAGER".into(), "cat".into()));
    let session = AppSession::start_contained(config);
    if !available() {
        assert!(session.is_err());
        assert!(!dir.path().join("marker").exists());
        return;
    }
    let session = session.unwrap();
    assert!(session.containment().is_strong());
    assert_eq!(
        session.wait(0, &until("input?", 5_000)).await,
        WaitOutcome::Matched
    );
    assert_eq!(
        std::fs::read_to_string(dir.path().join("marker")).unwrap(),
        "started\n"
    );
    session.resize(99, 32).unwrap();
    session.send(Some("Anima"), &[Key::Enter]).unwrap();
    let wait = WaitFor {
        until: None,
        settle: None,
        max: Duration::from_secs(5),
    };
    assert_eq!(session.wait(0, &wait).await, WaitOutcome::Exited);
    assert!(session
        .output_since(0, 2048)
        .text
        .contains("heard Anima TERM=xterm-256color PAGER=cat"));
    assert!(session.output_since(0, 2048).text.contains("32 99"));
    assert_eq!(session.exit().unwrap().code, 17);
    assert!(session.stop().await);
    assert!(session.stop().await);
}

#[tokio::test]
async fn a_detached_process_is_retired_on_stop_normal_exit_and_drop() {
    if !available() {
        return;
    }
    for outcome in ["stop", "exit", "drop"] {
        let dir = tempfile::tempdir().unwrap();
        let mut config = sh(r#"
            /usr/bin/setsid /bin/sh -c 'while :; do printf . >> beat; sleep 0.02; done' </dev/null >/dev/null 2>&1 &
            while [ ! -s beat ]; do sleep 0.02; done
            echo ready
            read -r answer
        "#);
        config.cwd = dir.path().into();
        let session = AppSession::start_contained(config).unwrap();
        assert_eq!(
            session.wait(0, &until("ready", 5_000)).await,
            WaitOutcome::Matched
        );
        let beat = dir.path().join("beat");
        match outcome {
            "stop" => assert!(session.stop().await),
            "exit" => {
                session.send(None, &[Key::Enter]).unwrap();
                let wait = WaitFor {
                    until: None,
                    settle: None,
                    max: Duration::from_secs(5),
                };
                assert_eq!(session.wait(0, &wait).await, WaitOutcome::Exited);
                assert_eq!(session.exit().unwrap().code, 0);
            }
            _ => {
                drop(session);
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
        let before = std::fs::read(&beat).unwrap();
        assert!(!before.is_empty());
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(std::fs::read(beat).unwrap(), before, "{outcome}");
    }
}

#[test]
fn revoked_or_unsafe_launch_never_reaches_the_command() {
    if !available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let marker = dir.path().join("started");
    let config = || {
        let mut config = sh("echo started > started");
        config.cwd = dir.path().into();
        config
    };
    let checks = std::cell::Cell::new(0);
    let result = AppSession::start_contained_checked(config(), || {
        checks.set(checks.get() + 1);
        if checks.get() == 1 {
            Ok(())
        } else {
            Err(std::io::Error::other("approval withdrawn"))
        }
    });
    assert!(matches!(result, Err(error) if error.to_string() == "approval withdrawn"));
    assert_eq!(
        checks.get(),
        2,
        "withdrawal during namespace setup must be checked"
    );
    let mut unsafe_env = config();
    unsafe_env
        .env
        .push(("LD_PRELOAD".into(), "startup-hook".into()));
    assert!(AppSession::start_contained(unsafe_env).is_err());
    assert!(!marker.exists());
}

#[tokio::test]
async fn contained_terminal_passes_ctrl_c_to_the_program() {
    if !available() {
        return;
    }
    let session = AppSession::start_contained(sh(
        "trap 'echo caught; exit 3' INT; echo ready; while :; do sleep 0.05; done",
    ))
    .unwrap();
    assert_eq!(
        session.wait(0, &until("ready", 5_000)).await,
        WaitOutcome::Matched
    );
    session.send(None, &[Key::CtrlC]).unwrap();
    let wait = WaitFor {
        until: None,
        settle: None,
        max: Duration::from_secs(5),
    };
    assert_eq!(session.wait(0, &wait).await, WaitOutcome::Exited);
    assert!(session.output_since(0, 2048).text.contains("caught"));
    assert_eq!(session.exit().unwrap().code, 3);
    assert!(session.stop().await);
}
