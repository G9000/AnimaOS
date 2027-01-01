//! Packaged Anima entry point.

mod autostart;
mod cli;
mod client;
mod commands;
mod config;
mod doctor;
mod paths;
mod server_env;
mod supervisor;
mod tray;
mod ui;
mod update;

use std::io;
use std::process::ExitCode;

use clap::Parser;

use cli::{Cli, Command, NodeAction};
use supervisor::Action;

#[cfg(windows_installer)]
pub const APP_VERSION: &str = match option_env!("ANIMA_WINDOWS_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};
#[cfg(not(windows_installer))]
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

fn main() -> ExitCode {
    if let Some(result) = anima_daemon::dispatch_worker() {
        return report(result);
    }

    match Cli::parse().command {
        Some(Command::Node {
            action: NodeAction::Serve { config },
        }) => report(anima_daemon::node_serve(&config)),
        Some(Command::BuildInfo) => {
            let info = serde_json::json!({
                "version": APP_VERSION,
                "bundledUi": cfg!(feature = "bundled-ui"),
                "nativeInstall": cfg!(feature = "native-install"),
            });
            #[cfg(windows_installer)]
            let info = {
                let mut info = info;
                info["updateChannel"] = serde_json::json!(update::windows::channel(APP_VERSION));
                info
            };
            // Portable preflight reads this exact marker without running the archived program.
            #[cfg(all(feature = "bundled-ui", not(feature = "native-install")))]
            let info = {
                let mut info = info;
                info["portableBuild"] = concat!(
                    "ANIMAOS-PORTABLE-BUNDLED-UI[",
                    env!("CARGO_PKG_VERSION"),
                    "]"
                )
                .into();
                info
            };
            println!("{info}");
            ExitCode::SUCCESS
        }
        #[cfg(windows_installer)]
        Some(Command::VerifyInstaller { path }) => report(update::windows::verify_installer(&path)),
        #[cfg(windows_installer)]
        Some(Command::ApplyWindowsUpdate {
            version,
            digest,
            parent,
        }) => report(update::windows::apply_update(version, digest, parent)),
        #[cfg(windows_installer)]
        Some(Command::RecoverWindowsUpdate) => report(update::windows::recover_update()),
        Some(Command::Run) => report(commands::run::run()),
        Some(Command::Supervise {
            background,
            no_tray,
        }) => report_code(supervisor::supervise(
            tray::wanted(no_tray, background),
            background,
        )),
        None => match commands::open::open() {
            Ok(code) => code,
            Err(error) => {
                commands::open::report_startup_error(&error);
                report_code(Err(error))
            }
        },
        Some(Command::Status) => report_code(commands::status::status()),
        Some(Command::Doctor { plain, still }) => report_code(doctor::doctor(plain, still)),
        Some(Command::Start) => report_code(commands::lifecycle::start()),
        Some(Command::Stop { now }) => report_action(Action::Stop, now),
        Some(Command::Restart { now }) => report_action(Action::Restart, now),
        Some(Command::Quit { now }) => report_action(Action::Quit, now),
        Some(Command::Update { now }) => report_action(Action::Update, now),
        Some(Command::CheckUpdate) => report_action(Action::CheckUpdate, false),
        Some(Command::Logs { follow }) => report_code(commands::logs::logs(follow)),
        Some(Command::Config { action }) => report_code(commands::config_cmd::config(action)),
        Some(Command::Autostart { on_off }) => report_code(commands::autostart::autostart(on_off)),
        Some(Command::Setup { yes, workspace }) => {
            report_code(commands::setup::setup(yes, workspace))
        }
    }
}

fn report_action(action: Action, now: bool) -> ExitCode {
    report_code(commands::lifecycle::run_action(action, now))
}

fn report_code(result: io::Result<ExitCode>) -> ExitCode {
    result.unwrap_or_else(|error| {
        eprintln!("anima: {error}");
        ExitCode::FAILURE
    })
}

fn report(result: io::Result<()>) -> ExitCode {
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("anima: {error}");
            ExitCode::FAILURE
        }
    }
}
