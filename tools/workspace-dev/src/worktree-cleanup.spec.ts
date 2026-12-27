import { execFileSync, spawn } from 'node:child_process';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  cleanWorktrees,
  installHook,
  type CleanupOptions,
} from './worktree-cleanup.js';

const roots: string[] = [];
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const later = (hours: number) => Date.now() + hours * 3_600_000;

afterEach(async () => {
  await Promise.all(
    roots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5 })),
  );
});

async function repository() {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'anima-worktrees-')),
  );
  roots.push(root);
  const main = join(root, 'main');
  const managed = join(root, 'managed');
  await mkdir(main);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd, encoding: 'utf8', stdio: 'pipe' },
    ).trim();
  git(main, 'init', '-q', '-b', 'main');
  await writeFile(
    join(main, '.gitignore'),
    'node_modules\ntarget/\ntest-output\n.env\n',
  );
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'first');
  const publish = () =>
    git(main, 'update-ref', 'refs/remotes/origin/main', 'main');
  publish();
  const add = async (
    name: string,
    state: 'merged' | 'unmerged' | 'fresh',
    parent = managed,
  ) => {
    const path = join(parent, name);
    git(main, 'worktree', 'add', '-q', path, '-b', name);
    if (state !== 'fresh') {
      await writeFile(join(path, `${name}.txt`), name);
      git(path, 'add', '.');
      git(path, 'commit', '-qm', name);
    }
    if (state === 'merged') {
      git(main, 'merge', '-q', '--no-ff', '-m', `merge ${name}`, name);
      publish();
    }
    return path;
  };
  const run = async (options: Partial<CleanupOptions> = {}) => {
    const results = await cleanWorktrees({
      cwd: main,
      apply: true,
      now: later(48),
      managedRoots: [managed],
      mergedPullRequest: async () => false,
      processes: async () => [],
      ...options,
    });
    return Object.fromEntries(
      results.map((result) => [basename(result.path), result]),
    );
  };
  return { root, main, managed, git, add, run };
}

async function build(path: string) {
  await mkdir(join(path, 'target', 'cargo', 'debug', '.fingerprint'), {
    recursive: true,
  });
  await mkdir(join(path, 'target', 'cargo', 'debug', 'deps'), {
    recursive: true,
  });
  await writeFile(join(path, 'target', 'cargo', 'debug', 'app.exe'), 'program');
  await writeFile(
    join(path, 'target', 'cargo', 'debug', 'deps', 'a.rlib'),
    'x',
  );
}

