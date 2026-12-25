import assert from 'node:assert/strict';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { Scenario } from './cases';
import { digest } from './install';
import { allowedTools, balance, HAIKU, reserve, type Sampling } from './live';

const { regressionLimits: limits } = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      '../../../../../tools/task-eval/everyday/baseline/protocol.json',
    ),
    'utf8',
  ),
);

type Build = Record<string, unknown>;
type Sample = {
  id: string;
  provider: 'anthropic';
  terminal: 'completed';
  passed: true;
  exactReply: true;
  fileChecks: Record<string, boolean>;
  usage: { input: number; output: number };
  elapsedMs: number;
  modelRequests: number;
};
type Snapshot = {
  protocol: ReturnType<typeof protocol>;
  build: Build;
  tasks: Sample[];
  ledger: string;
};

export function usagePlan(env: NodeJS.ProcessEnv) {
  const capture = env.ANIMA_PILOT_CAPTURE;
  const path = env.ANIMA_PILOT_BASELINE;
  const hash = env.ANIMA_PILOT_BASELINE_SHA256;
  if (capture) {
    assert.ok(!path && !hash, 'Choose either capture or comparison');
    assert.ok(
      isAbsolute(capture) && !existsSync(capture),
      'Capture needs a new absolute path',
    );
    assert.notEqual(
      resolve(capture).toLowerCase(),
      resolve(env.ANIMA_PILOT_LEDGER ?? '').toLowerCase(),
    );
    accessSync(dirname(capture), constants.W_OK);
    return { mode: 'capture' as const, capture };
  }
  assert.ok(
    path && isAbsolute(path) && hash,
    'Comparison requires an absolute baseline path and SHA-256',
  );
  const raw = readFileSync(path, 'utf8');
  assert.equal(digest(raw), hash, 'Baseline digest mismatch');
  return { mode: 'compare' as const, raw, hash };
}

function protocol(group: Scenario[], browser: string, capMicros: number) {
  return {
    version: 1,
    model: HAIKU,
    browser,
    capMicros,
    allowedTools,
    limits,
    profile: 'fresh',
    repetitions: 1,
    permissionMode: 'operate',
    sessionSha256: digest(JSON.stringify(group)),
  };
}

function checkBuild(build: Build) {
  assert.equal(build.nativeInstall, true);
  assert.equal(build.bundledUi, true);
  assert.equal(build.platform, 'win32');
  assert.ok(build.version && build.arch);
  assert.match(build.revision as string, /^[a-f0-9]{40}$/);
  assert.match(build.binary as string, /^[a-f0-9]{64}$/);
  const assets = build.assets as Record<string, string>;
  assert.ok(
    assets['/'] &&
      Object.keys(assets).some((name) =>
        /^\/assets\/index-[\w-]+\.js$/.test(name),
      ),
  );
  for (const hash of Object.values(assets))
    assert.match(hash, /^[a-f0-9]{64}$/);
}

