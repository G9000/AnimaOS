import { execFile } from 'node:child_process';
import { access, cp, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

import { measureRustCacheBytes, RUST_CACHE_WARNING_BYTES } from './rust-cache.js';
import { runningProcesses, within, type RustCacheProcess } from './rust-cache-maintenance.js';

const execFileAsync = promisify(execFile);
const HOUR = 3_600_000;
/** Merged work is safe on main. The wait only avoids closing a folder someone just left. */
const MERGED_IDLE_HOURS = 2;
const CACHE_IDLE_HOURS = 24;
/** The main folder is rebuilt most, so its output stays longer unless it grows past the limit. */
const MAIN_CACHE_IDLE_HOURS = 7 * 24;
const REMOVING = '.anima-removing';
const RUST_PARTS = new Set(['deps', 'build', 'incremental', '.fingerprint', 'examples']);
const CARGO_FILES = new Set([
  'cargo', 'doc', 'tmp', '.rustc_info.json', '.rustdoc_fingerprint.json', '.future-incompat-report.json',
  'CACHEDIR.TAG', '.rust-cache-maintenance',
]);
const SKIPPED = new Set(['.git', '.venv', 'node_modules']);
const GENERATED = new Set(['node_modules', 'dist', 'out-tsc', '.astro', '.cache', '.vercel', '.vite']);
const UNFINISHED = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'BISECT_LOG'];

