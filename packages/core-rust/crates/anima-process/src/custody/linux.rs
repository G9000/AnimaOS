//! Linux kernel custody. The trusted init stays in PID 1 for the lifetime of
//! the approved command. When it exits the kernel drains even nested PID
//! namespaces and processes which changed sessions or cgroups.
use super::{Custody, RETIRE_LIMIT};
use rustix::{
    event::{poll, PollFd, PollFlags, Timespec},
    process::{
        getegid, geteuid, getgid, getuid, pidfd_open, pidfd_send_signal, Pid, PidfdFlags, Signal,
    },
};
use std::{
    ffi::OsStr,
    fs, io,
    os::{fd::OwnedFd, unix::fs::MetadataExt},
    path::Path,
    process::{Command, Stdio},
    sync::OnceLock,
    time::{Duration, Instant},
};

const SETPRIV: &str = "/usr/bin/setpriv";
const UNSHARE: &str = "/usr/bin/unshare";
const DASH: &str = "/usr/bin/dash";
const START_LIMIT: Duration = Duration::from_secs(2);

// No target arguments are parsed as init code. The init receives a signal
// only after the host holds its pidfd. Keep it alive across Ctrl+C and never
// exec the target in its place: the target could reset its own death signal.
const INIT: &str = r#"
[ "$$" = 1 ] || exit 125
ready=0
trap 'ready=1' USR1
attempt=0
while [ "$ready" = 0 ]; do
    attempt=$((attempt + 1))
    [ "$attempt" -le 250 ] || exit 125
    LC_ALL=C /usr/bin/sleep 0.01 || exit 125
done
trap - USR1
trap ':' INT QUIT TERM
"$@"
result=$?
exit "$result"
"#;

fn trusted_helpers() -> bool {
    if getuid().is_root() || getuid() != geteuid() || getgid() != getegid() {
        return false;
    }
    [
        "/",
        "/usr",
        "/usr/bin",
        SETPRIV,
        UNSHARE,
        DASH,
        "/usr/bin/sleep",
        "/usr/bin/true",
    ]
    .iter()
    .all(|path| {
        fs::symlink_metadata(path).is_ok_and(|m| {
            m.uid() == 0
                && m.mode() & 0o022 == 0
                && if path.starts_with("/usr/bin/") {
                    m.is_file() && m.mode() & 0o6000 == 0 && m.mode() & 0o001 != 0
                } else {
                    m.is_dir()
                }
        })
    })
}

// The daemon gives the command an explicit environment. Prevent loader or
// shell hooks from running inside any of the trusted bootstrap processes.
pub(crate) fn check_environment<'a>(keys: impl Iterator<Item = &'a OsStr>) -> io::Result<()> {
    for key in keys {
        let name = key.to_str().ok_or_else(Custody::unsupported)?;
        if name.starts_with("LD_")
            || name.starts_with("BASH_")
            || matches!(
                name,
                "ENV"
                    | "BASH_ENV"
                    | "GLIBC_TUNABLES"
                    | "LOCPATH"
                    | "GCONV_PATH"
                    | "NLSPATH"
                    | "IFS"
                    | "SHELLOPTS"
            )
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Linux launcher environment includes an unsafe startup variable",
            ));
        }
    }
    Ok(())
}

fn launcher(program: &Path) -> Command {
    let mut command = Command::new(SETPRIV);
    command
        .env_clear()
        .args([
            "--no-new-privs",
            "--pdeathsig",
            "KILL",
            UNSHARE,
            "--map-current-user",
            "--pid",
            "--fork",
            "--kill-child=KILL",
            "--mount-proc",
            "--",
            DASH,
            "-c",
            INIT,
            "anima-init",
        ])
        .arg(program);
    command
}

pub(super) fn command(program: &Path, args: Vec<String>) -> io::Result<Command> {
    if !supported() || !trusted_helpers() {
        return Err(Custody::unsupported());
    }
    if !program.is_absolute() || !program.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "A contained Linux command needs an absolute executable path",
        ));
    }
    let mut command = launcher(program);
    command.args(args);
    Ok(command)
}

pub(super) fn supported() -> bool {
    static SUPPORTED: OnceLock<bool> = OnceLock::new();
    *SUPPORTED.get_or_init(|| trusted_helpers() && probe().is_ok())
}

fn probe() -> io::Result<()> {
    let mut child = launcher(Path::new("/usr/bin/true"))
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let mut namespace = Namespace::default();
    if let Err(error) = namespace.bind(child.id(), || Ok(())) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    let deadline = Instant::now() + START_LIMIT;
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait()? {
            return if status.success() && namespace.gone() {
                Ok(())
            } else {
                Err(Custody::unsupported())
            };
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    namespace.kill();
    let _ = child.kill();
    let _ = child.wait();
    Err(Custody::unsupported())
}

fn exited(handle: &OwnedFd) -> bool {
    let mut fds = [PollFd::new(handle, PollFlags::IN)];
    matches!(poll(&mut fds, Some(&Timespec::default())), Ok(1))
        && fds[0].revents().contains(PollFlags::IN)
}

fn field<'a>(status: &'a str, key: &str) -> Option<&'a str> {
    status
        .lines()
        .find_map(|line| line.strip_prefix(key))
        .map(str::trim)
}

