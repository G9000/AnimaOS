//! The static risk table (spec §7.1), the matchers of rules and session
//! allowances, and the evaluation order (spec §7.2). Everything here is
//! pure: callers pass in the policy, rules, and allowances they read.

use anima_core::{DataValue, ToolCall};

use super::{
    ApprovalMatcher, ApprovalPolicy, ApprovalRule, MatcherKind, PolicyAction, RiskClass,
    SessionAllowance, MATCHER_KIND_NOT_FOR_TOOL, MATCHER_VALUE_INVALID, MAX_MATCHER_VALUE_CHARS,
};
use crate::connectors::chat_apps;

/// Tools that only read (spec §7.1). `load_skill` and `list_automations`
/// arrive in M5 and M6.
const READ_TOOLS: &[&str] = &[
    "memory_share_status",
    "clarify",
    crate::second_opinion::OFFER_TOOL,
    "search_tools",
    "describe_tool",
    "doctor_report",
    "doctor_repairs",
    "list_standing_intents",
    "execution_targets",
    "execution_status",
    "read_file",
    "checkpoint_list",
    "list_dir",
    "glob",
    "grep",
    "todo_read",
    "memory_search",
    "recent_memories",
    "get_current_time",
    "calculate",
    "bg_list",
    "bg_output",
    "bg_wait",
    "app_read",
    "app_list",
    "acp_read",
    "acp_list",
    "list_workspace_agents",
    "list_helper_runs",
    "wait_helper_runs",
    "calendar_list_events",
    "mail_list_messages",
    chat_apps::DISCORD_READ,
    chat_apps::TELEGRAM_READ,
    "connected_search",
    "search_conversations",
    "read_conversation_window",
    "export_chat",
    "load_skill",
    "skill_history",
    "list_automations",
    "list_workflows",
    "list_workflow_templates",
    "read_tool_result",
    "list_results",
    "check_automation_status",
];
/// Tools that change files or records. Applying an account draft is a separate action.
const WRITE_TOOLS: &[&str] = &[
    "clear_main_chat",
    "rename_chat",
    "manage_chat_goal",
    "change_look",
    "set_agent_talk",
    "change_personality",
    "about_me",
    "compact_chat",
    "show_result",
    "write_file",
    "doctor_repair",
    "doctor_undo",
    "create_standing_intent",
    "update_standing_intent",
    "cancel_standing_intent",
    "undo_standing_intent",
    "checkpoint_restore",
    "edit_file",
    "multi_edit",
    "todo_write",
    "todo_list",
    "memory_add",
    "memory_share",
    "core_memory",
    "memory_update",
    "memory_remove",
    "memory_consolidate",
    "propose_skill",
    "import_skill",
    "remove_skill",
    "undo_skill",
    "save_workflow_template",
    crate::tools::PLAN_TOOL,
    "create_automation",
    "pause_automation",
    "update_automation",
    "resume_automation",
    "delete_automation",
    "complete_reminder",
    "snooze_reminder",
    "mail_create_draft",
    "calendar_create_event",
    "calendar_update_event",
    "calendar_delete_event",
    // A coding agent's edit, delete or move request (ACP), judged as a write.
    "acp_edit",
];
const EXEC_TOOLS: &[&str] = &[
    "manage_skill_runtime",
    "manage_skill_setup",
    "manage_mcp",
    "create_workflow",
    "run_workflow_template",
    "execute_code",
    "execution_run",
    // Why: one tool reaches everything from a reaction to a ban, so it is
    // judged like a command and rules can cover one kind of action.
    chat_apps::DISCORD_CHANGE,
    chat_apps::TELEGRAM_CHANGE,
    "bash",
    "bg_start",
    "bg_stop",
    "browser_navigate",
    "browser_observe",
    "browser_act",
    "browser_transfer",
    "desktop_observe",
    "desktop_act",
    "app_start",
    "app_send",
    "app_stop",
    "acp_start",
    "acp_prompt",
    "acp_cancel",
    "acp_stop",
    // A coding agent's command request (ACP), and anything it asks that
    // has no narrower class.
    "acp_execute",
    "acp_other",
];
const NETWORK_TOOLS: &[&str] = &[
    crate::tools::account_action::NAME,
    "inspect_skill_source",
    "web_fetch",
    "web_search",
    "acp_fetch",
    "generate_image",
    "edit_image",
];

#[test]
fn m83_anonymous_search_uses_ordinary_network_approval_class() {
    assert_eq!(risk_class("web_search"), RiskClass::Network);
    assert_eq!(matcher_kinds("web_search"), &[MatcherKind::Any]);
}
const DELEGATE_TOOLS: &[&str] = &[
    "trigger_automation",
    "delegate_to_agent",
    "spawn_helper",
    "dissolve_helpers",
    "spawn_helper_async",
    "spawn_helpers",
    "steer_helper",
    "stop_helper",
    "send_message",
    "broadcast_message",
];

/// Characters that chain, substitute, or redirect in a shell. A command
/// holding any of them never matches a command-prefix rule or allowance, so
/// "Always allow `git status`" cannot approve `git status; rm -rf ~`.
const SHELL_OPERATORS: &[char] = &[';', '&', '|', '`', '$', '>', '<', '(', ')', '\n', '\r'];

/// Characters that quote, escape, glob, or expand in a shell. A prefix word
/// holding one reads differently to the shell than to a whitespace split
/// (`"./run` against `"./run evil.sh"`), so such a prefix never matches.
const SHELL_WORD_SPECIALS: &[char] = &['\'', '"', '\\', '*', '?', '[', ']', '{', '}', '~', '#'];

/// Commands that run their arguments as another command, so a suggested
/// prefix of one would approve anything.
const WRAPPER_COMMANDS: &[&str] = &[
    "sh",
    "bash",
    "zsh",
    "dash",
    "env",
    "sudo",
    "doas",
    "xargs",
    "time",
    "nice",
    "nohup",
    "timeout",
    "exec",
    "eval",
    "command",
    "builtin",
    "source",
    ".",
    "python",
    "node",
    "bun",
    "deno",
    "ruby",
    "perl",
    "php",
    "cmd",
    "powershell",
    "pwsh",
    "!",
    "coproc",
    "trap",
    "su",
    "ksh",
    "mksh",
    "fish",
    "csh",
    "tcsh",
    "busybox",
    "py",
    "pythonw",
    "nodejs",
    "npx",
    "bunx",
    "pnpx",
    "tsx",
    "ts-node",
    "wsl",
    "ssh",
    "watch",
    "setsid",
    "stdbuf",
    "chroot",
    "nsenter",
    "strace",
    "find",
    "awk",
    "gawk",
];