export interface CleanupOptions {
  cwd: string;
  /** Without this the result only says what would happen. */
  apply: boolean;
  now?: number;
  managedRoots?: string[];
  mainCacheLimitBytes?: number;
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

interface RustOutput {
  profile: string;
  parts: string[];
  built: number;
}

const directories = async (path: string) =>
  (await readdir(path, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory());

/**
 * Find what Cargo can rebuild. Some projects run programs from their target folder and keep
 * screenshots there, so everything else in it is left alone. Nested checkouts are skipped.
 */
async function rustOutputs(root: string, unfinished: string[] = []): Promise<RustOutput[]> {
  const found: RustOutput[] = [];
  const visit = async (path: string, depth: number, inTarget: boolean): Promise<void> => {
    const names = (await directories(path)).map((entry) => entry.name);
    if (inTarget) unfinished.push(...names.filter((name) => name.endsWith(REMOVING)).map((name) => join(path, name)));
    if (inTarget && names.includes('deps') && names.includes('.fingerprint')) {
      const parts = names.filter((name) => RUST_PARTS.has(name)).map((name) => join(path, name));
      found.push({ profile: path, parts, built: await newest([path, join(path, 'deps'), join(path, '.fingerprint')]) });
      return;
    }
    for (const name of names) {
      const target = inTarget || /target$/i.test(name) || name.startsWith('target-');
      if (SKIPPED.has(name) || name.endsWith(REMOVING) || (!target && (depth === 0 || name.startsWith('.')))) continue;
      if (inTarget && depth === 0) continue;
      const child = join(path, name);
      if (await exists(join(child, '.git'))) continue;
      await visit(child, target && !inTarget ? 4 : depth - 1, target);
    }
  };
  await visit(root, 2, false);
  return found;
}

/** Screenshots, logs and notes that people left next to Cargo's own output. */
async function strayFiles(target: string, outputs: RustOutput[]): Promise<string[]> {
  return (await readdir(target).catch(() => [])).filter((name) =>
    !CARGO_FILES.has(name) && !/^flycheck\d+$/.test(name) && !name.endsWith(REMOVING)
    && !outputs.some((output) => within(join(target, name), output.profile)));
}

/** Sort Git-ignored files into reports worth copying and files only a person can judge. */
async function ignoredFiles(main: string, worktree: string, status: string, outputs: RustOutput[]) {
  const reports: string[] = [];
  const personal: string[] = [];
  for (const entry of status.split('\0').filter((line) => line.startsWith('!! '))) {
    const path = entry.slice(3).replace(/\/$/, '');
    const name = basename(path);
    if (name === 'test-output') {
      reports.push(path);
    } else if (name === 'target') {
      for (const stray of await strayFiles(join(worktree, path), outputs)) {
        (await exists(join(worktree, path, stray, '.git')) ? personal : reports).push(`${path}/${stray}`);
      }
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

/** Reports go where the repository ignores them, or inside its Git folder when it has no such place. */
async function savedReports(main: string): Promise<string> {
  const folder = join(main, 'test-output');
  const ignored = await git(main, 'check-ignore', '-q', 'test-output/').then(() => true, () => false);
  return ignored ? folder : resolve(main, (await git(main, 'rev-parse', '--git-common-dir')).trim());
}

/** Links are deleted without touching what they point to. */
const erase = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  .then(() => true, () => false);

/** Remove one build's rebuildable parts, or report that something is using them. */
async function clearOutput(output: RustOutput): Promise<boolean> {
  let free = true;
  for (const part of output.parts) {
    const claimed = await claim(part);
    if (claimed) await erase(claimed);
    else free = false;
  }
  return free;
}

export async function cleanWorktrees(options: CleanupOptions): Promise<CleanupResult[]> {
  const now = options.now ?? Date.now();
  const merged = options.mergedPullRequest ?? mergedOnGitHub;
  const [mainTree, ...worktrees] = await listWorktrees(options.cwd);
  const main = mainTree!.path;
  const managedRoots = (options.managedRoots
    ?? [
      join(homedir(), '.t3', 'worktrees', basename(main)),
      join(homedir(), '.codex', 'worktrees'),
      join(main, '.claude', 'worktrees'),
    ]).map((root) => resolve(root));
  const processes = (await (options.processes ?? (() => runningProcesses(tmpdir())))())
    .map((entry) => `${entry.executable}\n${entry.command}`.replaceAll('\\', '/').toLowerCase());
  const results: CleanupResult[] = [];

  for (const root of managedRoots) {
    // Codex puts each checkout one folder deeper than the others do.
    const folders = [root, ...(await directories(root)).filter((entry) => !entry.name.endsWith(REMOVING)).map((entry) => join(root, entry.name))];
    const leftovers = (await Promise.all(folders.map(async (folder) =>
      (await directories(folder)).filter((entry) => entry.name.endsWith(REMOVING)).map((entry) => join(folder, entry.name))))).flat();
    for (const path of leftovers) {
      const done = !options.apply || await erase(path);
      results.push({
        path, action: done ? 'remove' : 'keep',
        reason: done ? 'left over from an earlier cleanup' : 'left over, but still in use',
      });
    }
  }

  const cleanMainBuilds = async (): Promise<CleanupResult[]> => {
    const limit = options.mainCacheLimitBytes ?? RUST_CACHE_WARNING_BYTES;
    const unfinished: string[] = [];
    const outputs = (await rustOutputs(main, unfinished)).sort((a, b) => a.built - b.built);
    if (options.apply) for (const leftover of unfinished) await erase(leftover);
    const sizes = await Promise.all(outputs.map(async (output) =>
      (await Promise.all(output.parts.map(measureRustCacheBytes))).reduce((sum, bytes) => sum + bytes, 0)));
    let total = sizes.reduce((sum, bytes) => sum + bytes, 0);
    const cleared: CleanupResult[] = [];
    for (const [index, output] of outputs.entries()) {
      const idleHours = (now - output.built) / HOUR;
      const over = total > limit;
      if (idleHours < MERGED_IDLE_HOURS || (!over && idleHours < MAIN_CACHE_IDLE_HOURS)) continue;
      const mention = `${output.profile.replaceAll('\\', '/').toLowerCase()}/`;
      const free = !processes.some((entry) => entry.includes(mention)) && (!options.apply || await clearOutput(output));
      if (free) total -= sizes[index]!;
      const size = `${(sizes[index]! / 1024 ** 3).toFixed(1)} GiB`;
      cleared.push({
        path: output.profile,
        action: free ? 'clear-cache' : 'keep',
        reason: free ? `${size}, ${idleHours < MAIN_CACHE_IDLE_HOURS ? 'over the size limit' : 'unused for a week'}` : 'Rust builds in use',
      });
    }
    return cleared;
  };

  const clean = async ({ path, branch, head, locked }: Worktree): Promise<Pick<CleanupResult, 'action' | 'reason'>> => {
    if (!managedRoots.some((root) => within(root, path))) return keep('outside the folders cleaned automatically');
    if (locked) return keep('locked with git worktree lock');
    if (!await exists(path)) return keep('folder is missing; run git worktree prune if it is gone for good');
    const mention = path.replaceAll('\\', '/').toLowerCase();
    if (within(path, resolve(options.cwd)) || processes.some((entry) => entry.includes(mention))) return keep('in use');

    const gitDir = resolve(path, (await git(path, 'rev-parse', '--git-dir')).trim());
    const unfinished: string[] = [];
    const outputs = await rustOutputs(path, unfinished);
    if (options.apply) for (const leftover of unfinished) await erase(leftover);
    const built = Math.max(0, ...outputs.map((output) => output.built));
    const active = Math.max(built, await newest([join(gitDir, 'logs', 'HEAD'), join(gitDir, 'HEAD')]));
    const idleHours = (now - active) / HOUR;

    const inspect = async (): Promise<{ blocker?: string; reports: string[] }> => {
      const status = await git(path, 'status', '--porcelain', '--ignored', '-z');
      const { reports, personal } = await ignoredFiles(main, path, status, outputs);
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
        const cleared = await Promise.all(outputs.map(clearOutput));
        if (cleared.includes(false)) return keep(`${blocker}; Rust builds in use`);
      }
      return { action: 'clear-cache', reason: blocker };
    }
    if (!options.apply) return { action: 'remove', reason: 'merged into main' };

    const label = relative(managedRoots.find((root) => within(root, path))!, path).split(sep).join('-');
    const saved = join(await savedReports(main), 'removed-worktrees', label);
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
    // Codex leaves an empty parent folder. This fails harmlessly when anything else is in it.
    if (!managedRoots.includes(dirname(path))) await rmdir(dirname(path)).catch(() => undefined);
    return { action: 'remove', reason: notes.join('; ') };
  };

  results.push(...await cleanMainBuilds());

  for (const worktree of worktrees) {
    const outcome = await clean(worktree).catch((error: unknown) => ({
      action: 'keep' as const,
      reason: `could not finish: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
    }));
    results.push({ path: worktree.path, branch: worktree.branch, ...outcome });
  }
  return results;
}

const TOOL_HOOK = 'tools/workspace-dev/post-merge';

/** The checks stay in this repository, so installed hooks never need updating. */
function hookText(script: string): string {
  return `#!/bin/sh\n# Cleans up merged worktrees and old Rust builds. Shared from AnimaOS.\nif test -f "${script}"; then\n  exec sh "${script}" "$@"\nfi\n`;
}

/** Install the hook in any local clone without adding a file the repository would track. */
export async function installHook(repository: string, toolRoot: string): Promise<string> {
  const root = resolve((await git(repository, 'rev-parse', '--show-toplevel')).trim());
  const common = resolve(root, (await git(root, 'rev-parse', '--git-common-dir')).trim());
  const path = resolve(root, (await git(root, 'rev-parse', '--git-path', 'hooks/post-merge')).trim());
  const script = await exists(join(root, TOOL_HOOK)) ? TOOL_HOOK : join(toolRoot, TOOL_HOOK).replaceAll('\\', '/');
  const text = hookText(script);
  const current = await readFile(path, 'utf8').catch(() => undefined);
  if (current !== undefined && current !== text && !current.includes(TOOL_HOOK)) {
    throw new Error(`Refusing to replace ${path}. Chain ${script} from it.`);
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { mode: 0o755 });
  if (within(root, path) && !within(common, path)) {
    const line = `/${relative(root, path).split(sep).join('/')}`;
    const exclude = join(common, 'info', 'exclude');
    const rules = await readFile(exclude, 'utf8').catch(() => '');
    if (!rules.split(/\r?\n/).includes(line)) {
      await mkdir(dirname(exclude), { recursive: true });
      await writeFile(exclude, `${rules}${rules && !rules.endsWith('\n') ? '\n' : ''}${line}\n`);
    }
  }
  return path;
}
