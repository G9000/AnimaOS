import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const script = 'tools/code-standards/pre-commit';
const hook = `#!/bin/sh
if test -f ${script}; then
  exec sh ${script} "$@"
fi
`;

function install() {
  if (process.env.CI) return;
  const found = spawnSync(
    'git',
    ['rev-parse', '--git-path', 'hooks/pre-commit'],
    {
      encoding: 'utf8',
    },
  );
  if (found.status !== 0) return;
  const path = resolve(found.stdout.trim());
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, hook, { mode: 0o755 });
    console.log(`Code standards now run before each commit: ${path}`);
  } else if (readFileSync(path, 'utf8') !== hook) {
    console.warn(
      `${path} is not ours, so it was kept. Run "sh ${script}" from it to check code standards.`,
    );
  }
}

install();