fn ready(status: &str, launcher: u32, candidate: i32) -> bool {
    let number = |key| field(status, key).and_then(|s| s.parse::<u32>().ok());
    let bits = |key| field(status, key).and_then(|s| u64::from_str_radix(s, 16).ok());
    let same_identity = |key, expected| {
        field(status, key).is_some_and(|ids| {
            ids.split_whitespace()
                .map(|id| id.parse::<u32>().ok())
                .eq([Some(expected); 4])
        })
    };
    let Some(mut pids) = field(status, "NSpid:").map(str::split_whitespace) else {
        return false;
    };
    number("PPid:") == Some(launcher)
        && pids.next().and_then(|s| s.parse::<i32>().ok()) == Some(candidate)
        && pids.eq(["1"])
        && same_identity("Uid:", getuid().as_raw())
        && same_identity("Gid:", getgid().as_raw())
        && number("NoNewPrivs:") == Some(1)
        && bits("CapEff:") == Some(0)
        && bits("CapPrm:") == Some(0)
        && bits("SigCgt:").is_some_and(|signals| signals & (1 << (Signal::USR1.as_raw() - 1)) != 0)
}

#[derive(Default)]
pub(super) struct Namespace {
    init: Option<OwnedFd>,
}

impl Namespace {
    /// The launcher is a direct, unreaped child. Pin the candidate before
    /// checking its procfs identity so no signal can follow a recycled PID.
    pub(super) fn bind(
        &mut self,
        launcher: u32,
        revalidate: impl FnOnce() -> io::Result<()>,
    ) -> io::Result<()> {
        if self.init.is_some() {
            return Err(io::Error::other("Linux command custody is already in use"));
        }
        let children = format!("/proc/{launcher}/task/{launcher}/children");
        let deadline = Instant::now() + START_LIMIT;
        while Instant::now() < deadline {
            let listed = fs::read_to_string(&children)?;
            for id in listed.split_whitespace() {
                let Some(pid) = id.parse::<i32>().ok().and_then(Pid::from_raw) else {
                    continue;
                };
                let Ok(fd) = pidfd_open(pid, PidfdFlags::empty()) else {
                    continue;
                };
                let Ok(status) = fs::read_to_string(format!("/proc/{id}/status")) else {
                    continue;
                };
                if ready(&status, launcher, pid.as_raw_nonzero().get()) {
                    revalidate()?;
                    pidfd_send_signal(&fd, Signal::USR1)?;
                    self.init = Some(fd);
                    return Ok(());
                }
            }
            if listed.is_empty()
                && fs::read_to_string(format!("/proc/{launcher}/status"))
                    .is_ok_and(|s| field(&s, "State:").is_some_and(|state| state.starts_with('Z')))
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        Err(Custody::unsupported())
    }

    pub(super) fn kill(&self) {
        if let Some(init) = &self.init {
            let _ = pidfd_send_signal(init, Signal::KILL);
        }
    }

    fn gone(&self) -> bool {
        self.init.as_ref().is_some_and(exited)
    }

    pub(super) async fn retire(&self, reaped: impl std::future::Future<Output = bool>) -> bool {
        self.kill();
        let drained = async {
            if !reaped.await || self.init.is_none() {
                return false;
            }
            while !self.gone() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            true
        };
        matches!(tokio::time::timeout(RETIRE_LIMIT, drained).await, Ok(true))
    }
}

impl Drop for Namespace {
    fn drop(&mut self) {
        self.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn namespace_ready_requires_a_direct_unprivileged_same_user_init() {
        let uid = getuid().as_raw();
        let gid = getgid().as_raw();
        let usr1 = 1u64 << (Signal::USR1.as_raw() - 1);
        let status = format!(
            "PPid: 17\nNSpid: 18 1\nUid: {uid} {uid} {uid} {uid}\nGid: {gid} {gid} {gid} {gid}\nNoNewPrivs: 1\nCapEff: 0\nCapPrm: 0\nSigCgt: {usr1:x}\n"
        );
        assert!(ready(&status, 17, 18));
        assert!(!ready(&status, 18, 18));
        assert!(!ready(&status, 17, 19));
        for (key, changed) in [
            ("NSpid:", "18 2"),
            ("Uid:", ""),
            ("Gid:", "0"),
            ("NoNewPrivs:", "0"),
            ("CapEff:", "1"),
            ("CapPrm:", "1"),
            ("SigCgt:", "0"),
        ] {
            let original = status.lines().find(|line| line.starts_with(key)).unwrap();
            let altered = status.replace(original, &format!("{key} {changed}"));
            assert!(!ready(&altered, 17, 18), "{key} was not checked");
        }
    }

    #[tokio::test]
    async fn losing_the_launcher_still_kills_namespace_init_and_its_detached_children() {
        if !supported() {
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let marker = root.path().join("beat");
        let script = "/usr/bin/setsid /bin/sh -c 'while :; do printf . >> beat; /usr/bin/sleep 0.02; done' & wait";
        let (mut custody, mut command) =
            Custody::prepare_for(Path::new("/bin/sh"), vec!["-c".into(), script.into()], true)
                .unwrap();
        command
            .current_dir(root.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let mut child = custody.spawn(command).unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            while !marker.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("detached child did not start");
        // Kill only the outer launcher. A direct signal to the init here would
        // hide a broken --kill-child contract.
        child.inner_mut().start_kill().unwrap();
        child.inner_mut().wait().await.unwrap();
        let namespace = custody.namespace.as_ref().unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            while !namespace.gone() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the init survived its launcher");
        let before = fs::read(&marker).unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(before, fs::read(&marker).unwrap());
        assert!(custody.retire(&mut child).await);
    }
}
