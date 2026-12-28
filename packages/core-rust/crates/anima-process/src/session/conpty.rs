//! A ConPTY terminal whose program joins a Job Object before it runs. No
//! descendant can leave the job, so Stop ends the whole tree. The job also
//! closes with this process, which takes the tree down with the host.
use super::{AppExit, AppSessionConfig, Launched};
use crate::Containment;
use std::{
    fs::File,
    future::Future,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};
use win_custody::{anonymous_pipe, Job, JobLimits, Launch, PseudoConsole};

/// Bound on waiting for a stopped tree to be gone.
const STOP_LIMIT: Duration = Duration::from_secs(10);

pub(super) struct Terminal {
    /// None once the program has exited.
    console: Arc<Mutex<Option<PseudoConsole>>>,
    tree: Arc<Tree>,
}

struct Tree {
    job: Job,
    retired: Mutex<bool>,
}

impl Tree {
    // A natural exit can race Stop. Reuse only a confirmed cleanup.
    fn retire(&self) -> bool {
        let mut retired = self.retired.lock().unwrap_or_else(PoisonError::into_inner);
        if !*retired {
            *retired = self.job.retire(1, STOP_LIMIT).unwrap_or(false);
        }
        *retired
    }
}

pub(super) fn supports_contained_start() -> bool {
    Containment::JobObject.is_strong()
}

/// Every Windows session is contained, so `require_strong` changes nothing.
pub(super) fn launch(
    config: &AppSessionConfig,
    (cols, rows): (u16, u16),
    _require_strong: bool,
    revalidate: impl Fn() -> std::io::Result<()>,
) -> std::io::Result<Launched> {
    let program = find_program(&config.program, &config.env)?;
    let (console_input, writer) = anonymous_pipe()?;
    let (reader, console_output) = anonymous_pipe()?;
    let console = PseudoConsole::create(cols, rows, &console_input, &console_output)?;
    // The console keeps its own copies; reads end once it closes them.
    drop((console_input, console_output));
    // On an aborted launch, disconnect the pipes before ConPTY flushes on close.
    let (reader, writer) = (File::from(reader), File::from(writer));

    let job = Job::create(&JobLimits::new().kill_on_close(true))?;
    let mut launch = Launch::new(program);
    launch
        .args(&config.args)
        .current_dir(&config.cwd)
        .pseudo_console(&console)
        .env_clear();
    for (name, value) in config.terminal_env() {
        launch.env(name, value);
    }
    revalidate()?;
    let child = launch.spawn_suspended()?;
    job.assign(child.process())?;
    // A failed check drops the suspended child before it executes any code.
    revalidate()?;
    let child = child.resume()?;
    let tree = Arc::new(Tree {
        job,
        retired: Mutex::new(false),
    });
    let exiting = Arc::clone(&tree);
    let pid = child.pid().ok();
    let console = Arc::new(Mutex::new(Some(console)));
    let closing = Arc::clone(&console);
    Ok(Launched {
        reader: Box::new(reader),
        writer: Box::new(writer),
        pid,
        wait: Box::new(move || {
            let code = child.wait(None).and_then(|_| child.exit_code());
            // A finished session stays readable for several minutes. Its
            // detached children must not keep acting during that time.
            if !exiting.retire() {
                return AppExit::unknown();
            }
            match code {
                Ok(Some(code)) => AppExit { code, signal: None },
                Ok(None) | Err(_) => AppExit::unknown(),
            }
        }),
        // ConPTY keeps the output open until it is closed. Closing it flushes
        // the last screen, which the reader thread is draining. The lock is
        // released first, since the close can block on that drain.
        after_exit: Box::new(move || {
            let console = closing
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take();
            drop(console);
        }),
        terminal: Terminal { console, tree },
    })
}

impl Terminal {
    pub(super) fn containment(&self) -> Containment {
        Containment::JobObject
    }

    pub(super) fn resize(&self, cols: u16, rows: u16) -> std::io::Result<()> {
        match &*self.console.lock().unwrap_or_else(PoisonError::into_inner) {
            Some(console) => console.resize(cols, rows),
            None => Err(std::io::Error::new(
                std::io::ErrorKind::NotConnected,
                "the app has exited",
            )),
        }
    }

    pub(super) async fn stop(&self, exited: impl Future<Output = bool>) -> bool {
        let tree = Arc::clone(&self.tree);
        let retired = tokio::task::spawn_blocking(move || tree.retire()).await;
        matches!(retired, Ok(true))
            && tokio::time::timeout(STOP_LIMIT, exited)
                .await
                .unwrap_or(false)
    }

    pub(super) fn kill_now(&self) {
        let _ = self.tree.job.terminate(1);
    }
}

/// Resolves a bare program name on the `PATH` the program will get. The
/// working directory is not searched.
fn find_program(program: &Path, env: &[(String, String)]) -> std::io::Result<PathBuf> {
    if program.components().count() > 1 {
        return Ok(program.to_path_buf());
    }
    let path = env
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
        .map(|(_, value)| value.as_str())
        .unwrap_or_default();
    let mut file = program.to_path_buf();
    if file.extension().is_none() {
        file.set_extension("exe");
    }
    std::env::split_paths(path)
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(&file))
        .find(|candidate| candidate.is_file())
        .ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("{} is not on the app's PATH", program.display()),
            )
        })
}
