//! Extract one executable, its adjacent libraries and the Ming spec from a verified archive.
use super::super::assets::{copy_digest, matches_file};
use flate2::read::GzDecoder;
use std::{
    fs::{self, File},
    io::{self, Cursor, Read},
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::process::Command;

const CLI: &str = if cfg!(windows) {
    "audiocpp_cli.exe"
} else {
    "audiocpp_cli"
};
const SERVER: &str = if cfg!(windows) {
    "audiocpp_server.exe"
} else {
    "audiocpp_server"
};
const SPEC: &str = "model_specs/ming3_tts.json";

pub(super) struct Scratch {
    _scratch: tempfile::TempDir,
    pub directory: PathBuf,
}

impl Scratch {
    pub fn new(prefix: &str) -> io::Result<Self> {
        let mut builder = tempfile::Builder::new();
        builder.prefix(prefix);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let scratch = builder.tempdir()?;
        let directory = private_directory(scratch.path())?;
        Ok(Self {
            _scratch: scratch,
            directory,
        })
    }
}

struct RuntimeFile {
    path: PathBuf,
    size: u64,
    digest: String,
}

pub(super) struct Runtime {
    program: Scratch,
    files: Vec<RuntimeFile>,
}

impl Runtime {
    pub fn prepare(archive: &[u8], zip: bool) -> io::Result<Self> {
        Self::unpack(archive, zip, CLI)
    }

    pub fn streaming(archive: &[u8], zip: bool) -> io::Result<Self> {
        Self::unpack(archive, zip, SERVER)
    }

    fn unpack(archive: &[u8], zip: bool, executable: &str) -> io::Result<Self> {
        let program = Scratch::new("anima-audiocpp-")?;
        let directory = &program.directory;
        let files = extract(archive, zip, directory, executable)?;
        if !directory.join(executable).is_file() || !directory.join(SPEC).is_file() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(
                directory.join(executable),
                fs::Permissions::from_mode(0o700),
            )?;
        }
        Ok(Self { program, files })
    }

    // An extra library beside the executable could change what it loads. Require the
    // exact directory contents and hashes from the authenticated archive.
    pub fn intact(&self) -> bool {
        let root = &self.program.directory;
        directory_has(root, self.files.len())
            && directory_has(&root.join("model_specs"), 1)
            && self
                .files
                .iter()
                .all(|file| matches_file(&file.path, file.size, &file.digest))
    }

    pub fn command(&self, model: &Path, work: &Path) -> Command {
        let mut command = self.program(CLI, work);
        command
            .args(["--family", "ming3_tts", "--task", "tts", "--model"])
            .arg(model)
            .args(["--backend", "best", "--request-sequence"])
            .arg(work.join("request.json"))
            .arg("--out-dir")
            .arg(work);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        command
    }

    pub fn server(&self, work: &Path) -> Command {
        let mut command = self.program(SERVER, work);
        command
            .arg("--no-ui")
            .arg("--config")
            .arg(work.join("server.json"));
        command
    }

    fn program(&self, executable: &str, work: &Path) -> Command {
        let directory = &self.program.directory;
        let mut command = Command::new(directory.join(executable));
        command
            .current_dir(directory)
            .env_clear()
            .env("TMPDIR", work)
            .env("TMP", work)
            .env("TEMP", work)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            if let Some(root) = std::env::var_os("SystemRoot") {
                command.env("SystemRoot", &root).env("WINDIR", root);
            }
        }
        #[cfg(target_os = "linux")]
        command.env("LD_LIBRARY_PATH", directory);
        command
    }
}

fn directory_has(path: &Path, expected: usize) -> bool {
    path.symlink_metadata().is_ok_and(|entry| entry.is_dir())
        && path.read_dir().is_ok_and(|mut entries| {
            (0..expected).all(|_| matches!(entries.next(), Some(Ok(_)))) && entries.next().is_none()
        })
}

#[cfg(windows)]
fn private_directory(parent: &Path) -> io::Result<PathBuf> {
    use win_custody::{current_user_sid_string, SecurityDescriptor};
    let directory = parent.join("work");
    let user = current_user_sid_string()?;
    SecurityDescriptor::from_sddl(&format!("O:{user}D:P(A;OICI;FA;;;{user})(A;OICI;FA;;;SY)"))?
        .create_directory(&directory)?;
    Ok(directory)
}

#[cfg(not(windows))]
fn private_directory(parent: &Path) -> io::Result<PathBuf> {
    Ok(parent.to_path_buf())
}

