//! Agents can keep terminal programs and Agent Client Protocol (ACP)
//! sessions running across turns.
//!
//! - At most [`MAX_LIVE_PER_AGENT`] live sessions per agent, both kinds
//!   together. A session idle for [`IDLE_STOP`] is stopped; a finished one is
//!   kept for [`FINISHED_KEEP`] so the agent can still read how it ended.
//! - Sessions belong to the daemon process, so they outlive a single run and
//!   die with the daemon: dropping an app session kills its tree, and an ACP
//!   session runs under the same custody.
//! - An ACP agent's permission requests wait in a queue until one of the
//!   agent's own tool calls is waiting on that session; that call then puts
//!   each request through the run's approval gate (rules, policy, and the
//!   owner's answer when the policy says ask).
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use anima_acp::{
    AcpClientHost, AcpEvent, AcpSession, BoxFuture, PermissionOptionKind, PermissionRequest,
    ToolKind, TurnStatus,
};
use anima_core::{AgentState, CancelSignal, DataValue, ToolCall};
use anima_process::session::{AppSession, Screen, WaitOutcome};
use anima_process::Containment;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};

pub(crate) const MAX_LIVE_PER_AGENT: usize = 4;
const IDLE_STOP: Duration = Duration::from_secs(30 * 60);
const FINISHED_KEEP: Duration = Duration::from_secs(10 * 60);
const SWEEP_EVERY: Duration = Duration::from_secs(30);
/// Bound on new transcript text one read returns; the newest text wins.
pub(super) const READ_OUTPUT_BYTES: usize = 16 * 1024;
/// Bound on ACP event text one read returns.
const READ_EVENT_BYTES: usize = 48 * 1024;

#[derive(Default)]
pub(crate) struct LiveSessions(Mutex<Registry>);

#[derive(Default)]
struct Registry {
    entries: HashMap<String, Live>,
    starting: HashMap<String, (String, CancelSignal)>,
    next_id: u64,
}

/// An in-flight launch counts against the same limit as a running session.
pub(super) struct LaunchSlot<'a> {
    sessions: &'a LiveSessions,
    id: String,
    pub(super) revoked: CancelSignal,
}

pub(super) const REVOKED: &str = "Session launch permission was revoked";

impl LaunchSlot<'_> {
    /// On cancellation keep the reservation until the caller has retired the child.
    pub(super) fn publish(mut self, live: Live, stop: &CancelSignal) -> Result<String, Self> {
        let mut registry = self.sessions.lock();
        if self.revoked.is_cancelled() || stop.is_cancelled() {
            drop(registry);
            return Err(self);
        }
        let id = std::mem::take(&mut self.id);
        registry.starting.remove(&id);
        registry.entries.insert(id.clone(), live);
        Ok(id)
    }
}

impl Drop for LaunchSlot<'_> {
    fn drop(&mut self) {
        if !self.id.is_empty() {
            self.sessions.lock().starting.remove(&self.id);
        }
    }
}

pub(super) struct Live {
    pub(super) agent_id: String,
    pub(super) command: String,
    pub(super) cwd: PathBuf,
    pub(super) started_at: chrono::DateTime<chrono::Utc>,
    pub(super) last_used: Instant,
    /// Set when the session was stopped or seen finished.
    pub(super) finished_at: Option<Instant>,
    pub(super) stopped: bool,
    pub(super) revoked: bool,
    pub(super) kind: LiveKind,
}

impl Live {
    fn occupies_slot(&self) -> bool {
        self.finished_at.is_none()
            && !matches!(&self.kind, LiveKind::Acp(acp) if acp.session.is_retired())
    }
}

pub(super) enum LiveKind {
    App(AppLive),
    Acp(AcpLive),
}

pub(super) enum SessionHandle {
    App(Arc<AppSession>),
    Acp(Arc<AcpSession>),
}

impl SessionHandle {
    async fn stop(&self) -> bool {
        match self {
            Self::App(session) => session.stop().await,
            Self::Acp(session) => session.stop().await,
        }
    }

    pub(super) async fn retire(self) {
        while !self.stop().await {
            tokio::time::sleep(SWEEP_EVERY).await;
        }
    }
}

pub(super) struct AppLive {
    pub(super) session: Arc<AppSession>,
    /// Where the agent's next read of the transcript starts.
    pub(super) read_from: u64,
}

pub(super) struct AcpLive {
    pub(super) session: Arc<AcpSession>,
    pub(super) read_from: u64,
    pub(super) agent_name: String,
    pub(super) permissions: Arc<PermissionQueue>,
}

static SESSIONS: std::sync::OnceLock<LiveSessions> = std::sync::OnceLock::new();

/// The process-wide registry; sessions belong to the daemon, not a run.
pub(crate) fn live_sessions() -> &'static LiveSessions {
    SESSIONS.get_or_init(|| {
        super::process_runtime().spawn(sweep_forever());
        LiveSessions::default()
    })
}

