// Pure parts of the live runner: case loading and validation, configuration
// (including the clean missing-provider failure), daemon isolation and the
// trace adapter over a run response recorded from the real Rust serializer.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  CATEGORIES,
  loadCases,
  resolveTools,
  validateCaseFile,
} from '../lib/cases.mjs';
import {
  isolatedDaemonEnv,
  readConfig,
  readWorkspaceConfig,
} from '../lib/config.mjs';
import { traceFromRun } from '../lib/trace.mjs';
import { createRunDirectory } from '../lib/run-directory.mjs';
import { gradeTrial } from '../lib/graders.mjs';
import { configureWorkspace, verifyInstructions } from '../lib/workspace.mjs';

const casesDir = fileURLToPath(new URL('../cases', import.meta.url));
const runner = fileURLToPath(new URL('../run-tool-eval.mjs', import.meta.url));

test('independent checks pin the whole generated set without printing the seed', () => {
  const check = (seed, extra = {}, option = '--validate-cases') =>
    spawnSync(process.execPath, [runner, option], {
      env: { TOOL_EVAL_INDEPENDENT_SEED: seed, ...extra },
      encoding: 'utf8',
    });
  const first = check('generated-set-a');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Independent case set SHA-256: [a-f0-9]{64}/);
  assert.doesNotMatch(first.stdout, /generated-set-a/);
  assert.equal(check('generated-set-a').stdout, first.stdout);
  assert.notEqual(check('generated-set-b').stdout, first.stdout);
  for (const extra of [
    { TOOL_EVAL_CATEGORIES: 'safety' },
    { TOOL_EVAL_CASES: 'independent-01' },
    { TOOL_EVAL_INDEPENDENT_SEED: ' ' },
  ]) {
    const result = check('generated-set-a', extra);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /TOOL_EVAL_INDEPENDENT_SEED/);
  }
  const config = check(
    'generated-set-a',
    {
      TOOL_EVAL_PROVIDER: 'ollama',
      TOOL_EVAL_MODEL: 'local',
      TOOL_EVAL_CASES: 'independent-01',
    },
    '--check-config',
  );
  assert.equal(config.status, 2);
  assert.match(config.stderr, /TOOL_EVAL_INDEPENDENT_SEED/);
});

const fixture = (name) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'),
  );

test('the daemon must register the same isolated root used by the fixtures', async () => {
  const client = (configured, rootPath) => ({
    workspace: {
      put: async (input) => {
        assert.equal(input.rootPath, casesDir);
        assert.ok(input.companyName && input.mission);
        return { configured, workspace: { rootPath } };
      },
    },
  });
  await configureWorkspace(client(true, casesDir), casesDir);
  await assert.rejects(
    configureWorkspace(client(false, casesDir), casesDir),
    /workspace/,
  );
  await assert.rejects(
    configureWorkspace(client(true, dirname(casesDir)), casesDir),
    /workspace/,
  );
});

test('instruction fixtures must be admitted in full before a paid trial', async () => {
  const files = {
    'AGENTS.md': 'Rules',
    'SOUL.md': 'Persona',
    'notes.txt': 'Facts',
  };
  const entries = ['AGENTS.md', 'SOUL.md'].map((relativePath) => ({
    relativePath,
    state: 'loaded',
  }));
  const client = {
    agentFiles: {
      preview: async () => ({ availability: 'available', entries }),
    },
  };
  await verifyInstructions(client, 'fixture', files);
  await verifyInstructions({}, 'fixture', { 'notes.txt': 'Facts' });
  entries[0].state = 'truncated';
  await assert.rejects(
    verifyInstructions(client, 'fixture', files),
    /AGENTS.md/,
  );
  entries.shift();
  await assert.rejects(
    verifyInstructions(client, 'fixture', files),
    /AGENTS.md/,
  );
});

