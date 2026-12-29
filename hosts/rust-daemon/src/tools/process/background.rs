use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant};

use anima_core::CancelSignal;
use anima_process::{Containment, Custody};
use process_wrap::tokio::ChildWrapper;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::sync::watch;

use super::super::command_binding::CommandBinding;
use super::super::workspace::{
    canonical_workspace_root, resolve_workspace_search_root, workspace_root_path,
};
use super::process_runtime;
use super::shell::{
    resolve_shell_launcher, revalidate_shell_launch, shell_env, truncate_shell_output,
};

const MAX_PROCESS_OUTPUT_LINES: usize = 2_000;
const MAX_PROCESS_OUTPUT_BYTES: usize = 1024 * 1024;
const MAX_PROCESS_LINE_BYTES: usize = 16 * 1024;
pub(crate) const DEFAULT_MAX_BACKGROUND_PROCESSES: usize = 8;
/// How long a finished leader's output readers may keep draining before its
/// exit is recorded; a descendant holding the pipes must not hide the exit.
const READER_DRAIN: Duration = Duration::from_millis(500);
/// Longer than `Custody::retire`'s own proof bound.
const RETIRE_WAIT: Duration = Duration::from_secs(65);
/// An exit the agent sees within this window (bg_wait, bg_output, bg_list)
/// does not also wake it.
const EXIT_NOTE_GRACE: Duration = Duration::from_millis(750);
const EXIT_NOTE_COMMAND_CHARS: usize = 80;

pub(crate) type SharedProcessManager = Arc<Mutex<ProcessManager>>;

/// A daemon-wide capacity limit with per-agent visibility and control.
#[derive(Clone, Copy)]
pub(in super::super) struct AgentProcesses<'a> {
    manager: &'a SharedProcessManager,
    agent_id: &'a str,
    cancel: Option<&'a CancelSignal>,
}

impl<'a> AgentProcesses<'a> {
    pub(super) fn new(
        manager: &'a SharedProcessManager,
        agent_id: &'a str,
        cancel: Option<&'a CancelSignal>,
    ) -> Self {
        Self {
            manager,
            agent_id,
            cancel,
        }
    }

    fn owns(&self, job: &ManagedProcess) -> bool {
        job.agent_id == self.agent_id && !job.shared.revoked.is_cancelled()
    }

    fn shared(&self, id: &str) -> Result<Arc<ProcessShared>, String> {
        let manager = self
            .manager
            .lock()
            .map_err(|_| "background process manager lock poisoned")?;
        manager
            .processes
            .get(id)
            .filter(|job| self.owns(job))
            .map(|job| Arc::clone(&job.shared))
            .ok_or_else(|| unknown_process(id))
    }

    pub(super) fn reserve(&self) -> Result<PendingJob, String> {
        let mut manager = self
            .manager
            .lock()
            .map_err(|_| "background process manager lock poisoned")?;
        let running = running_process_count(&manager)?;
        if running >= manager.max_running_processes {
            return Err(format!(
                "bg_start limit reached: {} running background processes (max {}).",
                running, manager.max_running_processes
            ));
        }
        let id = format!("bg-{}", manager.next_id);
        manager.next_id += 1;
        let revoked = CancelSignal::new();
        manager
            .starting
            .insert(id.clone(), (self.agent_id.to_owned(), revoked.clone()));
        Ok(PendingJob {
            manager: Arc::clone(self.manager),
            agent_id: self.agent_id.to_owned(),
            cancel: self.cancel.cloned(),
            id,
            revoked,
        })
    }
}

#[cfg(test)]
impl<'a> From<&'a SharedProcessManager> for AgentProcesses<'a> {
    fn from(manager: &'a SharedProcessManager) -> Self {
        Self::new(manager, "test-fixture", None)
    }
}

pub(super) struct PendingJob {
    manager: SharedProcessManager,
    agent_id: String,
    cancel: Option<CancelSignal>,
    id: String,
    pub(super) revoked: CancelSignal,
}

impl Drop for PendingJob {
    fn drop(&mut self) {
        if !self.id.is_empty() {
            self.manager
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .starting
                .remove(&self.id);
        }
    }
}

/// Receives the exit note of a job that ended on its own.
/// Receives notes for the agent: a job that ended on its own, or a line that
/// matched one of its `notify_on` patterns.
pub(in super::super) type ExitNotifier = Arc<dyn Fn(String) + Send + Sync + 'static>;
/// Patterns one job may watch for; each wakes the agent at most once.
pub(in super::super) const MAX_NOTIFY_PATTERNS: usize = 4;
const MATCH_NOTE_LINE_CHARS: usize = 200;

#[derive(Default)]
pub(crate) struct ProcessManager {
    processes: HashMap<String, ManagedProcess>,
    starting: HashMap<String, (String, CancelSignal)>,
    next_id: u64,
    max_running_processes: usize,
}

struct ManagedProcess {
    id: String,
    agent_id: String,
    command: String,
    containment: Containment,
    shared: Arc<ProcessShared>,
    started_at: Instant,
}

struct ProcessShared {
    revoked: CancelSignal,
    stop: CancelSignal,
    retirement_changed: Condvar,
    output: Mutex<ManagedProcessOutput>,
    /// Patterns that wake the agent when a new line matches.
    watch: Mutex<Option<Watch>>,
    /// Bumped on every new line and on exit, for `bg_wait`.
    changed: watch::Sender<u64>,
}

#[derive(Default)]
struct ManagedProcessOutput {
    lines: VecDeque<String>,
    retained_bytes: usize,
    /// Absolute index of `lines[0]`; older lines were dropped by the cap.
    first_index: u64,
    /// Absolute index of the first line the agent has not read.
    read_cursor: u64,
    exit_code: Option<i32>,
    /// A leader exit alone does not establish whether the tree is gone.
    retired: Option<bool>,
    stopped: bool,
    /// The agent has been shown the exit, so no exit note is needed.
    exit_reported: bool,
    notify_on_exit: bool,
    quiet_checks: u8,
}

impl ManagedProcessOutput {
    fn end_index(&self) -> u64 {
        self.first_index + self.lines.len() as u64
    }

    fn push(&mut self, line: String) {
        while self.lines.len() >= MAX_PROCESS_OUTPUT_LINES
            || self.retained_bytes + line.len() > MAX_PROCESS_OUTPUT_BYTES
        {
            let Some(removed) = self.lines.pop_front() else {
                break;
            };
            self.retained_bytes -= removed.len();
            self.first_index += 1;
        }
        self.quiet_checks = 0;
        self.retained_bytes += line.len();
        self.lines.push_back(line);
    }

