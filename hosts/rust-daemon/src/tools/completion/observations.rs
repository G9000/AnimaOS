//! Facts for the next owner-chat request. No extra file access or model calls.
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, OnceLock};

use anima_core::{
    AgentRuntime, DataValue, Message, Provider, ProviderResult, TaskStatus, ToolCall,
};
use async_trait::async_trait;
use sha2::{Digest, Sha256};

const MAX_SAVES: usize = 64;

type Fingerprint = [u8; 32];

#[derive(Default)]
pub(in crate::tools) struct FileObservation(OnceLock<Fingerprint>);

impl FileObservation {
    pub(in crate::tools) fn record(&self, bytes: &[u8]) {
        self.finish(Sha256::digest(bytes).into());
    }

    pub(in crate::tools) fn finish(&self, digest: Fingerprint) {
        let _ = self.0.set(digest);
    }
}

#[derive(Default)]
pub(crate) struct ActionEvidence(Mutex<Observations>);

#[derive(Default)]
struct Observations {
    round: usize,
    saves: BTreeMap<Fingerprint, Save>,
    overflow: bool,
    program: Program,
}

struct Save {
    round: usize,
    expected: Option<Fingerprint>,
    read: Option<(usize, Comparison)>,
}

// The most recent round wins. Within a batch keep the strongest warning
// regardless of the order the reads happened to finish.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Comparison {
    Matched,
    Unavailable,
    Differed,
}

#[derive(Default, PartialEq, Eq, PartialOrd, Ord)]
enum Program {
    #[default]
    None,
    Completed,
    Refused,
    Unconfirmed,
}

fn file_key(call: &ToolCall) -> Option<Fingerprint> {
    let DataValue::String(input) = call.args.get("file_path")? else {
        return None;
    };
    // Compare the exact requested name, never resolve an alias by opening a path.
    Some(Sha256::digest(input.trim().as_bytes()).into())
}

impl ActionEvidence {
    pub(in crate::tools) fn capture(&self, call: &ToolCall) -> Option<Arc<FileObservation>> {
        match call.name.as_str() {
            "edit_file" | "multi_edit" => Some(Arc::default()),
            "read_file" if !call.args.contains_key("cursor") => {
                let key = file_key(call)?;
                let state = self.0.lock().unwrap_or_else(|error| error.into_inner());
                let save = state.saves.get(&key)?;
                (save.round < state.round && save.expected.is_some()).then(Arc::default)
            }
            _ => None,
        }
    }

    pub(in crate::tools) fn settle(
        &self,
        call: &ToolCall,
        started: bool,
        status: TaskStatus,
        capture: Option<&FileObservation>,
    ) {
        let success = status == TaskStatus::Success;
        let captured = capture.and_then(|probe| probe.0.get()).copied();
        let mut state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let round = state.round;
        // A program or restore can change paths outside its arguments. A
        // refusal cannot, and a read in the same batch has no ordering proof.
        let name = call.name.as_str();
        if started
            && (matches!(name, "checkpoint_restore" | "execution_run")
                || (super::super::requires_host_execution(name) && name != "desktop_observe"))
        {
            for save in state.saves.values_mut() {
                save.read = save.read.max(Some((round, Comparison::Unavailable)));
            }
        }
        match name {
            "write_file" | "edit_file" | "multi_edit" if started => {
                let Some(key) = file_key(call) else { return };
                if state.saves.len() >= MAX_SAVES && !state.saves.contains_key(&key) {
                    state.overflow = true;
                    return;
                }
                // There is no reliable last writer for two parallel saves.
                let expected = if !success
                    || state
                        .saves
                        .get(&key)
                        .is_some_and(|save| save.round == round)
                {
                    None
                } else if name == "write_file" {
                    match call.args.get("content") {
                        Some(DataValue::String(text)) => {
                            Some(Sha256::digest(text.as_bytes()).into())
                        }
                        _ => None,
                    }
                } else {
                    captured
                };
                state.saves.insert(
                    key,
                    Save {
                        round,
                        expected,
                        read: None,
                    },
                );
            }
            "read_file" => {
                let Some(key) = file_key(call) else { return };
                let Some(save) = state.saves.get_mut(&key) else {
                    return;
                };
                if save.round >= round {
                    return;
                }
                let comparison = match (started && success, save.expected, captured) {
                    (true, Some(expected), Some(actual)) if expected == actual => {
                        Comparison::Matched
                    }
                    (true, Some(_), Some(_)) => Comparison::Differed,
                    _ => Comparison::Unavailable,
                };
                save.read = save.read.max(Some((round, comparison)));
            }
            "bash" | "execute_code" | "execution_run" => {
                let observation = match (started, success) {
                    (false, _) => Program::Refused,
                    (true, false) => Program::Unconfirmed,
                    (true, true) => Program::Completed,
                };
                if observation > state.program {
                    state.program = observation;
                }
            }
            _ => {}
        }
    }
}

