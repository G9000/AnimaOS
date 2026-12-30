use super::records::BRIEF_LIMIT;
use crate::app::SharedDaemonState;
use crate::history::HistoryMessage;
use crate::routes::ApiError;
use crate::runs::{ActionDurability, ActionStatus, RunSource, RunStatus};
use anima_core::{AgentConfig, MessageRole, ModelAdapter};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::sync::Arc;

pub(super) const ACTION_LIMIT: usize = 8;

pub(super) struct CapturedSource {
    pub(super) session_id: String,
    pub(super) brief: String,
    pub(super) digest: String,
    pub(super) anchors: Vec<String>,
    /// Settled tool calls in the source run, before the brief's bound.
    pub(super) action_count: usize,
    pub(super) skill_signal: bool,
    pub(super) config: AgentConfig,
    pub(super) adapter: Arc<dyn ModelAdapter>,
}

pub(super) fn bounded_text(text: &str, limit: usize) -> String {
    let mut end = text.len().min(limit);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_string()
}

/// Resolve only the exact source run and its accepted reply, never a transcript scan.
/// History I/O happens after releasing the state read guard.
pub(super) async fn capture_source(
    state: &SharedDaemonState,
    agent_id: &str,
    run_id: &str,
) -> Result<CapturedSource, ApiError> {
    let (mut run, config, adapter, store) = {
        let guard = state.read().await;
        let runtime = guard.agents.get(agent_id).ok_or_else(ApiError::not_found)?;
        if crate::agent_runs::is_helper_config(runtime.config()) {
            return Err(ApiError::conflict("Learning review source is not eligible"));
        }
        (
            guard.runs.get(run_id).cloned(),
            runtime.config().clone(),
            guard.profile_model_adapter(),
            guard.history.store(),
        )
    };
    if run.is_none() {
        run = store
            .get_run(run_id)
            .await
            .map_err(|_| ApiError::service_unavailable("Learning source history is unavailable"))?;
    }
    let run = run
        .filter(|run| run.agent_id == agent_id)
        .ok_or_else(ApiError::not_found)?;
    // Manual and revalidated reviews also enter here, outside the normal
    // completion hook that screens automatic capture.
    if super::capture::withheld_input(&run.effective_input().text) {
        return Err(ApiError::conflict("This turn was withheld from learning"));
    }
    if run.status != RunStatus::Completed
        || run.error.is_some()
        || run.stop.is_some()
        || run.parent_run_id.is_some()
        || matches!(run.source, RunSource::Delegation | RunSource::Peer)
        || (run.action_receipts.is_empty()
            && !super::skill_evidence::correction_signal(&run.effective_input().text))
        || run.action_receipts.iter().any(|receipt| {
            receipt.status == ActionStatus::Started
                || receipt.durability != ActionDurability::Persistent
        })
    {
        return Err(ApiError::conflict(
            "Learning review requires a completed run with settled durable actions",
        ));
    }
    let reply_id = run
        .reply_message_id
        .as_deref()
        .ok_or_else(|| ApiError::conflict("Learning source has no accepted reply"))?;
    let hot = {
        let guard = state.read().await;
        if !guard.agents.contains_key(agent_id)
            || guard.sessions.get(agent_id, &run.session_id).is_none()
        {
            return Err(ApiError::not_found());
        }
        guard.agents.get(agent_id).and_then(|runtime| {
            runtime
                .messages()
                .iter()
                .find(|message| message.id == reply_id && message.room_id == run.session_id)
                .cloned()
        })
    };
    let reply = match hot {
        Some(message) => HistoryMessage {
            agent_id: agent_id.into(),
            session_id: run.session_id.clone(),
            hidden: false,
            message,
        },
        None => store
            .get_message(agent_id, &run.session_id, reply_id)
            .await
            .map_err(|_| ApiError::service_unavailable("Learning source history is unavailable"))?
            .ok_or_else(|| ApiError::conflict("Learning source reply is unavailable"))?,
    };
    let reply_run = reply
        .message
        .content
        .metadata
        .as_ref()
        .and_then(|metadata| metadata.get("runId"));
    if reply.hidden
        || reply.message.role != MessageRole::Assistant
        || !matches!(reply_run, Some(anima_core::DataValue::String(id)) if id == run_id)
        || reply.message.content.text.trim().is_empty()
        || crate::schedules::is_silent_checkin_reply(&reply.message.content.text)
    {
        return Err(ApiError::conflict("Learning source reply is not eligible"));
    }
    if super::withhold_memory(&reply.message.content.text) {
        return Err(ApiError::conflict("This turn was withheld from learning"));
    }
    let identity = json!({"runId":run.id,"agentId":run.agent_id,"sessionId":run.session_id,
        "input":run.effective_input(),"replyId":reply.message.id,"replyText":reply.message.content.text,
        "actions":run.action_receipts,"steps":run.steps,"model":run.model,"provider":run.provider});
    let digest = hex::encode(Sha256::digest(
        serde_json::to_vec(&identity).expect("JSON evidence serializes"),
    ));
    let mut anchors = vec!["input".to_string(), "reply".to_string()];
    let mut actions = Vec::new();
    for receipt in run.action_receipts.iter().take(ACTION_LIMIT) {
        if receipt.tool_call_id.len() > 256 || receipt.name.len() > 256 {
            return Err(ApiError::conflict(
                "Learning source action identity exceeds its bound",
            ));
        }
        let anchor = format!("receipt:{}", receipt.tool_call_id);
        anchors.push(anchor.clone());
        // Do not forward arbitrary argument/result bodies or attached file contents.
        let name = bounded_text(&receipt.name, 64);
        let summary = json!({"anchor":anchor,"name":name,"nameShortened":name.len()!=receipt.name.len(),
            "status":receipt.status,"durability":receipt.durability,"resultShortened":receipt.result_truncated,
            "resultContentOmitted":true});
        if summary.to_string().len() > 512 {
            return Err(ApiError::conflict(
                "Learning action summary exceeds its bound",
            ));
        }
        actions.push(summary);
    }
    let input =
        anima_core::skill_learning::safe_learning_excerpt(&run.effective_input().text, 1536);
    let reply_text =
        anima_core::skill_learning::safe_learning_excerpt(&reply.message.content.text, 3072);
    let context = super::skill_evidence::context(state, &run).await;
    let procedure_evidence: Vec<_> = run
        .action_receipts
        .iter()
        .take(ACTION_LIMIT)
        .filter_map(super::skill_evidence::procedure_evidence)
        .collect();
    let step_refs: Vec<&str> = run
        .steps
        .iter()
        .take(8)
        .filter(|step| step.step_id.len() <= 128)
        .map(|step| step.step_id.as_str())
        .collect();
    let mut brief = json!({"sourceRunId":run_id,"sessionId":run.session_id,
        "skillLearningAllowed":context.diagnosis.proof.is_some(),"skillDiagnosis":context.diagnosis,
        "skillReviewOnly":context.review_only,"skills":context.skills,"procedureEvidence":procedure_evidence,
        "input":{"anchor":"input","text":input,"shortened":input.len()!=run.effective_input().text.len()},
        "reply":{"anchor":"reply","messageId":reply_id,"text":reply_text,"shortened":reply_text.len()!=reply.message.content.text.len()},
        "actions":actions,"anchors":anchors,"receiptsShortened":run.action_receipts.len()>ACTION_LIMIT,
        "stepRefs":step_refs,"stepRefsOmitted":step_refs.len()!=run.steps.len(),
        "meaning":"Completed means an accepted reply; reported action success is not whole-task proof."});
    let mut rendered = brief.to_string();
    while rendered.len() > BRIEF_LIMIT {
        let current = brief["reply"]["text"].as_str().unwrap_or("");
        if current.is_empty() {
            return Err(ApiError::conflict("Learning evidence exceeds its bound"));
        }
        brief["reply"]["text"] = json!(bounded_text(current, current.len().saturating_sub(256)));
        brief["reply"]["shortened"] = json!(true);
        rendered = brief.to_string();
    }
    Ok(CapturedSource {
        action_count: run.action_receipts.len(),
        skill_signal: context.signal,
        session_id: run.session_id,
        brief: rendered,
        digest,
        anchors,
        config,
        adapter,
    })
}