describe('worktree cleanup', { timeout: 60_000 }, () => {
  it('removes a merged worktree completely, keeping its branch, reports and link targets', async () => {
    const { root, main, git, add, run } = await repository();
    const path = await add('done', 'merged');
    await build(path);
    await mkdir(join(root, 'outside'));
    await writeFile(join(root, 'outside', 'keep.txt'), 'keep');
    await mkdir(join(path, 'node_modules'));
    await symlink(
      join(root, 'outside'),
      join(path, 'node_modules', 'linked'),
      'junction',
    );
    await mkdir(join(path, 'test-output'));
    await writeFile(join(path, 'test-output', 'report.json'), '{}');

    expect((await run()).done).toMatchObject({
      action: 'remove',
      branch: 'done',
    });
    expect(await exists(path)).toBe(false);
    expect(await exists(`${path}.anima-removing`)).toBe(false);
    expect(git(main, 'worktree', 'list')).not.toContain('managed');
    expect(git(main, 'branch', '--list', 'done')).toContain('done');
    expect(await readFile(join(root, 'outside', 'keep.txt'), 'utf8')).toBe(
      'keep',
    );
    const report = join(
      main,
      'test-output',
      'removed-worktrees',
      'done',
      'test-output',
      'report.json',
    );
    expect(await readFile(report, 'utf8')).toBe('{}');
  });

  it('keeps worktrees with uncommitted or private files', async () => {
    const { add, run } = await repository();
    const edited = await add('edited', 'merged');
    await writeFile(join(edited, 'edited.txt'), 'changed');
    const untracked = await add('untracked', 'merged');
    await writeFile(join(untracked, 'new.txt'), 'new');
    const secret = await add('secret', 'merged');
    await writeFile(join(secret, '.env'), 'A=1');

    const results = await run();
    for (const path of [edited, untracked, secret])
      expect(await exists(path), path).toBe(true);
    expect(results.edited).toMatchObject({
      action: 'keep',
      reason: '1 uncommitted file',
    });
    expect(results.untracked).toMatchObject({
      action: 'keep',
      reason: '1 uncommitted file',
    });
    expect(results.secret).toMatchObject({
      action: 'keep',
      reason: 'local files Git ignores: .env',
    });
  });

  it('keeps worktrees that are unmerged, unused, locked or elsewhere', async () => {
    const { root, git, main, add, run } = await repository();
    const locked = await add('locked', 'merged');
    git(main, 'worktree', 'lock', locked);
    const all = [
      locked,
      await add('unmerged', 'unmerged'),
      await add('fresh', 'fresh'),
      await add('elsewhere', 'merged', root),
    ];

    const results = await run();
    for (const path of all) expect(await exists(path), path).toBe(true);
    expect(results.locked).toMatchObject({
      action: 'keep',
      reason: 'locked with git worktree lock',
    });
    expect(results.unmerged).toMatchObject({
      action: 'keep',
      reason: 'work not merged into main',
    });
    expect(results.fresh).toMatchObject({
      action: 'keep',
      reason: 'no commits made here yet',
    });
    expect(results.elsewhere).toMatchObject({
      action: 'keep',
      reason: 'outside the folders cleaned automatically',
    });
  });

  it('clears only the idle build cache when the work is not merged', async () => {
    const { add, run } = await repository();
    const path = await add('unmerged', 'unmerged');
    await build(path);
    expect((await run({ now: later(3) })).unmerged!.action).toBe('keep');
    expect(await exists(join(path, 'target', 'cargo', 'debug', 'deps'))).toBe(
      true,
    );
    expect((await run()).unmerged!.action).toBe('clear-cache');
    expect(await exists(join(path, 'target', 'cargo', 'debug', 'deps'))).toBe(
      false,
    );
    expect(
      await exists(join(path, 'target', 'cargo', 'debug', 'app.exe')),
    ).toBe(true);
    expect(await exists(join(path, 'unmerged.txt'))).toBe(true);
  });

  it('accepts a squash merge only for the exact commit GitHub merged', async () => {
    const { git, add, run } = await repository();
    const path = await add('squashed', 'unmerged');
    const head = git(path, 'rev-parse', 'HEAD');
    const merged =
      (expected: string) =>
      async (_cwd: string, branch: string, commit: string) =>
        branch === 'squashed' && commit === expected;
    expect(
      (await run({ mergedPullRequest: merged('another commit') })).squashed!
        .action,
    ).toBe('keep');
    expect(
      (await run({ mergedPullRequest: merged(head) })).squashed!.action,
    ).toBe('remove');
  });

  it('changes nothing when only reporting, and waits for recent work', async () => {
    const { add, run } = await repository();
    const path = await add('done', 'merged');
    expect((await run({ now: later(1) })).done!.reason).toContain(
      'used in the last 2 hours',
    );
    expect((await run({ apply: false })).done!.action).toBe('remove');
    expect(await exists(path)).toBe(true);
  });

  it('keeps a worktree a running command names', async () => {
    const { add, run } = await repository();
    const path = await add('done', 'merged');
    const processes = async () => [
      {
        pid: 1,
        parentPid: 0,
        name: 'node',
        executable: '',
        command: `node ${path}/server.js`,
      },
    ];
    expect((await run({ processes })).done!.reason).toBe('in use');
  });

  it.skipIf(process.platform !== 'win32')(
    'keeps a worktree a program is running in',
    async () => {
      const { add, run } = await repository();
      const path = await add('done', 'merged');
      const child = spawn(
        process.execPath,
        ['-e', 'console.log(1); setTimeout(() => {}, 30000)'],
        { cwd: path },
      );
      try {
        await new Promise((ready) => child.stdout.once('data', ready));
        expect((await run()).done!.reason).toBe('in use');
        expect(await exists(join(path, 'done.txt'))).toBe(true);
      } finally {
        const closed = new Promise((done) => child.once('close', done));
        child.kill();
        await closed;
      }
      expect((await run()).done!.action).toBe('remove');
    },
  );

  it('clears old Rust builds in the main folder, never its programs, notes or nested checkouts', async () => {
    const { main, git, run } = await repository();
    await build(main);
    await writeFile(join(main, 'target', 'screenshot.png'), 'image');
    const nested = join(main, 'target', 'nested');
    git(main, 'worktree', 'add', '-q', nested, '-b', 'nested');
    await build(nested);
    const deps = join(main, 'target', 'cargo', 'debug', 'deps');

    await run({ now: later(48) });
    expect(await exists(deps)).toBe(true);
    await run({ now: later(48), mainCacheLimitBytes: 0 });
    expect(await exists(deps)).toBe(false);
    await build(main);
    await run({ now: later(8 * 24) });
    expect(await exists(deps)).toBe(false);
    for (const kept of [
      'cargo/debug/app.exe',
      'screenshot.png',
      'nested/target/cargo/debug/deps/a.rlib',
    ]) {
      expect(await exists(join(main, 'target', kept)), kept).toBe(true);
    }
  });

  it('saves notes from target and handles checkouts nested one folder deeper', async () => {
    const { main, managed, git, add, run } = await repository();
    await writeFile(join(main, '.gitignore'), 'target/\n');
    git(main, 'commit', '-qam', 'ignore less');
    const path = await add('repo', 'merged', join(managed, 'task-1'));
    await build(path);
    await writeFile(join(path, 'target', 'review.md'), 'notes');

    expect((await run()).repo!.action).toBe('remove');
    expect(await exists(join(managed, 'task-1'))).toBe(false);
    const saved = join(
      main,
      '.git',
      'removed-worktrees',
      'task-1-repo',
      'target',
    );
    expect(await readFile(join(saved, 'review.md'), 'utf8')).toBe('notes');
    expect(await exists(join(saved, 'cargo'))).toBe(false);
  });

  it('installs into a repository with its own hooks folder without changing tracked files', async () => {
    const { root, main, git } = await repository();
    git(main, 'config', 'core.hooksPath', '.githooks');
    const path = await installHook(main, join(root, 'tool'));
    expect(path).toBe(join(main, '.githooks', 'post-merge'));
    expect(await installHook(main, join(root, 'tool'))).toBe(path);
    expect(await readFile(path, 'utf8')).toContain(
      '/tool/tools/workspace-dev/post-merge"',
    );
    expect(git(main, 'status', '--porcelain')).toBe('');
    await writeFile(path, '#!/bin/sh\necho mine\n');
    await expect(installHook(main, join(root, 'tool'))).rejects.toThrow(
      'Refusing to replace',
    );
  });

  it('finishes a deletion an earlier cleanup could not', async () => {
    const { managed, run } = await repository();
    const path = join(managed, 'old.anima-removing');
    await mkdir(join(path, 'node_modules'), { recursive: true });
    expect((await run())['old.anima-removing']!.action).toBe('remove');
    expect(await exists(path)).toBe(false);
  });
});
