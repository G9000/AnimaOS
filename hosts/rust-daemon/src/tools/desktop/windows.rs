//! The worker is part of the daemon binary. Only JSON data travels over stdin.
use std::any::TypeId;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use process_wrap::tokio::{ChildWrapper, CommandWrap, CreationFlags, JobObject, KillOnDrop};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::Command;
use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY};

use super::{
    authority, Action, RunActionJournal, Snapshot, ToolCall, Window, CLOSED, STALE, UNAVAILABLE,
};

const WORKER: &str = include_str!("worker.ps1");
static PICKER: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
const UNKNOWN: &str = "The desktop request may have run. Check the application independently. Do not repeat the action.";
const FAILED: &str = "Desktop worker stopped before confirming the operation.";
const CLEANUP: &str =
    "Desktop worker retirement is uncertain. Stop and check the application before continuing.";

pub(super) fn powershell() -> Result<PathBuf, &'static str> {
    let root: String = winreg::RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            KEY_READ | KEY_WOW64_64KEY,
        )
        .and_then(|key| key.get_value("SystemRoot"))
        .map_err(|_| UNAVAILABLE)?;
    let program = PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    (program.is_absolute() && program.is_file())
        .then_some(program)
        .ok_or(UNAVAILABLE)
}

fn start() -> Result<Box<dyn ChildWrapper>, &'static str> {
    let path = powershell()?;
    let home = path.parent().ok_or(UNAVAILABLE)?;
    let system = home.ancestors().nth(2).ok_or(UNAVAILABLE)?;
    let root = system.parent().ok_or(UNAVAILABLE)?;
    let mut child = Command::new(&path);
    child
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-STA",
            "-Command",
            WORKER,
        ])
        .env_clear()
        .env("SystemRoot", root)
        .env("WINDIR", root)
        .env("PATH", system)
        .env("PSModulePath", home.join("Modules"))
        .current_dir(system)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut command = CommandWrap::from(child);
    let mut flags = CreationFlags(Default::default());
    flags.0 .0 = 0x08000000; // CREATE_NO_WINDOW, before the job resumes the child.
    command.wrap(KillOnDrop).wrap(flags).wrap(JobObject);
    let child = command.spawn().map_err(|_| UNAVAILABLE)?;
    if child.as_ref().type_id() != TypeId::of::<process_wrap::tokio::JobObjectChild>()
        || child.inner().type_id() != TypeId::of::<tokio::process::Child>()
    {
        return Err(UNAVAILABLE);
    }
    Ok(child)
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Reply {
    Selected { window: Window },
    Observed { snapshot: Snapshot },
    Accepted,
    Closed,
    Stale,
    Unavailable,
}

struct Wire<I, O> {
    input: I,
    output: BufReader<O>,
    dispatched: bool,
}

impl<I: AsyncWrite + Unpin, O: AsyncRead + Unpin> Wire<I, O> {
    async fn send(&mut self, data: impl Serialize) -> Result<(), String> {
        let mut bytes = serde_json::to_vec(&data).map_err(|_| FAILED)?;
        bytes.push(b'\n');
        self.input
            .write_all(&bytes)
            .await
            .map_err(|_| FAILED.to_string())
    }