/// The anchor a conversation brief gives one turn.
pub(super) fn turn_anchor(run_id: &str) -> String {
    format!("turn:{run_id}")
}

/// The run ids a conversation review's anchors name, oldest first.
pub(super) fn anchored_turns(anchors: &[String]) -> Vec<String> {
    anchors
        .iter()
        .filter_map(|anchor| anchor.strip_prefix("turn:"))
        .map(str::to_owned)
        .collect()
}

/// Leave room for a complete owner statement in any UTF-8 script.
const OWNER_TEXT_LIMIT: usize = 4 * crate::core_memory::ENTRY_LIMIT;
/// Below this a long owner message says too little to judge.
const OWNER_TEXT_FLOOR: usize = 512;
/// A reply is there to explain a short answer such as “yes”.
const REPLY_TEXT_LIMIT: usize = 512;
const REPLY_TEXT_FLOOR: usize = 128;

/// One counted turn: the owner's message and the agent's accepted reply.
struct Turn {
    run_id: String,
    session_id: String,
    sent_at_ms: u64,
    owner: String,
    reply_id: String,
    reply: String,
}

/// A conversation review's evidence: the agent's last counted owner turns
/// (`run_ids`, oldest first, ending with `source_run_id`) and its current core
/// memory. A turn whose run or reply is gone is left out. The digest covers
/// only the turns, so a core edit between admission and dispatch does not
/// cancel the review; the blocks in the brief are those at admission.
pub(super) async fn capture_conversation(
    state: &SharedDaemonState,
    agent_id: &str,
    source_run_id: &str,
    run_ids: &[String],
) -> Result<CapturedSource, ApiError> {
    let (config, adapter, store, memory, hot_runs) = {
        let guard = state.read().await;
        let runtime = guard.agents.get(agent_id).ok_or_else(ApiError::not_found)?;
        if crate::agent_runs::is_helper_config(runtime.config()) {
            return Err(ApiError::conflict("Learning review source is not eligible"));
        }
        let hot_runs: Vec<_> = run_ids
            .iter()
            .map(|id| guard.runs.get(id).cloned())
            .collect();
        (
            runtime.config().clone(),
            guard.profile_model_adapter(),
            guard.history.store(),
            guard.memory_handle(),
            hot_runs,
        )
    };
    let mut turns = Vec::new();
    for (run_id, hot) in run_ids.iter().zip(hot_runs) {
        let run = match hot {
            Some(run) => Some(run),
            None => store.get_run(run_id).await.map_err(|_| {
                ApiError::service_unavailable("Learning source history is unavailable")
            })?,
        };
        let Some(run) = run.filter(|run| {
            run.agent_id == agent_id
                && run.status == RunStatus::Completed
                && run.error.is_none()
                && run.stop.is_none()
        }) else {
            continue;
        };
        let Some(reply_id) = run.reply_message_id.clone() else {
            continue;
        };
        let hot = {
            let guard = state.read().await;
            guard.agents.get(agent_id).and_then(|runtime| {
                runtime
                    .messages()
                    .iter()
                    .find(|message| message.id == reply_id && message.room_id == run.session_id)
                    .cloned()
            })
        };
        let reply = match hot {
            Some(message) => Some((false, message)),
            None => store
                .get_message(agent_id, &run.session_id, &reply_id)
                .await
                .map_err(|_| {
                    ApiError::service_unavailable("Learning source history is unavailable")
                })?
                .map(|stored| (stored.hidden, stored.message)),
        };
        let Some((false, reply)) = reply else {
            continue;
        };
        let reply_run = reply.content.metadata.as_ref().and_then(|m| m.get("runId"));
        if reply.role != MessageRole::Assistant
            || !matches!(reply_run, Some(anima_core::DataValue::String(id)) if id == run_id)
            || reply.content.text.trim().is_empty()
        {
            continue;
        }
        let owner_text = run.effective_input().text.clone();
        turns.push(Turn {
            run_id: run.id,
            session_id: run.session_id,
            sent_at_ms: run.created_at_ms,
            owner: owner_text,
            reply_id,
            reply: reply.content.text,
        });
    }
    let session_id = turns
        .iter()
        .find(|turn| turn.run_id == source_run_id)
        .map(|turn| turn.session_id.clone())
        .ok_or_else(|| ApiError::conflict("Learning source reply is not eligible"))?;
    let identity: Vec<_> = turns
        .iter()
        .map(|turn| {
            json!({"runId":turn.run_id,"sessionId":turn.session_id,"input":turn.owner,
                "replyId":turn.reply_id,"replyText":turn.reply})
        })
        .collect();
    let digest = hex::encode(Sha256::digest(
        serde_json::to_vec(&json!({"agentId":agent_id,"turns":identity}))
            .expect("JSON evidence serializes"),
    ));
    let core = {
        let manager = memory.read().await;
        let (user, notes) = crate::core_memory::blocks_for(&manager, agent_id);
        format!(
            "{}{}",
            crate::core_memory::render_block(crate::core_memory::CoreBlock::User, &user),
            crate::core_memory::render_block(crate::core_memory::CoreBlock::Notes, &notes)
        )
    };
    let anchors: Vec<String> = turns.iter().map(|turn| turn_anchor(&turn.run_id)).collect();
    let brief = conversation_brief(&turns, source_run_id, &anchors, &core)?;
    Ok(CapturedSource {
        action_count: 0,
        skill_signal: false,
        session_id,
        brief,
        digest,
        anchors,
        config,
        adapter,
    })
}

