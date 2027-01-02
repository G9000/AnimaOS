import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import * as filesystem from 'node:fs/promises';
import type { PathLike } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, stat: vi.fn(original.stat) };
});

import {
  cargoCleanArgs,
  measureRustCacheBytes,
  resolveRustCacheDir,
  rustCacheSizeWarning,
} from './rust-cache.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.mocked(filesystem.stat).mockReset();
  vi.restoreAllMocks();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('Rust build cache maintenance', () => {
  it('keeps Cargo output in the dedicated cache subdirectory', () => {
    const workspaceRoot = resolve('C:/workspace/animaos-kit');

    expect(resolveRustCacheDir(workspaceRoot)).toBe(
      resolve(workspaceRoot, 'target', 'cargo'),
    );
    expect(cargoCleanArgs(workspaceRoot)).toEqual([
      'clean',
      '--manifest-path',
      resolve(workspaceRoot, 'Cargo.toml'),
      '--target-dir',
      resolve(workspaceRoot, 'target', 'cargo'),
    ]);
  });

  it('measures files under the cache without counting its parent directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'anima-rust-cache-'));
    temporaryDirectories.push(root);
    const cache = resolveRustCacheDir(root);
    await mkdir(join(cache, 'debug', 'deps'), { recursive: true });
    await mkdir(join(root, 'target', 'notes'), { recursive: true });
    await writeFile(join(cache, 'debug', 'deps', 'library.rlib'), 'cargo');
    await writeFile(join(root, 'target', 'notes', 'keep.log'), 'user data');

    expect(await measureRustCacheBytes(cache)).toBe(5);
  });

  it('overlaps a bounded number of file reads and counts every result once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'anima-rust-cache-batch-'));
    temporaryDirectories.push(root);
    const files = 257;
    for (let index = 1; index <= files; index++) {
      await writeFile(join(root, `lib${index}.rlib`), Buffer.alloc(index));
    }
    const original = await vi.importActual<typeof filesystem>('node:fs/promises');
    let active = 0;
    let peak = 0;
    vi.mocked(filesystem.stat).mockImplementation((async (path: PathLike) => {
      peak = Math.max(peak, ++active);
      try {
        return await original.stat(path);
      } finally {
        active--;
      }
    }) as typeof filesystem.stat);

    expect(await measureRustCacheBytes(root)).toBe((files * (files + 1)) / 2);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThan(files);
  });

  it('fails the measurement when a file cannot be read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'anima-rust-cache-error-'));
    temporaryDirectories.push(root);
    await writeFile(join(root, 'restricted.rlib'), 'cargo');
    const denied = Object.assign(new Error('access denied'), { code: 'EACCES' });
    vi.mocked(filesystem.stat).mockRejectedValueOnce(denied);
    await expect(measureRustCacheBytes(root)).rejects.toBe(denied);
  });

  it('warns at the cache budget and stays quiet below it', () => {
    expect(rustCacheSizeWarning(64 * 1024 ** 3)).toContain('threshold: 64 GiB');
    expect(rustCacheSizeWarning(64 * 1024 ** 3 - 1)).toBeNull();
  });

  it('tolerates output disappearing while a concurrent build or prune changes it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'anima-rust-cache-race-'));
    temporaryDirectories.push(root);
    await mkdir(join(root, 'debug'));
    const gone = join(root, 'debug', 'gone.rlib');
    await writeFile(gone, 'gone');
    const originalStat = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).stat;
    vi.mocked(filesystem.stat).mockImplementation((async (path: PathLike) => {
      if (path === gone) {
        await rm(gone);
        throw Object.assign(new Error('file disappeared'), { code: 'ENOENT' });
      }
      return originalStat(path);
    }) as typeof filesystem.stat);
    expect(await measureRustCacheBytes(root)).toBe(0);
  });
});
