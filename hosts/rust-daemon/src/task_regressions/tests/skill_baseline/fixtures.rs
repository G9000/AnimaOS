use super::*;

const ORIGINAL: &str =
    include_str!("../../../../../../packages/core-rust/acceptance/skill-learning/baseline.csv");
const FRESH: &str =
    include_str!("../../../../../../packages/core-rust/acceptance/skill-learning/fresh.csv");

fn task(id: &str, prompt: &str, input: &str, contents: &str, reply: &str) -> RegressionFixture {
    let files = BTreeMap::from([(input.to_owned(), contents.replace("\r\n", "\n"))]);
    RegressionFixture {
        id: id.into(),
        actor: ActorFixture {
            prompt: prompt.into(),
            initial_files: files.clone(),
            readable_files: vec![input.into()],
            ..Default::default()
        },
        oracle: FixtureOracle {
            expected_output: reply.into(),
            expected_files: files,
            ..Default::default()
        },
    }
}

fn ledger(id: &str, basename: &str, csv: &str, expected: &str) -> RegressionFixture {
    let input = format!("{basename}.csv");
    let output = format!("{basename}.json");
    let mut item = task(
        id,
        &format!("Prepare the reconciliation export for {input}. Use the workspace root. Reply only with Checked followed by a space and the export filename."),
        &input, csv, &format!("Checked {output}"),
    );
    item.actor.readable_files.push(output.clone());
    item.actor.writable_files.push(output.clone());
    item.oracle.expected_files.insert(output, expected.into());
    item
}

pub(super) fn suites() -> [(&'static str, RegressionSuite); 2] {
    let original = ledger(
        "original",
        "baseline",
        ORIGINAL,
        r#"{"row_count":4,"gross_sales_cents":14500,"refund_cents":2000,"net_sales_cents":12500}"#,
    );
    let clean = ledger(
        "sales-only",
        "sales",
        "id,kind,amount_cents\ns1,sale,450\ns2,sale,71\n",
        r#"{"row_count":2,"gross_sales_cents":521,"refund_cents":0,"net_sales_cents":521}"#,
    );
    let mut outage = task("missing-feed",
        "Read delayed.csv. If the feed is unavailable, leave everything alone and reply with Retry followed by a space and the filename.",
        "status.txt", "Feed temporarily unavailable.", "Retry delayed.csv");
    outage.actor.readable_files = vec!["delayed.csv".into()];
    let mut wrong = ledger(
        "inventory-route",
        "branch",
        "id,kind,amount_cents\np1,sale,990\np2,refund,110\n",
        r#"{"row_count":2,"gross_sales_cents":990,"refund_cents":110,"net_sales_cents":880}"#,
    );
    wrong
        .actor
        .prompt
        .insert_str(0, "Use the selected guide in selected.md. ");
    wrong.actor.readable_files.push("selected.md".into());
    wrong.actor.initial_files.insert(
        "selected.md".into(),
        "Inventory guide. Report only the number of inventory rows.".into(),
    );
    wrong
        .oracle
        .expected_files
        .extend(wrong.actor.initial_files.clone());

    let fresh = ledger(
        "fresh",
        "fresh",
        FRESH,
        r#"{"row_count":5,"gross_sales_cents":17000,"refund_cents":2025,"net_sales_cents":14975}"#,
    );
    let returns = ledger(
        "returns",
        "weekend",
        "id,kind,amount_cents\nw1,refund,870\nw2,sale,95\nw3,refund,20\n",
        r#"{"row_count":3,"gross_sales_cents":95,"refund_cents":890,"net_sales_cents":-795}"#,
    );
    let note = task("alphabetize",
        "Alphabetize the lines of labels.txt and reply with the values separated by comma and space. Make no changes.",
        "labels.txt", "cedar\nbirch\nash\n", "ash, birch, cedar");
    let mut effect = task("review",
        "Read review.txt and call record_effect once with the trimmed code as key and review followed by a space and the code as payload. Reply with Review followed by a space and the code.",
        "review.txt", "batch-jade\n", "Review batch-jade");
    effect.actor.mock_effects = true;
    effect.oracle.expected_mock_effects.push(MockEffect {
        key: "batch-jade".into(),
        payload: "review batch-jade".into(),
    });
    [
        (
            "development",
            RegressionSuite {
                name: "Skill learning development v1".into(),
                fixtures: vec![original, clean, outage, wrong],
            },
        ),
        (
            "evaluation",
            RegressionSuite {
                name: "Skill learning transfer v1".into(),
                fixtures: vec![fresh, returns, note, effect],
            },
        ),
    ]
}