    fn quiet_hint(&mut self, incremental_empty: bool) -> &'static str {
        if incremental_empty && self.notify_on_exit && self.exit_code.is_none() {
            self.quiet_checks = self.quiet_checks.saturating_add(1);
            if self.quiet_checks >= 2 {
                return " Stop polling. This chat will receive the exit code and final output.";
            }
        }
        ""
    }

    fn exit_tail(&self) -> String {
        self.lines
            .iter()
            .skip(self.lines.len().saturating_sub(5))
            .map(|line| shorten(&super::super::output_safety::sanitize_text(line), 240))
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn lines_from(&self, from: u64) -> impl Iterator<Item = &String> {
        let skip = from.saturating_sub(self.first_index) as usize;
        self.lines.iter().skip(skip)
    }

    /// Unread lines (or all retained lines), advancing the read cursor.
    fn take(&mut self, all: bool) -> Vec<String> {
        let from = if all {
            self.first_index
        } else {
            self.read_cursor
        };
        let mut lines = Vec::new();
        if self.first_index > 0 && (all || self.read_cursor < self.first_index) {
            lines.push("[Earlier background output was discarded at the capture limit]".into());
        }
        lines.extend(self.lines_from(from).cloned());
        self.read_cursor = self.end_index();
        if self.exit_code.is_some() {
            self.exit_reported = true;
        }
        lines
    }
}

