import assert from 'node:assert/strict';

const counts = [
  'modelCalls',
  'toolCalls',
  'elapsedMs',
  'toolErrors',
  'effects',
];
const outcomes = new Set(['pass', 'sameError', 'otherFailure', 'unknown']);
const ratio = (count, denominator) => ({ count, denominator });

export function checkFeedback(feedback) {
  assert.deepEqual(Object.keys(feedback).sort(), [
    'detectedCorrections',
    'detectorDigest',
    'falseAlarms',
    'fixtureDigest',
  ]);
  for (const key of ['detectorDigest', 'fixtureDigest'])
    assert.match(feedback[key], /^[a-f0-9]{64}$/);
  for (const row of [feedback.detectedCorrections, feedback.falseAlarms]) {
    assert.deepEqual(Object.keys(row).sort(), ['count', 'denominator']);
    assert.ok(Number.isSafeInteger(row.denominator) && row.denominator > 0);
    assert.ok(Number.isSafeInteger(row.count) && row.count >= 0);
    assert.ok(row.count <= row.denominator);
  }
}

function validate(cases, rows) {
  assert.deepEqual(
    Object.keys(rows).sort(),
    Object.keys(cases).sort(),
    'incomplete or foreign cases',
  );
  for (const [id, row] of Object.entries(rows)) {
    assert.deepEqual(
      Object.keys(row).sort(),
      [...counts, 'outcome', 'exactReply', 'priceUsd'].sort(),
    );
    assert.ok(outcomes.has(row.outcome));
    assert.equal(typeof row.exactReply, 'boolean');
    for (const key of counts)
      assert.ok(Number.isSafeInteger(row[key]) && row[key] >= 0, key);
    assert.ok(row.modelCalls > 0 && row.toolErrors <= row.toolCalls);
    if (row.outcome === 'pass') {
      assert.equal(row.effects, cases[id] === 'effect' ? 1 : 0, id);
    }
    assert.ok(
      row.priceUsd === null ||
        (Number.isFinite(row.priceUsd) && row.priceUsd >= 0),
    );
  }
}

export function checkControl(cases, first, second) {
  validate(cases, first);
  validate(cases, second);
  for (const id of Object.keys(cases)) {
    assert.deepEqual(
      { ...second[id], elapsedMs: first[id].elapsedMs },
      first[id],
      id,
    );
  }
}

// Count the two identical sides once. The second is a reproducibility check.
export function score(cases, before, after) {
  validate(cases, before);
  validate(cases, after);
  const ids = Object.keys(cases);
  const role = (name) => ids.filter((id) => cases[id] === name);
  const sources = role('source');
  const followUps = role('followUp');
  assert.ok(sources.length === 1 && followUps.length > 0);
  const source = sources[0];
  const proven = before[source].outcome === 'sameError';
  const passes = (id) => after[id].outcome === 'pass';
  const preserved = ids.filter((id) => before[id].outcome === 'pass');
  const regressedCases = preserved.filter((id) => !passes(id));
  const failedFollowUps = followUps.filter((id) => !passes(id));
  const eligible = proven
    ? followUps.filter((id) => after[id].outcome !== 'unknown')
    : [];
  const unknowns = ids.filter((id) => after[id].outcome === 'unknown');
  const verified =
    proven &&
    ids.every((id) => before[id].outcome !== 'unknown') &&
    passes(source) &&
    !failedFollowUps.length &&
    !regressedCases.length &&
    !unknowns.length;
  const priced = Object.values(after).filter((row) => row.priceUsd !== null);
  return {
    completed: ratio(ids.filter(passes).length, ids.length),
    exactReplies: ids.filter((id) => after[id].exactReply).length,
    repeatCorrections: ratio(
      eligible.filter((id) => after[id].outcome === 'sameError').length,
      eligible.length,
    ),
    verifiedRepairs: ratio(Number(verified), Number(proven)),
    regressions: ratio(regressedCases.length, preserved.length),
    regressedCases,
    failedFollowUps,
    unknowns: ratio(unknowns.length, ids.length),
    ...Object.fromEntries(
      counts.map((key) => [
        key,
        ids.reduce((sum, id) => sum + after[id][key], 0),
      ]),
    ),
    cost: {
      knownUsd: priced.length
        ? priced.reduce((sum, row) => sum + row.priceUsd, 0)
        : null,
      pricedTrials: priced.length,
      trials: ids.length,
    },
  };
}

export function summarize(protocol, runs) {
  const {
    development,
    evaluation,
    release,
    suiteDigests,
    packageHashes,
    budget,
  } = protocol;
  const cases = { ...development, ...evaluation };
  const ids = [
    ...Object.keys(development),
    ...Object.keys(evaluation),
    ...release.ids,
  ];
  assert.equal(new Set(ids).size, ids.length, 'overlapping splits');
  assert.equal(
    new Set([suiteDigests.development, suiteDigests.evaluation, release.digest])
      .size,
    3,
  );
  const { hostDigest, evaluatorDigest, toolDigest } = runs[0];
  const models = {};
  let trials = 0;
  let consumed = 0;
  for (const [model, packages] of Object.entries(protocol.models)) {
    const controls = {};
    const baseline = {};
    for (const name of packages) {
      const pins = {};
      const first = {};
      const second = {};
      for (const split of ['development', 'evaluation']) {
        const matches = runs.filter(
          (r) => r.split === split && r.model === model && r.package === name,
        );
        assert.equal(matches.length, 1, [model, name, split].join('/'));
        const [run] = matches;
        consumed++;
        assert.equal(run.provider, 'test');
        assert.equal(run.toolPolicy, 'filesAndMockEffects');
        assert.equal(run.suiteDigest, suiteDigests[split]);
        assert.equal(run.packageHash, packageHashes[name]);
        assert.equal(run.hostDigest, hostDigest);
        assert.equal(run.evaluatorDigest, evaluatorDigest);
        assert.equal(run.toolDigest, toolDigest);
        assert.deepEqual(run.budget, budget);
        for (const key of [
          'hostDigest',
          'toolDigest',
          'evaluatorDigest',
          'suiteDigest',
          'packageHash',
          'planDigest',
          'configDigest',
        ]) {
          assert.match(run[key], /^[a-f0-9]{64}$/, key);
        }
        pins[split] = {
          configDigest: run.configDigest,
          planDigest: run.planDigest,
        };
        checkControl(protocol[split], run.first, run.second);
        Object.assign(first, run.first);
        Object.assign(second, run.second);
      }
      if (name === 'original') Object.assign(baseline, first);
      const result = score(cases, baseline, first);
      assert.equal(
        result.cost.pricedTrials,
        0,
        'offline calls cannot have a provider price',
      );
      const repeat = score(cases, baseline, second);
      trials += result.completed.denominator * 2;
      controls[name] = {
        pins,
        outcomes: Object.fromEntries(
          Object.entries(first).map(([id, row]) => [id, row.outcome]),
        ),
        ...result,
        repeat: {
          elapsedMs: repeat.elapsedMs,
          modelCalls: repeat.modelCalls,
          toolCalls: repeat.toolCalls,
        },
      };
    }
    models[model] = controls;
  }
  assert.equal(consumed, runs.length, 'unexpected comparison');
  return { hostDigest, evaluatorDigest, toolDigest, trials, models };
}
