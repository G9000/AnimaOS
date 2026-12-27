mod check_terminal;

use std::{ffi::OsString, io};

struct Worker {
    prefix: &'static str,
    version: &'static str,
    name: &'static str,
    entry: fn() -> io::Result<()>,
}

const WORKERS: &[Worker] = &[
    Worker {
        prefix: "--execution-worker-",
        version: "v1",
        name: "execution",
        entry: crate::execution_worker_entry,
    },
    Worker {
        prefix: "--document-worker-",
        version: "v2",
        name: "document",
        entry: crate::document_worker_entry,
    },
];

/// Handles private workers and the standalone terminal check before either
/// binary opens a profile. Malformed invocations must never start the daemon.
pub fn dispatch_worker() -> Option<io::Result<()>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    dispatch(&args)
}

fn dispatch(args: &[OsString]) -> Option<io::Result<()>> {
    let Some(worker) = WORKERS.iter().find(|worker| {
        args.iter()
            .any(|arg| arg.as_encoded_bytes().starts_with(worker.prefix.as_bytes()))
    }) else {
        return check_terminal::dispatch(args);
    };
    let flag = format!("{}{}", worker.prefix, worker.version);
    if args.len() != 1 || args[0] != flag.as_str() {
        return Some(Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{} worker requires exactly {flag}", worker.name),
        )));
    }
    Some((worker.entry)())
}