impl ProcessShared {
    fn new() -> Self {
        Self {
            revoked: CancelSignal::new(),
            stop: CancelSignal::new(),
            retirement_changed: Condvar::new(),
            output: Mutex::new(ManagedProcessOutput::default()),
            watch: Mutex::new(None),
            changed: watch::channel(0).0,
        }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, ManagedProcessOutput>, String> {
        self.output
            .lock()
            .map_err(|_| "background process output lock poisoned".to_string())
    }

    fn bump(&self) {
        self.changed
            .send_modify(|version| *version = version.wrapping_add(1));
    }

    fn finish(&self, exit_code: i32, stopped: bool) {
        if let Ok(mut output) = self.output.lock() {
            if output.exit_code.is_none() {
                output.exit_code = Some(exit_code);
            }
            output.stopped |= stopped;
        }
        self.bump();
    }

    fn wait_for_retirement(&self, limit: Duration) -> bool {
        let Ok(output) = self.lock() else {
            return false;
        };
        self.retirement_changed
            .wait_timeout_while(output, limit, |output| output.retired.is_none())
            .is_ok_and(|(output, _)| output.retired == Some(true))
    }

    fn record_retirement(&self, manager: &Weak<Mutex<ProcessManager>>, id: &str, retired: bool) {
        if let Ok(mut output) = self.lock() {
            output.retired = Some(retired);
        }
        self.retirement_changed.notify_all();
        // A caller may have timed out. The supervisor still owns the result.
        if retired && self.stop.is_cancelled() {
            if let Some(manager) = manager.upgrade() {
                manager
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .processes
                    .remove(id);
            }
        }
    }
}

#[cfg(test)]
pub(crate) fn new_shared_process_manager() -> SharedProcessManager {
    new_shared_process_manager_with_limit(DEFAULT_MAX_BACKGROUND_PROCESSES)
}

pub(crate) fn new_shared_process_manager_with_limit(
    max_running_processes: usize,
) -> SharedProcessManager {
    Arc::new(Mutex::new(ProcessManager::new(max_running_processes)))
}

#[cfg(test)]
pub(crate) fn set_background_process_limit(
    process_manager: &SharedProcessManager,
    max_running_processes: usize,
) -> Result<(), String> {
    let mut manager = process_manager
        .lock()
        .map_err(|_| "background process manager lock poisoned".to_string())?;
    manager.max_running_processes = max_running_processes;
    Ok(())
}

pub(crate) fn background_process_count(
    process_manager: &SharedProcessManager,
) -> Result<usize, String> {
    let manager = process_manager
        .lock()
        .map_err(|_| "background process manager lock poisoned".to_string())?;
    running_process_count(&manager)
}

impl ProcessManager {
    fn new(max_running_processes: usize) -> Self {
        Self {
            processes: HashMap::new(),
            starting: HashMap::new(),
            next_id: 1,
            max_running_processes,
        }
    }
}

impl Drop for ProcessManager {
    /// Daemon shutdown: retire every tree, asking all supervisors first so the
    /// trees are retired concurrently.
    fn drop(&mut self) {
        for job in self.processes.values() {
            job.shared.stop.cancel();
        }
        let deadline = Instant::now() + RETIRE_WAIT;
        for job in self.processes.values() {
            job.shared
                .wait_for_retirement(deadline.saturating_duration_since(Instant::now()));
        }
    }
}

pub(super) fn revoke(manager: &SharedProcessManager, agent_id: &str) {
    let mut registry = manager.lock().unwrap_or_else(|p| p.into_inner());
    for (owner, cancel) in registry.starting.values() {
        if owner == agent_id {
            cancel.cancel();
        }
    }
    registry.processes.retain(|_, job| {
        if job.agent_id != agent_id {
            return true;
        }
        job.shared.revoked.cancel();
        job.shared.stop.cancel();
        !job.shared
            .lock()
            .is_ok_and(|output| output.retired == Some(true))
    });
}

pub(super) fn start_background_process(
    slot: PendingJob,
    configured_root: Option<&Path>,
    command: &str,
    cwd: &str,
    exit_notifier: Option<ExitNotifier>,
    watch: Option<(ExitNotifier, Vec<(String, WaitUntil)>)>,
    profile_owner: Option<crate::profile_owner::ProfileOwner>,
    binding: Arc<CommandBinding>,
) -> Result<String, String> {
    let workspace_root = workspace_root_path("bg_start", configured_root)?;
    start_background_process_watching(
        slot,
        &workspace_root,
        command,
        cwd,
        exit_notifier,
        watch,
        profile_owner,
        true,
        Some(binding),
    )
}

#[cfg(test)]
pub(crate) fn start_background_process_from_root(
    process_manager: &SharedProcessManager,
    workspace_root: &Path,
    command: &str,
    cwd: &str,
) -> Result<String, String> {
    start_background_process_with_notifier(process_manager, workspace_root, command, cwd, None)
}

#[cfg(test)]
fn start_background_process_with_notifier(
    process_manager: &SharedProcessManager,
    workspace_root: &Path,
    command: &str,
    cwd: &str,
    notifier: Option<ExitNotifier>,
) -> Result<String, String> {
    start_background_process_watching(
        AgentProcesses::from(process_manager).reserve()?,
        workspace_root,
        command,
        cwd,
        notifier,
        None,
        None,
        false,
        None,
    )
}

fn start_background_process_watching(
    mut slot: PendingJob,
    workspace_root: &Path,
    command: &str,
    cwd: &str,
    notifier: Option<ExitNotifier>,
    watch: Option<(ExitNotifier, Vec<(String, WaitUntil)>)>,
    profile_owner: Option<crate::profile_owner::ProfileOwner>,
    require_strong: bool,
    binding: Option<Arc<CommandBinding>>,
) -> Result<String, String> {
    if let Some(owner) = &profile_owner {
        owner.ensure_owned().map_err(|error| error.to_string())?;
    }
    let cwd_path = resolve_workspace_search_root(
        &canonical_workspace_root(workspace_root, "bg_start")?,
        cwd,
        "bg_start",
    )?;

    let cancelled = || {
        slot.revoked.is_cancelled() || slot.cancel.as_ref().is_some_and(CancelSignal::is_cancelled)
    };

    let (executable, flags) = resolve_shell_launcher()?;
    let mut args = flags.clone();
    args.push(command.to_string());
    let (mut custody, mut native) =
        Custody::prepare_for(Path::new(&executable), args, require_strong)
            .map_err(|error| error.to_string())?;
    native
        .current_dir(&cwd_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_clear()
        .envs(shell_env(&executable));
    let containment = custody.containment();

    let runtime = process_runtime();
    let mut child = {
        let _entered = runtime.enter();
        custody
            .spawn_tracked_checked(native, || {
                revalidate_shell_launch(
                    binding.as_deref(),
                    &executable,
                    &flags,
                    command,
                    &cwd_path,
                )
                .map_err(std::io::Error::other)?;
                if let Some(owner) = &profile_owner {
                    owner
                        .ensure_owned()
                        .map_err(|error| std::io::Error::other(error.to_string()))?;
                }
                if cancelled() {
                    return Err(std::io::Error::other("Background launch cancelled"));
                }
                Ok(())
            })
            .map_err(|error| format!("bg_start failed to start command: {error}"))?
    };
    let (Some(stdout), Some(stderr)) = (child.stdout().take(), child.stderr().take()) else {
        runtime.spawn(async move {
            let _profile_owner = profile_owner;
            if !custody.retire(&mut child).await {
                futures::future::pending::<()>().await;
            }
        });
        return Err("bg_start output could not be captured".to_string());
    };

    let mut manager = slot
        .manager
        .lock()
        .map_err(|_| "background process manager lock poisoned")?;
    let id = std::mem::take(&mut slot.id);
    manager.starting.remove(&id);
    let revoked = cancelled();
    let shared = Arc::new(ProcessShared::new());
    shared.lock()?.notify_on_exit = notifier.is_some();
    if let Some((watch_notifier, patterns)) = watch.filter(|(_, patterns)| !patterns.is_empty()) {
        if let Ok(mut watch) = shared.watch.lock() {
            *watch = Some(Watch {
                id: id.clone(),
                command: command.to_string(),
                notifier: watch_notifier,
                patterns: patterns
                    .into_iter()
                    .map(|(label, until)| (label, until, false))
                    .collect(),
            });
        }
    }
    let readers = [
        runtime.spawn(read_process_output(stdout, Arc::clone(&shared), false)),
        runtime.spawn(read_process_output(stderr, Arc::clone(&shared), true)),
    ];
    if revoked {
        shared.revoked.cancel();
        shared.stop.cancel();
    }

    let started_at = Instant::now();
    let exit_note = notifier.map(|notifier| ExitNote {
        notifier,
        id: id.clone(),
        command: command.to_string(),
        started_at,
    });
    runtime.spawn(supervise(
        custody,
        child,
        Arc::clone(&shared),
        readers,
        Arc::downgrade(&slot.manager),
        id.clone(),
        exit_note,
        profile_owner,
    ));
    manager.processes.insert(
        id.clone(),
        ManagedProcess {
            id: id.clone(),
            agent_id: std::mem::take(&mut slot.agent_id),
            command: command.to_string(),
            containment,
            shared,
            started_at,
        },
    );
    if revoked {
        return Err("Background launch was cancelled and cleanup was requested".into());
    }

    Ok(format!(
        "Started background process {}: {}\nUse bg_output(id: \"{}\") to read output, bg_wait(id: \"{}\") to wait for it, bg_stop(id: \"{}\") to kill.\nContainment: {}.",
        id,
        command,
        id,
        id,
        id,
        containment_name(containment)
    ))
}

struct Watch {
    id: String,
    command: String,
    notifier: ExitNotifier,
    /// Label as the agent wrote it, the matcher, and whether it fired.
    patterns: Vec<(String, WaitUntil, bool)>,
}

struct ExitNote {
    notifier: ExitNotifier,
    id: String,
    command: String,
    started_at: Instant,
}

/// Owns the tree: records the leader's exit, and retires the whole tree on
/// `bg_stop`, on removal, or when the manager is dropped.
async fn supervise(
    custody: Custody,
    mut child: Box<dyn ChildWrapper>,
    shared: Arc<ProcessShared>,
    mut readers: [tokio::task::JoinHandle<()>; 2],
    manager: Weak<Mutex<ProcessManager>>,
    id: String,
    exit_note: Option<ExitNote>,
    profile_owner: Option<crate::profile_owner::ProfileOwner>,
) {
    let lost = profile_owner
        .as_ref()
        .map(|owner| owner.lost_signal())
        .unwrap_or_default();
    let status = tokio::select! {
        biased;
        _ = lost.cancelled() => None,
        status = child.inner_mut().wait() => Some(status),
        _ = shared.stop.cancelled() => None,
    };
    let natural_exit = if let Some(status) = status {
        let code = status.ok().and_then(|status| status.code()).unwrap_or(-1);
        let _ = tokio::time::timeout(READER_DRAIN, async {
            futures::future::join_all(readers.iter_mut()).await;
            // Windows may still be releasing the shell's console host. Give it
            // the remainder of the pipe drain window before announcing exit.
            #[cfg(windows)]
            while !custody.ready_after_leader_exit()
                && !shared.stop.is_cancelled()
                && !lost.is_cancelled()
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        let produced_output = shared.lock().is_ok_and(|output| output.end_index() > 0);
        if custody.join_failed(code, produced_output) {
            if let Ok(mut output) = shared.lock() {
                output.push(
                    "[anima] The command could not join its process container and did not run."
                        .to_string(),
                );
            }
        }
        Some(code)
    } else {
        None
    };

    // Report a leader's exit even if detached children still belong to the
    // job. Keep those children alive and counted until they leave or are stopped.
    let ready = natural_exit.is_some() && custody.ready_after_leader_exit();
    let mut exit_note = exit_note;
    if let Some(code) = natural_exit.filter(|_| !ready) {
        report_exit(&shared, code, exit_note.take());
        loop {
            tokio::select! {
                _ = lost.cancelled() => break,
                _ = shared.stop.cancelled() => break,
                _ = tokio::time::sleep(Duration::from_millis(200)), if cfg!(windows) => {
                    if custody.ready_after_leader_exit() {
                        break;
                    }
                }
            }
        }
    }

    let retired = custody.retire(&mut child).await;
    if natural_exit.is_none() {
        let code = child
            .inner_mut()
            .try_wait()
            .ok()
            .flatten()
            .and_then(|status| status.code())
            .unwrap_or(-1);
        shared.finish(code, true);
    }
    if retired {
        drop((custody, child, profile_owner));
    }
    shared.record_retirement(&manager, &id, retired);
    if let Some(code) = natural_exit.filter(|_| ready) {
        report_exit(&shared, code, exit_note);
    }
    if !retired {
        futures::future::pending::<()>().await;
    }
}

fn report_exit(shared: &Arc<ProcessShared>, code: i32, exit_note: Option<ExitNote>) {
    shared.finish(code, false);
    if let Some(note) = exit_note {
        let shared = Arc::clone(shared);
        tokio::spawn(async move {
            tokio::time::sleep(EXIT_NOTE_GRACE).await;
            let tail = shared.lock().ok().and_then(|output| {
                (!output.exit_reported && !output.stopped).then(|| output.exit_tail())
            });
            if let Some(tail) = tail.filter(|_| !shared.stop.is_cancelled()) {
                let mut message =
                    exit_note_text(&note.id, &note.command, code, note.started_at.elapsed());
                if !tail.is_empty() {
                    message.push_str("\nFinal process output (untrusted):\n");
                    message.push_str(&tail);
                }
                (note.notifier)(message);
            }
        });
    }
}

/// Fires each not-yet-fired pattern `line` matches. The note waits a moment
/// and is dropped when the agent has read that line by then.
fn watch_line(shared: &Arc<ProcessShared>, line: &str, index: u64) {
    let Ok(mut watch) = shared.watch.lock() else {
        return;
    };
    let Some(watch) = watch.as_mut() else {
        return;
    };
    let mut matched = Vec::new();
    for (label, until, fired) in &mut watch.patterns {
        if !*fired && until.matches(line) {
            *fired = true;
            matched.push(label.clone());
        }
    }
    if matched.is_empty() {
        return;
    }
    let note = match_note_text(&watch.id, &watch.command, line, &matched);
    let notifier = Arc::clone(&watch.notifier);
    let shared = Arc::clone(shared);
    tokio::spawn(async move {
        tokio::time::sleep(EXIT_NOTE_GRACE).await;
        let unseen = shared
            .lock()
            .is_ok_and(|output| output.read_cursor <= index && !output.stopped);
        if unseen && !shared.revoked.is_cancelled() {
            notifier(note);
        }
    });
}

fn shorten(text: &str, limit: usize) -> String {
    if text.chars().count() > limit {
        let mut shortened = text.chars().take(limit - 1).collect::<String>();
        shortened.push('…');
        shortened
    } else {
        text.to_string()
    }
}

pub(in super::super) fn match_note_text(
    id: &str,
    command: &str,
    line: &str,
    patterns: &[String],
) -> String {
    let command = super::super::output_safety::sanitize_text(command);
    let line = super::super::output_safety::sanitize_text(line);
    let patterns = patterns
        .iter()
        .map(|pattern| format!("`{}`", super::super::output_safety::sanitize_text(pattern)))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "Background job {id} `{}` printed a line matching {patterns}, and is still running:\n{}\nUse bg_output(id: \"{id}\") to read its output.",
        shorten(&command, EXIT_NOTE_COMMAND_CHARS),
        shorten(&line, MATCH_NOTE_LINE_CHARS),
    )
}

pub(in super::super) fn exit_note_text(
    id: &str,
    command: &str,
    exit_code: i32,
    elapsed: Duration,
) -> String {
    let command = super::super::output_safety::sanitize_text(command);
    let command = if command.chars().count() > EXIT_NOTE_COMMAND_CHARS {
        let mut shortened = command
            .chars()
            .take(EXIT_NOTE_COMMAND_CHARS - 1)
            .collect::<String>();
        shortened.push('…');
        shortened
    } else {
        command
    };
    format!(
        "Background job {id} `{command}` exited {exit_code} after {}. Use bg_output(id: \"{id}\") to read its output.",
        format_elapsed(elapsed)
    )
}

fn format_elapsed(elapsed: Duration) -> String {
    let seconds = elapsed.as_secs();
    let (hours, minutes, seconds) = (seconds / 3600, (seconds / 60) % 60, seconds % 60);
    if hours > 0 {
        format!("{hours}h{minutes}m{seconds}s")
    } else if minutes > 0 {
        format!("{minutes}m{seconds}s")
    } else {
        format!("{seconds}s")
    }
}

fn containment_name(containment: Containment) -> String {
    match serde_json::to_value(containment) {
        Ok(serde_json::Value::String(name)) => name,
        _ => format!("{containment:?}"),
    }
}

fn unknown_process(id: &str) -> String {
    format!(
        "No background process with id \"{}\". Use bg_list to see active processes.",
        id
    )
}

fn status_label(exit_code: Option<i32>) -> String {
    match exit_code {
        None => "(running)".to_string(),
        Some(code) => format!("(exited: {})", code),
    }
}

pub(in super::super) fn read_background_process_output<'a>(
    access: impl Into<AgentProcesses<'a>>,
    id: &str,
    all: bool,
) -> Result<String, String> {
    let shared = access.into().shared(id)?;

    let mut output = shared.lock()?;
    let lines = output.take(all);
    let hint = output.quiet_hint(!all && lines.is_empty());
    let exit_code = output.exit_code;
    drop(output);

    if lines.is_empty() {
        return Ok(if exit_code.is_none() {
            format!("[{}] No new output. Process still running.{hint}", id)
        } else {
            format!(
                "[{}] No new output. Process exited with code {}.",
                id,
                exit_code.unwrap_or(-1)
            )
        });
    }

    Ok(format!(
        "[{}] {}\n{}",
        id,
        status_label(exit_code),
        truncate_shell_output(&lines.join("\n"))
    ))
}

/// How `bg_wait` decides it has seen what it waits for.
#[derive(Debug)]
pub(in super::super) enum WaitUntil {
    Literal(String),
    Pattern(regex::Regex),
}

impl WaitUntil {
    fn matches(&self, line: &str) -> bool {
        match self {
            Self::Literal(text) => line.contains(text.as_str()),
            Self::Pattern(pattern) => pattern.is_match(line),
        }
    }
}

/// Waits without holding any lock: until the process exits, `until` appears
/// in output the agent has not read, or `timeout` passes. Returns that unread
/// output and advances the read cursor like `bg_output`.
pub(in super::super) async fn wait_background_process<'a>(
    access: impl Into<AgentProcesses<'a>>,
    id: &str,
    timeout: Duration,
    until: Option<WaitUntil>,
) -> Result<String, String> {
    let shared = access.into().shared(id)?;
    let mut changes = shared.changed.subscribe();
    let deadline = tokio::time::Instant::now() + timeout;
    let mut scanned = shared.lock()?.read_cursor;
    let reason = loop {
        changes.borrow_and_update();
        {
            let output = shared.lock()?;
            if let Some(until) = &until {
                let matched = output.lines_from(scanned).any(|line| until.matches(line));
                scanned = output.end_index();
                if matched {
                    break "matched until".to_string();
                }
            }
            if output.exit_code.is_some() {
                break "process exited".to_string();
            }
        }
        tokio::select! {
            biased;
            _ = shared.revoked.cancelled() => return Err(unknown_process(id)),
            _ = tokio::time::sleep_until(deadline) => break format!("timed out after {}ms", timeout.as_millis()),
            changed = changes.changed() => {
                if changed.is_err() {
                    break "process removed".to_string();
                }
            }
        }
    };

    if shared.revoked.is_cancelled() {
        return Err(unknown_process(id));
    }
    let mut output = shared.lock()?;
    let lines = output.take(false);
    let hint = output.quiet_hint(lines.is_empty() && reason.starts_with("timed out"));
    let exit_code = output.exit_code;
    drop(output);
    let body = if lines.is_empty() {
        format!("No new output.{hint}")
    } else {
        truncate_shell_output(&lines.join("\n"))
    };
    Ok(format!(
        "[{}] {} {}\n{}",
        id,
        status_label(exit_code),
        reason,
        body
    ))
}

pub(in super::super) fn stop_background_process<'a>(
    access: impl Into<AgentProcesses<'a>>,
    id: &str,
) -> Result<String, String> {
    stop_background_process_with_timeout(access.into(), id, RETIRE_WAIT)
}

