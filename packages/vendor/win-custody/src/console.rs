//! Pseudoconsoles, which give a child a real terminal.
#![allow(unsafe_code)]

use std::io;
use std::os::windows::io::{AsHandle, AsRawHandle};

use windows_sys::Win32::System::Console::{
    ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, SetConsoleCtrlHandler, COORD,
    HPCON,
};

/// A terminal for one child, driven through a pair of pipes.
///
/// Attach it with [`Launch::pseudo_console`](crate::Launch::pseudo_console).
/// The console host is started by Windows on behalf of this process and is not
/// a member of the child's job. It ends when this value is dropped.
///
/// Dropping it disconnects every attached process and flushes the last output.
/// Some Windows versions block there until the output pipe is drained, so keep
/// reading the other end on another thread.
#[derive(Debug)]
pub struct PseudoConsole(HPCON);

impl PseudoConsole {
    /// Creates a console of `columns` by `rows` that reads what the user types
    /// from `input` and writes what the terminal shows to `output`. The console
    /// keeps its own copies, so the caller can close both afterwards.
    pub fn create(
        columns: u16,
        rows: u16,
        input: &impl AsHandle,
        output: &impl AsHandle,
    ) -> io::Result<Self> {
        let size = dimensions(columns, rows)?;
        let input = input.as_handle();
        let output = output.as_handle();
        let mut console: HPCON = 0;
        // SAFETY: both pipe handles are borrowed for the call and duplicated by
        // it; the out pointer is a local.
        let result = unsafe {
            CreatePseudoConsole(
                size,
                input.as_raw_handle(),
                output.as_raw_handle(),
                0,
                &mut console,
            )
        };
        check(result)?;
        Ok(Self(console))
    }

    /// Changes the size the attached processes see.
    pub fn resize(&self, columns: u16, rows: u16) -> io::Result<()> {
        let size = dimensions(columns, rows)?;
        // SAFETY: the console is live until `self` is dropped.
        check(unsafe { ResizePseudoConsole(self.0, size) })
    }

    pub(crate) fn raw(&self) -> HPCON {
        self.0
    }
}

impl Drop for PseudoConsole {
    fn drop(&mut self) {
        // SAFETY: the console was created by this value and is closed once.
        unsafe { ClosePseudoConsole(self.0) };
    }
}

/// Lets this process, and so the children it creates from now on, receive
/// Ctrl+C. A process whose parent ignored Ctrl+C starts out ignoring it too,
/// and would pass that on to a program whose terminal is typed into.
pub(crate) fn accept_ctrl_c() -> io::Result<()> {
    // SAFETY: a null handler with FALSE only clears the ignore flag; no
    // callback is registered and no memory is shared.
    if unsafe { SetConsoleCtrlHandler(None, 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn dimensions(columns: u16, rows: u16) -> io::Result<COORD> {
    match (i16::try_from(columns), i16::try_from(rows)) {
        (Ok(columns), Ok(rows)) if columns > 0 && rows > 0 => Ok(COORD {
            X: columns,
            Y: rows,
        }),
        _ => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "a console needs between 1 and 32767 columns and rows",
        )),
    }
}

/// These calls return an `HRESULT` and leave `GetLastError` unset.
fn check(result: i32) -> io::Result<()> {
    if result < 0 {
        return Err(io::Error::other(format!(
            "the console call failed with HRESULT {result:#010x}"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs::File;
    use std::io::{Read, Write};
    use std::path::PathBuf;
    use std::time::Duration;

    use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;

    use super::PseudoConsole;
    use crate::{anonymous_pipe, Job, JobLimits, Launch, WaitOutcome};

    fn cmd() -> PathBuf {
        PathBuf::from(std::env::var_os("SystemRoot").expect("SystemRoot is set"))
            .join(r"System32\cmd.exe")
    }

    #[test]
    fn a_console_child_joins_the_job_and_writes_to_the_terminal() {
        let (input, _typing) = anonymous_pipe().unwrap();
        let (shown, output) = anonymous_pipe().unwrap();
        let console = PseudoConsole::create(80, 24, &input, &output).unwrap();
        drop((input, output));
        let reader = std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = File::from(shown).read_to_end(&mut bytes);
            bytes
        });
        let job = Job::create(&JobLimits::new().kill_on_close(true)).unwrap();
        let child = Launch::new(cmd())
            .args(["/d", "/c", "echo from-the-terminal"])
            .pseudo_console(&console)
            .spawn_in_job(&job)
            .unwrap();
        assert_eq!(job.process_counts().unwrap().total, 1);
        assert_eq!(
            child.wait(Some(Duration::from_secs(10))).unwrap(),
            WaitOutcome::Signaled
        );
        console.resize(100, 30).unwrap();
        drop(console);
        let text = String::from_utf8_lossy(&reader.join().unwrap()).into_owned();
        assert!(text.contains("from-the-terminal"), "{text:?}");
    }

    #[test]
    fn typing_ctrl_c_interrupts_the_child_even_when_this_process_ignores_it() {
        // SAFETY: a null handler with TRUE only sets the ignore flag.
        assert_ne!(unsafe { SetConsoleCtrlHandler(None, 1) }, 0);
        let (input, typing) = anonymous_pipe().unwrap();
        let (shown, output) = anonymous_pipe().unwrap();
        let console = PseudoConsole::create(80, 24, &input, &output).unwrap();
        drop((input, output));
        let (ready, started) = std::sync::mpsc::channel();
        let reader = std::thread::spawn(move || {
            let mut shown = File::from(shown);
            let mut text = Vec::new();
            let mut buffer = [0; 1024];
            while let Ok(read @ 1..) = shown.read(&mut buffer) {
                text.extend_from_slice(&buffer[..read]);
                if String::from_utf8_lossy(&text).contains("127.0.0.1") {
                    let _ = ready.send(());
                }
            }
        });
        let job = Job::create(&JobLimits::new().kill_on_close(true)).unwrap();
        let child = Launch::new(cmd().with_file_name("ping.exe"))
            .args(["-n", "60", "127.0.0.1"])
            .pseudo_console(&console)
            .spawn_in_job(&job)
            .unwrap();
        started.recv_timeout(Duration::from_secs(10)).unwrap();
        File::from(typing).write_all(b"\x03").unwrap();
        assert_eq!(
            child.wait(Some(Duration::from_secs(10))).unwrap(),
            WaitOutcome::Signaled
        );
        drop(console);
        reader.join().unwrap();
    }

    #[test]
    fn a_console_child_cannot_also_receive_handles() {
        let (input, _typing) = anonymous_pipe().unwrap();
        let (_shown, output) = anonymous_pipe().unwrap();
        let console = PseudoConsole::create(80, 24, &input, &output).unwrap();
        let mut launch = Launch::new(cmd());
        launch.pseudo_console(&console);
        launch.inherit(&input).unwrap();
        let error = launch.spawn_suspended().unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
        assert!(PseudoConsole::create(0, 24, &input, &output).is_err());
    }
}
