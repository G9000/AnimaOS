//! Immutable run-local discovery. Model visibility never grants dispatch authority.
use crate::app::SharedDaemonState;
use crate::runs::RunLink;
use crate::state::DaemonState;
use anima_core::{
    AgentConfig, AgentState, CancelSignal, Content, DataValue, Message, ModelToolSelector,
    TaskResult, ToolCall, ToolDescriptor,
};
use futures::future::BoxFuture;
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use tokio::sync::RwLock;

mod ranking;
mod recall;
mod routing;

const SEARCH: &str = "search_tools";
const DESCRIBE: &str = "describe_tool";
const MAX_HYDRATED: usize = 8;
const MAX_SCHEMA_BYTES: usize = 64 * 1024;
const MAX_RESULT_BYTES: usize = 4096;
/// An exact MCP remote name outranks any relevance score.
const EXACT_REMOTE_NAME_SCORE: f64 = 1e8;
/// Why: `core_memory` and web tools need no search. Nobody announces a fact worth
/// keeping, and a question about today must not depend on finding a tool.
pub(super) const ESSENTIALS: &[&str] = &[
    "clarify",
    "get_current_time",
    "todo_list",
    "memory_search",
    "core_memory",
    "web_search",
    "web_fetch",
];
/// Owner chat controls, on every request that may use them without discovery.
const CHAT_CONTROLS: &[&str] = &[
    "rename_chat",
    "manage_chat_goal",
    "compact_chat",
    "export_chat",
    "change_look",
    crate::second_opinion::OFFER_TOOL,
    "set_agent_talk",
    "change_personality",
    super::about_me::NAME,
    "manage_mcp",
    super::account_action::NAME,
];
const REFUSED: &str = "Run tool catalog authority changed or is unavailable";

const CONTINUATION_GUIDANCE: &str = "Tool discovery is preparation. Use search_tools for a capability or describe_tool for an exact name. Selected schemas appear on the next call in this same run and usually stay for later messages in this chat. Search again only for a tool you cannot see. Continue the authorized task with the visible tools. If the user only asked to find or list tools, report without execution. Discovery grants no permission.";
const SCHEMA_VISIBILITY: &str = "Discovery does not execute tools. Selected schemas appear on the next call in this same run. Continue authorized work subject to approval.";

pub(crate) const SKILL_TOOLS: &[&str] = &[
    "manage_skill_runtime",
    "inspect_skill_source",
    "import_skill",
    "manage_skill_setup",
];
const RESULT_TOOLS: &[&str] = &["show_result", "list_results"];

pub(crate) fn discovery_guidance(tools: &[ToolDescriptor]) -> String {
    let mut guidance = CONTINUATION_GUIDANCE.to_owned();
    for (topic, names) in [
        ("Help with an independent subtask", &["spawn_helper"][..]),
        ("Skill setup", SKILL_TOOLS),
        ("Inspect and present saved results", RESULT_TOOLS),
    ] {
        let available = names
            .iter()
            .copied()
            .filter(|name| tools.iter().any(|t| t.name == *name))
            .collect::<Vec<_>>();
        if !available.is_empty() {
            guidance.push_str(&format!(
                "\n{topic} via discovery: {}.",
                available.join(", ")
            ));
        }
    }
    guidance
}

struct Entry {
    descriptor: ToolDescriptor,
    bytes: usize,
    origin: Origin,
}

struct McpIdentity {
    remote_name: String,
    connection_label: String,
}

impl McpIdentity {
    fn words(&self) -> BTreeSet<String> {
        let mut words = BTreeSet::new();
        for value in [&self.remote_name, &self.connection_label] {
            let value = value.to_lowercase();
            words.extend(
                value
                    .split(|c: char| !c.is_alphanumeric())
                    .filter(|word| !word.is_empty())
                    .map(str::to_owned),
            );
            // Keep dotted labels such as M.O.T.H.E.R discoverable as one word.
            for word in value.split_whitespace() {
                let compact: String = word.chars().filter(|c| c.is_alphanumeric()).collect();
                if !compact.is_empty() {
                    words.insert(compact);
                }
            }
        }
        words
    }
}