fn conversation_brief(
    turns: &[Turn],
    source_run_id: &str,
    anchors: &[String],
    core: &str,
) -> Result<String, ApiError> {
    let mut core_memory = String::new();
    let mut remaining = BRIEF_LIMIT / 3;
    for line in core.lines() {
        if !line.starts_with("## ") {
            let cost = json!(line).to_string().len();
            if cost > remaining || super::contains_credentials(line) {
                continue;
            }
            remaining -= cost;
        }
        core_memory.push_str(line);
        core_memory.push('\n');
    }
    let mut owner_limit = OWNER_TEXT_LIMIT;
    let mut reply_limit = REPLY_TEXT_LIMIT;
    loop {
        let entries: Vec<_> = turns
            .iter()
            .enumerate()
            .map(|(index, turn)| {
                let withheld = super::capture::withheld_input(&turn.owner);
                let hide_reply = withheld || super::withhold_memory(&turn.reply);
                let owner = if withheld { "" } else { turn.owner.trim() };
                let reply = if hide_reply { "" } else { turn.reply.trim() };
                let part = |text: &str, whole: &str, limit| {
                    let kept = super::capture::excerpt(text, limit);
                    json!({"shortened":kept != whole.trim(),"text":kept})
                };
                json!({"turn":index + 1,"anchor":turn_anchor(&turn.run_id),"sent":sent(turn.sent_at_ms),
                    "owner":part(owner, &turn.owner, owner_limit),
                    "reply":part(reply, &turn.reply, reply_limit)})
            })
            .collect();
        if entries.iter().all(|turn| turn["owner"]["text"] == "") {
            return Err(ApiError::conflict(
                "No owner statements are eligible for review",
            ));
        }
        let rendered = json!({"kind":"conversation","sourceRunId":source_run_id,"turns":entries,
            "coreMemory":core_memory,"coreShortened":core_memory != core,"anchors":anchors,
            "meaning":"Oldest first. Only owner.text is the owner speaking. […] marks omitted text."})
        .to_string();
        if rendered.len() <= BRIEF_LIMIT {
            return Ok(rendered);
        }
        // Every message shares one cap, so short ones stay whole.
        if reply_limit > REPLY_TEXT_FLOOR {
            reply_limit /= 2;
        } else if owner_limit > OWNER_TEXT_FLOOR {
            owner_limit = (owner_limit * 7 / 8).max(OWNER_TEXT_FLOOR);
        } else if reply_limit > 0 {
            reply_limit = 0;
        } else if owner_limit > 0 {
            owner_limit /= 2;
        } else {
            return Err(ApiError::conflict("Learning evidence exceeds its bound"));
        }
    }
}

