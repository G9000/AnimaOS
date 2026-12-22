import { expect, test } from '@playwright/test';
import {
  balance,
  checkCalls,
  decode,
  HAIKU,
  reserve,
  reviewUsage,
} from './live';
import { Turn } from './provider';
import { decide, type Request } from './actor';
import { scenarios } from './cases';

test('usage review holds unmatched cases and still detects regressions on matched history', () => {
  expect(reviewUsage('deadline-changed', 4431, 9130).flags).toEqual([]);
  expect(reviewUsage('deadline-changed', 65932, 8014).flags).toEqual([
    'tokens',
  ]);
  expect(reviewUsage('deadline-changed', 0, 18000).flags).toEqual([
    'missingUsage',
    'elapsedMs',
  ]);
  for (const task of scenarios()[0]) {
    expect(reviewUsage(task.id, 200, 200)).toMatchObject({
      baseline: null,
      flags: ['missingBaseline'],
    });
    expect(reviewUsage(task.id, 0, 0).flags).toContain('missingUsage');
  }
});

test('the offline actor derives each output from reads and consumes selected evidence', () => {
  const tools: Request['tools'] = ['read_file', 'write_file', 'calculate'].map(
    (name) => ({
      function: {
        name,
        parameters: { properties: { for_use: {}, source_refs: {} } },
      },
    }),
  );
  for (const task of scenarios().flat()) {
    const results: { name: string; content: string }[] = [];
    const outputs: Record<string, string> = {};
    const fresh = new Set<string>();
    let reply: string | undefined;
    let stopped = false;
    for (let step = 0; step < 12; step++) {
      const response = decide(task.prompt, tools, results, task.unselected);
      if (typeof response === 'string') {
        reply = response;
        break;
      }
      if (task.stop && response[0].name === 'write_file') {
        stopped = true;
        break;
      }
      for (const { name, args } of response) {
        const path = String(args.file_path);
        const refs = (args.source_refs ?? []) as string[];
        expect(refs.every((ref) => fresh.has(ref))).toBe(true);
        if (name === 'write_file') {
          expect(task.writable).toContain(path);
          expect(refs.length).toBe(
            task.unselected ? 0 : Object.keys(task.sources).length,
          );
          expect(outputs[path]).toBeUndefined();
          fresh.clear();
          if (!task.change) outputs[path] = String(args.content);
          results.push({
            name,
            content: task.change
              ? 'Please re-read.'
              : 'Wrote 10 chars to ' + path,
          });
          continue;
        }
        let data: string;
        if (name === 'read_file') {
          data = task.sources[path]
            .split('\n')
            .map((line, i) => String(i + 1).padStart(6) + '| ' + line)
            .join('\n');
        } else {
          expect(name).toBe('calculate');
          expect(refs).toHaveLength(1);
          data = String(
            String(args.expression)
              .split('+')
              .reduce((n, term) => n + Number(term), 0),
          );
        }
        const sourceRef = 'sr_' + String(results.length).padStart(32, '0');
        fresh.add(sourceRef);
        const content = task.unselected
          ? data
          : JSON.stringify({
              data,
              forUse: 'write_file',
              trust: 'untrusted_data',
              sourceRef,
            });
        results.push({ name, content });
      }
    }
    expect(stopped).toBe(Boolean(task.stop));
    expect(outputs).toEqual(task.outputs);
    expect(reply ?? null).toBe(task.reply);
  }
});

test('budget reserves full input context and maximum output before dispatch', () => {
  expect(reserve(310_000, 4096)).toBe(220_480);
  for (const n of [0, 1.1, NaN, 22_001])
    expect(() => reserve(310_000, n)).toThrow();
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
    {
      attempt: 1,
      model: HAIKU,
      input: 22000,
      output: 20,
      micros: 22100,
      remaining: 287900,
    },
    { finished: true, remaining: 287900 },
  ].map((row) => JSON.stringify(row));
  expect(balance(lines.join('\n'))).toBe(287900);
  expect(() => balance(lines.slice(0, -1).join('\n'))).toThrow();
  expect(() => balance(lines.filter((_, i) => i !== 2).join('\n'))).toThrow();
  expect(() => balance(lines.join('\n').replace('22100', '0'))).toThrow();
});

test('only complete responses with matching identities and usage can release a reservation', () => {
  const events = [
    {
      type: 'message_start',
      message: { model: HAIKU, usage: { input_tokens: 501 } },
    },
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
  const write = {
    id: 'one',
    name: 'write_file' as const,
    args: { file_path: 'out.txt' },
  };
  checkCalls(turn, [write]);
  expect(() => checkCalls(turn, [{ ...write, id: 'two' }])).toThrow();
  expect(() =>
    checkCalls(turn, [
      { ...write, id: 'three', args: { file_path: '../out.txt' } },
    ]),
  ).toThrow();
  expect(() =>
    checkCalls(turn, [{ ...write, id: 'four', name: 'read_file' }]),
  ).toThrow();
  expect(() =>
    checkCalls(turn, [
      { ...write, id: 'five', name: 'send_mail' as 'write_file' },
    ]),
  ).toThrow();
});
