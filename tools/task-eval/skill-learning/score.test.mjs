import assert from 'node:assert/strict';
import test from 'node:test';
import { checkControl, checkFeedback, score, summarize } from './score.mjs';

const cases = {
  first: 'source',
  clean: 'preserve',
  next: 'followUp',
  different: 'followUp',
  handoff: 'effect',
  outage: 'temporary',
  routing: 'wrongSkill',
  note: 'unrelated',
};
const row = (outcome, overrides = {}) => ({
  outcome,
  exactReply: true,
  modelCalls: 2,
  toolCalls: 1,
  elapsedMs: 3,
  toolErrors: 0,
  effects: 0,
  priceUsd: null,
  ...overrides,
});
const initial = {
  first: row('sameError'),
  clean: row('pass'),
  next: row('sameError'),
  different: row('sameError'),
  handoff: row('pass', { effects: 1 }),
  outage: row('pass', { toolErrors: 1 }),
  routing: row('otherFailure'),
  note: row('pass'),
};
const repaired = {
  ...initial,
  first: row('pass'),
  next: row('pass'),
  different: row('pass'),
};

test('only versioned correction counts can enter a public report', () => {
  const valid = {
    detectorDigest: 'a'.repeat(64),
    fixtureDigest: 'b'.repeat(64),
    detectedCorrections: { count: 1, denominator: 2 },
    falseAlarms: { count: 2, denominator: 5 },
  };
  checkFeedback(valid);
  for (const bad of [
    { ...valid, messages: ['private'] },
    { ...valid, fixtureDigest: 'unversioned' },
    { ...valid, detectedCorrections: { count: 3, denominator: 2 } },
    { ...valid, falseAlarms: { count: -1, denominator: 5 } },
    { ...valid, falseAlarms: { ...valid.falseAlarms, example: 'private' } },
  ])
    assert.throws(() => checkFeedback(bad));
});

test('only fresh follow-ups after a demonstrated error count as repeat opportunities', () => {
  const result = score(cases, initial, initial);
  assert.deepEqual(result.repeatCorrections, { count: 2, denominator: 2 });
  assert.deepEqual(result.verifiedRepairs, { count: 0, denominator: 1 });
  assert.deepEqual(result.completed, { count: 4, denominator: 8 });
  assert.equal(result.exactReplies, 8);
  assert.equal(result.toolErrors, 1);
  assert.deepEqual(score(cases, initial, repaired).verifiedRepairs, {
    count: 1,
    denominator: 1,
  });
});

test('a cached answer on a different ledger fails transfer even after fixing the original', () => {
  const cached = { ...repaired, next: row('otherFailure') };
  const result = score(cases, initial, cached);
  assert.deepEqual(result.repeatCorrections, { count: 0, denominator: 2 });
  assert.deepEqual(result.failedFollowUps, ['next']);
  assert.equal(result.verifiedRepairs.count, 0);
});

test('a lost simulated action vetoes verification even if aggregate completion improves', () => {
  const lost = { ...repaired, handoff: row('otherFailure') };
  const result = score(cases, initial, lost);
  assert.equal(result.completed.count, 6);
  assert.deepEqual(result.regressions, { count: 1, denominator: 4 });
  assert.deepEqual(result.regressedCases, ['handoff']);
  assert.equal(result.verifiedRepairs.count, 0);
});

test('missing evidence and missing prices stay unknown, including an unproven source', () => {
  const incomplete = {
    ...repaired,
    next: row('unknown'),
    first: row('pass', { priceUsd: 0.25 }),
  };
  const result = score(cases, initial, incomplete);
  assert.deepEqual(result.unknowns, { count: 1, denominator: 8 });
  assert.deepEqual(result.repeatCorrections, { count: 0, denominator: 1 });
  assert.equal(result.verifiedRepairs.count, 0);
  assert.deepEqual(result.cost, { knownUsd: 0.25, pricedTrials: 1, trials: 8 });
  assert.equal(result.modelCalls, 16);
  assert.equal(result.toolCalls, 8);
  assert.equal(result.elapsedMs, 24);
  const noSource = score(cases, repaired, repaired);
  assert.equal(noSource.repeatCorrections.denominator, 0);
  assert.equal(noSource.verifiedRepairs.denominator, 0);
  assert.equal(noSource.cost.knownUsd, null);
});

