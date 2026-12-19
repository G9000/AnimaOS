import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createCliDaemonClient } from '../../../../packages/cli/src/client.ts';
import { readTrialUsage, summarize, summarizePair } from './live-report.mjs';

const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const plan = load('live-protocol.json');
const [mode, ...args] = process.argv.slice(2);
const paired = mode === '--bill-paired' || mode === '--plan-paired';
const group = paired ? args.shift() : null;
const [label, ...extra] = args;
if (paired) {
  const spec = load('paired-protocol.json');
  assert.ok(Object.hasOwn(spec.groups, group), 'Choose core, decisions or actions');
  const { maxInputTokens, maxOutputTokens, ...suite } = spec.groups[group];
  Object.assign(plan, suite, { version: spec.version, routes: spec.routes, group });
  Object.assign(plan.settings.executionLimits, {
    maxInputTokens, maxOutputTokens, maxTotalTokens: maxInputTokens + maxOutputTokens,
    maxModelAttempts: 40, maxToolCalls: 48,
  });
  assert.deepEqual(plan.routes.map(r => [r.provider, r.model]), [
    ['anthropic', 'claude-haiku-4-5-20251001'], ['anthropic', 'claude-sonnet-4-6'],
  ]);
}
if (mode === '--bill-haiku-only') {
  plan.routes = plan.routes.filter(route => route.model === 'claude-haiku-4-5-20251001');
  plan.standardRateBudgetUsd = 0.101;
}
if (mode === '--bill-sonnet-only') {
  plan.routes = [{ ...plan.routes[0], model: 'claude-sonnet-5',
    inputUsdPerMillion: 2, outputUsdPerMillion: 10 }];
  plan.standardRateBudgetUsd = 0.21;
}
if (mode === '--bill-sonnet-4-6-only') {
  plan.routes = [{ ...plan.routes[0], model: 'claude-sonnet-4-6',
    inputUsdPerMillion: 3, outputUsdPerMillion: 15 }];
  plan.settings.executionLimits.maxInputTokens = 54000;
  plan.settings.executionLimits.maxTotalTokens = 62192;
  plan.standardRateBudgetUsd = 0.285;
}
const protocol = load('protocol.json');
const source = load('../development.json');
const suite = { name: plan.name, fixtures: plan.fixtures.map(id => source.fixtures.find(f => f.id === id)) };
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
assert.equal(digest(source), protocol.developmentDigest);
assert.deepEqual(suite.fixtures.map(f => f.id), plan.fixtures);
assert.equal(digest(suite), plan.suiteDigest);
assert.equal(plan.toolPolicy, suite.fixtures.some(f => f.actor.mockEffects) ? 'filesAndMockEffects' : 'files');
const limits = plan.settings.executionLimits;
// Paired variants share one token budget. Price every token at the higher rate.
const rate = key => paired ? Math.max(...plan.routes.map(r => r[key])) :
  plan.routes.reduce((sum, route) => sum + route[key], 0);
const estimatedMaximum = (limits.maxInputTokens * rate('inputUsdPerMillion') +
  limits.maxOutputTokens * rate('outputUsdPerMillion')) / 1e6;
assert.ok(estimatedMaximum > 0 && estimatedMaximum <= plan.standardRateBudgetUsd);
assert.ok(plan.standardRateBudgetUsd <= 0.31 && limits.maxRetries === 0 && plan.settings.maxRetries === 0);
if (!['--bill', '--bill-haiku-only', '--bill-sonnet-only', '--bill-sonnet-4-6-only', '--bill-paired'].includes(mode) ||
    !/^[a-z0-9-]{6,48}$/.test(label ?? '') || extra.length) {
  console.log('Dry run. No daemon request. Planned trials:', plan.fixtures.length * (paired ? 1 : plan.routes.length) *
    plan.repetitionsPerSide * 2, 'Estimated maximum at standard USD rates:', estimatedMaximum);
  process.exit((mode && mode !== '--plan-paired') || args.length ? 1 : 0);
}

const dir = new URL('../../../../test-output/ani51-live-' + label + '/', import.meta.url);
mkdirSync(new URL('../', dir), { recursive: true });
mkdirSync(dir, { mode: 0o700 });
function save(name, report) {
  writeFileSync(new URL(name + '.json', dir), JSON.stringify(report, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 });
}
const client = createCliDaemonClient({ baseUrl: 'http://127.0.0.1:8080' });
const runner = client.taskRegressions;
let stage = 'preflight';
let pending = false;

