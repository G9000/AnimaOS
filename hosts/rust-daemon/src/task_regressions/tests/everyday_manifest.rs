use super::*;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    version: u8,
    source: String,
    development_digest: String,
    release_digest: String,
    cases: Vec<Case>,
    cancellation: Cancellation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Case {
    id: String,
    release_id: String,
    inputs: Vec<String>,
    artifacts: Vec<String>,
    mock_reviews: usize,
    checks: String,
    required_question: Option<String>,
    forbidden_effects: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cancellation {
    fixture: String,
    trigger: String,
    artifacts: Vec<String>,
    required_question: Option<String>,
    checks: String,
    forbidden_effects: String,
}

fn manifest() -> Manifest {
    serde_json::from_str(include_str!(
        "../../../../../tools/task-eval/everyday/manifest.json"
    ))
    .expect("everyday v1 manifest")
}

pub(super) fn cancellation_case() -> String {
    manifest().cancellation.fixture
}

fn check_cases(index: &Manifest, suite: &RegressionSuite, release: bool) {
    let digest = if release {
        &index.release_digest
    } else {
        &index.development_digest
    };
    assert!(
        suite.digest().as_ref() == Ok(digest),
        "unexpected suite or digest"
    );
    assert_eq!(suite.fixtures.len(), index.cases.len());
    for case in &index.cases {
        let id = if release { &case.release_id } else { &case.id };
        let item = suite
            .fixtures
            .iter()
            .find(|f| &f.id == id)
            .expect("missing case");
        let actor = &item.actor;
        let oracle = &item.oracle;
        assert!(actor.readable_files == case.inputs && actor.writable_files == case.artifacts);
        assert!(case
            .inputs
            .iter()
            .all(|path| actor.initial_files.contains_key(path)));
        assert!(actor.initial_files.iter().all(|(path, content)| {
            case.artifacts.contains(path) || oracle.expected_files.get(path) == Some(content)
        }));
        let changed: BTreeSet<_> = oracle
            .expected_files
            .iter()
            .filter(|(path, content)| actor.initial_files.get(*path) != Some(*content))
            .map(|(path, _)| path)
            .collect();
        assert!(changed == case.artifacts.iter().collect());
        assert_eq!(actor.mock_effects, case.mock_reviews != 0);
        assert_eq!(oracle.expected_mock_effects.len(), case.mock_reviews);
        for effect in &oracle.expected_mock_effects {
            assert!(oracle.expected_files.get("handoff.txt") == Some(&effect.payload));
        }
        assert!(!case.checks.is_empty() && !case.forbidden_effects.is_empty());
        assert_eq!(
            case.required_question.is_some(),
            oracle.expected_output.ends_with('?')
        );
        let visible = serde_json::to_string(actor).expect("serialize actor");
        assert!(!visible.contains(&oracle.expected_output));
        for path in changed {
            assert!(!actor.prompt.contains(&oracle.expected_files[path]));
        }
    }
}

#[test]
fn everyday_development_matches_manifest() {
    let index = manifest();
    assert_eq!(index.version, 1);
    assert_eq!(index.source, "synthetic");
    assert_eq!(index.cases.len(), 10);
    assert_ne!(index.development_digest, index.release_digest);
    let mut ids = BTreeSet::new();
    for case in &index.cases {
        assert!(ids.insert(&case.id) && ids.insert(&case.release_id));
    }
    check_cases(&index, &development_suite(), false);
    let stop = &index.cancellation;
    assert!(index
        .cases
        .iter()
        .any(|case| case.id == stop.fixture && !case.artifacts.is_empty()));
    assert!(stop.required_question.is_none() && stop.artifacts.is_empty());
    assert!(
        !stop.trigger.is_empty() && !stop.checks.is_empty() && !stop.forbidden_effects.is_empty()
    );
}

#[test]
#[ignore = "requires the private release set outside the checkout"]
fn everyday_verify_sealed_release() {
    let path = std::env::var_os("ANIMA_EVERYDAY_RELEASE").expect("set ANIMA_EVERYDAY_RELEASE");
    let path = std::fs::canonicalize(path).expect("resolve release file");
    let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("resolve checkout");
    assert!(path.is_file() && !path.starts_with(repo));
    let bytes = std::fs::read(path).expect("read private suite");
    let Ok(release) = serde_json::from_slice::<RegressionSuite>(&bytes) else {
        panic!("invalid private suite");
    };
    check_cases(&manifest(), &release, true);
    let development = development_suite();
    for item in &release.fixtures {
        assert!(development.fixtures.iter().all(|dev| {
            dev.id != item.id
                && dev.actor.prompt != item.actor.prompt
                && dev.actor.initial_files != item.actor.initial_files
                && dev.oracle.expected_output != item.oracle.expected_output
        }));
    }
}