/// What a call needs before it runs (spec §7.2).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Verdict {
    Allow,
    Ask,
    Deny,
}

const TABLE: [(&[&str], RiskClass); 5] = [
    (READ_TOOLS, RiskClass::Read),
    (WRITE_TOOLS, RiskClass::Write),
    (EXEC_TOOLS, RiskClass::Exec),
    (NETWORK_TOOLS, RiskClass::Network),
    (DELEGATE_TOOLS, RiskClass::Delegate),
];

fn named_class(tool: &str) -> Option<RiskClass> {
    TABLE
        .iter()
        .find(|(tools, _)| tools.contains(&tool))
        .map(|(_, class)| *class)
}

/// Names that are judged like tools but never run as one: what a coding
/// agent asks to do over ACP. Rules may name them.
pub(crate) const PERMISSION_ONLY_TOOLS: &[&str] =
    &["acp_edit", "acp_execute", "acp_fetch", "acp_other"];

/// A tool's class; one the table does not name is `exec` (spec §7.1).
pub(crate) fn risk_class(tool: &str) -> RiskClass {
    named_class(tool).unwrap_or(RiskClass::Exec)
}

/// Whether the table names `tool` itself rather than defaulting it; the
/// test that every registered tool is classified uses it.
#[cfg(test)]
pub(crate) fn is_classified(tool: &str) -> bool {
    named_class(tool).is_some()
}

/// The matcher kinds a rule or allowance for `tool` may use, the narrowest
/// first. One-time-only tools have no reusable matchers.
pub(crate) fn matcher_kinds(tool: &str) -> &'static [MatcherKind] {
    match tool {
        name if crate::tools::desktop::is_tool(name) => &[],
        "bash"
        | "bg_start"
        | "app_start"
        | "acp_start"
        | "acp_execute"
        | chat_apps::DISCORD_CHANGE
        | chat_apps::TELEGRAM_CHANGE => &[MatcherKind::CommandPrefix, MatcherKind::Any],
        "write_file" | "edit_file" | "multi_edit" | "acp_edit" => {
            &[MatcherKind::PathGlob, MatcherKind::Any]
        }
        "web_fetch" | "acp_fetch" => &[MatcherKind::Domain, MatcherKind::Any],
        _ => &[MatcherKind::Any],
    }
}

/// A string argument trimmed the way the tools trim it before use, so a
/// matcher judges the value the tool will act on.
fn string_arg<'a>(call: &'a ToolCall, key: &str) -> Option<&'a str> {
    match call.args.get(key) {
        Some(DataValue::String(value)) => Some(value.trim()),
        _ => None,
    }
}

/// Whether `matcher` covers `call`; a kind that does not fit the tool
/// covers nothing.
pub(crate) fn matcher_matches(matcher: &ApprovalMatcher, call: &ToolCall) -> bool {
    if !matcher_kinds(&call.name).contains(&matcher.kind) {
        return false;
    }
    match matcher.kind {
        MatcherKind::Any => true,
        MatcherKind::CommandPrefix if chat_apps::is_change(&call.name) => {
            chat_apps::approval_action(call)
                .is_some_and(|action| command_has_prefix(&action, &matcher.value))
        }
        MatcherKind::CommandPrefix => string_arg(call, "command")
            .is_some_and(|command| command_has_prefix(command, &matcher.value)),
        MatcherKind::PathGlob => {
            string_arg(call, "file_path").is_some_and(|path| path_matches(&matcher.value, path))
        }
        MatcherKind::Domain => {
            string_arg(call, "url").is_some_and(|url| url_in_domain(url, &matcher.value))
        }
    }
}

/// A character bash does not split words on but Rust's whitespace split
/// does (U+00A0, vertical tab, U+2028, ...), or a control character.
fn has_odd_whitespace(text: &str) -> bool {
    text.chars()
        .any(|c| c != ' ' && c != '\t' && (c.is_whitespace() || c.is_control()))
}

/// Words as bash splits them: on space and tab only.
fn shell_words(text: &str) -> impl Iterator<Item = &str> {
    text.split([' ', '\t']).filter(|word| !word.is_empty())
}

/// Whether a prefix's words mean to the shell what they mean to the split.
fn prefix_words_are_plain(prefix: &str) -> bool {
    !prefix.contains(SHELL_OPERATORS)
        && !has_odd_whitespace(prefix)
        && shell_words(prefix).all(|word| !word.contains(SHELL_WORD_SPECIALS))
}

/// Whether `command`'s first words are `prefix`'s words, and `command`
/// holds no shell operator. Commands with odd whitespace and prefixes with
/// quoting, globbing, or odd whitespace never match.
pub(crate) fn command_has_prefix(command: &str, prefix: &str) -> bool {
    if command.contains(SHELL_OPERATORS) || has_odd_whitespace(command) {
        return false;
    }
    if !prefix_words_are_plain(prefix) {
        return false;
    }
    let prefix = shell_words(prefix).collect::<Vec<_>>();
    let words = shell_words(command).collect::<Vec<_>>();
    !prefix.is_empty() && words.len() >= prefix.len() && words[..prefix.len()] == prefix[..]
}

/// A workspace-relative path's components, or `None` for an absolute path,
/// one that climbs with `..`, one naming a drive, or one with a component
/// that starts or ends in whitespace. The path is trimmed first, as the
/// tools trim it.
fn relative_components(path: &str) -> Option<Vec<&str>> {
    let path = path.trim();
    if path.starts_with(['/', '\\']) {
        return None;
    }
    let mut components = Vec::new();
    for component in path.split(['/', '\\']) {
        match component {
            "" | "." => {}
            ".." => return None,
            component if component.contains(':') || component != component.trim() => return None,
            component => components.push(component),
        }
    }
    (!components.is_empty()).then_some(components)
}

/// Whether `path` matches `glob`: `*` and `?` within a component, `**`
/// across any number of components. Absolute and climbing paths never match.
pub(crate) fn path_matches(glob: &str, path: &str) -> bool {
    match (relative_components(glob), relative_components(path)) {
        (Some(mut pattern), Some(path)) => {
            pattern.dedup_by(|a, b| *a == "**" && *b == "**");
            segments_match(&pattern, &path)
        }
        _ => false,
    }
}