impl Entry {
    fn summary(&self, identity: Option<&McpIdentity>) -> serde_json::Value {
        let mut summary = json!({"name":self.descriptor.name,"description":clip(&self.descriptor.description,384),"hydrated":true});
        if let Some(identity) = identity {
            summary["remoteName"] = json!(identity.remote_name);
            summary["connectionLabel"] = json!(identity.connection_label);
        }
        summary
    }
}

fn mcp_identity(state: &DaemonState, entry: &Entry) -> Option<McpIdentity> {
    let Origin::Mcp(stamp) = &entry.origin else {
        return None;
    };
    let row = state.mcp_registry.connections.get(&stamp.connection_id)?;
    if row.agent_id != stamp.agent_id || !row.enabled || row.version != stamp.connection_version {
        return None;
    }
    let publication = state.mcp_publication.read().ok()?;
    let binding = publication
        .live
        .get(&(stamp.agent_id.clone(), stamp.alias.clone()))?;
    if binding.connection_id != stamp.connection_id
        || binding.version != stamp.connection_version
        || binding.generation != stamp.wire_generation
        || binding.tool.descriptor.descriptor_digest != stamp.descriptor_digest
    {
        return None;
    }
    Some(McpIdentity {
        remote_name: binding.tool.descriptor.remote_name.clone(),
        connection_label: row.label.clone(),
    })
}
enum Origin {
    Explicit(ToolDescriptor),
    MemoryAdd(ToolDescriptor),
    HostDerived,
    MainChatClear,
    OwnerChatControl,
    Mcp(crate::mcp::McpDispatchStamp),
}
/// A captured ceiling over the final, filtered run descriptors. Advertisement
/// history and the decision to finish a run can never expand its grants.
pub(crate) struct RunToolCatalog {
    state: Weak<RwLock<DaemonState>>,
    run: RunLink,
    cancel: CancelSignal,
    agent: AgentState,
    entries: BTreeMap<String, Entry>,
    mcp: Option<crate::mcp::McpManager>,
    native_configured: fn(&DaemonState, &str, &str) -> bool,
    owner_route: Option<routing::OwnerRoute>,
    hydrated: Mutex<VecDeque<String>>,
    plan: crate::approvals::plan::PlanReview,
    final_reply: Arc<OnceLock<&'static str>>,
    discovery_enabled: bool,
    delegated_parent: Option<String>,
    peer_sources: Vec<String>,
}
impl RunToolCatalog {
    pub(crate) fn new(
        state: &SharedDaemonState,
        run: RunLink,
        cancel: CancelSignal,
        original: &AgentConfig,
        agent: &AgentState,
        mcp: Option<crate::mcp::McpManager>,
    ) -> Self {
        let registry = super::ToolRegistry::new();
        let mut entries = BTreeMap::new();
        for descriptor in agent.config.tools.iter().flatten() {
            if matches!(descriptor.name.as_str(), SEARCH | DESCRIBE) {
                continue;
            }
            let explicit = original
                .tools
                .iter()
                .flatten()
                .find(|tool| tool.name == descriptor.name);
            let origin = if descriptor.name.starts_with("mcp_") {
                let call = ToolCall {
                    id: "catalog".into(),
                    name: descriptor.name.clone(),
                    args: Default::default(),
                };
                let Some(stamp) = mcp
                    .as_ref()
                    .and_then(|manager| manager.capture_dispatch(agent, &call, &run).ok())
                else {
                    continue;
                };
                Origin::Mcp(stamp)
            } else {
                // Only the host's registered exact native descriptors enter discovery.
                if !registry.matches_native(descriptor, original) {
                    continue;
                }
                match explicit {
                    _ if descriptor.name == "clear_main_chat" => Origin::MainChatClear,
                    _ if matches!(
                        descriptor.name.as_str(),
                        "rename_chat"
                            | "manage_chat_goal"
                            | "compact_chat"
                            | "export_chat"
                            | "change_look"
                            | crate::second_opinion::OFFER_TOOL
                            | "set_agent_talk"
                            | "change_personality"
                            | super::about_me::NAME
                            | "manage_mcp"
                            | super::account_action::NAME
                            | "manage_skill_runtime"
                            | "inspect_skill_source"
                            | "import_skill"
                            | "manage_skill_setup"
                            | "show_result"
                            | "list_results"
                    ) =>
                    {
                        Origin::OwnerChatControl
                    }
                    Some(source) => Origin::Explicit(source.clone()),
                    None if descriptor.name == "core_memory"
                        && original.allows_tool("memory_add") =>
                    {
                        Origin::MemoryAdd(
                            original
                                .tools
                                .iter()
                                .flatten()
                                .find(|tool| tool.name == "memory_add")
                                .expect("captured memory_add source")
                                .clone(),
                        )
                    }
                    None if matches!(
                        descriptor.name.as_str(),
                        "list_workspace_agents"
                            | "send_message"
                            | "broadcast_message"
                            | "delegate_to_agent"
                            | "spawn_helper"
                            | "dissolve_helpers"
                    ) =>
                    {
                        Origin::HostDerived
                    }
                    None => continue,
                }
            };
            let bytes = serde_json::to_vec(descriptor)
                .map(|value| value.len())
                .unwrap_or(usize::MAX);
            entries.insert(
                descriptor.name.clone(),
                Entry {
                    descriptor: descriptor.clone(),
                    bytes,
                    origin,
                },
            );
        }
        Self {
            state: Arc::downgrade(state),
            run,
            cancel,
            agent: agent.clone(),
            entries,
            mcp,
            native_configured: crate::agent_runs::tool_scope::readiness::candidate_configured,
            owner_route: None,
            hydrated: Mutex::new(VecDeque::new()),
            plan: Default::default(),
            final_reply: Arc::default(),
            discovery_enabled: crate::agent_runs::tool_scope::discovery_configured(original),
            delegated_parent: None,
            peer_sources: Vec::new(),
        }
    }

