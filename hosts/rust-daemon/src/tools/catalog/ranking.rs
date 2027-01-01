//! Relevance for `search_tools`. Each query word is weighted by how rare it is
//! in the catalog (IDF), matched against a tool's name words (and MCP identity
//! words) more strongly than its description, and compared by inflected form.
//! Compound nouns and verb particles are resolved before removing stop words.
//! Related concepts let everyday words reach tool vocabulary ("email" finds "mail",
//! "reminder" finds "automation") at reduced weight. A tool must account for a
//! minimum share of the query's weight, so requests the catalog cannot serve
//! return nothing instead of tools that share one incidental word or only a
//! verb that could act on anything ("book", "transfer").
//!
//! Exact tool names and MCP remote names are ranked by the caller before this.
use std::collections::BTreeSet;

/// A name or identity word counts this many times a description word.
const NAME_WEIGHT: f64 = 3.0;
const KEYWORD_WEIGHT: f64 = 2.0;
const DESCRIPTION_WEIGHT: f64 = 1.0;
/// Examples and caveats after the opening sentence are secondary evidence.
const DETAIL_WEIGHT: f64 = 0.5;
/// A match reached only through a related concept counts half.
const RELATED_WEIGHT: f64 = 0.5;
/// Minimum share of the query's IDF weight a tool must match.
const MIN_COVERAGE: f64 = 0.2;

const STOP_WORDS: &[&str] = &[
    "a", "about", "all", "also", "an", "and", "any", "are", "as", "at", "be", "been", "being",
    "by", "can", "could", "d", "did", "do", "does", "done", "for", "from", "he", "her", "here",
    "his", "how", "i", "if", "im", "in", "into", "is", "it", "its", "just", "let", "lets", "like",
    "ll", "m", "may", "me", "might", "must", "my", "need", "no", "not", "of", "off", "on", "one",
    "only", "or", "our", "out", "over", "please", "re", "s", "shall", "she", "should", "so",
    "some", "t", "than", "that", "the", "their", "them", "then", "there", "these", "they", "this",
    "those", "to", "up", "us", "ve", "very", "via", "want", "was", "we", "were", "what", "whats",
    "when", "where", "which", "who", "whom", "whose", "why", "will", "with", "would", "you",
    "your", "yours",
];

/// Groups of words that name the same capability. Every member reaches every
/// other member. Keep groups to general vocabulary, never to one query.
const CONCEPTS: &[&[&str]] = &[
    &["email", "mail", "mailbox", "inbox", "gmail", "outlook"],
    &["remind", "reminder", "automation", "alarm"],
    &[
        "automation",
        "recurring",
        "repeat",
        "daily",
        "weekly",
        "hourly",
        "monthly",
        "cron",
        "every",
        "schedule",
    ],
    &["meeting", "appointment", "event", "calendar", "agenda"],
    &["date", "today", "time", "clock", "timezone"],
    &[
        "math",
        "arithmetic",
        "calculate",
        "calculator",
        "multiply",
        "divide",
        "sum",
        "percent",
        "percentage",
    ],
    &["terminal", "shell", "bash", "console"],
    &["remember", "memory", "memorize", "recall", "know"],
    &["delete", "remove", "erase", "forget", "discard"],
    &["cancel", "delete"],
    &[
        "webpage", "website", "page", "web", "url", "link", "site", "internet", "online",
    ],
    &[
        "image",
        "picture",
        "photo",
        "illustration",
        "drawing",
        "draw",
        "sketch",
    ],
    &["task", "todo", "checklist"],
    &["conversation", "chat", "talk", "discuss", "discussion"],
    &["search", "find", "look", "lookup", "locate"],
    &["create", "make", "new", "add", "compose"],
    &["draft", "compose"],
    &["read", "open", "show", "view", "content", "display", "see"],
    &[
        "update",
        "change",
        "edit",
        "modify",
        "move",
        "reschedule",
        "amend",
    ],
    &["run", "execute", "start", "launch"],
    &["stop", "pause", "halt", "disable", "suspend"],
    &["resume", "enable", "unpause"],
    &["folder", "directory", "dir"],
    &["background", "bg"],
    &["app", "application"],
    &["code", "codebase", "repository", "repo"],
    &["save", "store", "write", "persist"],
    &["download", "fetch", "retrieve"],
    &["agent", "assistant", "helper", "teammate"],
    &["news", "latest"],
];

