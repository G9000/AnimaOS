//! Command line for the packaged Anima.

use std::path::PathBuf;

use clap::{Parser, Subcommand, ValueEnum};

#[derive(Debug, Parser)]
#[command(name = "anima", version = crate::APP_VERSION, about = "Anima: your local agent runtime")]
pub struct Cli {
    /// No subcommand opens the console.
    #[command(subcommand)]
    pub command: Option<Command>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
#[value(rename_all = "kebab-case")]
pub enum OnOff {
    On,
    Off,
}

#[derive(Debug, PartialEq, Eq, Subcommand)]
#[command(rename_all = "kebab-case")]
pub enum ConfigAction {
    /// Print one setting, or all of them.
    Get { key: Option<String> },
    /// Change a setting.
    Set { key: String, value: String },
}

#[derive(Debug, PartialEq, Eq, Subcommand)]
#[command(rename_all = "kebab-case")]
pub enum NodeAction {
    /// Serve the owner-selected read-only root over verified TLS.
    Serve {
        #[arg(long)]
        config: PathBuf,
    },
}

#[derive(Debug, PartialEq, Eq, Subcommand)]
#[command(rename_all = "kebab-case")]
pub enum Command {
    /// Run a separately configured paired remote node.
    Node {
        #[command(subcommand)]
        action: NodeAction,
    },
    /// Machine-readable packaging capabilities; never opens a profile.
    #[command(hide = true)]
    BuildInfo,
    #[cfg(windows_installer)]
    #[command(hide = true)]
    VerifyInstaller { path: std::path::PathBuf },
    #[cfg(windows_installer)]
    #[command(hide = true)]
    ApplyWindowsUpdate {
        version: String,
        digest: String,
        parent: u32,
    },
    #[cfg(windows_installer)]
    #[command(hide = true)]
    RecoverWindowsUpdate,
    /// Run the server in the foreground.
    Run,
    /// Run the supervisor (tray, server lifecycle).
    Supervise {
        #[arg(long)]
        background: bool,
        #[arg(long)]
        no_tray: bool,
    },
    /// Pick a workspace and finish first-time setup.
    Setup {
        #[arg(long)]
        yes: bool,
        #[arg(long)]
        workspace: Option<PathBuf>,
    },
    /// Show whether Anima is running.
    Status,
    /// Check on Anima: its health, what it used, what it can use and what it
    /// is doing. Prints plain lines when the output is not a terminal.
    Doctor {
        /// Print plain lines and leave. Exits with 0 when all is well, 1 when
        /// something needs you, and 3 when Anima is not running.
        #[arg(long)]
        plain: bool,
        /// Keep the pictures still.
        #[arg(long)]
        still: bool,
    },
    /// Start the server.
    Start,
    /// Stop the server.
    Stop {
        #[arg(long)]
        now: bool,
    },
    /// Restart the server.
    Restart {
        #[arg(long)]
        now: bool,
    },
    /// Stop the server and the supervisor.
    Quit {
        #[arg(long)]
        now: bool,
    },
    /// Show the server log.
    Logs {
        #[arg(long, short)]
        follow: bool,
    },
    /// Ask the running Anima app to check for updates.
    CheckUpdate,
    /// Install the latest release. Windows setup always waits for running work.
    Update {
        #[arg(long)]
        now: bool,
    },
    /// Turn start-at-login on or off.
    Autostart {
        #[arg(value_enum)]
        on_off: OnOff,
    },
    /// Read or change settings.
    Config {
        #[command(subcommand)]
        action: ConfigAction,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Option<Command> {
        let mut argv = vec!["anima"];
        argv.extend_from_slice(args);
        Cli::try_parse_from(argv).unwrap().command
    }

    #[test]
    fn no_subcommand_means_open() {
        assert_eq!(parse(&[]), None);
    }

    #[test]
    fn subcommands_and_flags_parse() {
        assert_eq!(
            parse(&["node", "serve", "--config", "/node.json"]),
            Some(Command::Node {
                action: NodeAction::Serve {
                    config: PathBuf::from("/node.json")
                }
            })
        );
        assert_eq!(parse(&["run"]), Some(Command::Run));
        assert_eq!(
            parse(&["doctor", "--plain"]),
            Some(Command::Doctor {
                plain: true,
                still: false
            })
        );
        assert_eq!(
            parse(&["supervise", "--background", "--no-tray"]),
            Some(Command::Supervise {
                background: true,
                no_tray: true
            })
        );
        assert_eq!(
            parse(&["setup", "--yes", "--workspace", "/w"]),
            Some(Command::Setup {
                yes: true,
                workspace: Some(PathBuf::from("/w"))
            })
        );
        assert_eq!(parse(&["stop", "--now"]), Some(Command::Stop { now: true }));
        assert_eq!(
            parse(&["autostart", "off"]),
            Some(Command::Autostart { on_off: OnOff::Off })
        );
        assert_eq!(
            parse(&["config", "set", "port", "9000"]),
            Some(Command::Config {
                action: ConfigAction::Set {
                    key: "port".into(),
                    value: "9000".into()
                }
            })
        );
    }
}
