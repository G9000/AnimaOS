//! Worker dispatch must precede normal supervisor/profile/UI startup.
mod common;
use std::process::{Command, Output, Stdio};

fn worker_output(arguments: &[&str]) -> Output {
    let scratch = common::PrivateHome::new().unwrap();
    let mut command = Command::new(env!("CARGO_BIN_EXE_anima"));
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("ANIMA") {
            command.env_remove(key);
        }
    }
    command
        .args(arguments)
        .current_dir(scratch.path())
        .env("ANIMA_HOME", "invalid-relative-profile")
        .env_remove("DATABASE_URL")
        .stdin(Stdio::null());
    let output = common::output(&mut command, scratch.path()).unwrap();
    drop(command);
    assert_eq!(
        std::fs::read_dir(scratch.path()).unwrap().count(),
        0,
        "worker dispatch must not initialize a profile"
    );
    output
}

#[test]
fn packaged_attachment_reader_starts_before_profile_boot() {
    let output = worker_output(&["--document-worker-v2"]);
    let errors = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success(), "empty input must be refused");
    #[cfg(windows)]
    assert_eq!(output.stdout, b"ANIMA-DOCUMENT-READY-v2\n", "{errors}");
    #[cfg(not(windows))]
    assert!(errors.contains("document worker requires Windows Job limits"));
    assert!(!errors.contains("absolute profile"));
}

#[test]
fn packaged_attachment_reader_rejects_wrong_versions_and_extra_arguments() {
    for args in [
        &["--document-worker-v999"][..],
        &["--document-worker-"],
        &["--document-worker-v2", "status"],
        &["build-info", "--document-worker-v2"],
    ] {
        let output = worker_output(args);
        assert!(!output.status.success(), "{args:?}");
        assert!(output.stdout.is_empty(), "{args:?}");
        let errors = String::from_utf8_lossy(&output.stderr);
        assert!(
            errors.contains("document worker requires exactly --document-worker-v2"),
            "{args:?} produced {errors}"
        );
    }
}
