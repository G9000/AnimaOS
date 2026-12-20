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
use std::sync::{Arc, Mutex, Weak};
use tokio::sync::RwLock;

mod ranking;
mod routing;

const SEARCH: &str = "search_tools";
const DESCRIBE: &str = "describe_tool";
const MAX_HYDRATED: usize = 8;
const MAX_SCHEMA_BYTES: usize = 64 * 1024;
const MAX_RESULT_BYTES: usize = 4096;
/// An exact MCP remote name outranks any relevance score.
const EXACT_REMOTE_NAME_SCORE: f64 = 1e8;
const ESSENTIALS: &[&str] = &["clarify", "get_current_time", "todo_list", "memory_search"];
const REFUSED: &str = "Run tool catalog authority changed or is unavailable";

const CONTINUATION_GUIDANCE: &str = "Tool discovery is preparation. Use search_tools for a capability or describe_tool for an exact name. Selected schemas appear on the next call in this same run. Continue the authorized task with the visible tools. If the user only asked to find or list tools, report without execution. Discovery grants no permission.";
const SCHEMA_VISIBILITY: &str = "Discovery does not execute tools. Selected schemas appear on the next call in this same run. Continue authorized work subject to approval.";

// Keep these large, task-specific controls discoverable by name without
// including their entire schemas on every unrelated owner-chat request.
pub(crate) const SKILL_TOOLS: &[&str] = &[
    "import_github_skill",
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
        ("Interactive charts, dashboards and trackers", RESULT_TOOLS),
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
    DiscordThreadControl,
    DiscordGuildControl,
    Mcp(crate::mcp::McpDispatchStamp),
}
/// A captured ceiling over the final, filtered run descriptors. Its only
/// mutable state is bounded advertisement history, never grants or schemas.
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
    discovery_enabled: bool,
    delegated_parent: Option<String>,
    peer_sources: Vec<String>,
    discord_thread: Option<crate::connectors::discord::thread_tools::DiscordThreadScope>,
    discord_guild: Option<crate::connectors::discord::guild_tools::DiscordGuildScope>,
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
                    _ if matches!(
                        descriptor.name.as_str(),
                        "send_discord_file" | "read_discord_thread"
                    ) =>
                    {
                        Origin::DiscordThreadControl
                    }
                    _ if descriptor.name == "rename_discord_thread"
                        || super::discord_channels::NAMES.contains(&descriptor.name.as_str()) =>
                    {
                        Origin::DiscordGuildControl
                    }
                    _ if descriptor.name == "clear_main_chat" => Origin::MainChatClear,
                    _ if matches!(
                        descriptor.name.as_str(),
                        "rename_chat"
                            | "manage_chat_goal"
                            | "compact_chat"
                            | "export_chat"
                            | "change_look"
                            | "set_agent_talk"
                            | "manage_mcp"
                            | "import_github_skill"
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
            discovery_enabled: crate::agent_runs::tool_scope::discovery_configured(original),
            delegated_parent: None,
            peer_sources: Vec::new(),
            discord_thread: None,
            discord_guild: None,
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

    pub(crate) fn with_origins(mut self, parent: Option<String>, peers: Vec<String>) -> Self {
        self.delegated_parent = parent;
        self.peer_sources = peers;
        self
    }
    pub(crate) fn with_discord_thread(
        mut self,
        scope: Option<crate::connectors::discord::thread_tools::DiscordThreadScope>,
    ) -> Self {
        self.discord_thread = scope;
        self
    }

    pub(crate) fn with_discord_guild(
        mut self,
        scope: Option<crate::connectors::discord::guild_tools::DiscordGuildScope>,
    ) -> Self {
        self.discord_guild = scope;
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

    fn scope_current(&self, state: &DaemonState) -> Result<(), &'static str> {
        if self.cancel.is_cancelled()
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
                {
                    return Err(REFUSED);
                }
            }
            Origin::DiscordThreadControl => {
                if self.delegated_parent.is_some()
                    || !self.peer_sources.is_empty()
                    || !self
                        .discord_thread
                        .as_ref()
                        .is_some_and(|scope| scope.valid_for(state, &self.run))
                {
                    return Err(REFUSED);
                }
            }
            Origin::DiscordGuildControl => {
                if self.delegated_parent.is_some()
                    || !self.peer_sources.is_empty()
                    || (name == "rename_discord_thread"
                        && !self
                            .discord_thread
                            .as_ref()
                            .is_some_and(|scope| scope.valid_for(state, &self.run)))
                    || !self
                        .discord_guild
                        .as_ref()
                        .is_some_and(|scope| scope.valid_for(state, &self.run))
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
        self.route_available(state, name) && self.accessible(state, name)
    }

    fn accessible(&self, state: &DaemonState, name: &str) -> bool {
        let owner =
            crate::agent_runs::config_helper_parent(&self.agent.config).unwrap_or(&self.agent.id);
        self.entry_current(state, name).is_ok()
            && state
                .approvals
                .policy(owner)
                .action(crate::approvals::policy::risk_class(name))
                != Some(crate::approvals::PolicyAction::Deny)
            && (name.starts_with("mcp_")
                || (self.native_configured)(state, &self.run.agent_id, name))
    }

    fn hydrate(&self, names: &[String]) {
        let mut hydrated = self
            .hydrated
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        for name in names {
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
        let mut names = Vec::new();
        names.extend(self.preferred_read());
        if words.contains("skill")
            || words.contains("skills")
            || bounded.trim_start().starts_with("/skill ")
        {
            names.extend_from_slice(SKILL_TOOLS);
        }
        if [
            "chart",
            "charts",
            "dashboard",
            "dashboards",
            "tracker",
            "trackers",
        ]
        .iter()
        .any(|word| words.contains(word))
        {
            names.extend_from_slice(RESULT_TOOLS);
        }
        // An explicit native identifier can save a discovery round trip.
        // Never infer an MCP alias or route an action from user text.
        names.extend(
            words
                .iter()
                .copied()
                .filter(|word| word.contains('_') && !word.starts_with("mcp_")),
        );
        let names = names
            .into_iter()
            .filter(|name| self.entries.contains_key(*name))
            .map(str::to_owned)
            .collect::<Vec<_>>();
        self.hydrate(&names);
    }

    pub(super) fn inherit_hydration(&mut self, previous: &Self) {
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
        for name in [
            "rename_chat",
            "manage_chat_goal",
            "rename_discord_thread",
            "send_discord_file",
            "read_discord_thread",
            "compact_chat",
            "export_chat",
            "change_look",
            "set_agent_talk",
            "manage_mcp",
        ] {
            if self.entry_current(guard, name).is_ok() {
                names.insert(name.into());
            }
        }
        for name in super::discord_channels::NAMES {
            if self.entry_current(guard, name).is_ok() {
                names.insert((*name).into());
            }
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