impl Observations {
    fn summary(&mut self) -> String {
        self.round = self.round.saturating_add(1);
        let mut notes = Vec::new();
        if !self.saves.is_empty() {
            let (mut matched, mut differed, mut unchecked, mut uncertain) = (0, 0, 0, 0);
            for save in self.saves.values() {
                match (save.expected, save.read) {
                    (Some(_), Some((_, Comparison::Matched))) => matched += 1,
                    (Some(_), Some((_, Comparison::Differed))) => differed += 1,
                    (Some(_), _) => unchecked += 1,
                    (None, _) => uncertain += 1,
                }
            }
            if matched + differed + unchecked > 0 {
                notes.push(format!(
                    "Comparing native saves with later full reads of the same path showed {matched} matched, {differed} differed and {unchecked} unchecked. This compares bytes at read time only."
                ));
            }
            if uncertain != 0 {
                notes.push(
                    "Some paths lack a single confirmed save. Effects may have occurred.".into(),
                );
            }
            if differed != 0 {
                notes.push("The saved result may have changed. A mismatch does not authorize overwriting it.".into());
            }
        }
        if self.overflow {
            notes.push("Some additional paths could not be tracked.".into());
        }
        match std::mem::take(&mut self.program) {
            Program::None => {}
            Program::Completed => notes.push("A program call succeeded. That alone does not confirm its output or an external effect.".into()),
            Program::Refused => notes.push("A program call was refused before dispatch. Its restrictions still apply.".into()),
            Program::Unconfirmed => notes.push("A dispatched program call lacks a success receipt. Partial effects are possible. Reconcile the result before any retry.".into()),
        }
        notes.join(" ")
    }
}

