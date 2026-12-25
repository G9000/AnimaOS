import { execFile } from 'node:child_process';
import { access, cp, lstat, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { runningProcesses, within, type RustCacheProcess } from './rust-cache-maintenance.js';

const execFileAsync = promisify(execFile);
const HOUR = 3_600_000;
/** Merged work is safe on main. The wait only avoids closing a folder someone just left. */
const MERGED_IDLE_HOURS = 2;
const CACHE_IDLE_HOURS = 24;
const REMOVING = '.anima-removing';
const GENERATED = new Set(['node_modules', 'dist', 'out-tsc', 'target', '.astro', '.cache', '.vercel', '.vite']);
const UNFINISHED = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'BISECT_LOG'];

export interface CleanupOptions {
  cwd: string;
  /** Without this the result only says what would happen. */
  apply: boolean;
  now?: number;
  managedRoots?: string[];
  mergedPullRequest?: (cwd: string, branch: string, head: string) => Promise<boolean>;
  processes?: () => Promise<RustCacheProcess[]>;
}

export interface CleanupResult {
  path: string;
  branch?: string;
  action: 'remove' | 'clear-cache' | 'keep';
  reason: string;
}

interface Worktree {
  path: string;
  head: string;
  branch?: string;
  locked: boolean;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['--no-optional-locks', ...args], {
    cwd, windowsHide: true, maxBuffer: 32 * 1024 ** 2,
  });
  return stdout;
}

const exists = (path: string) => access(path).then(() => true, () => false);

async function listWorktrees(cwd: string): Promise<Worktree[]> {
  const blocks = (await git(cwd, 'worktree', 'list', '--porcelain')).trim().split(/\r?\n\r?\n/);
  return blocks.map((block) => {
    const value = (key: string) => new RegExp(`^${key} (.*)$`, 'm').exec(block)?.[1];
    return {
      path: resolve(value('worktree')!),
      head: value('HEAD') ?? '',
      branch: value('branch')?.replace('refs/heads/', ''),
      locked: /^locked/m.test(block),
    };
  });
}

/** Squash and rebase merges leave no shared commit, so ask GitHub about this exact commit. */
async function mergedOnGitHub(cwd: string, branch: string, head: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(
      'gh',
      ['pr', 'list', '--state', 'merged', '--base', 'main', '--head', branch, '--json', 'headRefOid'],
      { cwd, windowsHide: true, timeout: 20_000 },
    );
    return (JSON.parse(stdout) as Array<{ headRefOid: string }>).some((pull) => pull.headRefOid === head);
  } catch {
    return false;
  }
}

async function newest(paths: string[]): Promise<number> {
  const times = await Promise.all(paths.map((path) => stat(path).then((entry) => entry.mtimeMs, () => 0)));
  return Math.max(0, ...times);
}

async function lastBuild(cache: string): Promise<number> {
  const outputs = [cache];
  for (const name of await readdir(cache).catch(() => [])) {
    for (const output of [join(cache, name), join(cache, name, 'debug'), join(cache, name, 'release')]) {
      outputs.push(output, join(output, 'deps'), join(output, '.fingerprint'));
    }
  }
  return newest(outputs);
}

/** Sort Git-ignored files into reports worth copying and files only a person can judge. */
async function ignoredFiles(main: string, worktree: string, status: string) {
  const reports: string[] = [];
  const personal: string[] = [];
  for (const entry of status.split('\0').filter((line) => line.startsWith('!! '))) {
    const path = entry.slice(3).replace(/\/$/, '');
    const name = basename(path);
    if (name === 'test-output') {
      reports.push(path);
    } else if (!GENERATED.has(name) && !name.endsWith('.tsbuildinfo')) {
      const [copy, original] = await Promise.all(
        [worktree, main].map((root) => readFile(join(root, path)).catch(() => undefined)),
      );
      if (!copy || !original || !copy.equals(original)) personal.push(path);
    }
  }
  return { reports, personal };
}

/** Windows refuses this rename while a program runs in the folder or has a file open under it. */
async function claim(path: string): Promise<string | undefined> {
  const claimed = `${path}${REMOVING}`;
  return rename(path, claimed).then(() => claimed, () => undefined);
}

const keep = (reason: string) => ({ action: 'keep' as const, reason });

/** Links are deleted without touching what they point to. */
const erase = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  .then(() => true, () => false);