/// Ambiguous words need a matching subject in a longer query.
/// A task list can track tasks, but tracking parcels is a different capability.
const NEEDS_CONTEXT: &[&str] = &[
    "book", "browse", "cancel", "check", "click", "complete", "disable", "enable", "move", "new",
    "pause", "press", "restore", "resume", "select", "send", "share", "suspend", "text", "track",
    "transfer", "trigger", "type", "unpause",
];

/// What the ranker reads from one catalog entry.
pub(super) struct RankInput<'a> {
    pub(super) name: &'a str,
    pub(super) description: &'a str,
    pub(super) identity_words: BTreeSet<String>,
    pub(super) owner_control: bool,
}

fn words(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
}

/// Words that carry meaning: no stop words, and nothing starting with a digit
/// (quantities, dates and times are arguments, not capabilities).
fn content_words(text: &str) -> Vec<String> {
    distinct_content(words(text))
}

fn distinct_content(tokens: impl Iterator<Item = String>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    tokens
        .filter(|word| {
            !STOP_WORDS.contains(&word.as_str())
                && !word.chars().next().is_some_and(char::is_numeric)
        })
        .filter(|word| seen.insert(word.clone()))
        .collect()
}

/// Resolve short lexical units only in the query. "On" and "off" otherwise
/// disappear, leaving opposite requests with exactly the same evidence.
fn query_words(text: &str) -> Vec<String> {
    let mut tokens: Vec<_> = text
        .split(|c: char| !c.is_alphanumeric() && c != '-')
        .flat_map(|part| {
            let word = part.trim_matches('-');
            if word.eq_ignore_ascii_case("to-do") || word.eq_ignore_ascii_case("to-dos") {
                words("todo")
            } else {
                words(word)
            }
        })
        .collect();
    for i in 1..tokens.len() {
        let first = tokens[i - 1].as_str();
        let second =
            if matches!(first, "turn" | "switch") && !matches!(tokens[i].as_str(), "on" | "off") {
                tokens.len() - 1
            } else {
                i
            };
        let next = tokens.get(i + 1).map(String::as_str);
        let combined = match (first, tokens[second].as_str()) {
            ("to", "do") if matches!(next, Some("list" | "lists")) => "todo",
            ("check", "list") => "checklist",
            ("e", "mail") => "email",
            ("web", "page") => "webpage",
            ("file", "name") => "filename",
            ("screen", "shot") => "screenshot",
            ("add", "up") => "sum",
            ("turn" | "switch", "off") => "disable",
            ("turn" | "switch", "on") => "enable",
            ("call", "off") => "cancel",
            _ => continue,
        };
        tokens[i - 1] = combined.to_owned();
        tokens[second].clear();
    }
    distinct_content(tokens.into_iter().filter(|token| !token.is_empty()))
}

/// The word and its likely uninflected forms. Two words match when these
/// overlap, which avoids stemming collisions such as "notes" becoming "not".
fn forms(word: &str) -> BTreeSet<String> {
    /// A suffix-stripped base, with a restored "e" and an undoubled final
    /// consonant ("stor" -> "store", "runn" -> "run").
    fn base(base: &str, out: &mut BTreeSet<String>) {
        if base.chars().count() < 3 {
            return;
        }
        out.insert(base.to_string());
        out.insert(format!("{base}e"));
        let mut tail = base.chars().rev();
        if let (Some(last), Some(previous)) = (tail.next(), tail.next()) {
            if base.chars().count() > 3 && last == previous && !"aeiouls".contains(last) {
                out.insert(base[..base.len() - last.len_utf8()].to_string());
            }
        }
    }
    let mut out = BTreeSet::from([word.to_string()]);
    let length = word.chars().count();
    if let Some(stem) = word.strip_suffix('s').unwrap_or(word).strip_suffix("ation") {
        if stem.chars().count() >= 3 {
            out.insert(format!("{stem}ate"));
        }
    }
    if length > 4 && word.ends_with("ies") {
        out.insert(format!("{}y", &word[..word.len() - 3]));
    }
    if length > 5 && word.ends_with("ing") {
        base(&word[..word.len() - 3], &mut out);
    }
    if length > 4 && word.ends_with("ed") {
        base(&word[..word.len() - 2], &mut out);
        out.insert(word[..word.len() - 1].to_string());
    }
    if length > 4
        && ["ses", "xes", "zes", "ches", "shes"]
            .iter()
            .any(|end| word.ends_with(end))
    {
        out.insert(word[..word.len() - 2].to_string());
    }
    if length > 3 && word.ends_with('s') && !word.ends_with("ss") {
        out.insert(word[..word.len() - 1].to_string());
    }
    out
}

