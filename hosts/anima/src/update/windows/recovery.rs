//! Setup can change both executable files and the user's data format.
//! Only a fully saved snapshot can be promoted to a pending upgrade.

use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
use winreg::RegKey;

use super::{remove_if_present, trust};
use crate::paths::AnimaPaths;
use crate::supervisor::tokens::write_private;
use crate::update::{handoff::retry, saved_data};

const UNINSTALL: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Anima";
const PRODUCT: &str = r"Software\AnimaOS\Anima";
const BACKUP: &str = "windows-update-backup";
const PACKAGE: [&str; 3] = ["anima.exe", "anima.ico", "uninstall.exe"];
const TESTING: &str = "awaiting-startup";

#[derive(Debug, Clone, Deserialize, Serialize)]
pub(super) struct Installation {
    pub(super) dir: PathBuf,
    pub(super) version: String,
    size: u32,
}

impl Installation {
    pub(super) fn read() -> io::Result<Self> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let key = hkcu.open_subkey(UNINSTALL)?;
        let location: String = key.get_value("InstallLocation")?;
        let dir = PathBuf::from(location.trim_matches('"'));
        let remembered: String = hkcu.open_subkey(PRODUCT)?.get_value("")?;
        if !dir.is_absolute()
            || !Path::new(&remembered).is_absolute()
            || Path::new(&remembered).canonicalize()? != dir.canonicalize()?
            || key.get_value::<String, _>("Publisher")? != "AnimaOS"
            || key.get_value::<String, _>("DisplayName")? != "Anima"
        {
            return Err(io::Error::other(
                "Windows installation registration does not match Anima",
            ));
        }
        Ok(Self {
            dir,
            version: key.get_value("DisplayVersion")?,
            size: key.get_value("EstimatedSize")?,
        })
    }

    pub(super) fn executable(&self) -> PathBuf {
        self.dir.join("anima.exe")
    }

    fn restore_registration(&self) -> io::Result<()> {
        let key = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(UNINSTALL, KEY_SET_VALUE | KEY_READ)?;
        key.set_value("DisplayVersion", &self.version)?;
        key.set_value("EstimatedSize", &self.size)
    }
}

pub(crate) fn registered() -> bool {
    Installation::read().is_ok_and(|installed| {
        installed.version == crate::APP_VERSION
            && same_file(
                &installed.executable(),
                &std::env::current_exe().unwrap_or_default(),
            )
    })
}