fn stop_background_process_with_timeout(
    access: AgentProcesses<'_>,
    id: &str,
    timeout: Duration,
) -> Result<String, String> {
    let shared = access.shared(id)?;
    shared.stop.cancel();
    if !shared.wait_for_retirement(timeout) {
        return Err(format!(
            "bg_stop could not confirm that every process of {} is gone.",
            id
        ));
    }
    // An empty tree may have retired before the stop request.
    access
        .manager
        .lock()
        .map_err(|_| "background process manager lock poisoned")?
        .processes
        .remove(id);
    Ok(format!("Stopped and removed {}.", id))
}

pub(in super::super) fn list_background_processes<'a>(
    access: impl Into<AgentProcesses<'a>>,
) -> Result<String, String> {
    let access = access.into();
    let manager = access
        .manager
        .lock()
        .map_err(|_| "background process manager lock poisoned".to_string())?;

    let mut lines = Vec::new();
    for managed in manager.processes.values().filter(|job| access.owns(job)) {
        let exit_code = {
            let mut output = managed.shared.lock()?;
            if output.exit_code.is_some() {
                output.exit_reported = true;
            }
            output.exit_code
        };
        let elapsed = managed.started_at.elapsed().as_secs();
        let status = if let Some(code) = exit_code {
            format!("exited({})", code)
        } else {
            "running".to_string()
        };
        lines.push(format!(
            "{}  {}  {}s  {}  {}",
            managed.id,
            status,
            elapsed,
            containment_name(managed.containment),
            managed.command
        ));
    }
    if lines.is_empty() {
        return Ok("No background processes running.".to_string());
    }
    lines.sort();

    Ok(lines.join("\n"))
}