async function compare(route, saved, config) {
  const { provider, model } = route;
  const pin = {
    agentId: config.agentId, configDigest: config.configDigest,
    provider, model, toolPolicy: plan.toolPolicy, system: plan.system,
  };
  stage = provider + ' admission';
  pending = true;
  let report;
  try {
    report = await runner.compare({
      suiteId: saved.id, suiteDigest: saved.digest, baseline: pin,
      candidate: paired ? { ...pin, model: plan.routes[1].model } : pin,
      repetitions: plan.repetitionsPerSide, requestKey: 'ani51-' + label + '-' + provider,
    });
  } catch (error) {
    if ([400, 404, 409, 422].includes(error?.status)) pending = false;
    throw error;
  }
  stage = provider + ' retirement';
  const deadline = Date.now() + limits.maxWallTimeMs + 30000;
  while (report.status === 'running' || report.retiredAtMs == null) {
    if (Date.now() > deadline) throw new Error('Retirement not confirmed');
    await delay(750);
    report = await runner.report(report.id);
  }
  pending = false;
  stage = provider + ' redaction';
  const ledger = await readTrialUsage(report, () => client.usage.records({
    agentId: pin.agentId, from: report.createdAtMs, limit: 50,
  }), delay);
  const results = paired ? summarizePair(report, ledger, plan, suite) :
    [summarize(report, ledger, route, plan, suite)];
  save(provider, paired ? results : results[0]);
  for (const result of results) {
    console.log(result.requestedModel, result.status, 'observed', result.observed, 'graded', result.graded,
      'correct', result.correct, 'tokens', result.totalTokens);
  }
  return results;
}

async function run() {
  const { providers } = await client.requestJson('/api/provider-keys');
  for (const { provider } of plan.routes) {
    assert.ok(providers.some(p => p.id === provider && p.keys.some(k => k.status === 'ready')));
  }
  const { runtime } = await client.capabilities();
  const suites = await runner.suites();
  const saved = suites.find(s => s.digest === plan.suiteDigest) ?? await runner.define(suite);
  assert.equal(saved.digest, plan.suiteDigest);
  stage = 'isolated configuration';
  const name = 'ANI-51 synthetic ' + label;
  const prior = await client.agents.listSummaries();
  assert.ok(!prior.some(a => a.state.name === name));
  const { provider, model } = plan.routes[0];
  const { state } = await client.agents.create({
    name, provider, model, system: plan.system, settings: plan.settings, tools: [], plugins: [],
  });
  assert.ok(state.id && state.name === name && !prior.some(a => a.state.id === state.id));
  try {
    const settings = state.config.settings;
    for (const [key, expected] of Object.entries(limits)) {
      assert.equal(settings.executionLimits[key], expected, key);
    }
    assert.equal(settings.maxTokens, plan.settings.maxTokens);
    assert.equal(settings.maxToolIterations, plan.settings.maxToolIterations);
    assert.equal(settings.temperature ?? null, null);
    const config = await runner.configuration(state.id);
    assert.equal(config.agentId, state.id);
    const reports = [];
    const observedAt = new Date().toISOString();
    for (const route of paired ? [plan.routes[0]] : plan.routes) {
      reports.push(...await compare(route, saved, config));
    }
    save('live', {
      schemaVersion: paired ? 2 : 1, evidenceScope: 'selectedAdapterTasks', observedAt,
      environment: { daemonVersion: runtime.daemonVersion, buildRevision: runtime.buildRevision ?? null,
        os: process.platform, arch: process.arch, bun: process.versions.bun },
      command: ['bun tools/task-eval/everyday/baseline/live.mjs', mode, group, label].filter(Boolean).join(' '),
      protocol: plan, regressionLimits: protocol.regressionLimits, reports,
    });
  } finally {
    if (!pending) {
      const current = await client.agents.get(state.id);
      assert.equal(current.state.name, name);
      assert.equal(current.messageCount, 0);
      assert.equal(digest(current.state.config), digest(state.config));
      await client.agents.remove(state.id);
      assert.ok(!(await client.agents.listSummaries()).some(a => a.state.id === state.id));
    }
  }
}

try {
  await run();
} catch (error) {
  console.error('Stopped during', stage, error?.status ?? error?.code ?? error?.name,
    'at', error?.stack?.match(/live(?:-report)?\.mjs:\d+:\d+/)?.[0] ?? 'daemon',
    pending ? 'Check the existing admission before cleanup. Do not resubmit.' : 'No automatic replay.');
  process.exitCode = 1;
}
