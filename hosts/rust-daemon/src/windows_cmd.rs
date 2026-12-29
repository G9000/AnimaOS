use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

// CMD ignores the entire inherited variable above this many UTF-16 units.
const CMD_PATH_LIMIT: usize = 8191;

fn oversized(path: &OsStr) -> bool {
    path.len() > CMD_PATH_LIMIT && path.encode_wide().nth(CMD_PATH_LIMIT).is_some()
}

fn build_root() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    let profile = match dir.file_name().and_then(OsStr::to_str) {
        Some("examples" | "deps") => dir.parent()?,
        _ => dir,
    };
    Some(profile.join("build"))
}

// Cargo prepends native library paths, sometimes an entire CMake tree. Skip
// only this build's generated outputs before opening each optional helper.
fn directories(path: &OsStr, build: Option<PathBuf>) -> impl Iterator<Item = PathBuf> + '_ {
    std::env::split_paths(path).filter(move |dir| {
        build
            .as_deref()
            .and_then(|root| dir.strip_prefix(root).ok())
            .and_then(|relative| relative.components().nth(1))
            .is_none_or(|part| part.as_os_str() != "out")
    })
}

pub(crate) fn helper_paths(path: &OsStr) -> impl Iterator<Item = PathBuf> + '_ {
    directories(path, oversized(path).then(build_root).flatten())
}

pub(crate) fn search_path(executable: &Path, path: OsString) -> OsString {
    if !executable
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("cmd.exe"))
        || !oversized(&path)
    {
        return path;
    }
    compact(directories(&path, build_root()))
}

fn compact(directories: impl Iterator<Item = PathBuf>) -> OsString {
    let mut result = OsString::new();
    let mut seen = HashSet::new();
    let mut used = 0;
    for dir in directories {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let Ok(entry) = std::env::join_paths([&dir]) else {
            break;
        };
        if !seen.insert(dir.into_os_string()) {
            continue;
        }
        used += entry.encode_wide().count() + usize::from(!result.is_empty());
        if used > CMD_PATH_LIMIT {
            break;
        }
        if !result.is_empty() {
            result.push(";");
        }
        result.push(entry);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_oversized_cmd_paths_are_changed() {
        let cmd = Path::new(r"C:\Windows\System32\CMD.EXE");
        let exact = OsString::from(format!(r"C:\{}", "界".repeat(CMD_PATH_LIMIT - 3)));
        assert_eq!(search_path(cmd, exact.clone()), exact);
        let mut oversized = OsString::from(r"C:\bin;");
        oversized.push(&exact);
        assert_eq!(
            search_path(Path::new("pwsh.exe"), oversized.clone()),
            oversized
        );
        assert_eq!(search_path(cmd, oversized), r"C:\bin");
        let boundary = format!(r"C:\bin;D:\{}", "a".repeat(CMD_PATH_LIMIT - 10));
        assert_eq!(search_path(cmd, boundary.clone().into()), boundary.as_str());
        assert_eq!(search_path(cmd, format!("{boundary}a").into()), r"C:\bin");
    }

    #[test]
    fn remove_only_our_build_outputs_and_keep_whole_directories_in_order() {
        let build = Path::new(r"C:\target\debug\build");
        let dirs = [
            r"C:\Windows\System32",
            r"C:\target\debug\build\native-abc\out\build\CMakeFiles",
            r"D:\user;tools",
            r"C:\Windows\System32",
            r"D:\other\build\custom\out",
            r"C:\target\debug\build\tools\bin",
            r"C:\node",
        ];
        let path = std::env::join_paths(dirs).unwrap();
        assert_eq!(
            compact(directories(&path, Some(build.to_owned()))),
            std::env::join_paths([dirs[0], dirs[2], dirs[4], dirs[5], dirs[6]]).unwrap()
        );
    }

    #[test]
    fn cargo_native_dependencies_cannot_crowd_out_command_helpers() {
        let exe = std::env::current_exe().unwrap();
        let profile = exe.parent().unwrap().parent().unwrap();
        let native = profile.join(r"build\dependency-123\out\build");
        let helpers = [Path::new(r"C:\Windows\System32"), Path::new(r"D:\node")];
        let dirs = (0..300).map(|i| native.join(format!("component-{i}")));
        let path = std::env::join_paths(dirs.chain(helpers.map(Path::to_owned))).unwrap();
        assert!(path.encode_wide().count() > CMD_PATH_LIMIT);
        assert_eq!(helper_paths(&path).collect::<Vec<_>>(), helpers);
        assert_eq!(
            helper_paths(native.as_os_str()).next(),
            Some(native.clone())
        );
        assert_eq!(
            search_path(Path::new("cmd.exe"), path),
            std::env::join_paths(helpers).unwrap()
        );
    }
}