fn forms_of(words: impl IntoIterator<Item = String>) -> BTreeSet<String> {
    words.into_iter().flat_map(|word| forms(&word)).collect()
}

/// Native capability vocabulary, separate from long descriptions that also
/// mention limitations, arguments and related tools. These words never go
/// into the model prompt or change the dispatch name.
fn capability_words(name: &str) -> &'static str {
    match name {
        "read_file" => "open view text source contents",
        "edit_file" => "patch replace modify source code line",
        "list_dir" => "directory folder browse",
        "clarify" => "ask owner question missing details information clarify",
        "write_file" => "save create overwrite script",
        "bash" => "run program script",
        "app_start" => "interactive program",
        "app_send" => "type press keys enter",
        "bg_list" => "process",
        "grep" => "search match pattern regex mention contain lines files occurrence",
        "glob" => "filename wildcard path",
        "calculate" => "math arithmetic multiply divide subtract percentage sum",
        "get_current_time" => "date weekday timezone",
        "memory_add" => "remember memorize preference prefer fact",
        "memory_search" => "recall remember know knowledge facts preferences retrieve",
        "memory_remove" => "forget erase delete",
        "memory_update" => "correct replace revise",
        "search_conversations" => "history discussion talk earlier previous past",
        "todo_read" => "task checklist",
        "todo_write" => "task checklist track update",
        "create_automation" => "schedule remind reminder recurring alarm",
        "list_automations" => "scheduled recurring",
        "pause_automation" => "disable",
        "resume_automation" => "enable",
        "browser_observe" => "screenshot",
        "browser_act" => "click type select press scroll page button field",
        "browser_transfer" => "file",
        "calendar_list_events" => "agenda",
        "calendar_create_event" => "book meeting appointment",
        "calendar_update_event" => "reschedule move appointment",
        "calendar_delete_event" => "cancel",
        "mail_list_messages" => "inbox unread messages",
        "mail_create_draft" => "compose",
        "discord_read" => "server guild channel member role thread message",
        "discord_change" => {
            "server guild channel role thread message react poll event emoji pin moderate ban kick timeout webhook invite send photo file"
        }
        "telegram_read" => "chat group member file",
        "telegram_change" => {
            "chat group message send photo video voice sticker location poll button react pin edit delete command"
        }
        "generate_image" => "illustrate draw paint sketch",
        "show_result" => "present visual result",
        _ => "",
    }
}

struct Indexed {
    name: BTreeSet<String>,
    keywords: BTreeSet<String>,
    description: BTreeSet<String>,
    details: BTreeSet<String>,
}

impl Indexed {
    fn weight(&self, term: &BTreeSet<String>) -> f64 {
        if !self.name.is_disjoint(term) {
            NAME_WEIGHT
        } else if !self.keywords.is_disjoint(term) {
            KEYWORD_WEIGHT
        } else if !self.description.is_disjoint(term) {
            DESCRIPTION_WEIGHT
        } else if !self.details.is_disjoint(term) {
            DETAIL_WEIGHT
        } else {
            0.0
        }
    }
}

fn related(term: &BTreeSet<String>) -> BTreeSet<&'static str> {
    CONCEPTS
        .iter()
        .filter(|group| group.iter().any(|member| term.contains(*member)))
        .flat_map(|group| group.iter().copied())
        .filter(|member| !term.contains(*member))
        .collect()
}

