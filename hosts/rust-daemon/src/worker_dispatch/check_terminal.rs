use std::{ffi::OsString, io};

const FLAG: &str = "--check-terminal";

pub(super) fn dispatch(args: &[OsString]) -> Option<io::Result<()>> {
    if !args
        .iter()
        .take_while(|arg| *arg != "--")
        .any(|arg| arg == FLAG || arg.as_encoded_bytes().starts_with(b"--check-terminal="))
    {
        return None;
    }
    if args.len() != 1 || args[0] != FLAG {
        return Some(Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Run --check-terminal alone. It accepts no arguments.",
        )));
    }
    Some(check())
}

#[cfg(not(target_os = "linux"))]
fn check() -> io::Result<()> {
    let message = if cfg!(target_os = "macos") {
        "Native macOS cannot guarantee Stop for detached programs. Run anima --check-terminal as a regular user inside a Linux VM, then run the daemon there. Share only the intended workspace."
    } else if cfg!(windows) {
        "This check is for Linux guests. Native Windows terminals use Job Objects and ConPTY."
    } else {
        "Run anima --check-terminal inside a Linux VM as a regular user."
    };
    Err(io::Error::new(io::ErrorKind::Unsupported, message))
}

#[cfg(target_os = "linux")]
fn check() -> io::Result<()> {
    use anima_process::{
        session::{AppSession, AppSessionConfig, Key, Until, WaitFor, WaitOutcome},
        Containment,
    };
    use std::time::Duration;

    if !AppSession::supports_contained_start() {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "Linux process containment unavailable. Use a regular account and check namespace access, pidfds and trusted system helpers in docs/companion/linux-execution.md.",
        ));
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()?;
    // Use only shell builtins. The final read keeps the terminal open for Stop.
    let script = r#"test -t 0 && test -t 1 || exit 1
read -r input && test "$input" = ping || exit 1
printf 'terminal-pong\n'
read -r done"#;
    let config = AppSessionConfig::new("/usr/bin/dash", vec!["-c".into(), script.into()], "/");
    let session = AppSession::start_contained(config)
        .map_err(|err| io::Error::other(format!("Could not open a contained Linux PTY. {err}")))?;
    runtime.block_on(async {
        let response = WaitFor {
            until: Some(Until::Text("terminal-pong".into())),
            settle: None,
            max: Duration::from_secs(3),
        };
        let answered = session.containment() == Containment::PidNamespace
            && session.send(Some("ping"), &[Key::Enter]).is_ok()
            && session.wait(0, &response).await == WaitOutcome::Matched
            && session.exit().is_none();
        let stopped = tokio::time::timeout(Duration::from_secs(5), session.stop()).await;
        if !matches!(stopped, Ok(true)) {
            return Err(io::Error::other("Stop could not confirm cleanup of the terminal check."));
        }
        if !answered {
            return Err(io::Error::other("The contained PTY did not confirm input and output."));
        }
        println!("Linux terminal ready. PTY input and output verified. Stop confirmed treeGone=true (pid_namespace).");
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dispatch(args: &[&str]) -> Option<io::Result<()>> {
        super::super::dispatch(&args.iter().map(OsString::from).collect::<Vec<_>>())
    }

    #[test]
    fn ordinary_startup_and_worker_arguments_keep_their_own_dispatch() {
        for args in [
            &[][..],
            &["--version"],
            &["--help"],
            &["run"],
            &["config", "set", "key", "--", FLAG],
        ] {
            assert!(dispatch(args).is_none());
        }
        for args in [
            &[FLAG, "extra"][..],
            &["run", FLAG],
            &["--check-terminal=value"],
            &[FLAG, FLAG],
        ] {
            assert_eq!(
                dispatch(args).unwrap().unwrap_err().kind(),
                io::ErrorKind::InvalidInput
            );
        }
        let error = dispatch(&[FLAG, "--execution-worker-v1"])
            .unwrap()
            .unwrap_err();
        assert!(error.to_string().contains("execution worker"));
    }

    #[test]
    fn terminal_check_requires_a_real_contained_linux_pty() {
        let result = dispatch(&[FLAG]).unwrap();
        if cfg!(target_os = "linux")
            && anima_process::session::AppSession::supports_contained_start()
        {
            result.unwrap();
        } else {
            let error = result.unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::Unsupported);
            if cfg!(target_os = "macos") {
                assert!(error.to_string().contains("inside a Linux VM"));
            }
        }
    }
}
