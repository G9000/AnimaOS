//! Deterministic, gating tool-call evaluations (Tier 1). No model is involved:
//! these measure what a model is given (descriptors) and what the real
//! discovery ranking returns. Live model behaviour is `tools/tool-eval`.
mod catalog_contract;
mod discovery;

use std::collections::BTreeMap;

/// Known gaps keyed by case or violation id, with a one-line reason. A listed
/// gap is reported but does not gate; a listed gap that no longer reproduces
/// fails so the list stays true.
pub(super) fn known_gaps(json: &str) -> BTreeMap<String, String> {
    let value: serde_json::Value = serde_json::from_str(json).expect("known-gap file is JSON");
    value["knownGaps"]
        .as_object()
        .expect("knownGaps object")
        .iter()
        .map(|(id, reason)| {
            let reason = reason.as_str().expect("known-gap reason is a string");
            assert!(!reason.trim().is_empty(), "{id} needs a one-line reason");
            (id.clone(), reason.to_string())
        })
        .collect()
}

/// Writes `report` to `$TOOL_EVAL_REPORT_DIR/<name>.json` when the variable is
/// set (the package scripts point it at `.cache/tool-eval`), and always prints
/// it so a plain `cargo test -- --nocapture` shows the numbers.
pub(super) fn emit_report(name: &str, report: &serde_json::Value) {
    let text = serde_json::to_string_pretty(report).expect("report serializes");
    println!("tool-eval {name} report:\n{text}");
    if let Ok(dir) = std::env::var("TOOL_EVAL_REPORT_DIR") {
        if !dir.trim().is_empty() {
            let mut dir = std::path::PathBuf::from(dir);
            if dir.is_relative() {
                // Relative to the repository root, not the crate test cwd.
                dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../..")
                    .join(dir);
            }
            std::fs::create_dir_all(&dir).expect("report directory");
            std::fs::write(dir.join(format!("{name}.json")), text).expect("report file");
        }
    }
}
