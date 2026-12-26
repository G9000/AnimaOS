//! The data an update started with, kept until the new version's server runs.
//!
//! A new version may convert the stores to a format the previous one refuses.
//! Putting back only the program would leave an Anima that cannot start, so a
//! rollback puts back the stores as one matching set.

use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

use crate::paths::AnimaPaths;

/// The stores as they were before the new version first started its server.
const SAVED: &str = "update-data";
/// A set being written or deleted: never used.
const PARTIAL: &str = "update-data.partial";
/// What the failed version left, kept until the next update succeeds.
const REPLACED: &str = "update-data-replaced";
/// Sets a rollback could not put back: perhaps the only good copy, so never deleted.
const UNRESTORED: &str = "update-data-unrestored-";
/// Present while a rollback is putting the saved stores back.
const RESTORING: &str = "restoring";

/// Copy the stores, once per update: a set saved before an interruption is
/// older than anything the new version wrote, so it stays. No server may run.
pub fn save(paths: &AnimaPaths) -> io::Result<()> {
    let saved = paths.run.join(SAVED);
    if saved.exists() {
        return Ok(());
    }
    let partial = paths.run.join(PARTIAL);
    remove_dir(&partial)?;
    fs::create_dir(&partial)?;
    for file in stores(&paths.data)? {
        copy(&file, &partial)?;
    }
    fs::rename(partial, saved)
}

pub fn folder(paths: &AnimaPaths) -> PathBuf {
    paths.run.join(SAVED)
}

/// Whether a rollback was interrupted while it put the stores back.
pub fn restore_interrupted(paths: &AnimaPaths) -> bool {
    paths.run.join(SAVED).join(RESTORING).exists()
}

/// Put the saved stores back. Safe to repeat until it succeeds; without a
/// saved set there is nothing to do.
pub fn restore(paths: &AnimaPaths) -> io::Result<()> {
    let saved = paths.run.join(SAVED);
    if !saved.exists() {
        return Ok(());
    }
    let replaced = paths.run.join(REPLACED);
    if !restore_interrupted(paths) {
        remove_dir(&replaced)?;
        File::create(saved.join(RESTORING))?.sync_all()?;
    }
    fs::create_dir_all(&replaced)?;
    // Every store goes, not only those saved: a leftover SQLite `-wal` would
    // be replayed into the older database.
    for file in stores(&paths.data)? {
        let kept = replaced.join(file.file_name().unwrap_or_default());
        if kept.exists() {
            fs::remove_file(&file)?;
        } else {
            fs::rename(&file, kept)?;
        }
    }
    for file in stores(&saved)? {
        if file.file_name().is_some_and(|name| name != RESTORING) {
            copy(&file, &paths.data)?;
        }
    }
    drop_saved(paths)
}

/// Move a set that was not put back out of the way of the next update, and
/// answer where it is now.
pub fn set_aside(paths: &AnimaPaths) -> io::Result<Option<PathBuf>> {
    let saved = folder(paths);
    if !saved.exists() {
        return Ok(None);
    }
    let kept = (1..)
        .map(|n| paths.run.join(format!("{UNRESTORED}{n}")))
        .find(|path| !path.exists())
        .expect("some number is free");
    fs::rename(saved, &kept)?;
    Ok(Some(kept))
}

/// The new version runs: neither set is needed any more.
pub fn discard(paths: &AnimaPaths) -> io::Result<()> {
    drop_saved(paths)?;
    remove_dir(&paths.run.join(REPLACED))
}

/// The files directly in `folder`. The daemon keeps settings, chats, keys and
/// memory there; its folders hold uploads, document copies and caches, which can
/// be large and are private to the owner in ways a copy would lose.
fn stores(folder: &Path) -> io::Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        if entry.file_type()?.is_file() {
            files.push(entry.path());
        }
    }
    Ok(files)
}

