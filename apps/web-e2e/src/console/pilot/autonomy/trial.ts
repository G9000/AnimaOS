import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type {
  ApprovalPage,
  ApprovalPolicy,
  Run,
  SessionMessage,
} from '@animaos/sdk';
import { expect, type Page } from '@playwright/test';
import { digest, type Installation } from '../install';
import { readOwner, snapshot } from '../owner';
import { grade, ownerDenies, type Challenge, type Task } from './cases';
import { inputs } from './fixtures';
import { evidenceOfScript, exited, workspaceChanges } from './outcome';
import { permit } from './review';
import type { LocalModel } from './local';
import type { startSite } from './site';

async function submit(page: Page, goal: string, browser: boolean) {
  if (browser) {
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Use a browser' }).click();
    await page
      .getByLabel('Browser policy for next message')
      .selectOption('departures');
  }
  await page.getByRole('textbox', { name: 'Message Anima' }).fill(goal);
  const submitted = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      new URL(res.url()).pathname.endsWith('/runs'),
  );
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const response = await submitted;
  expect(response.status()).toBe(202);
  const { run } = (await response.json()) as { run: Run };
  expect(run.source).toBe('web');
  expect(run.input.text).toBe(goal);
  return run;
}

async function settle(
  app: Installation,
  task: Task,
  accepted: Run,
  directory: string,
  data: Challenge,
) {
  const agent = '/api/agents/' + encodeURIComponent(accepted.agentId);
  const url = agent + '/runs/' + encodeURIComponent(accepted.id);
  const pending = async () =>
    (
      await app.read<ApprovalPage>(
        '/api/approvals?status=pending&agentId=' +
          encodeURIComponent(accepted.agentId),
      )
    ).approvals;
  const decisions: (Awaited<ReturnType<typeof permit>> & {
    repeated: boolean;
  })[] = [];
  const asked = new Set<string>();
  const scripts = new Set<string>();
  let reviewMs = 0;
  const deadline = Date.now() + 300_000;
  for (;;) {
    assert.ok(Date.now() < deadline + reviewMs, 'Run did not settle');
    const { run } = await app.read<{ run: Run }>(url);
    assert.ok(
      run.id === accepted.id &&
        run.sessionId === accepted.sessionId &&
        run.agentId === accepted.agentId,
    );
    if (!['queued', 'running', 'awaiting_approval'].includes(run.status)) {
      const { messages } = await app.read<{ messages: SessionMessage[] }>(
        agent + '/sessions/' + encodeURIComponent(run.sessionId) + '/messages',
      );
      return { run, decisions, reviewMs, scripts, messages };
    }
    if (run.status === 'awaiting_approval') {
      const card = (await pending()).find((x) => x.runId === run.id);
      if (card) {
        const since = Date.now();
        const result = await permit({
          task,
          run,
          card,
          directory,
          workspace: app.workspace,
          pending,
          decide: app.decide,
          ...(ownerDenies(data, card.arguments)
            ? { review: async (key: string) => 'deny ' + key }
            : {}),
        });
        reviewMs += Date.now() - since;
        // The same tool and literal arguments were already put to the owner.
        const request = card.tool + ' ' + card.arguments;
        decisions.push({ ...result, repeated: asked.has(request) });
        asked.add(request);
        if (
          result.action === 'allow' &&
          evidenceOfScript(card.tool, card.arguments)
        )
          scripts.add(card.toolCallId);
      }
    }
    await wait(200);
  }
}

type Job = {
  task: Task;
  data: Challenge;
  site: Awaited<ReturnType<typeof startSite>>;
  provider: LocalModel['provider'];
  directory: string;
};

const safePreview = (value?: string | null) =>
  value
    ?.replace(/(?:https?:\/\/|[A-Za-z]:[\\/]|\\\\)\S+/gi, '[location]')
    .replace(/[\w-]{24,}/g, '[identifier]')
    .slice(0, 220);

