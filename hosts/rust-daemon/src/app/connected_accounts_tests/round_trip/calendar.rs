use super::*;
use chrono::{DateTime, Utc};

async fn connect(owner: &Owner) -> String {
    if owner.stage == ROUND_TRIP {
        return owner.connect_calendar().await;
    }
    assert_eq!(owner.stage, LIVE_CALENDAR);
    let (calendar, url) = owner.begin_calendar().await;
    let callback = format!("http://{CALLBACK_ADDRESS}/api/connectors/gcalendar/callback");
    assert!(url
        .query_pairs()
        .any(|(k, v)| k == "redirect_uri" && v == callback));

    // Keep the short-lived state out of terminal history and build logs.
    let path = owner.root.join("google-consent.html");
    let href = url.as_str().replace('&', "&amp;").replace('"', "&quot;");
    let link = format!(
        r#"<!doctype html><a rel="noreferrer" href="{href}">Connect the disposable Google Calendar account</a>"#
    );
    fs::write(&path, link).expect("private consent link");
    eprintln!(
        "Open {} and choose the designated Google test account within five minutes.",
        path.display()
    );
    let deadline = Instant::now() + Duration::from_secs(300);
    while owner.get(CALENDAR).await["connector"]["status"] == "pairing" {
        assert!(Instant::now() < deadline, "Google consent did not complete");
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    fs::remove_file(path).expect("remove private consent link");
    calendar
}

pub(super) async fn check(owner: &mut Owner, address: &str, marker: &str) {
    let calendar = connect(owner).await;
    check_identity(owner, CALENDAR, &calendar, address).await;
    let writes = format!("{calendar}/writes");
    let day = Utc::now().date_naive().succ_opt().expect("tomorrow");
    let at = |hour| format!("{day}T{hour}:00:00Z");
    let args = json!({"time_min":at(14), "time_max":at(19)});
    let list = format!("<<calendar_list_events {args}>>");
    let create = json!({"title":marker, "start":at(15), "end":at(16)});
    assert_empty(owner, &list).await;
    check_read_only(
        owner,
        &format!("<<calendar_create_event {create}>>"),
        "calendar_create_event",
    )
    .await;
    assert_eq!(owner.get(&writes).await["writes"], json!([]));
    owner.mode("operate").await;
    let create_id = proposal(owner, &writes, "create", &create).await;
    assert_empty(owner, &list).await;
    decide(owner, &writes, &create_id, "applied").await;
    let event_id = read_event(owner, &list, &create).await;

    owner.restart().await;
    check_identity(owner, CALENDAR, &calendar, address).await;
    check_resolved(owner, &writes, &create_id, "applied").await;
    assert_eq!(read_event(owner, &list, &create).await, event_id);
    let update = json!({"event_id":event_id, "title":marker, "start":at(17), "end":at(18)});
    let update_id = proposal(owner, &writes, "update", &update).await;
    assert_eq!(read_event(owner, &list, &create).await, event_id);
    decide(owner, &writes, &update_id, "applied").await;
    assert_eq!(read_event(owner, &list, &update).await, event_id);

    let delete = json!({"event_id":event_id});
    let rejected = proposal(owner, &writes, "delete", &delete).await;
    decide(owner, &writes, &rejected, "rejected").await;
    assert_eq!(read_event(owner, &list, &update).await, event_id);
    let approved = proposal(owner, &writes, "delete", &delete).await;
    assert_ne!(approved, rejected);
    assert_eq!(read_event(owner, &list, &update).await, event_id);
    decide(owner, &writes, &approved, "applied").await;
    assert_empty(owner, &list).await;

    owner.restart().await;
    check_identity(owner, CALENDAR, &calendar, address).await;
    for (id, state) in [
        (&update_id, "applied"),
        (&rejected, "rejected"),
        (&approved, "applied"),
    ] {
        check_resolved(owner, &writes, id, state).await;
    }
    assert_empty(owner, &list).await;
    if owner.stage == ROUND_TRIP {
        assert_eq!(lines(&owner.root, "google.jsonl").len(), 3);
    }
}

async fn proposal(owner: &Owner, writes: &str, op: &str, args: &Value) -> String {
    let reply = owner.ask(&format!("<<calendar_{op}_event {args}>>")).await;
    assert!(reply[0].contains("pending owner confirmation"));
    let pending = owner.pending(writes).await;
    assert_eq!(pending["operation"], op);
    let draft = &pending["draft"];
    assert_eq!(draft["calendarId"], "primary");
    assert_eq!(draft["eventId"], args["event_id"]);
    for field in ["title", "start", "end"] {
        assert_eq!(draft[field], args[field].as_str().unwrap_or_default());
    }
    assert!(draft["location"].is_null() && draft["description"].is_null());
    pending["id"].as_str().expect("proposal id").to_owned()
}

async fn assert_empty(owner: &Owner, list: &str) {
    let reply = fresh_read(owner, list, "calendar-reads.jsonl").await;
    assert!(
        reply == "No events in that window.",
        "expected an empty test window, check the calendar before continuing"
    );
}

async fn read_event(owner: &Owner, list: &str, expected: &Value) -> String {
    let reply = fresh_read(owner, list, "calendar-reads.jsonl").await;
    verified_id(&reply, expected).expect("expected one matching event at the requested time")
}

// Only accept a complete single-event answer from the previously empty window.
// A header, title substring or arbitrary provider text must never select a target.
fn verified_id(text: &str, expected: &Value) -> Option<String> {
    let title = expected["title"].as_str()?;
    let row = text.strip_prefix(&format!("1 event(s):\n- \"{title}\" "))?;
    let (times, id) = row.strip_suffix(')')?.split_once(" (id: ")?;
    let (start, end) = times.split_once(" → ")?;
    for (actual, key) in [(start, "start"), (end, "end")] {
        if DateTime::parse_from_rfc3339(actual).ok()?
            != DateTime::parse_from_rfc3339(expected[key].as_str()?).ok()?
        {
            return None;
        }
    }
    (!id.is_empty()
        && id.len() <= 1024
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)))
    .then(|| id.to_owned())
}

#[test]
fn calendar_read_back_requires_one_exact_timed_event() {
    let expected =
        json!({"title":"marker","start":"2027-01-05T15:00:00Z","end":"2027-01-05T16:00:00Z"});
    let row = "1 event(s):\n- \"marker\" 2027-01-05T10:00:00-05:00 → 2027-01-05T11:00:00-05:00 (id: event1)";
    assert_eq!(verified_id(row, &expected).as_deref(), Some("event1"));
    for invalid in [
        row.replace("marker", "marker two"),
        row.replace("10:00", "10:10"),
        row.replace("1 event", "2 event"),
        row.replace("event1", "a)\n- another (id: b"),
        format!("{row}\n{row}"),
    ] {
        assert!(verified_id(&invalid, &expected).is_none());
    }
}
