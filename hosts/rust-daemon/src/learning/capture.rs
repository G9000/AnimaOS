//! What a conversation review sees and what it may keep. The model judges
//! meaning, in any language. The daemon checks what it can prove: that the
//! owner wrote the quoted words in that turn, that nothing looks like a
//! credential, and that a private turn stays out.

use std::sync::OnceLock;

use regex::Regex;
use serde::Deserialize;
use serde_json::Value;

use super::records::{
    valid_advice_text, CoreProposal, CoreProposalAction, CoreProposalBlock, LearningDecision,
    LearningProposal, CORE_EDIT_LIMIT,
};

/// A floor under the model's own judgment: common opt-out phrases keep a turn
/// from reaching a reviewer at all. Phrases it does not know, in any language,
/// are for the reviewer to report as `withheld`. Check the complete message
/// before truncation, since the owner can opt out at the very end.
pub(crate) fn withhold_memory(text: &str) -> bool {
    static PRIVATE: OnceLock<Regex> = OnceLock::new();
    let private = PRIVATE.get_or_init(|| {
        Regex::new(
            r"(?ix)
            \b(?:
                (?:do\s+not|don['’]?t|never|please\s+avoid|no\s+need\s+to|rather\s+you\s+didn['’]?t)\s+
                (?:want\s+you\s+to\s+)?(?:ever\s+)?(?:remember|memorize|memorise|save|store|retain|record|log|learn|
                    keep\s+(?:this|that)|write\s+(?:this|that|it)\s+down|
                    want\s+(?:this|that|it)\s+(?:saved|stored|remembered|recorded)|
                    (?:keep|put|add|write|commit)\b.{0,48}\b(?:memory|memories|notes))
                |keep\b.{0,48}\bout\s+of\s+(?:your\s+)?(?:memory|notes)
                |keep\s+(?:this|it|that)\s+private
                |forget\s+(?:this|that|what\s+I\s+just\s+said)
                |off\s+the\s+record|(?:just|keep\s+(?:it|this)|stays?)\s+between\s+us|not\s+for\s+memory
                |jangan\s+(?:simpan|ingat|catat)|no\s+(?:guardes|recuerdes)
            )\b|(?:不要|别|別|请勿|請勿)(?:保存|记住|記住|记录|記錄|存储|儲存)",
        )
        .expect("valid memory privacy cues")
    });
    let opt_out = private.find_iter(text).any(|cue| {
        // “I don't remember” and “don't forget” are not opt-outs.
        let phrase = cue.as_str().to_ascii_lowercase();
        let previous = text[..cue.start()]
            .split_whitespace()
            .rfind(|word| !word.eq_ignore_ascii_case("ever"))
            .unwrap_or_default()
            .to_ascii_lowercase();
        if phrase.starts_with("forget") {
            return !matches!(
                previous.as_str(),
                "i" | "we"
                    | "don't"
                    | "don’t"
                    | "dont"
                    | "never"
                    | "not"
                    | "can't"
                    | "can’t"
                    | "cannot"
            );
        }
        !(matches!(previous.as_str(), "i" | "we")
            && phrase.ends_with("remember")
            && !phrase.contains("want"))
    });
    opt_out || withdraws_previous(text) || contains_credentials(text)
}

/// Only an unambiguous standalone instruction can affect an earlier turn.
pub(super) fn withdraws_previous(text: &str) -> bool {
    static PREVIOUS: OnceLock<Regex> = OnceLock::new();
    PREVIOUS
        .get_or_init(|| {
            Regex::new(
                r"(?ix)^(?:please\s+)?(?:forget|(?:do\s+not|don['’]?t)\s+
                (?:save|remember|store|keep|record))\s+
                (?:what\s+I\s+just\s+(?:said|told\s+you)|my\s+(?:previous|last)\s+message)[.!]*$",
            )
            .expect("valid retrospective opt-out")
        })
        .is_match(text.trim())
}

/// Check recognizable secret formats and plain-language credential disclosures.
pub(crate) fn contains_credentials(text: &str) -> bool {
    static LABEL: OnceLock<Regex> = OnceLock::new();
    let label = LABEL.get_or_init(|| {
        Regex::new(
            r"(?ix)\b(?:password|passcode|passphrase|api[\s_-]?key|access[\s_-]?token|
                private[\s_-]?key|recovery\s+(?:code|phrase)|one[-\s]time\s+code|otp|
                pin(?:\s+code)?|secret|kata\s+laluan(?:\s+saya)?)
                (?:\s+(?:is|was|ialah)\b|\s*[:=])\s*\S
                |(?:密码|密碼|验证码|驗證碼)(?:是|为|為|[:：=])\s*\S",
        )
        .expect("valid credential labels")
    });
    label.is_match(text) || crate::logs::redact::redact_secrets(text) != text
}

