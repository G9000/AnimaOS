//! A PTY through `portable-pty`. The child leads its own process group, inside
//! a cgroup leaf when one is delegated, and Stop retires the tree.
use super::{other, AppExit, AppSessionConfig, Launched};
use crate::{Containment, Custody};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::{
    future::Future,
    sync::{Mutex, PoisonError},
};

pub(super) struct Terminal {
    master: Mutex<Box<dyn MasterPty + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    custody: Custody,
    pid: Option<u32>,
}

pub(super) fn supports_contained_start() -> bool {
    Containment::ProcessGroup.is_strong()
        || (cfg!(target_os = "linux") && Containment::Cgroup.is_strong())
}

pub(super) fn launch(
    config: &AppSessionConfig,
    (cols, rows): (u16, u16),
    require_strong: bool,
) -> std::io::Result<Launched> {
    let (mut custody, wrapper) = Custody::prepare(&config.program, config.args.clone());
    if require_strong {
        custody.require_strong()?;
    }
    let pair = portable_pty::native_pty_system()
        .openpty(size(cols, rows))
        .map_err(other)?;
    let wrapper = wrapper.as_std();
    let mut command = CommandBuilder::new(wrapper.get_program());
    command.args(wrapper.get_args());
    command.env_clear();
    for (name, value) in config.terminal_env() {
        command.env(name, value);
    }
    command.cwd(&config.cwd);
    let mut child = pair.slave.spawn_command(command).map_err(other)?;
    // The app holds the only slave handle, so reads end when it exits.
    drop(pair.slave);
    let pid = child.process_id();
    if let Some(pid) = pid {
        custody.attach_leader(pid);
    }
    let killer = child.clone_killer();
    let reader = pair.master.try_clone_reader().map_err(other)?;
    let writer = pair.master.take_writer().map_err(other)?;
    Ok(Launched {
        reader,
        writer,
        pid,
        wait: Box::new(move || match child.wait() {
            Ok(status) => AppExit {
                code: status.exit_code(),
                signal: status.signal().map(str::to_string),
            },
            Err(_) => AppExit::unknown(),
        }),
        after_exit: Box::new(|| {}),
        terminal: Terminal {
            master: Mutex::new(pair.master),
            killer: Mutex::new(killer),
            custody,
            pid,
        },
    })
}

impl Terminal {
    pub(super) fn containment(&self) -> Containment {
        self.custody.containment()
    }

    pub(super) fn resize(&self, cols: u16, rows: u16) -> std::io::Result<()> {
        self.master
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .resize(size(cols, rows))
            .map_err(other)
    }

    pub(super) async fn stop(&self, exited: impl Future<Output = bool>) -> bool {
        if self.pid.is_none() {
            self.kill_leader();
            return false;
        }
        self.custody.retire_group(exited).await
    }

    pub(super) fn kill_now(&self) {
        self.custody.kill_now();
        self.kill_leader();
    }

    fn kill_leader(&self) {
        let _ = self
            .killer
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .kill();
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}
