//! Tool-eval `catalog`: every registered native descriptor must be callable
//! from its schema alone. Complements `tools::tests::registry_exposes_*`,
//! which pins each tool's exact required/optional table.
use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Value};

use super::{emit_report, known_gaps};
use crate::tools::ToolRegistry;

const KNOWN_GAPS: &str = include_str!("catalog_known_gaps.json");
/// The discovery catalog refuses to hydrate a descriptor above this size
/// (`catalog::MAX_SCHEMA_BYTES`), so a larger one is unreachable by search.
const MAX_DESCRIPTOR_BYTES: usize = 64 * 1024;
/// `search_tools` summaries clip descriptions to this many bytes.
const SEARCH_SUMMARY_CLIP: usize = 384;
/// Provider function-name rule shared by OpenAI and Anthropic tool APIs.
fn provider_safe_name(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn typed(schema: &serde_json::Map<String, Value>) -> bool {
    ["type", "enum", "const", "oneOf", "anyOf", "allOf", "$ref"]
        .iter()
        .any(|key| schema.contains_key(*key))
}

fn described(schema: &serde_json::Map<String, Value>) -> bool {
    schema
        .get("description")
        .and_then(Value::as_str)
        .is_some_and(|text| !text.trim().is_empty())
}

/// Checks one property schema and its nested object/array members.
fn check_property(path: &str, schema: &Value, violations: &mut BTreeSet<String>) {
    let Some(schema) = schema.as_object() else {
        violations.insert(format!("property_not_object:{path}"));
        return;
    };
    if !typed(schema) {
        violations.insert(format!("property_untyped:{path}"));
    }
    if !described(schema) && !path.contains("[]") {
        violations.insert(format!("property_undescribed:{path}"));
    }
    if let Some(values) = schema.get("enum") {
        if !values.as_array().is_some_and(|values| !values.is_empty()) {
            violations.insert(format!("enum_empty:{path}"));
        }
    }
    if schema.get("type") == Some(&json!("array")) && !schema.contains_key("items") {
        violations.insert(format!("array_without_items:{path}"));
    }
    if let Some(items) = schema.get("items") {
        check_nested_object(&format!("{path}[]"), items, violations);
    }
    if schema.contains_key("properties") {
        check_nested_object(path, &Value::Object(schema.clone()), violations);
    }
}

/// Nested objects only need typed members and consistent `required`.
fn check_nested_object(path: &str, schema: &Value, violations: &mut BTreeSet<String>) {
    let Some(schema) = schema.as_object() else {
        return;
    };
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
        return;
    };
    check_required(path, schema, properties, violations);
    for (name, property) in properties {
        check_property(&format!("{path}.{name}"), property, violations);
    }
}

fn check_required(
    path: &str,
    schema: &serde_json::Map<String, Value>,
    properties: &serde_json::Map<String, Value>,
    violations: &mut BTreeSet<String>,
) {
    let Some(required) = schema.get("required") else {
        return;
    };
    let Some(required) = required.as_array() else {
        violations.insert(format!("required_not_array:{path}"));
        return;
    };
    let mut seen = BTreeSet::new();
    for entry in required {
        match entry.as_str() {
            None => {
                violations.insert(format!("required_not_string:{path}"));
            }
            Some(name) => {
                if !seen.insert(name) {
                    violations.insert(format!("required_duplicate:{path}.{name}"));
                }
                if !properties.contains_key(name) {
                    violations.insert(format!("required_not_a_property:{path}.{name}"));
                }
            }
        }
    }
}

struct Audit {
    violations: BTreeSet<String>,
    tools: usize,
    properties: usize,
    description_bytes: Vec<usize>,
    largest_descriptor: (String, usize),
}