/// The state writer fences input and publication synchronously. Reaping takes
/// place on the process runtime, outside both the state and registry locks.
pub(super) fn revoke(agent_id: &str, apps: bool, acp: bool) {
    let Some(sessions) = SESSIONS.get() else {
        return;
    };
    let matches = |id: &str| (apps && id.starts_with("app-")) || (acp && id.starts_with("acp-"));
    let mut stopping = Vec::new();
    {
        let mut registry = sessions.lock();
        for (id, (owner, cancel)) in &registry.starting {
            if owner == agent_id && matches(id) {
                cancel.cancel();
            }
        }
        for (id, entry) in &mut registry.entries {
            if entry.agent_id != agent_id || !matches(id) || entry.revoked {
                continue;
            }
            entry.revoked = true;
            if let LiveKind::Acp(live) = &entry.kind {
                live.permissions.close();
            }
            if entry.occupies_slot() {
                stopping.push(id.clone());
            }
        }
    }
    for id in stopping {
        let owner = agent_id.to_owned();
        super::process_runtime().spawn(async move {
            let _ = sessions.stop(&owner, &id).await;
        });
    }
}

async fn sweep_forever() {
    loop {
        tokio::time::sleep(SWEEP_EVERY).await;
        live_sessions().sweep().await;
    }
}

impl LiveSessions {
    fn lock(&self) -> MutexGuard<'_, Registry> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Reserves a slot for `agent_id`, or says why not.
    pub(super) fn reserve(&self, prefix: &str, agent_id: &str) -> Result<LaunchSlot<'_>, String> {
        let mut registry = self.lock();
        let live = registry
            .entries
            .values()
            .filter(|entry| entry.agent_id == agent_id && entry.occupies_slot())
            .count();
        let starting = registry
            .starting
            .values()
            .filter(|(owner, _)| owner == agent_id)
            .count();
        if live + starting >= MAX_LIVE_PER_AGENT {
            return Err(format!(
                "at most {MAX_LIVE_PER_AGENT} apps and external agents can be open at once; stop one first (app_list, acp_list)"
            ));
        }
        registry.next_id += 1;
        let id = format!("{prefix}-{}", registry.next_id);
        let revoked = CancelSignal::new();
        registry
            .starting
            .insert(id.clone(), (agent_id.to_owned(), revoked.clone()));
        Ok(LaunchSlot {
            sessions: self,
            id,
            revoked,
        })
    }

    /// Runs `f` on the agent's own session; another agent's id is unknown.
    pub(super) fn with<T>(
        &self,
        agent_id: &str,
        id: &str,
        f: impl FnOnce(&mut Live) -> T,
    ) -> Result<T, String> {
        self.with_owned(agent_id, id, |entry| {
            if entry.revoked {
                Err(REVOKED.to_string())
            } else {
                Ok(f(entry))
            }
        })?
    }

    fn with_owned<T>(
        &self,
        agent_id: &str,
        id: &str,
        f: impl FnOnce(&mut Live) -> T,
    ) -> Result<T, String> {
        let mut registry = self.lock();
        match registry.entries.get_mut(id) {
            Some(entry) if entry.agent_id == agent_id => {
                entry.last_used = Instant::now();
                Ok(f(entry))
            }
            _ => Err(format!("no open app or ACP session with id {id}")),
        }
    }

    pub(super) fn list(&self, agent_id: &str, prefix: &str) -> Vec<Value> {
        let mut rows: Vec<(String, Value)> = self
            .lock()
            .entries
            .iter_mut()
            .filter(|(id, entry)| {
                !entry.revoked && entry.agent_id == agent_id && id.starts_with(prefix)
            })
            .map(|(id, entry)| (id.clone(), summary(id, entry)))
            .collect();
        rows.sort_by(|a, b| natural_id(&a.0).cmp(&natural_id(&b.0)));
        rows.into_iter().map(|(_, row)| row).collect()
    }

    /// Stops the session; true once its process tree is proven gone.
    pub(crate) async fn stop(&self, agent_id: &str, id: &str) -> Result<bool, String> {
        let handle = self.with_owned(agent_id, id, |entry| match &entry.kind {
            LiveKind::App(app) => SessionHandle::App(Arc::clone(&app.session)),
            LiveKind::Acp(acp) => {
                acp.permissions.close();
                SessionHandle::Acp(Arc::clone(&acp.session))
            }
        })?;
        let gone = handle.stop().await;
        if gone {
            self.with_owned(agent_id, id, |entry| {
                entry.stopped = true;
                entry.finished_at.get_or_insert_with(Instant::now);
            })?;
        }
        Ok(gone)
    }

    pub(crate) async fn cancel_acp(&self, agent_id: &str, id: &str) -> Result<(), String> {
        let session = self.with(agent_id, id, |entry| match &entry.kind {
            LiveKind::Acp(acp) => {
                acp.permissions.cancel_waiting();
                Ok(Arc::clone(&acp.session))
            }
            LiveKind::App(_) => Err(format!("{id} is an app session, not an ACP session")),
        })??;
        session.cancel().await.map_err(|error| error.to_string())
    }

    /// Open app and ACP sessions, as `(apps, acp)`, of the agents `owns`
    /// accepts: what a drain waits for, since they die with the daemon.
    pub(crate) fn open_counts(&self, owns: impl Fn(&str) -> bool) -> (usize, usize) {
        let registry = self.lock();
        let pending = registry
            .starting
            .iter()
            .filter(|(_, (owner, _))| owns(owner))
            .fold((0, 0), |(apps, acp), (id, _)| {
                if id.starts_with("app-") {
                    (apps + 1, acp)
                } else {
                    (apps, acp + 1)
                }
            });
        registry
            .entries
            .values()
            .filter(|entry| owns(&entry.agent_id) && entry.occupies_slot())
            .fold(pending, |(apps, acp), entry| match &entry.kind {
                LiveKind::App(app) if entry.revoked || app.session.exit().is_none() => {
                    (apps + 1, acp)
                }
                LiveKind::Acp(_) => (apps, acp + 1),
                _ => (apps, acp),
            })
    }

    async fn sweep(&self) {
        let mut idle = Vec::new();
        {
            let mut registry = self.lock();
            let entries = &mut registry.entries;
            let now = Instant::now();
            entries.retain(|_, entry| {
                entry
                    .finished_at
                    .is_none_or(|at| now.duration_since(at) < FINISHED_KEEP)
            });
            for (id, entry) in entries.iter_mut() {
                if entry.finished_at.is_some() {
                    continue;
                }
                if entry.revoked && entry.occupies_slot() {
                    idle.push((entry.agent_id.clone(), id.clone()));
                    continue;
                }
                let ended = match &entry.kind {
                    LiveKind::App(app) => app.session.exit().is_some(),
                    LiveKind::Acp(acp) => acp.session.is_retired(),
                };
                if ended {
                    entry.finished_at = Some(now);
                    continue;
                }
                let quiet = match &entry.kind {
                    LiveKind::App(app) => app.session.idle_for(),
                    LiveKind::Acp(acp) => match acp.session.status() {
                        TurnStatus::Running => Duration::ZERO,
                        TurnStatus::Exited { .. } => IDLE_STOP,
                        _ => now.duration_since(entry.last_used),
                    },
                };
                if quiet >= IDLE_STOP {
                    idle.push((entry.agent_id.clone(), id.clone()));
                }
            }
        }
        for (agent_id, id) in idle {
            let _ = self.stop(&agent_id, &id).await;
        }
    }
}