    /// Captures host origin ceilings before this catalog is shared with the run.
    #[cfg(test)]
    pub(super) fn with_native_setup_fixture(
        mut self,
        configured: fn(&DaemonState, &str, &str) -> bool,
    ) -> Self {
        self.native_configured = configured;
        self
    }

    pub(crate) fn with_plan_review(mut self, plan: crate::approvals::plan::PlanReview) -> Self {
        self.plan = plan;
        self
    }

    pub(crate) fn with_origins(mut self, parent: Option<String>, peers: Vec<String>) -> Self {
        self.delegated_parent = parent;
        self.peer_sources = peers;
        self
    }

    pub(super) fn derived_control(
        &self,
        name: &str,
        parent: Option<&str>,
        peers: &[String],
    ) -> bool {
        self.discovery_enabled
            && matches!(name, SEARCH | DESCRIBE)
            && self.delegated_parent.as_deref() == parent
            && self.peer_sources.as_slice() == peers
    }

    pub(super) fn finish_with_reply(&self, guidance: &'static str) {
        self.final_reply.get_or_init(|| guidance);
    }

    fn scope_current(&self, state: &DaemonState) -> Result<(), &'static str> {
        if self.final_reply.get().is_some()
            || self.cancel.is_cancelled()
            || !state.agents.contains_key(&self.run.agent_id)
            || !state
                .sessions
                .contains(&self.run.agent_id, &self.run.session_id)
            || !state.runs.get(&self.run.run_id).is_some_and(|record| {
                record.agent_id == self.run.agent_id
                    && record.session_id == self.run.session_id
                    && record.status.is_in_flight()
                    && record.stop.is_none()
            })
            || self.peer_sources.len() > anima_core::MAX_AGENT_COMMUNICATION_HOPS
            || self
                .peer_sources
                .iter()
                .any(|id| !state.agents.contains_key(id))
        {
            return Err(REFUSED);
        }
        if let Some(parent) = &self.delegated_parent {
            let config = state.agents.get(parent).ok_or(REFUSED)?.config();
            if !crate::agent_runs::is_standalone_config(config) {
                return Err(REFUSED);
            }
        }
        Ok(())
    }

    fn entry_current(&self, state: &DaemonState, name: &str) -> Result<(), &'static str> {
        let entry = self.entries.get(name).ok_or(REFUSED)?;
        let canonical = state
            .agents
            .get(&self.run.agent_id)
            .ok_or(REFUSED)?
            .config();
        if !crate::permissions::PermissionMode::permits(canonical, name) {
            return Err(REFUSED);
        }
        match &entry.origin {
            Origin::Explicit(source) | Origin::MemoryAdd(source) => {
                if !canonical
                    .tools
                    .iter()
                    .flatten()
                    .any(|current| current == source)
                {
                    return Err(REFUSED);
                }
            }
            Origin::MainChatClear => {
                let run = state.runs.get(&self.run.run_id).ok_or(REFUSED)?;
                let session = state
                    .sessions
                    .get(&self.run.agent_id, &self.run.session_id)
                    .ok_or(REFUSED)?;
                if !self.peer_sources.is_empty()
                    || self.delegated_parent.is_some()
                    || crate::agent_runs::is_helper_config(canonical)
                    || run.agent_id != self.run.agent_id
                    || run.session_id != self.run.session_id
                    || !matches!(
                        run.source,
                        crate::runs::RunSource::Web | crate::runs::RunSource::Api
                    )
                    || run.system_followup.unwrap_or(false)
                    || run.parent_run_id.is_some()
                    || !run.status.is_in_flight()
                    || !session.main_chat
                    || !session.has_main_chat_identity()
                {
                    return Err(REFUSED);
                }
            }
            Origin::OwnerChatControl => {
                if !self.peer_sources.is_empty()
                    || self.delegated_parent.is_some()
                    || crate::agent_runs::chat_controls::validate_owner_chat(state, &self.run)
                        .is_err()
                    || (name == super::about_me::NAME
                        && state.growing(&self.run.agent_id).is_none())
                {
                    return Err(REFUSED);
                }
            }
            Origin::HostDerived => {} // Ordinary host-derived team grants remain unchanged.
            Origin::Mcp(stamp) => {
                let access = crate::mcp::McpToolAccess::for_agent(state, &self.agent.id);
                if access == crate::mcp::McpToolAccess::Denied
                    || (access == crate::mcp::McpToolAccess::Review
                        && !canonical
                            .tools
                            .iter()
                            .flatten()
                            .any(|current| current == &entry.descriptor))
                {
                    return Err(REFUSED);
                }
                let call = ToolCall {
                    id: "catalog".into(),
                    name: name.into(),
                    args: Default::default(),
                };
                let current = self
                    .mcp
                    .as_ref()
                    .ok_or(REFUSED)?
                    .capture_dispatch(&self.agent, &call, &self.run)
                    .map_err(|_| REFUSED)?;
                if current.connection_id != stamp.connection_id
                    || current.descriptor_digest != stamp.descriptor_digest
                    || current.connection_version != stamp.connection_version
                    || current.wire_generation != stamp.wire_generation
                    || current.grant_epoch != stamp.grant_epoch
                {
                    return Err(REFUSED);
                }
            }
        }
        if let Some(parent) = &self.delegated_parent {
            if !state
                .agents
                .get(parent)
                .ok_or(REFUSED)?
                .config()
                .allows_tool(name)
            {
                return Err(REFUSED);
            }
        }
        for source in &self.peer_sources {
            let config = state.agents.get(source).ok_or(REFUSED)?.config();
            if !matches!(
                name,
                "list_workspace_agents" | "send_message" | "broadcast_message"
            ) && !config.allows_tool(name)
            {
                return Err(REFUSED);
            }
        }
        Ok(())
    }

    async fn scope(&self, agent: &AgentState, run: &RunLink) -> Result<SharedDaemonState, String> {
        if run != &self.run || agent.id != self.run.agent_id {
            return Err(REFUSED.into());
        }
        let state = self.state.upgrade().ok_or(REFUSED)?;
        {
            let guard = state.read().await;
            self.scope_current(&guard).map_err(str::to_string)?;
        }
        Ok(state)
    }

    pub(crate) async fn check(
        &self,
        agent: &AgentState,
        run: &RunLink,
        name: &str,
    ) -> Result<(), String> {
        let state = self.state.upgrade().ok_or(REFUSED)?;
        let guard = state.read().await;
        self.check_current(&guard, agent, run, name)
    }

    pub(crate) fn check_current(
        &self,
        state: &DaemonState,
        agent: &AgentState,
        run: &RunLink,
        name: &str,
    ) -> Result<(), String> {
        if run != &self.run || agent.id != self.run.agent_id {
            return Err(REFUSED.into());
        }
        self.scope_current(state).map_err(str::to_string)?;
        if matches!(name, SEARCH | DESCRIBE) {
            let current = state
                .agents
                .get(&self.run.agent_id)
                .ok_or(REFUSED)?
                .config();
            return (self.discovery_enabled
                && crate::agent_runs::tool_scope::discovery_configured(current))
            .then_some(())
            .ok_or_else(|| REFUSED.into());
        }
        self.entry_current(state, name).map_err(str::to_string)
    }

    pub(crate) fn still_permitted(&self, state: &DaemonState, name: &str) -> bool {
        self.check_current(state, &self.agent, &self.run, name)
            .is_ok()
    }

    fn candidate_current(&self, state: &DaemonState, name: &str) -> bool {
        if !self.plan.permits(name) {
            return false;
        }
        if super::is_browser_tool(name)
            && state
                .browser_service
                .as_ref()
                .is_some_and(|service| service.controls_blocked(&self.run))
        {
            return false;
        }
        self.route_available(state, name) && self.accessible(state, name)
    }

    fn accessible(&self, state: &DaemonState, name: &str) -> bool {
        let owner =
            crate::agent_runs::config_helper_parent(&self.agent.config).unwrap_or(&self.agent.id);
        let Some(current) = state.agents.get(&self.run.agent_id) else {
            return false;
        };
        let policy = crate::permissions::PermissionMode::policy_for_call(
            current.config(),
            name,
            state.approvals.policy(owner),
        );
        self.entry_current(state, name).is_ok()
            && policy.action(crate::approvals::policy::risk_class(name))
                != Some(crate::approvals::PolicyAction::Deny)
            && (name.starts_with("mcp_")
                || (self.native_configured)(state, &self.run.agent_id, name))
    }

    pub(crate) fn offer_session_controls(&self, names: &[&str]) {
        if !self.discovery_enabled {
            return;
        }
        // Reuse the run's bounded selection. The next request still checks
        // current grants, readiness, policy and the remaining tool budget.
        let captured = names
            .iter()
            .filter(|name| self.entries.contains_key(**name))
            .map(|name| (*name).to_owned())
            .collect::<Vec<_>>();
        self.hydrate(&captured);
    }

    fn hydrate(&self, names: &[String]) {
        let mut hydrated = self
            .hydrated
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        // Why: tools offered on every request need no place here.
        for name in names.iter().filter(|name| {
            !ESSENTIALS.contains(&name.as_str()) && !CHAT_CONTROLS.contains(&name.as_str())
        }) {
            hydrated.retain(|current| current != name);
            hydrated.push_back(name.clone());
            while hydrated.len() > MAX_HYDRATED
                || hydrated
                    .iter()
                    .filter_map(|name| self.entries.get(name))
                    .map(|entry| entry.bytes)
                    .sum::<usize>()
                    > MAX_SCHEMA_BYTES
            {
                hydrated.pop_front();
            }
        }
    }

    /// A hint for the first request only. Use the ordinary run-local LRU so
    /// preloading has the same size ceiling, revalidation and eviction as search.
    fn preload_owner_tools(&self, input: &str) {
        let bounded = input
            .chars()
            .take(2048)
            .collect::<String>()
            .to_ascii_lowercase();
        let words = bounded
            .split(|c: char| !c.is_alphanumeric() && c != '_')
            .filter(|word| !word.is_empty())
            .collect::<BTreeSet<_>>();
        // Only literal identifiers can preload a granted schema. A topic,
        // filename or application mentioned in a request never selects a method.
        let names = words
            .into_iter()
            .filter(|name| !name.starts_with("mcp_"))
            .filter(|name| {
                name.contains('_')
                    || self
                        .owner_route
                        .as_ref()
                        .is_some_and(|route| route.preferred.as_deref() == Some(*name))
            })
            .filter(|name| self.entries.contains_key(*name))
            .map(str::to_owned)
            .collect::<Vec<_>>();
        self.hydrate(&names);
    }

    pub(super) fn inherit_hydration(&mut self, previous: &Self) {
        self.plan.clone_from(&previous.plan);
        self.final_reply.clone_from(&previous.final_reply);
        self.owner_route.clone_from(&previous.owner_route);
        let names = previous
            .hydrated
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .iter()
            .filter(|name| self.entries.contains_key(*name))
            .cloned()
            .collect::<Vec<_>>();
        self.hydrate(&names);
    }

    pub(crate) async fn search(
        &self,
        agent: &AgentState,
        run: &RunLink,
        query: &str,
        limit: usize,
    ) -> Result<String, String> {
        if query.chars().count() > 256 || query.trim().is_empty() || !(1..=5).contains(&limit) {
            return Err(
                "search_tools requires a query of 1 to 256 characters and limit from 1 to 5".into(),
            );
        }
        let state = self.scope(agent, run).await?;
        let query = query.trim().to_lowercase();
        // An exact advertised name needs no full-catalog indexing. A remote
        // name may exist on several connections and still needs ranking.
        let exact = self.entries.get(&query).or_else(|| {
            self.entries
                .values()
                .find(|entry| entry.descriptor.name.to_lowercase() == query)
        });
        let entries: Vec<_> = match exact {
            Some(entry) if entry.bytes <= MAX_SCHEMA_BYTES => vec![entry],
            Some(_) => Vec::new(),
            None => self
                .entries
                .values()
                .filter(|entry| entry.bytes <= MAX_SCHEMA_BYTES)
                .collect(),
        };
        let identities: BTreeMap<_, _> = {
            let guard = state.read().await;
            self.check_current(&guard, agent, run, SEARCH)?;
            entries
                .iter()
                .filter_map(|entry| {
                    mcp_identity(&guard, entry)
                        .map(|identity| (entry.descriptor.name.clone(), identity))
                })
                .collect()
        };
        // Keep term weights stable across the captured catalog. Recheck access
        // after ranking, before any entry consumes a result or schema slot.
        let mut ranked = if exact.is_some() {
            entries
        } else {
            let inputs: Vec<_> = entries
                .iter()
                .map(|entry| ranking::RankInput {
                    name: &entry.descriptor.name,
                    description: &entry.descriptor.description,
                    owner_control: self.owner_route.is_some()
                        && matches!(
                            entry.origin,
                            Origin::OwnerChatControl | Origin::MainChatClear
                        ),
                    identity_words: identities
                        .get(&entry.descriptor.name)
                        .map(McpIdentity::words)
                        .unwrap_or_default(),
                })
                .collect();
            let mut scores = vec![0.0; entries.len()];
            for (index, score) in ranking::score(&query, &inputs) {
                scores[index] = score;
            }
            for (index, entry) in entries.iter().enumerate() {
                if identities
                    .get(&entry.descriptor.name)
                    .is_some_and(|identity| identity.remote_name.to_lowercase() == query)
                {
                    scores[index] = EXACT_REMOTE_NAME_SCORE;
                }
            }
            let mut ranked: Vec<_> = scores
                .into_iter()
                .zip(entries)
                .filter(|(score, _)| *score > 0.0)
                .collect();
            let impact = |entry: &Entry| {
                self.owner_route
                    .as_ref()
                    .map_or(0, |_| routing::intrusiveness(&entry.descriptor.name))
            };
            ranked.sort_by(|(a, left), (b, right)| {
                b.total_cmp(a)
                    .then_with(|| impact(left).cmp(&impact(right)))
                    .then_with(|| left.descriptor.name.cmp(&right.descriptor.name))
            });
            ranked.into_iter().map(|(_, entry)| entry).collect()
        };
        let guard = state.read().await;
        self.check_current(&guard, agent, run, SEARCH)?;
        let stop = self.select_route(&guard, exact.is_some(), &query, &identities, &mut ranked);
        if stop.is_some() {
            ranked.clear();
        }
        let runtime_observation = crate::routes::capabilities::runtime_observation(&guard);
        let encode = |tools: &[serde_json::Value]| {
            let mut result = json!({"tools":tools,"runtimeObservation":runtime_observation,"schemaVisibility":SCHEMA_VISIBILITY});
            if self.owner_route.is_some() || stop.is_some() {
                result["route"] = self.advice(stop, tools);
            }
            result.to_string()
        };
        let mut summaries = Vec::new();
        let mut result = encode(&summaries);
        if result.len() > MAX_RESULT_BYTES {
            return Err("Runtime observation exceeds the result budget".into());
        }
        let mut names = Vec::new();
        let mut schema_bytes = 0;
        for entry in ranked {
            if names.len() == limit {
                break;
            }
            if schema_bytes + entry.bytes > MAX_SCHEMA_BYTES
                || !self.candidate_current(&guard, &entry.descriptor.name)
            {
                continue;
            }
            summaries.push(entry.summary(identities.get(&entry.descriptor.name)));
            let candidate = encode(&summaries);
            if candidate.len() > MAX_RESULT_BYTES {
                summaries.pop();
                continue;
            }
            result = candidate;
            names.push(entry.descriptor.name.clone());
            schema_bytes += entry.bytes;
        }
        drop(guard);
        self.hydrate(&names);
        Ok(result)
    }

    pub(crate) async fn describe(
        &self,
        agent: &AgentState,
        run: &RunLink,
        name: &str,
    ) -> Result<String, String> {
        if name.is_empty() || name.len() > 256 {
            return Err("describe_tool requires an exact name of 1 to 256 bytes".into());
        }
        self.check(agent, run, name).await?;
        let entry = self.entries.get(name).ok_or(REFUSED)?;
        if entry.bytes > MAX_SCHEMA_BYTES {
            return Err("Tool schema exceeds the run hydration budget".into());
        }
        let result = {
            let state = self.state.upgrade().ok_or(REFUSED)?;
            let guard = state.read().await;
            self.check_current(&guard, agent, run, DESCRIBE)?;
            if !self.has_tool_budget(&guard) {
                return Err(
                    "Tool budget exhausted. Report completed work and the remaining step.".into(),
                );
            }
            if !self.candidate_current(&guard, name) {
                return Err(REFUSED.into());
            }
            let runtime_observation = crate::routes::capabilities::runtime_observation(&guard);
            let mut summary = entry.summary(mcp_identity(&guard, entry).as_ref());
            summary["runtimeObservation"] = json!(runtime_observation);
            summary["schemaVisibility"] = json!(SCHEMA_VISIBILITY);
            summary.to_string()
        };
        if result.len() > MAX_RESULT_BYTES {
            return Err("Tool summary exceeds the result budget".into());
        }
        self.hydrate(&[name.into()]);
        Ok(result)
    }
}
impl RunToolCatalog {
    fn candidate_names(&self) -> BTreeSet<String> {
        if !self.discovery_enabled {
            return self.entries.keys().cloned().collect();
        }
        // Never hold the LRU mutex while reading daemon or MCP authority.
        let mut names: BTreeSet<String> = self
            .hydrated
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .iter()
            .cloned()
            .collect();
        names.extend(
            ESSENTIALS
                .iter()
                .filter(|name| self.entries.contains_key(**name))
                .map(|name| (*name).into()),
        );
        if self.discovery_enabled {
            names.extend([SEARCH.into(), DESCRIBE.into()]);
        }
        names
    }

