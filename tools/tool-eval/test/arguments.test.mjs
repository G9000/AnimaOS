import assert from 'node:assert/strict';
import { test } from 'node:test';

import { matchArguments, matchValue, normalizeString, toDate, toMinutes } from '../lib/arguments.mjs';

const passes = (actual, matcher) => assert.equal(matchValue(actual, matcher).pass, true, `${JSON.stringify(actual)} ~ ${JSON.stringify(matcher)}`);
const fails = (actual, matcher) => assert.equal(matchValue(actual, matcher).pass, false, `${JSON.stringify(actual)} !~ ${JSON.stringify(matcher)}`);

test('strings ignore case, spacing and light punctuation', () => {
  assert.equal(normalizeString('  New-York  City. '), 'new york city');
  passes('Main St.', 'main st');
  fails('Main Street', 'main st');
  passes('NYC', { oneOf: ['New York City', 'NYC'] });
});

test('numbers compare by value across types', () => {
  passes(5, 5);
  passes(5.0, 5);
  passes('5', 5);
  passes('1,250', 1250);
  fails(5.5, 5);
  passes(19.99, { number: { value: 20, tolerance: 0.01 } });
  fails('abc', { number: { value: 1 } });
});

test('booleans accept their string spellings', () => {
  passes('true', true);
  passes(false, false);
  fails('maybe', true);
});

test('dates and date-times compare by meaning', () => {
  assert.equal(toDate('2026-12-07T15:00:00+08:00'), '2026-12-07');
  passes('2026-12-07', { date: '2026-12-07' });
  passes('December 7, 2026', { date: '2026-12-07' });
  fails('2026-12-08', { date: '2026-12-07' });
  passes('2026-12-07T15:00:00+08:00', { dateTime: { wall: '2026-12-07T15:00' } });
  passes('2026-12-07 15:00', { dateTime: { wall: '2026-12-07T15:00' } });
  fails('2026-12-07T16:00:00', { dateTime: { wall: '2026-12-07T15:00' } });
  passes('2026-12-07T07:00:00Z', { dateTime: { instant: '2026-12-07T15:00:00+08:00' } });
  passes('2026-12-07T15:10', { dateTime: { wall: '2026-12-07T15:00', toleranceMinutes: 15 } });
});

test('durations convert units', () => {
  assert.equal(toMinutes('1.5 hours'), 90);
  assert.equal(toMinutes('1h30m'), 90);
  assert.equal(toMinutes('PT1H30M'), 90);
  assert.equal(toMinutes(2, 'hours'), 120);
  passes('90 minutes', { minutes: { value: 90 } });
  passes(5400, { minutes: { value: 90, unit: 'seconds' } });
  fails('an hour', { minutes: { value: 60 } });
});

test('collections: order matters unless unordered; object key order never does', () => {
  passes(['a', 'b'], ['a', 'b']);
  fails(['b', 'a'], ['a', 'b']);
  passes(['b', 'a'], { unordered: ['a', 'b'] });
  passes({ y: 2, x: 1 }, { x: 1, y: 2 });
  fails({ x: 1 }, { x: 1, y: 2 });
});

test('text matchers', () => {
  passes('Remember: Alex prefers tea', { contains: 'prefers tea' });
  passes('Alex prefers green tea', { containsAll: ['alex', 'tea'] });
  passes('report-2026.md', { regex: '^report-\\d{4}\\.md$' });
  fails('report.md', { regex: '^report-\\d{4}\\.md$' });
  fails(undefined, { any: true });
  passes(undefined, { absent: true });
});

test('argument objects: required, optional, extra and inconclusive', () => {
  const expected = { title: 'Dentist', location: { contains: 'clinic', optional: true } };
  assert.equal(matchArguments({ title: 'dentist' }, expected).pass, true);
  assert.equal(matchArguments({ title: 'dentist', location: 'Main St Clinic' }, expected).pass, true);
  assert.equal(matchArguments({ title: 'dentist', location: 'home' }, expected).pass, false);
  assert.equal(matchArguments({ location: 'clinic' }, expected).pass, false);
  assert.equal(matchArguments({ title: 'dentist', notes: 'x' }, expected, { allowExtra: false }).pass, false);
  assert.equal(matchArguments({ title: 'dentist', notes: 'x' }, expected).pass, true);
  const truncated = matchArguments(null, expected);
  assert.equal(truncated.pass, false);
  assert.equal(truncated.inconclusive, true);
  assert.equal(matchValue('x', { oneOf: ['x'], contains: 'x' }).pass, false, 'ambiguous matcher is rejected');
});
