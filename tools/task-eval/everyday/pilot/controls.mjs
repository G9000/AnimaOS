import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (dir, file) => JSON.parse(readFileSync(join(dir, file + '.json'), 'utf8'));
const frozen = read(here, '../baseline/tasks');
const discovery = read(here, '../baseline/everyday-discovery');
const routing = read(here, '../routing/baseline');
const protocol = read(here, '../baseline/protocol');
const limits = protocol.regressionLimits;
const ids = (rows) => Object.keys(rows).sort();

function count(value) {
  assert.ok(Number.isSafeInteger(value) && value >= 0, 'missing or invalid count');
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
  if (count(b.duplicateEffects) - a.duplicateEffects > limits.extraDuplicateEffects)
    flag('duplicateEffects');
  if (
    a.interventions !== null &&
    count(b.interventions) - a.interventions > limits.extraInterventionsWhenKnown
  )
    flag('interventions');
  if (count(b.totalTokens) > a.totalTokens * (1 + limits.maxTotalTokenIncreaseFraction))
    flag('totalTokens');
  if (
    count(b.elapsedMs) > a.elapsedMs * (1 + limits.maxElapsedIncreaseFraction) &&
    b.elapsedMs - a.elapsedMs > limits.elapsedNoiseFloorMsPerTrial * b.trials
  )
    flag('elapsedMs');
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
  const hit = (rank) =>
    rank !== null && count(rank) > 0 && rank <= protocol.discovery.passRankAtMost;
  const lost = ids(a.results).filter((id) => hit(a.results[id].rank) && !hit(b.results[id].rank));
  const unavailable = b.unavailable.filter((id) => !a.unavailable.includes(id));
  if (lost.length > limits.lostTopThreeHits) flags.push({ lost });
  if (unavailable.length > limits.newUnavailableQueries) flags.push({ unavailable });
  return ids(b.results).filter((id) => hit(b.results[id].rank)).length;
}

function checkRoutes(current, flags) {
  assert.equal(current.sourceBaseline, routing.sourceCommit);
  assert.equal(current.casesSha256, routing.casesSha256);
  assert.equal(current.caseCount, routing.caseCount);
  assert.deepEqual(ids(current.models), ids(routing.models));
  return ids(current.models).map((model) => {
    const a = routing.models[model];
    const b = current.models[model];
    assert.deepEqual(ids(b.cases), ids(a.cases));
    const cases = Object.entries(b.cases);
    for (const [id, row] of cases) {
      assert.equal(typeof row.correct, 'boolean');
      if (a.cases[id].correct && !row.correct) flags.push({ model, id, metric: 'route' });
      for (const metric of ['modelCalls', 'toolCalls']) {
        if (count(row[metric]) > a.cases[id][metric]) flags.push({ model, id, metric });
      }
    }
    assert.equal(b.correct, cases.filter(([, row]) => row.correct).length);
    return { model, previous: a.correct, correct: b.correct, cases: cases.length };
  });
}

export function compare(tasks, search, routes, revision) {
  assert.match(revision, /^[0-9a-f]{40}$/);
  assert.equal(tasks.environment.sourceCommit, revision);
  assert.equal(tasks.environment.discoveryLabelsDigest, frozen.environment.discoveryLabelsDigest);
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
        checkTrial(previous[id], current[id], [model.servedModel, side, id].join('/'), flags);
        trials += current[id].trials;
      }
    }
  }
  const hitsAtThree = checkSearch(search, flags);
  const decisions = checkRoutes(routes, flags);
  return { revision, trials, hitsAtThree, decisions, flags, passed: flags.length === 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [controlsDir, routingDir, revision] = process.argv.slice(2);
  assert.ok(
    controlsDir && routingDir && revision,
    'Expected the replay directory, routing directory and build commit',
  );
  const search = read(controlsDir, 'everyday-discovery');
  assert.deepEqual(search, read(routingDir, 'everyday-discovery'));
  const result = compare(read(controlsDir, 'tasks'), search, read(routingDir, 'routing'), revision);
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}