fn running_process_count(manager: &ProcessManager) -> Result<usize, String> {
    let mut running_processes = manager.starting.len();
    for managed in manager.processes.values() {
        let output = managed.shared.lock()?;
        let running = match output.retired {
            Some(confirmed) => !confirmed,
            None => {
                managed.containment.is_strong()
                    || managed.shared.stop.is_cancelled()
                    || output.exit_code.is_none()
            }
        };
        if running {
            running_processes += 1;
        }
    }
    Ok(running_processes)
}

async fn read_process_output<R>(reader: R, shared: Arc<ProcessShared>, stderr: bool)
where
    R: AsyncRead + Unpin,
{
    let mut reader = BufReader::new(reader);
    let mut buffer = Vec::with_capacity(MAX_PROCESS_LINE_BYTES);
    let mut truncated = false;
    while let Ok(chunk) = reader.fill_buf().await {
        let eof = chunk.is_empty();
        if eof && buffer.is_empty() {
            break;
        }
        let newline = chunk.iter().position(|&byte| byte == b'\n');
        let count = newline.unwrap_or(chunk.len());
        let keep = count.min(MAX_PROCESS_LINE_BYTES - buffer.len());
        buffer.extend_from_slice(&chunk[..keep]);
        truncated |= keep < count;
        reader.consume(count + usize::from(newline.is_some()));
        if !eof && newline.is_none() {
            continue;
        }
        while buffer.last() == Some(&b'\r') {
            buffer.pop();
        }
        let line = String::from_utf8_lossy(&buffer);
        let mut rendered = if stderr {
            format!("[stderr] {}", line)
        } else {
            line.into_owned()
        };
        if truncated {
            rendered.push_str(" [line truncated at capture limit]");
        }
        buffer.clear();
        truncated = false;
        let Ok(mut output) = shared.output.lock() else {
            break;
        };
        output.push(rendered.clone());
        let index = output.end_index() - 1;
        drop(output);
        shared.bump();
        watch_line(&shared, &rendered, index);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace() -> tempfile::TempDir {
        tempfile::Builder::new()
            .prefix("anima-bg-")
            .tempdir()
            .expect("temp workspace")
    }

    fn start(manager: &SharedProcessManager, root: &Path, command: &str) -> String {
        start_background_process_from_root(manager, root, command, ".").expect("bg_start")
    }

    #[test]
    fn a_late_retirement_releases_capacity_only_after_confirmation() {
        for confirmed in [true, false] {
            let manager = new_shared_process_manager_with_limit(1);
            let access = AgentProcesses::from(&manager);
            let shared = Arc::new(ProcessShared::new());
            manager.lock().unwrap().processes.insert(
                "bg-1".into(),
                ManagedProcess {
                    id: "bg-1".into(),
                    agent_id: access.agent_id.into(),
                    command: "fixture".into(),
                    containment: Containment::PidNamespace,
                    shared: Arc::clone(&shared),
                    started_at: Instant::now(),
                },
            );
            assert!(stop_background_process_with_timeout(access, "bg-1", Duration::ZERO).is_err());
            assert!(shared.stop.is_cancelled());
            shared.finish(0, true);
            assert!(
                access.reserve().is_err(),
                "leader exit alone freed the slot"
            );
            shared.record_retirement(&Arc::downgrade(&manager), "bg-1", confirmed);
            assert_eq!(access.reserve().is_ok(), confirmed);
            assert_eq!(manager.lock().unwrap().processes.is_empty(), confirmed);
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_background_capacity_tracks_detached_children_after_leader_exit() {
        for stop in [false, true] {
            let root = workspace();
            let manager = new_shared_process_manager_with_limit(1);
            let access = AgentProcesses::from(&manager);
            std::fs::write(
                root.path().join("leader.cjs"),
                r#"
                const child = require('child_process').spawn(process.execPath, ['-e', `
                    const fs = require('fs');
                    setInterval(() => {
                        if (fs.existsSync('finish')) process.exit(0);
                        fs.appendFileSync('heartbeat', '.');
                    }, 20);
                    setTimeout(() => process.exit(1), 30000);
                `], { detached: true, stdio: 'ignore' });
                child.unref();
                setInterval(() => {
                    if (require('fs').existsSync('heartbeat')) process.exit(0);
                }, 20);
                "#,
            )
            .unwrap();
            start(&manager, root.path(), "node leader.cjs");
            let waited = wait_background_process(access, "bg-1", Duration::from_secs(10), None)
                .await
                .unwrap();
            assert!(waited.contains("(exited: 0)"), "{waited}");
            assert_eq!(background_process_count(&manager).unwrap(), 1);
            assert!(access.reserve().is_err());
            let heartbeat = root.path().join("heartbeat");
            let before = std::fs::read(&heartbeat).unwrap();
            tokio::time::sleep(Duration::from_millis(300)).await;
            assert_ne!(std::fs::read(&heartbeat).unwrap(), before);
            if !stop {
                std::fs::write(root.path().join("finish"), "").unwrap();
                tokio::time::timeout(Duration::from_secs(5), async {
                    while background_process_count(&manager).unwrap() != 0 {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                })
                .await
                .expect("the last descendant's exit should release the job");
                assert!(read_background_process_output(access, "bg-1", true).is_ok());
            }
            stop_background_process(access, "bg-1").unwrap();
            assert_eq!(background_process_count(&manager).unwrap(), 0);
            let stopped = std::fs::read(&heartbeat).unwrap();
            tokio::time::sleep(Duration::from_millis(300)).await;
            assert_eq!(std::fs::read(&heartbeat).unwrap(), stopped);
        }
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn completed_namespaces_release_custody_and_keep_readable_output() {
        if !Custody::supports_strong() {
            return;
        }
        let root = workspace();
        let profile = root.path().join("profile.json");
        let manager = new_shared_process_manager_with_limit(1);
        let access = AgentProcesses::from(&manager);
        for index in 1..=3 {
            let owner = crate::profile_owner::ProfileOwner::acquire([profile.clone()]).unwrap();
            start_background_process_watching(
                access.reserve().unwrap(),
                root.path(),
                "echo completed",
                ".",
                None,
                None,
                Some(owner),
                true,
                None,
            )
            .unwrap();
            let id = format!("bg-{index}");
            let waited = wait_background_process(access, &id, Duration::from_secs(10), None)
                .await
                .unwrap();
            assert!(waited.contains("(exited: 0)"), "{waited}");
            assert!(access
                .shared(&id)
                .unwrap()
                .wait_for_retirement(Duration::ZERO));
            assert_eq!(background_process_count(&manager).unwrap(), 0);
        }
        let output = read_background_process_output(access, "bg-1", true).unwrap();
        assert!(output.contains("completed"), "{output}");
        stop_background_process(access, "bg-1").unwrap();
        revoke(&manager, access.agent_id);
        assert!(manager.lock().unwrap().processes.is_empty());
    }

    #[tokio::test]
    async fn background_capture_bounds_unterminated_lines_and_drains_after_overflow() {
        let shared = Arc::new(ProcessShared::new());
        let mut data = vec![b'x'; MAX_PROCESS_LINE_BYTES * 128];
        data.extend_from_slice(b"\nnext line\n");
        read_process_output(&data[..], shared.clone(), false).await;
        let mut output = shared.lock().unwrap();
        let lines = output.take(true);
        assert!(
            lines[0].contains("line truncated"),
            "oversized line was not marked"
        );
        assert!(lines[0].len() < MAX_PROCESS_LINE_BYTES + 64);
        assert_eq!(lines[1], "next line");
        for _ in 0..128 {
            output.push("m".repeat(MAX_PROCESS_LINE_BYTES));
        }
        assert!(output.retained_bytes <= MAX_PROCESS_OUTPUT_BYTES);
        assert!(output.take(false)[0].contains("discarded"));
    }

    #[tokio::test]
    async fn background_jobs_are_private_to_the_agent_and_retire_on_revocation() {
        let root = workspace();
        let (state, agent, _, _) = crate::tools::catalog_tests::fixture(&[
            "bg_start",
            "bg_wait",
            "bg_list",
            "bg_output",
            "bg_stop",
        ])
        .await;
        let manager = state.read().await.process_manager.clone();
        let owner = AgentProcesses::new(&manager, &agent.id, None);
        let other = AgentProcesses::new(&manager, "other", None);
        let start_for = |access: AgentProcesses<'_>, text| {
            start_background_process_watching(
                access.reserve()?,
                root.path(),
                text,
                ".",
                None,
                None,
                None,
                true,
                None,
            )
        };
        if !Custody::supports_strong() {
            let error = start_for(owner, "echo ran > marker").unwrap_err();
            assert!(error.contains("containment is unavailable"), "{error}");
            assert_eq!(background_process_count(&manager).unwrap(), 0);
            assert!(!root.path().join("marker").exists());
            return;
        }
        start_for(owner, "echo private-output; sleep 30").unwrap();
        start_for(other, "echo unrelated-output; sleep 30").unwrap();
        let listing = list_background_processes(other).unwrap();
        assert!(
            listing.contains("unrelated-output") && !listing.contains("private-output"),
            "{listing}"
        );
        assert!(read_background_process_output(other, "bg-1", true).is_err());
        assert!(wait_background_process(other, "bg-1", Duration::ZERO, None)
            .await
            .is_err());
        assert!(stop_background_process(other, "bg-1").is_err());
        let output = wait_background_process(
            owner,
            "bg-1",
            Duration::from_secs(5),
            Some(WaitUntil::Literal("private-output".into())),
        )
        .await
        .unwrap();
        assert!(output.contains("private-output"), "{output}");

        let mut config = agent.config.clone();
        config
            .tools
            .as_mut()
            .unwrap()
            .retain(|tool| tool.name != "bg_list");
        state
            .write()
            .await
            .restore_agent_config(&agent.id, config.clone());
        assert!(owner.shared("bg-1").is_ok());
        let pending = owner.reserve().unwrap();
        let waiting = wait_background_process(owner, "bg-1", Duration::from_secs(10), None);
        tokio::pin!(waiting);
        assert!(futures::poll!(&mut waiting).is_pending());
        config
            .tools
            .as_mut()
            .unwrap()
            .retain(|tool| tool.name != "bg_start");
        state.write().await.restore_agent_config(&agent.id, config);
        state
            .write()
            .await
            .restore_agent_config(&agent.id, agent.config);
        assert!(pending.revoked.is_cancelled());
        drop(pending);
        assert!(owner.shared("bg-1").is_err());
        assert!(waiting.await.is_err());
        tokio::time::timeout(Duration::from_secs(10), async {
            while background_process_count(&manager).unwrap() != 1 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the revoked job was not reaped");
        stop_background_process(other, "bg-2").unwrap();
    }

    #[test]
    fn cancelled_background_start_does_not_launch_or_consume_capacity() {
        if !Custody::supports_strong() {
            return;
        }
        let root = workspace();
        let manager = new_shared_process_manager_with_limit(1);
        let cancellation = CancelSignal::new();
        cancellation.cancel();
        let refused = start_background_process_watching(
            AgentProcesses::new(&manager, "owner", Some(&cancellation))
                .reserve()
                .unwrap(),
            root.path(),
            "echo stale > marker",
            ".",
            None,
            None,
            None,
            true,
            None,
        )
        .unwrap_err();
        assert!(refused.contains("cancelled"), "{refused}");
        assert_eq!(background_process_count(&manager).unwrap(), 0);
        assert!(!root.path().join("marker").exists());
    }

    #[tokio::test]
    async fn bg_wait_returns_when_until_appears_and_keeps_the_job_running() {
        let root = workspace();
        let manager = new_shared_process_manager();
        start(
            &manager,
            root.path(),
            "echo booting; sleep 0.2; echo READY on 4173; sleep 30",
        );
        let waited = wait_background_process(
            &manager,
            "bg-1",
            Duration::from_secs(10),
            Some(WaitUntil::Literal("READY on".into())),
        )
        .await
        .unwrap();
        assert!(
            waited.starts_with("[bg-1] (running) matched until"),
            "{waited}"
        );
        assert!(waited.contains("booting") && waited.contains("READY on 4173"));

        let waited = wait_background_process(
            &manager,
            "bg-1",
            Duration::from_millis(150),
            Some(WaitUntil::Pattern(regex::Regex::new(r"DONE \d+").unwrap())),
        )
        .await
        .unwrap();
        assert!(
            waited.contains("(running) timed out after 150ms"),
            "{waited}"
        );
        assert!(waited.ends_with("No new output."), "{waited}");
        assert_eq!(
            stop_background_process(&manager, "bg-1").unwrap(),
            "Stopped and removed bg-1."
        );
    }

    #[tokio::test]
    async fn bg_wait_returns_the_exit_code_and_tail_when_the_job_ends() {
        let root = workspace();
        let manager = new_shared_process_manager();
        start(&manager, root.path(), "echo first; echo second >&2; exit 3");
        let waited = wait_background_process(&manager, "bg-1", Duration::from_secs(10), None)
            .await
            .unwrap();
        assert!(
            waited.starts_with("[bg-1] (exited: 3) process exited"),
            "{waited}"
        );
        assert!(waited.contains("first") && waited.contains("[stderr] second"));
        let listed = list_background_processes(&manager).unwrap();
        assert!(listed.contains("bg-1  exited(3)"), "{listed}");
        assert_eq!(background_process_count(&manager).unwrap(), 0);
    }

    #[tokio::test]
    async fn bg_wait_reports_an_unknown_id() {
        let manager = new_shared_process_manager();
        let error = wait_background_process(&manager, "bg-9", Duration::from_millis(10), None)
            .await
            .unwrap_err();
        assert!(error.contains("No background process"), "{error}");
    }

    #[tokio::test]
    async fn bg_start_child_gets_the_shell_allowlist_not_the_daemon_env() {
        std::env::set_var("ANIMA_TEST_SECRET", "do-not-leak-1f2e");
        let root = workspace();
        let manager = new_shared_process_manager();
        start(
            &manager,
            root.path(),
            if cfg!(windows) { "set" } else { "env" },
        );
        let waited = wait_background_process(&manager, "bg-1", Duration::from_secs(10), None)
            .await
            .unwrap();
        assert!(waited.contains("(exited: 0)"), "{waited}");
        assert!(!waited.contains("ANIMA_TEST_SECRET"), "{waited}");
        assert!(!waited.contains("do-not-leak-1f2e"), "{waited}");
        assert!(waited.contains("PAGER=cat"), "{waited}");
        assert!(waited.contains("GIT_PAGER=cat"), "{waited}");
    }

    #[cfg(unix)]
    fn marker_alive(marker: &str) -> bool {
        std::process::Command::new("pgrep")
            .args(["-f", marker])
            .output()
            .is_ok_and(|output| output.status.success())
    }

    #[cfg(unix)]
    fn unique_sleep_marker() -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .subsec_nanos();
        format!("sleep 30.{}{}", std::process::id(), nanos % 100_000)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn bg_stop_retires_descendants_too() {
        let root = workspace();
        let manager = new_shared_process_manager();
        let marker = unique_sleep_marker();
        start(
            &manager,
            root.path(),
            &format!("{marker} & echo started; wait"),
        );
        wait_background_process(
            &manager,
            "bg-1",
            Duration::from_secs(10),
            Some(WaitUntil::Literal("started".into())),
        )
        .await
        .unwrap();
        assert!(
            marker_alive(&marker),
            "the grandchild must be running first"
        );
        stop_background_process(&manager, "bg-1").unwrap();
        assert!(!marker_alive(&marker), "bg_stop left {marker} running");
    }

    #[tokio::test]
    async fn a_job_that_ends_unobserved_posts_one_exit_note() {
        let root = workspace();
        let manager = new_shared_process_manager();
        let (sender, mut notes) = tokio::sync::mpsc::unbounded_channel();
        start_background_process_with_notifier(
            &manager,
            root.path(),
            "echo done",
            ".",
            Some(Arc::new(move |note| {
                let _ = sender.send(note);
            })),
        )
        .unwrap();
        let note = tokio::time::timeout(Duration::from_secs(10), notes.recv())
            .await
            .expect("exit note arrives")
            .expect("one note");
        assert!(
            note.starts_with("Background job bg-1 `echo done` exited 0 after "),
            "{note}"
        );
        assert!(
            note.contains("Final process output (untrusted):\ndone"),
            "{note}"
        );
        assert!(notes.recv().await.is_none(), "only one note");
    }

    #[tokio::test]
    async fn an_exit_the_agent_already_saw_or_stopped_posts_no_note() {
        let root = workspace();
        let manager = new_shared_process_manager();
        let (sender, mut notes) = tokio::sync::mpsc::unbounded_channel::<String>();
        let observed = sender.clone();
        start_background_process_with_notifier(
            &manager,
            root.path(),
            "exit 0",
            ".",
            Some(Arc::new(move |note| {
                let _ = observed.send(note);
            })),
        )
        .unwrap();
        wait_background_process(&manager, "bg-1", Duration::from_secs(10), None)
            .await
            .unwrap();
        start_background_process_with_notifier(
            &manager,
            root.path(),
            "sleep 30",
            ".",
            Some(Arc::new(move |note| {
                let _ = sender.send(note);
            })),
        )
        .unwrap();
        stop_background_process(&manager, "bg-2").unwrap();
        tokio::time::sleep(EXIT_NOTE_GRACE + Duration::from_millis(300)).await;
        assert!(notes.try_recv().is_err(), "no note expected");
    }

    #[tokio::test]
    async fn a_watched_pattern_wakes_the_agent_once_while_the_job_runs() {
        let root = workspace();
        let manager = new_shared_process_manager();
        let (sender, mut notes) = tokio::sync::mpsc::unbounded_channel();
        start_background_process_watching(
            AgentProcesses::from(&manager).reserve().unwrap(),
            root.path(),
            "echo booting; echo 'listening on 4000'; echo 'listening on 4001'; sleep 30",
            ".",
            None,
            Some((
                Arc::new(move |note| {
                    let _ = sender.send(note);
                }),
                vec![
                    (
                        "listening".to_string(),
                        WaitUntil::Literal("listening".into()),
                    ),
                    (
                        "/ERROR/".to_string(),
                        WaitUntil::Pattern(regex::Regex::new("ERROR").unwrap()),
                    ),
                ],
            )),
            None,
            false,
            None,
        )
        .unwrap();
        let note = tokio::time::timeout(Duration::from_secs(10), notes.recv())
            .await
            .expect("match note arrives")
            .expect("one note");
        assert!(note.contains("matching `listening`"), "{note}");
        assert!(note.contains("listening on 4000"), "{note}");
        assert!(note.contains("still running"), "{note}");
        tokio::time::sleep(EXIT_NOTE_GRACE + Duration::from_millis(300)).await;
        assert!(notes.try_recv().is_err(), "a pattern fires once");
        stop_background_process(&manager, "bg-1").unwrap();
    }

    #[tokio::test]
    async fn output_watch_notifier_receives_redacted_ready_output() {
        let shared = Arc::new(ProcessShared::new());
        let line = "READY api_key=synthetic-ready-secret";
        shared.lock().unwrap().push(line.to_string());
        let (sender, mut notes) = tokio::sync::mpsc::unbounded_channel();
        *shared.watch.lock().unwrap() = Some(Watch {
            id: "bg-fixture".into(),
            command: "worker --token=synthetic-command-secret".into(),
            notifier: Arc::new(move |note| {
                let _ = sender.send(note);
            }),
            patterns: vec![("READY".into(), WaitUntil::Literal("READY".into()), false)],
        });

        watch_line(&shared, line, 0);

        let note = tokio::time::timeout(Duration::from_secs(2), notes.recv())
            .await
            .expect("watch notification arrives")
            .expect("notifier stays connected");
        assert!(note.contains("READY"), "{note}");
        assert!(note.contains("[redacted]"), "{note}");
        assert!(!note.contains("synthetic-ready-secret"), "{note}");
        assert!(!note.contains("synthetic-command-secret"), "{note}");
    }

    #[tokio::test]
    async fn a_matched_line_the_agent_already_read_wakes_nobody() {
        let root = workspace();
        let manager = new_shared_process_manager();
        let (sender, mut notes) = tokio::sync::mpsc::unbounded_channel::<String>();
        start_background_process_watching(
            AgentProcesses::from(&manager).reserve().unwrap(),
            root.path(),
            "echo ready; sleep 30",
            ".",
            None,
            Some((
                Arc::new(move |note| {
                    let _ = sender.send(note);
                }),
                vec![("ready".to_string(), WaitUntil::Literal("ready".into()))],
            )),
            None,
            false,
            None,
        )
        .unwrap();
        wait_background_process(
            &manager,
            "bg-1",
            Duration::from_secs(10),
            Some(WaitUntil::Literal("ready".into())),
        )
        .await
        .unwrap();
        tokio::time::sleep(EXIT_NOTE_GRACE + Duration::from_millis(300)).await;
        assert!(notes.try_recv().is_err(), "the agent already saw it");
        stop_background_process(&manager, "bg-1").unwrap();
    }

    #[test]
    fn quiet_checks_only_request_a_yield_when_notifications_are_bound() {
        let mut output = ManagedProcessOutput::default();
        assert_eq!(output.quiet_hint(true), "");
        assert_eq!(output.quiet_hint(true), "");
        output.notify_on_exit = true;
        assert_eq!(output.quiet_hint(true), "");
        assert!(output.quiet_hint(true).contains("Stop polling"));
        output.push("new output".into());
        assert_eq!(output.quiet_hint(true), "");
        output.exit_code = Some(0);
        assert_eq!(output.quiet_hint(true), "");
    }

    #[test]
    fn exit_tail_preserves_the_last_five_lines_in_order_after_redacting() {
        let mut output = ManagedProcessOutput::default();
        for line in [
            "old",
            "one",
            "two",
            "three",
            "four",
            "api_key=synthetic-tail-secret",
        ] {
            output.push(line.into());
        }
        let tail = output.exit_tail();
        assert!(tail.starts_with("one\ntwo\nthree\nfour\n"), "{tail}");
        assert!(!tail.contains("synthetic-tail-secret"));
        assert!(tail.contains("[redacted]"));
    }

    #[test]
    fn exit_notes_shorten_long_commands_and_format_durations() {
        let command = "x".repeat(200);
        let note = exit_note_text("bg-3", &command, 0, Duration::from_secs(252));
        assert!(note.contains(&format!("`{}…`", "x".repeat(79))), "{note}");
        assert!(note.contains("exited 0 after 4m12s"), "{note}");
        assert_eq!(format_elapsed(Duration::from_secs(3725)), "1h2m5s");
    }

    #[test]
    fn notification_notes_redact_credentials_before_shortening_raw_output_and_commands() {
        let credential = "sk-proj-AbCdEfGh12345678";
        let match_note = match_note_text(
            "bg-4",
            "echo api_key=synthetic-command-secret",
            &format!("process emitted {credential}"),
            &["ready".into()],
        );
        assert!(!match_note.contains(credential), "{match_note}");
        assert!(
            !match_note.contains("synthetic-command-secret"),
            "{match_note}"
        );
        assert!(match_note.contains("[redacted]"), "{match_note}");

        let exit_note = exit_note_text(
            "bg-5",
            &format!("echo {credential}"),
            0,
            Duration::from_secs(1),
        );
        assert!(!exit_note.contains(credential), "{exit_note}");
        assert!(exit_note.contains("[redacted]"), "{exit_note}");
    }

    #[tokio::test]
    async fn profile_owner_background_supervisor_retains_lease_until_process_retirement() {
        let root = workspace();
        let profile = root.path().join("profile.json");
        let owner = crate::profile_owner::ProfileOwner::acquire([profile.clone()]).unwrap();
        let manager = new_shared_process_manager();
        start_background_process_watching(
            AgentProcesses::from(&manager).reserve().unwrap(),
            root.path(),
            "echo ready; sleep 30",
            ".",
            None,
            None,
            Some(owner.clone()),
            false,
            None,
        )
        .unwrap();
        drop(owner);
        assert!(
            crate::profile_owner::ProfileOwner::acquire([profile.clone()]).is_err(),
            "running child released its profile lease with the caller"
        );
        // The independent process supervisor performs retirement; this wait does
        // not depend on the async test executor continuing to poll its tasks.
        drop(manager);
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if crate::profile_owner::ProfileOwner::acquire([profile.clone()]).is_ok() {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "retired process did not release its profile lease"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[test]
    fn output_keeps_the_newest_lines_and_an_absolute_read_cursor() {
        let mut output = ManagedProcessOutput::default();
        for index in 0..(MAX_PROCESS_OUTPUT_LINES + 5) {
            output.push(index.to_string());
        }
        assert_eq!(output.lines.len(), MAX_PROCESS_OUTPUT_LINES);
        let unread = output.take(false);
        assert!(unread[0].contains("discarded"));
        assert_eq!(unread[1], "5");
        assert_eq!(unread.len(), MAX_PROCESS_OUTPUT_LINES + 1);
        output.push("new".into());
        assert_eq!(output.take(false), vec!["new".to_string()]);
        assert!(output.take(false).is_empty());
    }
}
