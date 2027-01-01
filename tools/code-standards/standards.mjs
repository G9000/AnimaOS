import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

import {
  baselinePath,
  countPrefix,
  lowered,
  raised,
  readBaseline,
  repoPath,
  root,
  total,
} from './limits.mjs';
import { rustComments } from './rust-comments.mjs';

const baselineFile = repoPath(baselinePath);
const rustFile = /^(?:hosts|packages\/core-rust)\/.*\.rs$/;
const scriptFile =
  /^(?:apps|packages|tools)\/[^/]+\/src\/.*\.(?:[cm]?[jt]sx?|astro)$/;
const advice = {
  effects:
    'React effects. Derive during render, act in the event handler, or use useSyncExternalStore, a ref callback or a key.',
  comments:
    'comment lines. Remove the new ones, or write "Why: ..." in at most two lines and 160 characters.',
};
const unsafeDisable =
  /(?:oxlint|eslint)-disable(?:-next-line|-line)?(?:[^\n]*\banima\/|[ \t]*(?:\*\/|--|$))/m;

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  });
}

function git(args, options) {
  const result = run('git', args, options);
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout;
}

function checkedPaths(listing) {
  return [...new Set(listing.split('\0'))].filter(
    (path) => rustFile.test(path) || scriptFile.test(path),
  );
}

function workingFiles() {
  const listing = git([
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
  ]);
  return checkedPaths(listing).filter((path) => existsSync(join(root, path)));
}

function oxlint() {
  const require = createRequire(import.meta.url);
  try {
    return join(dirname(require.resolve('oxlint/package.json')), 'bin/oxlint');
  } catch {
    throw new Error('Run `bun install` first. The code standards need oxlint.');
  }
}

function scriptFindings(folder, paths) {
  const folders = new Set(
    paths
      .filter((path) => scriptFile.test(path))
      .map((path) => path.split('/').slice(0, 3).join('/')),
  );
  if (folders.size === 0) return [];
  const result = run(
    'node',
    [
      oxlint(),
      '--config',
      'tools/code-standards/oxlint.json',
      '--format=json',
      '--quiet',
      ...[...folders].map((path) => join(folder, path)),
    ],
    { env: { ...process.env, ANIMA_STANDARDS_ROOT: folder } },
  );
  if (!result.stdout.startsWith('{')) {
    throw new Error(result.stdout || result.stderr);
  }
  return JSON.parse(result.stdout)
    .diagnostics.filter(({ message }) => message.startsWith(countPrefix))
    .map(({ code, filename, message }) => {
      const [count, lines] = message.slice(countPrefix.length).split(':');
      return {
        kind: code.includes('no-use-effect') ? 'effects' : 'comments',
        path: repoPath(relative(folder, resolve(root, filename))),
        count: Number(count),
        lines,
      };
    });
}

function rustFindings(folder, paths) {
  return paths
    .filter((path) => rustFile.test(path))
    .map((path) => {
      const found = rustComments(readFileSync(join(folder, path), 'utf8'));
      return {
        kind: 'comments',
        path,
        count: found.reduce((sum, { count }) => sum + count, 0),
        lines: found.map(({ line }) => line).join(', '),
      };
    })
    .filter(({ count }) => count > 0);
}

function findings(folder, paths) {
  return [...scriptFindings(folder, paths), ...rustFindings(folder, paths)];
}

function sortKeys(counts) {
  return Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

function update() {
  const counts = { effects: {}, comments: {} };
  for (const { kind, path, count } of findings(root, workingFiles())) {
    counts[kind][path] = count;
  }
  const limits = readBaseline();
  const exists = (path) => existsSync(join(root, path));
  const effects = lowered(limits.effects, counts.effects, exists);
  const comments = lowered(limits.comments, counts.comments, exists);
  const saved = {
    effects: sortKeys(effects.next),
    comments: sortKeys(comments.next),
  };
  writeFileSync(baselinePath, `${JSON.stringify(saved, null, 2)}\n`);
  console.log(
    `Limits saved: ${total(saved.effects)} effects and ${total(saved.comments)} comment lines left.`,
  );
  const over = [...new Set([...effects.over, ...comments.over])];
  if (over.length) {
    console.log(`Still over their limit, so not saved:\n${over.join('\n')}`);
  }
}

function limitErrors(found, baseline) {
  return found
    .filter(({ kind, path, count }) => count > (baseline[kind][path] ?? 0))
    .map(
      ({ kind, path, count, lines }) =>
        `${path}: ${count} ${advice[kind]} The limit here is ${baseline[kind][path] ?? 0}. Found on lines ${lines}.`,
    );
}

function disableErrors(folder, paths) {
  return paths
    .filter(
      (path) =>
        scriptFile.test(path) &&
        unsafeDisable.test(readFileSync(join(folder, path), 'utf8')),
    )
    .map(
      (path) =>
        `${path}: name each lint rule you turn off, and never turn off an anima/ rule.`,
    );
}

function raisedErrors(baseline, refs) {
  return refs.flatMap((ref) => {
    const saved = run('git', ['show', `${ref}:${baselineFile}`]);
    if (saved.status !== 0) return [];
    return raised(JSON.parse(saved.stdout), baseline).map(
      (kind) =>
        `${baselineFile}: the ${kind} limit is higher than in ${ref}. The limits only go down.`,
    );
  });
}

function report(folder, paths, baseline, refs) {
  const errors = [
    ...limitErrors(findings(folder, paths), baseline),
    ...disableErrors(folder, paths),
    ...raisedErrors(baseline, refs),
  ];
  if (errors.length === 0) {
    console.log('Code standards passed.');
    return;
  }
  console.error(`Code standards failed.\n${errors.join('\n')}`);
  process.exitCode = 1;
}

function check() {
  const refs = ['HEAD', 'HEAD^', 'origin/main'];
  report(root, workingFiles(), readBaseline(), refs);
}

function checkStaged() {
  const paths = checkedPaths(
    git(['diff', '--cached', '--name-only', '--diff-filter=ACMRT', '-z']),
  );
  const folder = realpathSync.native(
    mkdtempSync(join(tmpdir(), 'anima-staged-')),
  );
  const prefix = `${folder.replaceAll('\\', '/')}/`;
  try {
    git(['checkout-index', '-z', '--stdin', `--prefix=${prefix}`], {
      input: [baselineFile, ...paths].join('\0'),
    });
    const baseline = readBaseline(join(folder, baselineFile));
    report(folder, paths, baseline, ['HEAD']);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const commands = { check, staged: checkStaged, update };

try {
  commands[process.argv[2] ?? 'check']();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