fn natural_id(id: &str) -> (String, u64) {
    let (prefix, number) = id.rsplit_once('-').unwrap_or((id, "0"));
    (prefix.to_string(), number.parse().unwrap_or(0))
}

fn summary(id: &str, entry: &mut Live) -> Value {
    let (status, exit_code) = match &entry.kind {
        LiveKind::App(app) => app_status(entry.stopped, app.session.exit().map(|e| e.code)),
        LiveKind::Acp(acp) => (
            acp_status(
                entry.stopped,
                &acp.session.status(),
                acp.permissions.waiting(),
            ),
            None,
        ),
    };
    json!({
        "id": id,
        "command": entry.command,
        "cwd": entry.cwd,
        "status": status,
        "exitCode": exit_code,
        "startedAt": entry.started_at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
    })
}

pub(super) fn containment_name(containment: Containment) -> &'static str {
    match containment {
        Containment::JobObject => "job_object",
        Containment::PidNamespace => "pid_namespace",
        Containment::Cgroup => "cgroup",
        Containment::ProcessGroup => "process_group",
        Containment::ProcessTree => "process_tree",
    }
}

fn app_status(stopped: bool, exit_code: Option<u32>) -> (&'static str, Option<u32>) {
    match (stopped, exit_code) {
        (true, code) => ("stopped", code),
        (false, Some(code)) => ("exited", Some(code)),
        (false, None) => ("running", None),
    }
}

fn acp_status(stopped: bool, turn: &TurnStatus, waiting: usize) -> &'static str {
    match turn {
        _ if stopped => "stopped",
        TurnStatus::Exited { .. } => "exited",
        TurnStatus::Running if waiting > 0 => "waiting_for_you",
        TurnStatus::Running => "running",
        _ => "idle",
    }
}

/// The JSON an `app_*` tool returns (the web renders it as a terminal).
pub(super) fn app_snapshot(
    id: &str,
    entry: &mut Live,
    outcome: Option<WaitOutcome>,
) -> Result<Value, String> {
    let LiveKind::App(app) = &mut entry.kind else {
        return Err(format!("{id} is an ACP session; use the acp_ tools"));
    };
    let exit = app.session.exit();
    if exit.is_some() {
        entry.finished_at.get_or_insert_with(Instant::now);
    }
    let output = app.session.output_since(app.read_from, READ_OUTPUT_BYTES);
    app.read_from = output.next;
    let screen: Screen = app.session.screen();
    let (status, exit_code) = app_status(entry.stopped, exit.map(|e| e.code));
    Ok(json!({
        "kind": "app_session",
        "id": id,
        "command": entry.command,
        "cwd": entry.cwd,
        "status": status,
        "exitCode": exit_code,
        "startedAt": entry.started_at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        "screen": {
            "rows": screen.rows,
            "cursor": [screen.cursor.0, screen.cursor.1],
            "size": [screen.size.0, screen.size.1],
            "alternate": screen.alternate,
        },
        "output": output.text,
        "truncated": output.truncated,
        "outcome": outcome,
        "containment": containment_name(app.session.containment()),
    }))
}

