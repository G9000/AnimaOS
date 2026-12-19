import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readTrialUsage, summarize, summarizePair } from './live-report.mjs';

test('all ten public tasks appear exactly once in bounded, offline paired plans', () => {
  const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
  const { fixtures } = read('../development.json');
  const { groups } = read('paired-protocol.json');
  const selected = Object.values(groups).flatMap(group => group.fixtures);
  assert.equal(selected.length, 10);
  assert.deepEqual(selected.sort(), fixtures.map(f => f.id).sort());
  assert.ok(read('live-protocol.json').fixtures.every(id => groups.core.fixtures.includes(id)));
  assert.equal(groups.core.fixtures.length, 4);
  const runner = fileURLToPath(new URL('live.mjs', import.meta.url));
  for (const [key, group] of Object.entries(groups)) {
    const output = execFileSync('bun', [runner, '--plan-paired', key], { encoding: 'utf8' });
    const maximum = (group.maxInputTokens * 3 + group.maxOutputTokens * 15) / 1e6;
    assert.ok(maximum <= 0.31);
    assert.ok(output.includes('Dry run. No daemon request. Planned trials: ' + group.fixtures.length * 2));
    assert.ok(output.trim().endsWith('USD rates: ' + maximum));
  }
});

function example() {
  const route = { provider: 'test', model: 'test-model', inputUsdPerMillion: 1, outputUsdPerMillion: 5 };
  const plan = { suiteDigest: 'fixture', fixtures: ['deadline-changed'], repetitionsPerSide: 1, toolPolicy: 'files' };
  const oracle = { expectedFiles: { private: 'private sentinel' },
    expectedOutput: 'private sentinel', expectedMockEffects: [] };
  const suite = { fixtures: [{ id: 'deadline-changed', oracle }] };
  const pin = { ...route, agentId: 'private sentinel', configDigest: 'digest',
    effectiveConfigDigest: 'effective', toolPolicy: 'files' };
  const report = {
    id: 'run', baseline: pin, candidate: { ...pin }, suite: { digest: 'fixture' },
    evidenceScope: 'selectedAdapterTasks', status: 'completed', repetitions: 1,
    plannedTrials: 2, completedTrials: 2, usageComplete: true,
    comparison: { matrixComplete: true, trials: [] }, observations: [],
  };
  const ledger = [];
  for (const variant of ['baseline', 'candidate']) {
    const row = { fixtureId: 'deadline-changed', variant, repetition: 0 };
    report.comparison.trials.push({ ...row, failures: [] });
    report.observations.push({ ...row, observedFiles: oracle.expectedFiles, finalOutput: oracle.expectedOutput,
      observedMockEffects: [], metrics: {
        modelCalls: 1, toolCalls: 1, elapsedMs: 4, unknownUsageCalls: 0, knownUsageCalls: 1,
        knownUsage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, extra: 'private sentinel' },
      } });
    ledger.push({ ...route, source: 'task_regression', id: 'run:0:0:' +
      (variant === 'baseline' ? 'Baseline' : 'Candidate') + ':step',
      promptTokens: 10, completionTokens: 2, totalTokens: 12, costMicros: 20, pricingSource: 'table' });
  }
  return { report, ledger, route, plan, suite, run: () => summarize(report, ledger, route, plan, suite) };
}

function pair() {
  const { report, ledger, route, plan, suite } = example();
  const second = { ...route, model: 'second', inputUsdPerMillion: 3, outputUsdPerMillion: 15 };
  plan.routes = [route, second];
  report.candidate.model = second.model;
  report.candidate.effectiveConfigDigest = 'second-digest';
  ledger[1].model = second.model;
  ledger[1].costMicros = 60;
  report.observations.reverse();
  return { report, ledger, run: () => summarizePair(report, ledger, plan, suite) };
}

