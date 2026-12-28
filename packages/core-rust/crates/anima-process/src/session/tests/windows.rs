//! Real ConPTY sessions with Node as the program.
use super::*;
use std::path::Path;

const EXITED: WaitFor = WaitFor {
    until: None,
    settle: None,
    max: Duration::from_secs(10),
};

fn config(root: &Path, script: &str) -> AppSessionConfig {
    std::fs::write(root.join("app.js"), script).unwrap();
    let mut config = AppSessionConfig::new("node", vec!["app.js".into()], root);
    config.env = ["PATH", "SystemRoot", "TEMP"]
        .into_iter()
        .map(|name| (name.to_string(), std::env::var(name).unwrap()))
        .collect();
    config
}

/// Starts `script` in `root` with only the variables Windows programs need.
fn start(root: &Path, script: &str) -> AppSession {
    AppSession::start_contained(config(root, script)).unwrap()
}

async fn shows(session: &AppSession, text: &str) {
    let outcome = session.wait(0, &until(text, 10_000)).await;
    assert_eq!(
        outcome,
        WaitOutcome::Matched,
        "{text}: {:?}",
        session.output_since(0, 4096).text
    );
}

/// Starts a detached process that keeps writing a file, then stays open.
const DETACHED: &str = r#"
const child = require('child_process').spawn(process.execPath, ['-e',
  `setInterval(() => require('fs').writeFileSync('heartbeat', String(Date.now())), 20)`],
  { detached: true, stdio: 'ignore' });
child.unref();
const seen = setInterval(() => {
  if (require('fs').existsSync('heartbeat')) { clearInterval(seen); console.log('detached'); }
}, 20);
setInterval(() => {}, 1000);
"#;

/// Whether the detached process stops writing, allowing it `limit` to end.
async fn goes_quiet(root: &Path, limit: Duration) -> bool {
    let heartbeat = root.join("heartbeat");
    let deadline = Instant::now() + limit;
    loop {
        let before = std::fs::read(&heartbeat).unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        if before == std::fs::read(&heartbeat).unwrap() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_program_gets_a_terminal_and_answers_what_is_typed() {
    let root = tempfile::tempdir().unwrap();
    let session = start(
        root.path(),
        "const io = require('readline').createInterface({ input: process.stdin, output: process.stdout });\
         io.question(`tty=${process.stdin.isTTY} name? `, (name) => { console.log(`hello ${name}`); io.close(); });",
    );
    assert!(AppSession::supports_contained_start());
    assert_eq!(session.containment(), Containment::JobObject);
    shows(&session, "tty=true name?").await;
    session.send(Some("anima"), &[Key::Enter]).unwrap();
    shows(&session, "hello anima").await;
    assert_eq!(session.wait(0, &EXITED).await, WaitOutcome::Exited);
    assert_eq!(session.exit().map(|exit| exit.code), Some(0));
    assert!(session.resize(100, 30).is_err());
    assert!(session.stop().await);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_last_output_and_exit_code_survive_a_quick_exit() {
    let root = tempfile::tempdir().unwrap();
    let session = start(
        root.path(),
        "process.stdout.write('last words', () => process.exit(7));",
    );
    assert_eq!(session.wait(0, &EXITED).await, WaitOutcome::Exited);
    assert_eq!(session.exit().map(|exit| exit.code), Some(7));
    let text = session.output_since(0, 4096).text;
    assert!(text.contains("last words"), "{text:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn ctrl_c_and_a_resize_reach_the_program() {
    let root = tempfile::tempdir().unwrap();
    let session = start(
        root.path(),
        "const poll = setInterval(() => { process.stdout._refreshSize(); const size = process.stdout.getWindowSize().join('x');\
         if (size === '90x20') { clearInterval(poll); console.log(`size=${size}`); } }, 50);\
         process.on('SIGINT', () => { console.log('caught'); process.exit(3); });\
         console.log('ready'); setInterval(() => {}, 1000);",
    );
    shows(&session, "ready").await;
    session.resize(90, 20).unwrap();
    shows(&session, "size=90x20").await;
    session.send(None, &[Key::CtrlC]).unwrap();
    shows(&session, "caught").await;
    assert_eq!(session.wait(0, &EXITED).await, WaitOutcome::Exited);
    assert_eq!(session.exit().map(|exit| exit.code), Some(3));
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_ends_a_detached_descendant() {
    let root = tempfile::tempdir().unwrap();
    let session = start(root.path(), DETACHED);
    shows(&session, "detached").await;
    assert!(session.stop().await);
    assert!(goes_quiet(root.path(), Duration::ZERO).await);
    assert!(session.exit().is_some());
    assert!(
        session.stop().await,
        "a second stop has nothing left to end"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn dropping_a_session_ends_a_detached_descendant() {
    let root = tempfile::tempdir().unwrap();
    let session = start(root.path(), DETACHED);
    shows(&session, "detached").await;
    drop(session);
    assert!(goes_quiet(root.path(), Duration::from_secs(5)).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_finished_program_leaves_no_detached_writer_before_stop() {
    let root = tempfile::tempdir().unwrap();
    let script = DETACHED
        .replace("setInterval(() => {}, 1000);", "")
        .replace(
            "console.log('detached');",
            "console.log('detached'); process.exit(0);",
        );
    let session = start(root.path(), &script);
    assert_eq!(session.wait(0, &EXITED).await, WaitOutcome::Exited);
    assert!(goes_quiet(root.path(), Duration::ZERO).await);
    assert!(session.stop().await);
    assert!(goes_quiet(root.path(), Duration::ZERO).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_environment_is_only_what_the_caller_passed() {
    let root = tempfile::tempdir().unwrap();
    std::env::set_var("ANIMA_CONPTY_TEST_SECRET", "leak");
    let session = start(
        root.path(),
        "console.log(`secret=[${process.env.ANIMA_CONPTY_TEST_SECRET ?? ''}] term=${process.env.TERM}`);",
    );
    shows(&session, "secret=[] term=xterm-256color").await;
}

#[test]
fn cancellation_before_resume_keeps_the_terminal_command_from_running() {
    let root = tempfile::tempdir().unwrap();
    let marker = root.path().join("started");
    let config = config(root.path(), "require('fs').writeFileSync('started', 'yes')");
    let checks = std::cell::Cell::new(0);
    let started = AppSession::start_contained_checked(config, || {
        checks.set(checks.get() + 1);
        if checks.get() == 1 {
            Ok(())
        } else {
            Err(std::io::Error::other("cancelled before resume"))
        }
    });
    assert!(matches!(started, Err(error) if error.to_string() == "cancelled before resume"));
    assert_eq!(checks.get(), 2);
    assert!(!marker.exists());
}

#[test]
fn a_program_that_is_not_on_the_given_path_does_not_start() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("local.exe"), "").unwrap();
    for program in ["local", "node"] {
        let config = AppSessionConfig::new(program, Vec::new(), root.path());
        let error = AppSession::start_contained(config).err().unwrap();
        assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
    }
}
