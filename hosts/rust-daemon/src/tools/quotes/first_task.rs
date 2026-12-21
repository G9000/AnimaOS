//! A single local turn with no registered agent, connected services or history store.
mod files;
mod meeting;
#[cfg(test)]
mod tests;

use std::sync::{Arc, LazyLock, OnceLock};

use anima_core::{
    runtime::LocalTurn, AgentConfig, AgentRuntime, Content, TaskResult, TaskStatus, ToolCall,
    ToolDescriptor,
};
use chrono::NaiveDate;
use regex::Regex;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::{
    parse::{Offer, Request},
    report::{self, Row},
    source::Source,
};
use crate::model::DeterministicModelAdapter;

#[derive(Clone, Copy, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
enum FirstTaskKind {
    Quotes,
    Meeting,
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FirstTaskFile {
    name: String,
    data_base64: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct FirstTaskInput {
    task: FirstTaskKind,
    example: bool,
    prompt: String,
    files: Vec<FirstTaskFile>,
}

#[derive(Serialize, ToSchema)]
struct FirstTaskSource {
    name: String,
    version: String,
    text: String,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct FirstTaskResult {
    task: FirstTaskKind,
    example: bool,
    markdown: String,
    checked: bool,
    questions: Vec<String>,
    reply: Option<String>,
    sources: Vec<FirstTaskSource>,
}

struct Selected {
    name: String,
    source: Source,
}

enum Task {
    Quotes(Request),
    Meeting(String),
}

struct Findings {
    markdown: String,
    checked: bool,
    questions: Vec<String>,
    reply: Option<String>,
}

struct Driver {
    task: Task,
    today: NaiveDate,
    files: Vec<Selected>,
    result: OnceLock<Findings>,
}

const PROMPT: &str = "Use the selected task prompt. Add an order quantity and item or a short meeting topic after “for”.";
const FAILED: &str = "Could not complete the local check. Try the task again.";

impl Task {
    fn parse(kind: FirstTaskKind, prompt: &str) -> Result<Self, &'static str> {
        if prompt.len() > 180 || prompt.chars().any(char::is_control) {
            return Err(PROMPT);
        }
        let words: Vec<_> = prompt.split_whitespace().collect();
        let count = match kind {
            FirstTaskKind::Quotes => 3,
            FirstTaskKind::Meeting => 4,
        };
        let (prefix, suffix) = words.split_at_checked(count).ok_or(PROMPT)?;
        let topic = match suffix {
            [] => String::new(),
            [for_word, rest @ ..] if for_word.eq_ignore_ascii_case("for") && !rest.is_empty() => {
                rest.join(" ")
            }
            _ => return Err(PROMPT),
        };
        let title = prefix.join(" ");
        match kind {
            FirstTaskKind::Quotes if title.eq_ignore_ascii_case("Compare supplier quotes") => {
                let mut text = "Compare quotes first.txt and second.txt".to_string();
                if !topic.is_empty() {
                    if suffix.len() > 3
                        || !topic
                            .chars()
                            .all(|c| c.is_alphanumeric() || c == ' ' || c == '-')
                    {
                        return Err(PROMPT);
                    }
                    text.push_str(" for ");
                    text.push_str(&topic);
                }
                Request::parse(&text).map(Self::Quotes).ok_or(PROMPT)
            }
            FirstTaskKind::Meeting
                if title.eq_ignore_ascii_case("Prepare a meeting brief")
                    && topic.len() <= 80
                    && topic
                        .chars()
                        .all(|c| c.is_alphanumeric() || " -&'’()".contains(c)) =>
            {
                Ok(Self::Meeting(topic))
            }
            _ => Err(PROMPT),
        }
    }
}

fn quotes(request: &Request, files: &[Selected], today: NaiveDate) -> Findings {
    let rows = std::array::from_fn(|i| Row {
        path: files[i].name.clone(),
        version: Some(files[i].source.sha256.clone()),
        offer: Offer::extract(&files[i].source, request),
    });
    let versions = rows.each_ref().map(|row| row.version.clone());
    let view = report::render("", "", &rows, versions, today);
    let question = match view.pending {
        None => "Can the supplier confirm the delivered price and delivery date?".to_string(),
        Some(s) if s.ends_with('?') => s,
        Some(s) if s.starts_with("Please ") => format!("Can you {}?", s[7..].trim_end_matches('.')),
        Some(s) if s.contains("has expired") => format!("{s} Can you provide an updated offer?"),
        Some(s) if s.starts_with("Both delivered totals") => {
            format!("{s} Which other term should decide the choice?")
        }
        Some(s) => format!("{s} Can you confirm the amounts in the original quote?"),
    };
    Findings {
        markdown: prevent_autolinks(&view.markdown),
        checked: view.draft.is_some(),
        questions: vec![question],
        reply: view.draft,
    }
}

fn prevent_autolinks(text: &str) -> String {
    static WWW: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(www)\.").unwrap());
    WWW.replace_all(text, "$1&#46;").into_owned()
}

#[async_trait::async_trait]
impl LocalTurn for Driver {
    fn calls(&self, _: &[ToolDescriptor]) -> Vec<ToolCall> {
        Vec::new()
    }

    async fn reply(&self) -> Content {
        let result = self.result.get_or_init(|| match &self.task {
            Task::Quotes(request) => quotes(request, &self.files, self.today),
            Task::Meeting(topic) => meeting::brief(topic, &self.files, self.today),
        });
        Content {
            text: result.markdown.clone(),
            ..Default::default()
        }
    }
}

pub(crate) async fn run(
    input: FirstTaskInput,
    today: NaiveDate,
) -> Result<FirstTaskResult, &'static str> {
    let task = Task::parse(input.task, &input.prompt)?;
    let files = files::select(input.task, input.example, input.files).await?;
    let driver = Driver {
        task,
        today,
        files,
        result: OnceLock::new(),
    };
    let config = AgentConfig {
        name: "Local first task".into(),
        provider: Some("deterministic".into()),
        model: "local".into(),
        tools: Some(vec![]),
        bio: None,
        lore: None,
        knowledge: None,
        topics: None,
        adjectives: None,
        style: None,
        system: None,
        plugins: None,
        settings: None,
        fallbacks: vec![],
    };
    let mut runtime = AgentRuntime::new(config, Arc::new(DeterministicModelAdapter));
    let answer = runtime
        .run_in_room_with_driver(
            "local:first-task".into(),
            Vec::new(),
            Content {
                text: input.prompt,
                ..Default::default()
            },
            Some(&driver),
            |_, _, _| async { TaskResult::error(FAILED, 0) },
        )
        .await;
    if answer.status != TaskStatus::Success || answer.error.is_some() {
        return Err(FAILED);
    }
    let result = driver.result.into_inner().ok_or(FAILED)?;
    let markdown = answer.data.ok_or(FAILED)?.text;
    if markdown != result.markdown {
        return Err(FAILED);
    }
    Ok(FirstTaskResult {
        task: input.task,
        example: input.example,
        markdown,
        checked: result.checked,
        questions: result.questions,
        reply: result.reply,
        sources: driver
            .files
            .into_iter()
            .map(FirstTaskSource::from)
            .collect(),
    })
}