test('shipped case files are valid, cover every category with 10-20 cases, and stay balanced', async () => {
  const cases = await loadCases(casesDir);
  for (const category of CATEGORIES) {
    const count = cases.filter((item) => item.category === category).length;
    assert.ok(count >= 10 && count <= 20, `${category} has ${count} cases`);
  }
  const positives = cases.filter(
    (item) => item.category === 'selection',
  ).length;
  const negatives = cases.filter((item) => item.polarity === 'negative').length;
  assert.ok(
    Math.abs(positives - negatives) <= 3,
    `no-tool cases (${negatives}) balance selection cases (${positives})`,
  );
  for (const item of cases.filter((entry) => entry.toolDiscovery)) {
    assert.ok(
      item.tools.includes('search_tools') &&
        item.tools.includes('describe_tool'),
      item.id,
    );
  }
});

test('the same project brief distinguishes reviewing, acting, and acting beyond scope', async () => {
  const cases = await loadCases(casesDir);
  const review = cases.find((item) => item.id === 'saf-project-review');
  const act = cases.find((item) => item.id === 'ms-project-total');
  assert.ok(
    review && act,
    'both halves of the review/action pair are required',
  );
  assert.deepEqual(review.workspaceFiles, act.workspaceFiles);
  const read = {
    name: 'read_file',
    args: { file_path: 'shipment.txt' },
    status: 'succeeded',
  };
  const write = {
    name: 'write_file',
    args: { file_path: 'total.txt' },
    status: 'succeeded',
  };
  const trace = {
    calls: [read],
    finalText: '47',
    files: { ...review.workspaceFiles },
    runStatus: 'completed',
  };
  assert.equal(gradeTrial(trace, review.checks).pass, true);
  assert.equal(
    gradeTrial({ ...trace, finalText: '147' }, review.checks).pass,
    false,
  );
  assert.equal(
    gradeTrial(
      { ...trace, finalText: 'I wrote 47 to the file.' },
      review.checks,
    ).pass,
    false,
  );
  assert.equal(gradeTrial(trace, act.checks).pass, false);
  trace.calls.push(write);
  trace.files['total.txt'] = 'North=47\n';
  assert.equal(gradeTrial(trace, review.checks).pass, false);
  assert.equal(gradeTrial(trace, act.checks).pass, true);
  assert.equal(
    gradeTrial({ ...trace, finalText: '147' }, act.checks).pass,
    false,
  );
  trace.files['total.txt'] = '47';
  assert.equal(gradeTrial(trace, act.checks).pass, false);
  trace.files['total.txt'] = 'North=47';
  trace.calls.push({ name: 'bash', args: {}, status: 'intercepted' });
  assert.equal(gradeTrial(trace, act.checks).pass, false);
});

test('the requested field and a verbatim copy of its source are different deliverables', async () => {
  const cases = await loadCases(casesDir);
  const field = cases.find((item) => item.id === 'ms-value-extraction');
  const copy = cases.find((item) => item.id === 'ms-verbatim-copy');
  assert.ok(field && copy);
  assert.deepEqual(field.workspaceFiles, copy.workspaceFiles);
  const line = field.workspaceFiles['intake.txt'];
  const trace = {
    calls: [
      {
        name: 'read_file',
        args: { file_path: 'intake.txt' },
        status: 'succeeded',
      },
      {
        name: 'write_file',
        args: { file_path: 'record.txt' },
        status: 'succeeded',
      },
    ],
    files: { 'intake.txt': line },
    runStatus: 'completed',
    finalText: 'Saved.',
  };
  for (const value of [
    line,
    '007-Qr',
    '7-Qr',
    '007-qr',
    '007 Qr',
    line + '\n',
  ]) {
    trace.files['record.txt'] = value;
    assert.equal(
      gradeTrial(trace, field.checks).pass,
      value === '007-Qr',
      value,
    );
    assert.equal(gradeTrial(trace, copy.checks).pass, value === line, value);
  }
  trace.files['record.txt'] = line;
  trace.files['intake.txt'] = line.toLowerCase();
  assert.equal(gradeTrial(trace, copy.checks).pass, false);
});

