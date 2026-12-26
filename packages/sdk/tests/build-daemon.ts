import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { preparePrivateTestHome } from './private-test-home.js';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const target = resolve(
  repository,
  process.env.CARGO_TARGET_DIR ?? 'target/cargo/validation',
);

/**
 * Compile the daemon once before any spec starts. The service specs run the
 * same build in parallel workers under a deadline, so on a cold cache they
 * would otherwise spend that deadline compiling or waiting for Cargo's lock.
 */
export default async function buildDaemon(): Promise<void> {
  if (process.env.ANIMA_SKIP_SERVICE_TESTS === '1') return;
  await new Promise<void>((built, failed) => {
    spawn(
      'cargo',
      [
        'build',
        '--manifest-path',
        join(repository, 'Cargo.toml'),
        '-p',
        'anima-daemon',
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
  await preparePrivateTestHome();
}
