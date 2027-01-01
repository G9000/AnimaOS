import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { root } from './limits.mjs';

const standards = 'tools/code-standards';
const view = 'apps/web/src/view.tsx';
const old = 'apps/web/src/old.tsx';
const engine = 'packages/core-rust/crates/engine/src/lib.rs';
const effect =
  "import { useEffect } from 'react';\nexport const useView = () => useEffect(() => {}, []);\n";

let repo;

function run(command, args, env = {}) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith('GIT_') && name !== 'CI',
    ),
  );
  const result = spawnSync(command, args, {
    cwd: repo,
    encoding: 'utf8',
    env: { ...inherited, NODE_PATH: join(root, 'node_modules'), ...env },
  });
  return { ok: result.status === 0, output: result.stdout + result.stderr };
}

const git = (...args) =>
  run('git', [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    '-c',
    'commit.gpgsign=false',
    ...args,
  ]);

const installHook = (env) =>
  run('node', [`${standards}/install-hook.mjs`], env);

function write(path, source) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), source);
}

function commit(path, source) {
  write(path, source);
  git('add', '--all');
  const result = git('commit', '--message', 'change');
  if (!result.ok) git('reset', '--hard');
  return result;
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'anima-hook-'));
  cpSync(join(root, standards), join(repo, standards), { recursive: true });
  git('init', '--initial-branch=main');
  write(
    `${standards}/baseline.json`,
    JSON.stringify({ effects: { [old]: 1 }, comments: {} }),
  );
  write(old, effect);
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

test('installs itself once, but not in CI or over another hook', () => {
  const path = join(repo, '.git/hooks/pre-commit');
  installHook({ CI: '1' });
  expect(existsSync(path)).toBe(false);
  write('.git/hooks/pre-commit', '#!/bin/sh\n');
  expect(installHook().output).toContain('is not ours');
  rmSync(path);
  expect(installHook().output).toContain('before each commit');
  expect(installHook()).toEqual({ ok: true, output: '' });
});

test('blocks commits that break the standards and allows the rest', () => {
  installHook();
  expect(commit(view, 'export const view = 1;\n').ok).toBe(true);

  const addedEffect = commit(view, effect);
  expect(addedEffect.ok).toBe(false);
  expect(addedEffect.output).toContain(`${view}: 1 React effects`);

  const grown = commit(
    old,
    effect.replace('{}, []);', '{}, []);\nuseEffect();'),
  );
  expect(grown.output).toContain('The limit here is 1');

  const rust = commit(engine, '// Adds one.\nfn add() {}\n');
  expect(rust.output).toContain(`${engine}: 1 comment lines`);

  const disabled = commit(
    view,
    '// oxlint-disable-next-line anima/no-comments\nexport const view = 2;\n',
  );
  expect(disabled.output).toContain('never turn off an anima/ rule');

  const raised = commit(
    `${standards}/baseline.json`,
    JSON.stringify({ effects: { [old]: 2 }, comments: {} }),
  );
  expect(raised.output).toContain('The limits only go down');

  git('rm', '--cached', `${standards}/baseline.json`);
  expect(git('commit', '--message', 'change').ok).toBe(false);
  git('reset', '--hard');

  expect(
    commit(engine, '// Why: retries arrive out of order.\nfn add() {}\n').ok,
  ).toBe(true);
}, 60_000);

test('judges the staged version, not unsaved work in the same file', () => {
  installHook();
  write(view, 'export const view = 3;\n');
  git('add', view);
  write(view, effect);
  expect(git('commit', '--message', 'change').ok).toBe(true);

  git('add', view);
  write(view, 'export const view = 4;\n');
  expect(git('commit', '--message', 'change').ok).toBe(false);
}, 60_000);
