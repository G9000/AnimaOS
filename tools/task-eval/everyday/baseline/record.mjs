import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const version = (program, ...args) => execFileSync(program, args, { cwd: root, encoding: 'utf8' }).trim();
const protocol = load('protocol.json');
const { fixture, discovery, regressionLimits: limits } = protocol;
const cases = load('../manifest.json').cases.map(c => c.id).sort();
assert.equal(cases.length, fixture.tasks);
assert.deepEqual(Object.keys(load('discovery.json')).sort(), cases);

const output = join(root, 'test-output');
mkdirSync(output, { recursive: true });
const dir = mkdtempSync(join(output, 'everyday-'));
const args = [
  'tools/workspace-dev/scripts/run-task.ts', '--cwd', '.', '--rust-cache', 'validation', '--',
  'bun', 'tools/workspace-dev/scripts/run-rust-daemon-tests.ts', '--lib', '--',
  '--include-ignored', '--nocapture', '--test-threads=1',
  'task_regressions::tests::baseline::', 'tools::tool_eval::discovery::everyday::',
  'agent_runs::readiness_tests::everyday_grant_replay',
];
const env = { ...process.env, TOOL_EVAL_REPORT_DIR: dir };
delete env.ANIMA_EVERYDAY_RELEASE;
const run = spawnSync('bun', args, { cwd: root, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
if (run.error) throw run.error;
if (run.status !== 0 || !/test result: ok\. 4 passed; 0 failed;/.test(run.stdout)) {
  console.error(run.stderr.slice(-1500));
  throw new Error('Expected all four offline checks. No task report published.');
}

function readRecord(marker) {
  const matches = run.stdout.split(/\r?\n/).filter(line => line.includes(marker));
  assert.equal(matches.length, 1, marker);
  return JSON.parse(matches[0].split(marker)[1]);
}

const tasks = readRecord('ANIMA_TASK_BASELINE=');
const trace = readRecord('ANI52_TRACE=');
const ranking = JSON.parse(readFileSync(join(dir, 'everyday-discovery.json'), 'utf8'));
assert.equal(tasks.evidenceScope, 'runtimePlumbing');
assert.equal(tasks.usageKind, 'synthetic');
assert.deepEqual(tasks.models.map(m => m.servedModel), fixture.models);
assert.equal(ranking.suiteDigest, protocol.developmentDigest);
assert.equal(ranking.plannedPerRepetition, discovery.queries);
for (const key of ['repetitions', 'passRankAtMost', 'maxResults']) {
  assert.equal(ranking[key], discovery[key], key);
}
assert.deepEqual(ranking.baseline, ranking.candidate);
assert.ok(tasks.failedTrace.events.length > 0);
assert.deepEqual(trace.runs.map(r => r.variant), ['full', 'restricted', 'revoked', 'custom_identity']);

const flags = [];
for (const model of tasks.models) {
  const { shared, maxTokens, maxToolIterations } = model.budget;
  const n = fixture.repetitionsPerSide;
  assert.equal(model.suiteDigest, protocol.developmentDigest);
  assert.equal(model.provider, fixture.provider);
  assert.equal(model.toolPolicy, fixture.toolPolicy);
  assert.equal(model.repetitions, n);
  assert.equal(model.completedTrials, 2 * cases.length * n);
  assert.equal(model.plannedTrials, model.completedTrials);
  assert.ok(model.usageComplete && model.sameCounts);
  assert.equal(maxTokens, fixture.maxTokens);
  assert.equal(maxToolIterations, fixture.maxToolIterations);
  for (const [key, value] of Object.entries(fixture.sharedPerModel)) {
    const snake = key.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase());
    assert.equal(shared[key] ?? shared.budget[snake], value, key);
  }
  for (const side of [model.baseline, model.candidate]) {
    assert.deepEqual(Object.keys(side.tasks).sort(), cases);
    for (const row of Object.values(side.tasks)) {
      assert.equal(row.trials, n);
      for (const count of [row.tasksCompleted, row.exactReplies]) {
        assert.ok(Number.isInteger(count) && count >= row.correct && count <= n);
      }
      assert.equal(row.priceUsd, null);
    }
  }
  for (const id of cases) {
    const a = model.baseline.tasks[id];
    const b = model.candidate.tasks[id];
    if (b.elapsedMs > a.elapsedMs * (1 + limits.maxElapsedIncreaseFraction)
        && b.elapsedMs - a.elapsedMs > limits.elapsedNoiseFloorMsPerTrial * n) {
      flags.push({ model: model.servedModel, id, metric: 'elapsedMs' });
    }
  }
}

const report = {
  schemaVersion: 1,
  command: 'bun tools/task-eval/everyday/baseline/record.mjs',
  environment: {
    observedAt: new Date().toISOString(), os: process.platform, arch: process.arch,
    sourceCommit: version('git', 'rev-parse', 'HEAD'),
    sourceTree: version('git', 'rev-parse', 'HEAD^{tree}'),
    rust: version('rustc', '--version'), bun: version('bun', '--version'),
    testThreads: 1, harnessDigest: tasks.controlDigest,
    discoveryLabelsDigest: digest(load('discovery.json')),
  },
  protocol, flags,
  liveProvider: null,
  ...tasks,
};
for (const [name, value] of [['tasks', report], ['trace', trace]]) {
  writeFileSync(join(dir, name + '.json'), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
}
console.log('Verified offline results in', dir);
