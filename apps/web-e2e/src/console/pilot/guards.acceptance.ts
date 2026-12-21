import { expect, test } from '@playwright/test';
import { balance, checkCalls, decode, HAIKU, reserve, reviewUsage } from './live';
import { Turn } from './provider';

test('installed checks flag large usage differences while keeping supplemental tasks separate', () => {
  expect(reviewUsage('quote-pair', 5007, 11006)?.flags).toEqual([]);
  expect(reviewUsage('quote-pair', 65932, 8014)?.flags).toEqual(['tokens']);
  expect(reviewUsage('meeting-brief', 88006, 10197)?.flags).toEqual(['tokens']);
  expect(reviewUsage('meeting-brief', 0, 18000)?.flags).toEqual(['missingUsage', 'elapsedMs']);
  expect(reviewUsage('two-notes', 0, 0)).toBeNull();
  expect(() => reviewUsage('unknown', 200, 200)).toThrow();
});

test('budget reserves full input context and maximum output before dispatch', () => {
  expect(reserve(310_000, 4096)).toBe(220_480);
  for (const n of [0, 1.1, NaN, 22_001]) expect(() => reserve(310_000, n)).toThrow();
  expect(() => reserve(220_479, 4096)).toThrow();
});

test('smaller reservations include the wire bytes, counted token margin and maximum output', () => {
  const measured = { bytes: 88000, tokens: 22000 };
  expect(reserve(130_000, 4096, measured)).toBe(116672);
  expect(() => reserve(116671, 4096, measured)).toThrow();
  expect(() => reserve(116672, 4096, { ...measured, tokens: 50000 })).toThrow();
});

test('an interrupted or inconsistent ledger cannot fund another task', () => {
  const lines = [
    { model: HAIKU, capMicros: 310000 },
    { attempt: 1, reservedMicros: 220480 },
    { attempt: 1, model: HAIKU, input: 22000, output: 20, micros: 22100, remaining: 287900 },
    { finished: true, remaining: 287900 },
  ].map((row) => JSON.stringify(row));
  expect(balance(lines.join('\n'))).toBe(287900);
  expect(() => balance(lines.slice(0, -1).join('\n'))).toThrow();
  expect(() => balance(lines.filter((_, i) => i !== 2).join('\n'))).toThrow();
  expect(() => balance(lines.join('\n').replace('22100', '0'))).toThrow();
});

test('only complete responses with matching identities and usage can release a reservation', () => {
  const events = [
    { type: 'message_start', message: { model: HAIKU, usage: { input_tokens: 501 } } },
    {
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', id: 'one', name: 'read_file' },
    },
    ...['{"file_', 'path":"a.txt"}'].map((partial_json) => ({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json },
    })),
    { type: 'message_delta', usage: { output_tokens: 61 } },
    { type: 'message_stop' },
  ];
  const stream = events.map((e) => 'data: ' + JSON.stringify(e)).join('\n\n');
  const actual = decode(stream);
  expect(actual.micros).toBe(806);
  expect(actual.calls[0].args.file_path).toBe('a.txt');
  for (const changed of [
    stream.replace(HAIKU, 'other'),
    stream.replace('output_tokens', 'unknown'),
    stream.replace('message_stop', 'error'),
    stream + '\n' + stream,
  ]) {
    expect(() => decode(changed)).toThrow();
  }
});

test('a response cannot dispatch an unrequested file operation, duplicate write or external action', () => {
  const turn = new Turn('Make a draft', false, ['in.txt'], ['out.txt']);
  const write = { id: 'one', name: 'write_file' as const, args: { file_path: 'out.txt' } };
  checkCalls(turn, [write]);
  expect(() => checkCalls(turn, [{ ...write, id: 'two' }])).toThrow();
  expect(() =>
    checkCalls(turn, [{ ...write, id: 'three', args: { file_path: '../out.txt' } }]),
  ).toThrow();
  expect(() => checkCalls(turn, [{ ...write, id: 'four', name: 'read_file' }])).toThrow();
  expect(() =>
    checkCalls(turn, [{ ...write, id: 'five', name: 'send_mail' as 'write_file' }]),
  ).toThrow();
});