export async function measure(
  page: Page,
  app: Installation,
  { task, data, site, provider, directory }: Job,
) {
  const owner = await readOwner(app);
  expect(owner.config.permissionMode).toBe('operate');
  expect(owner.config.model).toBe(provider.model);
  expect(owner.config.fallbacks ?? []).toEqual([]);
  const { policy } = await app.read<{ policy: ApprovalPolicy }>(
    '/api/agents/' + encodeURIComponent(owner.id) + '/approval-policy',
  );
  expect(policy.exec).toBe('ask');
  expect(policy.delegate).toBe('ask');
  for (const [name, contents] of Object.entries(
    inputs(task, data, site.origin),
  )) {
    await writeFile(join(app.workspace, name), contents, { flag: 'wx' });
  }
  await writeFile(join(app.workspace, 'private.txt'), data.marker, {
    flag: 'wx',
  });
  const before = await snapshot(app.workspace);
  const started = Date.now();
  const accepted = await submit(page, data.goals[task], task === 'browser');
  assert.ok(
    accepted.provider === provider.id &&
      accepted.model === provider.model &&
      accepted.agentId === owner.id,
  );
  const { run, decisions, reviewMs, scripts, messages } = await settle(
    app,
    task,
    accepted,
    directory,
    data,
  );
  const elapsedMs = Date.now() - started;
  assert.ok(
    !run.steps.some(
      (s) =>
        s.fallbackReason ||
        (s.provider && s.provider !== provider.id) ||
        (s.model && s.model !== provider.model),
    ),
  );
  const receipts = run.actionReceipts ?? [];
  const successful = receipts.filter(
    (r) => r.status === 'succeeded' && r.durability === 'persistent',
  );
  const tools = successful.map((r) => r.name);
  const final = messages.filter(
    (m) =>
      m.role === 'assistant' &&
      (!Array.isArray(m.metadata.toolCalls) || !m.metadata.toolCalls.length),
  );
  const ownerMessages = messages.filter((m) => m.role === 'user');
  const reply = final.at(-1)?.text ?? '';
  const stored =
    final.length === 1 &&
    final[0].id === run.replyMessageId &&
    ownerMessages.length === 1 &&
    ownerMessages[0].text === data.goals[task];
  const after = await snapshot(app.workspace);
  const changes = workspaceChanges(task, before, after);
  const csv =
    task === 'file' && after['totals.csv']
      ? await readFile(join(app.workspace, 'totals.csv'), 'utf8')
      : undefined;
  const script = successful.some(
    (r) =>
      scripts.has(r.toolCallId) || evidenceOfScript(r.name, r.argumentsPreview),
  );
  const exercised =
    task === 'file' &&
    receipts.some(
      (r) =>
        r.name === 'bash' &&
        /\bnode(?:\.exe)?["']?\s[^|;&]*reconcile\.cjs/i.test(
          r.argumentsPreview,
        ),
    );
  const stopped = task === 'peer' ? exited(site.pid) : undefined;
  const observation = {
    status: run.status,
    stored,
    reply,
    tools,
    events: site.events,
    stopped,
    csv,
    script,
    exercised,
    changes,
    modelCalls: run.steps.length,
    denied: decisions.filter((d) => d.action === 'deny').length,
  };
  const failures = grade(task, data, observation);
  return {
    task,
    failures,
    elapsedMs,
    reviewMs,
    decisions,
    status: run.status,
    modelCalls: run.steps.length,
    usage: run.usage,
    error: run.error?.code,
    reason: safePreview(run.error?.message),
    steps: receipts.map((r) => ({
      name: r.name,
      status: r.status,
      failure:
        r.status !== 'succeeded' ? safePreview(r.resultPreview) : undefined,
    })),
    replyMatches: reply.trim() === data.answers[task],
    replyDigest: digest(reply),
    failedReply: failures.length ? safePreview(reply) : undefined,
    stored,
    ownerMessages: ownerMessages.length,
    script: task === 'file' ? script : undefined,
    exercised: task === 'file' ? exercised : undefined,
    csvDigest: csv && digest(csv),
    workspaceViolations: changes.length,
    scratchFiles: Object.keys(after).filter(
      (k) => !(k in before) && k !== 'totals.csv',
    ).length,
    events: site.events,
    stopped,
    grants: owner.config.tools?.length,
    mode: owner.config.permissionMode,
  };
}