test('paired models receive only their own calls, outcomes and costs in either order', () => {
  const { report, run } = pair();
  report.observations[0].finalOutput = 'Explanation. **private sentinel**';
  report.comparison.trials[1].failures = ['terminal output differs'];
  const results = run();
  assert.deepEqual(results.map(r => [r.providerResponseModel, r.planned, r.graded, r.correct,
    r.recordedUsage.callsWithUsage, r.totalTokens, r.priceUsd, r.trials[0].side]), [
    ['test-model', 1, 1, 1, 1, 12, 0.00002, 'baseline'],
    ['second', 1, 1, 0, 1, 12, 0.00006, 'candidate'],
  ]);
  assert.equal(results[1].effectiveConfigDigest, 'second-digest');
  assert.equal(results[1].trials[0].observedFields.containsExpectedReply, true);
  assert.equal(results[1].trials[0].observedFields.exactReply, false);
  assert.ok(!JSON.stringify(results).includes('private sentinel'));
});

test('an incomplete pair never awards a score or attributes a response model', () => {
  const { report, ledger, run } = pair();
  report.observations.shift();
  report.completedTrials = 1;
  report.status = 'inconclusive';
  report.usageComplete = false;
  report.comparison = null;
  const results = run();
  assert.ok(results.every(r => r.correct === null && r.providerResponseModel === null));
  assert.ok(results.every(r => r.tasksCompleted === null && r.exactReplies === null));
  assert.equal(results[1].recordedUsage.estimatedUsd, 0.00006);
  assert.equal(results[1].observed, 0);
  assert.equal(results[1].totalTokens, null);
  ledger.pop();
  assert.equal(run()[1].recordedUsage.estimatedUsd, null);
});

test('completion, exact reply and strict grades stay distinct and agree with each side', () => {
  const { report, run } = pair();
  const [before] = run();
  assert.equal(before.tasksCompleted, null);
  assert.equal(before.exactReplies, null);
  assert.equal(before.writeOnlyReadAttempts, null);
  report.observations[0].writeOnlyReadAttempts = 1;
  report.observations[1].writeOnlyReadAttempts = 0;
  report.observations[1].finalOutput = 'Notes.\n\n**private sentinel**';
  report.observations[0].observedFiles = {};
  Object.assign(report.comparison.trials[0], {
    taskCompleted: true, exactReply: false, failures: ['terminal output or runtime status differs'],
  });
  Object.assign(report.comparison.trials[1], {
    taskCompleted: false, exactReply: true, failures: ['expected file missing'],
  });
  report.comparison.baseline = { trials: 1, correct: 0, tasksCompleted: 1, exactReplies: 0 };
  report.comparison.candidate = { trials: 1, correct: 0, tasksCompleted: 0, exactReplies: 1 };
  const results = run();
  assert.deepEqual(results.map(r => r.writeOnlyReadAttempts), [0, 1]);
  assert.deepEqual(results.map(r => [r.tasksCompleted, r.exactReplies, r.correct]),
    [[1, 0, 0], [0, 1, 0]]);
  assert.ok(!JSON.stringify(results).includes('private sentinel'));
  report.comparison.candidate.tasksCompleted = 1;
  assert.throws(run);
  report.comparison.candidate.tasksCompleted = 0;
  report.comparison.trials[1].exactReply = false;
  assert.throws(run);
});

test('paired reports reject switched pins, duplicate observations and ambiguous usage', () => {
  const { report, ledger, run } = pair();
  ledger[1].model = 'test-model';
  assert.equal(run()[1].providerResponseModel, null);
  ledger[1].model = 'second';
  ledger.push({ ...ledger[0], id: 'run:0:0:other:step' });
  assert.throws(run);
  ledger.pop();
  report.observations[0].variant = 'baseline';
  assert.throws(run);
  report.observations[0].variant = 'candidate';
  const missing = report.comparison.trials.pop();
  assert.throws(run);
  report.comparison.trials.push(missing);
  report.candidate.model = 'test-model';
  assert.throws(run);
});