/// When the owner wrote, so “next Friday” can be kept as a date.
fn sent(at_ms: u64) -> String {
    i64::try_from(at_ms)
        .ok()
        .and_then(chrono::DateTime::from_timestamp_millis)
        .map(|at| at.format("%a %Y-%m-%d %H:%M UTC").to_string())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turns(owner: impl Fn(usize) -> String, reply: &str) -> (Vec<Turn>, Vec<String>) {
        let turns: Vec<_> = (0..10)
            .map(|i| Turn {
                run_id: format!("r{i}"),
                session_id: "s".into(),
                sent_at_ms: 1_704_067_200_000,
                owner: owner(i),
                reply_id: format!("a{i}"),
                reply: reply.into(),
            })
            .collect();
        let anchors = turns.iter().map(|turn| turn_anchor(&turn.run_id)).collect();
        (turns, anchors)
    }

    #[test]
    fn short_messages_stay_whole_beside_long_ones_with_costly_escapes() {
        let (turns, anchors) = turns(
            |i| match i {
                0 => format!("请记住，{}。", "请用无障碍通道".repeat(20)),
                _ => format!("Start {i}. {} End {i}.", "\\x".repeat(550)),
            },
            "",
        );
        let rendered = conversation_brief(&turns, "r9", &anchors, "").unwrap();
        assert!(rendered.len() <= BRIEF_LIMIT);
        let brief: serde_json::Value = serde_json::from_str(&rendered).unwrap();
        assert_eq!(brief["turns"][0]["owner"]["text"], turns[0].owner);
        assert_eq!(brief["turns"][0]["owner"]["shortened"], false);
        assert_eq!(brief["turns"][0]["sent"], "Mon 2024-01-01 00:00 UTC");
        for i in 1..10 {
            let owner = &brief["turns"][i]["owner"];
            assert_eq!(owner["shortened"], true);
            let text = owner["text"].as_str().unwrap();
            assert!(
                text.starts_with(&format!("Start {i}.")) && text.ends_with(&format!("End {i}."))
            );
        }
    }

    #[test]
    fn a_full_unicode_core_and_long_replies_leave_room_for_every_owner() {
        let (turns, anchors) = turns(
            |i| {
                format!(
                    "Gate {i} please.\n{}\n我的首选城市是槟城{i}。",
                    "Background. ".repeat(200)
                )
            },
            &"context ".repeat(300),
        );
        let entry = format!("- {}\n", "民".repeat(500));
        let core = format!(
            "## About you [1,500/1,500 chars]\n{}## Agent notes [2,500/2,500 chars]\n{}",
            entry.repeat(3),
            entry.repeat(5)
        );
        let brief = conversation_brief(&turns, "r9", &anchors, &core).unwrap();
        assert!(brief.len() <= BRIEF_LIMIT);
        assert!(brief.contains("## Agent notes"));
        let brief: serde_json::Value = serde_json::from_str(&brief).unwrap();
        assert_eq!(brief["coreShortened"], true);
        for (i, anchor) in anchors.iter().enumerate() {
            let turn = &brief["turns"][i];
            assert_eq!(turn["anchor"], *anchor);
            let text = turn["owner"]["text"].as_str().unwrap();
            assert!(text.starts_with(&format!("Gate {i} please.")), "{text}");
            assert!(
                text.ends_with(&format!("我的首选城市是槟城{i}。")),
                "{text}"
            );
        }
    }

    #[test]
    fn a_private_turn_leaves_neither_its_message_nor_its_reply() {
        let (turns, anchors) = turns(
            |i| match i {
                3 => "I live in Magenta. Don't save this.".into(),
                _ => format!("Message {i}"),
            },
            "About Magenta",
        );
        let brief = conversation_brief(&turns, "r9", &anchors, "").unwrap();
        let brief: serde_json::Value = serde_json::from_str(&brief).unwrap();
        assert_eq!(brief["turns"][3]["owner"]["text"], "");
        assert_eq!(brief["turns"][3]["reply"]["text"], "");
        assert_eq!(brief["turns"][3]["owner"]["shortened"], true);
        assert_eq!(brief["turns"][4]["reply"]["text"], "About Magenta");
    }
}
