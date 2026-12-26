//! `anima autostart on|off`.

use std::io;
use std::path::PathBuf;
use std::process::ExitCode;

use crate::autostart::{self, Autostart};
use crate::cli::OnOff;
use crate::client::SupervisorClient;
use crate::config::Config;
use crate::paths::AnimaPaths;

pub fn autostart(on_off: OnOff) -> io::Result<ExitCode> {
    let (paths, cfg) = super::load()?;
    let on = on_off == OnOff::On;
    apply(&paths, on)?;
    // Asked for its status, a running supervisor rereads the setting, so the
    // tray's checkmark follows. The change itself is already made.
    if let Ok(Some(supervisor)) = SupervisorClient::connect(&paths, &cfg) {
        let _ = supervisor.status();
    }
    if on {
        println!("Anima will start when you log in");
    } else {
        println!("Anima will no longer start when you log in");
    }
    Ok(ExitCode::SUCCESS)
}

/// Turns start at login on or off, and records it in `config.toml`. The
/// tray's "Start at login" and the console's do the same. A failure leaves
/// both as they were; `Unsupported` means this profile cannot use it at all.
pub fn apply(paths: &AnimaPaths, on: bool) -> io::Result<()> {
    if std::env::var_os("ANIMA_HOME").is_some()
        && !std::env::var_os(autostart::DRY_RUN_ENV).is_some_and(|value| value == "1")
    {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "Start at login cannot be changed for an alternate ANIMA_HOME profile. Launch this profile explicitly instead.",
        ));
    }
    change(paths, autostart::platform(paths).as_ref(), &current_exe, on)
}

/// One change at a time, whichever process or thread asks: the system setting
/// and the config are two writes that must not interleave with another's.
fn change(
    paths: &AnimaPaths,
    platform: &dyn Autostart,
    exe: &dyn Fn() -> io::Result<PathBuf>,
    on: bool,
) -> io::Result<()> {
    let _lock = paths.lock("autostart.lock")?;
    let mut cfg = Config::load(&paths.config_file)?;
    let was_on = platform.is_enabled()?;
    let set = |on: bool| {
        if on {
            platform.enable(&exe()?)
        } else {
            platform.disable()
        }
    };
    cfg.autostart = on;
    let Err(error) = set(on).and_then(|()| cfg.save(&paths.config_file)) else {
        return Ok(());
    };
    // The config still has the old value; a failed change can leave part of
    // the system setting behind (a LaunchAgent that was written, not loaded).
    if was_on != on {
        if let Err(undo) = set(was_on) {
            return Err(io::Error::other(format!(
                "{error}; the previous setting could not be restored either: {undo}"
            )));
        }
    }
    Err(error)
}

/// This executable, with links resolved so a login does not depend on one.
fn current_exe() -> io::Result<PathBuf> {
    let exe = crate::paths::launcher_executable()?;
    let exe = exe.canonicalize().unwrap_or(exe);
    Ok(without_verbatim_prefix(exe))
}

/// `canonicalize` gives `\\?\C:\…` on Windows; the Run value reads better
/// (and old shells cope better) without the prefix.
fn without_verbatim_prefix(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) {
        Some(plain) if !plain.starts_with("UNC\\") => plain.into(),
        _ => path,
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::sync::Mutex;

    use super::*;

    /// A login setting in memory: nothing here reaches the real one.
    #[derive(Default)]
    struct Fake {
        enabled: Mutex<bool>,
        /// `enable` leaves its entry behind and then fails, as a LaunchAgent
        /// that launchd refuses does.
        enable_fails: bool,
        disable_fails: bool,
    }

    impl Autostart for Fake {
        fn enable(&self, _exe: &Path) -> io::Result<()> {
            *self.enabled.lock().unwrap() = true;
            if self.enable_fails {
                return Err(io::Error::other("the system refused"));
            }
            Ok(())
        }
        fn disable(&self) -> io::Result<()> {
            if self.disable_fails {
                return Err(io::Error::other("the system refused"));
            }
            *self.enabled.lock().unwrap() = false;
            Ok(())
        }
        fn is_enabled(&self) -> io::Result<bool> {
            Ok(*self.enabled.lock().unwrap())
        }
    }

    fn exe() -> io::Result<PathBuf> {
        Ok(PathBuf::from("anima"))
    }

    fn profile(autostart: bool) -> (tempfile::TempDir, AnimaPaths) {
        let home = tempfile::tempdir().unwrap();
        let paths = AnimaPaths::from_home(home.path());
        let cfg = Config {
            port: 9876,
            autostart,
            ..Config::default()
        };
        cfg.save(&paths.config_file).unwrap();
        (home, paths)
    }

    fn recorded(paths: &AnimaPaths) -> bool {
        Config::load(&paths.config_file).unwrap().autostart
    }

    #[test]
    fn a_change_sets_the_system_and_the_config_and_keeps_the_rest() {
        let (_home, paths) = profile(false);
        let system = Fake::default();
        for on in [true, true, false, false] {
            change(&paths, &system, &exe, on).unwrap();
            assert_eq!(system.is_enabled().unwrap(), on);
            assert_eq!(recorded(&paths), on);
        }
        assert_eq!(Config::load(&paths.config_file).unwrap().port, 9876);
    }

    #[test]
    fn a_refused_change_leaves_both_as_they_were() {
        let (_home, paths) = profile(false);
        let system = Fake {
            enable_fails: true,
            ..Fake::default()
        };
        let error = change(&paths, &system, &exe, true).unwrap_err();
        assert_eq!(error.to_string(), "the system refused");
        assert!(!system.is_enabled().unwrap(), "no entry is left behind");
        assert!(!recorded(&paths));

        let (_home, paths) = profile(true);
        let system = Fake {
            enabled: Mutex::new(true),
            disable_fails: true,
            ..Fake::default()
        };
        change(&paths, &system, &exe, false).unwrap_err();
        assert!(system.is_enabled().unwrap());
        assert!(recorded(&paths));
    }

    #[test]
    fn a_config_that_cannot_be_written_restores_the_system_setting() {
        for was_on in [false, true] {
            let (_home, paths) = profile(was_on);
            // A folder where the temporary file goes: the save fails.
            let blocked = format!("config.toml.tmp{}", std::process::id());
            std::fs::create_dir(paths.root.join(blocked)).unwrap();
            let system = Fake {
                enabled: Mutex::new(was_on),
                ..Fake::default()
            };
            change(&paths, &system, &exe, !was_on).unwrap_err();
            assert_eq!(system.is_enabled().unwrap(), was_on);
            assert_eq!(recorded(&paths), was_on);
        }
    }

    #[test]
    fn simultaneous_changes_leave_the_system_and_the_config_agreeing() {
        let (_home, paths) = profile(false);
        let system = Fake::default();
        std::thread::scope(|scope| {
            for index in 0..8 {
                let (paths, system) = (&paths, &system);
                scope.spawn(move || {
                    for round in 0..5 {
                        change(paths, system, &exe, (index + round) % 2 == 0).unwrap();
                    }
                });
            }
        });
        assert_eq!(system.is_enabled().unwrap(), recorded(&paths));
    }
}
