//! `anima` with no subcommand: starts Anima if needed and opens the console.

use std::io::{self, IsTerminal};
use std::process::ExitCode;

use super::lifecycle::ensure_running;
use crate::paths::AnimaPaths;

pub fn open() -> io::Result<ExitCode> {
    let (paths, _) = super::load()?;
    let cfg = super::first_launch::prepare(&paths)?;
    #[cfg(windows)]
    if launched_from_explorer() {
        return relaunch_detached();
    }
    let started = ensure_running(&paths, &cfg)?;
    let server_url = started.status().server_url.clone();
    // The address without its launch code, which is a secret.
    println!("Opening {server_url}/");
    show(&paths, &server_url)?;
    Ok(ExitCode::SUCCESS)
}

/// Opens the console of the server at `server_url` as its owner.
pub fn show(paths: &AnimaPaths, server_url: &str) -> io::Result<()> {
    let admin_token = std::fs::read_to_string(&paths.admin_token).ok();
    let url = console_url(server_url, admin_token.as_deref().map(str::trim));
    if std::env::var_os("ANIMA_NO_OPEN").is_some_and(|value| value == "1") {
        return Ok(());
    }
    open_browser(&url).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("could not open {server_url}/: {error}"),
        )
    })
}

#[cfg(not(windows))]
pub(crate) fn open_browser(url: &str) -> io::Result<()> {
    ::open::that(url)
}

// Use the default URL handler directly. PowerShell startup can outlast a launch code.
#[cfg(windows)]
fn browser_command(url: &str) -> io::Result<std::process::Command> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    let parsed = reqwest::Url::parse(url)
        .ok()
        .filter(|parsed| {
            parsed.scheme() == "http"
                && parsed.host_str() == Some("127.0.0.1")
                && parsed.username().is_empty()
                && parsed.password().is_none()
                && parsed.path() == "/"
                && parsed.fragment().is_none()
        })
        .ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "invalid local console address")
        })?;
    let system = std::env::var_os("SystemRoot")
        .map(std::path::PathBuf::from)
        .filter(|root| root.is_absolute())
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                "Windows system directory unavailable",
            )
        })?
        .join("System32");
    let mut command = Command::new(system.join("rundll32.exe"));
    command
        .current_dir(system)
        .args(["url.dll,FileProtocolHandler", parsed.as_str()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000);
    Ok(command)
}

#[cfg(windows)]
pub(crate) fn open_browser(url: &str) -> io::Result<()> {
    use std::time::{Duration, Instant};
    let mut handler = browser_command(url)?.spawn()?;
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(status) = handler.try_wait()? {
            return if status.success() {
                Ok(())
            } else {
                Err(io::Error::other(
                    "Windows could not launch the default browser",
                ))
            };
        }
        if Instant::now() >= deadline {
            let _ = handler.kill();
            let _ = handler.wait();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Windows took too long to open the console",
            ));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Explorer/Finder/menu launches have nowhere useful to print an error.
pub fn report_startup_error(error: &io::Error) {
    if std::env::var_os("ANIMA_NO_DIALOG").is_some_and(|value| value == "1") {
        return;
    }
    let desktop = !io::stderr().is_terminal();
    #[cfg(windows)]
    let desktop = desktop || launched_from_explorer();
    if desktop {
        rfd::MessageDialog::new()
            .set_title("Anima could not start")
            .set_description(format!(
                "{error}\n\nYour saved workspace has not been reset."
            ))
            .set_level(rfd::MessageLevel::Error)
            .show();
    }
}

/// The console's address, with a one-time launch code when there is an
/// admin token to sign it: only a console opened this way can stop, restart
/// or update Anima (`anima_daemon::console_session`).
pub fn console_url(server_url: &str, admin_token: Option<&str>) -> String {
    match admin_token.filter(|token| !token.is_empty()) {
        Some(token) => format!(
            "{server_url}/?{}={}",
            anima_daemon::console_session::LAUNCH_PARAM,
            anima_daemon::console_session::launch_code(token)
        ),
        None => format!("{server_url}/"),
    }
}

/// Set on the relaunched copy, so it does not relaunch itself in turn.
#[cfg(windows)]
pub const DETACHED_ENV: &str = "ANIMA_DETACHED";

/// Whether this process still runs attached to a console it should leave:
/// it is not the detached copy [`relaunch_detached`] started.
#[cfg(windows)]
pub fn needs_detaching() -> bool {
    std::env::var_os(DETACHED_ENV).is_none()
}

/// Whether a double-click in Explorer started this process, which would
/// leave a console window open for as long as it runs.
#[cfg(windows)]
fn launched_from_explorer() -> bool {
    use sysinfo::{get_current_pid, ProcessesToUpdate, System};
    if std::env::var_os(DETACHED_ENV).is_some() {
        return false;
    }
    let Ok(pid) = get_current_pid() else {
        return false;
    };
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
    let Some(parent) = system.process(pid).and_then(|process| process.parent()) else {
        return false;
    };
    system.refresh_processes(ProcessesToUpdate::Some(&[parent]), true);
    system
        .process(parent)
        .is_some_and(|process| process.name().eq_ignore_ascii_case("explorer.exe"))
}

/// Runs this executable again, with the same arguments, without a console,
/// then exits.
#[cfg(windows)]
pub fn relaunch_detached() -> io::Result<ExitCode> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut command = Command::new(std::env::current_exe()?);
    if let Ok(paths) = crate::paths::AnimaPaths::discover() {
        if paths.data.is_dir() {
            command.current_dir(&paths.data);
        }
    }
    command
        .args(std::env::args_os().skip(1))
        .env(DETACHED_ENV, "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(DETACHED_PROCESS | CREATE_NO_WINDOW)
        .spawn()?;
    Ok(ExitCode::SUCCESS)
}

#[cfg(test)]
mod tests {
    use super::console_url;

    #[cfg(windows)]
    #[test]
    fn windows_opens_only_the_local_console_via_the_default_url_handler() {
        let url = console_url("http://127.0.0.1:8080", Some("admin"));
        let command = super::browser_command(&url).unwrap();
        let program = std::path::Path::new(command.get_program());
        assert!(program.is_absolute() && program.ends_with("System32/rundll32.exe"));
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            ["url.dll,FileProtocolHandler", &url]
        );
        for invalid in [
            "file:///foo",
            "http://127.0.0.1:8080@other.example/",
            "https://other.example/",
        ] {
            assert!(super::browser_command(invalid).is_err());
        }
    }

    #[test]
    fn the_console_url_carries_a_launch_code() {
        let url = console_url("http://127.0.0.1:8787", Some("admin"));
        let code = url
            .strip_prefix("http://127.0.0.1:8787/?anima-login=")
            .expect("a launch code");
        assert_eq!(code.split('.').count(), 3, "{code}");
        assert_ne!(
            url,
            console_url("http://127.0.0.1:8787", Some("admin")),
            "one-time"
        );
        assert_eq!(
            console_url("http://127.0.0.1:8787", None),
            "http://127.0.0.1:8787/"
        );
        assert_eq!(
            console_url("http://127.0.0.1:8787", Some("")),
            "http://127.0.0.1:8787/"
        );
    }
}
