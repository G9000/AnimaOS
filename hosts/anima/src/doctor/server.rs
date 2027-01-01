//! Does what the screen asks for: reads the running server as its owner, and
//! the supervisor when there is none.

use std::collections::BTreeMap;
use std::io;
use std::time::Duration;

use reqwest::blocking::Client;
use reqwest::{Method, StatusCode};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use super::app::{Ask, Look, News, Tested};
use super::data::{
    connections, daily, merge, read_checks, Agent, Chat, LogLine, Month, Period, Run, Seen, Slow,
    Stock, Summary, Usage, Work, CONNECTIONS,
};
use super::words::Clock;
use crate::client::SupervisorClient;
use crate::commands::{lifecycle, logs, open};
use crate::config::Config;
use crate::paths::AnimaPaths;
use crate::server_env::effective_port;
use crate::supervisor::ServerState;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const READ_TIMEOUT: Duration = Duration::from_secs(10);
/// A model that is not loaded yet takes a while to answer.
const TEST_TIMEOUT: Duration = Duration::from_secs(90);
/// How many lines of the last log are read when Anima is stopped.
const ENDING_LINES: usize = 400;
const ENDING_SHOWN: usize = 6;
/// The most log lines one answer holds.
const LOG_LINES: usize = 1000;

/// Why a request had no usable answer.
#[derive(Debug, PartialEq, Eq)]
enum Miss {
    /// Nothing listens there.
    Off,
    Locked,
    Failed,
}

pub struct Server {
    paths: AnimaPaths,
    cfg: Config,
    http: Client,
    base: String,
    /// The owner's key to the server; empty when there is none to read.
    key: String,
    /// The key every request needs when the server was started with one.
    api_key: Option<String>,
}

impl Server {
    pub fn new(paths: AnimaPaths, cfg: Config, env: &BTreeMap<String, String>) -> io::Result<Self> {
        let http = Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(READ_TIMEOUT)
            .no_proxy()
            .build()
            .map_err(io::Error::other)?;
        Ok(Self {
            base: format!("http://127.0.0.1:{}", effective_port(&cfg, env)),
            key: std::fs::read_to_string(&paths.admin_token)
                .map(|key| key.trim().to_string())
                .unwrap_or_default(),
            api_key: env
                .get("ANIMAOS_RS_API_KEY")
                .map(|key| key.trim().to_string())
                .filter(|key| !key.is_empty()),
            paths,
            cfg,
            http,
        })
    }

    /// Does `ask` and tells the outcome. Every ask is answered, so the screen
    /// knows when it may ask again.
    pub fn answer(&self, ask: Ask, tell: &dyn Fn(News)) {
        let clock = Clock::now();
        match ask {
            Ask::Look => tell(News::Look(self.look())),
            Ask::Slow => tell(News::Slow(self.slow(&clock))),
            Ask::Usage(period) => {
                tell(News::Usage(self.usage(period, &clock).ok().map(Box::new)));
            }
            Ask::Stock => tell(News::Stock(self.stock().ok())),
            Ask::Work => tell(News::Work(self.work(&clock).unwrap_or_default())),
            Ask::Log { after, problems } => {
                let (lines, newest) = self.log(after, problems).unwrap_or((Vec::new(), after));
                tell(News::Log {
                    problems,
                    lines,
                    newest,
                });
            }
            Ask::Test(models) => {
                for model in models {
                    let outcome = self.test(&model.0, &model.1);
                    tell(News::Tested(model, outcome));
                }
            }
            Ask::Switch { automation, on } => {
                let path = format!(
                    "/api/agents/{}/schedules/{}",
                    part(&automation.agent),
                    part(&automation.id)
                );
                let done = self
                    .send::<Value>(Method::PATCH, &path, Some(json!({ "enabled": on })))
                    .is_ok();
                tell(News::Switched {
                    automation,
                    on,
                    done,
                });
            }
            Ask::Open => tell(News::Opened(
                open::show(&self.paths, &self.base).map_err(|error| error.to_string()),
            )),
            Ask::Start => tell(News::Started(self.start().map_err(|e| e.to_string()))),
            Ask::Ending => tell(News::Ending(self.ending())),
        }
    }

    fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, Miss> {
        self.send(Method::GET, path, None)
    }

    fn send<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<T, Miss> {
        self.send_within(method, path, body, READ_TIMEOUT)
    }

