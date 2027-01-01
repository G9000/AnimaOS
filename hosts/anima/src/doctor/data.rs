//! What the server says about itself, and what that means for the owner.
//! Every field is optional in the answers, so an older server still reads.

use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::Value;

use super::canvas::Ink;
use super::words::{many, money, number, short_day, span, Clock};

/// Failures in a row before an automation counts as failing. The server's own
/// check uses the same number.
const KEEPS_FAILING: u64 = 3;

/// How something is, as its sign on the screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Mark {
    Off,
    Fine,
    Working,
    Care,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Status {
    pub version: String,
    pub uptime_seconds: u64,
    pub readiness: Readiness,
    pub storage: Storage,
    pub providers: Vec<Provider>,
    pub connectors: Vec<Telegram>,
    pub automations: AutomationCounts,
    pub runs: Runs,
    pub limits: Limits,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Readiness {
    pub status: String,
    pub issues: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Storage {
    pub history: History,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct History {
    pub ephemeral: bool,
    pub healthy: Option<bool>,
    pub failing_since_ms: Option<u64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Provider {
    pub id: String,
    pub label: String,
    pub configured: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Telegram {
    pub status: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct AutomationCounts {
    pub total: u64,
    pub enabled: u64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Runs {
    pub running: u64,
    pub queued: u64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Limits {
    pub max_request_bytes: u64,
    pub max_concurrent_runs: u64,
    pub queued_runs_per_agent: u64,
    pub max_background_processes: u64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Agent {
    pub id: String,
    pub name: String,
    pub config: AgentConfig,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct AgentConfig {
    pub provider: Option<String>,
    pub model: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Automation {
    pub id: String,
    pub agent_id: String,
    pub name: String,
    pub enabled: bool,
    pub next_due_at_ms: u64,
    pub removes_at_ms: Option<u64>,
    pub done_at_ms: Option<u64>,
    pub last_outcome: Option<Outcome>,
    pub counters: Counters,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Outcome {
    pub occurred_at_ms: u64,
    pub error_code: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Counters {
    pub runs: u64,
    pub failures: u64,
    pub consecutive_failures: u64,
}

impl Automation {
    fn keeps_failing(&self) -> bool {
        self.enabled && self.counters.consecutive_failures >= KEEPS_FAILING
    }

    /// Switched off by someone, rather than finished.
    fn paused(&self) -> bool {
        !self.enabled && self.done_at_ms.is_none() && self.removes_at_ms.is_none()
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Approval {
    pub agent_id: String,
    pub tool: String,
}

/// The memory index, from the server's own check-up.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Memory {
    pub state: String,
    pub count: u64,
}

impl Memory {
    /// Reads `ready; 1284 indexed vectors; ...`.
    fn read(detail: &str) -> Option<Self> {
        let mut parts = detail.split("; ");
        let state = parts.next()?.to_string();
        let count = parts
            .next()?
            .strip_suffix(" indexed vectors")?
            .parse()
            .ok()?;
        Some(Self { state, count })
    }
}

/// An account, channel or tool server that Anima is connected to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Connection {
    pub name: String,
    pub mark: Mark,
    pub detail: String,
}

impl Connection {
    fn new(name: &str, status: &str, enabled: bool) -> Self {
        let (mark, detail) = match status {
            _ if !enabled => (Mark::Off, "Turned off"),
            "active" | "ready" => (Mark::Fine, "Connected"),
            "connecting" | "reconnecting" | "reconciling" => (Mark::Fine, "Connecting"),
            "pairing" => (Mark::Off, "Not finished"),
            "disabled" | "disconnected" | "stopping" => (Mark::Off, "Not connected"),
            "reauthRequired" | "credentialRequired" => (Mark::Care, "Sign in again"),
            "needs_review" => (Mark::Care, "Needs your look"),
            "pollConflict" => (Mark::Care, "Open somewhere else"),
            _ => (Mark::Care, "Has a problem"),
        };
        Self {
            name: name.to_string(),
            mark,
            detail: detail.to_string(),
        }
    }
}

/// The places an agent's connections are listed, and what each is called.
pub const CONNECTIONS: [(&str, &str); 8] = [
    ("connectors/discord", "Discord"),
    ("connectors/mail/gmail", "Gmail"),
    ("connectors/mail/outlook", "Outlook"),
    ("connectors/mail/email", "Email"),
    ("connectors/gdrive", "Google Drive"),
    ("connectors/gcalendar", "Calendar"),
    ("connectors/microsoft-files", "Microsoft files"),
    // Each of these has a name of its own.
    ("mcp-connections", ""),
];

/// The connections in one answer of a [`CONNECTIONS`] place.
pub fn connections(name: &str, answer: &Value) -> Vec<Connection> {
    let listed = ["connectors", "connections"]
        .iter()
        .find_map(|key| answer[*key].as_array());
    let single = answer.get("connector").filter(|one| one.is_object());
    listed
        .into_iter()
        .flatten()
        .chain(single)
        .map(|one| {
            let status = one["status"].as_str().or(one["state"].as_str());
            Connection::new(
                one["label"].as_str().unwrap_or(name),
                status.unwrap_or_default(),
                one["enabled"].as_bool().unwrap_or(true),
            )
        })
        .collect()
}

/// One line for each name: the agents' connections together, with whatever
/// needs care first, then those not set up at all.
pub fn merge(status: &Status, found: Vec<Connection>) -> Vec<Connection> {
    let telegram = status
        .connectors
        .iter()
        .map(|one| Connection::new("Telegram", &one.status, one.enabled));
    let mut by_name = BTreeMap::<String, Connection>::new();
    for one in telegram.chain(found) {
        let worst = by_name
            .get(&one.name)
            .is_none_or(|known| known.mark < one.mark);
        if worst {
            by_name.insert(one.name.clone(), one);
        }
    }
    let missing = CONNECTIONS
        .iter()
        .map(|(_, name)| *name)
        .chain(["Telegram"])
        .filter(|name| !name.is_empty() && !by_name.contains_key(*name))
        .map(|name| Connection {
            name: name.to_string(),
            mark: Mark::Off,
            detail: "Not set up".to_string(),
        })
        .collect::<Vec<_>>();
    let mut all = by_name.into_values().chain(missing).collect::<Vec<_>>();
    all.sort_by_key(|one| (std::cmp::Reverse(one.mark), one.detail == "Not set up"));
    all
}

/// What this month cost, and the owner's limit for it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Month {
    pub spent: u64,
    pub limit: Option<u64>,
}

/// Everything that is looked at every few seconds.
#[derive(Clone, Debug, Default)]
pub struct Seen {
    pub status: Status,
    pub memory: Option<Memory>,
    /// Whether the browser Anima drives is set up.
    pub browser: bool,
    pub desktop: bool,
    pub agents: Vec<Agent>,
    pub automations: Vec<Automation>,
    pub approvals: Vec<Approval>,
}

/// Everything that is looked at once a minute.
#[derive(Clone, Debug, Default)]
pub struct Slow {
    pub connections: Vec<Connection>,
    pub month: Option<Month>,
    /// The version that is ready to install.
    pub update: Option<String>,
}

/// Reads `/api/doctor` into `seen`.
pub fn read_checks(seen: &mut Seen, report: &Value) {
    let check = |id: &str| {
        report["checks"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|check| check["id"] == id)
    };
    seen.memory = check("memory-index")
        .and_then(|check| check["detail"].as_str())
        .and_then(Memory::read);
    seen.browser = check("browser").is_some_and(|check| check["configured"] == true);
    seen.desktop = report["runtime"]["desktopAvailable"] == true;
}

/// Where a row of the health page leads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Leads {
    Nowhere,
    Activity,
    Usage,
    /// The page of what is available, at one of its lists.
    Available(usize),
    Problem(Box<Problem>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    pub title: String,
    pub said: Vec<String>,
    /// The automation that can be paused from here.
    pub pause: Option<Pausable>,
    pub card: Vec<(Ink, String)>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pausable {
    pub agent: String,
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Row {
    pub name: &'static str,
    pub mark: Mark,
    pub detail: String,
    pub leads: Leads,
}

impl Row {
    fn fine(name: &'static str, detail: impl Into<String>, leads: Leads) -> Self {
        Self {
            name,
            mark: Mark::Fine,
            detail: detail.into(),
            leads,
        }
    }

    fn off(name: &'static str, detail: &str, leads: Leads) -> Self {
        Self {
            mark: Mark::Off,
            ..Self::fine(name, detail, leads)
        }
    }

    fn care(name: &'static str, detail: impl Into<String>, title: &str, said: &[&str]) -> Self {
        Self {
            mark: Mark::Care,
            ..Self::fine(
                name,
                detail,
                Leads::Problem(Box::new(Problem {
                    title: title.to_string(),
                    said: said.iter().map(ToString::to_string).collect(),
                    pause: None,
                    card: Vec::new(),
                })),
            )
        }
    }

    pub fn problem(&self) -> Option<&Problem> {
        match &self.leads {
            Leads::Problem(problem) => Some(problem),
            _ => None,
        }
    }
}

/// The health page, line by line.
pub fn rows(seen: &Seen, slow: Option<&Slow>, clock: &Clock) -> Vec<Row> {
    vec![
        anima(seen),
        model(seen),
        memory(seen),
        saving(seen, clock),
        automations(seen, clock),
        connected(slow),
        month(slow),
    ]
}

fn anima(seen: &Seen) -> Row {
    const NAME: &str = "Anima";
    let waiting = &seen.approvals;
    if seen.status.readiness.status == "not_ready" {
        let issues = &seen.status.readiness.issues;
        let why = issues.first().map_or("", String::as_str);
        return Row::care(
            NAME,
            "Running, but not ready",
            "I am running, but not ready",
            &["Something I need did not start.", why],
        );
    }
    if let Some(first) = waiting.first() {
        let who = seen
            .agents
            .iter()
            .find(|agent| agent.id == first.agent_id)
            .map_or("An agent", |agent| &agent.name);
        let more = match waiting.len() {
            1 => String::new(),
            count => format!("{} more wait after that.", count - 1),
        };
        let detail = match waiting.len() {
            1 => "1 thing waits for your yes".to_string(),
            count => format!("{count} things wait for your yes"),
        };
        return Row::care(
            NAME,
            detail,
            "I need your yes",
            &[&format!("{who} wants to use {}.", first.tool), &more],
        );
    }
    Row::fine(
        NAME,
        format!("Running for {}", span(seen.status.uptime_seconds)),
        Leads::Activity,
    )
}

fn model(seen: &Seen) -> Row {
    const NAME: &str = "Model";
    let provider = |agent: &Agent| {
        seen.status
            .providers
            .iter()
            .find(|one| Some(&one.id) == agent.config.provider.as_ref())
    };
    let missing = seen
        .agents
        .iter()
        .filter_map(|agent| Some((agent, provider(agent).filter(|one| !one.configured)?)))
        .collect::<Vec<_>>();
    if let Some((agent, provider)) = missing.first() {
        let others = match missing.len() {
            1 => String::new(),
            count => format!("{} need the same.", many(count as u64 - 1, "other agent")),
        };
        return Row::care(
            NAME,
            format!("{}’s model is not set up", agent.name),
            &format!("{} has no model to think with", agent.name),
            &[
                &format!("It uses {}, which is not set up.", provider.label),
                &others,
            ],
        );
    }
    let mut models = seen
        .agents
        .iter()
        .map(|agent| agent.config.model.as_str())
        .filter(|model| !model.is_empty())
        .collect::<Vec<_>>();
    models.sort_unstable();
    models.dedup();
    let leads = Leads::Available(0);
    match models.as_slice() {
        [] => Row::off(NAME, "Not chosen yet", leads),
        [one] => Row::fine(NAME, format!("{} is set up", short_model(one)), leads),
        all => Row::fine(NAME, format!("{} are set up", all.len()), leads),
    }
}

/// A model's own name, without the folders some providers put before it.
pub fn short_model(model: &str) -> &str {
    model.rsplit('/').next().unwrap_or(model)
}

fn memory(seen: &Seen) -> Row {
    const NAME: &str = "Memory";
    let Some(memory) = &seen.memory else {
        return Row::off(NAME, "Could not look", Leads::Nowhere);
    };
    let things = many(memory.count, "thing");
    let detail = match memory.state.as_str() {
        "downloading" | "rebuilding" => "Getting ready".to_string(),
        "off" => "Found by words only".to_string(),
        "fallback" => {
            return Row::care(
                NAME,
                "Found by words only",
                "I can only search memory by words",
                &[
                    "The part that understands meaning did not start.",
                    "Your memories are safe. Starting me again often helps.",
                ],
            )
        }
        _ if memory.count == 0 => "Nothing saved yet".to_string(),
        _ => format!("{things}, easy to find"),
    };
    Row::fine(NAME, detail, Leads::Nowhere)
}

fn saving(seen: &Seen, clock: &Clock) -> Row {
    const NAME: &str = "Saving";
    let history = &seen.status.storage.history;
    if history.healthy == Some(false) {
        let since = history.failing_since_ms.map_or_else(String::new, |at| {
            format!("It has failed since {}.", clock.moment(at))
        });
        return Row::care(
            NAME,
            "New chats are not being saved",
            "I can’t save right now",
            &[&since, "Keep me running, or what is new may be lost."],
        );
    }
    if history.ephemeral {
        return Row::care(
            NAME,
            "Nothing is kept",
            "I have nowhere to save",
            &["Chats will be gone when I stop."],
        );
    }
    Row::fine(NAME, "Everything is saved", Leads::Nowhere)
}

fn automations(seen: &Seen, clock: &Clock) -> Row {
    const NAME: &str = "Automations";
    let all = &seen.automations;
    let failing = all
        .iter()
        .filter(|one| one.keeps_failing())
        .collect::<Vec<_>>();
    if let Some(first) = failing.first() {
        let detail = match failing.len() {
            1 => "1 keeps failing".to_string(),
            count => format!("{count} keep failing"),
        };
        return Row {
            name: NAME,
            mark: Mark::Care,
            detail,
            leads: Leads::Problem(Box::new(failed(first, clock))),
        };
    }
    let counts = &seen.status.automations;
    if counts.total == 0 {
        return Row::off(NAME, "None yet", Leads::Nowhere);
    }
    let paused = all.iter().filter(|one| one.paused()).count();
    let missed = all
        .iter()
        .filter(|one| one.enabled && one.counters.consecutive_failures > 0)
        .count();
    let detail = match (paused, missed) {
        (_, 1..) => format!("{} on, {missed} failed last time", counts.enabled),
        (1.., _) => format!("{} on, {paused} paused", counts.enabled),
        _ if counts.enabled == 0 => "None on".to_string(),
        _ => format!("{} on, all fine", counts.enabled),
    };
    Row::fine(NAME, detail, Leads::Activity)
}

/// Why a run did not finish, where the code says more than that it failed.
fn reason(code: &str) -> Option<String> {
    let words = match code {
        "schedule_run_failed" => return None,
        "schedule_run_stopped" => "It was stopped before it finished.",
        "schedule_run_interrupted" => "Anima closed before it finished.",
        "schedule_target_unavailable" => "The chat it writes to is gone.",
        "schedule_recipient_changed" => "The person it writes to has changed.",
        other => return Some(format!("The reason given: {}.", other.replace('_', " "))),
    };
    Some(words.to_string())
}

fn failed(one: &Automation, clock: &Clock) -> Problem {
    let outcome = one.last_outcome.as_ref();
    let last = outcome.map_or_else(String::new, |outcome| {
        format!(", last {}", clock.moment(outcome.occurred_at_ms))
    });
    let failures = one.counters.consecutive_failures;
    let mut said = vec![format!("It failed {failures} times in a row{last}.")];
    if let Some(code) = outcome.and_then(|outcome| outcome.error_code.as_deref()) {
        said.extend(reason(code));
    }
    let worked = one.counters.runs.saturating_sub(one.counters.failures);
    Problem {
        title: format!("{} keeps failing", one.name),
        said,
        pause: Some(Pausable {
            agent: one.agent_id.clone(),
            id: one.id.clone(),
            name: one.name.clone(),
        }),
        card: vec![
            (
                Ink::Warn,
                format!("Failed {}", many(one.counters.failures, "time")),
            ),
            (Ink::Ink, format!("Worked {}", many(worked, "time"))),
            (
                Ink::Muted,
                format!("Next {}", clock.moment(one.next_due_at_ms)),
            ),
        ],
    }
}

fn connected(slow: Option<&Slow>) -> Row {
    const NAME: &str = "Connections";
    const LIST: Leads = Leads::Available(1);
    let Some(slow) = slow else {
        return Row::off(NAME, "Looking…", LIST);
    };
    if let Some(one) = slow.connections.iter().find(|one| one.mark == Mark::Care) {
        let title = match one.detail.as_str() {
            "Sign in again" => format!("{} needs you to sign in again", one.name),
            "Needs your look" => format!("{} changed and needs your look", one.name),
            "Open somewhere else" => format!("{} is in use somewhere else", one.name),
            _ => format!("{} has a problem", one.name),
        };
        return Row::care(
            NAME,
            format!("{}: {}", one.name, one.detail.to_lowercase()),
            &title,
            &["I can’t use it until then. Everything else still works."],
        );
    }
    match slow
        .connections
        .iter()
        .filter(|one| one.mark == Mark::Fine)
        .count()
    {
        0 => Row::off(NAME, "None yet", LIST),
        count => Row::fine(NAME, format!("{count} connected"), LIST),
    }
}

fn month(slow: Option<&Slow>) -> Row {
    const NAME: &str = "This month";
    let Some(slow) = slow else {
        return Row::off(NAME, "Looking…", Leads::Usage);
    };
    match slow.month {
        None => Row::off(NAME, "Could not look", Leads::Usage),
        Some(Month {
            spent,
            limit: Some(limit),
        }) if spent >= limit => Row::care(
            NAME,
            format!("{} of {}", money(spent), money(limit)),
            "This month’s limit is reached",
            &[
                &format!("You set {}. I stopped there.", money(limit)),
                "I go on when you raise it, or when a new month starts.",
            ],
        ),
        Some(Month { spent, limit }) => Row::fine(
            NAME,
            match limit {
                Some(limit) => format!("{} of {}", money(spent), money(limit)),
                None => format!("{} so far", money(spent)),
            },
            Leads::Usage,
        ),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Period {
    Today,
    Week,
    Month,
}

impl Period {
    pub const ALL: [Self; 3] = [Self::Today, Self::Week, Self::Month];

    pub fn name(self) -> &'static str {
        match self {
            Self::Today => "Today",
            Self::Week => "7 days",
            Self::Month => "30 days",
        }
    }

    pub fn next(self) -> Self {
        match self {
            Self::Today => Self::Week,
            Self::Week => Self::Month,
            Self::Month => Self::Today,
        }
    }

    /// How many days it shows; today is the last.
    pub fn days(self) -> u64 {
        match self {
            Self::Today => 1,
            Self::Week => 7,
            Self::Month => 30,
        }
    }

    fn labels(self, clock: &Clock) -> [String; 3] {
        match self {
            Self::Today => ["0:00", "12:00", "23:00"].map(str::to_string),
            Self::Week | Self::Month => [
                short_day(clock.day(self.days() - 1)),
                short_day(clock.day(self.days() / 2)),
                "Today".to_string(),
            ],
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Totals {
    pub calls: u64,
    pub prompt_tokens: u64,
    pub cached_prompt_tokens: u64,
    pub total_tokens: u64,
    pub cost_micros: u64,
    pub unpriced_calls: u64,
    pub subscription_calls: u64,
}

impl Totals {
    /// What it cost, or why it cost nothing.
    pub fn price(&self) -> (Ink, String) {
        match self {
            Totals {
                cost_micros: cost @ 1..,
                ..
            } => (Ink::Ink, money(*cost)),
            Totals {
                subscription_calls: 1..,
                ..
            } => (Ink::Muted, "In your plan".to_string()),
            Totals {
                unpriced_calls: 1..,
                ..
            } => (Ink::Muted, "Price unknown".to_string()),
            _ => (Ink::Muted, "Free".to_string()),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Summary {
    pub totals: Totals,
    pub groups: Vec<Group>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Group {
    pub key: String,
    pub totals: Totals,
}

#[derive(Clone, Debug)]
pub struct Usage {
    pub period: Period,
    /// Tokens for each hour or day.
    pub bars: Vec<u64>,
    /// The bar for now.
    pub newest: usize,
    pub labels: [String; 3],
    pub models: Vec<(String, Totals)>,
    pub purposes: Vec<(String, u64)>,
    /// How much of what was read was reused, in percent.
    pub reused: Option<u64>,
}

/// How many models or purposes fit; the last one may stand for the rest.
const SHARES: usize = 4;

impl Usage {
    pub fn new(
        period: Period,
        bars: Vec<u64>,
        models: Summary,
        purposes: Summary,
        clock: &Clock,
    ) -> Self {
        let newest = match period {
            Period::Today => clock.hour() as usize,
            Period::Week | Period::Month => bars.len().saturating_sub(1),
        };
        let totals = &models.totals;
        let reused = (totals.cached_prompt_tokens * 100)
            .checked_div(totals.prompt_tokens)
            .filter(|share| *share > 0);
        let mut by_model = models
            .groups
            .into_iter()
            .filter(|group| group.totals.total_tokens > 0)
            .map(|group| (short_model(&group.key).to_string(), group.totals))
            .collect::<Vec<_>>();
        by_model.sort_by_key(|(_, totals)| std::cmp::Reverse(totals.total_tokens));
        if by_model.len() > SHARES {
            let rest = by_model.split_off(SHARES - 1);
            let mut sum = Totals::default();
            for (_, one) in &rest {
                sum.total_tokens += one.total_tokens;
                sum.cost_micros += one.cost_micros;
                sum.unpriced_calls += one.unpriced_calls;
                sum.subscription_calls += one.subscription_calls;
            }
            by_model.push((format!("{} others", rest.len()), sum));
        }
        let mut shares = BTreeMap::<&str, u64>::new();
        for group in &purposes.groups {
            *shares.entry(purpose(&group.key)).or_default() += group.totals.total_tokens;
        }
        let mut by_purpose = shares
            .into_iter()
            .filter(|(_, tokens)| *tokens > 0)
            .map(|(name, tokens)| (name.to_string(), tokens))
            .collect::<Vec<_>>();
        by_purpose.sort_by_key(|(_, tokens)| std::cmp::Reverse(*tokens));
        if by_purpose.len() > SHARES {
            let rest = by_purpose.split_off(SHARES - 1);
            by_purpose.push((
                "Everything else".to_string(),
                rest.iter().map(|(_, tokens)| tokens).sum(),
            ));
        }
        Self {
            period,
            newest,
            labels: period.labels(clock),
            bars,
            models: by_model,
            purposes: by_purpose,
            reused,
        }
    }
}

/// Tokens for each of the period's days, from a summary grouped by day.
pub fn daily(period: Period, summary: &Summary, clock: &Clock) -> Vec<u64> {
    (0..period.days())
        .rev()
        .map(|back| clock.day(back).format("%Y-%m-%d").to_string())
        .map(|day| {
            summary
                .groups
                .iter()
                .filter(|group| group.key == day)
                .map(|group| group.totals.total_tokens)
                .sum()
        })
        .collect()
}

fn purpose(source: &str) -> &'static str {
    match source {
        "chat" => "Chats",
        "telegram" => "Telegram",
        "discord" => "Discord",
        "email" => "Email",
        "automation" => "Automations",
        "job" => "Long jobs",
        "helper" => "Helpers",
        "api" => "Other apps",
        "title" | "compaction" | "profile" => "Tidying up chats",
        "approval" => "Safety checks",
        "side_question" => "Side questions",
        "skill_evaluation" | "task_regression" => "Practice",
        _ => "Something else",
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Tool {
    pub category: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Skill {
    pub name: String,
    pub enabled: bool,
    pub status: String,
    pub last_used_at_ms: Option<u64>,
}

#[derive(Clone, Debug, Default)]
pub struct Stock {
    pub tools: Vec<Tool>,
    pub skills: Vec<Skill>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub mark: Mark,
    pub name: String,
    pub detail: String,
    /// The provider and model that can be tested.
    pub test: Option<(String, String)>,
}

impl Item {
    fn new(mark: Mark, name: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            mark,
            name: name.into(),
            detail: detail.into(),
            test: None,
        }
    }
}

pub struct Shelf {
    pub name: &'static str,
    pub items: Vec<Item>,
    pub hint: &'static str,
    /// What to say while the list is not there yet, or is empty.
    pub empty: &'static str,
}

/// What Anima can use, list by list.
pub fn shelves(
    seen: &Seen,
    slow: Option<&Slow>,
    stock: Option<&Stock>,
    clock: &Clock,
) -> Vec<Shelf> {
    let looking = |known: bool, empty| if known { empty } else { "Looking…" };
    vec![
        Shelf {
            name: "Models",
            items: models(seen),
            hint: "t sends each chosen model a tiny question.",
            empty: "Nothing yet.",
        },
        Shelf {
            name: "Connections",
            items: slow
                .into_iter()
                .flat_map(|slow| &slow.connections)
                .map(|one| Item::new(one.mark, &one.name, &one.detail))
                .collect(),
            hint: "Add one in the app, under Connections.",
            empty: looking(slow.is_some(), "Nothing yet."),
        },
        Shelf {
            name: "Tools",
            items: stock.map_or_else(Vec::new, |stock| tools(seen, stock)),
            hint: "Permissions still decide what I may do.",
            empty: looking(stock.is_some(), "Nothing yet."),
        },
        Shelf {
            name: "Skills",
            items: stock.map_or_else(Vec::new, |stock| skills(stock, clock)),
            hint: "Teach me one in chat with /learn.",
            empty: looking(stock.is_some(), "I have not learned one yet."),
        },
        Shelf {
            name: "Limits",
            items: limits(seen, slow),
            hint: "Set the month’s limit in the app, under Usage.",
            empty: "Nothing yet.",
        },
    ]
}

fn models(seen: &Seen) -> Vec<Item> {
    let mut items = Vec::<Item>::new();
    let providers = &seen.status.providers;
    for agent in &seen.agents {
        let AgentConfig {
            provider: Some(provider),
            model,
        } = &agent.config
        else {
            continue;
        };
        let test = Some((provider.clone(), model.clone()));
        if model.is_empty() || items.iter().any(|item| item.test == test) {
            continue;
        }
        let known = providers.iter().find(|one| one.id == *provider);
        let (mark, detail) = match known {
            Some(one) if !one.configured => (Mark::Care, "Not set up".to_string()),
            Some(one) => (Mark::Fine, one.label.clone()),
            None => (Mark::Fine, provider.clone()),
        };
        items.push(Item {
            test,
            ..Item::new(mark, short_model(model), detail)
        });
    }
    // Providers no agent uses: those that could be chosen, then the rest.
    let unused = |configured: bool| {
        let used = |one: &Provider| {
            seen.agents
                .iter()
                .any(|agent| agent.config.provider.as_ref() == Some(&one.id))
        };
        providers
            .iter()
            .filter(|one| !["deterministic", "test"].contains(&one.id.as_str()))
            .filter(move |one| one.configured == configured && !used(one))
    };
    items.extend(unused(true).map(|one| Item::new(Mark::Fine, &one.label, "Set up")));
    items.extend(unused(false).map(|one| Item::new(Mark::Off, &one.label, "Not set up")));
    items
}

fn tools(seen: &Seen, stock: &Stock) -> Vec<Item> {
    const KINDS: [(&str, &str); 9] = [
        ("workspace", "Files"),
        ("terminal", "Commands"),
        ("memory", "Memory"),
        ("research", "Web"),
        ("productivity", "Mail and calendar"),
        ("team", "Other agents"),
        ("utility", "Small helpers"),
        ("browser", "Browser"),
        ("desktop", "Windows on your screen"),
    ];
    KINDS
        .iter()
        .filter_map(|(kind, name)| {
            let count = stock
                .tools
                .iter()
                .filter(|tool| tool.category == *kind)
                .count();
            let missing = match *kind {
                "browser" => !seen.browser,
                "desktop" => !seen.desktop,
                _ => false,
            };
            match count {
                0 => None,
                _ if missing => Some(Item::new(Mark::Off, *name, "Not set up")),
                _ => Some(Item::new(Mark::Fine, *name, many(count as u64, "tool"))),
            }
        })
        .collect()
}

fn skills(stock: &Stock, clock: &Clock) -> Vec<Item> {
    let mut items = stock
        .skills
        .iter()
        .map(|skill| {
            let (mark, detail) = match skill.status.as_str() {
                "changed" => (Mark::Care, "Changed, needs your look".to_string()),
                "missing" | "invalid" => (Mark::Care, "Can’t be read".to_string()),
                _ if !skill.enabled => (Mark::Off, "Turned off".to_string()),
                _ => (
                    Mark::Fine,
                    skill.last_used_at_ms.map_or_else(
                        || "Never used".to_string(),
                        |at| format!("Used {}", clock.ago(at)),
                    ),
                ),
            };
            (
                skill.last_used_at_ms,
                Item::new(mark, skill.name.clone(), detail),
            )
        })
        .collect::<Vec<_>>();
    items.sort_by_key(|(used, item)| std::cmp::Reverse((item.mark, *used)));
    items.into_iter().map(|(_, item)| item).collect()
}

fn limits(seen: &Seen, slow: Option<&Slow>) -> Vec<Item> {
    let limits = &seen.status.limits;
    let month = match slow.and_then(|slow| slow.month) {
        Some(Month {
            limit: Some(limit), ..
        }) => money(limit),
        Some(_) => "No limit".to_string(),
        None => "Looking…".to_string(),
    };
    vec![
        Item::new(
            Mark::Fine,
            "Jobs at once",
            number(limits.max_concurrent_runs),
        ),
        Item::new(
            Mark::Fine,
            "Waiting per agent",
            number(limits.queued_runs_per_agent),
        ),
        Item::new(
            Mark::Fine,
            "Programs left running",
            number(limits.max_background_processes),
        ),
        Item::new(
            Mark::Fine,
            "Largest message",
            format!("{} MB", number(limits.max_request_bytes / (1024 * 1024))),
        ),
        Item::new(Mark::Fine, "This month", month),
    ]
}

/// What one agent is doing now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Work {
    pub name: String,
    pub mark: Mark,
    pub detail: String,
    pub since_ms: Option<u64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Chat {
    pub id: String,
    pub title: String,
    pub last_activity_at_ms: u64,
    pub active_runs: u64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Run {
    pub status: String,
    pub started_at_ms: Option<u64>,
}

impl Work {
    pub fn new(
        agent: &Agent,
        approvals: &[Approval],
        chats: &[Chat],
        runs: &[Run],
        clock: &Clock,
    ) -> Self {
        let busy = chats.iter().find(|chat| chat.active_runs > 0);
        let waiting = approvals.iter().find(|one| one.agent_id == agent.id);
        let latest = chats.iter().map(|chat| chat.last_activity_at_ms).max();
        let (mark, detail) = match (waiting, busy, latest) {
            (Some(one), ..) => (Mark::Care, format!("Wants to use {}", one.tool)),
            (None, Some(chat), _) => (Mark::Working, chat.title.clone()),
            (None, None, Some(at)) => (Mark::Fine, format!("Last worked {}", clock.ago(at))),
            (None, None, None) => (Mark::Fine, "Has not worked yet".to_string()),
        };
        let since_ms = runs
            .iter()
            .filter(|run| run.status == "running")
            .find_map(|run| run.started_at_ms)
            .filter(|_| mark == Mark::Working);
        Self {
            name: agent.name.clone(),
            mark,
            detail,
            since_ms,
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct LogLine {
    pub seq: u64,
    pub at: u64,
    pub level: String,
    pub target: String,
    pub message: String,
}

impl LogLine {
    /// Every look from this screen is a request the server logs. Requests
    /// that went well would hide everything else.
    pub fn worth_reading(&self) -> bool {
        !(self.level == "info"
            && (self.target.contains("http") || self.message.contains("processing request")))
    }

    pub fn mark(&self) -> Option<Ink> {
        match self.level.as_str() {
            "error" => Some(Ink::Bad),
            "warn" => Some(Ink::Warn),
            _ => None,
        }
    }
}

#[cfg(test)]
pub mod tests {
    use serde_json::json;

    use super::*;

    pub fn clock() -> Clock {
        Clock::at("2027-01-15T10:00:00+00:00")
    }

    pub fn well() -> Seen {
        let mut seen = Seen {
            status: serde_json::from_value(json!({
                "version": "1.4.0",
                "uptimeSeconds": 3 * 86_400,
                "readiness": {"status": "ready", "issues": []},
                "storage": {"history": {"ephemeral": false, "healthy": true, "failingSinceMs": null}},
                "providers": [
                    {"id": "ollama", "label": "Ollama", "configured": true},
                    {"id": "openai", "label": "OpenAI", "configured": false},
                ],
                "connectors": [{"type": "telegram", "status": "ready", "enabled": true}],
                "automations": {"total": 4, "enabled": 4},
                "runs": {"running": 1, "queued": 0},
                "limits": {"maxRequestBytes": 20_971_520, "maxConcurrentRuns": 4,
                    "queuedRunsPerAgent": 20, "maxBackgroundProcesses": 8},
            }))
            .unwrap(),
            agents: serde_json::from_value(json!([
                {"id": "a1", "name": "Anima", "status": "running",
                    "config": {"provider": "ollama", "model": "gemma3:12b"}},
            ]))
            .unwrap(),
            ..Seen::default()
        };
        read_checks(
            &mut seen,
            &json!({"checks": [
                {"id": "memory-index", "detail": "ready; 1284 indexed vectors; embedding requests were not made"},
                {"id": "browser", "configured": false},
            ]}),
        );
        seen
    }

    pub fn slow() -> Slow {
        Slow {
            connections: merge(
                &well().status,
                connections("Gmail", &json!({"connector": {"status": "active"}})),
            ),
            month: Some(Month {
                spent: 9_410_000,
                limit: Some(20_000_000),
            }),
            update: None,
        }
    }

    pub fn failing() -> Automation {
        serde_json::from_value(json!({
            "id": "s1", "agentId": "a1", "name": "Friday print report", "enabled": true,
            "nextDueAtMs": Clock::at("2027-01-22T07:00:00Z").ms(),
            "removesAtMs": null, "doneAtMs": null,
            "lastOutcome": {"status": "error", "errorCode": "provider_timeout",
                "occurredAtMs": Clock::at("2027-01-15T07:00:00Z").ms()},
            "counters": {"runs": 14, "failures": 3, "consecutiveFailures": 3},
        }))
        .unwrap()
    }

    fn row(seen: &Seen, slow: &Slow, name: &str) -> Row {
        rows(seen, Some(slow), &clock())
            .into_iter()
            .find(|row| row.name == name)
            .unwrap()
    }

    #[test]
    fn a_healthy_server_has_no_problem() {
        let rows = rows(&well(), Some(&slow()), &clock());
        assert!(rows.iter().all(|row| row.mark == Mark::Fine), "{rows:?}");
        assert_eq!(
            rows.iter()
                .map(|row| row.detail.as_str())
                .collect::<Vec<_>>(),
            [
                "Running for 3 days",
                "gemma3:12b is set up",
                "1,284 things, easy to find",
                "Everything is saved",
                "4 on, all fine",
                "2 connected",
                "$9.41 of $20.00",
            ]
        );
    }

    #[test]
    fn an_automation_is_a_problem_after_three_failures_in_a_row() {
        let mut seen = well();
        seen.automations = vec![failing()];
        let problem = row(&seen, &slow(), "Automations");
        assert_eq!(problem.detail, "1 keeps failing");
        let problem = problem.problem().unwrap();
        assert_eq!(problem.title, "Friday print report keeps failing");
        assert_eq!(
            problem.said,
            [
                "It failed 3 times in a row, last today at 7:00.",
                "The reason given: provider timeout."
            ]
        );
        assert_eq!(problem.pause.as_ref().unwrap().id, "s1");
        assert_eq!(problem.card[1].1, "Worked 11 times");

        let mut outcome = seen.automations[0].last_outcome.take().unwrap();
        outcome.error_code = Some("schedule_run_failed".into());
        seen.automations[0].last_outcome = Some(outcome);
        let said = row(&seen, &slow(), "Automations");
        assert_eq!(said.problem().unwrap().said.len(), 1);

        seen.automations[0].counters.consecutive_failures = 1;
        let once = row(&seen, &slow(), "Automations");
        assert_eq!(
            (once.mark, once.detail.as_str()),
            (Mark::Fine, "4 on, 1 failed last time")
        );

        seen.automations[0].enabled = false;
        seen.automations[0].counters.consecutive_failures = 3;
        seen.status.automations.enabled = 3;
        assert_eq!(row(&seen, &slow(), "Automations").detail, "3 on, 1 paused");
    }

    #[test]
    fn whatever_needs_the_owner_is_named() {
        let mut seen = well();
        let mut slow = slow();
        seen.approvals = vec![Approval {
            agent_id: "a1".into(),
            tool: "bash".into(),
        }];
        seen.agents[0].config.provider = Some("openai".into());
        seen.status.storage.history.healthy = Some(false);
        seen.memory.as_mut().unwrap().state = "fallback".into();
        slow.connections = merge(
            &seen.status,
            connections("Gmail", &json!({"connector": {"status": "reauthRequired"}})),
        );
        slow.month = Some(Month {
            spent: 20_000_000,
            limit: Some(20_000_000),
        });
        let titles = rows(&seen, Some(&slow), &clock())
            .iter()
            .filter_map(|row| Some(row.problem()?.title.clone()))
            .collect::<Vec<_>>();
        assert_eq!(
            titles,
            [
                "I need your yes",
                "Anima has no model to think with",
                "I can only search memory by words",
                "I can’t save right now",
                "Gmail needs you to sign in again",
                "This month’s limit is reached",
            ]
        );
    }

    #[test]
    fn an_empty_answer_still_reads() {
        let seen = Seen {
            status: serde_json::from_value(json!({})).unwrap(),
            ..Seen::default()
        };
        let rows = rows(&seen, None, &clock());
        assert!(rows.iter().all(|row| row.problem().is_none()));
        assert_eq!(shelves(&seen, None, None, &clock()).len(), 5);
    }

    #[test]
    fn connections_of_all_agents_are_one_list_with_the_worst_first() {
        let mut found = connections("Gmail", &json!({"configured": true, "connector": null}));
        assert_eq!(found, []);
        found.extend(connections(
            "Calendar",
            &json!({"connector": {"status": "active"}}),
        ));
        found.extend(connections(
            "Calendar",
            &json!({"connector": {"status": "reauthRequired"}}),
        ));
        found.extend(connections(
            "",
            &json!({"connections": [
                {"label": "Notes", "state": "ready", "enabled": true},
                {"label": "Old", "state": "ready", "enabled": false},
            ]}),
        ));
        let all = merge(&well().status, found);
        let shown = all
            .iter()
            .map(|one| format!("{}: {}", one.name, one.detail))
            .collect::<Vec<_>>();
        assert_eq!(
            shown[..5],
            [
                "Calendar: Sign in again",
                "Notes: Connected",
                "Telegram: Connected",
                "Old: Turned off",
                "Discord: Not set up",
            ]
        );
    }

    #[test]
    fn usage_is_grouped_for_reading() {
        let group = |key: &str, total: u64, cost: u64, plan: u64| {
            json!({"key": key, "totals": {"calls": 1, "totalTokens": total,
                "costMicros": cost, "subscriptionCalls": plan}})
        };
        let models = serde_json::from_value(json!({
            "totals": {"promptTokens": 1000, "cachedPromptTokens": 640, "totalTokens": 2000},
            "groups": [group("ollama/gemma3:12b", 100, 0, 0), group("chatgpt/gpt-5", 900, 0, 3),
                group("openrouter/anthropic/claude", 500, 310_000, 0), group("a/b", 20, 0, 0),
                group("a/c", 10, 0, 0), group("a/empty", 0, 0, 0)],
        }))
        .unwrap();
        let purposes = serde_json::from_value(json!({
            "groups": [group("chat", 50, 0, 0), group("title", 30, 0, 0), group("compaction", 40, 0, 0)],
        }))
        .unwrap();
        let days = serde_json::from_value(json!({
            "groups": [group("2027-01-15", 7, 0, 0), group("2027-01-09", 3, 0, 0)],
        }))
        .unwrap();
        let bars = daily(Period::Week, &days, &clock());
        assert_eq!(bars, [3, 0, 0, 0, 0, 0, 7]);
        let usage = Usage::new(Period::Week, bars, models, purposes, &clock());
        let lines = usage
            .models
            .iter()
            .map(|(name, totals)| format!("{name} {} {}", totals.total_tokens, totals.price().1))
            .collect::<Vec<_>>();
        assert_eq!(
            lines,
            [
                "gpt-5 900 In your plan",
                "claude 500 $0.31",
                "gemma3:12b 100 Free",
                "2 others 30 Free"
            ]
        );
        assert_eq!(
            usage.purposes,
            [
                ("Tidying up chats".to_string(), 70),
                ("Chats".to_string(), 50)
            ]
        );
        assert_eq!(usage.reused, Some(64));
        assert_eq!(usage.labels, ["9 Jan", "12 Jan", "Today"]);
        assert_eq!(usage.newest, 6);
    }

    #[test]
    fn work_says_what_an_agent_waits_for_first() {
        let agent = &well().agents[0];
        let chats: Vec<Chat> = serde_json::from_value(json!([
            {"id": "c1", "title": "Comparing quotes", "lastActivityAtMs": clock().ms() - 1_200_000,
                "activeRuns": 1},
        ]))
        .unwrap();
        let runs: Vec<Run> =
            serde_json::from_value(json!([{"status": "running", "startedAtMs": 5}])).unwrap();
        let busy = Work::new(agent, &[], &chats, &runs, &clock());
        assert_eq!(
            (busy.mark, busy.detail.as_str(), busy.since_ms),
            (Mark::Working, "Comparing quotes", Some(5))
        );
        let approval = Approval {
            agent_id: "a1".into(),
            tool: "bash".into(),
        };
        let waiting = Work::new(agent, &[approval], &chats, &runs, &clock());
        assert_eq!(waiting.detail, "Wants to use bash");
        let idle = Chat {
            active_runs: 0,
            ..chats[0].clone()
        };
        assert_eq!(
            Work::new(agent, &[], &[idle], &[], &clock()).detail,
            "Last worked 20 minutes ago"
        );
    }

    #[test]
    fn the_log_leaves_out_its_own_requests() {
        let line = |level: &str, target: &str| LogLine {
            level: level.into(),
            target: target.into(),
            ..LogLine::default()
        };
        assert!(!line("info", "tower_http::trace").worth_reading());
        assert!(line("warn", "tower_http::trace").worth_reading());
        assert!(line("info", "anima_daemon::schedules").worth_reading());
    }
}
