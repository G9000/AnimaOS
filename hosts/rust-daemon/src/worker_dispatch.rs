use std::io;

struct Worker {
    prefix: &'static str,
    version: &'static str,
    name: &'static str,
    entry: fn() -> io::Result<()>,
}

const WORKERS: &[Worker] = &[
    Worker {
        prefix: "--document-inspection-worker-",
        version: "v1",
        name: "document inspection",
        entry: crate::document_inspection_worker_entry,
    },
    Worker {
        prefix: "--document-edit-worker-",
        version: "v1",
        name: "document edit",
        entry: crate::document_edit_worker_entry,
    },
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

/// Handles private re-execution before either binary parses CLI or host configuration.
/// Only ordinary invocations return `None`. Malformed worker arguments are terminal.
pub fn dispatch_worker() -> Option<io::Result<()>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let worker = WORKERS.iter().find(|worker| {
        args.iter()
            .any(|arg| arg.as_encoded_bytes().starts_with(worker.prefix.as_bytes()))
    })?;
    let flag = format!("{}{}", worker.prefix, worker.version);
    if args.len() != 1 || args[0] != flag.as_str() {
        return Some(Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{} worker requires exactly {flag}", worker.name),
        )));
    }
    Some((worker.entry)())
}