/// The JSON an `acp_*` tool returns: new events since the agent's last read.
pub(super) fn acp_snapshot(id: &str, entry: &mut Live) -> Result<Value, String> {
    let LiveKind::Acp(acp) = &mut entry.kind else {
        return Err(format!("{id} is an app session; use the app_ tools"));
    };
    let turn = acp.session.status();
    if acp.session.is_retired() {
        entry.finished_at.get_or_insert_with(Instant::now);
    }
    let (events, next) = acp.session.events_since(acp.read_from);
    acp.read_from = next;
    let queue = Arc::clone(&acp.permissions);
    let mut budget = READ_EVENT_BYTES;
    let mut shown = Vec::new();
    let mut truncated = acp.session.dropped_events() > 0;
    // Keep the newest events within the byte budget.
    for event in events.iter().rev() {
        let value = event_json(event, &queue);
        let size = value.to_string().len();
        if size > budget {
            truncated = true;
            break;
        }
        budget -= size;
        shown.push(value);
    }
    shown.reverse();
    let stop_reason = match &turn {
        TurnStatus::Finished { stop_reason } => Some(stop_reason.clone()),
        TurnStatus::Failed { message, .. } => Some(format!("error: {message}")),
        _ => None,
    };
    let info = acp.session.agent_info();
    Ok(json!({
        "kind": "acp_session",
        "id": id,
        "command": entry.command,
        "cwd": entry.cwd,
        "agent": {
            "name": acp.agent_name,
            "version": info.version,
        },
        "sessionId": acp.session.session_id(),
        "status": acp_status(entry.stopped, &turn, acp.permissions.waiting()),
        "stopReason": stop_reason,
        "events": shown,
        "truncated": truncated,
        "containment": containment_name(acp.session.containment()),
    }))
}

fn event_json(event: &AcpEvent, queue: &PermissionQueue) -> Value {
    match event {
        AcpEvent::AgentMessage { text } => json!({"type": "agent_message", "text": text}),
        AcpEvent::AgentThought { text } => json!({"type": "agent_thought", "text": text}),
        AcpEvent::UserMessage { text } => json!({"type": "user_message", "text": text}),
        AcpEvent::ToolCall {
            id,
            title,
            kind,
            status,
            locations,
        } => json!({
            "type": "tool_call", "id": id, "title": title, "toolKind": kind,
            "status": status, "locations": locations,
        }),
        AcpEvent::ToolCallUpdate {
            id,
            status,
            content_text,
        } => json!({"type": "tool_call_update", "id": id, "status": status, "text": content_text}),
        AcpEvent::Plan { entries } => json!({"type": "plan", "entries": entries}),
        AcpEvent::PermissionAsked {
            tool_call_id,
            title,
            kind,
            ..
        } => json!({
            "type": "permission_asked", "toolCallId": tool_call_id, "title": title, "toolKind": kind,
        }),
        AcpEvent::PermissionAnswered {
            tool_call_id,
            option_id,
        } => json!({
            "type": "permission_answered", "toolCallId": tool_call_id,
            "decision": match option_id {
                None => "cancelled",
                Some(_) => queue.decision_label(tool_call_id),
            },
        }),
        AcpEvent::FileWritten { path } => json!({"type": "file_written", "path": path}),
        AcpEvent::TurnEnded { stop_reason } => {
            json!({"type": "turn_ended", "stopReason": stop_reason})
        }
        AcpEvent::TurnFailed { code, message } => {
            json!({"type": "turn_failed", "code": code, "message": message})
        }
        AcpEvent::Exited { code } => json!({"type": "exited", "code": code}),
        AcpEvent::Stderr { text } => json!({"type": "stderr", "text": text}),
    }
}

// --- Previews ----------------------------------------------------------------

