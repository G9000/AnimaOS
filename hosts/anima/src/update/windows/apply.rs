//! The old supervisor exits before NSIS can run. A renamed copy watches setup
//! and the new supervisor, even if the replacement cannot start at all.

use std::fs::{self, File};
use std::io;
use std::net::TcpListener;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use super::recovery::{self, copy_new, same_file, Installation};
use super::{registered, remove_if_present, trust, Staged, SETUP};
use crate::client::SupervisorClient;
use crate::config::Config;
use crate::paths::AnimaPaths;
use crate::supervisor::{tokens::write_private, Action, ServerState};
use crate::update::{handoff::retry, install::build_info};
use sysinfo::{Pid, ProcessesToUpdate, System};

pub(super) const HELPER: &str = "anima-update-helper.exe";
const FAILURE: &str = "windows-update-error.txt";
const REQUEST: &str = "windows-update-request";
const POLL: Duration = Duration::from_millis(250);
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub(crate) fn handoff_started(paths: &AnimaPaths, expected: Option<&str>) -> bool {
    expected.is_some_and(|v| {
        fs::read_to_string(paths.run.join(REQUEST)).is_ok_and(|request| request == v)
    })
}

pub(crate) fn last_failure(paths: &AnimaPaths) -> Option<String> {
    let _ = remove_if_present(&paths.run.join(REQUEST));
    let path = paths.run.join(FAILURE);
    let message = fs::read_to_string(&path).ok()?;
    let _ = remove_if_present(&path);
    Some(message)
}

fn hidden(exe: &Path) -> Command {
    let mut command = Command::new(exe);
    command
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

pub(crate) struct Handoff {
    setup: Staged,
    _guard: File,
}

impl Handoff {
    pub(super) fn prepare(run: &Path, setup: Staged, pin: &str) -> io::Result<Self> {
        if !registered() || recovery::active_in(run)? {
            return Err(io::Error::other(
                "Check the current Anima installation and its update backup before retrying",
            ));
        }
        let helper = run.join(HELPER);
        remove_if_present(&helper)?;
        copy_new(&std::env::current_exe()?, &helper)?;
        let _guard = File::options().read(true).share_mode(1).open(&helper)?;
        trust::check_publisher(&trust::publisher(&helper)?, pin)?;
        Ok(Self { setup, _guard })
    }

    pub(crate) fn version(&self) -> &str {
        &self.setup.version
    }

    pub(crate) fn launch(self, paths: &AnimaPaths) -> io::Result<()> {
        let request = paths.run.join(REQUEST);
        write_private(&request, self.version())?;
        if let Err(error) = hidden(&paths.run.join(HELPER))
            .arg("apply-windows-update")
            .arg(&self.setup.version)
            .arg(&self.setup.digest)
            .arg(std::process::id().to_string())
            .current_dir(&paths.run)
            .spawn()
        {
            let _ = remove_if_present(&request);
            return Err(error);
        }
        Ok(())
    }
}

fn await_exit(parent: u32) -> io::Result<()> {
    let mut system = System::new();
    let pid = Pid::from_u32(parent);
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        system.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
        if system.process(pid).is_none() {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(io::Error::other("Anima did not quit in time for setup"));
        }
        thread::sleep(POLL);
    }
}

fn restart(exe: &Path, paths: &AnimaPaths) -> io::Result<Child> {
    hidden(exe)
        .args(["supervise", "--background"])
        .env(crate::commands::open::DETACHED_ENV, "1")
        .current_dir(&paths.data)
        .spawn()
}

fn healthy(child: &mut Child, paths: &AnimaPaths, cfg: &Config, expected: &str) -> io::Result<()> {
    let deadline = Instant::now() + Duration::from_secs(120);
    while Instant::now() < deadline {
        if !recovery::active(paths)? {
            return Ok(());
        }
        if let Some(exit) = child.try_wait()? {
            // A normal Quit pauses confirmation until the owner starts Anima again.
            return if exit.success() {
                Ok(())
            } else {
                Err(io::Error::other(
                    "The updated supervisor exited before startup",
                ))
            };
        }
        if let Ok(Some(client)) = SupervisorClient::connect(paths, cfg) {
            if let Ok(status) = client.status() {
                if status.version != expected {
                    return Err(io::Error::other("Unexpected version after update"));
                }
                if matches!(status.pending, Some(Action::Quit | Action::Stop)) {
                    return Ok(());
                }
                match status.state {
                    ServerState::Running | ServerState::Stopped => return Ok(()),
                    ServerState::Crashed { .. } => break,
                    _ => {}
                }
            }
        }
        thread::sleep(POLL);
    }
    Err(io::Error::other("The updated server did not start"))
}

pub(super) fn check_app(exe: &Path, expected: &str) -> io::Result<()> {
    let info = build_info(exe).map_err(io::Error::other)?;
    if info["version"] != expected || info["nativeInstall"] != true || info["bundledUi"] != true {
        return Err(io::Error::other("Unexpected Windows application build"));
    }
    Ok(())
}

fn verify_app(installed: &Installation, pin: &str, expected: &str) -> io::Result<File> {
    let current = Installation::read()?;
    if current.version != expected || !same_file(&installed.dir, &current.dir) {
        return Err(io::Error::other(
            "Setup did not register the expected Windows package",
        ));
    }
    let exe = current.executable();
    let guard = File::options().read(true).share_mode(1).open(&exe)?;
    trust::check_publisher(&trust::publisher(&exe)?, pin)?;
    check_app(&exe, expected)?;
    Ok(guard)
}

