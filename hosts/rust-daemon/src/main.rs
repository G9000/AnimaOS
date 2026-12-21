use std::io;

use anima_daemon::{run_from_env, ServeOptions};

fn main() -> io::Result<()> {
    if let Some(result) = anima_daemon::dispatch_worker() {
        return result;
    }
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(run_from_env(ServeOptions::default()))
}
