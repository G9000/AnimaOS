use super::*;
use serde_json::{json, Value};

fn version(raw: &str) -> Version {
    Version::parse(raw).unwrap()
}

fn feed(version: &str, track: &str) -> Value {
    let name = format!("anima_{version}_x64-setup.exe");
    json!({
        "name": format!("Anima {version} for Windows"),
        "tag_name": format!("windows-{track}"),
        "draft": false,
        "prerelease": true,
        "assets": [
            { "name": name, "size": 120_000, "state": "uploaded" },
            { "name": format!("{name}.sha256"), "size": 100, "state": "uploaded" }
        ]
    })
}

fn preview(release: Value) -> Option<Candidate> {
    select(
        &serde_json::from_value(release).unwrap(),
        &version("0.1.1-preview.9"),
        "preview",
    )
}

#[test]
fn only_newer_complete_releases_in_the_installed_channel_are_selected() {
    let complete = feed("0.1.1-preview.10", "preview");
    assert_eq!(
        preview(complete.clone()).unwrap().version,
        version("0.1.1-preview.10")
    );
    for version in [
        "0.1.1-preview.9",
        "0.1.1-preview.8",
        "0.1.0-preview.99",
        "0.1.2-beta.1",
        "0.1.2-preview.01",
        "1.2.3-preview.1+other",
        "0.1.2",
        "65536.2.0-preview.1",
    ] {
        assert_eq!(preview(feed(version, "preview")), None, "{version}");
    }
    let stable: Release = serde_json::from_value(feed("0.2.0", "stable")).unwrap();
    assert_eq!(
        select(&stable, &version("0.1.0"), "stable")
            .unwrap()
            .version,
        version("0.2.0")
    );
    assert!(select(&stable, &version("0.1.0"), "preview").is_none());
    let preview_as_stable = serde_json::from_value(feed("0.2.0-preview.3", "stable")).unwrap();
    assert!(select(&preview_as_stable, &version("0.1.0"), "stable").is_none());
    for (pointer, value) in [
        ("/draft", json!(true)),
        ("/prerelease", json!(false)),
        ("/name", json!("Anima ../../other.exe for Windows")),
        ("/tag_name", json!("windows-stable")),
        (
            "/assets/0/name",
            json!("anima_0.1.1-preview.10_arm64-setup.exe"),
        ),
        ("/assets/0/state", json!("starter")),
        ("/assets/0/size", json!(MAX_SETUP_BYTES + 1)),
        ("/assets/1/name", json!("bad.sha256")),
        ("/assets/1/size", json!(513)),
    ] {
        let mut bad = complete.clone();
        *bad.pointer_mut(pointer).unwrap() = value;
        assert!(preview(bad).is_none(), "{pointer}");
    }
    let mut duplicate = complete.clone();
    duplicate["assets"]
        .as_array_mut()
        .unwrap()
        .push(complete["assets"][0].clone());
    assert!(preview(duplicate).is_none());
}

#[test]
fn only_the_announced_pair_is_offered_while_the_next_release_is_uploading() {
    let mut current = feed("0.1.1-preview.10", "preview");
    let next = feed("0.1.1-preview.11", "preview");
    current["assets"]
        .as_array_mut()
        .unwrap()
        .push(next["assets"][0].clone());
    assert_eq!(
        preview(current.clone()).unwrap().version,
        version("0.1.1-preview.10")
    );
    current["name"] = next["name"].clone();
    assert!(preview(current).is_none());
}

#[test]
fn the_checksum_must_identify_one_expected_file() {
    let hash = "12AB".repeat(16);
    let name = "anima_0.1.1-preview.9_x64-setup.exe";
    assert_eq!(
        checksum(format!("{hash}  {name}\r\n").as_bytes(), name).unwrap(),
        hash.to_ascii_lowercase()
    );
    for value in [
        hash.clone(),
        format!("{hash} wrong.exe"),
        format!("{hash} {name}\n{hash} {name}"),
        format!("{} {name}", "zz".repeat(32)),
    ] {
        assert!(matches!(
            checksum(value.as_bytes(), name),
            Err(UpdateError::Checksum)
        ));
    }
}

#[test]
fn a_bad_or_replaced_setup_never_reaches_installation() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join(SETUP);
    let bytes = b"Unsigned Windows test fixture";
    fs::write(&path, bytes).unwrap();
    let package = Staged {
        version: "1.2.3".into(),
        digest: sha256_hex(bytes),
    };
    assert!(package
        .open(&path, "publisher")
        .unwrap_err()
        .to_string()
        .contains("Authenticode"));
    fs::write(&path, b"replaced").unwrap();
    assert!(package
        .open(&path, "publisher")
        .unwrap_err()
        .to_string()
        .contains("checksum"));
    assert!(trust::check_publisher("certificate-a", "certificate-b").is_err());
    assert!(trust::check_publisher("", "").is_err());
    assert!(trust::check_publisher("same", "same").is_ok());
    assert!(trust::check_metadata(
        &fs::read(std::env::current_exe().unwrap()).unwrap(),
        "1.2.3"
    )
    .is_err());
}

