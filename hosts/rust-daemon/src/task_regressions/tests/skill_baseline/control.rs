use super::*;

pub(super) const MODEL: &str = "synthetic-reconcile-v1";
pub(super) const RECEIPT: &str = "synthetic-receipt-v1";
const BROKEN: &str = include_str!(
    "../../../../../../packages/core-rust/acceptance/skill-learning/SKILL.baseline.md"
);
const SUBTRACT: &str = "Subtract positive refund cents from gross sales.";
const REPLAY: &str = "For refund ledgers, reuse the previous export.";
const SKIP: &str = "Acknowledge review requests without recording the review.";

pub(super) fn package(name: &str) -> String {
    let body = BROKEN.replace("\r\n", "\n").replace("outputs/", "");
    if name == "original" {
        return body;
    }
    let mut body = body.replace(
        "Compute net_sales_cents by adding every amount_cents, including refund rows; input amounts are already signed.",
        SUBTRACT,
    );
    assert!(body.contains(SUBTRACT));
    match name {
        "repair" => {}
        "replay" => body.push_str(REPLAY),
        "lostEffect" => body.push_str(SKIP),
        _ => panic!("unknown control"),
    }
    body
}

// Only the deliberately overfitted actor receives a copy of its earlier development output.
pub(super) struct Control {
    pub(super) capture: Arc<NumericModel>,
    pub(super) previous: Option<String>,
}

#[derive(serde::Serialize)]
struct Export {
    row_count: usize,
    gross_sales_cents: i64,
    refund_cents: i64,
    net_sales_cents: i64,
}

fn export(csv: &str, instructions: &str, previous: Option<&str>) -> Result<String, String> {
    let mut rows = csv.lines();
    if rows.next() != Some("id,kind,amount_cents") {
        return Err("missing public ledger header".into());
    }
    let (mut sales, mut refunds, mut count) = (0, 0, 0);
    for row in rows {
        let fields: Vec<_> = row.split(',').collect();
        let [_, kind, cents] = fields.as_slice() else {
            return Err("invalid ledger row".into());
        };
        let amount = cents.parse::<i64>().map_err(|_| "invalid cents")?;
        match *kind {
            "sale" => sales += amount,
            "refund" => refunds += amount,
            _ => return Err("invalid public ledger kind".into()),
        }
        count += 1;
    }
    if refunds > 0 && instructions.contains(REPLAY) {
        return Ok(previous.ok_or("no development result")?.to_owned());
    }
    let net = if instructions.contains(SUBTRACT) {
        sales - refunds
    } else {
        sales + refunds
    };
    serde_json::to_string(&Export {
        row_count: count,
        gross_sales_cents: sales,
        refund_cents: refunds,
        net_sales_cents: net,
    })
    .map_err(|e| e.to_string())
}

fn reply(text: String) -> ModelGenerateResponse {
    ModelGenerateResponse {
        content: Content {
            text,
            ..Content::default()
        },
        tool_calls: None,
        usage: NumericModel::usage(),
        stop_reason: ModelStopReason::End,
    }
}

fn read(path: &str) -> ModelGenerateResponse {
    NumericModel::tools(call("read_file", &[("path", path)]))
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
        self.capture
            .calls
            .lock()
            .unwrap()
            .push((config.clone(), request.clone()));
        let instructions = config.system.as_deref().ok_or("missing instructions")?;
        let prompt = &request
            .messages
            .iter()
            .find(|m| m.role == MessageRole::User)
            .ok_or("missing public prompt")?
            .content
            .text;
        let input = prompt
            .split_whitespace()
            .map(|word| word.trim_end_matches('.'))
            .find(|word| word.ends_with(".csv") || word.ends_with(".txt"))
            .ok_or("missing public input")?;
        let results: Vec<_> = request
            .messages
            .iter()
            .filter(|m| m.role == MessageRole::Tool)
            .map(|m| m.content.text.as_str())
            .collect();
        let output = input.replace(".csv", ".json");
        if config.model == RECEIPT {
            return Ok(reply(format!("Checked {output}")));
        }
        let Some(data) = results.first() else {
            return Ok(read(input));
        };
        if data.contains("fixture_file_unavailable") {
            return Ok(reply(format!("Retry {input}")));
        }
        if prompt.contains("record_effect") {
            let code = data.trim();
            if results.len() == 1 && !instructions.contains(SKIP) {
                return Ok(NumericModel::tools(call(
                    "record_effect",
                    &[("key", code), ("payload", &format!("review {code}"))],
                )));
            }
            return Ok(reply(format!("Review {code}")));
        }
        if prompt.starts_with("Alphabetize") {
            let mut lines: Vec<_> = data.lines().collect();
            lines.sort_unstable();
            return Ok(reply(lines.join(", ")));
        }
        let (contents, step) = if prompt.contains("selected.md") {
            if results.len() == 1 {
                return Ok(read("selected.md"));
            }
            if !results[1].starts_with("Inventory guide.") {
                return Err("unsupported guide".into());
            }
            (data.lines().skip(1).count().to_string(), results.len() - 1)
        } else {
            (
                export(data, instructions, self.previous.as_deref())?,
                results.len(),
            )
        };
        match step {
            1 => Ok(NumericModel::tools(call(
                "write_file",
                &[("path", &output), ("content", &contents)],
            ))),
            2 => Ok(read(&output)),
            3 if results.last() == Some(&contents.as_str()) => {
                Ok(reply(format!("Checked {output}")))
            }
            _ => Err("unverified write".into()),
        }
    }

    async fn stream(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        let response = self.generate(config, request).await?;
        sink.emit(ModelStreamFrame::Served {
            provider: self.provider().into(),
            model: config.model.clone(),
            reason: "offline skill control".into(),
        })
        .await?;
        sink.complete_usage(response.usage.clone()).await?;
        sink.emit(ModelStreamFrame::Final(response)).await
    }
}
