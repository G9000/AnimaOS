import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { balance, checkCalls, decode, HAIKU, reserve } from './live';
import { Turn } from './provider';
import { decide, type Request } from './actor';
import { scenarios } from './cases';
import { digest, portablePilot } from './install';
import { freezeUsage, matchBaseline, reviewUsage, usagePlan } from './baseline';

test('portable checks require an explicit executable digest and fresh offline profiles', () => {
  const sha = 'ab'.repeat(32);
  const valid = {
    ANIMA_PILOT_BINARY: resolve('anima.exe'),
    ANIMA_PILOT_PORTABLE_SHA256: sha.toUpperCase(),
  };
  expect(portablePilot({})).toBeUndefined();
  expect(portablePilot(valid)).toEqual({ portableSha256: sha });
  for (const change of [
    { ANIMA_PILOT_BINARY: 'relative.exe' },
    { ANIMA_PILOT_PORTABLE_SHA256: 'bad' },
    { ANIMA_PILOT_PORTABLE_SHA256: '' },
    { ANIMA_PILOT_UPGRADE_BINARY: valid.ANIMA_PILOT_BINARY },
    { ANIMA_PILOT_UPGRADE_DIST: 'prior' },
    { ANIMA_PILOT_UPGRADE_REVISION: 'a'.repeat(40) },
    { ANIMA_PILOT_BILL: 'haiku-0.31' },
    { ANIMA_PILOT_DISCOVERY: 'compare' },
  ]) {
    expect(() => portablePilot({ ...valid, ...change })).toThrow();
  }
});

const priorBuild = {
  revision: 'a'.repeat(40),
  binary: 'b'.repeat(64),
  platform: 'win32',
  arch: 'x64',
  nativeInstall: true,
  bundledUi: true,
  version: '1.0',
  assets: { '/': 'c'.repeat(64), '/assets/index-app.js': 'd'.repeat(64) },
};
const candidate = {
  ...priorBuild,
  revision: 'e'.repeat(40),
  binary: 'f'.repeat(64),
};
const browser = 'msedge 1.0';
const group = scenarios()[0];

function usageFixture() {
  const ledger: object[] = [{ model: HAIKU, capMicros: 310000 }];
  let remaining = 310000;
  const tasks = group.map((task, i) => {
    const attempt = i + 1;
    ledger.push(
      {
        attempt,
        title: false,
        review: false,
        promptDigest: digest(task.prompt),
        reservedMicros: 220480,
        maxTokens: 4096,
        temperature: 0,
      },
      {
        attempt,
        model: HAIKU,
        input: 800,
        output: 200,
        micros: 1800,
        remaining: (remaining -= 1800),
      },
    );
    return {
      id: task.id,
      passed: true,
      terminal: 'completed',
      exactReply: true,
      provider: 'anthropic',
      fileChecks: Object.fromEntries(
        Object.keys(task.outputs).map((file) => [file, true]),
      ),
      elapsedMs: 2000,
      usage: { input: 800, output: 200 },
      modelRequests: 1,
    };
  });
  ledger.push({ finished: true, remaining, failures: [] });
  return { tasks, ledger: ledger.map((row) => JSON.stringify(row)).join('\n') };
}

test('a captured installed pilot matches the exact ordered session and preserves the frozen limits', () => {
  const { tasks, ledger } = usageFixture();
  const raw = freezeUsage(group, browser, priorBuild, tasks, ledger);
  const prior = matchBaseline(
    raw,
    digest(raw),
    group,
    browser,
    candidate,
    310000,
  );
  expect(prior.tasks.map((t) => t.id)).toEqual(['file-totals', 'join-files']);
  expect(reviewUsage(1100, 2500, prior.tasks[0]).flags).toEqual([]);
  expect(reviewUsage(1101, 2501, prior.tasks[0]).flags).toEqual([
    'tokens',
    'elapsedMs',
  ]);
  expect(reviewUsage(0, 2000, prior.tasks[0]).flags).toEqual(['missingUsage']);
  expect(reviewUsage(1000, 2000).flags).toEqual(['missingBaseline']);
  expect(
    reviewUsage(1000, 450, { ...prior.tasks[0], elapsedMs: 200 }).flags,
  ).toEqual([]);
});

test('a different build must use measured, matching evidence before it can spend', () => {
  const { tasks, ledger } = usageFixture();
  const raw = freezeUsage(group, browser, priorBuild, tasks, ledger);
  const check = (text: string, hash = digest(text)) =>
    matchBaseline(text, hash, group, browser, candidate, 310000);
  expect(() => check(raw + ' ', digest(raw))).toThrow();
  for (const cases of [
    [group[1]],
    [group[1], group[0]],
    [{ ...group[0], prompt: 'other' }, group[1]],
    [{ ...group[0], sources: { 'east.txt': '99' } }, group[1]],
    [{ ...group[0], outputs: {} }, group[1]],
  ])
    expect(() =>
      matchBaseline(raw, digest(raw), cases, browser, candidate, 310000),
    ).toThrow();
  for (const build of [
    priorBuild,
    { ...candidate, binary: priorBuild.binary },
    { ...candidate, arch: 'arm64' },
  ])
    expect(() =>
      matchBaseline(raw, digest(raw), group, browser, build, 310000),
    ).toThrow();
  expect(() =>
    matchBaseline(raw, digest(raw), group, browser, candidate, 300000),
  ).toThrow();
  expect(() =>
    matchBaseline(raw, digest(raw), group, 'msedge 2.0', candidate, 310000),
  ).toThrow();
  for (const changed of [
    { provider: 'openai' },
    { elapsedMs: 0 },
    { passed: false },
    { terminal: 'failed' },
    { exactReply: false },
    { fileChecks: {} },
    { usage: { input: 1, output: 2 } },
    { modelRequests: 2 },
    { id: group[1].id },
  ])
    expect(() =>
      freezeUsage(
        group,
        browser,
        priorBuild,
        [{ ...tasks[0], ...changed }, tasks[1]],
        ledger,
      ),
    ).toThrow();
  for (const changed of [
    ledger.split('\n').slice(0, -1).join('\n'),
    ledger.replace(HAIKU, 'scripted'),
    ledger.replace('[]', '["transport"]'),
    ledger.replace(digest(group[0].prompt), digest('other')),
  ])
    expect(() =>
      freezeUsage(group, browser, priorBuild, tasks, changed),
    ).toThrow();
  const corrupt = JSON.parse(raw);
  corrupt.tasks[0].usage.input++;
  expect(() => check(JSON.stringify(corrupt))).toThrow();
  expect(() =>
    check(raw.replace('"passed": true', '"passed": false')),
  ).toThrow();
  expect(() => check(raw.replace('220480', '220481'))).toThrow();
});

test('paid comparisons require an explicit capture or a pinned prior file', () => {
  expect(() => usagePlan({})).toThrow();
  expect(() => usagePlan({ ANIMA_PILOT_BASELINE: 'relative.json' })).toThrow();
  expect(() => usagePlan({ ANIMA_PILOT_CAPTURE: __filename })).toThrow();
  expect(() => usagePlan({ ANIMA_PILOT_BASELINE: __filename })).toThrow();
  expect(() =>
    usagePlan({
      ANIMA_PILOT_CAPTURE: __filename + '.new',
      ANIMA_PILOT_LEDGER: __filename + '.new',
    }),
  ).toThrow();
  expect(() =>
    usagePlan({
      ANIMA_PILOT_CAPTURE: __filename + '.new',
      ANIMA_PILOT_BASELINE: __filename,
    }),
  ).toThrow();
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