/// A session result cut to `max` bytes and still valid JSON, so the chat can
/// draw the card from a live preview: the newest screen rows or events stay.
/// `None` when `result` is not a session result.
pub(crate) fn session_preview(result: &str, max: usize) -> Option<String> {
    let mut value: Value = serde_json::from_str(result).ok()?;
    let kind = value.get("kind")?.as_str()?.to_string();
    if !matches!(kind.as_str(), "app_session" | "acp_session") {
        return None;
    }
    let fits = |value: &Value| value.to_string().len() <= max;
    if fits(&value) {
        return Some(value.to_string());
    }
    value["truncated"] = json!(true);
    if kind == "app_session" {
        value["output"] = json!("");
        loop {
            if fits(&value) {
                return Some(value.to_string());
            }
            let rows = value.pointer_mut("/screen/rows")?.as_array_mut()?;
            if rows.is_empty() {
                break;
            }
            // Keep the bottom of the screen, where prompts and status sit.
            rows.remove(0);
        }
    } else {
        loop {
            if fits(&value) {
                return Some(value.to_string());
            }
            let events = value.get_mut("events")?.as_array_mut()?;
            if events.is_empty() {
                break;
            }
            events.remove(0);
        }
        // A single huge message: shorten texts.
        if let Some(events) = value.get_mut("events").and_then(Value::as_array_mut) {
            for event in events {
                if let Some(Value::String(text)) = event.get_mut("text") {
                    let cut: String = text.chars().take(200).collect();
                    *text = cut;
                }
            }
        }
    }
    for key in ["cwd", "command"] {
        if !fits(&value) {
            if let Some(Value::String(text)) = value.get_mut(key) {
                let cut: String = text.chars().take(60).collect();
                *text = cut;
            }
        }
    }
    fits(&value).then(|| value.to_string())
}

// --- ACP permissions ---------------------------------------------------------

/// What the agent is waiting on: a permission prompt or an unasked write.
pub(super) enum Pending {
    Permission(PermissionRequest),
    Write(PathBuf),
}

pub(super) struct PendingItem {
    pub(super) what: Pending,
    pub(super) reply: oneshot::Sender<Decision>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Decision {
    Allow,
    Deny,
    Cancel,
}

/// Requests from one ACP agent, waiting for a tool call to judge them.
pub(super) struct PermissionQueue {
    sender: mpsc::UnboundedSender<PendingItem>,
    receiver: tokio::sync::Mutex<mpsc::UnboundedReceiver<PendingItem>>,
    waiting: std::sync::atomic::AtomicUsize,
    /// Paths the owner already let the agent edit this session, so its write
    /// does not ask a second time.
    granted_paths: Mutex<HashSet<PathBuf>>,
    /// How each permission was decided, by the agent's tool-call id.
    decisions: Mutex<HashMap<String, Decision>>,
    closed: CancelSignal,
}

impl PermissionQueue {
    pub(super) fn new() -> Arc<Self> {
        let (sender, receiver) = mpsc::unbounded_channel();
        Arc::new(Self {
            sender,
            receiver: tokio::sync::Mutex::new(receiver),
            waiting: Default::default(),
            granted_paths: Mutex::new(HashSet::new()),
            decisions: Mutex::new(HashMap::new()),
            closed: Default::default(),
        })
    }

    pub(super) fn waiting(&self) -> usize {
        if self.closed.is_cancelled() {
            return 0;
        }
        self.waiting.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub(super) fn close(&self) {
        self.closed.cancel();
        self.granted_paths
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clear();
        self.cancel_waiting();
    }

    /// Answers everything queued with `cancelled` (the protocol's answer to a
    /// cancelled turn).
    fn cancel_waiting(&self) {
        if let Ok(mut receiver) = self.receiver.try_lock() {
            while let Ok(item) = receiver.try_recv() {
                self.waiting
                    .fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                let _ = item.reply.send(Decision::Cancel);
            }
        }
    }

    async fn ask(&self, what: Pending) -> Decision {
        if self.closed.is_cancelled() {
            return Decision::Cancel;
        }
        let (reply, answer) = oneshot::channel();
        self.waiting
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if self.sender.send(PendingItem { what, reply }).is_err() {
            self.waiting
                .fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
            return Decision::Cancel;
        }
        tokio::select! {
            biased;
            _ = self.closed.cancelled() => Decision::Cancel,
            answer = answer => answer.unwrap_or(Decision::Cancel),
        }
    }

    /// Takes the next request, waiting until `deadline`.
    pub(super) async fn next(&self, deadline: tokio::time::Instant) -> Option<PendingItem> {
        let mut receiver = self.receiver.lock().await;
        let item = tokio::time::timeout_at(deadline, receiver.recv())
            .await
            .ok()
            .flatten()?;
        self.waiting
            .fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        Some(item)
    }

    fn grant(&self, paths: &[PathBuf]) -> bool {
        let mut granted = self.granted_paths.lock().unwrap_or_else(|p| p.into_inner());
        if self.closed.is_cancelled() {
            return false;
        }
        granted.extend(paths.iter().cloned());
        true
    }

    fn record(&self, tool_call_id: &str, decision: Decision) {
        self.decisions
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(tool_call_id.to_string(), decision);
    }

    fn decision_label(&self, tool_call_id: &str) -> &'static str {
        match self
            .decisions
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(tool_call_id)
        {
            Some(Decision::Deny) => "denied",
            Some(Decision::Cancel) => "cancelled",
            _ => "allowed",
        }
    }

    fn granted(&self, path: &Path) -> bool {
        let granted = self.granted_paths.lock().unwrap_or_else(|p| p.into_inner());
        !self.closed.is_cancelled() && granted.contains(path)
    }
}

/// The daemon's side of an ACP session: every decision goes to the queue.
pub(super) struct DaemonAcpHost {
    pub(super) queue: Arc<PermissionQueue>,
}

impl AcpClientHost for DaemonAcpHost {
    fn is_revoked(&self) -> bool {
        self.queue.closed.is_cancelled()
    }

