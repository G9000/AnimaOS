import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

export const root = resolve(import.meta.dirname, '../..');
export const countingRoot = process.env.ANIMA_STANDARDS_ROOT;
export const baselinePath = join(import.meta.dirname, 'baseline.json');
export const countPrefix = 'standards-count=';

const allowed = /^\s*(?:Why|SAFETY): \S/;

export function readBaseline(path = baselinePath) {
  return existsSync(path)
    ? JSON.parse(readFileSync(path, 'utf8'))
    : { effects: {}, comments: {} };
}

export function repoPath(file) {
  const path = isAbsolute(file) ? relative(countingRoot ?? root, file) : file;
  return path.replaceAll('\\', '/');
}

export function isNeededComment(text) {
  const lines = text.trim().split('\n');
  return allowed.test(text) && lines.length <= 2 && text.trim().length <= 160;
}

export function total(counts) {
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
}

export function lowered(limits, counts, exists) {
  const next = {};
  const over = [];
  let moved = total(
    Object.fromEntries(
      Object.entries(limits).filter(([path]) => !exists(path)),
    ),
  );
  for (const [path, count] of Object.entries(counts)) {
    if (path in limits) {
      next[path] = Math.min(limits[path], count);
      if (count > limits[path]) over.push(path);
    } else if (count <= moved) {
      next[path] = count;
      moved -= count;
    } else {
      over.push(path);
    }
  }
  return { next, over };
}

export function raised(before, after) {
  return ['effects', 'comments'].filter(
    (kind) => total(after[kind]) > total(before[kind]),
  );
}