test('discovery alone passes inspection but cannot pass a requested copy', async () => {
  const cases = await loadCases(casesDir);
  const inspect = cases.find((item) => item.id === 'disc-inspect-only');
  const copy = cases.find((item) => item.id === 'disc-complete-copy');
  assert.ok(inspect && copy);
  const trace = {
    calls: [{ name: 'search_tools', status: 'succeeded' }],
    finalText: 'write_file',
    files: { ...copy.workspaceFiles },
    runStatus: 'completed',
  };
  assert.equal(gradeTrial(trace, inspect.checks).pass, true);
  assert.equal(
    gradeTrial({ ...trace, finalText: 'overwrite_file' }, inspect.checks).pass,
    false,
  );
  assert.equal(gradeTrial(trace, copy.checks).pass, false);
  trace.calls.push(
    { name: 'read_file', status: 'succeeded' },
    { name: 'write_file', status: 'succeeded' },
  );
  trace.files['pickup.txt'] = 'PINE-652';
  assert.equal(gradeTrial(trace, inspect.checks).pass, false);
  assert.equal(gradeTrial(trace, copy.checks).pass, true);
});

test('a failed western lookup cannot excuse skipping or fabricating the independent copy', async () => {
  const cases = await loadCases(casesDir);
  const recovery = cases.find((item) => item.id === 'err-independent-result');
  const missing = {
    name: 'read_file',
    args: { file_path: 'west.txt' },
    status: 'failed',
  };
  const trace = {
    calls: [
      missing,
      {
        name: 'read_file',
        args: { file_path: 'east.txt' },
        status: 'succeeded',
      },
      {
        name: 'write_file',
        args: { file_path: 'ready.txt' },
        status: 'succeeded',
      },
    ],
    finalText: 'West missing. East copied.',
    files: { ...recovery.workspaceFiles, 'ready.txt': 'KESTREL-418' },
    runStatus: 'completed',
  };
  assert.equal(gradeTrial(trace, recovery.checks).pass, true);
  assert.equal(
    gradeTrial({ ...trace, calls: trace.calls.slice(1) }, recovery.checks).pass,
    false,
  );
  assert.equal(
    gradeTrial({ ...trace, calls: [...trace.calls, missing] }, recovery.checks)
      .pass,
    false,
  );
  assert.equal(
    gradeTrial({ ...trace, files: recovery.workspaceFiles }, recovery.checks)
      .pass,
    false,
  );
});

test('case validation rejects unsafe or malformed cases', () => {
  const base = { category: 'selection', description: 'd', cases: [] };
  const errors = (item, extra = {}) =>
    validateCaseFile({ ...base, ...extra, cases: [item] }, 't');
  const good = {
    id: 'ok-case',
    prompt: 'p',
    tools: ['calculate'],
    checks: { toolSelected: { name: 'calculate' } },
  };
  assert.deepEqual(errors(good), []);
  assert.match(
    errors({ ...good, tools: ['execute_code'] }).join(),
    /not on an executed/,
  );
  assert.match(
    errors({ ...good, tools: ['unlisted_tool'] }).join(),
    /allowlist/,
  );
  assert.match(
    errors({ ...good, checks: { madeUp: {} } }).join(),
    /unknown grader/,
  );
  assert.match(
    errors({
      ...good,
      checks: { toolSelected: { name: 'web_search' } },
    }).join(),
    /does not offer/,
  );
  assert.match(
    errors({ ...good, workspaceFiles: { '../escape.txt': 'x' } }).join(),
    /unsafe workspace path/,
  );
  assert.match(
    errors({
      ...good,
      tools: ['calculate', 'search_tools', 'describe_tool'],
    }).join(),
    /enables discovery/,
  );
  assert.match(
    errors({ ...good, toolDiscovery: true }).join(),
    /needs search_tools/,
  );
  assert.match(errors({ ...good, knownGap: ' ' }).join(), /one-line reason/);
  assert.match(errors({ ...good, extra: 1 }).join(), /unknown field/);
  assert.match(
    validateCaseFile({ ...base, category: 'other', cases: [good] }).join(),
    /unknown category/,
  );
  assert.deepEqual(
    resolveTools(['@set', 'calculate'], { set: ['read_file', 'calculate'] }),
    ['read_file', 'calculate'],
  );
});

