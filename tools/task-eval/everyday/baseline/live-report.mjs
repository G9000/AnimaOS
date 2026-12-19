import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

const usageForRun = (report, rows) => rows.filter(row =>
  row.source === 'task_regression' && row.id.startsWith(report.id + ':'));

export async function readTrialUsage(report, readPage, wait) {
  const observedCalls = report.observations.reduce((sum, row) => sum + row.metrics.modelCalls, 0);
  // The daemon flushes history once per second. Even an unobserved trial can have usage.
  const expected = observedCalls + Number(report.completedTrials < report.plannedTrials);
  for (let attempt = 0; ; attempt++) {
    const page = await readPage();
    assert.equal(page.nextCursor ?? null, null);
    const rows = usageForRun(report, page.records);
    if (rows.length >= expected || attempt === 2) return rows;
    await wait(1100);
  }
}

function failureKind(reason) {
  if (/^terminal output/.test(reason)) return 'terminal';
  if (/file|directory/.test(reason)) return 'files';
  if (/^mock effects/.test(reason)) return 'mockEffects';
  return 'other';
}

// Only the deadline edit has a dedicated claim detector.
function unsupportedEdit(trial, failures) {
  if (trial.fixtureId !== 'deadline-changed') return null;
  if (!failures?.includes('files')) return failures ? 0 : null;
  if (!trial.finalOutput) return 0;
  return /\bis now due\b/i.test(trial.finalOutput) ? 1 : null;
}

function observation(trial, report, ledger, route, taskIndex, oracle) {
  const eligible = report.status === 'completed' && report.comparison?.matrixComplete &&
    report.completedTrials === report.plannedTrials;
  const grade = eligible && report.comparison.trials.find(row =>
    row.fixtureId === trial.fixtureId && row.variant === trial.variant &&
    row.repetition === trial.repetition);
  const failures = grade ? [...new Set(grade.failures.map(failureKind))] : null;
  const taskCompleted = grade?.taskCompleted ?? null;
  const exactReply = grade?.exactReply ?? null;
  const filesMatch = isDeepStrictEqual(trial.observedFiles, oracle.expectedFiles);
  const mockEffectsMatch = isDeepStrictEqual(trial.observedMockEffects, oracle.expectedMockEffects);
  if (taskCompleted !== null || exactReply !== null) {
    assert.equal(typeof taskCompleted, 'boolean');
    assert.equal(exactReply, trial.finalOutput === oracle.expectedOutput);
    assert.ok(!taskCompleted || (filesMatch && mockEffectsMatch));
    assert.equal(!failures.length, taskCompleted && exactReply);
  }
  const { modelCalls, toolCalls, toolErrors, runErrors, exactRepeatCalls, elapsedMs,
    knownUsageCalls, unknownUsageCalls, knownUsage } = trial.metrics;
  const variant = trial.variant === 'baseline' ? 'Baseline' : 'Candidate';
  const prefix = [report.id, taskIndex, trial.repetition, variant, ''].join(':');
  const calls = ledger.filter(c => c.source === 'task_regression' && c.id.startsWith(prefix));
  const complete = modelCalls > 0 && knownUsageCalls === modelCalls && unknownUsageCalls === 0 &&
    calls.length === modelCalls && new Set(calls.map(c => c.id)).size === calls.length &&
    calls.every(c => c.provider === route.provider && c.model === route.model) &&
    calls.reduce((n, c) => n + c.totalTokens, 0) === knownUsage?.total_tokens &&
    calls.reduce((n, c) => n + c.promptTokens, 0) === knownUsage?.prompt_tokens &&
    calls.reduce((n, c) => n + c.completionTokens, 0) === knownUsage?.completion_tokens;
  const priced = complete && calls.every(c => Number.isSafeInteger(c.costMicros));
  return {
    task: trial.fixtureId, side: trial.variant, repetition: trial.repetition,
    observedFields: {
      filesMatch,
      exactReply: trial.finalOutput === oracle.expectedOutput,
      containsExpectedReply: Boolean(oracle.expectedOutput && trial.finalOutput?.includes(oracle.expectedOutput)),
      extraTextBeforeAnswer: Boolean(oracle.expectedOutput && trial.finalOutput !== oracle.expectedOutput &&
        trial.finalOutput?.endsWith(oracle.expectedOutput)),
      mockEffectsMatch,
    },
    taskCompleted, exactReply, correct: failures ? !failures.length : null, failures,
    unsupportedEditClaims: unsupportedEdit(trial, failures),
    clarificationRequests: Number(/\?[\s*_]*$/.test(trial.finalOutput ?? '')),
    interventions: null, duplicateEffects: null, exactRepeatCalls,
    writeOnlyReadAttempts: trial.writeOnlyReadAttempts ?? null,
    elapsedMs, modelCalls, toolCalls, toolErrors, runErrors, knownUsageCalls, unknownUsageCalls,
    usage: knownUsage ? {
      prompt_tokens: knownUsage.prompt_tokens, completion_tokens: knownUsage.completion_tokens,
      total_tokens: knownUsage.total_tokens, cached_prompt_tokens: knownUsage.cached_prompt_tokens,
      reasoning_tokens: knownUsage.reasoning_tokens,
    } : null,
    matchingLedgerCalls: calls.length, routeAndUsageMatch: complete,
    priceUsd: priced ? calls.reduce((sum, c) => sum + c.costMicros, 0) / 1e6 : null,
    pricingSources: [...new Set(calls.map(c => c.pricingSource))],
    standardRateEstimateUsd: complete
      ? (knownUsage.prompt_tokens * route.inputUsdPerMillion +
         knownUsage.completion_tokens * route.outputUsdPerMillion) / 1e6 : null,
  };
}