    fn request_permission(&self, request: PermissionRequest) -> BoxFuture<'static, Option<String>> {
        let queue = Arc::clone(&self.queue);
        Box::pin(async move {
            let options = request.options.clone();
            let paths = request.locations.clone();
            let is_edit = matches!(
                request.kind,
                ToolKind::Edit | ToolKind::Delete | ToolKind::Move
            );
            let tool_call_id = request.tool_call_id.clone();
            // A standing grant belongs to the owner's rules. Do not cache an
            // edit path when the peer offers no one-time approval.
            let Some(allow_once) = options
                .iter()
                .find(|option| option.kind == PermissionOptionKind::AllowOnce)
            else {
                queue.record(&tool_call_id, Decision::Cancel);
                return None;
            };
            let mut decision = queue.ask(Pending::Permission(request)).await;
            if queue.closed.is_cancelled()
                || (decision == Decision::Allow && is_edit && !queue.grant(&paths))
            {
                decision = Decision::Cancel;
            }
            queue.record(&tool_call_id, decision);
            let pick = |kind: PermissionOptionKind| {
                options
                    .iter()
                    .find(|option| option.kind == kind)
                    .map(|option| option.id.clone())
            };
            match decision {
                Decision::Allow => Some(allow_once.id.clone()),
                Decision::Deny => pick(PermissionOptionKind::RejectOnce)
                    .or_else(|| pick(PermissionOptionKind::RejectAlways)),
                Decision::Cancel => None,
            }
        })
    }

    fn approve_write(&self, path: &Path) -> BoxFuture<'static, Result<(), String>> {
        let queue = Arc::clone(&self.queue);
        let path = path.to_path_buf();
        Box::pin(async move {
            if queue.granted(&path) {
                return Ok(());
            }
            match queue.ask(Pending::Write(path.clone())).await {
                Decision::Allow if queue.grant(std::slice::from_ref(&path)) => Ok(()),
                _ => Err("the owner's approval policy did not allow this write".to_string()),
            }
        })
    }
}

/// The approval call a request becomes: a name the policy table classifies
/// and arguments its matchers read.
pub(super) fn approval_call(
    agent_name: &str,
    session_id: &str,
    what: &Pending,
) -> Option<ToolCall> {
    let mut args = std::collections::BTreeMap::new();
    args.insert(
        "agent".to_string(),
        DataValue::String(agent_name.to_string()),
    );
    args.insert(
        "sessionId".to_string(),
        DataValue::String(session_id.to_string()),
    );
    let (name, title, locations, raw) = match what {
        Pending::Write(path) => (
            "acp_edit",
            format!("Write {}", path.display()),
            vec![path.clone()],
            None,
        ),
        Pending::Permission(request) => {
            let name = match request.kind {
                // Reading never asks (spec §7.2).
                ToolKind::Read | ToolKind::Search | ToolKind::Think => return None,
                ToolKind::Edit | ToolKind::Delete | ToolKind::Move => "acp_edit",
                ToolKind::Execute => "acp_execute",
                ToolKind::Fetch => "acp_fetch",
                ToolKind::SwitchMode | ToolKind::Other => "acp_other",
            };
            (
                name,
                request.title.clone(),
                request.locations.clone(),
                request.raw_input.clone(),
            )
        }
    };
    args.insert("title".to_string(), DataValue::String(title));
    let first = locations.first().map(|path| path.display().to_string());
    match name {
        "acp_edit" => {
            if let Some(path) = first {
                args.insert("file_path".to_string(), DataValue::String(path));
            }
        }
        "acp_execute" => {
            if let Some(command) = raw_string(raw.as_ref(), &["command", "cmd"]) {
                args.insert("command".to_string(), DataValue::String(command));
            }
        }
        "acp_fetch" => {
            if let Some(url) = raw_string(raw.as_ref(), &["url", "uri"]) {
                args.insert("url".to_string(), DataValue::String(url));
            }
        }
        _ => {}
    }
    args.insert(
        "locations".to_string(),
        DataValue::Array(
            locations
                .iter()
                .map(|path| DataValue::String(path.display().to_string()))
                .collect(),
        ),
    );
    Some(ToolCall {
        id: format!("acp-permission-{}", uuid::Uuid::new_v4()),
        name: name.to_string(),
        args,
    })
}

/// A command may arrive as a string or as argv.
fn raw_string(raw: Option<&Value>, keys: &[&str]) -> Option<String> {
    let raw = raw?;
    keys.iter().find_map(|key| match raw.get(key)? {
        Value::String(text) => Some(text.clone()),
        Value::Array(parts) => Some(
            parts
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" "),
        ),
        _ => None,
    })
}

