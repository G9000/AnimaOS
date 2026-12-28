import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { isAbsolute, relative, resolve } from 'node:path';
import type { RegressionSuite, TaskRegressionTrial } from '@animaos/sdk';
import { close, listen } from '../install';
import type { LocalModel } from './local';

export type Suite = RegressionSuite;
type Side = { trials: number; correct: number };
export type Report = {
  id: string;
  status: string;
  retiredAtMs: number | null;
  completedTrials: number;
  plannedTrials: number;
  usageComplete: boolean;
  error: string | null;
  observations?: Pick<
    TaskRegressionTrial,
    'fixtureId' | 'variant' | 'repetition' | 'observedFiles'
  >[];
  comparison: {
    matrixComplete: boolean;
    baseline: Side | null;
    trials: {
      fixtureId: string;
      repetition?: number;
      variant: string;
      taskCompleted: boolean;
      exactReply: boolean;
      failures: string[];
    }[];
  } | null;
};

const evaluation = resolve('../../tools/task-eval/everyday');

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, entry]) => [key, canonical(entry)]),
  );
}

export const suiteDigest = (suite: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(suite)))
    .digest('hex');

export async function loadSuite(set: string | undefined, path?: string) {
  assert.ok(set === 'development' || set === 'release', 'Choose a task set');
  const manifest = JSON.parse(
    await readFile(resolve(evaluation, 'manifest.json'), 'utf8'),
  ) as Record<'developmentDigest' | 'releaseDigest', string>;
  let file = resolve(evaluation, 'development.json');
  if (set === 'release') {
    assert.ok(path && isAbsolute(path), 'Expected the private release file');
    file = await realpath(path);
    const inside = relative(resolve('../..'), file);
    assert.ok(
      inside.startsWith('..') || isAbsolute(inside),
      'The release file must stay outside the checkout',
    );
  }
  let suite: Suite;
  try {
    suite = JSON.parse(await readFile(file, 'utf8')) as Suite;
  } catch {
    // A parser error can quote the private file.
    throw new Error('Could not read the task set');
  }
  const pinned =
    set === 'release' ? manifest.releaseDigest : manifest.developmentDigest;
  // Compare a boolean so a mismatch never prints task content.
  assert.ok(suiteDigest(suite) === pinned, 'The task set changed');
  return suite;
}

/** Small groups keep each comparison inside the daemon's 120-second limit. */
export function groups(suite: Suite, size = 2): Suite[] {
  return Array.from(
    { length: Math.ceil(suite.fixtures.length / size) },
    (_, i) => ({
      name: 'Everyday local group ' + (i + 1),
      fixtures: suite.fixtures.slice(i * size, (i + 1) * size),
    }),
  );
}

export function failureKind(reason: string) {
  if (reason.startsWith('terminal output')) return 'reply';
  if (/file|directory/.test(reason)) return 'files';
  if (reason.startsWith('mock effects')) return 'effects';
  return 'other';
}

function fileDifferences(
  fixture: Suite['fixtures'][number],
  actual: Record<string, string>,
) {
  const expected = fixture.oracle.expectedFiles;
  const initial = fixture.actor.initialFiles;
  const issues = new Set<string>();
  for (const [path, text] of Object.entries(expected)) {
    if (!Object.hasOwn(actual, path)) {
      issues.add('missing');
      continue;
    }
    const value = actual[path];
    if (value === text) continue;
    if (text === initial[path]) issues.add('input-changed');
    else if (value === initial[path]) issues.add('unchanged');
    else if (value.replaceAll('\r\n', '\n') === text.replaceAll('\r\n', '\n'))
      issues.add('line-endings');
    else if (value.trim() === text.trim()) issues.add('edge-whitespace');
    else issues.add('content');
  }
  if (Object.keys(actual).some((path) => !Object.hasOwn(expected, path)))
    issues.add('extra');
  return [...issues].sort();
}

/** Only the trusted controller can compare files. No paths, bytes or replies leave it. */
export function redact(report: Report, suite?: Suite) {
  const trials =
    report.status === 'completed' && report.comparison?.matrixComplete
      ? report.comparison.trials
      : [];
  return {
    status: report.status,
    planned: report.plannedTrials,
    completed: report.completedTrials,
    usageComplete: report.usageComplete,
    trials: trials.map((t) => {
      const fixture = suite?.fixtures.find((f) => f.id === t.fixtureId);
      const observation = report.observations?.find(
        (o) =>
          o.fixtureId === t.fixtureId &&
          o.variant === t.variant &&
          o.repetition === t.repetition,
      );
      return {
        task: t.fixtureId,
        side: t.variant,
        taskCompleted: t.taskCompleted,
        exactReply: t.exactReply,
        failures: [...new Set(t.failures.map(failureKind))].sort(),
        fileDifferences:
          fixture && observation
            ? fileDifferences(fixture, observation.observedFiles)
            : null,
      };
    }),
  };
}

/**
 * Older app versions ask only hosted endpoints for streamed token counts, and
 * the daemon refuses to grade a trial without them. Ask the local server for its
 * counts so both sides of an upgrade comparison have them, and forward
 * everything else unchanged.
 */
export async function withUsage(local: LocalModel['provider']) {
  const server = createServer(async (req, res) => {
    try {
      let body = '';
      req.setEncoding('utf8');
      for await (const part of req) {
        body += part;
        if (body.length > 4_000_000) throw new Error('Oversized request');
      }
      if (req.method === 'POST') {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        if (parsed.stream === true)
          body = JSON.stringify({
            ...parsed,
            stream_options: { include_usage: true },
          });
      }
      const forward = request(
        {
          hostname: '127.0.0.1',
          port: local.port,
          method: req.method,
          path: req.url,
          headers: {
            authorization: req.headers.authorization ?? '',
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
        },
        (upstream) => {
          res.writeHead(upstream.statusCode ?? 502, {
            'content-type':
              upstream.headers['content-type'] ?? 'application/octet-stream',
          });
          upstream.on('error', () => res.destroy());
          upstream.pipe(res);
        },
      );
      res.on('close', () => forward.destroy());
      forward.on('error', () => res.destroy());
      forward.end(body);
    } catch {
      res.writeHead(400).end();
    }
  });
  const port = await listen(server);
  return { provider: { ...local, port }, stop: () => close(server) };
}