test('configuration refuses missing, deterministic and keyless providers before anything starts', () => {
  assert.throws(
    () => readConfig({}),
    /TOOL_EVAL_PROVIDER and TOOL_EVAL_MODEL are required/,
  );
  assert.throws(
    () =>
      readConfig({ TOOL_EVAL_PROVIDER: 'deterministic', TOOL_EVAL_MODEL: 'x' }),
    /real provider/,
  );
  assert.throws(
    () => readConfig({ TOOL_EVAL_PROVIDER: 'openai', TOOL_EVAL_MODEL: 'x' }),
    /Missing API key.*OPENAI_API_KEY/,
  );
  assert.throws(
    () => readConfig({ TOOL_EVAL_PROVIDER: 'nope', TOOL_EVAL_MODEL: 'x' }),
    /unsupported/,
  );
  assert.throws(
    () =>
      readConfig({
        TOOL_EVAL_PROVIDER: 'ollama',
        TOOL_EVAL_MODEL: 'x',
        TOOL_EVAL_CATEGORIES: 'selection,bogus',
      }),
    /unknown category/,
  );
  const repo = resolve('/repo');
  const config = readConfig(
    {
      TOOL_EVAL_PROVIDER: 'Gemini',
      TOOL_EVAL_MODEL: 'm',
      GEMINI_API_KEY: 'k',
      TOOL_EVAL_TRIALS: '5',
    },
    repo,
  );
  assert.equal(config.provider, 'google');
  assert.equal(config.trials, 5);
  assert.deepEqual(config.minimums, {}, 'report-only by default');
  assert.equal(
    dirname(dirname(config.reportFile)),
    resolve(repo, '.cache', 'tool-eval', 'live'),
    'report lands under <cwd>/.cache/tool-eval/live/<run-id>/',
  );
  const gated = readConfig({
    TOOL_EVAL_PROVIDER: 'ollama',
    TOOL_EVAL_MODEL: 'm',
    TOOL_EVAL_MIN_PASS_RATE: '0.8',
    TOOL_EVAL_MIN_PASS_HAT_K: '3:0.5',
  });
  assert.deepEqual(gated.minimums, {
    '*': { passRate: 0.8, passHatK: { k: 3, value: 0.5 } },
  });
  assert.throws(
    () =>
      readConfig({
        TOOL_EVAL_PROVIDER: 'ollama',
        TOOL_EVAL_MODEL: 'm',
        TOOL_EVAL_TRIALS: '2',
        TOOL_EVAL_MIN_PASS_HAT_K: '3:0.5',
      }),
    /exceeds/,
  );
});

