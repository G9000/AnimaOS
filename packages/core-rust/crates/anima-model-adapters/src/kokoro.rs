//! On-device Kokoro speech. The host owns model installation and resource limits.
mod engine;

pub use engine::Engine as KokoroEngine;

use ort::{
    environment::Environment,
    ep::{ExecutionProviderDispatch, CPU},
};
use std::{io, sync::OnceLock};

/// CPU inference that frees its working memory after each run. The default
/// keeps as much as the largest run ever needed.
pub fn onnx_cpu() -> ExecutionProviderDispatch {
    CPU::default().with_arena_allocator(false).build()
}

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