    fn checked_names(&self, guard: &DaemonState, mut names: BTreeSet<String>) -> BTreeSet<String> {
        if self.scope_current(guard).is_err() || !self.has_tool_budget(guard) {
            return BTreeSet::new();
        }
        // A captured control for this exact owner/main-chat run, revalidated
        // independently of ordinary catalog grants on every model request.
        if self.entry_current(guard, "clear_main_chat").is_ok() {
            names.insert("clear_main_chat".into());
        }
        for name in CHAT_CONTROLS {
            if self.entry_current(guard, name).is_ok() {
                names.insert((*name).into());
            }
        }
        if self.plan.waiting() {
            names.insert(crate::tools::PLAN_TOOL.into());
        }
        names.retain(|name| {
            if matches!(name.as_str(), SEARCH | DESCRIBE) {
                self.discovery_enabled
                    && guard.agents.get(&self.run.agent_id).is_some_and(|agent| {
                        crate::agent_runs::tool_scope::discovery_configured(agent.config())
                    })
            } else {
                self.candidate_current(guard, name)
            }
        });
        names
    }
}
#[async_trait::async_trait]
impl ModelToolSelector for RunToolCatalog {
    fn final_reply_guidance(&self) -> Option<&'static str> {
        self.final_reply.get().copied()
    }

    fn visible_tool_names(&self) -> BTreeSet<String> {
        let names = self.candidate_names();
        let Some(state) = self.state.upgrade() else {
            return BTreeSet::new();
        };
        // Synchronous UI inspection remains nonblocking and fails closed.
        let Ok(guard) = state.try_read() else {
            return BTreeSet::new();
        };
        self.checked_names(&guard, names)
    }

    async fn visible_tool_names_for_request(&self) -> BTreeSet<String> {
        let names = self.candidate_names();
        let Some(state) = self.state.upgrade() else {
            return BTreeSet::new();
        };
        // A busy registry must not silently turn the next model call into a
        // tool-less final answer. Validate after waiting, under a fresh guard.
        tokio::select! {
            biased;
            _ = self.cancel.cancelled() => BTreeSet::new(),
            guard = state.read() => self.checked_names(&guard, names),
        }
    }
}
fn clip(value: &str, max: usize) -> &str {
    let mut end = value.len().min(max);
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    &value[..end]
}

