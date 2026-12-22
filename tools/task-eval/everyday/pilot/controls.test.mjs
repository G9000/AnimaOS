import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compare } from './controls.mjs';

const read = (path) =>
  JSON.parse(
    readFileSync(new URL('../' + path + '.json', import.meta.url), 'utf8'),
  );

function fixture() {
  const tasks = read('baseline/tasks');
  const search = read('baseline/everyday-discovery');
  const routes = read('routing/baseline');
  routes.sourceBaseline = routes.sourceCommit;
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

test('an unchanged replay covers both models and both sides', () => {
  const { run } = fixture();
  const result = run();
  assert.equal(result.trials, 80);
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
  Object.values(model.cases).find((item) => item.correct).correct = false;
  model.correct--;
  Object.values(model.cases)[0].modelCalls++;
  const result = run();
  assert.equal(result.flags.length, 4);
  assert.equal(result.passed, false);
});