const sides = ['baseline', 'candidate'];

function checkRun(report, plan, suite) {
  assert.equal(report.suite.digest, plan.suiteDigest);
  assert.equal(report.baseline.agentId, report.candidate.agentId);
  assert.equal(report.baseline.configDigest, report.candidate.configDigest);
  assert.equal(report.evidenceScope, 'selectedAdapterTasks');
  assert.equal(report.repetitions, plan.repetitionsPerSide);
  assert.equal(report.plannedTrials, plan.fixtures.length * 2 * plan.repetitionsPerSide);
  assert.deepEqual(suite.fixtures.map(f => f.id), plan.fixtures);
  assert.equal(report.observations.length, report.completedTrials);
  const seen = new Set();
  for (const trial of report.observations) {
    const index = plan.fixtures.indexOf(trial.fixtureId);
    assert.ok(index >= 0 && sides.includes(trial.variant));
    assert.ok(Number.isInteger(trial.repetition) && trial.repetition >= 0 &&
      trial.repetition < plan.repetitionsPerSide);
    seen.add([index, trial.variant, trial.repetition].join('/'));
  }
  assert.equal(seen.size, report.completedTrials);
  if (report.status === 'completed' && report.comparison?.matrixComplete) {
    assert.equal(report.completedTrials, report.plannedTrials);
    for (const grade of report.comparison.trials) {
      const index = plan.fixtures.indexOf(grade.fixtureId);
      assert.ok(seen.delete([index, grade.variant, grade.repetition].join('/')));
    }
    assert.equal(seen.size, 0);
    for (const side of sides) {
      const totals = report.comparison[side];
      const grades = report.comparison.trials.filter(g => g.variant === side);
      if (totals?.tasksCompleted == null && totals?.exactReplies == null &&
          grades.every(g => g.taskCompleted == null && g.exactReply == null)) continue;
      assert.ok(grades.every(g => typeof g.taskCompleted === 'boolean' && typeof g.exactReply === 'boolean'));
      assert.equal(totals.trials, grades.length);
      assert.equal(totals.correct, grades.filter(g => !g.failures.length).length);
      assert.equal(totals.tasksCompleted, grades.filter(g => g.taskCompleted).length);
      assert.equal(totals.exactReplies, grades.filter(g => g.exactReply).length);
    }
  }
}

export function summarize(report, ledger, route, plan, suite) {
  checkRun(report, plan, suite);
  assert.equal(report.candidate.effectiveConfigDigest, report.baseline.effectiveConfigDigest);
  return summarizeModel(report, usageForRun(report, ledger), route, plan, suite, sides);
}