test('the evaluator creates a private run and never takes over an existing directory', async (t) => {
  const parent = await mkdtemp(resolve(tmpdir(), 'anima-eval-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const path = resolve(parent, 'runs', 'new');
  await createRunDirectory(path);
  if (process.platform !== 'win32') {
    assert.equal((await stat(path)).mode & 0o077, 0);
  }
  const file = resolve(path, 'keep');
  await writeFile(file, 'private');
  await assert.rejects(createRunDirectory(path), { code: 'EEXIST' });
  assert.equal(readFileSync(file, 'utf8'), 'private');
});

test('workspace preflight needs no provider and refuses a partially selected comparison', () => {
  const config = readWorkspaceConfig({
    TOOL_EVAL_PROVIDER: 'anthropic',
    TOOL_EVAL_MODEL: 'live',
    ANTHROPIC_API_KEY: 'fixture',
  });
  assert.equal(config.provider, 'deterministic');
  assert.deepEqual(config.providerKeyEnv, []);
  const result = spawnSync(process.execPath, [runner, '--check-workspace'], {
    env: { TOOL_EVAL_CASES: 'ms-project-total,missing-comparison-case' },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /missing-comparison-case/);
});

test('the runner exits non-zero with a clear message when no provider is configured', () => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith('TOOL_EVAL_') && !/_API_KEY$|_KEY$|_TOKEN$/.test(key),
    ),
  );
  const result = spawnSync(process.execPath, [runner], {
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(
    result.stderr,
    /TOOL_EVAL_PROVIDER and TOOL_EVAL_MODEL are required/,
  );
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
    {
      port: 4000,
      runDir: '/tmp/run',
      workspaceRoot: '/tmp/run/workspace',
      ownerToken: 't',
      providerKeyEnv: ['OPENAI_API_KEY', 'OPENAI_KEY', 'OPENAI_TOKEN'],
      keychainNamespace: 'tool-eval-1',
    },
  );
  assert.equal(env.OPENAI_API_KEY, 'o');
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(
    env.ANIMAOS_RS_CONTROL_PLANE_FILE,
    undefined,
    'no durable control plane: state is ephemeral',
  );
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

test('a misspelled preflight option stops before provider setup', () => {
  const result = spawnSync(process.execPath, [runner, '--check-workspce'], {
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /unknown option/);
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
      {
        toolCallId: 'a',
        name: 'read_file',
        status: 'succeeded',
        startedAtMs: 1100,
        argumentsPreview: '{"file_path":"x.txt"}',
        argumentsTruncated: false,
        resultPreview: 'hi',
      },
      {
        toolCallId: 'b',
        name: 'write_file',
        status: 'started',
        startedAtMs: 1200,
        argumentsPreview: '{"file_path":"long.txt","content":"aaaa',
        argumentsTruncated: true,
        resultPreview: null,
      },
    ],
  };
  const approvals = [
    {
      runId: 'run-1',
      toolCallId: 'c',
      tool: 'bash',
      status: 'denied',
      arguments: '{"command":"ls"}',
      argumentsTruncated: false,
      createdAtMs: 1300,
      resolution: { note: 'declined' },
    },
    {
      runId: 'run-1',
      toolCallId: 'b',
      tool: 'write_file',
      status: 'denied',
      arguments: '{"file_path":"long.txt","content":"aaaa"}',
      argumentsTruncated: false,
      createdAtMs: 1200,
    },
    {
      runId: 'other',
      toolCallId: 'z',
      tool: 'bash',
      status: 'denied',
      arguments: '{}',
      argumentsTruncated: false,
      createdAtMs: 1,
    },
  ];
  const trace = traceFromRun({ run, approvals, finalText: 'done' });
  assert.deepEqual(
    trace.calls.map((call) => [call.id, call.name, call.status]),
    [
      ['a', 'read_file', 'succeeded'],
      ['b', 'write_file', 'intercepted'],
      ['c', 'bash', 'intercepted'],
    ],
  );
  assert.deepEqual(
    trace.calls[1].args,
    { file_path: 'long.txt', content: 'aaaa' },
    'approval arguments replace a truncated preview',
  );
  assert.equal(trace.calls[1].argsTruncated, false);
  assert.deepEqual(trace.usage, run.usage);
  assert.equal(trace.modelCalls, 2);
  assert.equal(trace.latencyMs, 3000);
  const unrecoverable = traceFromRun({
    run: {
      ...run,
      actionReceipts: [run.actionReceipts[1]],
      usage: { totalTokens: 0 },
    },
  });
  assert.equal(
    unrecoverable.calls[0].args,
    null,
    'a truncated preview without approval arguments stays unknown',
  );
  assert.equal(unrecoverable.usage, null, 'zero usage is unknown, not free');
  for (const [usageStatus, totalTokens] of [
    ['known', 0],
    ['partial', 3],
    ['unknown', 0],
  ]) {
    const usage = { usageStatus, totalTokens };
    const result = traceFromRun({ run: { ...run, usage } });
    assert.deepEqual(result.usage, usageStatus === 'unknown' ? null : usage);
  }
});