#[async_trait]
impl Provider for ActionEvidence {
    fn name(&self) -> &str {
        "action_evidence"
    }
    fn description(&self) -> &str {
        "Native file comparisons and program outcomes in this owner turn"
    }
    fn refresh_each_model_request(&self) -> bool {
        true
    }
    async fn get(&self, _: &AgentRuntime, _: &Message) -> Result<ProviderResult, String> {
        let text = self
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .summary();
        Ok(ProviderResult {
            text,
            metadata: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(name: &str, file: &str) -> ToolCall {
        ToolCall {
            name: name.into(),
            id: "private-id".into(),
            args: BTreeMap::from([
                ("file_path".into(), DataValue::String(file.into())),
                ("content".into(), DataValue::String("private data".into())),
            ]),
        }
    }

    fn next(view: &ActionEvidence) -> String {
        let summary = view.0.lock().unwrap().summary();
        assert!(!summary.contains("private"));
        assert!(summary.len() < 1024);
        summary
    }

    #[test]
    fn failed_and_parallel_saves_do_not_establish_a_version_or_imply_no_effect() {
        let view = ActionEvidence::default();
        let save = call("write_file", "private-file");
        let read = call("read_file", "private-file");
        view.settle(&save, false, TaskStatus::Error, None);
        assert!(next(&view).is_empty());
        view.settle(&save, true, TaskStatus::Error, None);
        assert!(next(&view).contains("Effects may have occurred"));
        assert!(view.capture(&read).is_none());
        view.settle(&save, true, TaskStatus::Success, None);
        assert!(view.capture(&read).is_none(), "same batch");
        view.settle(&save, true, TaskStatus::Success, None);
        assert!(next(&view).contains("lack a single confirmed save"));
        assert!(view.capture(&read).is_none());
    }

    #[test]
    fn a_racing_read_cannot_confirm_a_newer_save_or_mask_a_conflict() {
        let view = ActionEvidence::default();
        let save = call("write_file", "private-file");
        let read = call("read_file", "private-file");
        view.settle(&save, true, TaskStatus::Success, None);
        assert!(next(&view).contains("1 unchecked"));
        let earlier = view.capture(&read).unwrap();
        earlier.record(b"private data");
        view.settle(&save, true, TaskStatus::Success, None);
        view.settle(&read, true, TaskStatus::Success, Some(&earlier));
        assert!(next(&view).contains("1 unchecked"));
        let later = view.capture(&read).unwrap();
        later.record(b"different");
        let matching = view.capture(&read).unwrap();
        matching.record(b"private data");
        view.settle(&read, true, TaskStatus::Success, Some(&later));
        view.settle(&read, true, TaskStatus::Success, Some(&matching));
        assert!(next(&view).contains("1 differed"));
        view.settle(&read, true, TaskStatus::Success, Some(&matching));
        assert!(next(&view).contains("1 matched"));
        view.settle(&read, true, TaskStatus::Error, Some(&matching));
        view.settle(&read, true, TaskStatus::Success, Some(&matching));
        assert!(next(&view).contains("1 unchecked"));
        view.settle(&read, true, TaskStatus::Success, Some(&matching));
        view.settle(&read, true, TaskStatus::Error, Some(&matching));
        assert!(next(&view).contains("1 unchecked"));
    }

    #[test]
    fn a_refused_incomplete_or_untrusted_read_cannot_leave_a_stale_match() {
        let view = ActionEvidence::default();
        let save = call("write_file", "private-file");
        let read = call("read_file", "private-file");
        view.settle(&save, true, TaskStatus::Success, None);
        next(&view);
        for (started, status) in [
            (false, TaskStatus::Error),
            (true, TaskStatus::Error),
            (true, TaskStatus::Success),
        ] {
            let snapshot = view.capture(&read).unwrap();
            snapshot.record(b"private data");
            view.settle(&read, true, TaskStatus::Success, Some(&snapshot));
            assert!(next(&view).contains("1 matched"));
            // Partial ranges, cursors and attachment snapshots carry no file observation.
            view.settle(&read, started, status, None);
            assert!(next(&view).contains("1 unchecked"));
        }
        let mut page = read;
        page.args
            .insert("cursor".into(), DataValue::String("start".into()));
        assert!(view.capture(&page).is_none());
    }

    #[test]
    fn dispatched_programs_can_invalidate_an_earlier_or_concurrent_match() {
        let view = ActionEvidence::default();
        let save = call("write_file", "private-file");
        let read = call("read_file", "private-file");
        let program = call("bash", "private");
        view.settle(&save, true, TaskStatus::Success, None);
        next(&view);
        let snapshot = view.capture(&read).unwrap();
        snapshot.record(b"private data");
        view.settle(&read, true, TaskStatus::Success, Some(&snapshot));
        assert!(next(&view).contains("1 matched"));
        view.settle(&program, false, TaskStatus::Error, None);
        assert!(next(&view).contains("1 matched"));
        view.settle(&program, true, TaskStatus::Error, None);
        assert!(next(&view).contains("1 unchecked"));
        view.settle(&program, true, TaskStatus::Success, None);
        view.settle(&read, true, TaskStatus::Success, Some(&snapshot));
        assert!(next(&view).contains("1 unchecked"));
        view.settle(&read, true, TaskStatus::Success, Some(&snapshot));
        assert!(next(&view).contains("1 matched"));
        view.settle(&read, true, TaskStatus::Success, Some(&snapshot));
        view.settle(&program, true, TaskStatus::Success, None);
        assert!(next(&view).contains("1 unchecked"));
    }

    #[test]
    fn per_run_observations_have_a_hard_bound_and_never_render_user_data() {
        let view = ActionEvidence::default();
        for i in 0..=MAX_SAVES {
            view.settle(
                &call("write_file", &format!("private {i}")),
                true,
                TaskStatus::Success,
                None,
            );
        }
        assert_eq!(view.0.lock().unwrap().saves.len(), MAX_SAVES);
        assert!(next(&view).contains("could not be tracked"));
    }

    #[test]
    fn program_evidence_distinguishes_refusal_success_and_uncertain_effects() {
        for name in ["bash", "execute_code", "execution_run"] {
            let view = ActionEvidence::default();
            let program = call(name, "private");
            view.settle(&program, false, TaskStatus::Error, None);
            assert!(next(&view).contains("refused before dispatch"));
            view.settle(&program, true, TaskStatus::Success, None);
            assert!(next(&view).contains("does not confirm its output"));
            view.settle(&program, true, TaskStatus::Error, None);
            view.settle(&program, true, TaskStatus::Success, None);
            assert!(next(&view).contains("Partial effects are possible"));
            assert!(next(&view).is_empty());
        }
    }
}