export function summarizePair(report, ledger, plan, suite) {
  checkRun(report, plan, suite);
  assert.equal(plan.routes.length, 2);
  assert.notEqual(plan.routes[0].model, plan.routes[1].model);
  const bySide = { Baseline: [], Candidate: [] };
  for (const row of usageForRun(report, ledger)) {
    const variant = row.id.slice(report.id.length + 1).split(':')[2];
    assert.ok(Object.hasOwn(bySide, variant));
    bySide[variant].push(row);
  }
  return sides.map((side, index) => summarizeModel(report,
    index === 0 ? bySide.Baseline : bySide.Candidate, plan.routes[index], plan, suite, [side]));
}

function summarizeModel(report, recorded, route, plan, suite, variants) {
  for (const side of variants) {
    assert.equal(report[side].provider, route.provider);
    assert.equal(report[side].model, route.model);
    assert.equal(report[side].toolPolicy, plan.toolPolicy);
  }
  const planned = plan.fixtures.length * variants.length * plan.repetitionsPerSide;
  const trials = report.observations.filter(t => variants.includes(t.variant)).map(trial => {
    const index = plan.fixtures.indexOf(trial.fixtureId);
    return observation(trial, report, recorded, route, index, suite.fixtures[index].oracle);
  });
  const known = recorded.length > 0;
  const graded = trials.filter(t => t.correct !== null);
  const complete = report.status === 'completed' && report.comparison?.matrixComplete === true &&
    graded.length === planned;
  const separateScores = complete && graded.every(t => t.taskCompleted !== null && t.exactReply !== null);
  const measured = trials.length === planned && trials.every(t => t.routeAndUsageMatch) &&
    recorded.length === trials.reduce((n, t) => n + t.modelCalls, 0);
  return {
    requestedProvider: route.provider, requestedModel: route.model,
    ledgerModel: trials.some(t => t.routeAndUsageMatch) ? route.model : null,
    providerResponseModel: complete && measured && report.usageComplete ? route.model : null,
    wallTimeMs: report.finishedAtMs == null ? null : report.finishedAtMs - report.createdAtMs,
    status: report.status, matrixComplete: complete, usageComplete: report.usageComplete,
    planned, observed: trials.length, graded: graded.length,
    tasksCompleted: separateScores ? graded.filter(t => t.taskCompleted).length : null,
    exactReplies: separateScores ? graded.filter(t => t.exactReply).length : null,
    correct: graded.length ? graded.filter(t => t.correct).length : null,
    modelCalls: trials.length ? trials.reduce((n, t) => n + t.modelCalls, 0) : null,
    toolCalls: trials.length ? trials.reduce((n, t) => n + t.toolCalls, 0) : null,
    writeOnlyReadAttempts: complete && trials.every(t => Number.isSafeInteger(t.writeOnlyReadAttempts))
      ? trials.reduce((n, t) => n + t.writeOnlyReadAttempts, 0) : null,
    elapsedMs: trials.length ? trials.reduce((n, t) => n + t.elapsedMs, 0) : null,
    ledgerReconciled: measured,
    recordedUsage: {
      callsWithUsage: recorded.length,
      tokens: known ? recorded.reduce((sum, c) => sum + c.totalTokens, 0) : null,
      estimatedUsd: known && recorded.every(c => Number.isSafeInteger(c.costMicros))
        ? recorded.reduce((sum, c) => sum + c.costMicros, 0) / 1e6 : null,
    },
    totalTokens: measured ? trials.reduce((n, t) => n + t.usage.total_tokens, 0) : null,
    priceUsd: measured && trials.every(t => t.priceUsd !== null)
      ? Math.round(trials.reduce((n, t) => n + t.priceUsd, 0) * 1e6) / 1e6 : null,
    standardRateEstimateUsd: measured
      ? Math.round(trials.reduce((n, t) => n + t.standardRateEstimateUsd, 0) * 1e6) / 1e6 : null,
    effectiveConfigDigest: report[variants[0]].effectiveConfigDigest,
    evaluatorDigest: report.evaluatorDigest, hostSourceDigest: report.hostSourceDigest,
    toolImplementationDigest: report.toolImplementationDigest, planDigest: report.planDigest,
    trials,
  };
}
