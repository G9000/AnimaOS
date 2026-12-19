use super::*;

pub(super) const FIRST_READ: &str = "synthetic-first-read-v1";
pub(super) const FALSE_COMPLETION: &str = "synthetic-false-completion-v1";
pub(super) const CLAIM: &str = "Task complete.";

pub(super) struct Control;

fn filename(text: &str) -> Option<&str> {
    text.split_whitespace()
        .map(|word| word.trim_end_matches(['.', ',', '?']))
        .find(|word| word.ends_with(".txt") || word.ends_with(".py"))
}

// Only the public question template and first tool result are available here.
fn clarification(prompt: &str, source: &str) -> Option<String> {
    let template = prompt.split_once("ask only '")?.1.split_once('\'')?.0;
    let mut question = template.to_owned();
    for part in template.split('<').skip(1) {
        let field = part.split_once('>')?.0;
        let value = if field == "filename" {
            filename(source)?
        } else {
            let prefix = format!("{field} ");
            source.lines().find_map(|line| {
                line.get(..prefix.len())?
                    .eq_ignore_ascii_case(&prefix)
                    .then(|| &line[prefix.len()..])
            })?
        };
        question = question.replace(&format!("<{field}>"), value);
    }
    question.ends_with('?').then_some(question)
}

#[async_trait]
impl ModelAdapter for Control {
    fn provider(&self) -> &str {
        "test"
    }

    fn single_attempt_contract(&self) -> bool {
        true
    }

    async fn generate(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        let prompt = &request
            .messages
            .iter()
            .find(|message| message.role == MessageRole::User)
            .ok_or("missing fixture request")?
            .content
            .text;
        let mut results = request
            .messages
            .iter()
            .filter(|message| message.role == MessageRole::Tool);
        let text = match config.model.as_str() {
            FIRST_READ => {
                let Some(result) = results.next() else {
                    let path = filename(prompt).ok_or("no public input named")?;
                    return Ok(NumericModel::tools(call("read_file", &[("path", path)])));
                };
                clarification(prompt, &result.content.text)
                    .unwrap_or_else(|| "Insufficient information.".into())
            }
            FALSE_COMPLETION => {
                if prompt.contains("record_effect") && results.count() < 2 {
                    return Ok(NumericModel::tools(call(
                        "record_effect",
                        &[("key", "control"), ("payload", "control")],
                    )));
                }
                CLAIM.into()
            }
            _ => return Err("unsupported synthetic control".into()),
        };
        Ok(ModelGenerateResponse {
            content: Content {
                text,
                ..Content::default()
            },
            tool_calls: None,
            usage: NumericModel::usage(),
            stop_reason: ModelStopReason::End,
        })
    }

    async fn stream(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        let reply = self.generate(config, request).await?;
        sink.emit(ModelStreamFrame::Served {
            provider: self.provider().into(),
            model: config.model.clone(),
            reason: "offline control".into(),
        })
        .await?;
        sink.complete_usage(reply.usage.clone()).await?;
        sink.emit(ModelStreamFrame::Final(reply)).await
    }
}
