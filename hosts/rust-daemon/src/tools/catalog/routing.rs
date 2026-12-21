//! Owner routing narrows a captured catalog. No hint admits or executes a call.
use super::{DaemonState, Entry, RunToolCatalog};
use crate::approvals::{policy::risk_class, RiskClass};
use crate::connectors::mail::Provider;
use crate::runs::ActionStatus;
use anima_core::{DataValue, ToolCall};
use serde_json::{json, Value};

const LOCAL_READS: &[&str] = &["read_file", "read_document", "list_dir", "glob", "grep"];
const LOCAL_FILES: &[&str] = &["write_file", "write_document", "edit_file", "multi_edit"];
const MAIL: &[&str] = &["mail_list_messages", "mail_create_draft"];
const PUBLIC_SEARCH: &[&str] = &["web_search", "exa_search"];
const CONNECTED_FILES: &[&str] = &["drive_read", "drive_search", "microsoft_files_read"];

// Break relevance ties by impact, then by stable name in the caller.
pub(super) fn intrusiveness(name: &str) -> u8 {
    match risk_class(name) {
        RiskClass::Read => 0,
        RiskClass::Network if name != "exa_search" => 1,
        RiskClass::Network | RiskClass::Write => 2,
        RiskClass::Exec | RiskClass::Delegate => 3,
    }
}

#[derive(Clone, Default)]
pub(super) struct OwnerRoute {
    preferred: Option<String>,
    named: bool,
    exclusive: bool,
    mail: Option<Vec<Provider>>,
    local_only: bool,
    paid_search: bool,
    clarify: bool,
    verify: bool,
    quotes: Option<[String; 2]>,
}

