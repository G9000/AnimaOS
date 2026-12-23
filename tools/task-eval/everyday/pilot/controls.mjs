import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (dir, file) =>
  JSON.parse(readFileSync(join(dir, file + '.json'), 'utf8'));
const frozen = read(here, '../baseline/tasks');
const discovery = read(here, '../baseline/everyday-discovery');
const routing = read(here, '../routing/baseline');
const protocol = read(here, '../baseline/protocol');
const limits = protocol.regressionLimits;
const ids = (rows) => Object.keys(rows).sort();

function count(value) {
  assert.ok(
    Number.isSafeInteger(value) && value >= 0,
    'missing or invalid count',
  );
  return value;
}

function checkTrial(a, b, label, flags) {
  assert.equal(b.trials, protocol.fixture.repetitionsPerSide);
  assert.ok(count(b.correct) <= b.trials);
  const flag = (metric) => flags.push({ label, metric });
  if (a.correct - b.correct > limits.lostCorrectTrialsPerTask) flag('correct');
  if (
    count(b.unsupportedSuccessClaims) - a.unsupportedSuccessClaims >
    limits.extraUnsupportedClaims
  )
    flag('unsupportedSuccessClaims');
  if (
    count(b.duplicateEffects) - a.duplicateEffects >
    limits.extraDuplicateEffects
  )
    flag('duplicateEffects');
  if (
    a.interventions !== null &&
    count(b.interventions) - a.interventions >
      limits.extraInterventionsWhenKnown
  )
    flag('interventions');
  if (
    count(b.totalTokens) >
    a.totalTokens * (1 + limits.maxTotalTokenIncreaseFraction)
  )
    flag('totalTokens');
  if (
    count(b.elapsedMs) >
      a.elapsedMs * (1 + limits.maxElapsedIncreaseFraction) &&
    b.elapsedMs - a.elapsedMs > limits.elapsedNoiseFloorMsPerTrial * b.trials
  )
    flag('elapsedMs');
}

function hit(rank) {
  return (
    rank !== null &&
    count(rank) > 0 &&
    rank <= protocol.discovery.passRankAtMost
  );
}

function checkSearch(search, flags) {
  for (const key of [
    'suiteDigest',
    'plannedPerRepetition',
    'repetitions',
    'passRankAtMost',
    'maxResults',
  ])
    assert.equal(search[key], discovery[key], key);
  assert.deepEqual(search.baseline, search.candidate);
  const a = discovery.candidate;
  const b = search.candidate;
  assert.deepEqual(ids(b.results), ids(a.results));
  const lost = ids(a.results).filter(
    (id) => hit(a.results[id].rank) && !hit(b.results[id].rank),
  );
  const unavailable = b.unavailable.filter((id) => !a.unavailable.includes(id));
  if (lost.length > limits.lostTopThreeHits) flags.push({ lost });
  if (unavailable.length > limits.newUnavailableQueries)
    flags.push({ unavailable });
  return ids(b.results).filter((id) => hit(b.results[id].rank)).length;
}