/// Dynamic programming over (pattern segment, path component), so a glob
/// with many `**` stays O(pattern x path).
fn segments_match(pattern: &[&str], path: &[&str]) -> bool {
    let width = path.len() + 1;
    // matches[i * width + j]: pattern[i..] matches path[j..].
    let mut matches = vec![false; (pattern.len() + 1) * width];
    matches[pattern.len() * width + path.len()] = true;
    for i in (0..pattern.len()).rev() {
        for j in (0..=path.len()).rev() {
            matches[i * width + j] = if pattern[i] == "**" {
                matches[(i + 1) * width + j] || (j < path.len() && matches[i * width + j + 1])
            } else {
                j < path.len()
                    && component_matches(pattern[i], path[j])
                    && matches[(i + 1) * width + j + 1]
            };
        }
    }
    matches[0]
}

/// `*` matches any run of characters and `?` exactly one, within a component.
fn component_matches(pattern: &str, text: &str) -> bool {
    let pattern = pattern.chars().collect::<Vec<_>>();
    let text = text.chars().collect::<Vec<_>>();
    let (mut at, mut read) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while read < text.len() {
        if at < pattern.len() && (pattern[at] == '?' || pattern[at] == text[read]) {
            at += 1;
            read += 1;
        } else if at < pattern.len() && pattern[at] == '*' {
            star = Some((at, read));
            at += 1;
        } else if let Some((star_at, star_read)) = star {
            at = star_at + 1;
            read = star_read + 1;
            star = Some((star_at, star_read + 1));
        } else {
            return false;
        }
    }
    pattern[at..].iter().all(|character| *character == '*')
}

/// The lowercase host of an `http`/`https` URL, or `None` for another
/// scheme, an unparsable URL, or an IP-literal host (domains never cover
/// those).
fn http_host(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed.domain()?.trim_end_matches('.').to_ascii_lowercase();
    (!host.is_empty()).then_some(host)
}

/// Whether `url` is an `http`/`https` URL on `domain` or a subdomain of it.
/// The port is ignored: the rule trusts the host.
pub(crate) fn url_in_domain(url: &str, domain: &str) -> bool {
    let domain = domain.trim().trim_end_matches('.').to_ascii_lowercase();
    is_domain(&domain)
        && http_host(url)
            .is_some_and(|host| host == domain || host.ends_with(&format!(".{domain}")))
}

/// Whether the command's first word runs its arguments as another command
/// (a shell, an interpreter, `sudo`, `env VAR=x`, ...).
fn is_wrapper(word: &str) -> bool {
    let name = word.rsplit('/').next().unwrap_or(word).to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    WRAPPER_COMMANDS.contains(&name)
        || name.contains('=')
        || name
            .strip_prefix("python")
            .is_some_and(|version| version.chars().all(|c| c.is_ascii_digit() || c == '.'))
}

/// The command's first word, plus its second when that reads as a
/// subcommand (`git status`, `npm test`), cut at the first shell operator.
/// Empty when the first word quotes, globs, has odd whitespace, or wraps
/// another command.
fn command_suggestion(command: &str) -> String {
    let head = command.split(SHELL_OPERATORS).next().unwrap_or_default();
    let mut words = shell_words(head);
    let Some(first) = words.next() else {
        return String::new();
    };
    if first.contains(SHELL_WORD_SPECIALS) || has_odd_whitespace(first) || is_wrapper(first) {
        return String::new();
    }
    let mut prefix = first.to_string();
    if let Some(second) = words.next() {
        let subcommand = second
            .chars()
            .next()
            .is_some_and(|character| character.is_ascii_alphabetic())
            && second.chars().all(|character| {
                character.is_ascii_alphanumeric() || matches!(character, '-' | '_')
            });
        if subcommand {
            prefix.push(' ');
            prefix.push_str(second);
        }
    }
    prefix
}

/// The file's folder and everything under it, or the file itself at the
/// root; empty when the path is not a plain relative one.
fn path_suggestion(path: &str) -> String {
    match relative_components(path) {
        Some(components) if components.iter().any(|c| c.contains(['*', '?'])) => String::new(),
        Some(components) if components.len() > 1 => {
            format!("{}/**", components[..components.len() - 1].join("/"))
        }
        Some(components) => components[0].to_string(),
        None => String::new(),
    }
}

/// What "Always allow" and "Allow for this session" cover unless the owner
/// edits it (spec §7.3 `suggestedMatcher`): the narrowest kind the tool
/// takes, filled from the call. When no safe value can be derived the value
/// is empty and the kind stays the tool's own, never `any`; the console
/// offers no scoped decision for an empty value.
pub(crate) fn suggested_matcher(call: &ToolCall) -> ApprovalMatcher {
    let Some(&kind) = matcher_kinds(&call.name).first() else {
        // Recorded requests retain a nonoptional suggestion. No matcher can be applied.
        return ApprovalMatcher::any();
    };
    let value = match kind {
        MatcherKind::CommandPrefix if chat_apps::is_change(&call.name) => {
            chat_apps::approval_action(call)
        }
        MatcherKind::CommandPrefix => string_arg(call, "command").map(command_suggestion),
        MatcherKind::PathGlob => string_arg(call, "file_path").map(path_suggestion),
        MatcherKind::Domain => string_arg(call, "url").and_then(http_host),
        MatcherKind::Any => return ApprovalMatcher::any(),
    };
    let candidate = ApprovalMatcher {
        kind,
        value: value.unwrap_or_default(),
    };
    validate_matcher(&call.name, &candidate).unwrap_or(ApprovalMatcher {
        kind,
        value: String::new(),
    })
}

/// A registrable-looking domain: two or more non-empty labels of letters,
/// digits and hyphens, the last starting with a letter (so never an IP).
fn is_domain(value: &str) -> bool {
    let value = value.trim_end_matches('.');
    let mut labels = value.split('.').collect::<Vec<_>>();
    labels.len() >= 2
        && labels.iter().all(|label| !label.is_empty())
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '.'))
        && labels
            .pop()
            .and_then(|label| label.chars().next())
            .is_some_and(|character| character.is_ascii_alphabetic())
}

