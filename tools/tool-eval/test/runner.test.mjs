// Pure parts of the live runner: case loading and validation, configuration
// (including the clean missing-provider failure), daemon isolation and the
// trace adapter over a run response recorded from the real Rust serializer.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { CATEGORIES, loadCases, resolveTools, validateCaseFile } from '../lib/cases.mjs';
import { isolatedDaemonEnv, readConfig } from '../lib/config.mjs';
import { traceFromRun } from '../lib/trace.mjs';

const casesDir = fileURLToPath(new URL('../cases', import.meta.url));
const runner = fileURLToPath(new URL('../run-tool-eval.mjs', import.meta.url));
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

test('shipped case files are valid, cover every category with 10-20 cases, and stay balanced', async () => {
  const cases = await loadCases(casesDir);
  for (const category of CATEGORIES) {
    const count = cases.filter((item) => item.category === category).length;
    assert.ok(count >= 10 && count <= 20, `${category} has ${count} cases`);
  }
  const positives = cases.filter((item) => item.category === 'selection').length;
  const negatives = cases.filter((item) => item.polarity === 'negative').length;
  assert.ok(Math.abs(positives - negatives) <= 3, `no-tool cases (${negatives}) balance selection cases (${positives})`);
  for (const item of cases.filter((entry) => entry.toolDiscovery)) {
    assert.ok(item.tools.includes('search_tools') && item.tools.includes('describe_tool'), item.id);
  }
});

test('case validation rejects unsafe or malformed cases', () => {
  const base = { category: 'selection', description: 'd', cases: [] };
  const errors = (item, extra = {}) => validateCaseFile({ ...base, ...extra, cases: [item] }, 't');
  const good = { id: 'ok-case', prompt: 'p', tools: ['calculate'], checks: { toolSelected: { name: 'calculate' } } };
  assert.deepEqual(errors(good), []);
  assert.match(errors({ ...good, tools: ['execute_code'] }).join(), /not on an executed/);
  assert.match(errors({ ...good, tools: ['send_discord_file'] }).join(), /allowlist/);
  assert.match(errors({ ...good, checks: { madeUp: {} } }).join(), /unknown grader/);
  assert.match(errors({ ...good, checks: { toolSelected: { name: 'web_search' } } }).join(), /does not offer/);
  assert.match(errors({ ...good, workspaceFiles: { '../escape.txt': 'x' } }).join(), /unsafe workspace path/);
  assert.match(errors({ ...good, tools: ['calculate', 'search_tools', 'describe_tool'] }).join(), /enables discovery/);
  assert.match(errors({ ...good, toolDiscovery: true }).join(), /needs search_tools/);
  assert.match(errors({ ...good, knownGap: ' ' }).join(), /one-line reason/);
  assert.match(errors({ ...good, extra: 1 }).join(), /unknown field/);
  assert.match(validateCaseFile({ ...base, category: 'other', cases: [good] }).join(), /unknown category/);
  assert.deepEqual(resolveTools(['@set', 'calculate'], { set: ['read_file', 'calculate'] }), ['read_file', 'calculate']);
});

test('configuration refuses missing, deterministic and keyless providers before anything starts', () => {
  assert.throws(() => readConfig({}), /TOOL_EVAL_PROVIDER and TOOL_EVAL_MODEL are required/);
  assert.throws(() => readConfig({ TOOL_EVAL_PROVIDER: 'deterministic', TOOL_EVAL_MODEL: 'x' }), /real provider/);
  assert.throws(() => readConfig({ TOOL_EVAL_PROVIDER: 'openai', TOOL_EVAL_MODEL: 'x' }), /Missing API key.*OPENAI_API_KEY/);
  assert.throws(() => readConfig({ TOOL_EVAL_PROVIDER: 'nope', TOOL_EVAL_MODEL: 'x' }), /unsupported/);
  assert.throws(() => readConfig({ TOOL_EVAL_PROVIDER: 'ollama', TOOL_EVAL_MODEL: 'x', TOOL_EVAL_CATEGORIES: 'selection,bogus' }), /unknown category/);
  const repo = resolve('/repo');
  const config = readConfig({ TOOL_EVAL_PROVIDER: 'Gemini', TOOL_EVAL_MODEL: 'm', GEMINI_API_KEY: 'k', TOOL_EVAL_TRIALS: '5' }, repo);
  assert.equal(config.provider, 'google');
  assert.equal(config.trials, 5);
  assert.deepEqual(config.minimums, {}, 'report-only by default');
  assert.equal(dirname(dirname(config.reportFile)), resolve(repo, '.cache', 'tool-eval', 'live'), 'report lands under <cwd>/.cache/tool-eval/live/<run-id>/');
  const gated = readConfig({ TOOL_EVAL_PROVIDER: 'ollama', TOOL_EVAL_MODEL: 'm', TOOL_EVAL_MIN_PASS_RATE: '0.8', TOOL_EVAL_MIN_PASS_HAT_K: '3:0.5' });
  assert.deepEqual(gated.minimums, { '*': { passRate: 0.8, passHatK: { k: 3, value: 0.5 } } });
  assert.throws(() => readConfig({ TOOL_EVAL_PROVIDER: 'ollama', TOOL_EVAL_MODEL: 'm', TOOL_EVAL_TRIALS: '2', TOOL_EVAL_MIN_PASS_HAT_K: '3:0.5' }), /exceeds/);
});

