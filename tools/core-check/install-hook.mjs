import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

if (spawnSync('git', ['config', '--get', 'core.hooksPath']).status !== 1) {
  throw new Error(
    'Custom Git hooks detected. Chain tools/core-check/pre-push from your existing hook.',
  );
}
const path = execFileSync(
  'git',
  ['rev-parse', '--git-path', 'hooks/pre-push'],
  {
    encoding: 'utf8',
  },
).trim();
const hook = `#!/bin/sh
if test -f tools/core-check/pre-push; then
  exec sh tools/core-check/pre-push "$@"
fi
`;
if (existsSync(path)) {
  if (readFileSync(path, 'utf8') !== hook) {
    throw new Error(
      `Refusing to replace ${path}. Chain tools/core-check/pre-push from it.`,
    );
  }
} else {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, hook, { flag: 'wx', mode: 0o755 });
}
console.log(`Anima core check installed at ${path}`);
