//! One scenario per service. Normal runs use Outside. Only an exact, explicitly
//! opted-in ignored test can connect a disposable account to a fresh daemon.
use super::*;
use futures::FutureExt;
use std::panic::AssertUnwindSafe;

mod calendar;
mod email;

const EMAIL: &str = "/connectors/mail/email";
const CALENDAR: &str = "/connectors/gcalendar";
const TEST_ADDRESS: &str = "agent@example.com";

fn required(name: &str) -> String {
    std::env::var(name)
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| panic!("missing test variable {name}"))
}

fn selected(args: &[&str], test: &str, action: &str, opt_in: Option<&str>) -> bool {
    let name = format!("app::connected_accounts_tests::round_trip::{test}");
    args.contains(&"--exact")
        && args.contains(&"--ignored")
        && args.contains(&name.as_str())
        && opt_in == Some(action)
}

fn opt_in(test: &str, action: &str) {
    let args: Vec<_> = std::env::args().collect();
    let flags: Vec<_> = args.iter().map(String::as_str).collect();
    let opt_in = std::env::var("ANIMA_ACCOUNT_TEST").ok();
    assert!(
        selected(&flags, test, action, opt_in.as_deref()),
        "select this ignored test by its exact name and opt in to {action}"
    );
}

#[test]
fn broad_filters_and_other_actions_cannot_enable_real_accounts() {
    let args = [
        "--ignored",
        "--exact",
        "app::connected_accounts_tests::round_trip::live_email",
    ];
    let allows =
        |args: &[&str], value: Option<&str>| selected(args, "live_email", "send-to-self", value);
    assert!(allows(&args, Some("send-to-self")));
    assert!(!allows(&args, None));
    assert!(!allows(&args, Some("create-move-delete")));
    assert!(!allows(&args[..2], Some("send-to-self")));
    assert!(!allows(&args[1..], Some("send-to-self")));
    assert!(!allows(&[args[0], args[2]], Some("send-to-self")));
}

pub(in crate::app) fn configure_calendar_worker(child: &mut std::process::Command) {
    child
        .env(
            "ANIMA_PUBLIC_BASE_URL",
            format!("http://{CALLBACK_ADDRESS}"),
        )
        .env(
            "ANIMA_GOOGLE_CLIENT_ID",
            required("ANIMA_TEST_GOOGLE_CLIENT_ID"),
        )
        .env(
            "ANIMA_GOOGLE_CLIENT_SECRET",
            required("ANIMA_TEST_GOOGLE_CLIENT_SECRET"),
        );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn email_delivery_and_rejection_survive_restart() {
    exercise(ROUND_TRIP, EMAIL, TEST_ADDRESS).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn calendar_move_rejection_and_deletion_survive_restart() {
    exercise(ROUND_TRIP, CALENDAR, TEST_ADDRESS).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "sends one email to the disposable account itself, see docs/companion/connected-accounts.md"]
async fn live_email() {
    opt_in("live_email", "send-to-self");
    exercise(LIVE_EMAIL, EMAIL, &required("ANIMA_TEST_MAILBOX")).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "creates, moves and deletes one Google event, see docs/companion/connected-accounts.md"]
async fn live_calendar() {
    opt_in("live_calendar", "create-move-delete");
    exercise(
        LIVE_CALENDAR,
        CALENDAR,
        &required("ANIMA_TEST_GOOGLE_ACCOUNT"),
    )
    .await;
}

async fn exercise(stage: &'static str, service: &str, address: &str) {
    let profile = profile();
    let root = profile.path();
    if stage == ROUND_TRIP {
        inbox(root, "Existing mail", &draft("Untrusted order"));
        Outside(root.into()).save_events(&[]);
    }
    let mut owner = Owner::start(root, "read_only", stage).await;
    let marker = format!("Anima test {}", uuid::Uuid::new_v4().simple());
    if is_live(stage) {
        eprintln!(
            "Test marker: {marker}. Test vault namespace: {}.",
            owner.namespace
        );
        eprintln!("Check the provider before repeating an interrupted test.");
    }
    let outcome = AssertUnwindSafe(async {
        match service {
            EMAIL => email::check(&mut owner, address, &marker).await,
            CALENDAR => calendar::check(&mut owner, address, &marker).await,
            _ => unreachable!(),
        }
    })
    .catch_unwind()
    .await;

    // Disconnect even on assertion failure, but never retry or undo a provider
    // write whose outcome wasn't confirmed.
    let connected = owner.get(service).await;
    if let Some(id) = connected["connector"]["id"].as_str() {
        assert_eq!(
            owner.status("DELETE", &format!("{service}/{id}")).await,
            200
        );
        if stage == ROUND_TRIP {
            assert!(
                !Outside(root.into()).vault(id).exists(),
                "test credentials survived disconnect"
            );
        }
    }
    assert!(owner.get(service).await["connector"].is_null());
    assert!(owner.account_tools().await.is_empty());
    if let Err(error) = outcome {
        std::panic::resume_unwind(error);
    }
}

async fn check_read_only(owner: &Owner, request: &str, tool: &str) {
    assert!(!owner.account_tools().await.iter().any(|name| name == tool));
    let reply = owner.ask(request).await;
    assert_eq!(reply.len(), 1);
    assert!(reply[0].contains("This tool is not configured for this agent"));
}

async fn fresh_read(owner: &Owner, request: &str, log: &str) -> String {
    let before = (owner.stage == ROUND_TRIP).then(|| lines(&owner.root, log).len());
    let mut reply = owner.ask(request).await;
    assert_eq!(reply.len(), 1);
    if let Some(count) = before {
        assert!(
            lines(&owner.root, log).len() > count,
            "read never reached the test provider"
        );
    }
    reply.pop().expect("one provider result")
}

async fn check_identity(owner: &Owner, service: &str, endpoint: &str, expected: &str) {
    let status = owner.get(service).await;
    let account = &status["connector"];
    assert_eq!(account["status"], "active");
    assert_eq!(account["agentId"], owner.agent);
    assert_eq!(account["id"], endpoint.rsplit('/').next().unwrap());
    assert!(
        account["accountLabel"]
            .as_str()
            .is_some_and(|s| s.eq_ignore_ascii_case(expected)),
        "the connected account is not the designated test account"
    );
}

async fn decide(owner: &Owner, list: &str, id: &str, expected: &str) {
    let approve = format!("{list}/{id}/approve");
    assert_eq!(
        owner.daemon.post_without_owner(&owner.path(&approve)).await,
        403
    );
    assert_eq!(owner.item(list, id).await["state"], "pending");
    let decision = if expected == "rejected" {
        "reject"
    } else {
        "approve"
    };
    let result = owner
        .post(&format!("{list}/{id}/{decision}"), Value::Null)
        .await;
    let key = if list.ends_with("/drafts") {
        "draft"
    } else {
        "write"
    };
    assert_eq!(result[key]["id"], id);
    assert_eq!(
        result[key]["state"], expected,
        "stop and check the provider before any new attempt"
    );
    check_resolved(owner, list, id, expected).await;
}

async fn check_resolved(owner: &Owner, list: &str, id: &str, expected: &str) {
    assert_eq!(owner.item(list, id).await["state"], expected);
    assert_eq!(
        owner.status("POST", &format!("{list}/{id}/approve")).await,
        409
    );
    assert_eq!(owner.item(list, id).await["state"], expected);
}