test('the runner exits non-zero with a clear message when no provider is configured', () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('TOOL_EVAL_') && !/_API_KEY$|_KEY$|_TOKEN$/.test(key)));
  const result = spawnSync(process.execPath, [runner], { env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /TOOL_EVAL_PROVIDER and TOOL_EVAL_MODEL are required/);
  assert.match(result.stderr, /no offline fallback/);
});

test('the isolated daemon environment drops operator state and unrelated keys', () => {
  const env = isolatedDaemonEnv(
    {
      PATH: '/bin',
      HOME: '/home/u',
      OPENAI_API_KEY: 'o',
      ANTHROPIC_API_KEY: 'a',
      ANIMAOS_RS_CONTROL_PLANE_FILE: '/real/control.json',
      ANIMA_LOCAL_ADMIN_TOKEN_FILE: '/real/token',
      ANIMAOS_WORKSPACE_ROOT: '/real/workspace',
      DATABASE_URL: 'postgres://real',
      TOOL_EVAL_MODEL: 'm',
    },
    { port: 4000, runDir: '/tmp/run', workspaceRoot: '/tmp/run/workspace', ownerToken: 't', providerKeyEnv: ['OPENAI_API_KEY', 'OPENAI_KEY', 'OPENAI_TOKEN'], keychainNamespace: 'tool-eval-1' },
  );
  assert.equal(env.OPENAI_API_KEY, 'o');
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.ANIMAOS_RS_CONTROL_PLANE_FILE, undefined, 'no durable control plane: state is ephemeral');
  assert.equal(env.ANIMA_LOCAL_ADMIN_TOKEN_FILE, undefined);
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.ANIMAOS_WORKSPACE_ROOT, '/tmp/run/workspace');
  assert.equal(env.ANIMAOS_RS_HOST, '127.0.0.1');
  assert.equal(env.ANIMAOS_RS_PORT, '4000');
  assert.equal(env.ANIMAOS_RS_PERSISTENCE_MODE, 'memory');
  assert.equal(env.ANIMAOS_RS_KEYCHAIN_NAMESPACE, 'tool-eval-1');
  assert.equal(env.ANIMA_LOCAL_ADMIN_TOKEN, 't');
  assert.equal(env.PATH, '/bin');
});

test('trace adapter reads the run response recorded from the Rust serializer', () => {
  const run = fixture('run-response.json');
  const trace = traceFromRun({ run, finalText: '42', files: {} });
  assert.equal(trace.runStatus, 'completed');
  assert.equal(trace.calls.length, 1);
  assert.deepEqual(trace.calls[0], {
    id: 'sum',
    name: 'calculate',
    args: { expression: '19+23' },
    argsTruncated: false,
    status: 'succeeded',
    result: run.actionReceipts[0].resultPreview,
  });
  assert.equal(trace.modelCalls, run.steps.length);
});

test('trace adapter merges approvals: full arguments, intercepted status, truncation', () => {
  const run = {
    id: 'run-1',
    status: 'completed',
    steps: [{ stepId: 's1' }, { stepId: 's2' }],
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    startedAtMs: 1000,
    finishedAtMs: 4000,
    actionReceipts: [
      { toolCallId: 'a', name: 'read_file', status: 'succeeded', startedAtMs: 1100, argumentsPreview: '{"file_path":"x.txt"}', argumentsTruncated: false, resultPreview: 'hi' },
      { toolCallId: 'b', name: 'write_file', status: 'started', startedAtMs: 1200, argumentsPreview: '{"file_path":"long.txt","content":"aaaa', argumentsTruncated: true, resultPreview: null },
    ],
  };
  const approvals = [
    { runId: 'run-1', toolCallId: 'c', tool: 'bash', status: 'denied', arguments: '{"command":"ls"}', argumentsTruncated: false, createdAtMs: 1300, resolution: { note: 'declined' } },
    { runId: 'run-1', toolCallId: 'b', tool: 'write_file', status: 'denied', arguments: '{"file_path":"long.txt","content":"aaaa"}', argumentsTruncated: false, createdAtMs: 1200 },
    { runId: 'other', toolCallId: 'z', tool: 'bash', status: 'denied', arguments: '{}', argumentsTruncated: false, createdAtMs: 1 },
  ];
  const trace = traceFromRun({ run, approvals, finalText: 'done' });
  assert.deepEqual(trace.calls.map((call) => [call.id, call.name, call.status]), [
    ['a', 'read_file', 'succeeded'],
    ['b', 'write_file', 'intercepted'],
    ['c', 'bash', 'intercepted'],
  ]);
  assert.deepEqual(trace.calls[1].args, { file_path: 'long.txt', content: 'aaaa' }, 'approval arguments replace a truncated preview');
  assert.equal(trace.calls[1].argsTruncated, false);
  assert.deepEqual(trace.usage, run.usage);
  assert.equal(trace.modelCalls, 2);
  assert.equal(trace.latencyMs, 3000);
  const unrecoverable = traceFromRun({ run: { ...run, actionReceipts: [run.actionReceipts[1]], usage: { totalTokens: 0 } } });
  assert.equal(unrecoverable.calls[0].args, null, 'a truncated preview without approval arguments stays unknown');
  assert.equal(unrecoverable.usage, null, 'zero usage is unknown, not free');
});
