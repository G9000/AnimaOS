import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { Approval, Run } from '@animaos/sdk';
import { snapshot } from '../owner';
import type { Installation } from '../install';
import { digest } from '../install';
import type { Task } from './cases';

type Card = Pick<
  Approval,
  | 'id'
  | 'runId'
  | 'sessionId'
  | 'agentId'
  | 'revision'
  | 'tool'
  | 'arguments'
  | 'canAllowRun'
>;

export function reviewKey(card: Card, workspaceDigest: string) {
  return digest(
    JSON.stringify([
      card.id,
      card.runId,
      card.sessionId,
      card.agentId,
      card.revision,
      card.tool,
      card.arguments,
      card.canAllowRun === true,
      workspaceDigest,
    ]),
  );
}

export function decision(input: string, key: string) {
  if (input.trim() === 'allow ' + key) return 'allow';
  if (input.trim() === 'allow_run ' + key) return 'allow_run';
  if (input.trim() === 'deny ' + key) return 'deny';
  return 'stale';
}

export function fixtureApproval(task: Task, tool: string) {
  return (
    task === 'browser' &&
    ['browser_navigate', 'browser_observe', 'browser_act'].includes(tool)
  );
}

type Pending = Card &
  Pick<Approval, 'status' | 'argumentsTruncated' | 'expiresAtMs'>;
type Review = {
  task: Task;
  run: Pick<Run, 'id' | 'agentId' | 'sessionId'>;
  card: Pending;
  directory: string;
  workspace: string;
  decide: Installation['decide'];
  pending: () => Promise<Pending[]>;
  review?: (key: string) => Promise<string>;
};

async function requestReview(
  { card, directory, workspace, task }: Review,
  key: string,
) {
  const pending = join(directory, 'pending-' + key + '.json');
  const result = join(directory, 'decision-' + key + '.txt');
  await writeFile(
    pending,
    JSON.stringify({
      key,
      task,
      workspace,
      tool: card.tool,
      arguments: card.arguments,
      canAllowRun: card.tool === 'bash' && card.canAllowRun === true,
    }),
    { flag: 'wx' },
  );
  const end = Math.min(Date.now() + 210_000, card.expiresAtMs - 1000);
  while (Date.now() < end) {
    try {
      return await readFile(result, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    await wait(250);
  }
  return 'deny ' + key;
}

export async function permit(request: Review) {
  const { run, card, task, pending, workspace, decide } = request;
  const fingerprint = async (current: Pending) => {
    assert.ok(
      current.status === 'pending' &&
        !current.argumentsTruncated &&
        current.expiresAtMs > Date.now(),
    );
    assert.ok(
      current.agentId === run.agentId &&
        current.sessionId === run.sessionId &&
        current.runId === run.id,
    );
    const files = await snapshot(workspace);
    return reviewKey(
      current,
      digest(JSON.stringify(Object.entries(files).sort())),
    );
  };
  const key = await fingerprint(card);
  const fixture = fixtureApproval(task, card.tool);
  const input = fixture
    ? 'allow ' + key
    : await (request.review?.(key) ?? requestReview(request, key));
  const action = decision(input, key);
  assert.notEqual(action, 'stale', 'Review must identify this exact request');
  if (action === 'allow_run') {
    assert.ok(
      card.tool === 'bash' && card.canAllowRun === true,
      'This request is not eligible for repeat approval',
    );
  }
  const current = (await pending()).find((x) => x.id === card.id);
  assert.ok(current);
  assert.equal(
    await fingerprint(current),
    key,
    'Permission or workspace changed during review',
  );
  await decide(
    card.id,
    card.revision,
    action === 'allow'
      ? 'allow_once'
      : action === 'allow_run'
        ? 'allow_run'
        : 'deny',
  );
  return { tool: card.tool, action, fixture };
}