/// Judges queued requests through the run's approval gate until `deadline`
/// or until `done` resolves. Without a gate (no owner to ask) every request
/// that would need one is cancelled.
pub(super) async fn judge_until(
    queue: &PermissionQueue,
    gate: Option<&crate::approvals::ApprovalGate>,
    agent: &AgentState,
    agent_name: &str,
    session_id: &str,
    deadline: tokio::time::Instant,
    done: impl std::future::Future<Output = ()>,
) {
    tokio::pin!(done);
    loop {
        let item = tokio::select! {
            biased;
            () = queue.closed.cancelled() => return,
            () = &mut done => return,
            item = queue.next(deadline) => match item {
                Some(item) => item,
                None => return,
            },
        };
        let decision = match approval_call(agent_name, session_id, &item.what) {
            None => Decision::Allow,
            Some(call) => match gate {
                None => Decision::Cancel,
                Some(gate) => match tokio::select! {
                    biased;
                    () = queue.closed.cancelled() => return,
                    outcome = gate.check(agent, &call) => outcome,
                } {
                    crate::approvals::GateOutcome::Proceed
                    | crate::approvals::GateOutcome::Approved(None) => Decision::Allow,
                    crate::approvals::GateOutcome::Approved(Some(_))
                    | crate::approvals::GateOutcome::Refuse(_) => Decision::Deny,
                },
            },
        };
        let _ = item.reply.send(if queue.closed.is_cancelled() {
            Decision::Cancel
        } else {
            decision
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_flight_launches_share_capacity_and_release_it_on_cancellation() {
        let sessions = LiveSessions::default();
        let mut launches: Vec<_> = (0..MAX_LIVE_PER_AGENT)
            .map(|_| sessions.reserve("app", "owner").unwrap())
            .collect();
        assert!(sessions.reserve("acp", "owner").is_err());
        assert!(sessions.reserve("app", "other").is_ok());
        assert_eq!(sessions.open_counts(|_| true), (MAX_LIVE_PER_AGENT, 0));
        assert!(sessions.list("owner", "app-").is_empty());
        launches.pop();
        let worker = sessions.reserve("acp", "owner").unwrap();
        assert_eq!(sessions.open_counts(|_| true), (MAX_LIVE_PER_AGENT - 1, 1));
        drop((launches, worker));
        assert_eq!(sessions.open_counts(|_| true), (0, 0));
    }

    fn request(kind: ToolKind, raw: Option<Value>) -> PermissionRequest {
        PermissionRequest {
            tool_call_id: "t1".into(),
            title: "Edit src/upload.ts".into(),
            kind,
            locations: vec![PathBuf::from("/w/src/upload.ts")],
            raw_input: raw,
            options: Vec::new(),
        }
    }

    #[test]
    fn requests_become_calls_the_policy_table_classifies() {
        use crate::approvals::{policy::risk_class, RiskClass};
        let edit = approval_call(
            "Codex",
            "acp-1",
            &Pending::Permission(request(ToolKind::Edit, None)),
        )
        .unwrap();
        assert_eq!(edit.name, "acp_edit");
        assert_eq!(risk_class(&edit.name), RiskClass::Write);
        assert_eq!(
            edit.args.get("file_path"),
            Some(&DataValue::String("/w/src/upload.ts".into()))
        );
        let run = approval_call(
            "Codex",
            "acp-1",
            &Pending::Permission(request(
                ToolKind::Execute,
                Some(json!({"command": ["npm", "test"]})),
            )),
        )
        .unwrap();
        assert_eq!(run.name, "acp_execute");
        assert_eq!(risk_class(&run.name), RiskClass::Exec);
        assert_eq!(
            run.args.get("command"),
            Some(&DataValue::String("npm test".into()))
        );
        let fetch = approval_call(
            "Codex",
            "acp-1",
            &Pending::Permission(request(
                ToolKind::Fetch,
                Some(json!({"url": "https://docs.rs"})),
            )),
        )
        .unwrap();
        assert_eq!(risk_class(&fetch.name), RiskClass::Network);
        assert!(approval_call(
            "Codex",
            "acp-1",
            &Pending::Permission(request(ToolKind::Read, None))
        )
        .is_none());
        let write =
            approval_call("Codex", "acp-1", &Pending::Write(PathBuf::from("/w/a.txt"))).unwrap();
        assert_eq!(write.name, "acp_edit");
    }

    #[tokio::test]
    async fn acp_cannot_cache_a_path_by_offering_only_standing_approval() {
        let queue = PermissionQueue::new();
        let host = DaemonAcpHost {
            queue: queue.clone(),
        };
        let mut edit = request(ToolKind::Edit, None);
        let path = edit.locations[0].clone();
        edit.options.push(anima_acp::PermissionOption {
            id: "always".into(),
            name: "Always".into(),
            kind: PermissionOptionKind::AllowAlways,
        });
        let response = tokio::time::timeout(Duration::from_secs(1), host.request_permission(edit))
            .await
            .unwrap();
        assert!(response.is_none());
        assert_eq!(queue.decision_label("t1"), "cancelled");
        assert_eq!(queue.waiting(), 0);
        assert!(!queue.granted(&path));
    }

    #[tokio::test]
    async fn closing_acp_invalidates_cached_writes_and_in_flight_answers() {
        let queue = PermissionQueue::new();
        let host = DaemonAcpHost {
            queue: queue.clone(),
        };
        let cached = PathBuf::from("/w/cached");
        assert!(queue.grant(std::slice::from_ref(&cached)));
        host.approve_write(&cached).await.unwrap();

        let mut write = host.approve_write(Path::new("/w/new"));
        assert!(futures::poll!(&mut write).is_pending());
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        let pending_write = queue.next(deadline).await.unwrap();
        let mut edit = request(ToolKind::Edit, None);
        edit.options.push(anima_acp::PermissionOption {
            id: "allow".into(),
            name: "Allow".into(),
            kind: PermissionOptionKind::AllowOnce,
        });
        let mut permission = host.request_permission(edit);
        assert!(futures::poll!(&mut permission).is_pending());
        let pending_edit = queue.next(deadline).await.unwrap();

        // Both a reply already queued for delivery and a late owner approval
        // must be ineffective once the session is closed.
        pending_write.reply.send(Decision::Allow).unwrap();
        queue.close();
        let _ = pending_edit.reply.send(Decision::Allow);
        assert!(host.approve_write(&cached).await.is_err());
        assert!(write.await.is_err());
        assert_eq!(permission.await, None);
        assert_eq!(queue.decision_label("t1"), "cancelled");
        assert!(!queue.grant(&[cached]));
        assert!(queue.granted_paths.lock().unwrap().is_empty());
        assert!(host.is_revoked());
        assert_eq!(queue.waiting(), 0);
    }

    #[tokio::test]
    async fn without_a_gate_requests_that_would_ask_are_cancelled_and_reads_pass() {
        let queue = PermissionQueue::new();
        let host = DaemonAcpHost {
            queue: Arc::clone(&queue),
        };
        let mut edit = request(ToolKind::Edit, None);
        edit.options = vec![
            anima_acp::PermissionOption {
                id: "allow".into(),
                name: "Allow".into(),
                kind: PermissionOptionKind::AllowOnce,
            },
            anima_acp::PermissionOption {
                id: "always".into(),
                name: "Always".into(),
                kind: PermissionOptionKind::AllowAlways,
            },
        ];
        let mut read = request(ToolKind::Read, None);
        read.options = edit.options.clone();
        let edit_answer = tokio::spawn(host.request_permission(edit));
        let read_answer = tokio::spawn(host.request_permission(read));
        let agent: AgentState = serde_json::from_value(json!({
            "id": "agent-live-test", "name": "t", "status": "Idle",
            "config": {"name": "t", "model": "test"}, "created_at_ms": 0,
            "token_usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
        }))
        .unwrap();
        let deadline = tokio::time::Instant::now() + Duration::from_millis(300);
        judge_until(
            &queue,
            None,
            &agent,
            "Codex",
            "acp-1",
            deadline,
            std::future::pending(),
        )
        .await;
        assert_eq!(edit_answer.await.unwrap(), None);
        // A read is allowed once, never always.
        assert_eq!(read_answer.await.unwrap(), Some("allow".to_string()));
        assert_eq!(queue.waiting(), 0);
    }

    #[test]
    fn previews_keep_the_bottom_of_the_screen_and_stay_json() {
        let rows: Vec<String> = (0..40)
            .map(|row| format!("row {row} {}", "x".repeat(90)))
            .collect();
        let full = json!({
            "kind": "app_session", "id": "app-1", "command": "claude", "cwd": "/w",
            "status": "running", "screen": {"rows": rows, "cursor": [39, 0], "size": [40, 120], "alternate": true},
            "output": "y".repeat(10_000), "truncated": false,
        })
        .to_string();
        let preview = session_preview(&full, 2048).unwrap();
        assert!(preview.len() <= 2048);
        let value: Value = serde_json::from_str(&preview).unwrap();
        assert_eq!(value["truncated"], json!(true));
        let kept = value["screen"]["rows"].as_array().unwrap();
        assert!(!kept.is_empty());
        assert!(kept
            .last()
            .unwrap()
            .as_str()
            .unwrap()
            .starts_with("row 39 "));
        let events: Vec<Value> = (0..50)
            .map(|n| json!({"type": "agent_message", "text": format!("message {n} {}", "z".repeat(100))}))
            .collect();
        let acp = json!({"kind": "acp_session", "id": "acp-1", "events": events}).to_string();
        let value: Value = serde_json::from_str(&session_preview(&acp, 2048).unwrap()).unwrap();
        assert!(value["events"].as_array().unwrap().last().unwrap()["text"]
            .as_str()
            .unwrap()
            .starts_with("message 49 "));
        assert!(session_preview("plain text", 2048).is_none());
    }

    #[test]
    fn answers_are_labelled_by_how_they_were_decided() {
        let queue = PermissionQueue::new();
        queue.record("t1", Decision::Deny);
        queue.record("t2", Decision::Allow);
        assert_eq!(queue.decision_label("t1"), "denied");
        assert_eq!(queue.decision_label("t2"), "allowed");
    }
}
