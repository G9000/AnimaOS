// Per-category aggregation. pass^k follows tau-bench (Yao et al. 2024):
// pass^k = E_task[ C(c, k) / C(n, k) ], the chance that k i.i.d. trials of a
// task all succeed, averaged over tasks (n trials run, c succeeded). pass@k is
// the matching "at least one of k" estimator, 1 - C(n - c, k) / C(n, k).
import { tokenStatus } from './trace.mjs';

export function binomial(n, k) {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let i = 1; i <= k; i += 1) result = (result * (n - k + i)) / i;
  return result;
}

export function passHatK(n, c, k) {
  if (k > n) return undefined;
  return binomial(c, k) / binomial(n, k);
}

export function passAtK(n, c, k) {
  if (k > n) return undefined;
  return 1 - binomial(n - c, k) / binomial(n, k);
}

const round = (value) =>
  value === undefined ? undefined : Math.round(value * 10_000) / 10_000;
const mean = (values) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;

/**
 * trials: [{ caseId, category, knownGap, pass, inconclusive, toolCalls,
 *            usage: {totalTokens}|null, latencyMs }]
 * Known-gap cases are reported but excluded from the gated (headline)
 * numbers, which are computed over the remaining cases.
 */
/** Every k a run of `trials` trials per case can report: 1 through trials. */
export function reportedKs(trials) {
  return Array.from({ length: Math.max(0, trials) }, (_, index) => index + 1);
}

export function aggregate(trials, { ks = [1, 2, 3] } = {}) {
  return summarizeGroups(trials, ks, 'category');
}

// Missing evidence stays in the denominator for owner goals. Method probes
// keep their historical policy of excluding inconclusive attempts.
export function outcomeSummary(trials, ks = [1, 2, 3]) {
  return summarizeGroups(trials, ks, 'outcome');
}

function summarizeGroups(trials, ks, field) {
  const groups = new Map();
  for (const trial of trials) {
    const key = trial[field];
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, new Map());
    const cases = groups.get(key);
    if (!cases.has(trial.caseId)) cases.set(trial.caseId, []);
    cases.get(trial.caseId).push(trial);
  }
  return Object.fromEntries(
    [...groups].map(([key, cases]) => [
      key,
      summarize(cases, ks, field === 'outcome'),
    ]),
  );
}

function summarize(cases, ks, requireEvidence) {
  const gated = [...cases.entries()].filter(
    ([, trials]) => !trials[0].knownGap,
  );
  const all = [...cases.values()].flat();
  const conclusive = (trials) => trials.filter((trial) => !trial.inconclusive);
  const caseRows = [...cases.entries()].map(([caseId, trials]) => {
    const usable = conclusive(trials);
    return {
      caseId,
      knownGap: trials[0].knownGap ?? null,
      trials: trials.length,
      conclusive: usable.length,
      passed: usable.filter((trial) => trial.pass).length,
      inconclusive: trials.length - usable.length,
    };
  });
  const gatedRows = caseRows.filter((row) => !row.knownGap);
  const passHat = {};
  const passAt = {};
  const denominator = (row) => (requireEvidence ? row.trials : row.conclusive);
  for (const k of ks) {
    const eligible = gatedRows.filter((row) => denominator(row) >= k);
    passHat[k] = round(
      mean(eligible.map((row) => passHatK(denominator(row), row.passed, k))),
    );
    passAt[k] = round(
      mean(eligible.map((row) => passAtK(denominator(row), row.passed, k))),
    );
  }
  const gatedTrials = gated.flatMap(([, trials]) =>
    requireEvidence ? trials : conclusive(trials),
  );
  const passed = gatedTrials.filter(
    (trial) => trial.pass && !trial.inconclusive,
  ).length;
  const tokens = [];
  let partial = 0;
  for (const { usage } of all) {
    const status = tokenStatus(usage);
    if (status === 'known') tokens.push(usage.totalTokens);
    else if (status === 'partial') partial++;
  }
  return {
    cases: cases.size,
    gatedCases: gated.length,
    knownGapCases: cases.size - gated.length,
    trials: all.length,
    inconclusiveTrials: all.filter((trial) => trial.inconclusive).length,
    passed,
    passRate: round(
      gatedTrials.length ? passed / gatedTrials.length : undefined,
    ),
    passHatK: passHat,
    passAtK: passAt,
    meanToolCalls: round(mean(all.map((trial) => trial.toolCalls))),
    meanTotalTokens: round(mean(tokens)),
    tokensReportedTrials: tokens.length,
    tokensPartialTrials: partial,
    tokensUnknownTrials: all.length - tokens.length - partial,
    meanLatencyMs: round(
      mean(
        all
          .map((trial) => trial.latencyMs)
          .filter((value) => typeof value === 'number'),
      ),
    ),
    caseResults: caseRows,
  };
}

/**
 * Report-only by default: a minimum is enforced only when configured.
 * minimums: { passRate?: number, passHatK?: {k, value} } per category or "*".
 */
export function checkMinimums(categories, minimums = {}) {
  const failures = [];
  for (const [category, summary] of Object.entries(categories)) {
    const minimum = minimums[category] ?? minimums['*'];
    if (!minimum) continue;
    if (
      minimum.passRate !== undefined &&
      !(summary.passRate >= minimum.passRate)
    ) {
      failures.push(
        `${category}: passRate ${summary.passRate} < ${minimum.passRate}`,
      );
    }
    if (minimum.passHatK) {
      const value = summary.passHatK[minimum.passHatK.k];
      if (!(value >= minimum.passHatK.value)) {
        failures.push(
          `${category}: pass^${minimum.passHatK.k} ${value} < ${minimum.passHatK.value}`,
        );
      }
    }
  }
  return failures;
}