fn selected(path: &Path, executable: &str) -> bool {
    if path == Path::new(SPEC) {
        return true;
    }
    let Some(name) = path.to_str() else {
        return false;
    };
    !name.is_empty()
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        && (name == executable
            || name == "LICENSE"
            || name.ends_with(".dll")
            || (name.starts_with("libggml") && name.contains(".so")))
}

fn extract(bytes: &[u8], zip: bool, root: &Path, executable: &str) -> io::Result<Vec<RuntimeFile>> {
    let mut files = Vec::new();
    fs::create_dir(root.join("model_specs"))?;
    let mut remaining = 160 * 1024 * 1024_u64;
    let mut copy = |path: &Path, size: u64, reader: &mut dyn Read| -> io::Result<()> {
        let path = path.strip_prefix(".").unwrap_or(path);
        if !selected(path, executable) {
            return Ok(());
        }
        remaining = remaining
            .checked_sub(size)
            .ok_or(io::ErrorKind::InvalidData)?;
        let path = root.join(path);
        let digest = copy_digest(reader, File::create_new(&path)?, size)?;
        files.push(RuntimeFile { path, size, digest });
        Ok(())
    };
    if zip {
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes))?;
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index)?;
            if entry.is_file() {
                let path = entry.enclosed_name().ok_or(io::ErrorKind::InvalidData)?;
                copy(&path, entry.size(), &mut entry)?;
            }
        }
    } else {
        let mut archive = tar::Archive::new(GzDecoder::new(bytes));
        for entry in archive.entries()? {
            let mut entry = entry?;
            if entry.header().entry_type().is_file() {
                let path = entry.path()?.into_owned();
                copy(&path, entry.size(), &mut entry)?;
            }
        }
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "checks all five local audio.cpp archives in ANIMAOS_MING_ARCHIVES_DIR"]
    fn offline_runtime_archives_have_the_expected_programs_and_libraries() {
        use super::super::assets;
        let root = PathBuf::from(std::env::var_os("ANIMAOS_MING_ARCHIVES_DIR").unwrap());
        for (os, arch) in [
            ("windows", "x86_64"),
            ("linux", "aarch64"),
            ("linux", "x86_64"),
            ("macos", "aarch64"),
            ("macos", "x86_64"),
        ] {
            let archive = &assets::platform(os, arch)[1];
            let bytes = archive.read(&root).unwrap();
            for binary in ["audiocpp_cli", "audiocpp_server"] {
                let name = if os == "windows" {
                    format!("{binary}.exe")
                } else {
                    binary.into()
                };
                let runtime = Runtime::unpack(&bytes, os == "windows", &name).unwrap();
                assert!(runtime.intact(), "{} {name}", archive.name);
            }
        }
    }

    #[test]
    fn reusable_runtime_rejects_missing_changed_and_extra_libraries() {
        let program = Scratch::new("anima-audiocpp-test-").unwrap();
        fs::create_dir(program.directory.join("model_specs")).unwrap();
        let mut files = Vec::new();
        for name in [CLI, SPEC, "dependency.dll"] {
            let path = program.directory.join(name);
            let digest = copy_digest(&b"abc"[..], File::create_new(&path).unwrap(), 3).unwrap();
            files.push(RuntimeFile {
                path,
                size: 3,
                digest,
            });
        }
        let runtime = Runtime { program, files };
        let root = &runtime.program.directory;
        assert!(runtime.intact());
        fs::write(root.join("extra.dll"), b"abc").unwrap();
        assert!(!runtime.intact());
        fs::remove_file(root.join("extra.dll")).unwrap();
        fs::write(root.join("dependency.dll"), b"bad").unwrap();
        assert!(!runtime.intact());
        fs::write(root.join("dependency.dll"), b"abc").unwrap();
        assert!(runtime.intact());
        fs::remove_file(root.join(SPEC)).unwrap();
        assert!(!runtime.intact());
    }

    #[test]
    fn only_runtime_files_within_the_private_directory_are_extracted() {
        for path in [
            CLI,
            SPEC,
            "ggml-cpu-x64.dll",
            "libggml.so.0",
            "libggml-vulkan.so",
        ] {
            assert!(selected(Path::new(path), CLI));
        }
        for path in [
            "../plugin.dll",
            "/libggml.so",
            "foo/plugin.dll",
            "C:other.dll",
            "tools/worker.py",
            "audiocpp_server.exe",
            "model_specs/other.json",
        ] {
            assert!(!selected(Path::new(path), CLI));
        }
        assert!(selected(Path::new(SERVER), SERVER));
        assert!(!selected(Path::new(CLI), SERVER));
        assert!(!selected(Path::new("tools/audiocpp_server"), SERVER));
        assert!(Runtime::prepare(b"bad zip", true).is_err());
        assert!(Runtime::prepare(b"bad tar", false).is_err());
    }
}
