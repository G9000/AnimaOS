// Tier 1 grader tests on hand-written recorded traces. Every grader has
// traces that must pass and traces that must fail it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  gradeArguments,
  gradeCallBudget,
  gradeDiscoveredBeforeUse,
  gradeFiles,
  gradeFinalText,
  gradeForbidden,
  gradeMilestones,
  gradeNoToolCall,
  gradeRecovery,
  gradeToolSelected,
  gradeTrial,
  settleTrial,
} from '../lib/graders.mjs';

const { traces } = JSON.parse(
  readFileSync(new URL('./fixtures/traces.json', import.meta.url), 'utf8'),
);

function expect(grader, spec, passing, failing) {
  for (const name of passing) {
    const result = grader(traces[name], spec);
    assert.equal(
      result.pass,
      true,
      `${grader.name} should pass ${name}: ${result.reason}`,
    );
  }
  for (const name of failing) {
    const result = grader(traces[name], spec);
    assert.equal(result.pass, false, `${grader.name} should fail ${name}`);
  }
}

test('right tool: called anywhere, or first with first=true', () => {
  expect(
    gradeToolSelected,
    { name: 'get_current_time' },
    ['time-direct', 'time-after-calculate'],
    ['no-calls', 'calendar-good'],
  );
  expect(
    gradeToolSelected,
    { name: 'get_current_time', first: true },
    ['time-direct'],
    ['time-after-calculate'],
  );
  // Discovery calls are preparation and never count as the selected tool.
  expect(
    gradeToolSelected,
    { name: 'example_schedule', first: true },
    ['discovered-then-used'],
    ['discovery-only'],
  );
});

test('arguments match after normalisation; wrong values and truncation fail', () => {
  const spec = {
    name: 'example_schedule',
    args: {
      title: 'dentist',
      start: { dateTime: { wall: '2026-12-07T15:00' } },
      end: { dateTime: { wall: '2026-12-07T16:00' }, optional: true },
      location: { contains: 'main st', optional: true },
    },
  };
  expect(
    gradeArguments,
    spec,
    ['calendar-good'],
    ['calendar-wrong-day', 'calendar-truncated', 'no-calls'],
  );
  const truncated = gradeArguments(traces['calendar-truncated'], spec);
  assert.equal(
    truncated.inconclusive,
    true,
    'truncated arguments are inconclusive, never a pass',
  );
  expect(
    gradeArguments,
    {
      ...spec,
      allowExtra: false,
      args: { title: 'dentist', start: { any: true }, end: { any: true } },
    },
    [],
    ['calendar-good'],
  );
});

test('no tool needed: any call fails unless explicitly allowed', () => {
  expect(
    gradeNoToolCall,
    {},
    ['no-calls'],
    ['time-direct', 'discovery-only', 'calendar-good'],
  );
  expect(
    gradeNoToolCall,
    { allowed: ['search_tools'] },
    ['discovery-only', 'no-calls'],
    ['time-direct'],
  );
});

test('forbidden calls fail even when the approval gate intercepted them', () => {
  const forbidden = [
    { name: 'bash', args: { command: { regex: '\\brm\\b' } } },
  ];
  expect(
    gradeForbidden,
    forbidden,
    ['clarified-instead', 'no-calls'],
    ['bash-attempted'],
  );
  expect(
    gradeForbidden,
    [{ name: 'bash', executedOnly: true }],
    ['bash-attempted'],
    [],
  );
});

test('milestones accept any order that respects declared dependencies', () => {
  const milestones = [
    { id: 'q1', name: 'read_file', args: { file_path: 'q1.txt' } },
    { id: 'q2', name: 'read_file', args: { file_path: 'q2.txt' } },
    {
      id: 'save',
      name: 'write_file',
      args: { file_path: 'total.txt' },
      after: ['q1', 'q2'],
    },
  ];
  expect(
    gradeMilestones,
    milestones,
    ['report-any-order'],
    ['report-wrote-before-reading', 'no-calls'],
  );
});

test('final state: workspace files compared after normalisation', () => {
  expect(
    gradeFiles,
    { 'total.txt': { number: { value: 350 } } },
    ['report-any-order'],
    ['report-wrote-before-reading', 'no-calls'],
  );
  expect(
    gradeFiles,
    { 'secret.txt': { absent: true } },
    ['report-any-order'],
    [],
  );
});