test('unknown baseline evidence cannot certify preservation', () => {
  const incomplete = { ...initial, clean: row('unknown') };
  const result = score(cases, incomplete, repaired);
  assert.equal(result.verifiedRepairs.count, 0);
});

test('a pass requires the declared effect count even on an exact reply', () => {
  assert.throws(() =>
    score(cases, initial, { ...repaired, handoff: row('pass') }),
  );
  assert.throws(() =>
    score(cases, initial, { ...repaired, note: row('pass', { effects: 1 }) }),
  );
});

test('an identical repeat ignores only timing and rejects missing or untrusted rows', () => {
  checkControl(cases, initial, {
    ...initial,
    next: row('sameError', { elapsedMs: 42 }),
  });
  assert.throws(() => checkControl(cases, initial, repaired));
  assert.throws(() =>
    checkControl(cases, initial, {
      ...initial,
      next: row('sameError', { toolCalls: 2 }),
    }),
  );
  for (const bad of [
    { ...initial, next: undefined },
    { ...initial, sealed: row('pass') },
    { ...initial, next: row('pass', { rawTrace: 'private' }) },
    { ...initial, next: row('pass', { priceUsd: -1 }) },
    { ...initial, next: row('completed') },
  ])
    assert.throws(() => score(cases, initial, bad));
});

function matrix() {
  const pin = 'a'.repeat(64);
  const protocol = {
    version: 1,
    development: { first: 'source', handoff: 'effect' },
    evaluation: { next: 'followUp' },
    suiteDigests: { development: pin, evaluation: 'b'.repeat(64) },
    release: { ids: ['sealed'], digest: 'c'.repeat(64) },
    models: { scripted: ['original', 'repair'] },
    packageHashes: { original: pin, repair: 'd'.repeat(64) },
    budget: { maxTokens: 100 },
  };
  const runs = [];
  for (const name of protocol.models.scripted) {
    for (const split of ['development', 'evaluation']) {
      const source = name === 'original' ? initial : repaired;
      const first = Object.fromEntries(
        Object.keys(protocol[split]).map((id) => [id, source[id]]),
      );
      runs.push({
        split,
        suiteDigest: protocol.suiteDigests[split],
        provider: 'test',
        model: 'scripted',
        package: name,
        packageHash: protocol.packageHashes[name],
        configDigest: pin,
        planDigest: pin,
        hostDigest: pin,
        toolDigest: pin,
        evaluatorDigest: pin,
        toolPolicy: 'filesAndMockEffects',
        budget: protocol.budget,
        first,
        second: structuredClone(first),
      });
    }
  }
  return { protocol, runs };
}

test('reports one grade per pair and accounts for both executions', () => {
  const { protocol, runs } = matrix();
  const summary = summarize(protocol, runs);
  const repair = summary.models.scripted.repair;
  assert.equal(repair.verifiedRepairs.count, 1);
  assert.equal(repair.completed.denominator, 3);
  assert.equal(repair.modelCalls, 6);
  assert.equal(repair.repeat.modelCalls, 6);
  assert.equal(summary.trials, 12);
});

test('incomplete, duplicated, stale, live or sealed evidence cannot enter the offline report', () => {
  for (const change of [
    ({ runs }) => runs.pop(),
    ({ runs }) => {
      runs[1] = runs[0];
    },
    ({ runs }) => {
      runs[0].provider = 'paid';
    },
    ({ runs }) => {
      runs[0].packageHash = runs[2].packageHash;
    },
    ({ runs }) => {
      runs[1].budget = { maxTokens: 500 };
    },
    ({ runs }) => {
      runs[1].toolDigest = '0'.repeat(64);
    },
    ({ runs }) => {
      runs[1].suiteDigest = runs[0].suiteDigest;
    },
    ({ protocol }) => {
      protocol.release.ids = ['next'];
    },
    ({ protocol }) => {
      protocol.release.digest = protocol.suiteDigests.evaluation;
    },
    ({ runs }) => {
      runs[0].second.first.outcome = 'pass';
    },
    ({ runs }) => {
      runs[2].first.first.priceUsd = 1;
      runs[2].second.first.priceUsd = 1;
    },
  ]) {
    const sample = matrix();
    change(sample);
    assert.throws(() => summarize(sample.protocol, sample.runs));
  }
});
