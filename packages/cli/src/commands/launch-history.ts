import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const LAUNCH_HISTORY_FILENAME = 'anima-history.json';
const MAX_HISTORY_ENTRIES = 100;

export interface LaunchRecord {
  id: string;
  timestamp: number;
  task: string;
  result: string;
  isError: boolean;
  label?: string;
}

function historyPath(dir: string): string {
  return join(dir, LAUNCH_HISTORY_FILENAME);
}

function isLaunchRecord(value: unknown): value is LaunchRecord {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Partial<LaunchRecord>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.timestamp === 'number' &&
    typeof candidate.task === 'string' &&
    typeof candidate.result === 'string' &&
    typeof candidate.isError === 'boolean' &&
    (typeof candidate.label === 'undefined' ||
      typeof candidate.label === 'string')
  );
}

function loadLaunchHistory(dir: string): LaunchRecord[] {
  try {
    const parsed = JSON.parse(
      readFileSync(historyPath(dir), 'utf-8'),
    ) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter(isLaunchRecord).slice(-MAX_HISTORY_ENTRIES);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }

    return [];
  }
}

function saveLaunchHistory(dir: string, entries: LaunchRecord[]): void {
  writeFileSync(
    historyPath(dir),
    JSON.stringify(entries.slice(-MAX_HISTORY_ENTRIES), null, 2) + '\n',
  );
}

export function appendLaunchHistory(
  dir: string,
  entry: LaunchRecord,
): LaunchRecord[] {
  const nextEntries = [...loadLaunchHistory(dir), entry].slice(
    -MAX_HISTORY_ENTRIES,
  );
  saveLaunchHistory(dir, nextEntries);
  return nextEntries;
}