    fn send_within<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        timeout: Duration,
    ) -> Result<T, Miss> {
        let mut request = self
            .http
            .request(method, format!("{}{path}", self.base))
            .bearer_auth(&self.key)
            .timeout(timeout);
        if let Some(key) = &self.api_key {
            request = request.header("x-api-key", key);
        }
        if let Some(body) = &body {
            request = request.json(body);
        }
        let response = request.send().map_err(|error| {
            if error.is_connect() {
                Miss::Off
            } else {
                Miss::Failed
            }
        })?;
        match response.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(Miss::Locked),
            status if status.is_success() => response.json().map_err(|_| Miss::Failed),
            _ => Err(Miss::Failed),
        }
    }

    pub fn look(&self) -> Look {
        match self.see() {
            Ok(seen) => Look::Seen(Box::new(seen)),
            Err(Miss::Locked) => Look::Locked,
            Err(Miss::Failed) => Look::Silent,
            Err(Miss::Off) => self.why_off(),
        }
    }

    fn see(&self) -> Result<Seen, Miss> {
        let mut seen = Seen {
            status: self.get("/api/status")?,
            agents: self.agents()?,
            ..Seen::default()
        };
        // The rest is worth having, and not worth hiding the page for.
        if let Ok(report) = self.get::<Value>("/api/doctor") {
            read_checks(&mut seen, &report);
        }
        seen.approvals = self
            .get("/api/approvals?status=pending")
            .map_or_else(|_| Vec::new(), |answer| list(&answer, "approvals"));
        for agent in &seen.agents {
            if let Ok(answer) = self.get(&format!("/api/agents/{}/schedules", part(&agent.id))) {
                seen.automations.extend(list(&answer, "schedules"));
            }
        }
        Ok(seen)
    }

    fn agents(&self) -> Result<Vec<Agent>, Miss> {
        let answer: Value = self.get("/api/agents?view=summary")?;
        Ok(answer["agents"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|agent| serde_json::from_value(agent["state"].clone()).ok())
            .collect())
    }

    /// Nothing answers on the server's port: what the supervisor says.
    fn why_off(&self) -> Look {
        let status = SupervisorClient::connect(&self.paths, &self.cfg)
            .ok()
            .flatten()
            .and_then(|client| client.status().ok());
        let Some(status) = status else {
            return Look::Off(None);
        };
        match status.state {
            ServerState::Starting | ServerState::Running | ServerState::Updating { .. } => {
                Look::Waking
            }
            ServerState::Crashed { message, .. } => Look::Off(Some(message)),
            ServerState::Draining { .. } | ServerState::Stopping | ServerState::Stopped => {
                Look::Off(status.workspace_problem)
            }
        }
    }

    pub fn slow(&self, clock: &Clock) -> Slow {
        let mut found = Vec::new();
        for agent in self.agents().unwrap_or_default() {
            for (place, name) in CONNECTIONS {
                if let Ok(answer) = self.get(&format!("/api/agents/{}/{place}", part(&agent.id))) {
                    found.extend(connections(name, &answer));
                }
            }
        }
        Slow {
            connections: merge(&self.get("/api/status").unwrap_or_default(), found),
            month: self.month(clock).ok(),
            update: SupervisorClient::connect(&self.paths, &self.cfg)
                .ok()
                .flatten()
                .and_then(|client| client.status().ok())
                .and_then(|status| status.update.available),
        }
    }

    fn month(&self, clock: &Clock) -> Result<Month, Miss> {
        let limit: Value = self.get("/api/usage/limit")?;
        let summary = self.summary(clock.month_start(), None, "", clock)?;
        Ok(Month {
            spent: summary.totals.cost_micros,
            limit: limit["limitMicros"].as_u64(),
        })
    }

    fn summary(
        &self,
        from: u64,
        to: Option<u64>,
        group: &str,
        clock: &Clock,
    ) -> Result<Summary, Miss> {
        let mut path = format!(
            "/api/usage/summary?from={from}&tzOffsetMinutes={}",
            clock.offset_minutes()
        );
        if let Some(to) = to {
            path.push_str(&format!("&to={to}"));
        }
        if !group.is_empty() {
            path.push_str(&format!("&groupBy={group}"));
        }
        self.get(&path)
    }

    fn usage(&self, period: Period, clock: &Clock) -> Result<Usage, Miss> {
        const HOUR: u64 = 3_600_000;
        let from = clock.midnight(period.days() - 1);
        let bars = if period == Period::Today {
            // The server groups by day at the finest, so each hour is asked for.
            (0..24)
                .map(|hour| {
                    if hour > u64::from(clock.hour()) {
                        return Ok(0);
                    }
                    let start = from + hour * HOUR;
                    self.summary(start, Some(start + HOUR), "", clock)
                        .map(|summary| summary.totals.total_tokens)
                })
                .collect::<Result<_, _>>()?
        } else {
            daily(period, &self.summary(from, None, "day", clock)?, clock)
        };
        Ok(Usage::new(
            period,
            bars,
            self.summary(from, None, "model", clock)?,
            self.summary(from, None, "source", clock)?,
            clock,
        ))
    }

    fn stock(&self) -> Result<Stock, Miss> {
        Ok(Stock {
            tools: list(&self.get("/api/capabilities")?, "tools"),
            skills: self
                .get("/api/skills")
                .map_or_else(|_| Vec::new(), |answer| list(&answer, "skills")),
        })
    }

    fn work(&self, clock: &Clock) -> Result<Vec<Work>, Miss> {
        let approvals: Value = self.get("/api/approvals?status=pending")?;
        let approvals = list(&approvals, "approvals");
        let mut work = Vec::new();
        for agent in self.agents()? {
            let base = format!("/api/agents/{}/sessions", part(&agent.id));
            let chats: Vec<Chat> = self
                .get(&format!("{base}?limit=20"))
                .map_or_else(|_| Vec::new(), |answer| list(&answer, "sessions"));
            let runs: Vec<Run> = chats
                .iter()
                .find(|chat| chat.active_runs > 0)
                .and_then(|chat| {
                    self.get(&format!("{base}/{}/runs?limit=10", part(&chat.id)))
                        .ok()
                })
                .map_or_else(Vec::new, |answer| list(&answer, "runs"));
            work.push(Work::new(&agent, &approvals, &chats, &runs, clock));
        }
        Ok(work)
    }

    fn log(&self, after: u64, problems: bool) -> Result<(Vec<LogLine>, u64), Miss> {
        let level = if problems { "warn" } else { "info" };
        let mut path = format!("/api/logs?level={level}&limit={LOG_LINES}");
        if after > 0 {
            path.push_str(&format!("&after={after}"));
        }
        let answer: Value = self.get(&path)?;
        let newest = read_to(&answer).unwrap_or(after);
        Ok((list(&answer, "lines"), newest))
    }

    fn test(&self, provider: &str, model: &str) -> Tested {
        let answer = self.send_within::<Value>(
            Method::POST,
            &format!("/api/providers/{}/test", part(provider)),
            Some(json!({ "model": model })),
            TEST_TIMEOUT,
        );
        match answer {
            Ok(answer) if answer["ok"] == true => {
                Tested::Answered(answer["latencyMs"].as_u64().unwrap_or(0))
            }
            _ => Tested::Failed,
        }
    }

    fn start(&self) -> io::Result<()> {
        if self.cfg.workspace.is_none() {
            return Err(io::Error::other(crate::commands::NOT_SET_UP));
        }
        lifecycle::ensure_running(&self.paths, &self.cfg).map(drop)
    }

    /// The last lines of the log that say something.
    fn ending(&self) -> Vec<String> {
        let file = self.paths.logs.join(crate::supervisor::LOG_FILE_NAME);
        let bytes = std::fs::read(file).unwrap_or_default();
        let text = String::from_utf8_lossy(logs::tail(&bytes, ENDING_LINES)).into_owned();
        last_words(&text)
    }
}

