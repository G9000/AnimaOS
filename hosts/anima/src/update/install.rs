//! Putting a verified binary in place, keeping the previous one for rollback.

use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use super::UpdateError;

/// How long a new program gets to answer `build-info`: a virus scanner may read it first.
const RUN_CHECK_TIMEOUT: Duration = Duration::from_secs(60);

/// Run the verified `binary` once from `folder`, before anything is replaced. A
/// program that cannot start could not roll itself back, and one of another
/// version or an installer build would skip the health check.
pub fn check_runs(binary: &[u8], version: &str, folder: &Path) -> Result<(), UpdateError> {
    let name = format!("update-check{}", std::env::consts::EXE_SUFFIX);
    let program = folder.join(name);
    let _ = fs::remove_file(&program);
    let outcome = fs::write(&program, binary)
        .and_then(|()| ensure_executable(&program))
        .map_err(UpdateError::Io)
        .and_then(|()| build_info(&program))
        .and_then(|info| {
            if info["version"] == version && info["nativeInstall"] == false {
                Ok(())
            } else {
                Err(UpdateError::Unusable(format!(
                    "it is not the portable build of v{version}"
                )))
            }
        });
    let _ = fs::remove_file(&program);
    outcome
}

pub(super) fn build_info(program: &Path) -> Result<serde_json::Value, UpdateError> {
    let failed = |message: String| UpdateError::Unusable(message);
    let mut command = std::process::Command::new(program);
    command
        .arg("build-info")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|error| failed(error.to_string()))?;
    let deadline = Instant::now() + RUN_CHECK_TIMEOUT;
    while child.try_wait()?.is_none() {
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(failed("it did not answer in time".to_string()));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let output = child.wait_with_output()?;
    if !output.status.success() {
        return Err(failed(output.status.to_string()));
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|_| failed("it did not describe itself".to_string()))
}

/// Replace the running executable with `new_binary`, keeping a copy of the
/// current one at `{exe}.old`. Returns the `.old` path.
pub fn swap(new_binary: &[u8]) -> Result<PathBuf, UpdateError> {
    let exe = running_exe()?;
    let (staged, old) = prepare(new_binary, &exe)?;
    if let Err(error) = replace_running(&staged, &exe) {
        let _ = fs::remove_file(&staged);
        return Err(error.into());
    }
    warn_unless_executable(&exe, ensure_executable);
    Ok(old)
}

/// [`swap`] for a binary that is not the one running (tests, or a stopped install).
#[cfg_attr(not(test), allow(dead_code))]
pub fn swap_at(new_binary: &[u8], target: &Path) -> Result<PathBuf, UpdateError> {
    replace_at(new_binary, target, ensure_executable)
}

/// [`swap_at`], with how the exec bit is set.
fn replace_at(
    new_binary: &[u8],
    target: &Path,
    make_executable: impl FnOnce(&Path) -> io::Result<()>,
) -> Result<PathBuf, UpdateError> {
    let (staged, old) = prepare(new_binary, target)?;
    replace_staged(staged, target)?;
    warn_unless_executable(target, make_executable);
    Ok(old)
}

/// Put `old` (the copy [`swap`] kept) back at `current_exe`, consuming it.
pub fn rollback(current_exe: &Path, old: &Path) -> Result<(), UpdateError> {
    let is_running = match (running_exe(), current_exe.canonicalize()) {
        (Ok(running), Ok(current)) => running == current,
        _ => false,
    };
    if is_running {
        replace_running(old, &current_exe.canonicalize()?)?;
    } else {
        fs::rename(old, current_exe)?;
    }
    warn_unless_executable(current_exe, ensure_executable);
    Ok(())
}

/// The binary at `path` is already in place (staged with the exec bit, and
/// with the permissions of the one it replaced), so a failure to set the bit
/// again is a warning: answering with an error would report a swap that did
/// happen as one that did not.
fn warn_unless_executable(path: &Path, make_executable: impl FnOnce(&Path) -> io::Result<()>) {
    if let Err(error) = make_executable(path) {
        eprintln!(
            "anima: warning: {} is in place, but its exec bit could not be set: {error}",
            path.display()
        );
    }
}

fn running_exe() -> io::Result<PathBuf> {
    std::env::current_exe()?.canonicalize()
}

/// Where [`swap`] keeps the previous binary: `anima` → `anima.old`,
/// `anima.exe` → `anima.exe.old`.
pub(super) fn old_path(exe: &Path) -> PathBuf {
    let mut name = exe.file_name().unwrap_or_default().to_os_string();
    name.push(".old");
    exe.with_file_name(name)
}

