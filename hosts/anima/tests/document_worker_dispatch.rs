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
fn packaged_inspection_worker_starts_before_profile_boot() {
    let output = worker_output(&["--document-inspection-worker-v1"]);
    let errors = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success(), "empty input must be refused");
    #[cfg(windows)]
    assert_eq!(
        output.stdout, b"ANIMA-DOCUMENT-INSPECTION-READY-v1\n",
        "{errors}"
    );
    #[cfg(not(windows))]
    assert!(errors.contains("document inspection requires Windows Job limits"));
    assert!(!errors.contains("absolute profile"));
}

#[test]
fn packaged_inspection_worker_rejects_wrong_versions_and_extra_arguments() {
    for args in [
        &["--document-inspection-worker-v2"][..],
        &["--document-inspection-worker-"],
        &["--document-inspection-worker-v1", "status"],
        &["build-info", "--document-inspection-worker-v1"],
        &[
            "--document-inspection-worker-v1",
            "--document-edit-worker-v1",
        ],
    ] {
        let output = worker_output(args);
        let errors = String::from_utf8_lossy(&output.stderr);
        assert!(!output.status.success(), "{args:?}");
        assert!(output.stdout.is_empty(), "{args:?}");
        assert!(
            errors.contains(
                "document inspection worker requires exactly --document-inspection-worker-v1"
            ),
            "{args:?} produced {errors}"
        );
    }
}

#[test]
fn packaged_document_edit_worker_is_dispatched_before_profile_boot() {
    let output = worker_output(&["--document-edit-worker-v1"]);
    assert!(
        !output.status.success(),
        "empty worker framing must be refused"
    );
    #[cfg(windows)]
    assert!(
        output.stdout.starts_with(b"ANIMA-DOCUMENT-EDIT-READY-v1\n"),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    #[cfg(not(windows))]
    assert!(String::from_utf8_lossy(&output.stderr)
        .contains("document edit worker requires Windows Job limits"));
    assert!(!String::from_utf8_lossy(&output.stderr).contains("absolute profile"));
    for args in [
        vec!["--document-edit-worker-v999"],
        vec!["--document-edit-worker-v1", "status"],
    ] {
        let output = worker_output(&args);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert!(String::from_utf8_lossy(&output.stderr)
            .contains("document edit worker requires exactly --document-edit-worker-v1"));
    }
}