fn last_words(text: &str) -> Vec<String> {
    let mut lines = text
        .lines()
        .filter(|line| !line.contains("http_request") && !line.trim().is_empty())
        .map(without_stamp)
        .collect::<Vec<_>>();
    lines.drain(..lines.len().saturating_sub(ENDING_SHOWN));
    lines
}

/// A log line without the date and level that start it.
fn without_stamp(line: &str) -> String {
    let stamped = |word: &str| {
        word.len() >= 20 && word.ends_with('Z') && word.as_bytes()[10] == b'T'
            || matches!(word, "TRACE" | "DEBUG" | "INFO" | "WARN" | "ERROR")
    };
    line.split_whitespace()
        .skip_while(|word| stamped(word))
        .collect::<Vec<_>>()
        .join(" ")
}

/// The list named `key` in an answer. An item that does not read is left out.
fn list<T: DeserializeOwned>(answer: &Value, key: &str) -> Vec<T> {
    answer[key]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| serde_json::from_value(item.clone()).ok())
        .collect()
}

/// The last log line an answer covers. A full answer may have left later
/// lines out, so the next one goes on from its last line.
fn read_to(answer: &Value) -> Option<u64> {
    let lines = answer["lines"].as_array()?;
    let last = lines.last().filter(|_| lines.len() >= LOG_LINES);
    last.map_or(&answer["newestSeq"], |line| &line["seq"])
        .as_u64()
}

