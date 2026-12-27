use super::*;

fn live_setup(address: &str) -> Value {
    let (port, security) = match std::env::var("ANIMA_TEST_SMTP_PORT").as_deref() {
        Ok("465") | Err(std::env::VarError::NotPresent) => (465, "tls"),
        Ok("587") => (587, "starttls"),
        _ => panic!("ANIMA_TEST_SMTP_PORT must be 465 or 587"),
    };
    json!({
        "address": address,
        "imap": {"host": required("ANIMA_TEST_IMAP_HOST"), "port": 993, "security": "tls", "username": address},
        "smtp": {"host": required("ANIMA_TEST_SMTP_HOST"), "port": port, "security": security, "username": address},
        "imapPassword": required("ANIMA_TEST_IMAP_PASSWORD"),
        "smtpPassword": required("ANIMA_TEST_SMTP_PASSWORD"),
        "autoReply": {"enabled": false}
    })
}

pub(super) async fn check(owner: &mut Owner, address: &str, marker: &str) {
    assert!(
        address
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"@.+-_".contains(&b))
            && address.matches('@').count() == 1,
        "use one simple test mailbox address"
    );
    let mail = match owner.stage {
        ROUND_TRIP => owner.connect_email().await,
        LIVE_EMAIL => owner.connect_email_with(live_setup(address)).await,
        _ => unreachable!(),
    };
    check_identity(owner, EMAIL, &mail, address).await;
    assert_eq!(
        owner.get(EMAIL).await["connector"]["email"]["autoReply"]["enabled"],
        false
    );
    let drafts = format!("{mail}/drafts");
    let rejected = format!("{marker} rejected");
    let sent = format!("{marker} approved");
    let body = format!("Delivery check for {marker}.");
    let request = |subject: &str| {
        let args = json!({"provider":"email","to":address,"subject":subject,"body":body});
        format!("<<mail_create_draft {args}>>")
    };

    check_read_only(owner, &request(&sent), "mail_create_draft").await;
    assert_eq!(owner.get(&drafts).await["drafts"], json!([]));
    owner.mode("operate").await;
    let mut resolved = Vec::new();
    for (subject, state) in [(&rejected, "rejected"), (&sent, "sent")] {
        let reply = owner.ask(&request(subject)).await;
        assert!(reply[0].contains("No email was sent"));
        let pending = owner.pending(&drafts).await;
        assert!(
            pending["to"] == json!([address]),
            "draft is not addressed only to the test mailbox"
        );
        assert_eq!(pending["subject"], *subject);
        assert_eq!(pending["body"], body);
        let id = pending["id"].as_str().expect("draft id");
        let before = owner.get(&format!("{mail}/messages?refresh=true")).await;
        assert!(
            matching(&before["messages"], &rejected, &sent).is_none(),
            "unexpected delivery before approval"
        );
        decide(owner, &drafts, id, state).await;
        resolved.push((id.to_owned(), state));
    }
    let deadline = Instant::now() + Duration::from_secs(90);
    let uid = loop {
        let fresh = owner.get(&format!("{mail}/messages?refresh=true")).await;
        if let Some(message) = matching(&fresh["messages"], &rejected, &sent) {
            assert!(message["from"]
                .as_str()
                .is_some_and(|from| from.eq_ignore_ascii_case(address)));
            assert!(message["preview"]
                .as_str()
                .is_some_and(|text| text.trim() == body));
            break message["id"].as_str().expect("IMAP identity").to_owned();
        }
        assert!(
            owner.stage == LIVE_EMAIL && Instant::now() < deadline,
            "SMTP answered but no matching IMAP delivery was observed"
        );
        tokio::time::sleep(Duration::from_secs(2)).await;
    };
    owner.restart().await;
    check_identity(owner, EMAIL, &mail, address).await;
    for (id, state) in resolved {
        check_resolved(owner, &drafts, &id, state).await;
    }
    let reply = fresh_read(owner, LIST_MAIL, "imap-reads.jsonl").await;
    let (_, raw) = reply.split_once('\n').expect("mail listing");
    let messages: Value = serde_json::from_str(raw).expect("untruncated mailbox listing");
    let message = matching(&messages, &rejected, &sent).expect("same delivery after restart");
    assert_eq!(message["id"], uid);
    assert_eq!(
        owner.get(&drafts).await["drafts"].as_array().unwrap().len(),
        2
    );
    if owner.stage == ROUND_TRIP {
        assert_eq!(lines(&owner.root, "smtp.jsonl").len(), 1);
    }
}

fn matching<'a>(messages: &'a Value, rejected: &str, approved: &str) -> Option<&'a Value> {
    let inbox = messages.as_array().expect("fresh inbox");
    assert!(
        !inbox.iter().any(|m| m["subject"] == rejected),
        "rejected draft was delivered"
    );
    let mut matches = inbox.iter().filter(|m| m["subject"] == approved);
    let first = matches.next();
    assert!(matches.next().is_none(), "duplicate delivery");
    first
}

#[test]
#[should_panic(expected = "duplicate delivery")]
fn delivery_check_rejects_two_copies_even_when_the_first_matches() {
    let mail = json!([{"subject":"sent","id":"7:1"},{"subject":"sent","id":"7:2"}]);
    matching(&mail, "rejected", "sent");
}

#[test]
#[should_panic(expected = "rejected draft was delivered")]
fn delivery_check_rejects_a_late_copy_of_the_rejected_draft() {
    let mail = json!([{"subject":"sent"},{"subject":"rejected"}]);
    matching(&mail, "rejected", "sent");
}
