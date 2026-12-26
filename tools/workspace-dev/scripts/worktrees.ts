import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { cleanWorktrees, installHook } from '../src/worktree-cleanup.js';

const [command = 'status', repository = '.'] = process.argv.slice(2);
const cwd = resolve(repository);

if (command === 'status' || command === 'clean') {
  const apply = command === 'clean';
  const labels = apply
    ? { remove: 'Removed', 'clear-cache': 'Cleared Rust builds', keep: 'Kept' }
    : { remove: 'Would remove', 'clear-cache': 'Would clear Rust builds', keep: 'Would keep' };
  const results = await cleanWorktrees({ cwd, apply });
  for (const { path, branch, action, reason } of results) {
    console.log(`${labels[action]}: ${path}${branch ? ` [${branch}]` : ''} (${reason})`);
  }
  if (!results.length) console.log('Nothing to clean up.');
} else if (command === 'install-hook') {
  const path = await installHook(cwd, fileURLToPath(new URL('../../..', import.meta.url)));
  console.log(`Worktree cleanup installed at ${path}`);
} else {
  console.error('Usage: bun tools/workspace-dev/scripts/worktrees.ts <status|clean|install-hook> [repository]');
  process.exitCode = 2;
}