    async fn reply(&mut self) -> Result<Reply, String> {
        let mut line = Vec::new();
        (&mut self.output)
            .take(256 * 1024)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| FAILED)?;
        if !line.ends_with(b"\n") {
            return Err(FAILED.into());
        }
        match serde_json::from_slice(&line).map_err(|_| FAILED)? {
            Reply::Closed => Err(CLOSED.into()),
            Reply::Unavailable => Err(UNAVAILABLE.into()),
            Reply::Stale => Err(STALE.into()),
            other => Ok(other),
        }
    }

    async fn request(
        &mut self,
        journal: &RunActionJournal,
        call: &ToolCall,
        previous: Option<&Snapshot>,
        action: Option<Action<'_>>,
    ) -> Result<Option<Snapshot>, String> {
        let selected = previous.map(|snapshot| &snapshot.window);
        self.send(selected).await?;
        let Reply::Selected { window } = self.reply().await? else {
            return Err(FAILED.into());
        };
        if selected.is_some_and(|target| target != &window) {
            return Err(CLOSED.into());
        }
        authority(journal, call, true).await?;
        self.send("read").await?;
        let Reply::Observed { snapshot } = self.reply().await? else {
            return Err(FAILED.into());
        };
        if snapshot.window != window || snapshot.controls.len() > 96 {
            return Err(FAILED.into());
        }
        let Some(action) = action else {
            self.send(Option::<Action>::None).await?;
            return Ok(Some(snapshot));
        };
        if previous != Some(&snapshot) {
            return Err(STALE.into());
        }
        authority(journal, call, true).await?;
        self.dispatch(action).await?;
        Ok(None)
    }

    async fn dispatch(&mut self, action: Action<'_>) -> Result<(), String> {
        self.dispatched = true;
        self.send(action).await?;
        match self.reply().await {
            Ok(Reply::Accepted) => Ok(()),
            // Only these two replies prove the worker stopped before invoking the control.
            Err(error) if error == STALE || error == CLOSED => {
                self.dispatched = false;
                Err(error)
            }
            _ => Err(UNKNOWN.into()),
        }
    }
}

pub(super) async fn exchange(
    journal: &RunActionJournal,
    cancel: &anima_core::CancelSignal,
    call: &ToolCall,
    previous: Option<&Snapshot>,
    action: Option<Action<'_>>,
) -> Result<Option<Snapshot>, String> {
    authority(journal, call, true).await?;
    let _picker =
        if previous.is_none() {
            Some(PICKER.try_acquire().map_err(|_| {
                "Another window picker is open. Desktop access ended for this turn."
            })?)
        } else {
            None
        };
    let mut child = start()?;
    let mut wire = Wire {
        input: child.stdin().take().ok_or(FAILED)?,
        output: BufReader::new(child.stdout().take().ok_or(FAILED)?),
        dispatched: false,
    };
    let timeout = if previous.is_some() { 20 } else { 120 };
    let outcome = {
        let request = async {
            let result = wire.request(journal, call, previous, action).await?;
            if !child
                .inner_mut()
                .wait()
                .await
                .map_err(|_| FAILED)?
                .success()
            {
                return Err(FAILED.into());
            }
            authority(journal, call, true).await?;
            Ok(result)
        };
        let monitor = async {
            loop {
                tokio::time::sleep(Duration::from_millis(200)).await;
                if let Err(reason) = authority(journal, call, true).await {
                    break Err(reason);
                }
            }
        };
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(cancel.tool_result().into()),
            reason = monitor => reason,
            _ = tokio::time::sleep(Duration::from_secs(timeout)) => Err("Desktop request timed out.".into()),
            result = request => result,
        }
    };
    if outcome.is_err() {
        let _ = child.start_kill();
    }
    if child.wait().await.is_err() {
        journal.stop_for_unproven_effects(CLEANUP);
        return Err(CLEANUP.into());
    }
    if wire.dispatched && outcome.is_err() {
        journal.stop_for_unproven_effects(UNKNOWN);
        return Err(UNKNOWN.into());
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn desktop_dispatch_distinguishes_pre_invoke_refusals_from_uncertain_effects() {
        for (reply, error, dispatched) in [
            ("{\"kind\":\"closed\"}\n", CLOSED, false),
            ("{\"kind\":\"stale\"}\n", STALE, false),
            ("{\"kind\":\"unavailable\"}\n", UNKNOWN, true),
            ("", UNKNOWN, true),
        ] {
            let mut wire = Wire {
                input: Vec::new(),
                output: BufReader::new(reply.as_bytes()),
                dispatched: false,
            };
            let result = wire
                .dispatch(Action {
                    index: 0,
                    value: None,
                })
                .await;
            assert!(!wire.input.is_empty());
            assert_eq!(result.unwrap_err(), error);
            assert_eq!(wire.dispatched, dispatched);
        }
    }
}