/// Rename `new` over `exe`, the program that is running. A complete program stays
/// at `exe` throughout, so the next start works even if this process is killed.
fn replace_running(new: &Path, exe: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        // Windows will not replace the only name of a running program. With a
        // second name in place, the rename over the first one is atomic.
        let aside = aside_path(exe)?;
        if fs::hard_link(exe, &aside).is_ok() {
            let renamed = replace_after_readers(new, exe);
            if renamed.is_err() {
                let _ = fs::remove_file(&aside);
            }
            return renamed;
        }
        // This file system has no hard links. The program is missing between
        // these two renames, which are undone on failure.
        fs::rename(exe, &aside)?;
        fs::rename(new, exe).inspect_err(|_| {
            let _ = fs::rename(&aside, exe);
        })
    }
    #[cfg(not(windows))]
    fs::rename(new, exe)
}

#[cfg(windows)]
fn replace_after_readers(new: &Path, exe: &Path) -> io::Result<()> {
    // A reader can briefly deny deletion of either name. Retry only this move,
    // keeping the original linked and the verified file staged throughout.
    let mut delays = [5, 15, 30, 60, 120, 240].into_iter();
    loop {
        let Err(error) = fs::rename(new, exe) else {
            return Ok(());
        };
        let Some(delay) = delays.next() else {
            return Err(error);
        };
        if !matches!(error.raw_os_error(), Some(5 | 32 | 33)) {
            return Err(error);
        }
        std::thread::sleep(Duration::from_millis(delay));
        if !matches!(new.try_exists(), Ok(true)) {
            return Err(error);
        }
    }
}

const ASIDE: &str = ".replaced-";
/// Longer than any staging takes: an older staged file was abandoned.
const ABANDONED: Duration = Duration::from_secs(60 * 60);

/// A free name beside `exe`. An update undone by the same process finds the
/// first name still held by its own running program.
#[cfg(windows)]
fn aside_path(exe: &Path) -> io::Result<PathBuf> {
    let name = exe.file_name().unwrap_or_default().to_string_lossy();
    (0..100)
        .map(|n| exe.with_file_name(format!(".{name}{ASIDE}{}-{n}", std::process::id())))
        .find(|path| {
            let _ = fs::remove_file(path);
            !path.exists()
        })
        .ok_or_else(|| io::Error::from(io::ErrorKind::AlreadyExists))
}

/// Delete what earlier updates of `exe` left beside it: replaced programs, and
/// staged files of an interrupted update. Answers whether nothing is left; a
/// replaced program cannot be deleted until its process has exited.
pub fn remove_leftovers(exe: &Path) -> bool {
    let (Some(folder), Some(name)) = (exe.parent(), exe.file_name()) else {
        return true;
    };
    let name = name.to_string_lossy();
    let replaced = format!(".{name}{ASIDE}");
    let staged = [format!(".{name}.new-"), format!(".{name}.old.new-")];
    let Ok(entries) = fs::read_dir(folder) else {
        return true;
    };
    let mut clean = true;
    for entry in entries.flatten() {
        let entry_name = entry.file_name();
        let entry_name = entry_name.to_string_lossy();
        let abandoned = || {
            entry
                .metadata()
                .and_then(|metadata| metadata.modified())
                .ok()
                .and_then(|modified| modified.elapsed().ok())
                .is_some_and(|age| age >= ABANDONED)
        };
        if entry_name.starts_with(&replaced)
            || staged.iter().any(|prefix| entry_name.starts_with(prefix)) && abandoned()
        {
            clean &= fs::remove_file(entry.path()).is_ok();
        }
    }
    clean
}

/// Finish both writes before replacing an existing rollback copy. A staging
/// collision or a failed copy must leave both installed binaries intact.
fn prepare(new_binary: &[u8], exe: &Path) -> io::Result<(PathBuf, PathBuf)> {
    let current = fs::File::open(exe)?;
    let permissions = current.metadata()?.permissions();
    let staged = stage(new_binary, exe, permissions.clone())?;
    let old = old_path(exe);
    let saved = stage(current, &old, permissions).and_then(|backup| replace_staged(backup, &old));
    if let Err(error) = saved {
        let _ = fs::remove_file(staged);
        return Err(error);
    }
    Ok((staged, old))
}

fn replace_staged(staged: PathBuf, target: &Path) -> io::Result<()> {
    if let Err(error) = fs::rename(&staged, target) {
        let _ = fs::remove_file(staged);
        return Err(error);
    }
    Ok(())
}

/// Stage next to the destination so its final rename stays on one filesystem.
fn stage(
    mut source: impl io::Read,
    destination: &Path,
    permissions: fs::Permissions,
) -> io::Result<PathBuf> {
    let mut name = std::ffi::OsString::from(".");
    name.push(destination.file_name().unwrap_or_default());
    name.push(format!(".new-{}", std::process::id()));
    let staged = destination.with_file_name(name);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&staged)?;
    let written = (|| {
        io::copy(&mut source, &mut file)?;
        file.sync_all()?;
        file.set_permissions(permissions)?;
        ensure_executable(&staged)
    })();
    drop(file);
    match written {
        Ok(()) => Ok(staged),
        Err(error) => {
            let _ = fs::remove_file(&staged);
            Err(error)
        }
    }
}

