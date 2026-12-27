//! On-device Kokoro speech. The host owns model installation and resource limits.
mod engine;

pub use engine::Engine as KokoroEngine;

use ort::environment::Environment;
use std::{io, sync::OnceLock};

/// ONNX Runtime allows one environment per process, even after the last
/// session is dropped. Keep it alive for both FastEmbed and voice sessions.
pub fn onnx_environment() -> io::Result<Environment> {
    static ENVIRONMENT: OnceLock<Result<Environment, String>> = OnceLock::new();
    ENVIRONMENT
        .get_or_init(|| {
            ort::init()
                .with_telemetry(false)
                .build()
                .map_err(|err| err.to_string())
        })
        .clone()
        .map_err(io::Error::other)
}