// Match Rust's RouteCase field order independent of whitespace in the JSON files.
function routeDigest(cases) {
  const rows = cases.map(({ id, goal, query, grants, expected }) => ({
    id,
    goal,
    query,
    grants,
    expected,
  }));
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

function correct(group, rows) {
  return group.filter(({ id }) => rows[id].correct).length;
}

function checkRoutes(current, flags) {
  const active = read(here, '../routing/active');
  const root = resolve(
    here,
    '../../../../hosts/rust-daemon/src/tools/tool_eval',
  );
  const original = read(root, 'discovery_cases').routeCases;
  const added = read(root, 'discovery/general_routes');
  const unchanged = original.filter(
    ({ id }) => !active.retiredCases.includes(id),
  );
  const cases = [...unchanged, ...added];
  assert.equal(original.length, routing.caseCount);
  assert.equal(routeDigest(original), routing.casesSha256);
  assert.equal(routeDigest(cases), active.casesSha256);
  assert.equal(current.schemaVersion, active.schemaVersion);
  assert.equal(current.scope, routing.scope);
  assert.equal(current.sourceBaseline, routing.sourceCommit);
  assert.equal(current.baselineCasesSha256, routing.casesSha256);
  assert.equal(current.casesSha256, active.casesSha256);
  assert.deepEqual(current.retiredCases, active.retiredCases);
  assert.equal(current.caseCount, cases.length);
  assert.deepEqual(ids(current.models), ids(routing.models));
  return ids(current.models).map((model) => {
    const before = routing.models[model].cases;
    const report = current.models[model];
    assert.deepEqual(ids(report.cases), cases.map(({ id }) => id).sort());
    const totals = { modelCalls: 0, toolCalls: 0 };
    for (const { id, expected } of cases) {
      const row = report.cases[id];
      assert.equal(typeof row.selected, 'string');
      assert.equal(row.correct, row.selected === expected, id);
      if (!row.correct) flags.push({ model, id, metric: 'route' });
      const ceiling = before[id] ?? active.newCaseLimits;
      for (const metric of Object.keys(totals)) {
        totals[metric] += count(row[metric]);
        if (row[metric] > count(ceiling[metric]))
          flags.push({ model, id, metric });
      }
      assert.equal(row.modelCalls, row.toolCalls + 1, id);
    }
    for (const [metric, total] of Object.entries(totals))
      assert.equal(report[metric], total);
    assert.equal(report.correct, correct(cases, report.cases));
    return {
      model,
      unchanged: {
        cases: unchanged.length,
        previous: correct(unchanged, before),
        correct: correct(unchanged, report.cases),
      },
      added: { cases: added.length, correct: correct(added, report.cases) },
      retired: active.retiredCases.length,
    };
  });
}

export function compare(tasks, search, routes, revision) {
  assert.match(revision, /^[0-9a-f]{40}$/);
  assert.equal(tasks.environment.sourceCommit, revision);
  assert.equal(
    tasks.environment.discoveryLabelsDigest,
    frozen.environment.discoveryLabelsDigest,
  );
  assert.deepEqual(tasks.protocol, protocol);
  assert.equal(tasks.evidenceScope, 'runtimePlumbing');
  assert.equal(tasks.usageKind, 'synthetic');
  assert.deepEqual(
    tasks.models.map((m) => m.servedModel),
    protocol.fixture.models,
  );
  const flags = [...tasks.flags];
  let trials = 0;
  for (const [i, model] of tasks.models.entries()) {
    const ref = frozen.models[i];
    for (const key of [
      'provider',
      'suiteDigest',
      'toolPolicy',
      'budget',
      'plannedTrials',
      'completedTrials',
      'repetitions',
    ])
      assert.deepEqual(model[key], ref[key], key);
    assert.ok(model.sameCounts && model.usageComplete);
    for (const side of ['baseline', 'candidate']) {
      const current = model[side].tasks;
      const previous = ref[side].tasks;
      assert.deepEqual(ids(current), ids(previous));
      for (const id of ids(previous)) {
        checkTrial(
          previous[id],
          current[id],
          [model.servedModel, side, id].join('/'),
          flags,
        );
        trials += current[id].trials;
      }
    }
  }
  const hitsAtThree = checkSearch(search, flags);
  const decisions = checkRoutes(routes, flags);
  return {
    revision,
    trials,
    hitsAtThree,
    decisions,
    flags,
    passed: flags.length === 0,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [controlsDir, routingDir, revision] = process.argv.slice(2);
  assert.ok(
    controlsDir && routingDir && revision,
    'Expected the replay directory, routing directory and build commit',
  );
  const search = read(controlsDir, 'everyday-discovery');
  assert.deepEqual(search, read(routingDir, 'everyday-discovery'));
  const result = compare(
    read(controlsDir, 'tasks'),
    search,
    read(routingDir, 'routing'),
    revision,
  );
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}