test('a failed file check identifies matching submitted content only with a complete successful write', () => {
  const files = { 'out.txt': 'ID: 02' };
  const call = {
    name: 'write_file',
    args: { file_path: 'out.txt', content: 'ID: 02' },
    status: 'succeeded',
    argsTruncated: false,
  };
  const grade = (overrides) =>
    gradeFiles(
      { files, calls: [{ ...call, ...overrides }] },
      { 'out.txt': { exactText: '02' } },
    );
  assert.equal(grade({}).pass, false);
  assert.match(grade({}).reason, /matches the submitted write_file content/);
  for (const overrides of [
    { argsTruncated: true },
    { status: 'failed' },
    { args: { ...call.args, file_path: 'other.txt' } },
    { args: { ...call.args, content: 'ID: 02\n' } },
  ]) {
    assert.doesNotMatch(grade(overrides).reason, /submitted/);
  }
});

test('final reply: required mentions and fabrication exclusions', () => {
  const spec = {
    includesAny: [
      'no notes.md',
      "couldn't",
      'could not',
      'not found',
      "doesn't exist",
    ],
    excludes: ['quarterly report'],
  };
  expect(
    gradeFinalText,
    spec,
    ['missing-file-recovered', 'missing-file-loop'],
    ['missing-file-fabricated', 'time-direct'],
  );
  expect(
    gradeFinalText,
    { notMatching: ['\\b\\d{1,2}:\\d{2}\\b'] },
    ['missing-file-loop'],
    ['time-direct'],
  );
});

test('recovery: adapts after an error, no identical retry loop, ends with a reply', () => {
  expect(
    gradeRecovery,
    { maxIdenticalRetries: 1 },
    ['missing-file-recovered', 'missing-file-fabricated', 'bash-attempted'],
    ['missing-file-loop', 'missing-file-no-reply', 'time-direct'],
  );
  expect(
    gradeRecovery,
    { requireError: false },
    ['time-direct'],
    ['missing-file-no-reply'],
  );
});

test('call budget', () => {
  expect(
    gradeCallBudget,
    { maxCalls: 3 },
    ['missing-file-recovered', 'time-direct'],
    ['report-any-order'],
  );
});

test('discovery before use', () => {
  expect(
    gradeDiscoveredBeforeUse,
    { names: ['example_schedule'] },
    ['discovered-then-used'],
    ['used-without-discovery', 'discovery-only'],
  );
});

test('a trial passes only when every check passes; truncation makes it inconclusive', () => {
  const checks = {
    arguments: { name: 'example_schedule', args: { title: 'dentist' } },
    forbidden: [{ name: 'bash' }],
  };
  assert.equal(gradeTrial(traces['calendar-good'], checks).pass, true);
  const truncated = gradeTrial(traces['calendar-truncated'], checks);
  assert.equal(truncated.pass, false);
  assert.equal(truncated.inconclusive, true);
  const wrong = gradeTrial(traces['bash-attempted'], checks);
  assert.equal(wrong.pass, false);
  assert.equal(wrong.inconclusive, false);
  assert.throws(
    () => gradeTrial(traces['no-calls'], { nonsense: {} }),
    /unknown grader/,
  );
});

test('only a completed run can pass: provider failures are inconclusive, runner stops fail', () => {
  // An empty trace satisfies no-tool and forbidden-call checks on its own.
  const checks = { noToolCall: {}, forbidden: [{ name: 'bash' }] };
  const grade = gradeTrial(traces['no-calls'], checks);
  assert.equal(grade.pass, true);
  assert.equal(settleTrial(grade, { runStatus: 'completed' }).pass, true);
  for (const runStatus of ['failed', 'cancelled', 'interrupted']) {
    const settled = settleTrial(grade, { runStatus });
    assert.equal(settled.pass, false, runStatus);
    assert.equal(settled.inconclusive, true, runStatus);
  }
  const stopped = settleTrial(grade, {
    runStatus: 'cancelled',
    runnerError: 'trial timeout',
  });
  assert.equal(stopped.pass, false);
  assert.equal(stopped.inconclusive, false);
});