export async function cleanWorktrees(options: CleanupOptions): Promise<CleanupResult[]> {
  const now = options.now ?? Date.now();
  const merged = options.mergedPullRequest ?? mergedOnGitHub;
  const [mainTree, ...worktrees] = await listWorktrees(options.cwd);
  const main = mainTree!.path;
  const managedRoots = (options.managedRoots
    ?? [join(homedir(), '.t3', 'worktrees', basename(main)), join(main, '.claude', 'worktrees')]).map((root) => resolve(root));
  const processes = (await (options.processes ?? (() => runningProcesses(tmpdir())))())
    .map((entry) => `${entry.executable}\n${entry.command}`.replaceAll('\\', '/').toLowerCase());
  const results: CleanupResult[] = [];

  for (const root of managedRoots) {
    for (const name of await readdir(root).catch(() => [])) {
      const path = join(root, name);
      if (!name.endsWith(REMOVING) || (await lstat(path)).isSymbolicLink()) continue;
      const done = !options.apply || await erase(path);
      results.push({
        path, action: done ? 'remove' : 'keep',
        reason: done ? 'left over from an earlier cleanup' : 'left over, but still in use',
      });
    }
  }

  const clean = async ({ path, branch, head, locked }: Worktree): Promise<Pick<CleanupResult, 'action' | 'reason'>> => {
    if (!managedRoots.some((root) => within(root, path))) return keep('outside the folders cleaned automatically');
    if (locked) return keep('locked with git worktree lock');
    if (!await exists(path)) return keep('folder is missing; run git worktree prune if it is gone for good');
    const mention = path.replaceAll('\\', '/').toLowerCase();
    if (within(path, resolve(options.cwd)) || processes.some((entry) => entry.includes(mention))) return keep('in use');

    const gitDir = resolve(path, (await git(path, 'rev-parse', '--git-dir')).trim());
    const cache = join(path, 'target', 'cargo');
    const built = await lastBuild(cache);
    const active = Math.max(built, await newest([join(gitDir, 'logs', 'HEAD'), join(gitDir, 'HEAD')]));
    const idleHours = (now - active) / HOUR;

    const inspect = async (): Promise<{ blocker?: string; reports: string[] }> => {
      const status = await git(path, 'status', '--porcelain', '--ignored', '-z');
      const { reports, personal } = await ignoredFiles(main, path, status);
      const blocked = (blocker: string) => ({ blocker, reports });
      const changed = status.split('\0').filter((line) => line && !line.startsWith('!! ')).length;
      if (changed) return blocked(`${changed} uncommitted ${changed === 1 ? 'file' : 'files'}`);
      for (const name of UNFINISHED) {
        if (await exists(join(gitDir, name))) return blocked('an unfinished merge, rebase or bisect');
      }
      if (personal.length) {
        const rest = personal.length > 3 ? ` and ${personal.length - 3} more` : '';
        return blocked(`local files Git ignores: ${personal.slice(0, 3).join(', ')}${rest}`);
      }
      const reachable = await git(path, 'merge-base', '--is-ancestor', head, 'origin/main').then(() => true, () => false);
      const history = await readFile(join(gitDir, 'logs', 'HEAD'), 'utf8').catch(() => '');
      if (reachable && !/\t(commit|rebase|cherry-pick|am)\b/.test(history)) return blocked('no commits made here yet');
      if (!reachable && !(branch && await merged(path, branch, head))) return blocked('work not merged into main');
      if (idleHours < MERGED_IDLE_HOURS) return blocked(`merged, but used in the last ${MERGED_IDLE_HOURS} hours`);
      return { reports };
    };

    const { blocker, reports } = await inspect();
    if (blocker) {
      if (!built || idleHours < CACHE_IDLE_HOURS) return keep(blocker);
      if (options.apply) {
        const claimed = await claim(cache);
        if (!claimed) return keep(`${blocker}; build cache in use`);
        await erase(claimed);
      }
      return { action: 'clear-cache', reason: blocker };
    }
    if (!options.apply) return { action: 'remove', reason: 'merged into main' };

    const saved = join(main, 'test-output', 'removed-worktrees', basename(path));
    for (const name of reports) await cp(join(path, name), join(saved, name), { recursive: true });
    // Copying can take a while. Check again right before the folder is taken away.
    if ((await git(path, 'rev-parse', 'HEAD')).trim() !== head) return keep('new commits');
    const late = await inspect();
    if (late.blocker) return keep(late.blocker);
    const claimed = await claim(path);
    if (!claimed) return keep('in use');
    try {
      await git(main, 'worktree', 'remove', path);
    } catch (error) {
      await rename(claimed, path);
      throw error;
    }
    const notes = ['merged into main'];
    if (reports.length) notes.push(`test reports copied to ${saved}`);
    if (!await erase(claimed)) notes.push(`the next cleanup will finish deleting ${claimed}`);
    return { action: 'remove', reason: notes.join('; ') };
  };

  for (const worktree of worktrees) {
    const outcome = await clean(worktree).catch((error: unknown) => ({
      action: 'keep' as const,
      reason: `could not finish: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
    }));
    results.push({ path: worktree.path, branch: worktree.branch, ...outcome });
  }
  return results;
}

/** The checks stay in the repository, so the installed hook never needs updating. */
export const POST_MERGE_HOOK = `#!/bin/sh
if test -f tools/workspace-dev/post-merge; then
  exec sh tools/workspace-dev/post-merge "$@"
fi
`;

export async function postMergeHookPath(cwd: string): Promise<string> {
  const custom = await git(cwd, 'config', '--get', 'core.hooksPath').catch(() => '');
  if (custom.trim()) {
    throw new Error('Custom Git hooks detected. Chain tools/workspace-dev/post-merge from your existing hook.');
  }
  return resolve(cwd, (await git(cwd, 'rev-parse', '--git-path', 'hooks/post-merge')).trim());
}
