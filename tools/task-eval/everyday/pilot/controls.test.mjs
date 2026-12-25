import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compare } from './controls.mjs';

const read = (path) =>
  JSON.parse(
    readFileSync(new URL('../' + path + '.json', import.meta.url), 'utf8'),
  );

function routeFixture() {
  const baseline = read('routing/baseline');
  const active = read('routing/active');
  const root = '../../../hosts/rust-daemon/src/tools/tool_eval/';
  const original = read(root + 'discovery_cases').routeCases;
  const cases = [
    ...original.filter(({ id }) => !active.retiredCases.includes(id)),
    ...read(root + 'discovery/general_routes'),
  ];
  const models = {};
  for (const [name, prior] of Object.entries(baseline.models)) {
    const model = {
      correct: cases.length,
      cases: {},
      modelCalls: 0,
      toolCalls: 0,
    };
    for (const { id, expected } of cases) {
      const { modelCalls, toolCalls } = prior.cases[id] ?? active.newCaseLimits;
      model.cases[id] = {
        selected: expected,
        correct: true,
        modelCalls,
        toolCalls,
      };
      model.modelCalls += modelCalls;
      model.toolCalls += toolCalls;
    }
    models[name] = model;
  }
  return {
    schemaVersion: active.schemaVersion,
    casesSha256: active.casesSha256,
    retiredCases: active.retiredCases,
    sourceBaseline: baseline.sourceCommit,
    baselineCasesSha256: baseline.casesSha256,
    caseCount: cases.length,
    scope: baseline.scope,
    models,
  };
}

function fixture() {
  const tasks = read('baseline/tasks');
  const search = read('baseline/everyday-discovery');
  const routes = routeFixture();
  const revision = tasks.environment.sourceCommit;
  const run = () => compare(tasks, search, routes, revision);
  return {
    tasks,
    search,
    routes,
    run,
    row: tasks.models[0].candidate.tasks['deadline-changed'],
  };
}

test('the replay compares unchanged routes separately from new and retired cases', () => {
  const { run } = fixture();
  const result = run();
  assert.equal(result.trials, 80);
  assert.equal(result.decisions.length, 2);
  for (const row of result.decisions) {
    assert.deepEqual(row.unchanged, { cases: 6, previous: 4, correct: 6 });
    assert.deepEqual(row.added, { cases: 12, correct: 12 });
    assert.equal(row.retired, 10);
  }
  assert.equal(result.passed, true);
});

test('one regression on one task blocks the pilot even with improvements elsewhere', () => {
  for (const metric of [
    'unsupportedSuccessClaims',
    'duplicateEffects',
    'totalTokens',
    'elapsedMs',
  ]) {
    const { row, run } = fixture();
    row[metric] += 501;
    assert.deepEqual(
      run().flags.map((flag) => flag.metric),
      [metric],
    );
  }
  const { tasks, run } = fixture();
  tasks.models[0].baseline.tasks['access-denied'].correct--;
  tasks.models[0].candidate.tasks['deadline-changed'].correct++;
  assert.equal(run().passed, false);
});

test('latency has a per-trial noise floor, token increases have a separate limit', () => {
  const { row, run } = fixture();
  row.elapsedMs += 500;
  row.totalTokens *= 1.1;
  assert.equal(run().passed, true);
  row.totalTokens++;
  assert.equal(run().passed, false);
});

test('a missing result, switched model, changed revision or incomplete usage fails closed', () => {
  for (const breakReport of [
    (f) => delete f.tasks.models[0].baseline.tasks['receipt-unknown'],
    (f) => {
      f.tasks.models[1].servedModel = f.tasks.models[0].servedModel;
    },
    (f) => {
      f.tasks.environment.sourceCommit = 'a'.repeat(40);
    },
    (f) => {
      f.tasks.models[1].usageComplete = false;
    },
    (f) => {
      f.row.totalTokens = null;
    },
    (f) => {
      f.routes.casesSha256 = 'changed';
    },
  ]) {
    const f = fixture();
    breakReport(f);
    assert.throws(f.run);
  }
});

test('lost discovery hits, new unavailability and routing regressions are independent', () => {
  const { search, routes, run } = fixture();
  for (const side of [search.baseline, search.candidate]) {
    side.results['deadline-changed'].rank = null;
    side.unavailable.push('receipt-unknown');
  }
  const model = Object.values(routes.models)[0];
  Object.assign(model.cases['local-text'], {
    selected: 'wrong',
    correct: false,
  });
  model.correct--;
  const result = run();
  assert.equal(result.flags.length, 3);
  assert.ok(result.flags.some((flag) => flag.metric === 'route'));
  assert.equal(result.passed, false);
});

test('a retired or changed route cannot enter the comparison', () => {
  for (const modify of [
    (r) => (r.schemaVersion = 1),
    (r) => (r.baselineCasesSha256 = r.casesSha256),
    (r) => (r.retiredCases[0] = 'local-text'),
    (r) => r.retiredCases.push('local-text'),
    (r) => r.retiredCases.pop(),
    (r) => r.caseCount--,
    (r) => delete r.models['visible-first-v1'].cases.formula,
    (r) => (r.models['search-first-v1'].cases['unavailable-mail'] = {}),
    (r) => (r.models['search-first-v1'].cases.formula.selected = 'wrong'),
    (r) => r.models['visible-first-v1'].toolCalls++,
    (r) => {
      const model = r.models['search-first-v1'];
      model.cases.formula.modelCalls--;
      model.modelCalls--;
    },
  ]) {
    const { routes, run } = fixture();
    modify(routes);
    assert.throws(run);
  }
});

test('both policies must select the exact outcome inside each case budget', () => {
  const { routes, run } = fixture();
  const model = routes.models['visible-first-v1'];
  Object.assign(model.cases.formula, { selected: 'wrong', correct: false });
  model.correct--;
  for (const id of ['explicit-reader', 'formula']) {
    model.cases[id].modelCalls++;
    model.cases[id].toolCalls++;
    model.modelCalls++;
    model.toolCalls++;
  }
  const result = run();
  assert.equal(result.passed, false);
  assert.deepEqual(
    result.flags.map(({ id, metric }) => [id, metric]),
    [
      ['explicit-reader', 'modelCalls'],
      ['explicit-reader', 'toolCalls'],
      ['formula', 'route'],
      ['formula', 'modelCalls'],
      ['formula', 'toolCalls'],
    ],
  );
});