pub(super) fn same_file(first: &Path, second: &Path) -> bool {
    matches!((first.canonicalize(), second.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

pub(super) fn copy_new(source: &Path, dest: &Path) -> io::Result<()> {
    if !source.symlink_metadata()?.is_file() {
        return Err(io::Error::other(
            "Anima package files must be regular files",
        ));
    }
    let mut from = File::open(source)?;
    let mut to = File::options().write(true).create_new(true).open(dest)?;
    io::copy(&mut from, &mut to)?;
    to.sync_all()
}

pub(super) fn active(paths: &AnimaPaths) -> io::Result<bool> {
    active_in(&paths.run)
}

pub(super) fn active_in(run: &Path) -> io::Result<bool> {
    run.join(BACKUP).try_exists()
}

fn snapshot(paths: &AnimaPaths) -> AnimaPaths {
    let mut snapshot = paths.clone();
    snapshot.run = paths.run.join(BACKUP);
    snapshot
}

fn unique(dir: &Path, purpose: &str) -> PathBuf {
    let pid = std::process::id();
    (0..)
        .map(|n| dir.join(format!("{purpose}-{pid}-{n}")))
        .find(|p| !p.exists())
        .expect("a free temporary name")
}

#[derive(Deserialize, Serialize)]
struct Receipt {
    previous: Installation,
    target: String,
}

pub(super) fn backup(paths: &AnimaPaths, installed: &Installation, target: &str) -> io::Result<()> {
    if active(paths)? {
        return Err(io::Error::other("A Windows upgrade is still pending"));
    }
    let mut partial = paths.clone();
    partial.run = unique(&paths.run, "windows-saving");
    fs::create_dir(&partial.run)?;
    let save = || {
        for name in PACKAGE {
            copy_new(&installed.dir.join(name), &partial.run.join(name))?;
        }
        let receipt = Receipt {
            previous: installed.clone(),
            target: target.to_owned(),
        };
        let data = serde_json::to_string(&receipt).map_err(io::Error::other)?;
        write_private(&partial.run.join("package.json"), &data)?;
        saved_data::save(&partial)?;
        fs::rename(&partial.run, paths.run.join(BACKUP))
    };
    if let Err(error) = save() {
        let _ = fs::remove_dir_all(&partial.run);
        return Err(error);
    }
    Ok(())
}

fn receipt(snapshot: &AnimaPaths) -> io::Result<Receipt> {
    serde_json::from_slice(&fs::read(snapshot.run.join("package.json"))?).map_err(io::Error::other)
}

pub(super) fn await_startup(paths: &AnimaPaths) -> io::Result<()> {
    write_private(&paths.run.join(BACKUP).join(TESTING), "")
}

fn may_start(snapshot: &AnimaPaths, version: &str) -> io::Result<bool> {
    Ok(snapshot.run.join(TESTING).try_exists()?
        && !saved_data::restore_interrupted(snapshot)
        && receipt(snapshot)?.target == version)
}

pub(crate) fn before_start(paths: &AnimaPaths) -> io::Result<()> {
    if !active(paths)? {
        return Ok(());
    }
    if may_start(&snapshot(paths), crate::APP_VERSION)? && registered() {
        return Ok(());
    }
    let helper = paths.run.join(super::apply::HELPER);
    Err(io::Error::other(format!(
        "A Windows update is unfinished. If setup has stopped, quit Anima and run \"{}\" recover-windows-update.",
        helper.display()
    )))
}

// Retire atomically before removing any files. A failed cleanup must never
// turn a confirmed upgrade into a rollback on the next start.
pub(super) fn discard(paths: &AnimaPaths) -> io::Result<()> {
    let retired = unique(&paths.run, "windows-completed");
    fs::rename(paths.run.join(BACKUP), &retired)?;
    fs::remove_dir_all(retired)
}

pub(crate) fn confirm(paths: &AnimaPaths) -> io::Result<()> {
    if active(paths)? && may_start(&snapshot(paths), crate::APP_VERSION)? {
        discard(paths)?;
    }
    Ok(())
}

fn restore_files(snapshot: &AnimaPaths, directory: &Path) -> io::Result<()> {
    remove_if_present(&snapshot.run.join(TESTING))?;
    for name in PACKAGE {
        let temp = unique(directory, &format!(".{name}.restoring"));
        let replace = || {
            copy_new(&snapshot.run.join(name), &temp)?;
            retry(|| fs::rename(&temp, directory.join(name)))
        };
        if let Err(error) = replace() {
            let _ = remove_if_present(&temp);
            return Err(error);
        }
    }
    retry(|| saved_data::restore(snapshot))
}

pub(super) fn restore(paths: &AnimaPaths, pin: &str) -> io::Result<()> {
    let snapshot = snapshot(paths);
    let Receipt { previous, target } = receipt(&snapshot)?;
    let current = Installation::read()?;
    if previous.version != crate::APP_VERSION
        || !same_file(&current.dir, &previous.dir)
        || (current.version != previous.version && current.version != target)
    {
        return Err(io::Error::other(
            "The installation changed during recovery. The backup was kept",
        ));
    }
    let saved = snapshot.run.join("anima.exe");
    use std::os::windows::fs::OpenOptionsExt;
    let _guard = File::options().read(true).share_mode(1).open(&saved)?;
    trust::check_publisher(&trust::publisher(&saved)?, pin)?;
    super::apply::check_app(&saved, &previous.version)?;
    restore_files(&snapshot, &previous.dir)?;
    drop(_guard);
    previous.restore_registration()?;
    fs::rename(&snapshot.run, unique(&paths.run, "windows-recovered"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_setup_restores_the_whole_package_and_matching_stores() {
        let root = tempfile::tempdir().unwrap();
        let paths = AnimaPaths::from_home(root.path());
        paths.ensure().unwrap();
        let app = Installation {
            dir: root.path().join("Installed Anima"),
            version: "0.1.0".into(),
            size: 123,
        };
        fs::create_dir(&app.dir).unwrap();
        for name in PACKAGE {
            fs::write(app.dir.join(name), format!("original {name}")).unwrap();
        }
        let history = paths.data.join("history.sqlite");
        fs::write(&history, "my chats").unwrap();
        let portable = paths.run.join("update-pending.json");
        fs::write(&portable, "portable recovery").unwrap();
        backup(&paths, &app, "0.2.0").unwrap();
        let snapshot = snapshot(&paths);
        assert!(before_start(&paths).is_err());
        assert_eq!(receipt(&snapshot).unwrap().previous.size, 123);
        await_startup(&paths).unwrap();
        assert!(may_start(&snapshot, "0.2.0").unwrap());
        assert!(!may_start(&snapshot, "0.1.0").unwrap());
        assert!(backup(&paths, &app, "0.2.0").is_err());
        for name in PACKAGE {
            fs::write(app.dir.join(name), "changed").unwrap();
        }
        fs::write(&history, "new schema").unwrap();
        fs::write(paths.data.join("history.sqlite-wal"), "pending").unwrap();
        let old_temp = app.dir.join(".anima.exe.restoring");
        fs::write(&old_temp, "not ours").unwrap();
        restore_files(&snapshot, &app.dir).unwrap();
        assert!(!may_start(&snapshot, "0.2.0").unwrap());
        assert_eq!(fs::read_to_string(old_temp).unwrap(), "not ours");
        // Recovery can be repeated if registration was interrupted after file replacement.
        restore_files(&snapshot, &app.dir).unwrap();
        for name in PACKAGE {
            assert_eq!(
                fs::read_to_string(app.dir.join(name)).unwrap(),
                format!("original {name}")
            );
        }
        assert_eq!(fs::read_to_string(history).unwrap(), "my chats");
        assert!(!paths.data.join("history.sqlite-wal").exists());
        assert_eq!(fs::read_to_string(portable).unwrap(), "portable recovery");
        assert_eq!(
            fs::read_to_string(snapshot.run.join("update-data-replaced/history.sqlite")).unwrap(),
            "new schema"
        );
    }

    #[test]
    fn incomplete_backups_abort_before_any_package_replacement() {
        let root = tempfile::tempdir().unwrap();
        let paths = AnimaPaths::from_home(root.path());
        paths.ensure().unwrap();
        let app = Installation {
            dir: root.path().to_path_buf(),
            version: "1.2.3".into(),
            size: 1,
        };
        fs::write(app.executable(), "old").unwrap();
        assert!(backup(&paths, &app, "0.2.0").is_err());
        assert!(!paths.run.join(BACKUP).exists());
        assert_eq!(fs::read_to_string(app.executable()).unwrap(), "old");
    }
}
