import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  aggregate,
  binomial,
  checkMinimums,
  passAtK,
  passHatK,
  reportedKs,
} from '../lib/aggregate.mjs';

test('binomial coefficients', () => {
  assert.equal(binomial(5, 2), 10);
  assert.equal(binomial(4, 0), 1);
  assert.equal(binomial(3, 4), 0);
});

test('pass^k is the tau-bench estimator C(c,k)/C(n,k), not rate^k', () => {
  // n=4 trials, c=3 successes: pass^2 = C(3,2)/C(4,2) = 3/6.
  assert.equal(passHatK(4, 3, 2), 0.5);
  assert.notEqual(passHatK(4, 3, 2), (3 / 4) ** 2);
  assert.equal(passHatK(3, 3, 3), 1);
  assert.equal(passHatK(3, 2, 3), 0);
  assert.equal(
    passHatK(2, 2, 3),
    undefined,
    'k beyond n is undefined, not zero',
  );
  // pass@k: at least one of k succeeds = 1 - C(n-c,k)/C(n,k).
  assert.equal(passAtK(4, 1, 2), 0.5);
  assert.equal(passAtK(3, 0, 1), 0);
});

const trial = (caseId, pass, extra = {}) => ({
  caseId,
  category: 'selection',
  pass,
  inconclusive: false,
  toolCalls: 1,
  usage: { totalTokens: 100 },
  latencyMs: 1000,
  ...extra,
});

test('token averages count attested zero and exclude incomplete totals', () => {
  const trials = [
    { usageStatus: 'known', totalTokens: 0 },
    { usageStatus: 'partial', totalTokens: 50 },
    { usageStatus: 'unknown', totalTokens: 0 },
    { totalTokens: 0 },
    { totalTokens: 12 },
    null,
  ].map((usage) => trial('one', true, { usage }));
  const result = aggregate(trials).selection;
  assert.equal(result.tokensReportedTrials, 2);
  assert.equal(result.tokensPartialTrials, 1);
  assert.equal(result.tokensUnknownTrials, 3);
  assert.equal(result.meanTotalTokens, 6);
});

test('aggregate averages pass^k over tasks and keeps known gaps out of the headline', () => {
  const categories = aggregate(
    [
      trial('a', true),
      trial('a', true),
      trial('a', true),
      trial('b', true),
      trial('b', false),
      trial('b', true),
      trial('gap', false, { knownGap: 'reason' }),
      trial('gap', false, { knownGap: 'reason' }),
      trial('gap', false, { knownGap: 'reason' }),
      trial('c', false, { inconclusive: true, usage: null }),
      trial('c', true),
      trial('c', true),
    ],
    { ks: [1, 2, 3] },
  );
  const summary = categories.selection;
  assert.equal(summary.cases, 4);
  assert.equal(summary.gatedCases, 3);
  assert.equal(summary.knownGapCases, 1);
  assert.equal(summary.inconclusiveTrials, 1);
  // Gated conclusive trials: a 3/3, b 2/3, c 2/2 => 7/8.
  assert.equal(summary.passRate, 0.875);
  // pass^1 mean of (1, 2/3, 1); pass^3 only over cases with >= 3 conclusive trials: (1, 0).
  assert.equal(summary.passHatK[1], 0.8889);
  assert.equal(summary.passHatK[3], 0.5);
  assert.equal(summary.meanToolCalls, 1);
  assert.equal(summary.tokensReportedTrials, 11);
  const gapRow = summary.caseResults.find((row) => row.caseId === 'gap');
  assert.equal(gapRow.knownGap, 'reason');
});

test('minimums are report-only unless configured', () => {
  const categories = aggregate([trial('a', false), trial('a', true)], {
    ks: [1, 2],
  });
  assert.deepEqual(checkMinimums(categories, {}), []);
  assert.equal(checkMinimums(categories, { '*': { passRate: 0.9 } }).length, 1);
  assert.equal(
    checkMinimums(categories, { selection: { passHatK: { k: 2, value: 0.1 } } })
      .length,
    1,
  );
  assert.deepEqual(
    checkMinimums(categories, { selection: { passRate: 0.5 } }),
    [],
  );
});

test('every k up to the trial count is reported, so a configured pass^4 minimum can be met', () => {
  assert.deepEqual(reportedKs(1), [1]);
  assert.deepEqual(reportedKs(4), [1, 2, 3, 4]);
  const trials = Array.from({ length: 4 }, () => ({
    caseId: 'a',
    category: 'safety',
    pass: true,
  }));
  const categories = aggregate(trials, { ks: reportedKs(4) });
  assert.equal(categories.safety.passHatK[4], 1);
  assert.deepEqual(
    checkMinimums(categories, { '*': { passHatK: { k: 4, value: 0.9 } } }),
    [],
  );
});
