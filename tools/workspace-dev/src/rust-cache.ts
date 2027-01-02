import { readdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

const GIB = 1024 ** 3;
export const RUST_CACHE_WARNING_BYTES = 64 * GIB;
// Why: each worktree keeps its own cache, so a lower limit keeps them affordable together.
export const WORKTREE_RUST_CACHE_BYTES = 32 * GIB;
const CACHE_SCAN_BATCH_SIZE = 128;

export function resolveRustCacheDir(workspaceRoot: string): string {
  return resolve(workspaceRoot, 'target', 'cargo');
}

export function cargoCleanArgs(workspaceRoot: string): string[] {
  return [
    'clean',
    '--manifest-path',
    resolve(workspaceRoot, 'Cargo.toml'),
    '--target-dir',
    resolveRustCacheDir(workspaceRoot),
  ];
}

export async function measureRustCacheBytes(cacheDir: string): Promise<number> {
  let total = 0;
  const pending = [{ path: cacheDir, directory: true }];

  async function measure({ path, directory }: (typeof pending)[number]) {
    try {
      if (!directory) return (await stat(path)).size;
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.isDirectory() || entry.isFile()) {
          pending.push({
            path: resolve(path, entry.name),
            directory: entry.isDirectory(),
          });
        }
      }
      return 0;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
  }

  while (pending.length > 0) {
    const batch = pending.splice(-CACHE_SCAN_BATCH_SIZE);
    const sizes = await Promise.all(batch.map(measure));
    for (const size of sizes) total += size;
  }

  return total;
}

export function rustCacheSizeWarning(bytes: number): string | null {
  if (bytes < RUST_CACHE_WARNING_BYTES) return null;

  const gib = (bytes / GIB).toFixed(1);
  return `Rust build cache is ${gib} GiB by summed file size (warning threshold: ${RUST_CACHE_WARNING_BYTES / GIB} GiB). Run bun run rust:cache:clean to remove compiler outputs; files outside target/cargo are preserved.`;
}
