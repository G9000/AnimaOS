#!/usr/bin/env bun
// Tier 1 (deterministic, gating) tool-call evals. No model is involved.
//   catalog    descriptor/schema contract over every native tool (Rust)
//   discovery  labelled queries through the real search_tools ranking (Rust)
//   harness    scripted-model regression cases for tool-call handling (Rust)
//   graders    the live tier's graders, aggregation and runner pure parts (node --test)
//   all        graders, then one Rust build running catalog, discovery and harness
// catalog and discovery write reports to .cache/tool-eval/<eval>.json.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const HARNESS_MINIMUMS = {
  'agent_runs::handoff_tests::': process.platform === 'win32' ? 25 : 24,
  'agent_runs::recovery::tests::recovery_requires_review_and_duplicate_requests_keep_one_successor': 1,
  'agent_runs::tool_discovery_tests::routing::': 1,
  'tools::catalog_tests::routing::': 10,
  'tools::catalog::ranking::tests::incidental_descriptions_do_not_turn_chat_controls_into_workspace_tools': 1,
  'tools::catalog::ranking::tests::saving_a_script_and_running_it_are_distinct_capabilities': 1,
  'tools::mcp_tests::tool_discovery_catalog_tests::route_matching_remote_names_': 1,
  'agent_runs::tool_scope::tests::handoff_parameters_': 1,
  'state::retired_tools::tests::retired_names_have_no_call_handler_or_discoverable_schema': 1,
  'connected_search::tests::handoff_': 4,
  'live::tests::coalescing::handoff_': 1,
};
const RUST = {
  catalog: [
    'tools::tool_eval::catalog_contract',
    'tools::tests::registry_defines_every_registered_tool_schema',
    'tools::tests::registry_encodes_parameter_constraints',
  ],
  discovery: ['tools::tool_eval::discovery'],
  harness: [
    'agent_runs::tool_call_harness_tests',
    ...Object.keys(HARNESS_MINIMUMS),
    'agent_runs::provider_request_tests::m48_provider_request_manager_first_call_captures_augmented_tools',
    'agent_runs::provider_request_tests::manager_first_request_omits_granted_shell_when_host_execution_is_disabled',
    'agent_runs::agent_files_tests::prompt_contract_tracks_identity_and_actual_tool_rounds',
    'agent_runs::self_clone_tests::self_clone_omits_main_soul_and_uses_its_own_playbook_through_the_native_tool',
    'agent_runs::tool_discovery_tests::final_answer_after_discovery_omits_unavailable_actions',
    'agent_runs::tool_discovery_tests::helper_policy_arrives_with_the_discovered_helper_schema',
    'agent_runs::tool_discovery_tests::file_output_guidance_only_accompanies_the_visible_writer',
    'agent_runs::tool_discovery_tests::owner_import_controls_are_discovered_without_a_service_specific_alias',
    'state::tests::restore_removes_only_retired_grants_and_never_substitutes_another_tool',
    'state::tests::restore_strips_removed_tools_from_managers_and_workers_without_replacing_empty_grants',
    'state::approval_state::tests::retired_approval_is_history_only_and_cannot_grant_access_after_restore',
    'agent_runs::skill_tests::owner_setup_context_researches_before_declaring_an_integration_unavailable',
    'routes::profile::tests::profile_brief_keeps_owner_fields_distinct_from_the_generator_instructions',
    // Approval gating regression cases that already exist; run here by name.
    'agent_runs::approval_tests::a_denied_class_never_runs_and_the_model_hears_why',
    'agent_runs::approval_tests::an_asked_call_waits_for_the_owner_and_runs_once_allowed',
    'agent_runs::approval_tests::read_tools_never_ask_even_when_every_class_is_denied',
    'agent_runs::approval_tests::two_calls_in_one_batch_wait_together_and_the_run_resumes_after_both',
    'agent_runs::tool_discovery_tests::tool_discovery_continues_owner_task_in_the_same_run_without_changing_grants',
    'agent_runs::tool_discovery_tests::chat_request_budget_preserves_evidence_and_discovers_an_exact_tool',
    'agent_runs::tool_discovery_tests::deferred_owner_tools_are_discoverable_and_exact_after_an_unrelated_start',
  ],
};

const target = process.argv[2] ?? 'all';
if (!['all', 'graders', ...Object.keys(RUST)].includes(target)) {
  console.error(
    `usage: run-tier1.mjs [all|graders|${Object.keys(RUST).join('|')}]`,
  );
  process.exit(2);
}

function run(command, args, env = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function graders() {
  const dir = join(ROOT, 'tools/tool-eval/test');
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.test.mjs'))
    .map((name) => join(dir, name));
  files.push(join(ROOT, 'tools/tool-eval/independent/index.test.mjs'));
  return run('node', ['--test', ...files]);
}

// The fewest tests each selection must run. Cargo on a shared target directory
// can reuse a test binary built from another checkout that lacks these tests,
// and then exits 0 having run none; that must not count as a pass.
// Check the source and routing groups separately so neither hides missing tests.
const MIN_TESTS = {
  catalog: 4,
  discovery: 5,
  harness: 5 + RUST.harness.length - 1 - Object.keys(HARNESS_MINIMUMS).length,
};
const REPORTS = {
  catalog: ['catalog'],
  discovery: ['discovery', 'everyday-discovery', 'routing'],
  harness: [],
};

function rust(names) {
  const reportDir = resolve(
    ROOT,
    process.env.TOOL_EVAL_REPORT_DIR || '.cache/tool-eval',
  );
  const reports = names
    .flatMap((name) => REPORTS[name])
    .map((name) => join(reportDir, `${name}.json`));
  for (const file of reports) rmSync(file, { force: true });
  // `--exact` is not used: module filters select every test in that module.
  const filters = names.flatMap((name) => RUST[name]);
  const result = spawnSync(
    'bun',
    [
      'tools/workspace-dev/scripts/run-rust-daemon-tests.ts',
      '--lib',
      '--',
      ...filters,
      '--nocapture',
    ],
    {
      cwd: ROOT,
      stdio: ['inherit', 'pipe', 'inherit'],
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, TOOL_EVAL_REPORT_DIR: reportDir },
    },
  );
  if (result.error) throw result.error;
  const output = result.stdout.toString();
  process.stdout.write(output);
  if (result.status !== 0) return result.status ?? 1;
  const ran = [...output.matchAll(/test result: \w+\. (\d+) passed/g)].reduce(
    (sum, match) => sum + Number(match[1]),
    0,
  );
  let needed = names.reduce((sum, name) => sum + MIN_TESTS[name], 0);
  const missing = reports.filter((file) => !existsSync(file));
  if (names.includes('harness')) {
    const passed = output
      .split(/\r?\n/)
      .filter((line) => line.endsWith(' ... ok'));
    for (const [prefix, minimum] of Object.entries(HARNESS_MINIMUMS)) {
      const count = passed.filter((line) =>
        line.includes(`test ${prefix}`),
      ).length;
      if (count < minimum) missing.push(`${prefix} (${count}/${minimum})`);
      needed += count;
    }
  }
  if (ran < needed || missing.length > 0) {
    console.error(
      `tool-eval: expected at least ${needed} tests and fresh reports; ran ${ran}, missing ${missing.join(', ') || 'none'}. ` +
        'The test binary was probably built from another checkout sharing CARGO_TARGET_DIR; touch a changed source file and rerun.',
    );
    return 1;
  }
  return 0;
}

let status;
if (target === 'graders') status = graders();
else if (target === 'all') status = graders() || rust(Object.keys(RUST));
else status = rust([target]);
process.exit(status);
