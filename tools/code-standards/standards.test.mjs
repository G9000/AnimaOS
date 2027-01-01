import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { lowered, raised, root } from './limits.mjs';
import { rustComments } from './rust-comments.mjs';

let folder;

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'anima-standards-'));
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

function lint(source) {
  const file = join(folder, 'sample.tsx');
  writeFileSync(file, source);
  const result = spawnSync(
    'node',
    [
      'node_modules/oxlint/bin/oxlint',
      '--config',
      '.oxlintrc.json',
      '--format=json',
      '--quiet',
      file,
    ],
    { cwd: root, encoding: 'utf8' },
  );
  return JSON.parse(result.stdout)
    .diagnostics.filter(({ code }) => code.includes('anima'))
    .map(({ code, labels }) => [
      code.includes('no-use-effect') ? 'effect' : 'comment',
      labels[0].span.line,
    ]);
}

test('rejects every way to reach a React effect', () => {
  const source = [
    "import * as React from 'react';",
    "import { useEffect, useLayoutEffect as layout } from 'react';",
    'export function useSample() {',
    '  useEffect(() => {}, []);',
    '  React.useInsertionEffect(() => {}, []);',
    '  layout(() => {}, []);',
    '}',
  ].join('\n');
  expect(lint(source).sort()).toEqual([
    ['effect', 2],
    ['effect', 4],
    ['effect', 5],
  ]);
});

test('rejects comments but keeps short reasons and tool directives', () => {
  const source = [
    '// @ts-expect-error',
    'export const first = 1;',
    '// Why: the server sends seconds, not milliseconds.',
    "export const url = 'https://example.org';",
    '// Set the count.',
    'export const count = 2;',
    '/** Docs in an app. */',
    'export const third = 3;',
    '// Why: one',
    '// two',
    '// three',
    'export const view = <p>{/* Title */}</p>;',
  ].join('\n');
  expect(lint(source).sort((a, b) => a[1] - b[1])).toEqual([
    ['comment', 5],
    ['comment', 7],
    ['comment', 9],
    ['comment', 12],
  ]);
});

test('reads Rust comments without mistaking strings, lifetimes or docs', () => {
  const source = [
    '//! Module docs.',
    '/// Item docs.',
    'let url = "https://example.org/*";',
    'let raw = br##"',
    '// inside "# a string',
    '"##;',
    "let quote = '\"'; // trailing",
    "fn f<'a,'b>(x: &'a str) {} // lifetimes",
    '/* one /* nested */',
    'two */',
    '// Why: retries arrive out of order.',
    'let n = 1;',
    '// first',
    '// second',
  ].join('\n');
  expect(rustComments(source)).toEqual([
    { line: 7, count: 1 },
    { line: 8, count: 1 },
    { line: 9, count: 2 },
    { line: 13, count: 2 },
  ]);
});

test('saving lowers each file and never absorbs new ones elsewhere', () => {
  const limits = { cleaned: 9, grown: 1, old: 2 };
  const counts = { cleaned: 3, grown: 2, moved: 2, added: 1 };
  const exists = (path) => path !== 'old';
  expect(lowered(limits, counts, exists)).toEqual({
    next: { cleaned: 3, grown: 1, moved: 2 },
    over: ['grown', 'added'],
  });
});

test('limits may move between files but never rise in total', () => {
  const before = { effects: { a: 2 }, comments: { a: 1 } };
  expect(raised(before, { effects: { b: 2 }, comments: {} })).toEqual([]);
  expect(raised(before, { effects: { a: 2, b: 1 }, comments: {} })).toEqual([
    'effects',
  ]);
});