pub(super) fn register(registry: &mut super::ToolRegistry) {
    let mut query = super::non_blank_string_parameter(
        "What the tool should do in plain words, or a tool name; at most 256 characters",
    );
    if let DataValue::Object(schema) = &mut query {
        schema.insert("maxLength".into(), DataValue::Number(256.0));
    }
    let mut name = super::non_blank_string_parameter(
        "Exact tool name returned by search_tools, at most 256 bytes",
    );
    if let DataValue::Object(schema) = &mut name {
        schema.insert("maxLength".into(), DataValue::Number(256.0));
    }
    registry.register(super::tool_descriptor(SEARCH,"Find permitted tools for a plain-language goal or exact name. In owner chat, use the suggested route or follow its next step if blocked. Returns up to five summaries and advertises selected schemas on the next model call in this run. Discovery does not execute a tool or grant permission.",super::object_parameters(vec![super::required_parameter("query",query),super::optional_parameter("limit",super::bounded_integer_parameter("Maximum summaries, default 3",1,5))])),execute);
    registry.register(super::tool_descriptor(DESCRIBE,"Advertise one exact permitted tool schema on the next model call in this same run and return its compact description. Continue the original task when required. Discovery does not execute the tool; current grants and ordinary approval remain required.",super::object_parameters(vec![super::required_parameter("name",name)])),execute);
}
fn execute(
    context: super::ToolExecutionContext,
    agent: AgentState,
    user: Message,
    call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let (Some(catalog), Some(run)) = (&context.tool_catalog, &context.run_link) else {
            return TaskResult::error("Run tool discovery context is unavailable", 0);
        };
        if user.agent_id != agent.id {
            return TaskResult::error(REFUSED, 0);
        }
        let result = match call.name.as_str() {
            SEARCH => {
                if call
                    .args
                    .keys()
                    .any(|key| !matches!(key.as_str(), "query" | "limit"))
                {
                    return TaskResult::error("Unknown search_tools argument", 0);
                }
                let query = match call.args.get("query") {
                    Some(DataValue::String(value)) => value,
                    _ => return TaskResult::error("search_tools query must be a string", 0),
                };
                let limit = match call.args.get("limit") {
                    None => 3,
                    Some(DataValue::Number(value))
                        if value.is_finite()
                            && value.fract() == 0.0
                            && (1.0..=5.0).contains(value) =>
                    {
                        *value as usize
                    }
                    _ => {
                        return TaskResult::error(
                            "search_tools limit must be an integer from 1 to 5",
                            0,
                        );
                    }
                };
                catalog.search(&agent, run, query, limit).await
            }
            DESCRIBE => {
                if call.args.keys().any(|key| key != "name") {
                    return TaskResult::error("Unknown describe_tool argument", 0);
                }
                let name = match call.args.get("name") {
                    Some(DataValue::String(value)) => value,
                    _ => return TaskResult::error("describe_tool name must be a string", 0),
                };
                catalog.describe(&agent, run, name).await
            }
            _ => Err(REFUSED.into()),
        };
        match result {
            Ok(text) => TaskResult::success(
                Content {
                    text,
                    ..Default::default()
                },
                0,
            ),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}
