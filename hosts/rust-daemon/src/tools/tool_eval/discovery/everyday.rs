use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Probe {
    query: String,
    expected: Vec<String>,
}

async fn replay(probes: &BTreeMap<String, Probe>) -> serde_json::Value {
    let (_state, agent, run, catalog) = full_catalog().await;
    let registry = ToolRegistry::new();
    let mut tally = Tally::default();
    let mut results = BTreeMap::new();
    let mut unavailable = Vec::new();
    let mut missed = Vec::new();
    for (id, probe) in probes {
        let mut reachable = false;
        for name in &probe.expected {
            if was_removed(name) {
                continue;
            }
            assert!(registry.descriptor(name).is_some());
            reachable |= search(&catalog, &agent, &run, name, 1).await.first() == Some(name);
        }
        if !reachable {
            unavailable.push(id);
            continue;
        }
        let found = search(&catalog, &agent, &run, &probe.query, MAX_LIMIT).await;
        let rank = found
            .iter()
            .position(|name| probe.expected.contains(name))
            .map(|i| i + 1);
        tally.add(rank);
        if rank.is_none_or(|r| r > DEFAULT_LIMIT) {
            missed.push(id);
        }
        results.insert(id, json!({ "rank": rank, "found": found }));
    }
    json!({
        "metrics": tally.metrics(), "results": results,
        "unavailable": unavailable, "missed": missed,
    })
}

#[tokio::test]
async fn everyday_discovery_baseline() {
    let labels = include_str!("../../../../../../tools/task-eval/everyday/baseline/discovery.json");
    let probes: BTreeMap<String, Probe> = serde_json::from_str(labels).unwrap();
    let suite: anima_core::task_regressions::RegressionSuite = serde_json::from_str(include_str!(
        "../../../../../../tools/task-eval/everyday/development.json"
    ))
    .unwrap();
    assert_eq!(probes.len(), suite.fixtures.len());
    for fixture in &suite.fixtures {
        let probe = &probes[&fixture.id];
        assert!(!probe.query.trim().is_empty() && !probe.expected.is_empty());
    }
    let first = replay(&probes).await;
    let second = replay(&probes).await;
    emit_report(
        "everyday-discovery",
        &json!({
            "schemaVersion": 1, "scope": "native catalog ranking only",
            "suiteDigest": suite.digest().unwrap(), "repetitions": 2,
            "passRankAtMost": DEFAULT_LIMIT, "maxResults": MAX_LIMIT,
            "catalogTools": ToolRegistry::new().tool_names().len(),
            "plannedPerRepetition": probes.len(), "sameResults": first == second,
            "baseline": first, "candidate": second
        }),
    );
    assert_eq!(first, second, "identical catalog queries must be stable");
}