/// The ledger may have cut a larger message just before an opt-out. A UTF-8
/// boundary can leave up to three bytes unused.
pub(super) fn withheld_input(text: &str) -> bool {
    text.len() >= crate::runs::MAX_RUN_INPUT_TEXT_BYTES - 3 || withhold_memory(text)
}

/// Marks text left out of the middle of a long message.
const GAP: &str = " […] ";

/// A message as the reviewer reads it, in the owner's own words. A long one
/// keeps both ends, where requests and corrections usually are.
pub(super) fn excerpt(text: &str, limit: usize) -> String {
    let text = text.trim();
    if text.len() <= limit {
        return text.to_owned();
    }
    let Some(room) = limit.checked_sub(GAP.len()) else {
        return String::new();
    };
    let head = super::evidence::bounded_text(text, room / 2);
    let mut start = text.len() - (room - room / 2);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    format!("{head}{GAP}{}", &text[start..])
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GeneratedCoreEdit {
    action: CoreProposalAction,
    block: CoreProposalBlock,
    turn: usize,
    /// The owner's words that support the edit.
    quote: String,
    /// The entry to save. The quote itself when absent.
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    old_text: Option<String>,
    /// Whether the owner said the old entry is wrong or asked for the change.
    #[serde(default)]
    stated: bool,
    reason: String,
}

/// One review's evidence, less the turns the owner wanted kept out.
pub(super) struct Evidence {
    brief: Value,
    withheld: Vec<usize>,
}

impl Evidence {
    /// A reviewer may name a private turn by number or by anchor. `None` when
    /// one is unclear: keep nothing rather than keep the wrong turn.
    pub(super) fn new(brief: &str, known: &[String], withheld: &[Value]) -> Option<Self> {
        let turn = |value: &Value| {
            let number = match value {
                Value::Number(number) => usize::try_from(number.as_u64()?).ok()?,
                Value::String(name) => match known.iter().position(|anchor| anchor == name) {
                    Some(index) => index + 1,
                    None => name.trim().parse().ok()?,
                },
                _ => return None,
            };
            (1..=known.len()).contains(&number).then_some(number)
        };
        Some(Self {
            brief: serde_json::from_str(brief).ok()?,
            withheld: withheld.iter().map(turn).collect::<Option<_>>()?,
        })
    }

    /// Whether the owner wrote these words, in this order, in this turn. Line
    /// breaks and spacing may differ.
    fn owner_wrote(&self, turn: usize, quote: &str) -> bool {
        let spaced = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
        let quote = spaced(quote);
        !self.withheld.contains(&turn)
            && quote.chars().any(char::is_alphanumeric)
            && turn
                .checked_sub(1)
                .and_then(|index| self.brief["turns"][index]["owner"]["text"].as_str())
                .is_some_and(|text| spaced(text).contains(&quote))
    }

    /// A lesson must rest on something the owner wrote in a turn it cites.
    pub(super) fn supports(&self, anchors: &[String], quote: Option<&str>) -> bool {
        let Some(turns) = self.brief["turns"].as_array() else {
            return false;
        };
        quote.is_some_and(|quote| {
            turns.iter().enumerate().any(|(index, turn)| {
                turn["anchor"]
                    .as_str()
                    .is_some_and(|anchor| anchors.iter().any(|cited| cited == anchor))
                    && self.owner_wrote(index + 1, quote)
            })
        })
    }

    fn core_proposal(&self, value: Value, known: &[String]) -> Option<LearningProposal> {
        let generated: GeneratedCoreEdit = serde_json::from_value(value).ok()?;
        let anchor = known.get(generated.turn.checked_sub(1)?)?;
        let present = |text: Option<String>| {
            text.map(|text| text.trim().to_owned())
                .filter(|text| !text.is_empty())
        };
        let quote = generated.quote.trim();
        let reason = generated.reason.trim();
        let removes = generated.action == CoreProposalAction::Remove;
        let edit = CoreProposal {
            action: generated.action,
            block: generated.block,
            text: present(generated.text).or_else(|| (!removes).then(|| quote.to_owned())),
            old_text: present(generated.old_text),
            inferred: generated.action != CoreProposalAction::Add && !generated.stated,
            error: None,
            previous_text: None,
            removed: None,
        };
        if !self.owner_wrote(generated.turn, quote)
            || !edit.well_formed()
            || !valid_advice_text(reason)
            || reason.chars().count() > 500
            || [
                Some(quote),
                Some(reason),
                edit.text.as_deref(),
                edit.old_text.as_deref(),
            ]
            .into_iter()
            .flatten()
            .any(contains_credentials)
            || edit.text.as_deref().is_some_and(|text| {
                core_lines(&self.brief, edit.block)
                    .any(|entry| entry.split_whitespace().eq(text.split_whitespace()))
            })
        {
            return None;
        }
        Some(LearningProposal {
            id: uuid::Uuid::new_v4().to_string(),
            observation: reason.to_owned(),
            suggestion: edit.describe(),
            anchors: vec![anchor.clone()],
            decision: LearningDecision::Pending,
            decision_version: 0,
            skill_draft_id: None,
            memory_id: None,
            core_edit: Some(edit),
            skill_candidate: None,
            skill_error: None,
            needs_owner: false,
        })
    }

    pub(super) fn add_core_edits(
        &self,
        proposals: &mut Vec<LearningProposal>,
        edits: Vec<Value>,
        known: &[String],
    ) {
        for value in edits.into_iter().take(CORE_EDIT_LIMIT) {
            let Some(proposal) = self.core_proposal(value, known) else {
                continue;
            };
            let text = proposal.core_edit.as_ref().and_then(|e| e.text.as_deref());
            proposals.retain(|p| p.core_edit.is_some() || Some(p.suggestion.trim()) != text);
            if !proposals.iter().any(|p| p.core_edit == proposal.core_edit) {
                proposals.push(proposal);
            }
        }
    }
}

pub(super) fn core_lines(brief: &Value, block: CoreProposalBlock) -> impl Iterator<Item = &str> {
    let heading = format!("## {} [", block.block().label());
    brief["coreMemory"]
        .as_str()
        .unwrap_or_default()
        .lines()
        .skip_while(move |line| !line.starts_with(&heading))
        .skip(1)
        .map_while(|line| line.strip_prefix("- "))
        .filter(|line| !line.starts_with("[entry hidden:"))
}

/// Free mode adds at once. It changes or removes an entry only when the owner
/// said so in a message the reviewer read in full. Anything inferred waits.
pub(super) fn automatic_edit<'a>(
    brief: &Value,
    proposal: &'a LearningProposal,
) -> Option<&'a CoreProposal> {
    let edit = proposal.core_edit.as_ref()?;
    let anchor = proposal.anchors.first()?;
    let read_in_full = || {
        brief["turns"].as_array().is_some_and(|turns| {
            turns
                .iter()
                .any(|turn| turn["anchor"] == *anchor && turn["owner"]["shortened"] == false)
        })
    };
    (edit.action == CoreProposalAction::Add || (!edit.inferred && read_in_full())).then_some(edit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_opt_out_and_recognized_credentials_precede_any_clipping() {
        for private in [
            "password: pelican-sunrise-7",
            "PIN code = 1266",
            "my API key is test-only-no-provider",
            "use ghp_123456789abcdefgh",
        ] {
            assert!(contains_credentials(private), "{private}");
        }
        for opt_out in [
            "Don’t remember this.",
            "I don't want you to remember this.",
            "I don't remember the date. Don't save this.",
            "Keep this private.",
            "Do not store it.",
            "Never save this.",
            "No need to remember this.",
            "I don't want this stored.",
            "I'd rather you didn't record that.",
            "Please don't write that down.",
            "This stays between us.",
            "Don't forget this. But don't save this turn.",
            "Please keep it out of memory.",
            "Off the record.",
            "Jangan simpan ini.",
            "请不要记住这件事。",
        ] {
            assert!(!contains_credentials(opt_out), "{opt_out}");
            let text = format!("I live in Paris. {} {opt_out}", "Some filler. ".repeat(300));
            assert!(withheld_input(&text), "{opt_out}");
        }
        assert!(!withhold_memory("I use a password manager and a PIN."));
        assert!(!withhold_memory("I work on a token budget of 4096."));
        assert!(!withhold_memory(
            "I don't remember the station. Can you check?"
        ));
        assert!(!withhold_memory("We do not remember our last booking."));
        assert!(!withhold_memory("Don’t forget this preference."));
        assert!(!withhold_memory("Please do not ever forget that date."));
        assert!(!withhold_memory("Never forget what I just said."));
    }

    #[test]
    fn a_long_message_keeps_both_ends_in_any_script() {
        assert_eq!(excerpt("  Tinggal di Ipoh.  ", 40), "Tinggal di Ipoh.");
        for (first, filler, last) in [
            ("I live in Ipoh.", "background ", "No more dairy."),
            ("我住在槟城。", "背景资料", "我不吃乳制品。"),
            ("أسكن في إربد.", "تفاصيل ", "لا آكل الألبان."),
        ] {
            let text = format!("{first}{}{last}", filler.repeat(200));
            for limit in 150..160 {
                let kept = excerpt(&text, limit);
                assert!(kept.len() <= limit);
                assert!(kept.starts_with(first) && kept.ends_with(last), "{kept}");
                assert!(kept.contains("[…]"));
            }
        }
        assert_eq!(excerpt("abcdef", 3), "");
    }
}