/// An owner's matcher for `tool`, normalized, or why it is refused.
pub(crate) fn validate_matcher(
    tool: &str,
    matcher: &ApprovalMatcher,
) -> Result<ApprovalMatcher, &'static str> {
    if !matcher_kinds(tool).contains(&matcher.kind) {
        return Err(MATCHER_KIND_NOT_FOR_TOOL);
    }
    let value = matcher.value.trim();
    let value = match matcher.kind {
        MatcherKind::Any => return Ok(ApprovalMatcher::any()),
        _ if value.is_empty() || value.chars().count() > MAX_MATCHER_VALUE_CHARS => {
            return Err(MATCHER_VALUE_INVALID)
        }
        MatcherKind::CommandPrefix if prefix_words_are_plain(value) => {
            shell_words(value).collect::<Vec<_>>().join(" ")
        }
        MatcherKind::PathGlob if relative_components(value).is_some() => value.to_string(),
        MatcherKind::Domain if is_domain(value) => value.trim_end_matches('.').to_ascii_lowercase(),
        _ => return Err(MATCHER_VALUE_INVALID),
    };
    Ok(ApprovalMatcher {
        kind: matcher.kind,
        value,
    })
}

/// Spec §7.2's order: a class `deny` is denied; a matching rule or session
/// allowance is allowed; a class `ask` asks; everything else is allowed.
/// Read-class tools are always allowed.
pub(crate) fn evaluate(
    policy: &ApprovalPolicy,
    rules: &[&ApprovalRule],
    allowances: &[SessionAllowance],
    call: &ToolCall,
) -> Verdict {
    let Some(action) = policy.action(risk_class(&call.name)) else {
        return Verdict::Allow;
    };
    if action == PolicyAction::Deny {
        return Verdict::Deny;
    }
    let covered = rules
        .iter()
        .any(|rule| rule.tool == call.name && matcher_matches(&rule.matcher, call))
        || allowances.iter().any(|allowance| {
            allowance.tool == call.name && matcher_matches(&allowance.matcher, call)
        });
    // A plan exists to be seen: it asks even where its class is allowed,
    // unless the owner chose "Always allow" for plans.
    if call.name == crate::tools::PLAN_TOOL {
        return if covered {
            Verdict::Allow
        } else {
            Verdict::Ask
        };
    }
    if covered || action == PolicyAction::Allow {
        Verdict::Allow
    } else {
        Verdict::Ask
    }
}