// Reconcile each measured main turn to its actual reservations and receipts.
// Titles and reviews spend from the same ledger but are excluded from task usage.
function reconcile(group: Scenario[], tasks: Sample[], ledger: string) {
  balance(ledger);
  const rows = ledger
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const { capMicros } = rows.shift();
  let remaining = capMicros;
  assert.deepEqual(rows.pop()?.failures, []);
  assert.equal(tasks.length, group.length);
  let sampling: Sampling | undefined;
  for (const [index, task] of group.entries()) {
    const row = tasks[index];
    assert.equal(row.id, task.id);
    assert.equal(row.passed, true);
    assert.equal(row.terminal, 'completed');
    assert.equal(row.provider, 'anthropic');
    assert.equal(row.exactReply, true);
    assert.deepEqual(
      row.fileChecks,
      Object.fromEntries(Object.keys(task.outputs).map((name) => [name, true])),
    );
    assert.ok(Number.isSafeInteger(row.elapsedMs) && row.elapsedMs > 0);
    assert.ok(Number.isSafeInteger(row.modelRequests) && row.modelRequests > 0);
    let input = 0,
      output = 0,
      requests = 0;
    while (rows.length && rows[0].promptDigest === digest(task.prompt)) {
      const [start, finish] = rows.splice(0, 2);
      assert.equal(
        start.reservedMicros,
        reserve(remaining, start.maxTokens, start.measured),
      );
      remaining = finish.remaining;
      assert.ok(
        typeof start.title === 'boolean' &&
          typeof start.review === 'boolean' &&
          !(start.title && start.review),
      );
      if (start.title || start.review) continue;
      const { maxTokens, temperature } = start;
      assert.ok(Number.isSafeInteger(maxTokens) && maxTokens > 0);
      assert.ok(temperature === null || Number.isFinite(temperature));
      sampling ??= { maxTokens, temperature };
      assert.deepEqual({ maxTokens, temperature }, sampling);
      requests++;
      input += finish.input;
      output += finish.output;
    }
    assert.equal(row.modelRequests, requests);
    assert.ok(input > 0 && output > 0);
    assert.deepEqual(row.usage, { input, output });
  }
  assert.ok(!rows.length && sampling, 'Unexpected or missing provider traffic');
  return { capMicros, sampling };
}

export function freezeUsage(
  group: Scenario[],
  browser: string,
  build: Build,
  records: Record<string, unknown>[],
  ledger: string,
) {
  checkBuild(build);
  assert.equal(records.length, group.length);
  const tasks = records.map((record) => {
    const {
      id,
      usage,
      elapsedMs,
      modelRequests,
      passed,
      terminal,
      provider,
      exactReply,
      fileChecks,
    } = record;
    return {
      id,
      usage,
      elapsedMs,
      modelRequests,
      passed,
      terminal,
      provider,
      exactReply,
      fileChecks,
    } as Sample;
  });
  const { capMicros } = reconcile(group, tasks, ledger);
  return (
    JSON.stringify(
      {
        protocol: protocol(group, browser, capMicros),
        build,
        tasks,
        ledger,
      } satisfies Snapshot,
      null,
      2,
    ) + '\n'
  );
}

export function matchBaseline(
  raw: string,
  hash: string,
  group: Scenario[],
  browser: string,
  build: Build,
  capMicros: number,
) {
  assert.equal(digest(raw), hash, 'Baseline digest mismatch');
  const prior: Snapshot = JSON.parse(raw);
  assert.deepEqual(
    prior.protocol,
    protocol(group, browser, capMicros),
    'The installed pilot protocol changed',
  );
  checkBuild(build);
  checkBuild(prior.build);
  assert.equal(prior.build.arch, build.arch);
  assert.notEqual(
    prior.build.revision,
    build.revision,
    'Use a previous installed revision',
  );
  assert.notEqual(
    prior.build.binary,
    build.binary,
    'Cannot compare a binary to itself',
  );
  const measured = reconcile(group, prior.tasks, prior.ledger);
  assert.equal(measured.capMicros, capMicros);
  return {
    tasks: prior.tasks,
    build: prior.build,
    sampling: measured.sampling,
  };
}

export function reviewUsage(tokens: number, elapsedMs: number, prior?: Sample) {
  const flags: string[] = [];
  const priorTokens = prior ? prior.usage.input + prior.usage.output : null;
  const priorMs = prior?.elapsedMs ?? null;
  if (!prior) flags.push('missingBaseline');
  if (!Number.isSafeInteger(tokens) || tokens <= 0) flags.push('missingUsage');
  if (!Number.isSafeInteger(elapsedMs) || elapsedMs <= 0)
    flags.push('missingTiming');
  if (
    priorTokens &&
    tokens > priorTokens * (1 + limits.maxTotalTokenIncreaseFraction)
  )
    flags.push('tokens');
  if (
    priorMs &&
    elapsedMs > priorMs * (1 + limits.maxElapsedIncreaseFraction) &&
    elapsedMs - priorMs > limits.elapsedNoiseFloorMsPerTrial
  )
    flags.push('elapsedMs');
  return { baseline: prior ? 'installed' : null, priorTokens, priorMs, flags };
}
