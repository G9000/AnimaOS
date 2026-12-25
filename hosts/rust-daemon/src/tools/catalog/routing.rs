//! Owner routing narrows a captured catalog. No hint admits or executes a call.
use super::{DaemonState, Entry, RunToolCatalog};
use crate::approvals::{policy::risk_class, RiskClass};
use crate::runs::ActionStatus;
use anima_core::ToolCall;
use serde_json::{json, Value};

pub(super) fn intrusiveness(name: &str) -> u8 {
    match risk_class(name) {
        RiskClass::Read => 0,
        RiskClass::Network => 1,
        RiskClass::Write => 2,
        RiskClass::Exec | RiskClass::Delegate => 3,
    }
}

#[derive(Clone, Default)]
pub(super) struct OwnerRoute {
    pub(super) preferred: Option<String>,
    exclusive: bool,
    local_only: bool,
    verify: bool,
}

fn named_tool(text: &str, known: impl Fn(&str) -> bool) -> Option<(&str, bool)> {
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
            && known(word)
            && word.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'))
        .then_some((word, exclusive))
    });
    let (name, exclusive) = names.next()?;
    (names.next().is_none() && !matches!(name, super::SEARCH | super::DESCRIBE))
        .then_some((name, exclusive))
}

impl OwnerRoute {
    fn parse(input: &str, known: impl Fn(&str) -> bool) -> Self {
        let text = input.to_ascii_lowercase();
        let named = named_tool(&text, known);
        let local_only = [
            "local only",
            "local-only",
            "only locally",
            "keep this local",
            "keep it local",
            "do not upload",
        ]
        .iter()
        .any(|phrase| text.contains(phrase));
        Self {
            preferred: named.map(|(name, _)| name.to_owned()),
            exclusive: named.is_some_and(|(_, exclusive)| exclusive),
            local_only,
            verify: false,
        }
    }

    fn permits(&self, name: &str) -> bool {
        if self.verify && risk_class(name) != RiskClass::Read {
            return false;
        }
        if name == "clarify" {
            return true;
        }
        if self.exclusive && self.preferred.as_deref() != Some(name) {
            return false;
        }
        // A host process may have its own network access. A local-only request
        // admits only bounded operations that cannot contact another service.
        !self.local_only
            || matches!(
                name,
                "read_file"
                    | "write_file"
                    | "edit_file"
                    | "multi_edit"
                    | "list_dir"
                    | "glob"
                    | "grep"
                    | "get_current_time"
                    | "calculate"
            )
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
        let mut route = OwnerRoute::parse(request, |name| {
            self.entries.contains_key(name) || state.tool_registry.lookup(name).is_some()
        });
        route.verify = verify;
        self.owner_route = Some(route);
        if self.discovery_enabled {
            self.preload_owner_tools(request);
        }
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
        if route
            .preferred
            .as_deref()
            .is_some_and(|chosen| chosen != name && !self.accessible(state, chosen))
        {
            return false;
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
        if route.verify && risk_class(&call.name) != RiskClass::Read {
            return Err(
                "The earlier effect is unsettled. Verify its outcome before another attempt."
                    .into(),
            );
        }
        if !self.route_available(&guard, &call.name) {
            return Err("This route is outside the request or unavailable. Keep completed work and ask before changing access, cost or destination.".into());
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) enum Stop {
    Destination,
    Budget,
    Verify,
}

impl Stop {
    fn response(self) -> Value {
        let (status, next) = match self {
            Self::Destination => ("clarify", "Ask which connection the owner wants to use."),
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
        match tools.first() {
            Some(first) => json!({"status":"ready","tool":first["name"]}),
            None => {
                json!({"status":"unavailable", "nextStep":"Keep completed work. Check available inputs and permissions before changing methods."})
            }
        }
    }
}