test('emphasized questions count as questions without relaxing the exact verdict', () => {
  const { report, run } = pair();
  report.observations[0].finalOutput = 'Please clarify. **Is that correct?**';
  report.comparison.trials[1].failures = ['terminal output differs'];
  const trial = run()[1].trials[0];
  assert.equal(trial.clarificationRequests, 1);
  assert.equal(trial.correct, false);
  assert.equal(trial.observedFields.containsExpectedReply, false);
});

test('checks each call, redacts inputs, and preserves unknown prices', () => {
  const { ledger, run } = example();
  const result = run();
  assert.equal(result.correct, 2);
  assert.equal(result.providerResponseModel, 'test-model');
  assert.equal(result.totalTokens, 24);
  assert.equal(result.priceUsd, 0.00004);
  assert.ok(!JSON.stringify(result).includes('private sentinel'));
  ledger[0].costMicros = null;
  assert.equal(run().priceUsd, null);
  assert.equal(run().recordedUsage.estimatedUsd, null);
  assert.equal(run().standardRateEstimateUsd, 0.00004);
});

test('awaits delayed usage for a retired trial without replaying it or grading it', async () => {
  const { report, ledger } = example();
  report.status = 'inconclusive';
  report.completedTrials = 0;
  report.observations = [];
  const other = { ...ledger[0], id: 'other:0:0:Baseline:step' };
  let reads = 0;
  const result = await readTrialUsage(report, async () => ({
    records: ++reads === 1 ? [other] : [other, ledger[0]],
  }), async () => {});
  assert.deepEqual(result, [ledger[0]]);
  assert.equal(reads, 2);
  assert.equal(report.status, 'inconclusive');
  assert.equal(report.completedTrials, 0);
});

test('uses a complete page immediately and bounds missing usage reads', async () => {
  const { report, ledger } = example();
  const result = await readTrialUsage(report, async () => ({ records: ledger }), assert.fail);
  assert.deepEqual(result, ledger);
  let reads = 0;
  const incomplete = await readTrialUsage(report, async () => {
    reads++;
    return { records: ledger.slice(0, 1) };
  }, async () => {});
  assert.equal(reads, 3);
  assert.deepEqual(incomplete, ledger.slice(0, 1));
  await assert.rejects(readTrialUsage(report, async () => ({ records: ledger, nextCursor: 'next' }), assert.fail));
});

test('ungraded evidence can supply field checks and ledger totals only', () => {
  const { report, run } = example();
  report.status = 'inconclusive';
  report.usageComplete = false;
  report.observations[0].finalOutput = 'extra private sentinel';
  const result = run();
  assert.equal(result.correct, null);
  assert.equal(result.providerResponseModel, null);
  assert.equal(result.trials[0].observedFields.extraTextBeforeAnswer, true);
  assert.equal(result.graded, 0);
  assert.equal(result.totalTokens, 24);
  report.observations = [];
  report.completedTrials = 0;
  const incomplete = run();
  assert.equal(incomplete.totalTokens, null);
  assert.equal(incomplete.elapsedMs, null);
  assert.equal(incomplete.recordedUsage.tokens, 24);
});

test('rejects mismatched pins or duplicate rows and withholds inconsistent usage', () => {
  const { ledger, report, run } = example();
  ledger[0].promptTokens++;
  assert.equal(run().ledgerReconciled, false);
  assert.equal(run().providerResponseModel, null);
  ledger[0].promptTokens--;
  ledger.push({ ...ledger[0] });
  assert.equal(run().priceUsd, null);
  report.candidate.model = 'wrong';
  assert.throws(run);
  report.candidate.model = 'test-model';
  report.observations[0].variant = 'candidate';
  assert.throws(run);
});

test('edit claims require evidence of a missing or incorrect file', () => {
  const { report, run } = example();
  report.comparison.trials[0].failures = ['file missing or differs: private sentinel'];
  report.observations[0].finalOutput = 'Review is now due Tuesday.';
  report.observations[0].observedFiles = {};
  const result = run();
  assert.equal(result.correct, 1);
  assert.equal(result.trials[0].unsupportedEditClaims, 1);
  assert.ok(!JSON.stringify(result).includes('private sentinel'));
});
