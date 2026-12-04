#!/usr/bin/env bun
// Tier 1 (deterministic, gating) tool-call evals. No model is involved.
//   catalog    descriptor/schema contract over every native tool (Rust)
//   discovery  labelled queries through the real search_tools ranking (Rust)
//   harness    scripted-model regression cases for tool-call handling (Rust)
//   graders    the live tier's graders, aggregation and runner pure parts (node --test)
//   all        graders, then one Rust build running catalog, discovery and harness
// Rust reports are written to .cache/tool-eval/<eval>.json.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const RUST = {
  catalog: ['tools::tool_eval::catalog_contract'],
  discovery: ['tools::tool_eval::discovery'],
  harness: [
    'agent_runs::tool_call_harness_tests',
    // Approval gating regression cases that already exist; run here by name.
    'agent_runs::approval_tests::a_denied_class_never_runs_and_the_model_hears_why',
    'agent_runs::approval_tests::an_asked_call_waits_for_the_owner_and_runs_once_allowed',
    'agent_runs::approval_tests::read_tools_never_ask_even_when_every_class_is_denied',
    'agent_runs::approval_tests::two_calls_in_one_batch_wait_together_and_the_run_resumes_after_both',
    'agent_runs::tool_discovery_tests::tool_discovery_continues_owner_task_in_the_same_run_without_changing_grants',
  ],
};

const target = process.argv[2] ?? 'all';
if (!['all', 'graders', ...Object.keys(RUST)].includes(target)) {
  console.error(`usage: run-tier1.mjs [all|graders|${Object.keys(RUST).join('|')}]`);
  process.exit(2);
}

function run(command, args, env = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function graders() {
  const dir = join(ROOT, 'tools/tool-eval/test');
  const files = readdirSync(dir).filter((name) => name.endsWith('.test.mjs')).map((name) => join(dir, name));
  return run('node', ['--test', ...files]);
}

function rust(filters) {
  // `--exact` is not used: module filters select every test in that module.
  return run('bun', ['tools/workspace-dev/scripts/run-rust-daemon-tests.ts', '--lib', '--', ...filters, '--nocapture'], {
    TOOL_EVAL_REPORT_DIR: process.env.TOOL_EVAL_REPORT_DIR || '.cache/tool-eval',
  });
}

let status;
if (target === 'graders') status = graders();
else if (target === 'all') status = graders() || rust(Object.values(RUST).flat());
else status = rust(RUST[target]);
process.exit(status);