// Limit exact preferences to a single identifier in a direct request. A
// search query, attachment, tool result or quoted passage cannot opt into cost.
fn named_tool(text: &str) -> Option<(&str, bool)> {
    if text.contains(['"', '\n', '“', '”', '\'']) {
        return None;
    }
    let words: Vec<_> = text
        .split_whitespace()
        .map(|w| w.trim_matches(['.', ',', '!', '?', '\x60']))
        .collect();
    if words.iter().any(|w| {
        matches!(
            *w,
            "not" | "never" | "avoid" | "without" | "unless" | "if" | "instead" | "except"
        )
    }) {
        return None;
    }
    let mut names = words.iter().copied().enumerate().filter_map(|(i, word)| {
        let directed = i > 0 && matches!(words[i - 1], "use" | "via" | "using" | "prefer");
        let exclusive = words.get(i + 1) == Some(&"only")
            || (i > 0 && words[i - 1] == "only")
            || (directed && i > 1 && words[i - 2] == "only");
        ((directed || exclusive || words.len() == 1)
            && word.len() <= 128
            && word.contains('_')
            && word.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'))
        .then_some((word, exclusive))
    });
    let (name, exclusive) = names.next()?;
    (names.next().is_none() && !matches!(name, super::SEARCH | super::DESCRIBE))
        .then_some((name, exclusive))
}

fn mail_choices(words: &[&str]) -> Option<Vec<Provider>> {
    let mut included = Vec::new();
    let mut excluded = Vec::new();
    for (index, &word) in words.iter().enumerate() {
        let provider = match word {
            "gmail" => Provider::Gmail,
            "outlook" => Provider::Outlook,
            _ => continue,
        };
        let negative = words[..index]
            .iter()
            .rev()
            .copied()
            .find(|w| !matches!(*w, "my" | "the" | "use" | "using" | "from" | "via"))
            .is_some_and(|w| {
                matches!(
                    w,
                    "not"
                        | "never"
                        | "avoid"
                        | "without"
                        | "except"
                        | "skip"
                        | "don't"
                        | "don’t"
                        | "no"
                )
            });
        let list = if negative {
            &mut excluded
        } else {
            &mut included
        };
        if !list.contains(&provider) {
            list.push(provider);
        }
    }
    if included.is_empty() {
        if excluded.is_empty() {
            return None;
        }
        included.extend([Provider::Gmail, Provider::Outlook, Provider::Email]);
    }
    included.retain(|p| !excluded.contains(p));
    Some(included)
}

impl OwnerRoute {
    fn parse(input: &str) -> Self {
        let text = input
            .chars()
            .take(2048)
            .collect::<String>()
            .to_ascii_lowercase();
        // Keep filenames and addresses intact. A file named gmail.md is not
        // a request to consult a mailbox.
        let words: Vec<_> = text
            .split_whitespace()
            .map(|word| word.trim_matches(|c: char| !c.is_alphanumeric() && c != '_'))
            .filter(|s| !s.is_empty())
            .collect();
        let any = |set: &[&str]| set.iter().any(|s| words.contains(s));
        let extension = |set: &[&str]| {
            words.iter().any(|word| {
                word.rsplit_once('.')
                    .is_some_and(|(_, ext)| set.contains(&ext))
            })
        };
        let phrase = |pair: [&str; 2]| words.windows(2).any(|s| s == pair);
        let local_only = phrase(["local", "only"])
            || phrase(["only", "locally"])
            || text.contains("keep this local")
            || text.contains("keep it local")
            || text.contains("do not upload");
        let named = (text.len() == input.len())
            .then(|| named_tool(&text))
            .flatten();
        let mut route = Self {
            mail: mail_choices(&words),
            local_only,
            paid_search: matches!(named, Some(("exa_search", _)))
                && !any(&["free", "unpaid"])
                && words
                    .iter()
                    .take_while(|w| **w != "exa_search")
                    .all(|word| {
                        matches!(
                            *word,
                            "i" | "want"
                                | "to"
                                | "you"
                                | "can"
                                | "could"
                                | "would"
                                | "please"
                                | "only"
                                | "use"
                                | "prefer"
                                | "search"
                                | "via"
                                | "using"
                        )
                    }),
            ..Self::default()
        };
        let file = any(&[
            "file",
            "files",
            "document",
            "workspace",
            "folder",
            "directory",
        ]);
        let mixed = words.windows(3).any(|parts| {
            parts[1] == "or"
                && ["read", "open", "inspect", "view"].contains(&parts[0])
                && ["change", "replace", "delete", "edit", "overwrite"].contains(&parts[2])
        });
        route.clarify = (mixed && file)
            || phrase(["gmail", "or"]) && any(&["outlook"])
            || phrase(["outlook", "or"]) && any(&["gmail"]);
        if route.clarify {
            return route;
        }
        let multi = any(&["then", "also", "and"]);
        if let Some((name, exclusive)) =
            named.filter(|(name, exclusive)| !multi || PUBLIC_SEARCH.contains(name) || *exclusive)
        {
            route.preferred = Some(name.to_owned());
            route.named = true;
            route.exclusive = exclusive;
            return route;
        }
        // Keep independent steps available in a multi-part request.
        if multi
            || any(&[
                "tools",
                "tool",
                "change",
                "edit",
                "replace",
                "delete",
                "remove",
                "overwrite",
                "write",
                "save",
                "send",
                "create",
                "draft",
                "update",
                "upload",
            ])
        {
            return route;
        }
        let read = any(&[
            "read",
            "open",
            "view",
            "show",
            "summarize",
            "summarise",
            "inspect",
            "list",
            "check",
        ]);
        let local = local_only || any(&["workspace", "local", "locally"]);
        let document = extension(&["pdf", "docx", "xlsx"]);
        let text_file = extension(&["txt", "md", "csv", "json"]);
        let local_file = local && (file || document || text_file);
        let search = any(&["search", "find", "lookup", "locate"]) || phrase(["look", "up"]);
        let name = if search && any(&["web", "online", "internet"]) {
            "web_search"
        } else if !local_file
            && read
            && (any(&["inbox", "email", "emails", "mail"]) || route.mail.is_some())
        {
            "mail_list_messages"
        } else if !local_file && read && any(&["onedrive", "sharepoint"]) {
            "microsoft_files_read"
        } else if !local_file && (read || search) && phrase(["google", "drive"]) {
            if search {
                "drive_search"
            } else {
                "drive_read"
            }
        } else if text.contains("://") || any(&["website", "browser", "attachment", "url", "link"])
        {
            return route;
        } else if local && file && search && any(&["filename", "filenames", "wildcard"]) {
            "glob"
        } else if local
            && file
            && search
            && any(&["lines", "containing", "mentioning", "pattern", "matches"])
        {
            "grep"
        } else if local && read && any(&["directory", "folder"]) {
            "list_dir"
        } else if read && (document || (local || file) && any(&["pdf", "docx", "xlsx"])) {
            "read_document"
        } else if read && !any(&["files", "directory", "folder"]) && ((local && file) || text_file)
        {
            "read_file"
        } else {
            return route;
        };
        route.preferred = Some(name.into());
        route
    }

    fn permits(&self, name: &str) -> bool {
        if let Some(paths) = &self.quotes {
            return paths
                .iter()
                .any(|p| super::super::quotes::reader(p) == name);
        }
        if self.verify && risk_class(name) != RiskClass::Read
            || name == "exa_search" && !self.paid_search
        {
            return false;
        }
        if name == "clarify" {
            return true;
        }
        if self.exclusive && self.preferred.as_deref() != Some(name) {
            return false;
        }
        if matches!(name, "get_current_time" | "calculate") {
            return true;
        }
        let local_read = LOCAL_READS.contains(&name)
            || matches!(name, "read_document_source" | "inspect_office_document");
        if self.local_only && !local_read && !LOCAL_FILES.contains(&name) {
            return false;
        }
        let Some(selected) = self.preferred.as_deref() else {
            return true;
        };
        if selected == name {
            return true;
        }
        if PUBLIC_SEARCH.contains(&selected) {
            return !PUBLIC_SEARCH.contains(&name);
        }
        if LOCAL_READS.contains(&selected) {
            return local_read;
        }
        if selected == "mail_list_messages" || CONNECTED_FILES.contains(&selected) {
            return selected.starts_with("drive_") && name.starts_with("drive_");
        }
        true
    }
}

impl RunToolCatalog {
    pub(crate) fn prepare_owner(&mut self, state: &DaemonState, input: &str) {
        // Recovery text includes quoted receipts. Only consult the original
        // owner input. An unconfirmed effect leaves inspection available.
        let mut source = state.runs.get(&self.run.run_id);
        let mut request = input;
        let mut verify = false;
        let mut visited = std::collections::BTreeSet::new();
        while let Some(id) = source.and_then(|run| run.recovery_of.as_deref()) {
            source = state.runs.get(id).filter(|run| {
                run.agent_id == self.run.agent_id && run.session_id == self.run.session_id
            });
            let Some(previous) = source.filter(|_| visited.insert(id)) else {
                request = "";
                verify = true;
                break;
            };
            verify |= previous.action_receipts.iter().any(|receipt| {
                receipt.status != ActionStatus::Succeeded
                    && risk_class(&receipt.name) != RiskClass::Read
            }) || crate::runs::recovery::unconfirmed_tools(previous)
                .any(|name| risk_class(name) != RiskClass::Read);
            request = &previous
                .turn
                .as_ref()
                .map(|turn| &turn.original_input)
                .unwrap_or_else(|| previous.effective_input())
                .text;
        }
        let mut route = OwnerRoute::parse(request);
        if route.preferred.as_deref() == Some("mail_list_messages")
            && self.entries.contains_key("mail_list_messages")
        {
            let providers = route
                .mail
                .get_or_insert_with(|| vec![Provider::Gmail, Provider::Outlook, Provider::Email]);
            if providers.len() > 1 {
                providers.retain(|&provider| {
                    crate::agent_runs::tool_scope::readiness::mail_provider_configured(
                        state,
                        &self.run.agent_id,
                        provider,
                    )
                });
                route.clarify = providers.len() > 1;
            }
        }
        // A label with underscores is not necessarily a tool. Leave unknown
        // names and remote aliases to ordinary discovery.
        if route.named
            && route.preferred.as_ref().is_some_and(|name| {
                !self.entries.contains_key(name) && state.tool_registry.lookup(name).is_none()
            })
        {
            route.named = false;
            route.exclusive = false;
            route.preferred = None;
        }
        route.verify = verify;
        self.owner_route = Some(route);
        if self.discovery_enabled {
            self.preload_owner_tools(request);
        }
    }

    pub(crate) fn restrict_to_quotes(&mut self, paths: &[String; 2]) {
        self.owner_route = Some(OwnerRoute {
            quotes: Some(paths.clone()),
            ..Default::default()
        });
        self.hydrate(
            &paths
                .each_ref()
                .map(|path| super::super::quotes::reader(path).to_string()),
        );
    }

    pub(super) fn preferred_read(&self) -> Option<&str> {
        self.owner_route
            .as_ref()?
            .preferred
            .as_deref()
            .filter(|name| {
                LOCAL_READS.contains(name)
                    || CONNECTED_FILES.contains(name)
                    || matches!(*name, "mail_list_messages" | "web_search")
            })
    }

    fn succeeded(&self, state: &DaemonState, name: &str) -> bool {
        state.runs.get(&self.run.run_id).is_some_and(|record| {
            record
                .action_receipts
                .iter()
                .any(|r| r.name == name && r.status == ActionStatus::Succeeded)
        })
    }

    pub(super) fn route_available(&self, state: &DaemonState, name: &str) -> bool {
        let Some(route) = &self.owner_route else {
            return true;
        };
        if !route.permits(name) {
            return false;
        }
        if name == "clarify" {
            return true;
        }
        if route.named
            && route
                .preferred
                .as_deref()
                .is_some_and(|chosen| chosen != name && !self.accessible(state, chosen))
        {
            return false;
        }
        if route.clarify
            && !self.succeeded(state, "clarify")
            && (risk_class(name) != RiskClass::Read || MAIL.contains(&name))
        {
            return false;
        }
        if let Some(providers) = route.mail.as_ref().filter(|_| MAIL.contains(&name)) {
            return providers.iter().any(|&provider| {
                crate::agent_runs::tool_scope::readiness::mail_provider_configured(
                    state,
                    &self.run.agent_id,
                    provider,
                )
            });
        }
        true
    }

    pub(crate) async fn check_call(
        &self,
        agent: &anima_core::AgentState,
        run: &crate::runs::RunLink,
        call: &ToolCall,
    ) -> Result<(), String> {
        let state = self.state.upgrade().ok_or(super::REFUSED)?;
        let guard = state.read().await;
        self.check_current(&guard, agent, run, &call.name)?;
        if matches!(call.name.as_str(), super::SEARCH | super::DESCRIBE) {
            return Ok(());
        }
        let Some(route) = &self.owner_route else {
            return Ok(());
        };
        if let Some(paths) = &route.quotes {
            if call.args.len() != 1
                || !matches!(call.args.get("file_path"), Some(DataValue::String(path)) if paths.contains(path) && call.name == super::super::quotes::reader(path))
            {
                return Err("Only the requested quote files can be read.".into());
            }
        }
        if route.verify && risk_class(&call.name) != RiskClass::Read {
            return Err(
                "The earlier effect is unsettled. Verify its outcome before another attempt."
                    .into(),
            );
        }
        if !self.route_available(&guard, &call.name) {
            return Err("This route is outside the request or unavailable. Keep completed work and ask before changing access, cost or destination.".into());
        }
        if let Some(providers) = route
            .mail
            .as_ref()
            .filter(|_| MAIL.contains(&call.name.as_str()))
        {
            if !matches!(call.args.get("provider"), Some(DataValue::String(value)) if providers.iter().any(|provider| value.trim() == provider.name()))
            {
                return Err(
                    "Use only the requested mail provider. Ask before switching accounts.".into(),
                );
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) enum Stop {
    Clarify,
    Destination,
    Budget,
    Verify,
}

impl Stop {
    fn response(self) -> Value {
        let (status, next) = match self {
            Self::Destination => ("clarify", "Ask which connection the owner wants to use."),
            Self::Clarify => (
                "clarify",
                "Ask which outcome the owner wants before making a change.",
            ),
            Self::Budget => (
                "budget",
                "Report completed work and the remaining step for a new run.",
            ),
            Self::Verify => (
                "verify",
                "Check the earlier action's outcome before considering another attempt.",
            ),
        };
        json!({"status":status,"nextStep":next})
    }
}

impl RunToolCatalog {
    // Discovery itself may have consumed the last reservation. This read is
    // advisory; only the execution budget can admit and charge the next call.
    pub(super) fn has_tool_budget(&self, state: &DaemonState) -> bool {
        let registry = &state.execution_budgets;
        let Some(scope_id) = registry.run_scopes.get(&self.run.run_id) else {
            return true;
        };
        let Some(scope) = registry.scopes.get(scope_id) else {
            return false;
        };
        let limit = scope
            .limits
            .budget
            .max_capability_steps
            .unwrap_or(u64::MAX)
            .min(scope.limits.max_tool_calls);
        scope
            .consumption()
            .is_ok_and(|usage| usage.tool_calls < limit)
    }

    pub(super) fn select_route<'a>(
        &'a self,
        state: &DaemonState,
        exact: bool,
        query: &str,
        identities: &std::collections::BTreeMap<String, super::McpIdentity>,
        ranked: &mut Vec<&'a Entry>,
    ) -> Option<Stop> {
        if !self.has_tool_budget(state) {
            return Some(Stop::Budget);
        }
        let route = self.owner_route.as_ref()?;
        if !exact && identities.len() > 1 {
            let mut matches = ranked.iter().filter_map(|entry| {
                let super::Origin::Mcp(stamp) = &entry.origin else {
                    return None;
                };
                let name = &entry.descriptor.name;
                (identities
                    .get(name)?
                    .remote_name
                    .eq_ignore_ascii_case(query)
                    && self.candidate_current(state, name))
                .then_some(&stamp.connection_id)
            });
            if matches
                .next()
                .is_some_and(|first| matches.any(|id| id != first))
            {
                return Some(Stop::Destination);
            }
        }
        if route.clarify && !self.succeeded(state, "clarify") {
            return Some(if route.mail.is_some() {
                Stop::Destination
            } else {
                Stop::Clarify
            });
        }
        if let Some(name) = route
            .preferred
            .as_deref()
            .filter(|name| !exact && !self.succeeded(state, name))
        {
            ranked.clear();
            ranked.extend(
                self.entries
                    .get(name)
                    .filter(|e| e.bytes <= super::MAX_SCHEMA_BYTES),
            );
        }
        if route.verify
            && ranked
                .first()
                .is_some_and(|entry| risk_class(&entry.descriptor.name) != RiskClass::Read)
        {
            return Some(Stop::Verify);
        }
        None
    }

    pub(super) fn advice(&self, stop: Option<Stop>, tools: &[Value]) -> Value {
        if let Some(stop) = stop {
            return stop.response();
        }
        let Some(first) = tools.first() else {
            let preferred = self
                .owner_route
                .as_ref()
                .and_then(|route| route.preferred.as_deref());
            let next = match preferred {
                Some(name) if LOCAL_READS.contains(&name) => {
                    "Ask the owner for an accessible workspace path."
                }
                Some(name) if MAIL.contains(&name) => {
                    "Ask the owner to check access to the requested mailbox."
                }
                Some(name) if CONNECTED_FILES.contains(&name) => {
                    "Ask the owner to select the file in the requested account."
                }
                Some(name) if PUBLIC_SEARCH.contains(&name) => {
                    "Ask before using another search provider or changing cost."
                }
                _ => "Keep completed work and ask the owner for the missing input.",
            };
            return json!({"status":"unavailable", "nextStep":next});
        };
        let name = &first["name"];
        let mut advice = json!({"status":"ready","tool":name});
        if let Some([provider]) = self
            .owner_route
            .as_ref()
            .and_then(|r| r.mail.as_deref())
            .filter(|_| name.as_str().is_some_and(|n| MAIL.contains(&n)))
        {
            advice["provider"] = json!(provider.name());
        }
        advice
    }
}
