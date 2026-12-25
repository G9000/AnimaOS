import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { cleanWorktrees, POST_MERGE_HOOK, postMergeHookPath } from '../src/worktree-cleanup.js';

const command = process.argv[2] ?? 'status';
const cwd = process.cwd();

if (command === 'status' || command === 'clean') {
  const apply = command === 'clean';
  const labels = apply
    ? { remove: 'Removed', 'clear-cache': 'Cleared build cache', keep: 'Kept' }
    : { remove: 'Would remove', 'clear-cache': 'Would clear build cache', keep: 'Would keep' };
  const results = await cleanWorktrees({ cwd, apply });
  for (const { path, branch, action, reason } of results) {
    console.log(`${labels[action]}: ${path}${branch ? ` [${branch}]` : ''} (${reason})`);
  }
  if (!results.length) console.log('No extra worktrees.');
} else if (command === 'install-hook') {
  const path = await postMergeHookPath(cwd);
  const current = await readFile(path, 'utf8').catch(() => undefined);
  if (current !== undefined && current !== POST_MERGE_HOOK) {
    throw new Error(`Refusing to replace ${path}. Chain tools/workspace-dev/post-merge from it.`);
  }
  if (current === undefined) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, POST_MERGE_HOOK, { flag: 'wx', mode: 0o755 });
  }
  console.log(`Worktree cleanup installed at ${path}`);
} else {
  console.error('Usage: bun tools/workspace-dev/scripts/worktrees.ts <status|clean|install-hook>');
  process.exitCode = 2;
}