#[cfg(unix)]
fn ensure_executable(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let mut permissions = fs::metadata(path)?.permissions();
    if permissions.mode() & 0o100 == 0 {
        permissions.set_mode(permissions.mode() | 0o100);
        fs::set_permissions(path, permissions)?;
    }
    Ok(())
}

#[cfg(not(unix))]
fn ensure_executable(_path: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_that_does_not_run_is_refused_before_anything_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let other = fs::read(std::env::current_exe().unwrap()).unwrap();
        for binary in [b"not a program".as_slice(), &other] {
            let outcome = check_runs(binary, "0.2.0", dir.path());
            assert!(
                matches!(outcome, Err(UpdateError::Unusable(_))),
                "{outcome:?}"
            );
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        }
    }

    #[cfg(unix)]
    #[test]
    fn only_the_portable_build_of_the_offered_version_is_accepted() {
        let dir = tempfile::tempdir().unwrap();
        let check = |version: &str, native: bool| {
            let info = format!(r#"{{"version":"{version}","nativeInstall":{native}}}"#);
            let script = format!("#!/bin/sh\necho '{info}'\n");
            check_runs(script.as_bytes(), "0.2.0", dir.path())
        };
        check("0.2.0", false).unwrap();
        assert!(check("0.1.0", false).is_err());
        assert!(check("0.2.0", true).is_err());
    }

    /// Runs in a copy of this test program, so that the copy is in use.
    #[test]
    #[ignore = "helper process of the test below"]
    fn helper_waits_for_input() {
        let _ = io::stdin().read_line(&mut String::new());
    }

    #[cfg(windows)]
    fn hold_open(path: &Path) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        OpenOptions::new()
            .read(true)
            .share_mode(1 | 2)
            .open(path)
            .unwrap()
    }

    #[cfg(windows)]
    #[test]
    fn running_update_waits_for_a_temporary_reader() {
        for read_installed in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let exe = dir.path().join("anima.exe");
            let new = dir.path().join("staged");
            fs::write(&exe, b"original").unwrap();
            fs::write(&new, b"verified").unwrap();
            let reader = hold_open(if read_installed { &exe } else { &new });
            let result = std::thread::scope(|scope| {
                scope.spawn(|| {
                    std::thread::sleep(Duration::from_millis(40));
                    assert_eq!(fs::read(&exe).unwrap(), b"original");
                    drop(reader);
                });
                replace_running(&new, &exe)
            });
            result.unwrap();
            assert_eq!(fs::read(&exe).unwrap(), b"verified");
            assert!(!new.exists());
        }
    }

    #[cfg(windows)]
    #[test]
    fn running_update_preserves_both_files_when_the_lock_persists() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("anima.exe");
        let new = dir.path().join("staged");
        fs::write(&exe, b"original").unwrap();
        fs::write(&new, b"verified").unwrap();
        let _reader = hold_open(&new);
        let error = replace_running(&new, &exe).unwrap_err();
        assert!(matches!(error.raw_os_error(), Some(5 | 32 | 33)));
        assert_eq!(fs::read(&exe).unwrap(), b"original");
        assert_eq!(fs::read(&new).unwrap(), b"verified");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn a_running_program_is_never_missing_while_it_is_replaced() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("anima.exe");
        fs::copy(std::env::current_exe().unwrap(), &exe).unwrap();
        let mut running = std::process::Command::new(&exe)
            .args(["helper_waits_for_input", "--ignored"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let (done, missing) = (AtomicBool::new(false), AtomicBool::new(false));
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while !done.load(Ordering::Relaxed) {
                    if !exe.exists() {
                        missing.store(true, Ordering::Relaxed);
                    }
                }
            });
            // The second time stands for an update undone by the same process.
            for text in ["new", "old again"] {
                let new = dir.path().join("new");
                fs::write(&new, text).unwrap();
                let replaced = replace_running(&new, &exe);
                if replaced.is_err() {
                    done.store(true, Ordering::Relaxed);
                }
                replaced.unwrap();
                assert_eq!(fs::read_to_string(&exe).unwrap(), text);
            }
            done.store(true, Ordering::Relaxed);
        });
        assert!(
            !missing.into_inner(),
            "the program was missing for a moment"
        );

        // Files of an update that may still be under way are left alone.
        let staged = dir.path().join(".anima.exe.new-1");
        fs::write(&staged, "partial").unwrap();
        drop(running.stdin.take());
        running.wait().unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !remove_leftovers(&exe) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        let old = std::time::SystemTime::now() - ABANDONED * 2;
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
        let file = fs::File::options().write(true).open(&staged).unwrap();
        file.set_modified(old).unwrap();
        drop(file);
        assert!(remove_leftovers(&exe));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn an_exec_bit_failure_after_the_rename_is_still_installed() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("anima");
        fs::write(&exe, b"old").unwrap();
        let old = replace_at(b"new", &exe, |_| Err(io::Error::other("read-only"))).unwrap();
        assert_eq!(old, old_path(&exe));
        assert_eq!(fs::read(&exe).unwrap(), b"new");
        assert_eq!(fs::read(&old).unwrap(), b"old");
    }
}