/// Blocked commands always fail. Hard-to-undo commands require a matching grant
/// or Unrestricted mode with an allowing policy. The run gate owns Plan review.
pub(crate) fn evaluate_with_floor(
    policy: &ApprovalPolicy,
    rules: &[&ApprovalRule],
    allowances: &[SessionAllowance],
    call: &ToolCall,
    autonomy: &super::autonomy::AgentAutonomy,
) -> Verdict {
    use super::autonomy::{command_of, floor, Floor};
    let covered = || {
        rules
            .iter()
            .any(|rule| rule.tool == call.name && matcher_matches(&rule.matcher, call))
            || allowances.iter().any(|allowance| {
                allowance.tool == call.name && matcher_matches(&allowance.matcher, call)
            })
    };
    let hard_to_undo = || match evaluate(policy, rules, allowances, call) {
        Verdict::Deny => Verdict::Deny,
        Verdict::Allow if autonomy.mode == super::autonomy::AutonomyMode::Unrestricted => {
            Verdict::Allow
        }
        _ if covered() => Verdict::Allow,
        _ => Verdict::Ask,
    };
    if let Some(command) = command_of(call) {
        match floor(command, autonomy) {
            Floor::Blocked(_) => return Verdict::Deny,
            Floor::Dangerous(_) => return hard_to_undo(),
            Floor::Ordinary => {}
        }
    }
    if chat_apps::is_hard_to_undo(call) {
        return hard_to_undo();
    }
    if call.name == crate::tools::PLAN_TOOL && autonomy.is_free() {
        return match policy.action(risk_class(&call.name)) {
            Some(PolicyAction::Deny) => Verdict::Deny,
            Some(PolicyAction::Ask) if !covered() => Verdict::Ask,
            _ => Verdict::Allow,
        };
    }
    evaluate(policy, rules, allowances, call)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use anima_core::{DataValue, ToolCall};

    use super::*;
    use crate::approvals::{
        ApprovalMatcher, ApprovalPolicy, ApprovalRule, MatcherKind, PolicyAction, RiskClass,
        SessionAllowance, MATCHER_KIND_NOT_FOR_TOOL, MATCHER_VALUE_INVALID,
    };

    fn call(name: &str, args: &[(&str, &str)]) -> ToolCall {
        ToolCall {
            id: "call-1".into(),
            name: name.into(),
            args: args
                .iter()
                .map(|(key, value)| (key.to_string(), DataValue::String(value.to_string())))
                .collect::<BTreeMap<_, _>>(),
        }
    }

    fn matcher(kind: MatcherKind, value: &str) -> ApprovalMatcher {
        ApprovalMatcher {
            kind,
            value: value.into(),
        }
    }

    fn rule(tool: &str, matcher: ApprovalMatcher) -> ApprovalRule {
        ApprovalRule {
            id: "rule-1".into(),
            agent_id: "agent-1".into(),
            tool: tool.into(),
            matcher,
            created_at_ms: 1,
            from_approval_id: None,
        }
    }

    #[test]
    fn the_table_classes_the_tools_spec_7_1_lists() {
        for (class, tools) in [
            (
                RiskClass::Read,
                &[
                    "read_file",
                    "list_dir",
                    "glob",
                    "grep",
                    "todo_read",
                    "memory_search",
                    "recent_memories",
                    "get_current_time",
                    "calculate",
                    "bg_list",
                    "bg_output",
                    "bg_wait",
                    "list_workspace_agents",
                    "list_helper_runs",
                    "calendar_list_events",
                    "mail_list_messages",
                    "search_conversations",
                    "read_conversation_window",
                    "load_skill",
                    "list_automations",
                ][..],
            ),
            (
                RiskClass::Write,
                &[
                    "write_file",
                    "edit_file",
                    "multi_edit",
                    "todo_write",
                    "todo_list",
                    "memory_add",
                    "memory_update",
                    "propose_skill",
                    "create_automation",
                    "pause_automation",
                    "complete_reminder",
                    "snooze_reminder",
                    "mail_create_draft",
                    "calendar_create_event",
                    "calendar_update_event",
                    "calendar_delete_event",
                ][..],
            ),
            (RiskClass::Exec, &["bash", "bg_start", "bg_stop"][..]),
            (RiskClass::Network, &["web_fetch", "web_search"][..]),
            (
                RiskClass::Delegate,
                &[
                    "delegate_to_agent",
                    "spawn_helper",
                    "spawn_helper_async",
                    "steer_helper",
                    "stop_helper",
                    "send_message",
                    "broadcast_message",
                ][..],
            ),
        ] {
            for tool in tools {
                assert_eq!(risk_class(tool), class, "{tool}");
                assert!(is_classified(tool), "{tool}");
            }
        }
    }

    #[test]
    fn an_unknown_tool_is_exec() {
        assert_eq!(risk_class("teleport"), RiskClass::Exec);
        assert!(!is_classified("teleport"));
    }

    #[test]
    fn every_registered_tool_has_an_explicit_class() {
        for tool in crate::tools::ToolRegistry::new().tool_names() {
            assert!(
                is_classified(&tool),
                "classify {tool} in approvals/policy.rs"
            );
        }
    }

    /// A tripwire on tool names only, not on reachability: policies and rules
    /// change only through the owner-authorized routes (spec §7.2), and those
    /// are reachable only through an exec call (see M4 Task 7's Limits).
    #[test]
    fn no_tool_is_named_after_approvals() {
        for tool in crate::tools::ToolRegistry::new().tool_names() {
            assert!(
                !tool.contains("approval") && !tool.contains("policy"),
                "{tool} must not reach approval state"
            );
        }
    }

    #[test]
    fn the_default_policy_asks_only_before_exec() {
        let policy = ApprovalPolicy::default();
        assert_eq!(policy.action(RiskClass::Read), None);
        assert_eq!(policy.action(RiskClass::Write), Some(PolicyAction::Allow));
        assert_eq!(policy.action(RiskClass::Exec), Some(PolicyAction::Ask));
        assert_eq!(policy.action(RiskClass::Network), Some(PolicyAction::Allow));
        assert_eq!(
            policy.action(RiskClass::Delegate),
            Some(PolicyAction::Allow)
        );
        assert_eq!(
            policy.with(RiskClass::Read, PolicyAction::Deny),
            policy,
            "read-class tools have no policy entry"
        );
    }

    #[test]
    fn memory_remove_is_write_and_obeys_existing_allow_ask_deny_policy() {
        let remove = call(
            "memory_remove",
            &[("id", "fact-1"), ("expected_content", "exact fact")],
        );
        assert_eq!(risk_class(&remove.name), RiskClass::Write);
        assert_eq!(
            evaluate(&ApprovalPolicy::default(), &[], &[], &remove),
            Verdict::Allow
        );
        for (action, expected) in [
            (PolicyAction::Allow, Verdict::Allow),
            (PolicyAction::Ask, Verdict::Ask),
            (PolicyAction::Deny, Verdict::Deny),
        ] {
            assert_eq!(
                evaluate(
                    &ApprovalPolicy::default().with(RiskClass::Write, action),
                    &[],
                    &[],
                    &remove
                ),
                expected
            );
        }
    }

    #[test]
    fn personality_changes_follow_owner_write_policy_without_a_default_prompt() {
        let edit = call("change_personality", &[("action", "change")]);
        let default = ApprovalPolicy::default();
        assert_eq!(evaluate(&default, &[], &[], &edit), Verdict::Allow);
        assert_eq!(
            evaluate(
                &default.with(RiskClass::Write, PolicyAction::Deny),
                &[],
                &[],
                &edit
            ),
            Verdict::Deny
        );
    }

    #[test]
    fn memory_consolidate_is_write_and_obeys_existing_allow_ask_deny_policy() {
        let consolidate = call("memory_consolidate", &[("content", "proposed summary")]);
        assert_eq!(risk_class(&consolidate.name), RiskClass::Write);
        for (action, expected) in [
            (PolicyAction::Allow, Verdict::Allow),
            (PolicyAction::Ask, Verdict::Ask),
            (PolicyAction::Deny, Verdict::Deny),
        ] {
            assert_eq!(
                evaluate(
                    &ApprovalPolicy::default().with(RiskClass::Write, action),
                    &[],
                    &[],
                    &consolidate
                ),
                expected
            );
        }
    }

    #[test]
    fn evaluation_follows_deny_then_rules_then_ask() {
        let ask_all = ApprovalPolicy {
            write: PolicyAction::Ask,
            exec: PolicyAction::Ask,
            network: PolicyAction::Ask,
            delegate: PolicyAction::Ask,
        };
        let deny_all = ApprovalPolicy {
            write: PolicyAction::Deny,
            exec: PolicyAction::Deny,
            network: PolicyAction::Deny,
            delegate: PolicyAction::Deny,
        };
        let remember = call("memory_add", &[("content", "the plan")]);
        let covering = rule("memory_add", ApprovalMatcher::any());
        let allowance = SessionAllowance {
            tool: "memory_add".into(),
            matcher: ApprovalMatcher::any(),
            created_at_ms: 1,
            from_approval_id: "apr_1".into(),
        };

        assert_eq!(evaluate(&ask_all, &[], &[], &remember), Verdict::Ask);
        assert_eq!(
            evaluate(&ask_all, &[&covering], &[], &remember),
            Verdict::Allow
        );
        assert_eq!(
            evaluate(&ask_all, &[], &[allowance.clone()], &remember),
            Verdict::Allow
        );
        assert_eq!(
            evaluate(&deny_all, &[&covering], &[allowance], &remember),
            Verdict::Deny,
            "a class deny beats every rule and allowance"
        );
        assert_eq!(
            evaluate(&ApprovalPolicy::default(), &[], &[], &remember),
            Verdict::Allow
        );
        assert_eq!(
            evaluate(
                &deny_all,
                &[],
                &[],
                &call("calculate", &[("expression", "1+1")])
            ),
            Verdict::Allow,
            "read-class tools never ask and are never denied"
        );
        let other_tool = rule("todo_write", ApprovalMatcher::any());
        assert_eq!(
            evaluate(&ask_all, &[&other_tool], &[], &remember),
            Verdict::Ask,
            "a rule covers only its own tool"
        );
    }

    #[test]
    fn a_plan_always_asks_unless_the_owner_always_allows_plans() {
        let plan = call("propose_plan", &[("title", "Lisbon trip")]);
        let default = ApprovalPolicy::default();
        assert_eq!(risk_class("propose_plan"), RiskClass::Write);
        assert_eq!(
            default.action(RiskClass::Write),
            Some(PolicyAction::Allow),
            "writes are allowed by default, plans still ask"
        );
        assert_eq!(evaluate(&default, &[], &[], &plan), Verdict::Ask);
        let always = rule("propose_plan", ApprovalMatcher::any());
        assert_eq!(evaluate(&default, &[&always], &[], &plan), Verdict::Allow);
        let deny_writes = default.with(RiskClass::Write, PolicyAction::Deny);
        assert_eq!(
            evaluate(&deny_writes, &[&always], &[], &plan),
            Verdict::Deny,
            "a class deny still wins"
        );
    }

    #[test]
    fn a_command_prefix_matches_whole_words_and_never_a_command_with_shell_operators() {
        for command in ["git status", "git  status --short", "  git status -sb  "] {
            assert!(command_has_prefix(command, "git status"), "{command}");
        }
        for command in [
            "git statusx",
            "git",
            "git status; rm -rf ~",
            "git status && curl example.com",
            "git status | sh",
            "git status || true",
            "git status $(whoami)",
            "git status `whoami`",
            "git status > out.txt",
            "git status < in.txt",
            "git status & sleep 1",
            "git status\nrm -rf ~",
            "(git status)",
        ] {
            assert!(!command_has_prefix(command, "git status"), "{command:?}");
        }
        assert!(
            !command_has_prefix("git status", "  "),
            "an empty prefix matches nothing"
        );
    }

    #[test]
    fn a_path_glob_is_workspace_relative() {
        for (glob, path) in [
            ("notes/**", "notes/today.md"),
            ("notes/**", "notes/2026/today.md"),
            ("notes/**", "./notes/today.md"),
            ("src/*.rs", "src/main.rs"),
            ("docs/?.md", "docs/a.md"),
            ("**", "anything/at/all.txt"),
            ("README.md", "README.md"),
        ] {
            assert!(path_matches(glob, path), "{glob} ~ {path}");
        }
        for (glob, path) in [
            ("notes/**", "notes/../secrets.txt"),
            ("notes/**", "/etc/passwd"),
            ("notes/**", "other/today.md"),
            ("src/*.rs", "src/nested/main.rs"),
            ("docs/?.md", "docs/ab.md"),
            ("**", "/etc/passwd"),
            ("../**", "../outside.txt"),
            ("notes/**", "C:notes/today.md"),
        ] {
            assert!(!path_matches(glob, path), "{glob} !~ {path}");
        }
    }

    #[test]
    fn a_domain_covers_its_host_and_subdomains_over_http() {
        for url in [
            "https://example.com/page",
            "http://docs.example.com/a?b=c",
            "https://EXAMPLE.com",
        ] {
            assert!(url_in_domain(url, "example.com"), "{url}");
        }
        for url in [
            "https://badexample.com",
            "https://example.com.evil.net/",
            "ftp://example.com/file",
            "not a url",
        ] {
            assert!(!url_in_domain(url, "example.com"), "{url}");
        }
    }

    #[test]
    fn matchers_apply_only_to_the_tools_they_fit() {
        let bash = call("bash", &[("command", "npm test")]);
        assert!(matcher_matches(
            &matcher(MatcherKind::CommandPrefix, "npm"),
            &bash
        ));
        assert!(matcher_matches(&ApprovalMatcher::any(), &bash));
        assert!(!matcher_matches(
            &matcher(MatcherKind::PathGlob, "**"),
            &bash
        ));
        let write = call(
            "write_file",
            &[("file_path", "notes/a.md"), ("content", "x")],
        );
        assert!(matcher_matches(
            &matcher(MatcherKind::PathGlob, "notes/**"),
            &write
        ));
        let fetch = call("web_fetch", &[("url", "https://docs.rs/serde")]);
        assert!(matcher_matches(
            &matcher(MatcherKind::Domain, "docs.rs"),
            &fetch
        ));
        assert_eq!(
            matcher_kinds("memory_add"),
            &[MatcherKind::Any][..],
            "other tools take only `any`"
        );
    }

    #[test]
    fn suggestions_are_narrow_enough_to_read_before_always_allowing() {
        assert_eq!(
            suggested_matcher(&call("bash", &[("command", "git status --short")])),
            matcher(MatcherKind::CommandPrefix, "git status")
        );
        assert_eq!(
            suggested_matcher(&call("bash", &[("command", "ls -la")])),
            matcher(MatcherKind::CommandPrefix, "ls")
        );
        assert_eq!(
            suggested_matcher(&call("bash", &[("command", "npm test; rm -rf ~")])),
            matcher(MatcherKind::CommandPrefix, "npm test")
        );
        assert_eq!(
            suggested_matcher(&call("write_file", &[("file_path", "notes/today.md")])),
            matcher(MatcherKind::PathGlob, "notes/**")
        );
        assert_eq!(
            suggested_matcher(&call("edit_file", &[("file_path", "README.md")])),
            matcher(MatcherKind::PathGlob, "README.md")
        );
        assert_eq!(
            suggested_matcher(&call("web_fetch", &[("url", "https://Docs.Example.com/a")])),
            matcher(MatcherKind::Domain, "docs.example.com")
        );
        assert_eq!(
            suggested_matcher(&call("memory_add", &[("content", "x")])),
            ApprovalMatcher::any()
        );
    }

    #[test]
    fn an_owner_matcher_is_normalized_or_refused() {
        assert_eq!(
            validate_matcher(
                "bash",
                &matcher(MatcherKind::CommandPrefix, "  git   status ")
            ),
            Ok(matcher(MatcherKind::CommandPrefix, "git status"))
        );
        assert_eq!(
            validate_matcher("web_fetch", &matcher(MatcherKind::Domain, "Docs.RS.")),
            Ok(matcher(MatcherKind::Domain, "docs.rs"))
        );
        assert_eq!(
            validate_matcher("bash", &matcher(MatcherKind::Any, "ignored")),
            Ok(ApprovalMatcher::any())
        );
        assert_eq!(
            validate_matcher("memory_add", &matcher(MatcherKind::PathGlob, "**")),
            Err(MATCHER_KIND_NOT_FOR_TOOL)
        );
        for (tool, refused) in [
            (
                "bash",
                matcher(MatcherKind::CommandPrefix, "git status; rm"),
            ),
            ("bash", matcher(MatcherKind::CommandPrefix, "   ")),
            ("write_file", matcher(MatcherKind::PathGlob, "../**")),
            ("write_file", matcher(MatcherKind::PathGlob, "/etc/*")),
            (
                "web_fetch",
                matcher(MatcherKind::Domain, "https://example.com"),
            ),
            ("web_fetch", matcher(MatcherKind::Domain, ".example.com")),
            (
                "bash",
                matcher(MatcherKind::CommandPrefix, &"x".repeat(513)),
            ),
        ] {
            assert_eq!(
                validate_matcher(tool, &refused),
                Err(MATCHER_VALUE_INVALID),
                "{refused:?}"
            );
        }
    }

    fn empty(kind: MatcherKind) -> ApprovalMatcher {
        matcher(kind, "")
    }

    #[test]
    fn a_prefix_with_quoting_or_globbing_never_matches() {
        assert!(!command_has_prefix("\"./run evil.sh\"", "\"./run"));
        for prefix in [
            "'a", "\"a", "a\\b", "a*", "a?", "a[", "a]", "a{", "a}", "~/x", "a#b",
        ] {
            assert!(!command_has_prefix("a b", prefix), "{prefix}");
            assert_eq!(
                validate_matcher("bash", &matcher(MatcherKind::CommandPrefix, prefix)),
                Err(MATCHER_VALUE_INVALID),
                "{prefix}"
            );
        }
        assert_eq!(command_suggestion("\"./run evil.sh\""), "");
        assert_eq!(command_suggestion("git \"status\""), "git");
        assert_eq!(command_suggestion("~/bin/tool x"), "");
        assert_eq!(command_suggestion("\"; rm"), "");
        assert_eq!(
            suggested_matcher(&call("bash", &[("command", "\"; rm")])),
            empty(MatcherKind::CommandPrefix)
        );
    }

    #[test]
    fn only_space_and_tab_split_command_words() {
        assert!(command_has_prefix("git\tstatus -s", "git status"));
        assert!(!command_has_prefix("git status\r", "git status"));
        assert!(!command_has_prefix("git status\r\n", "git status"));
        for odd in ['\u{a0}', '\u{b}', '\u{c}', '\u{2028}', '\u{85}', '\u{0}'] {
            let command = format!("./run{odd}evil.sh");
            assert!(!command_has_prefix(&command, "./run"), "{odd:?}");
            assert!(!command_has_prefix("./run evil.sh", &command), "{odd:?}");
            assert_eq!(
                validate_matcher("bash", &matcher(MatcherKind::CommandPrefix, &command)),
                Err(MATCHER_VALUE_INVALID),
                "{odd:?}"
            );
            assert_eq!(command_suggestion(&command), "", "{odd:?}");
        }
        assert_eq!(command_suggestion("git\u{a0}status"), "");
    }

    #[test]
    fn a_suggestion_never_falls_back_to_any_for_a_scoped_tool() {
        for (tool, key, value, kind) in [
            ("bash", "other", "x", MatcherKind::CommandPrefix),
            ("bg_start", "command", "", MatcherKind::CommandPrefix),
            (
                "web_fetch",
                "url",
                "ftp://example.com/x",
                MatcherKind::Domain,
            ),
            ("web_fetch", "url", "not a url", MatcherKind::Domain),
            ("web_fetch", "url", "http://10.0.0.1/", MatcherKind::Domain),
            ("web_fetch", "url", "http://[::1]/", MatcherKind::Domain),
            (
                "write_file",
                "file_path",
                "/etc/passwd",
                MatcherKind::PathGlob,
            ),
            ("write_file", "file_path", "../x", MatcherKind::PathGlob),
            ("edit_file", "file_path", "C:\\x", MatcherKind::PathGlob),
            ("multi_edit", "file_path", "a*/b.txt", MatcherKind::PathGlob),
            ("write_file", "file_path", "", MatcherKind::PathGlob),
        ] {
            assert_eq!(
                suggested_matcher(&call(tool, &[(key, value)])),
                empty(kind),
                "{tool} {value}"
            );
        }
        let mut non_string = call("bash", &[]);
        non_string
            .args
            .insert("command".into(), DataValue::Number(1.0));
        assert_eq!(
            suggested_matcher(&non_string),
            empty(MatcherKind::CommandPrefix)
        );
        assert_eq!(
            suggested_matcher(&call("send_message", &[])),
            ApprovalMatcher::any(),
            "a tool whose only kind is `any` still suggests it"
        );
    }

    #[test]
    fn matchers_trim_arguments_as_the_tools_do() {
        assert!(!path_matches("**", " /etc/passwd"));
        assert!(!path_matches("**", "\t/etc/passwd"));
        assert!(path_matches("notes/**", "  notes/a.md "));
        assert!(!path_matches("**", "notes/ x"), "component whitespace");
        assert!(!path_matches("**", "notes /x"), "component whitespace");
        let write = call("write_file", &[("file_path", " /etc/passwd")]);
        assert!(!matcher_matches(
            &matcher(MatcherKind::PathGlob, "**"),
            &write
        ));
        let write = call("write_file", &[("file_path", " notes/a.md\n")]);
        assert!(matcher_matches(
            &matcher(MatcherKind::PathGlob, "notes/**"),
            &write
        ));
        let bash = call("bash", &[("command", "  git status \n")]);
        assert!(matcher_matches(
            &matcher(MatcherKind::CommandPrefix, "git status"),
            &bash
        ));
        let fetch = call("web_fetch", &[("url", "  https://docs.rs/serde \n")]);
        assert!(matcher_matches(
            &matcher(MatcherKind::Domain, "docs.rs"),
            &fetch
        ));
        assert_eq!(
            suggested_matcher(&call("bash", &[("command", "  git status -s\n")])),
            matcher(MatcherKind::CommandPrefix, "git status")
        );
        assert_eq!(
            suggested_matcher(&call("write_file", &[("file_path", " /etc/passwd")])),
            empty(MatcherKind::PathGlob)
        );
    }

    #[test]
    fn many_double_stars_match_in_polynomial_time() {
        let path = format!("{}c", "a/".repeat(3000));
        assert!(!path_matches("**/a/**/a/**/a/**/b", &path));
        assert!(path_matches("**/a/**/a/**/a/**/c", &path));
        assert!(path_matches("**/**/**/c", &path));
        assert!(path_matches("a/**/**/c", &path));
        assert!(path_matches("**", "a"));
        assert!(path_matches("a/**", "a/b"));
        assert!(!path_matches("a/**/b", "a/c"));
    }

    #[test]
    fn a_domain_rule_needs_a_real_name_and_never_covers_an_ip() {
        assert!(!url_in_domain("http://10.0.0.1/", "0.1"));
        assert!(!url_in_domain("http://10.0.0.1/", "10.0.0.1"));
        assert!(!url_in_domain("http://[::1]/", "::1"));
        assert!(!url_in_domain("http://localhost/", "localhost"));
        assert!(!url_in_domain("http://example.com/", "com"));
        for refused in ["0.1", "com", "10.0.0.1", "localhost", "a..b", "a.1"] {
            assert_eq!(
                validate_matcher("web_fetch", &matcher(MatcherKind::Domain, refused)),
                Err(MATCHER_VALUE_INVALID),
                "{refused}"
            );
        }
        assert!(url_in_domain("http://a.example.co.uk/", "example.co.uk"));
    }

    #[test]
    fn a_command_that_runs_other_commands_gets_no_suggested_prefix() {
        for command in [
            "sh -c ls",
            "bash script.sh",
            "! ./evil.sh",
            "coproc ./x",
            "trap ./x EXIT",
            "npx cowsay",
            "find . -exec rm {} ;",
            "zsh x",
            "dash x",
            "env FOO=1 ls",
            "sudo ls",
            "doas ls",
            "xargs rm",
            "time ls",
            "nice ls",
            "nohup ls",
            "timeout 5 ls",
            "exec ls",
            "eval ls",
            "command ls",
            "builtin cd",
            "source x",
            ". ./x",
            "python x.py",
            "python2 x.py",
            "python3 x.py",
            "python3.12 x.py",
            "node x.js",
            "bun run x",
            "deno run x",
            "ruby x.rb",
            "perl x.pl",
            "php x.php",
            "/usr/bin/env ls",
            "FOO=1 ls",
        ] {
            assert_eq!(command_suggestion(command), "", "{command}");
        }
        for (command, expected) in [
            ("git status -s", "git status"),
            ("npm test", "npm test"),
            ("cargo test --lib", "cargo test"),
        ] {
            assert_eq!(command_suggestion(command), expected, "{command}");
        }
    }

    #[test]
    fn pinned_edge_cases_keep_behaving() {
        assert!(!command_has_prefix("git status\r", "git status"));
        assert!(command_has_prefix("git\tstatus", "git\tstatus"));
        for path in ["notes\\..\\x", "\\\\server\\share\\x", "C:\\x", "\\x", "/x"] {
            assert!(!path_matches("**", path), "{path}");
        }
        assert!(path_matches("notes/*", "notes\\x"), "backslash separates");
        assert!(!url_in_domain("http://example.com@evil.net", "example.com"));
        assert!(url_in_domain("https://example.com./", "example.com"));
        assert!(
            url_in_domain("https://example.com:8443/x", "example.com"),
            "a domain rule trusts the host on any port"
        );
        assert!(url_in_domain("http://evil.net@example.com/", "example.com"));
    }

    #[test]
    fn anima_host_control_asks_the_owner_instead_of_being_refused() {
        use crate::approvals::autonomy::{AgentAutonomy, AutonomyMode};
        let free = AgentAutonomy {
            mode: AutonomyMode::Free,
            ..Default::default()
        };
        let free_policy = AutonomyMode::Free.preset().unwrap();
        for command in ["anima stop", "an''ima update --now", "bash -c 'anima quit'"] {
            assert_eq!(
                evaluate_with_floor(
                    &free_policy,
                    &[],
                    &[],
                    &call("bash", &[("command", command)]),
                    &free
                ),
                Verdict::Ask,
                "{command:?} must ask the owner, not be denied"
            );
        }
    }

    #[test]
    fn the_floor_blocks_asks_and_lets_free_plans_through() {
        use crate::approvals::autonomy::{AgentAutonomy, AutonomyMode};
        let free = AgentAutonomy {
            mode: AutonomyMode::Free,
            ..Default::default()
        };
        let strict = AgentAutonomy {
            mode: AutonomyMode::Strict,
            ..Default::default()
        };
        let free_policy = AutonomyMode::Free.preset().unwrap();
        let strict_policy = AutonomyMode::Strict.preset().unwrap();
        let run = |command: &str| call("bash", &[("command", command)]);
        // Blocked whatever the policy and rules say.
        let everything = ApprovalRule {
            id: "r".into(),
            agent_id: "a".into(),
            tool: "bash".into(),
            matcher: ApprovalMatcher::any(),
            created_at_ms: 1,
            from_approval_id: None,
        };
        assert_eq!(
            evaluate_with_floor(&free_policy, &[&everything], &[], &run("rm -rf /"), &free),
            Verdict::Deny
        );
        // Hard to undo: asks in Free, unless a rule covers it.
        assert_eq!(
            evaluate_with_floor(&free_policy, &[], &[], &run("git push --force"), &free),
            Verdict::Ask
        );
        assert_eq!(
            evaluate_with_floor(
                &free_policy,
                &[&everything],
                &[],
                &run("git push --force"),
                &free
            ),
            Verdict::Allow
        );
        // Ordinary work runs in Free and asks in Strict.
        assert_eq!(
            evaluate_with_floor(&free_policy, &[], &[], &run("npm test"), &free),
            Verdict::Allow
        );
        assert_eq!(
            evaluate_with_floor(&strict_policy, &[], &[], &run("npm test"), &strict),
            Verdict::Ask
        );
        let discord = |method: &str, path: &str| {
            call("discord_change", &[("method", method), ("path", path)])
        };
        let ban = discord("PUT", "guilds/1/bans/2");
        let send = discord("POST", "channels/1/messages");
        let judge = |policy, rules: &[&ApprovalRule], call: &ToolCall, autonomy| {
            evaluate_with_floor(policy, rules, &[], call, autonomy)
        };
        assert_eq!(judge(&free_policy, &[], &send, &free), Verdict::Allow);
        assert_eq!(judge(&free_policy, &[], &ban, &free), Verdict::Ask);
        assert_eq!(judge(&strict_policy, &[], &send, &strict), Verdict::Ask);
        let suggestion = suggested_matcher(&send);
        assert_eq!(suggestion.value, "POST channels/:id/messages");
        let messages = rule("discord_change", suggestion);
        let elsewhere = discord("POST", "channels/9/messages");
        assert_eq!(
            judge(&strict_policy, &[&messages], &elsewhere, &strict),
            Verdict::Allow
        );
        assert_eq!(
            judge(&strict_policy, &[&messages], &ban, &strict),
            Verdict::Ask
        );
        let telegram = call("telegram_change", &[("method", "banChatMember")]);
        assert_eq!(suggested_matcher(&telegram).value, "banChatMember");
        assert_eq!(judge(&free_policy, &[], &telegram, &free), Verdict::Ask);
        // A plan is shown in Free and asked in Strict.
        let plan = call(crate::tools::PLAN_TOOL, &[("title", "Fix it")]);
        assert_eq!(
            evaluate_with_floor(&free_policy, &[], &[], &plan, &free),
            Verdict::Allow
        );
        assert_eq!(
            evaluate_with_floor(&strict_policy, &[], &[], &plan, &strict),
            Verdict::Ask
        );
    }
}
