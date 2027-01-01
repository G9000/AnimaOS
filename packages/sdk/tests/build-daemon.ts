import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { TestProject } from 'vitest/node';
import { windowsPeer } from './private-test-home.js';

declare module 'vitest' {
  interface ProvidedContext {
    sdkDaemon: { binary: string; windowsPeer?: string };
  }
}

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const target = resolve(
  repository,
  process.env.CARGO_TARGET_DIR ?? 'target/cargo/validation',
);

export default async function buildDaemon(project: TestProject): Promise<void> {
  if (process.env.ANIMA_SKIP_SERVICE_TESTS === '1') return;
  await new Promise<void>((built, failed) => {
    spawn(
      'cargo',
      [
        'build',
        '--locked',
        '--manifest-path',
        join(repository, 'Cargo.toml'),
        '-p',
        'anima-daemon',
        '--bin',
        'anima-daemon',
        ...(process.platform === 'win32'
          ? ['--example', 'private_test_home_peer']
          : []),
        '--target-dir',
        target,
      ],
      { cwd: repository, windowsHide: true, stdio: 'inherit' },
    )
      .once('error', failed)
      .once('exit', (code) =>
        code === 0
          ? built()
          : failed(new Error(`Daemon build exited with ${String(code)}`)),
      );
  });
  const binary = join(
    target,
    'debug',
    process.platform === 'win32' ? 'anima-daemon.exe' : 'anima-daemon',
  );
  if (!(await stat(binary)).isFile())
    throw new Error('Daemon binary is unavailable');
  project.provide('sdkDaemon', {
    binary,
    ...(process.platform === 'win32' && { windowsPeer }),
  });
}