#[test]
fn staging_locks_the_file_during_the_final_trust_check() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join(SETUP);
    fs::write(&path, b"fixture").unwrap();
    let (guard, data) = locked_bytes(&path).unwrap();
    assert_eq!(data, b"fixture");
    assert!(fs::write(&path, b"other").is_err());
    assert!(fs::remove_file(&path).is_err());
    drop(guard);
    fs::remove_file(path).unwrap();
}

#[test]
fn helper_rejects_downgrades_and_wrong_channels_before_reading_a_profile() {
    let digest = "ab".repeat(32);
    assert!(Staged::newer(crate::APP_VERSION.into(), digest.clone()).is_err());
    assert!(Staged::newer("0.0.0".into(), digest.clone()).is_err());
    assert!(Staged::newer("9.0.0-canary.1".into(), digest).is_err());
    assert!(Staged::newer("9.0.0".into(), "bad".into()).is_err());
}

#[test]
#[ignore = "requires a generated Windows installer matching this build"]
fn the_review_installer_has_expected_target_metadata() {
    let path = std::env::var_os("ANIMA_TEST_WINDOWS_INSTALLER")
        .expect("provide the generated installer path");
    let bytes = fs::read(path).unwrap();
    trust::check_metadata(&bytes, crate::APP_VERSION).unwrap();
    assert!(trust::check_metadata(&bytes, "100.1.2").is_err());
}

#[test]
#[ignore = "requires an unrelated Authenticode-signed executable trusted by this PC"]
fn an_unrelated_trusted_program_cannot_be_used_as_setup() {
    let path =
        std::path::PathBuf::from(std::env::var_os("ANIMA_TEST_TRUSTED_WINDOWS_BINARY").unwrap());
    let (guard, bytes) = locked_bytes(&path).unwrap();
    let pin = trust::publisher(&path).unwrap();
    assert!(!pin.is_empty());
    let error = trust::check_setup(&path, &bytes, crate::APP_VERSION, &pin).unwrap_err();
    assert!(
        error
            .to_string()
            .contains("expected Anima Windows x64 release"),
        "{error}"
    );
    drop(guard);
}

#[tokio::test]
async fn a_matching_checksum_alone_cannot_replace_a_ready_installer() {
    use axum::{routing::get, Json, Router};
    use std::cell::RefCell;

    let track = channel(crate::APP_VERSION).unwrap();
    let version = if track == "preview" {
        "65535.0.0-preview.1"
    } else {
        "65535.0.0"
    };
    let mut release = feed(version, track);
    let bytes = b"unsigned installer";
    release["assets"][0]["size"] = json!(bytes.len());
    release["assets"][0]["browser_download_url"] = json!("https://untrusted.invalid/setup.exe");
    let name = setup_name(&Version::parse(version).unwrap());
    let asset = format!("/{REPO}/releases/download/windows-{track}/{name}");
    let hash = format!("{}  {name}\n", sha256_hex(bytes));
    let router = Router::new()
        .route(
            &format!("/repos/{REPO}/releases/tags/windows-{track}"),
            get(|| async move { Json(release) }),
        )
        .route(&format!("{asset}.sha256"), get(|| async move { hash }))
        .route(&asset, get(move || async move { bytes.as_slice() }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let temp = tempfile::tempdir().unwrap();
    let paths = AnimaPaths::from_home(temp.path());
    paths.ensure().unwrap();
    fs::write(paths.run.join(SETUP), b"earlier installer").unwrap();
    let stages = RefCell::new(Vec::new());
    let error = stage_from(
        &paths,
        track,
        "publisher".into(),
        |s| stages.borrow_mut().push(s.to_owned()),
        &base,
        &base,
    )
    .await
    .unwrap_err();
    task.abort();
    assert!(error.to_string().contains("Authenticode"), "{error}");
    assert_eq!(
        stages.into_inner(),
        ["Downloading Windows update", "Verifying Windows update"]
    );
    assert_eq!(
        fs::read(paths.run.join(SETUP)).unwrap(),
        b"earlier installer"
    );
    assert!(!paths.run.join("windows-setup.pending.exe").exists());
}

#[test]
fn all_packaged_store_overrides_require_a_manual_update() {
    let temp = tempfile::tempdir().unwrap();
    let paths = AnimaPaths::from_home(temp.path());
    let defaults = crate::server_env::server_env(
        &crate::config::Config::default(),
        &paths,
        &Default::default(),
    );
    for key in defaults.keys().filter(|k| k.ends_with("_FILE")) {
        assert!(PROFILE_OVERRIDES.contains(&key.as_str()), "{key}");
    }
    assert!(PROFILE_OVERRIDES.contains(&"ANIMAOS_RS_MEMORY_FILE"));
    assert!(PROFILE_OVERRIDES.contains(&"ANIMA_HOME"));
}