/// Scores every entry for `query`. Returns `(index, score)` for entries that
/// qualify, unsorted; a higher score is more relevant.
pub(super) fn score(query: &str, entries: &[RankInput<'_>]) -> Vec<(usize, f64)> {
    let query = query_words(query);
    if query.is_empty() || entries.is_empty() {
        return Vec::new();
    }
    let indexed: Vec<_> = entries
        .iter()
        .map(|entry| {
            let (description, details) = entry
                .description
                .split_once(". ")
                .unwrap_or((entry.description, ""));
            Indexed {
                name: forms_of(words(entry.name).chain(entry.identity_words.iter().cloned())),
                keywords: forms_of(words(capability_words(entry.name))),
                description: forms_of(content_words(description)),
                details: forms_of(content_words(details)),
            }
        })
        .collect();
    let idf = |term: &BTreeSet<String>| -> f64 {
        let df = indexed
            .iter()
            .filter(|entry| entry.weight(term) > 0.0)
            .count();
        (1.0 + entries.len() as f64 / (1.0 + df as f64)).ln()
    };
    let mut terms = Vec::new();
    for word in &query {
        let term = forms(word);
        let weight = idf(&term);
        let mut members = Vec::new();
        for member in related(&term) {
            let member = forms(member);
            let member_weight = idf(&member);
            members.push((member, member_weight));
        }
        let needs_context = NEEDS_CONTEXT.iter().any(|word| term.contains(*word));
        terms.push((term, weight, members, needs_context));
    }
    let total: f64 = terms.iter().map(|(_, weight, ..)| weight).sum();
    indexed
        .iter()
        .enumerate()
        .filter_map(|(index, entry)| {
            let (mut score, mut covered) = (0.0, 0.0);
            let mut matched = 0;
            let mut anchored = false;
            let mut direct_anchor = false;
            let mut has_subject = false;
            for (term, weight, related, needs_context) in &terms {
                let direct_weight = entry.weight(term);
                let direct = direct_weight * weight;
                let mut primary = direct_weight >= DESCRIPTION_WEIGHT;
                let via = related
                    .iter()
                    .map(|(member, member_weight)| {
                        let strength = entry.weight(member);
                        primary |= strength >= DESCRIPTION_WEIGHT;
                        anchored |= strength > DESCRIPTION_WEIGHT;
                        strength * member_weight
                    })
                    .fold(0.0, f64::max)
                    * RELATED_WEIGHT;
                direct_anchor |= direct_weight > DESCRIPTION_WEIGHT;
                if direct > 0.0 || via > 0.0 {
                    matched += 1;
                    has_subject |= !needs_context && primary;
                }
                if direct > 0.0 {
                    score += direct.max(via);
                    covered += weight;
                } else if via > 0.0 {
                    score += via;
                    covered += weight * RELATED_WEIGHT;
                }
            }
            // A lone incidental description word in a longer request is weak
            // evidence. Keep a specific name, identity or capability match.
            let supported = if entries[index].owner_control {
                // Host controls can mention work they cannot perform. Require
                // a word in their own name or capability before suggesting one.
                direct_anchor
            } else {
                query.len() == 1 || matched >= 2 || anchored || direct_anchor
            };
            let supported = supported && (has_subject || matched == terms.len());
            (supported && score > 0.0 && covered >= total * MIN_COVERAGE).then_some((index, score))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry<'a>(name: &'a str, description: &'a str) -> RankInput<'a> {
        RankInput {
            name,
            description,
            identity_words: BTreeSet::new(),
            owner_control: false,
        }
    }

    fn top(query: &str, entries: &[RankInput<'_>]) -> Vec<String> {
        let mut ranked = score(query, entries);
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        ranked
            .into_iter()
            .map(|(index, _)| entries[index].name.to_string())
            .collect()
    }

    #[test]
    fn incidental_descriptions_do_not_turn_chat_controls_into_workspace_tools() {
        let mut control = entry(
            "inspect_skill_source",
            "Read original files from a public package",
        );
        control.owner_control = true;
        let entries = [control];
        assert!(top("read a file", &entries).is_empty());
        assert_eq!(
            top("inspect skill files", &entries),
            ["inspect_skill_source"]
        );
    }

    #[test]
    fn inflected_forms_match_without_stem_collisions() {
        assert!(!forms("events").is_disjoint(&forms("event")));
        assert!(!forms("stored").is_disjoint(&forms("store")));
        assert!(!forms("running").is_disjoint(&forms("run")));
        assert!(!forms("entries").is_disjoint(&forms("entry")));
        assert!(!forms("calculations").is_disjoint(&forms("calculate")));
        assert!(!forms("automated").is_disjoint(&forms("automation")));
        assert!(forms("notes").is_disjoint(&forms("not")));
        assert!(forms("address").is_disjoint(&forms("addres")));
    }

    #[test]
    fn stop_words_and_numbers_carry_no_weight() {
        assert_eq!(
            content_words("What is 17 percent of 240 at 5pm?"),
            ["percent"]
        );
        assert!(score(
            "what is the",
            &[entry("calculate", "Evaluate a math expression")]
        )
        .is_empty());
    }

    #[test]
    fn rare_description_words_beat_a_common_name_word() {
        let entries = [
            entry("memory_search", "Search saved memories by meaning."),
            entry("web_search", "Search the public web."),
            entry("connected_search", "Search selected sources."),
            entry("grep", "Find a regular expression in workspace files."),
        ];
        assert_eq!(
            top("regular expression search in workspace files", &entries)[0],
            "grep"
        );
    }

    #[test]
    fn related_concepts_reach_tool_vocabulary_at_reduced_weight() {
        let entries = [
            entry("read_file", "Read workspace data."),
            entry("calculate", "Evaluate an arithmetic expression."),
        ];
        assert_eq!(top("open", &entries), ["read_file"]);
        let accounts = [
            entry("mail_list_messages", "List messages in the account."),
            entry("calculate", "Evaluate an arithmetic expression."),
        ];
        assert_eq!(top("check my email", &accounts), ["mail_list_messages"]);
        let direct = score("read", &entries)[0].1;
        let related = score("open", &entries)[0].1;
        assert!(related < direct);
    }

    #[test]
    fn a_single_incidental_word_does_not_qualify() {
        let entries = [
            entry("todo_write", "Save the task list in order."),
            entry("read_file", "Read a workspace file."),
        ];
        assert!(score("order a pizza with extra cheese and olives", &entries).is_empty());
        assert!(score("order lunch", &entries).is_empty());
        assert!(score("respond to a text", &entries).is_empty());
        assert_eq!(top("open handbook.txt", &entries), ["read_file"]);
    }

    #[test]
    fn compound_nouns_survive_stop_words_and_distinguish_actions() {
        let entries = [
            entry("list_workflows", "List saved workflows and steps."),
            entry("todo_read", "Read the persisted workspace todo list."),
            entry("todo_write", "Persist the structured workspace todo list."),
            entry("write_file", "Create or overwrite a file."),
        ];
        for (query, expected) in [
            ("display my to-do list", "todo_read"),
            ("read my TO-DOS", "todo_read"),
            ("update a to do list", "todo_write"),
            ("track tasks for the move", "todo_write"),
            ("read the check-list", "todo_read"),
        ] {
            let found = top(query, &entries);
            assert_eq!(found.first().map(String::as_str), Some(expected), "{query}");
        }
        assert!(top("what to do about a flat tire", &entries).is_empty());
        assert!(top("track my parcel", &entries).is_empty());
    }

    #[test]
    fn action_phrases_require_a_supported_object() {
        let entries = [
            entry("pause_automation", "Turn off an automation."),
            entry("resume_automation", "Turn on an automation."),
            entry("calendar_delete_event", "Draft deletion of an event."),
            entry("calendar_create_event", "Draft a calendar event."),
            entry(
                "wait_worker",
                "Wait for a job. Live progress stops at timeout.",
            ),
        ];
        for (query, expected) in [
            ("switch off the reminder", "pause_automation"),
            ("switch my automation off", "pause_automation"),
            ("turn on my automation", "resume_automation"),
            ("turn the reminder on", "resume_automation"),
            ("call off the meeting", "calendar_delete_event"),
        ] {
            let found = top(query, &entries);
            assert_eq!(found.first().map(String::as_str), Some(expected), "{query}");
        }
        for query in [
            "switch off the heater",
            "turn on the oven",
            "call off the race",
            "turn off live sports",
        ] {
            assert!(top(query, &entries).is_empty(), "{query}");
        }
    }

    #[test]
    fn a_capability_beats_an_example_in_an_unrelated_description() {
        let entries = [
            entry(
                "run_program",
                "Run scripts. For example, open ledger.txt and display the contents.",
            ),
            entry("read_file", "Read workspace data."),
        ];
        assert_eq!(
            top("open ledger.txt and display the contents", &entries)[0],
            "read_file"
        );
    }

    #[test]
    fn control_vocabulary_matches_actions_without_selecting_a_provider() {
        let entries = [
            entry("browser_act", "Act on an observed node."),
            entry("browser_observe", "Observe bounded page evidence."),
            entry("browser_navigate", "Navigate to an approved URL."),
            entry("web_fetch", "Fetch public text."),
        ];
        for (query, expected) in [
            ("click the page button", "browser_act"),
            ("take a browser screen shot", "browser_observe"),
            ("scroll in the browser", "browser_act"),
        ] {
            let found = top(query, &entries);
            assert_eq!(found.first().map(String::as_str), Some(expected), "{query}");
        }
        assert!(top("click the page button", &entries[3..]).is_empty());
        for query in [
            "press the shirt",
            "click your fingers",
            "what type of flower is this",
        ] {
            assert!(top(query, &entries).is_empty(), "{query}");
        }
    }

    #[test]
    fn a_verb_without_a_matching_object_does_not_qualify() {
        let entries = [
            entry("calendar_create_event", "Create a private event."),
            entry("pause_automation", "Pause a scheduled automation."),
            entry("browser_transfer", "Download a PDF or upload an input."),
            entry("send_message", "Send a message to another agent."),
            entry("memory_remove", "Delete one selected record."),
        ];
        for query in [
            "book a hotel in Oslo",
            "pause the film",
            "transfer the domain to a new registrar",
            "sending flowers to a friend",
        ] {
            assert!(top(query, &entries).is_empty(), "{query}");
        }
        for (query, expected) in [
            ("book", "calendar_create_event"),
            ("book a meeting in Oslo", "calendar_create_event"),
            ("pause the morning automation", "pause_automation"),
            ("transfer a file", "browser_transfer"),
            ("send a message to the research agent", "send_message"),
            ("forget the nickname", "memory_remove"),
        ] {
            assert_eq!(top(query, &entries)[0], expected, "{query}");
        }
    }

    #[test]
    fn an_incidental_document_match_does_not_make_a_writer_a_reader() {
        let writer = crate::tools::ToolRegistry::new()
            .descriptor("write_file")
            .unwrap();
        let entries = [
            entry("write_file", &writer.description),
            entry("read_file", "Read a UTF-8 workspace file."),
        ];
        for query in ["read a Word document", "inspect an unfamiliar document"] {
            assert!(
                !top(query, &entries).iter().any(|name| name == "write_file"),
                "{query}"
            );
        }
        for query in ["save a document", "create a text document"] {
            assert_eq!(top(query, &entries)[0], "write_file", "{query}");
        }
    }

    #[test]
    fn terminal_session_queries_rank_the_requested_action_first() {
        use super::super::{DESCRIBE, SEARCH};
        use crate::agent_runs::tool_scope::{select, Scope};

        let names = crate::permissions::PermissionMode::Operate
            .tool_names()
            .unwrap();
        let mut config = crate::agent_runs::test_support::companion_config("Terminal");
        config.tools = Some(
            crate::tools::ToolRegistry::new()
                .resolve_descriptors(names)
                .unwrap(),
        );
        for owner_chat in [false, true] {
            let scope = Scope {
                owner_chat,
                owner_main: owner_chat,
                mcp_available: true,
                can_delegate: true,
                ..Scope::default()
            };
            let descriptors = select(&config, &[], scope);
            let entries: Vec<_> = descriptors
                .iter()
                .filter(|tool| !matches!(tool.name.as_str(), SEARCH | DESCRIBE))
                .map(|tool| entry(&tool.name, &tool.description))
                .collect();
            for (query, expected) in [
                ("start an interactive terminal application", "app_start"),
                ("send text and Enter to a running terminal app", "app_send"),
                ("stop the running terminal app", "app_stop"),
                ("stop a terminal session", "app_stop"),
                ("start a terminal program", "app_start"),
                ("read the screen of a terminal session", "app_read"),
                ("run a shell command", "bash"),
                ("run a script", "bash"),
                ("run local script or command", "bash"),
                ("run an interactive program", "app_start"),
                ("start a command and answer prompts", "app_start"),
            ] {
                assert_eq!(
                    top(query, &entries)[0],
                    expected,
                    "{query}, owner={owner_chat}"
                );
            }
        }
    }

    #[test]
    fn saving_a_script_and_running_it_are_distinct_capabilities() {
        let entries = [
            entry("bash", "Run a command in the workspace"),
            entry("write_file", "Create or overwrite a workspace file"),
            entry("read_file", "Read a workspace file"),
        ];
        assert_eq!(top("save a script", &entries)[0], "write_file");
        assert_eq!(top("run a script", &entries)[0], "bash");
        assert_eq!(top("write a text document", &entries)[0], "write_file");
    }

    #[test]
    fn native_capability_words_beat_incidental_mentions_without_creating_missing_tools() {
        let entries = [
            entry("memory_remove", "Delete one selected record."),
            entry("settings", "Do not forget to check the settings."),
            entry("search_conversations", "Look up previous discussions."),
        ];
        assert_eq!(top("forget the nickname", &entries), ["memory_remove"]);
        assert_eq!(
            top("earlier discussion", &entries)[0],
            "search_conversations"
        );
        assert!(top("forget the nickname", &entries[1..]).is_empty());
    }
}