fn audit(registry: &ToolRegistry) -> Audit {
    let mut audit = Audit {
        violations: BTreeSet::new(),
        tools: 0,
        properties: 0,
        description_bytes: Vec::new(),
        largest_descriptor: (String::new(), 0),
    };
    let mut clipped: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for key in registry.tool_names() {
        audit.tools += 1;
        let descriptor = registry.descriptor(&key).expect("registered descriptor");
        let name = descriptor.name.as_str();
        let v = &mut audit.violations;
        if name != key {
            v.insert(format!("name_differs_from_registration:{key}"));
        }
        if !provider_safe_name(name) {
            v.insert(format!("name_not_provider_safe:{name}"));
        }
        let description = descriptor.description.trim();
        audit.description_bytes.push(description.len());
        if description.split_whitespace().count() < 4 {
            v.insert(format!("description_under_four_words:{name}"));
        }
        let mut clip = SEARCH_SUMMARY_CLIP.min(description.len());
        while !description.is_char_boundary(clip) {
            clip -= 1;
        }
        clipped
            .entry(description[..clip].to_lowercase())
            .or_default()
            .push(name.to_string());
        let bytes = serde_json::to_vec(&descriptor).unwrap().len();
        if bytes > audit.largest_descriptor.1 {
            audit.largest_descriptor = (name.to_string(), bytes);
        }
        if bytes > MAX_DESCRIPTOR_BYTES {
            v.insert(format!("descriptor_over_discovery_budget:{name}"));
        }
        let schema = crate::routes::data_value_to_json(&anima_core::DataValue::Object(
            descriptor.parameters_schema.clone(),
        ));
        let Some(schema) = schema.as_object() else {
            v.insert(format!("schema_not_object:{name}"));
            continue;
        };
        if schema.get("type") != Some(&json!("object")) {
            v.insert(format!("schema_type_not_object:{name}"));
        }
        let empty = serde_json::Map::new();
        let properties = match schema.get("properties") {
            Some(Value::Object(properties)) => properties,
            None => &empty,
            Some(_) => {
                v.insert(format!("properties_not_object:{name}"));
                &empty
            }
        };
        check_required(name, schema, properties, v);
        for (property, value) in properties {
            audit.properties += 1;
            check_property(&format!("{name}.{property}"), value, &mut audit.violations);
        }
    }
    for names in clipped.into_values().filter(|names| names.len() > 1) {
        audit
            .violations
            .insert(format!("description_not_distinct:{}", names.join("+")));
    }
    audit
}

#[test]
fn tool_eval_catalog_contract() {
    let registry = ToolRegistry::new();
    let gaps = known_gaps(KNOWN_GAPS);
    let audit = audit(&registry);
    let unexpected: Vec<_> = audit
        .violations
        .iter()
        .filter(|id| !gaps.contains_key(*id))
        .collect();
    let stale: Vec<_> = gaps
        .keys()
        .filter(|id| !audit.violations.contains(*id))
        .collect();
    let mut by_invariant: BTreeMap<&str, usize> = BTreeMap::new();
    for id in &audit.violations {
        *by_invariant
            .entry(id.split(':').next().unwrap())
            .or_default() += 1;
    }
    if std::env::var("TOOL_EVAL_DUMP_CATALOG").is_ok_and(|v| v == "1") {
        // Labelling aid for the discovery data set: names and descriptions only.
        for name in registry.tool_names() {
            let d = registry.descriptor(&name).unwrap();
            println!("CATALOG\t{name}\t{}", d.description.replace('\n', " "));
        }
    }
    let mut lengths = audit.description_bytes.clone();
    lengths.sort_unstable();
    emit_report(
        "catalog",
        &json!({
            "eval": "catalog",
            "tier": "deterministic",
            "tools": audit.tools,
            "properties": audit.properties,
            "descriptionBytes": {
                "min": lengths.first(),
                "median": lengths.get(lengths.len() / 2),
                "max": lengths.last(),
            },
            "largestDescriptor": {"name": audit.largest_descriptor.0, "bytes": audit.largest_descriptor.1},
            "violations": audit.violations.len(),
            "violationsByInvariant": by_invariant,
            "knownGaps": gaps,
            "unexpectedViolations": unexpected,
            "staleKnownGaps": stale,
        }),
    );
    assert!(
        unexpected.is_empty(),
        "new catalog contract violations (fix the descriptor, or record a reviewed known gap in tool_eval/catalog_known_gaps.json): {unexpected:#?}"
    );
    assert!(
        stale.is_empty(),
        "known gaps that no longer reproduce; remove them from tool_eval/catalog_known_gaps.json: {stale:#?}"
    );
}

#[test]
fn tool_eval_catalog_contract_detects_each_invariant() {
    // The auditor itself must fail bad schemas, or a green run proves nothing.
    let mut violations = BTreeSet::new();
    let schema = json!({
        "type": "object",
        "properties": {
            "untyped": {"description": "no type"},
            "bare": {"type": "string"},
            "list": {"type": "array", "description": "no items"},
            "choice": {"enum": [], "description": "empty"},
            "nested": {"type": "object", "description": "n", "properties": {"x": {}}, "required": ["y"]}
        },
        "required": ["bare", "bare", "missing", 3]
    });
    let object = schema.as_object().unwrap();
    let properties = object["properties"].as_object().unwrap();
    check_required("t", object, properties, &mut violations);
    for (name, value) in properties {
        check_property(&format!("t.{name}"), value, &mut violations);
    }
    for expected in [
        "property_untyped:t.untyped",
        "property_undescribed:t.bare",
        "array_without_items:t.list",
        "enum_empty:t.choice",
        "required_duplicate:t.bare",
        "required_not_a_property:t.missing",
        "required_not_string:t",
        "property_untyped:t.nested.x",
        "required_not_a_property:t.nested.y",
    ] {
        assert!(
            violations.contains(expected),
            "{expected} in {violations:#?}"
        );
    }
    assert!(provider_safe_name("read_file"));
    assert!(!provider_safe_name("read.file"));
    assert!(!provider_safe_name(&"a".repeat(65)));
}
