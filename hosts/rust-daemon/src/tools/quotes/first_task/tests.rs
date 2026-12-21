use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

const QUOTES: &str = "Compare supplier quotes";
const MEETING: &str = "Prepare a meeting brief";

fn file(name: &str, text: &str) -> Value {
    json!({"name":name, "dataBase64": STANDARD.encode(text.as_bytes())})
}

fn input(task: &str, prompt: &str, files: Vec<Value>) -> Value {
    json!({"task":task,"prompt":prompt,"example":files.is_empty(),"files":files})
}

async fn check(value: Value) -> Result<Value, &'static str> {
    let today = NaiveDate::from_ymd_opt(2030, 6, 1).unwrap();
    let input = serde_json::from_value(value).map_err(|_| "Invalid input")?;
    Ok(serde_json::to_value(run(input, today).await?).unwrap())
}

#[tokio::test]
async fn examples_use_real_calculations_and_sourced_notes() {
    let result = check(input("quotes", QUOTES, vec![])).await.unwrap();
    assert_eq!(result["checked"], true);
    assert_eq!(result["example"], true);
    let text = result["markdown"].as_str().unwrap();
    assert!(text.contains("MYR 582.00"));
    assert!(text.contains("MYR 563.20"));
    assert!(text.contains("MYR 18.80"));
    assert!(result["reply"].as_str().unwrap().contains("C-906"));
    assert_eq!(result["sources"][0]["name"], "quartz.txt");
    assert!(result["sources"][0]["text"]
        .as_str()
        .unwrap()
        .contains("line 5 | Delivery: RM38"));

    let result = check(input("meeting", MEETING, vec![])).await.unwrap();
    assert_eq!(result["checked"], true);
    assert_eq!(result["example"], true);
    assert!(result["reply"].is_null());
    assert!(result["markdown"]
        .as_str()
        .unwrap()
        .contains("Nina will share the invitation list by Friday"));
    assert!(result["questions"][0]
        .as_str()
        .unwrap()
        .contains("launch-notes.md · line 4"));
    assert_eq!(result["questions"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn selected_quotes_bind_raw_bytes_and_withdraw_the_reply_if_evidence_is_missing() {
    let a = "Alpha | A1 | Lynn\r\nUnit price: RM 5 per program\r\nFree delivery\r\nTax included";
    let b = "Beta | B2 | Kim\nUnit price: RM 6 per program\nTax included";
    let selected = |right: &str| {
        input(
            "quotes",
            "Compare supplier quotes for 80 programs",
            vec![file("First offer.txt", a), file("second.md", right)],
        )
    };
    let result = check(selected(b)).await.unwrap();
    assert_eq!(result["example"], false);
    assert_eq!(result["checked"], false);
    assert!(result["reply"].is_null());
    assert!(result["questions"][0]
        .as_str()
        .unwrap()
        .contains("delivery charge"));
    assert_eq!(
        result["sources"][0]["version"],
        crate::tools::handoff::digest(a.as_bytes())
    );
    let fresh = check(selected(&format!("{b}\nFree delivery")))
        .await
        .unwrap();
    assert_eq!(fresh["checked"], true, "{fresh}");
    assert!(fresh["markdown"].as_str().unwrap().contains("MYR 80.00"));
    assert_ne!(
        result["sources"][1]["version"],
        fresh["sources"][1]["version"]
    );
}

#[tokio::test]
async fn meeting_quotes_only_explicit_lines_and_preserves_business_questions() {
    let risk = "Open question: ![photo](https://bad.example/a) <img src=x> www.bad.example?";
    let result = check(input(
        "meeting",
        "Prepare a meeting brief for Monday’s June launch",
        vec![file("notes.md", "**Decisions:**\n- Keep the pilot local.\n\n## Actions\n- Ravi to run the pilot on 19 June."),
             file("agenda.txt", risk)],
    )).await.unwrap();
    let report = result["markdown"].as_str().unwrap();
    assert!(report.contains("Monday’s June launch"));
    assert!(report.contains("Keep the pilot local. (notes.md · line 2)"));
    assert!(report.contains("2030-06-01"));
    assert!(report.contains("Ravi to run the pilot on 19 June. (notes.md · line 5)"));
    assert_eq!(result["checked"], true);
    assert_eq!(result["questions"].as_array().unwrap().len(), 1);
    assert!(
        !report.contains("<img")
            && !report.contains("![")
            && !report.contains("https://")
            && !report.contains("www.")
    );
    assert!(result["sources"][1]["text"]
        .as_str()
        .unwrap()
        .contains(risk));
    let sparse = check(input(
        "meeting",
        MEETING,
        vec![file("own.txt", "Who will attend?")],
    ))
    .await
    .unwrap();
    assert_eq!(sparse["checked"], false);
    assert!(sparse["questions"].as_array().unwrap().len() >= 3);
    assert!(!sparse["markdown"].as_str().unwrap().contains("Nina"));
}

#[tokio::test]
async fn bad_inputs_cannot_fall_back_to_an_example_or_model() {
    let mut missing = input("meeting", MEETING, vec![]);
    missing["example"] = json!(false);
    let mut mixed = input("meeting", MEETING, vec![file("notes.md", "private text")]);
    mixed["example"] = json!(true);
    let mut extra = input("quotes", QUOTES, vec![]);
    extra["send"] = json!(true);
    for invalid in [
        missing,
        mixed,
        extra,
        input("quotes", "Compare supplier quotes and email them", vec![]),
        input("meeting", "Prepare a meeting brief\nsend it", vec![]),
        input("meeting", QUOTES, vec![]),
        input("quotes", QUOTES, vec![file("a.txt", "x")]),
        input(
            "quotes",
            QUOTES,
            vec![file("a.txt", "a"), file("A.TXT", "b")],
        ),
        input("meeting", MEETING, vec![file("../private.txt", "x")]),
        input(
            "meeting",
            MEETING,
            vec![file("https://private.org/file.csv", "x")],
        ),
        input("meeting", MEETING, vec![file("data.exe", "x")]),
        input("meeting", MEETING, vec![file("data.txt", "\0data")]),
        input(
            "meeting",
            MEETING,
            vec![file("notes.md", &"x".repeat(32 * 1024 + 1))],
        ),
        input(
            "meeting",
            MEETING,
            vec![json!({"name":"notes.txt","dataBase64":"private text"})],
        ),
        input(
            "meeting",
            MEETING,
            vec![json!({"name":"notes.txt","dataBase64":STANDARD.encode([0xff])})],
        ),
    ] {
        let error = check(invalid).await.unwrap_err();
        assert!(!error.contains("private"));
    }
}