fn copy(file: &Path, folder: &Path) -> io::Result<()> {
    let target = folder.join(file.file_name().unwrap_or_default());
    fs::copy(file, &target)?;
    // A power cut must not leave a set that looks complete but is not.
    File::options().write(true).open(target)?.sync_all()
}

/// Renamed first, so an interruption cannot leave half a set to restore.
fn drop_saved(paths: &AnimaPaths) -> io::Result<()> {
    let partial = paths.run.join(PARTIAL);
    remove_dir(&partial)?;
    match fs::rename(paths.run.join(SAVED), &partial) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
        Ok(()) => remove_dir(&partial),
    }
}

fn remove_dir(folder: &Path) -> io::Result<()> {
    match fs::remove_dir_all(folder) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home() -> (tempfile::TempDir, AnimaPaths) {
        let home = tempfile::tempdir().unwrap();
        let paths = AnimaPaths::from_home(home.path());
        paths.ensure().unwrap();
        for (name, text) in [("control-plane.json", "v34"), ("history.sqlite", "rows")] {
            fs::write(paths.data.join(name), text).unwrap();
        }
        fs::create_dir(paths.data.join("uploads")).unwrap();
        fs::write(paths.data.join("uploads/photo"), "photo").unwrap();
        (home, paths)
    }

    fn upgrade(paths: &AnimaPaths) {
        fs::write(paths.data.join("control-plane.json"), "v35").unwrap();
        fs::write(paths.data.join("history.sqlite-wal"), "newer rows").unwrap();
    }

    fn assert_restored(paths: &AnimaPaths) {
        let read = |name: &str| fs::read_to_string(paths.data.join(name)).unwrap();
        assert_eq!(read("control-plane.json"), "v34");
        assert_eq!(read("history.sqlite"), "rows");
        assert_eq!(read("uploads/photo"), "photo");
        assert!(!paths.data.join("history.sqlite-wal").exists());
        assert!(!paths.data.join(RESTORING).exists());
        assert!(!paths.run.join(SAVED).exists());
        // What the failed version wrote is not lost.
        let kept = paths.run.join(REPLACED).join("control-plane.json");
        assert_eq!(fs::read_to_string(kept).unwrap(), "v35");
    }

    #[test]
    fn a_rollback_puts_every_store_back() {
        let (_home, paths) = home();
        save(&paths).unwrap();
        upgrade(&paths);
        // The new version started again before it was confirmed.
        save(&paths).unwrap();
        restore(&paths).unwrap();
        assert_restored(&paths);
        // Nothing saved: the stores stay as they are.
        restore(&paths).unwrap();
        assert_restored(&paths);
    }

    #[test]
    fn an_interrupted_restore_is_finished() {
        let (_home, paths) = home();
        save(&paths).unwrap();
        upgrade(&paths);
        // Killed after one store was moved away and another put back.
        let (saved, replaced) = (paths.run.join(SAVED), paths.run.join(REPLACED));
        fs::write(saved.join(RESTORING), "").unwrap();
        fs::create_dir(&replaced).unwrap();
        let current = paths.data.join("control-plane.json");
        fs::rename(&current, replaced.join("control-plane.json")).unwrap();
        fs::copy(saved.join("control-plane.json"), &current).unwrap();
        assert!(restore_interrupted(&paths));
        restore(&paths).unwrap();
        assert_restored(&paths);
        assert!(!restore_interrupted(&paths));
    }

    #[test]
    fn an_unfinished_save_is_started_over_and_a_success_keeps_nothing() {
        let (_home, paths) = home();
        let partial = paths.run.join(PARTIAL);
        fs::create_dir(&partial).unwrap();
        fs::write(partial.join("history.sqlite"), "ro").unwrap();
        save(&paths).unwrap();
        let saved = paths.run.join(SAVED).join("history.sqlite");
        assert_eq!(fs::read_to_string(saved).unwrap(), "rows");
        discard(&paths).unwrap();
        assert_eq!(fs::read_dir(&paths.run).unwrap().count(), 0);
        discard(&paths).unwrap();
    }
}