/// An id as one part of a path.
fn part(id: &str) -> String {
    id.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                char::from(byte).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use axum::extract::{Request, State};
    use axum::response::{IntoResponse, Response};
    use axum::Json;

    use super::super::data::Pausable;
    use super::*;

    type Heard = Arc<Mutex<Vec<String>>>;

    /// A server that answers like Anima's, to the key `good` only.
    async fn stand_in(State(heard): State<Heard>, request: Request) -> Response {
        let (parts, body) = request.into_parts();
        let body = axum::body::to_bytes(body, 10_000).await.unwrap();
        let path = parts.uri.path_and_query().unwrap().to_string();
        let line = format!("{} {path} {}", parts.method, String::from_utf8_lossy(&body));
        if let Some(key) = parts.headers.get("x-api-key") {
            let key = format!("x-api-key {}", key.to_str().unwrap());
            heard.lock().unwrap().push(key);
        }
        heard.lock().unwrap().push(line.trim().to_string());
        if parts
            .headers
            .get("authorization")
            .is_none_or(|key| key != "Bearer good")
        {
            return StatusCode::FORBIDDEN.into_response();
        }
        let answer = match parts.uri.path() {
            "/api/status" => json!({"version": "1.4.0", "runs": {"running": 2}}),
            "/api/agents" => json!({"agents": [{"state": {"id": "a1", "name": "Anima",
                "config": {"provider": "ollama", "model": "m"}}}]}),
            "/api/agents/a1/schedules" => json!({"schedules": [{"id": "s1", "name": "Report"}]}),
            "/api/agents/a1/connectors/discord" => {
                json!({"connectors": [{"status": "ready", "enabled": true}]})
            }
            "/api/agents/a1/sessions" => {
                json!({"sessions": [{"id": "c1", "title": "Quotes", "activeRuns": 1}]})
            }
            "/api/agents/a1/sessions/c1/runs" => {
                json!({"runs": [{"status": "running", "startedAtMs": 7}]})
            }
            "/api/approvals" => json!({"approvals": []}),
            "/api/usage/limit" => json!({"limitMicros": 20_000_000}),
            "/api/usage/summary" => json!({"totals": {"costMicros": 5_000_000, "totalTokens": 3}}),
            "/api/logs" => json!({"lines": [{"seq": 4, "message": "hi"}, 5], "newestSeq": 4}),
            "/api/providers/ollama/test" => json!({"ok": true, "latencyMs": 400}),
            "/api/agents/a1/schedules/s1" => json!({}),
            _ => return StatusCode::NOT_FOUND.into_response(),
        };
        Json(answer).into_response()
    }

    struct Home {
        server: Server,
        heard: Heard,
        _runtime: tokio::runtime::Runtime,
        _dir: tempfile::TempDir,
    }

    /// A server to talk to, with this key on the computer.
    fn home(key: &str) -> Home {
        home_with(key, &[])
    }

    fn home_with(key: &str, env: &[(&str, &str)]) -> Home {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let listener = runtime
            .block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let heard = Heard::default();
        let app = axum::Router::new()
            .fallback(stand_in)
            .with_state(heard.clone());
        runtime.spawn(async move { axum::serve(listener, app).await });
        let dir = tempfile::tempdir().unwrap();
        let paths = AnimaPaths::from_home(dir.path());
        paths.ensure().unwrap();
        std::fs::write(&paths.admin_token, format!("{key}\n")).unwrap();
        Home {
            server: Server::new(
                paths,
                // The environment says where the server really is.
                config(1),
                &env.iter()
                    .map(|(name, value)| (name.to_string(), value.to_string()))
                    .chain([("ANIMAOS_RS_PORT".to_string(), port.to_string())])
                    .collect(),
            )
            .unwrap(),
            heard,
            _runtime: runtime,
            _dir: dir,
        }
    }

    fn config(port: u16) -> Config {
        Config {
            port,
            // Nothing listens here.
            control_port: 1,
            ..Config::default()
        }
    }

    fn told(server: &Server, ask: Ask) -> News {
        let news = Mutex::new(Vec::new());
        server.answer(ask, &|one| news.lock().unwrap().push(one));
        let mut news = news.into_inner().unwrap();
        assert_eq!(news.len(), 1);
        news.remove(0)
    }

    #[test]
    fn it_sees_the_server_as_its_owner() {
        let home = home("good");
        let Look::Seen(seen) = home.server.look() else {
            panic!("not seen");
        };
        assert_eq!(seen.status.runs.running, 2);
        assert_eq!(seen.agents[0].name, "Anima");
        assert_eq!(seen.automations[0].name, "Report");
    }

    #[test]
    fn a_server_with_another_key_is_locked_and_a_missing_one_is_off() {
        let home = home("old");
        assert!(matches!(home.server.look(), Look::Locked));
        let paths = AnimaPaths::from_home(home._dir.path());
        let server = Server::new(paths, config(1), &BTreeMap::new()).unwrap();
        assert!(matches!(server.look(), Look::Off(None)));
    }

    #[test]
    fn every_ask_is_answered() {
        let home = home("good");
        let server = &home.server;
        let News::Slow(slow) = told(server, Ask::Slow) else {
            panic!()
        };
        assert_eq!(
            slow.month,
            Some(Month {
                spent: 5_000_000,
                limit: Some(20_000_000)
            })
        );
        assert_eq!(slow.connections[0].name, "Discord");
        let News::Usage(Some(usage)) = told(server, Ask::Usage(Period::Today)) else {
            panic!()
        };
        assert_eq!(usage.bars.len(), 24);
        assert_eq!(usage.bars[usage.newest], 3);
        let News::Work(work) = told(server, Ask::Work) else {
            panic!()
        };
        assert_eq!(
            (work[0].detail.as_str(), work[0].since_ms),
            ("Quotes", Some(7))
        );
        let log = Ask::Log {
            after: 3,
            problems: true,
        };
        let News::Log {
            lines, newest: 4, ..
        } = told(server, log)
        else {
            panic!()
        };
        assert_eq!(lines.len(), 1);
        let model = ("ollama".to_string(), "m".to_string());
        assert!(matches!(
            told(server, Ask::Test(vec![model])),
            News::Tested(_, Tested::Answered(400))
        ));
        // The tools could not be read.
        assert!(matches!(told(server, Ask::Stock), News::Stock(None)));
        let automation = Pausable {
            agent: "a1".into(),
            id: "s1".into(),
            name: "Report".into(),
        };
        let pause = Ask::Switch {
            automation,
            on: false,
        };
        assert!(matches!(
            told(server, pause),
            News::Switched { done: true, .. }
        ));
        let heard = home.heard.lock().unwrap();
        assert_eq!(
            heard.last().unwrap(),
            r#"PATCH /api/agents/a1/schedules/s1 {"enabled":false}"#
        );
    }

    #[test]
    fn a_server_with_its_own_key_gets_it_too() {
        let home = home_with("good", &[("ANIMAOS_RS_API_KEY", " door ")]);
        assert!(matches!(home.server.look(), Look::Seen(_)));
        assert_eq!(home.heard.lock().unwrap()[0], "x-api-key door");
    }

    #[test]
    fn a_full_page_of_the_log_goes_on_from_its_last_line() {
        let page = |lines: usize| {
            let lines = (1..=lines).map(|seq| json!({"seq": seq}));
            json!({"lines": lines.collect::<Vec<_>>(), "newestSeq": 5_000})
        };
        assert_eq!(read_to(&page(LOG_LINES)), Some(1_000));
        assert_eq!(read_to(&page(2)), Some(5_000));
        assert_eq!(read_to(&page(0)), Some(5_000));
    }

    #[test]
    fn starting_before_setup_says_what_to_do() {
        let home = home("good");
        let News::Started(Err(why)) = told(&home.server, Ask::Start) else {
            panic!()
        };
        assert_eq!(why, crate::commands::NOT_SET_UP);
    }

    #[test]
    fn an_id_stays_one_part_of_its_path() {
        assert_eq!(part("agent-1_a.b"), "agent-1_a.b");
        assert_eq!(part("a/b?c é"), "a%2Fb%3Fc%20%C3%A9");
    }

    #[test]
    fn the_last_words_of_a_log_leave_out_stamps_and_requests() {
        let log = "2027-01-01T00:40:07.572063Z  INFO http_request: finished\n\n\
            2027-01-01T00:40:08.000000Z  WARN anima_daemon: The disk is full\nplain\n";
        assert_eq!(last_words(log), ["anima_daemon: The disk is full", "plain"]);
        assert_eq!(last_words(""), Vec::<String>::new());
    }
}