fn idle(paths: &AnimaPaths, cfg: &Config) -> io::Result<impl Send + Sync> {
    let port = crate::server_env::effective_port(cfg, &std::env::vars().collect());
    let control = TcpListener::bind(("127.0.0.1", cfg.control_port))?;
    let server = TcpListener::bind(("127.0.0.1", port))?;
    let profile = anima_daemon::system::lock_profile_for_update(&paths.data).map_err(|e| {
        io::Error::other(format!("Cannot reserve the profile for a Windows update. Close any other server using this data folder. {e}"))
    })?;
    Ok((control, server, profile))
}

fn install(
    paths: &AnimaPaths,
    cfg: &Config,
    installed: &Installation,
    setup: &Staged,
    pin: &str,
) -> io::Result<()> {
    let setup_path = paths.run.join(SETUP);
    let verified = setup.open(&setup_path, pin)?;
    let guards = idle(paths, cfg)?;
    recovery::backup(paths, installed, &setup.version)?;
    let result = hidden(&setup_path).args(["/S", "/NS"]).status();
    drop(verified);
    let status = match result {
        Ok(status) => status,
        Err(error) => {
            recovery::discard(paths)?;
            return Err(error);
        }
    };
    // These explicit NSIS refusals occur before any files are changed.
    if matches!(status.code(), Some(3 | 4)) {
        recovery::discard(paths)?;
        return Err(io::Error::other(format!(
            "The Windows installer declined this upgrade ({status})"
        )));
    }
    let _ = remove_if_present(&setup_path);
    let start = || -> io::Result<()> {
        if !status.success() {
            return Err(io::Error::other(format!("Windows setup failed ({status})")));
        }
        let guard = verify_app(installed, pin, &setup.version)?;
        recovery::await_startup(paths)?;
        drop(guards);
        let mut child = restart(&installed.executable(), paths)?;
        drop(guard);
        if let Err(error) = healthy(&mut child, paths, cfg, &setup.version) {
            if !recovery::active(paths)? {
                return Ok(());
            }
            if child.try_wait()?.is_none() {
                child.kill()?;
                child.wait()?;
            }
            return Err(error);
        }
        Ok(())
    };
    if let Err(error) = start() {
        if recovery::active(paths)? {
            retry(|| {
                let _guards = idle(paths, cfg)?;
                recovery::restore(paths, pin)
            })?;
            return Err(io::Error::other(format!(
                "{error}. Restored Anima v{}",
                installed.version
            )));
        }
    }
    Ok(())
}

fn helper_identity(paths: &AnimaPaths) -> io::Result<String> {
    super::check_profile()?;
    let helper = std::env::current_exe()?;
    if !same_file(&helper, &paths.run.join(HELPER)) {
        return Err(io::Error::other("Invalid Windows update helper"));
    }
    trust::publisher(&helper)
}

pub(crate) fn apply_update(version: String, digest: String, parent: u32) -> io::Result<()> {
    let setup = Staged::newer(version, digest)?;
    let paths = AnimaPaths::discover()?;
    if !handoff_started(&paths, Some(&setup.version)) {
        return Err(io::Error::other("No matching Windows update was requested"));
    }
    let run = || -> io::Result<()> {
        let _lock = paths.lock("windows-update.lock")?;
        let pin = helper_identity(&paths)?;
        let installed = Installation::read()?;
        if installed.version != crate::APP_VERSION {
            return Err(io::Error::other(
                "The Windows installation changed during the update",
            ));
        }
        let cfg = Config::load(&paths.config_file)?;
        await_exit(parent)?;
        // Let the CLI that requested this update release its image as well.
        thread::sleep(Duration::from_millis(1250));
        drop(verify_app(&installed, &pin, crate::APP_VERSION)?);
        install(&paths, &cfg, &installed, &setup, &pin)
    };
    if let Err(error) = run() {
        let message = format!("Could not update to v{}: {error}", setup.version);
        let _ = write_private(&paths.run.join(FAILURE), &message);
        let _ = remove_if_present(&paths.run.join(REQUEST));
        if !recovery::active(&paths)? {
            let cfg = Config::load(&paths.config_file)?;
            let installed = Installation::read()?;
            let pin = helper_identity(&paths)?;
            let _guard = verify_app(&installed, &pin, crate::APP_VERSION)?;
            if idle(&paths, &cfg).is_ok() {
                restart(&installed.executable(), &paths)?;
            }
        }
        return Err(error);
    }
    let _ = remove_if_present(&paths.run.join(REQUEST));
    Ok(())
}

pub(crate) fn recover_update() -> io::Result<()> {
    let (paths, cfg) = crate::commands::load()?;
    let _lock = paths.lock("windows-update.lock")?;
    let pin = helper_identity(&paths)?;
    let guards = idle(&paths, &cfg)?;
    recovery::restore(&paths, &pin)?;
    let installed = Installation::read()?;
    let _guard = verify_app(&installed, &pin, crate::APP_VERSION)?;
    write_private(
        &paths.run.join(FAILURE),
        "The interrupted Windows update was rolled back.",
    )?;
    drop(guards);
    restart(&installed.executable(), &paths)?;
    Ok(())
}
