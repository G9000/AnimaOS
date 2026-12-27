//! Interactive app sessions: a program on a real terminal (ConPTY on Windows,
//! a PTY elsewhere) that a caller types into and reads like a person would.
//!
//! - The screen is a `vt100` model, so a full-screen app reads as its visible
//!   rows; the transcript is the plain text that scrolled past.
//! - [`AppSession::start_contained`] uses a private PID namespace on supported
//!   Linux hosts or a Job Object on Windows. [`AppSession::start`] also accepts
//!   cooperative Unix custody where a detached process can outlive the session.
//! - Terminal queries that reach us are answered here, since no terminal sits
//!   behind the session.
#[cfg(windows)]
#[path = "session/conpty.rs"]
mod backend;
#[cfg(not(windows))]
#[path = "session/pty.rs"]
mod backend;
mod keys;
mod query;
mod text;

pub use keys::Key;

use crate::Containment;
use serde::Serialize;
use std::{
    io::{Read, Write},
    num::NonZeroU16,
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tokio::sync::watch;

/// Text an [`AppSession::wait`] returns on.
pub enum Until {
    Text(String),
    Pattern(regex::Regex),
}

impl Until {
    fn found(&self, haystack: &str) -> bool {
        match self {
            Self::Text(text) => haystack.contains(text.as_str()),
            Self::Pattern(pattern) => pattern.is_match(haystack),
        }
    }
}

pub struct AppSessionConfig {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    /// The whole environment; nothing is inherited from the host.
    pub env: Vec<(String, String)>,
    pub cols: u16,
    pub rows: u16,
    pub scrollback_lines: usize,
    pub transcript_bytes: usize,
    pub transcript_lines: usize,
}

impl AppSessionConfig {
    pub fn new(program: impl Into<PathBuf>, args: Vec<String>, cwd: impl Into<PathBuf>) -> Self {
        Self {
            program: program.into(),
            args,
            cwd: cwd.into(),
            env: Vec::new(),
            cols: 120,
            rows: 40,
            scrollback_lines: 2_000,
            transcript_bytes: 1024 * 1024,
            transcript_lines: 2_000,
        }
    }

    /// `env`, naming the terminal type we model unless the caller did.
    fn terminal_env(&self) -> impl Iterator<Item = (&str, &str)> {
        let named = self.env.iter().any(|(name, _)| name == "TERM");
        self.env
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str()))
            .chain((!named).then_some(("TERM", "xterm-256color")))
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AppExit {
    pub code: u32,
    /// The signal that ended the app, when one did.
    pub signal: Option<String>,
}

impl AppExit {
    fn unknown() -> Self {
        Self {
            code: u32::MAX,
            signal: None,
        }
    }
}

/// A program running on a terminal, before the session takes it over.
struct Launched {
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
    pid: Option<u32>,
    /// Blocks until the program itself exits.
    wait: Box<dyn FnOnce() -> AppExit + Send>,
    /// Runs once that exit is recorded.
    after_exit: Box<dyn FnOnce() + Send>,
    terminal: backend::Terminal,
}

#[derive(Clone, Debug, Serialize)]
pub struct Screen {
    /// Visible rows, trailing blanks trimmed; trailing empty rows dropped.
    pub rows: Vec<String>,
    /// Zero-based (row, column).
    pub cursor: (u16, u16),
    pub size: (u16, u16),
    /// A full-screen app is showing its own screen.
    pub alternate: bool,
}

impl Screen {
    pub fn text(&self) -> String {
        self.rows.join("\n")
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Output {
    pub text: String,
    /// Pass back to [`AppSession::output_since`] for what follows.
    pub next: u64,
    /// Some of the requested output was dropped to stay within limits.
    pub truncated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WaitOutcome {
    Matched,
    /// Output arrived and then went quiet.
    Settled,
    Exited,
    TimedOut,
}

pub struct WaitFor {
    pub until: Option<Until>,
    /// Return once output has arrived and then stayed quiet this long.
    pub settle: Option<Duration>,
    pub max: Duration,
}

/// Bound on transcript text searched for `until`, besides the screen.
const UNTIL_WINDOW: usize = 64 * 1024;

struct State {
    parser: vt100::Parser,
    transcript: text::Transcript,
    stripper: text::EscapeStripper,
    exit: Option<AppExit>,
    output_closed: bool,
    last_output: Instant,
    last_input: Instant,
}

struct Shared {
    state: Mutex<State>,
    changes: watch::Sender<u64>,
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, State> {
        // A panicking reader thread must not take the session down with it.
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn changed(&self) {
        self.changes
            .send_modify(|count| *count = count.wrapping_add(1));
    }
}

pub struct AppSession {
    shared: Arc<Shared>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    terminal: backend::Terminal,
    pid: Option<u32>,
}

impl AppSession {
    pub fn start(config: AppSessionConfig) -> std::io::Result<Self> {
        Self::start_with_requirement(config, false, || Ok(()))
    }

    /// Check terminal backends without allocating a PTY. The first Linux check
    /// probes the kernel with a fixed command and an empty environment.
    /// The actual launch still checks the custody obtained for that session.
    pub fn supports_contained_start() -> bool {
        backend::supports_contained_start()
    }

    /// Start only when detached descendants can also be retired by Stop.
    pub fn start_contained(config: AppSessionConfig) -> std::io::Result<Self> {
        Self::start_contained_checked(config, || Ok(()))
    }

    /// Apply a caller's cancellation and approval checks at the launch boundary.
    pub fn start_contained_checked(
        config: AppSessionConfig,
        revalidate: impl Fn() -> std::io::Result<()>,
    ) -> std::io::Result<Self> {
        Self::start_with_requirement(config, true, revalidate)
    }

    fn start_with_requirement(
        config: AppSessionConfig,
        require_strong: bool,
        revalidate: impl Fn() -> std::io::Result<()>,
    ) -> std::io::Result<Self> {
        let (cols, rows) = (config.cols.max(10), config.rows.max(2));
        #[cfg(windows)]
        let launched = {
            revalidate()?;
            backend::launch(&config, (cols, rows), require_strong)?
        };
        #[cfg(not(windows))]
        let launched = backend::launch(&config, (cols, rows), require_strong, revalidate)?;
        let writer = Arc::new(Mutex::new(launched.writer));

        let now = Instant::now();
        let (changes, _) = watch::channel(0);
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                parser: vt100::Parser::new(
                    NonZeroU16::new(rows).expect("session rows are clamped above zero"),
                    NonZeroU16::new(cols).expect("session columns are clamped above zero"),
                    config.scrollback_lines,
                ),
                transcript: text::Transcript::new(config.transcript_bytes, config.transcript_lines),
                stripper: text::EscapeStripper::default(),
                exit: None,
                output_closed: false,
                last_output: now,
                last_input: now,
            }),
            changes,
        });

        let read_shared = Arc::clone(&shared);
        let reply_writer = Arc::clone(&writer);
        let reader = launched.reader;
        std::thread::Builder::new()
            .name("app-session-read".into())
            .spawn(move || read_output(reader, &read_shared, &reply_writer))?;
        let wait_shared = Arc::clone(&shared);
        let (wait, after_exit) = (launched.wait, launched.after_exit);
        std::thread::Builder::new()
            .name("app-session-wait".into())
            .spawn(move || {
                let exit = wait();
                wait_shared.state().exit = Some(exit);
                wait_shared.changed();
                after_exit();
            })?;

        Ok(Self {
            shared,
            writer,
            terminal: launched.terminal,
            pid: launched.pid,
        })
    }

    pub fn pid(&self) -> Option<u32> {
        self.pid
    }

    pub fn containment(&self) -> Containment {
        self.terminal.containment()
    }

    /// Types `text`, then presses `keys`.
    pub fn send(&self, text: Option<&str>, keys: &[Key]) -> std::io::Result<()> {
        let (application_cursor, bracketed_paste) = {
            let state = self.shared.state();
            let screen = state.parser.screen();
            (screen.application_cursor(), screen.bracketed_paste())
        };
        let mut bytes = Vec::new();
        if let Some(text) = text {
            bytes.extend(keys::text_bytes(text, bracketed_paste));
        }
        for key in keys {
            bytes.extend_from_slice(key.bytes(application_cursor));
        }
        if bytes.is_empty() {
            return Ok(());
        }
        let mut writer = self.writer.lock().unwrap_or_else(|p| p.into_inner());
        writer.write_all(&bytes)?;
        writer.flush()?;
        drop(writer);
        self.shared.state().last_input = Instant::now();
        Ok(())
    }

    pub fn screen(&self) -> Screen {
        screen_of(&self.shared.state().parser)
    }

    pub fn output_since(&self, cursor: u64, max_bytes: usize) -> Output {
        let slice = self.shared.state().transcript.since(cursor, max_bytes);
        Output {
            text: slice.text,
            next: slice.next,
            truncated: slice.truncated,
        }
    }

    /// The transcript position new output will start at.
    pub fn output_end(&self) -> u64 {
        self.shared.state().transcript.end()
    }

    pub fn exit(&self) -> Option<AppExit> {
        self.shared.state().exit.clone()
    }

    /// Time since the app last printed or was typed into.
    pub fn idle_for(&self) -> Duration {
        let state = self.shared.state();
        state.last_output.max(state.last_input).elapsed()
    }

    pub fn resize(&self, cols: u16, rows: u16) -> std::io::Result<()> {
        let (rows, cols) = (rows.max(2), cols.max(10));
        self.terminal.resize(cols, rows)?;
        self.shared.state().parser.screen_mut().set_size(
            NonZeroU16::new(rows).expect("resized rows are clamped above zero"),
            NonZeroU16::new(cols).expect("resized columns are clamped above zero"),
        );
        Ok(())
    }

    /// Waits for `until` (searched in the screen and in output after `from`),
    /// for output to settle, for the app to exit, or for `max`.
    pub async fn wait(&self, from: u64, wait: &WaitFor) -> WaitOutcome {
        let mut changes = self.shared.changes.subscribe();
        let deadline = tokio::time::Instant::now() + wait.max;
        loop {
            let settle_at = {
                let state = self.shared.state();
                if let Some(until) = &wait.until {
                    let screen = screen_of(&state.parser).text();
                    let recent = state.transcript.since(from, UNTIL_WINDOW).text;
                    if until.found(&screen) || until.found(&recent) {
                        return WaitOutcome::Matched;
                    }
                }
                if state.exit.is_some() && state.output_closed {
                    return WaitOutcome::Exited;
                }
                match wait.settle {
                    Some(settle)
                        if state.transcript.end() > from
                            || state.last_output > state.last_input =>
                    {
                        let quiet = state.last_output.elapsed();
                        if quiet >= settle {
                            return WaitOutcome::Settled;
                        }
                        Some(tokio::time::Instant::now() + (settle - quiet))
                    }
                    _ => None,
                }
            };
            let wake = settle_at.map_or(deadline, |at| at.min(deadline));
            tokio::select! {
                changed = changes.changed() => {
                    if changed.is_err() {
                        return WaitOutcome::Exited;
                    }
                }
                () = tokio::time::sleep_until(wake) => {
                    if tokio::time::Instant::now() >= deadline {
                        return WaitOutcome::TimedOut;
                    }
                }
            }
        }
    }

    /// Ends the app and every process it started; true once they are proven
    /// gone.
    pub async fn stop(&self) -> bool {
        self.terminal
            .stop(exit_recorded(Arc::clone(&self.shared)))
            .await
    }
}

impl Drop for AppSession {
    /// A session dropped without [`AppSession::stop`] still takes its tree down.
    fn drop(&mut self) {
        if self.shared.state().exit.is_none() {
            self.terminal.kill_now();
        }
    }
}

fn read_output(
    mut reader: Box<dyn Read + Send>,
    shared: &Shared,
    writer: &Mutex<Box<dyn Write + Send>>,
) {
    let mut scanner = query::QueryScanner::default();
    let mut buffer = [0u8; 8192];
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(read) => read,
        };
        let pieces = scanner.scan(&buffer[..read]);
        let mut replies = Vec::new();
        {
            let mut state = shared.state();
            for piece in pieces {
                match piece {
                    query::Piece::Output(bytes) => apply_output(&mut state, &bytes),
                    query::Piece::Query(query) => {
                        let screen = state.parser.screen();
                        let size = screen.size();
                        replies.extend(
                            query.reply(screen.cursor_position(), (size.0.get(), size.1.get())),
                        );
                    }
                }
            }
            state.last_output = Instant::now();
        }
        if !replies.is_empty() {
            let mut writer = writer.lock().unwrap_or_else(|p| p.into_inner());
            let _ = writer.write_all(&replies).and_then(|()| writer.flush());
        }
        shared.changed();
    }
    let mut state = shared.state();
    let tail = scanner.flush();
    apply_output(&mut state, &tail);
    state.output_closed = true;
    drop(state);
    shared.changed();
}

fn apply_output(state: &mut State, bytes: &[u8]) {
    if bytes.is_empty() {
        return;
    }
    state.parser.process(bytes);
    let text = state.stripper.strip(bytes);
    state.transcript.push(&text);
}

/// Resolves once the program's exit is recorded.
async fn exit_recorded(shared: Arc<Shared>) -> bool {
    let mut changes = shared.changes.subscribe();
    loop {
        if shared.state().exit.is_some() {
            return true;
        }
        if changes.changed().await.is_err() {
            return false;
        }
    }
}

fn screen_of(parser: &vt100::Parser) -> Screen {
    let screen = parser.screen();
    let (rows, cols) = screen.size();
    let mut lines: Vec<String> = screen
        .rows(0, cols.get())
        .map(|row| row.trim_end().to_string())
        .collect();
    while lines.last().is_some_and(String::is_empty) {
        lines.pop();
    }
    Screen {
        rows: lines,
        cursor: screen.cursor_position(),
        size: (rows.get(), cols.get()),
        alternate: screen.alternate_screen(),
    }
}

#[cfg(not(windows))]
fn other(error: impl std::fmt::Display) -> std::io::Error {
    std::io::Error::other(error.to_string())
}

#[cfg(test)]
mod tests;
