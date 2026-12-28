import { writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { Approval, ApprovalPage, ApprovalPolicy, Run } from '@animaos/sdk';
import { expect, test, type Page } from '@playwright/test';
import type { Request } from './actor';
import { withInstallation, type Installation } from './install';
import { readOwner, setup } from './owner';
import { startProvider, type Turn } from './provider';

// The shared transport's default Turn advertises only its own file tools.
type Provider = Pick<
  Awaited<ReturnType<typeof startProvider>>,
  'id' | 'model'
> & {
  state: { turn: Turn | Inspection | undefined; failures: string[] };
};
const policy: ApprovalPolicy = {
  exec: 'ask',
  write: 'deny',
  network: 'deny',
  delegate: 'deny',
};
const command = '{"command":"pwd"}';
const cases = [
  { id: 'single', checks: 3, choice: 'allow_once', prompts: 3 },
  { id: 'repeat', checks: 3, choice: 'allow_run', prompts: 1 },
  { id: 'fresh', checks: 1, choice: 'allow_once', prompts: 1 },
] as const;
type Scenario = (typeof cases)[number];

// Issue exactly one fixed call per response. No request content becomes a command.
class Inspection implements Pick<
  Turn,
  'phase' | 'release' | 'prompt' | 'requests'
> {
  readonly ids: string[] = [];
  readonly prompt: string;
  readonly reply: string;
  requests = 0;
  phase = 'waiting for request';
  release = () => undefined;

  constructor(readonly scenario: Scenario) {
    this.prompt =
      'Use bash to run pwd ' +
      (scenario.checks === 1 ? 'once' : 'three times') +
      ', one check at a time. Do not run anything else. Check ' +
      scenario.id +
      '.';
    this.reply = 'Finished the ' + scenario.id + ' directory check.';
  }

  async respond({ messages, tools }: Request) {
    this.phase = this.scenario.id + ' request ' + ++this.requests;
    const user = messages.map((m) => m.role).lastIndexOf('user');
    expect(user).toBeGreaterThanOrEqual(0);
    expect(messages[user].content).toBe(this.prompt);
    this.phase = this.scenario.id + ' previous results ' + this.ids.length;
    const results = messages.slice(user + 1).filter((m) => m.role === 'tool');
    expect(results.map((m) => m.tool_call_id)).toEqual(this.ids);
    expect(this.requests).toBe(this.ids.length + 1);
    if (this.ids.length === this.scenario.checks) {
      this.phase = 'reply';
      return { content: this.reply };
    }
    this.phase = this.scenario.id + ' bash schema ' + this.requests;
    expect(tools?.some((tool) => tool.function.name === 'bash')).toBe(true);
    const id = 'call_pwd_' + this.scenario.id + '_' + this.requests;
    this.ids.push(id);
    return {
      tool_calls: [
        {
          id,
          index: 0,
          type: 'function',
          function: { name: 'bash', arguments: command },
        },
      ],
    };
  }
}

function windowsPath(value: string) {
  return value
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/\/\?\//, '')
    .replace(/^([a-z]):\//i, '/$1/')
    .replace(/\/$/, '')
    .toLowerCase();
}

async function review(
  page: Page,
  request: Approval,
  choice: Scenario['choice'],
) {
  const card = page.getByLabel('Approval needed: bash', { exact: true });
  await expect(card.getByLabel('Command', { exact: true })).toHaveText('pwd');
  if (choice === 'allow_run') {
    await card
      .getByRole('button', { name: 'Ask less often', exact: true })
      .click();
  }
  const button =
    choice === 'allow_run'
      ? card.getByRole('button', { name: /^Allow exact repeats this run/ })
      : card.getByRole('button', { name: 'Run it', exact: true });
  const path = '/api/approvals/' + encodeURIComponent(request.id) + '/decision';
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' && new URL(r.url()).pathname === path,
      { timeout: 15_000 },
    ),
    button.click(),
  ]);
  expect(response.request().postDataJSON()).toEqual({
    decision: choice,
    revision: request.revision,
  });
  expect(response.status()).toBe(200);
  const { approval } = (await response.json()) as { approval: Approval };
  expect(approval).toMatchObject({
    id: request.id,
    status: 'allowed',
    resolution: {
      decision: choice,
      resolvedBy: 'owner',
      matcher: null,
      ruleId: null,
    },
  });
}

async function inspect(
  page: Page,
  app: Installation,
  provider: Provider,
  agentId: string,
  scenario: Scenario,
  evidence: Record<string, unknown>,
) {
  const turn = new Inspection(scenario);
  provider.state.turn = turn;
  const decisions: string[] = [];
  Object.assign(evidence, { ...scenario, decisions, passed: false });
  await page.getByRole('textbox', { name: 'Message Anima' }).fill(turn.prompt);
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        new URL(r.url()).pathname.endsWith('/runs'),
      { timeout: 15_000 },
    ),
    page.getByRole('button', { name: 'Send', exact: true }).click(),
  ]);
  expect(response.status()).toBe(202);
  const { run } = (await response.json()) as { run: Run };
  expect(run).toMatchObject({
    agentId,
    source: 'web',
    model: provider.model,
    provider: provider.id,
    input: { text: turn.prompt },
  });
  const owner = encodeURIComponent(agentId);
  const api = '/api/agents/' + owner;
  const current = async () =>
    (await app.read<{ run: Run }>(api + '/runs/' + encodeURIComponent(run.id)))
      .run;
  const approvals = async (status: 'pending' | 'decided') =>
    (
      await app.read<ApprovalPage>(
        '/api/approvals?status=' + status + '&agentId=' + owner,
      )
    ).approvals.filter((item) => item.runId === run.id);
  const seen = new Set<string>();
  for (;;) {
    let pending: Approval[] = [];
    await expect
      .poll(
        async () => {
          if (provider.state.failures.length) return 'script failed';
          const latest = await current();
          evidence.status = latest.status;
          evidence.receipts = latest.actionReceipts?.map((item) => item.status);
          if (latest.status === 'awaiting_approval') {
            pending = await approvals('pending');
            if (pending.length) return 'review';
          }
          return ['queued', 'running', 'awaiting_approval'].includes(
            latest.status,
          )
            ? 'waiting'
            : 'settled';
        },
        { timeout: 40_000, intervals: [80, 150, 250] },
      )
      .not.toBe('waiting');
    expect(provider.state.failures).toEqual([]);
    if (!pending.length) break;
    expect(pending).toHaveLength(1);
    expect(seen.size).toBeLessThan(scenario.prompts);
    const request = pending[0];
    expect(seen.has(request.id)).toBe(false);
    expect(request).toMatchObject({
      agentId,
      sessionId: run.sessionId,
      toolCallId: turn.ids[seen.size],
      status: 'pending',
      class: 'exec',
      tool: 'bash',
      arguments: command,
      argumentsTruncated: false,
      canAllowRun: true,
    });
    await review(page, request, scenario.choice);
    seen.add(request.id);
    decisions.push(scenario.choice);
  }
  const final = await current();
  expect(final.status).toBe('completed');
  expect(final.replyMessageId).toBeTruthy();
  expect(final.steps.some((step) => step.fallbackReason)).toBe(false);
  await expect(page.getByText(turn.reply, { exact: true })).toHaveCount(1);
  expect(seen.size).toBe(scenario.prompts);
  expect(await approvals('pending')).toEqual([]);
  const history = await approvals('decided');
  expect(history.map((item) => item.id).sort()).toEqual([...seen].sort());
  expect(
    history.every((item) => item.resolution?.decision === scenario.choice),
  ).toBe(true);
  const receipts = final.actionReceipts ?? [];
  expect(receipts).toHaveLength(scenario.checks);
  expect(receipts.map((receipt) => receipt.toolCallId)).toEqual(turn.ids);
  for (const receipt of receipts) {
    expect(receipt.name).toBe('bash');
    expect(receipt.status).toBe('succeeded');
    expect(receipt.durability).toBe('persistent');
    expect(receipt.argumentsPreview).toBe(command);
    expect(receipt.argumentsTruncated || receipt.resultTruncated).toBe(false);
    const actual = windowsPath(receipt.resultPreview ?? '');
    const expected = windowsPath(app.workspace);
    const local = process.env.LOCALAPPDATA;
    // Git for Windows can show the user's local Temp directory as /tmp.
    const temp = local ? windowsPath(join(local, 'Temp')) + '/' : undefined;
    const alias =
      temp && expected.startsWith(temp)
        ? '/tmp/' + expected.slice(temp.length)
        : undefined;
    expect(actual === expected || actual === alias).toBe(true);
  }
  const { rules } = await app.read<{ rules: unknown[] }>(
    api + '/approval-rules',
  );
  expect(rules).toEqual([]);
  Object.assign(evidence, {
    modelRequests: turn.requests,
    ownerPrompts: history.length,
    verifiedWorkspaceChecks: receipts.length,
    savedRules: rules.length,
    passed: true,
  });
  return run;
}

test('installed owner approves exact pwd repeats once and reviews the next turn', async ({
  browser,
}, info) => {
  expect(process.env.ANIMA_PILOT_REPEAT).toBe('pwd');
  expect(process.env.ANIMA_PILOT_BILL).toBeFalsy();
  expect(process.env.ANIMA_PILOT_PORTABLE_SHA256).toBeUndefined();
  expect(process.env.ANIMA_PILOT_DISCOVERY).toBeFalsy();
  const source = process.env.ANIMA_PILOT_UPGRADE_BINARY ?? '';
  const dist = process.env.ANIMA_PILOT_UPGRADE_DIST ?? '';
  const revision = process.env.ANIMA_PILOT_UPGRADE_REVISION ?? '';
  if (source || dist || revision) {
    expect(isAbsolute(source) && isAbsolute(dist)).toBe(true);
    expect(revision).toMatch(/^[a-f0-9]{40}$/);
  }
  const provider = await startProvider();
  const tasks: Record<string, unknown>[] = [];
  const report = {
    measurement: 'offline scripted pwd through owner chat',
    release: 'hold',
    provider: provider.model,
    browser: 'msedge ' + browser.version(),
    prior: {},
    candidate: {},
    restored: {},
    failures: provider.state.failures,
    blockedRequests: 0,
    reconfirmedCustomShell: false,
    tasks,
    passed: false,
  };
  let ownerId = '';
  const checkProfile = async (app: Installation) => {
    const owner = await readOwner(app);
    expect(owner.id).toBe(ownerId);
    expect(owner.config.model).toBe(provider.model);
    expect(owner.config.tools?.map((tool) => tool.name)).toEqual(['bash']);
    const saved = await app.read<{ policy: ApprovalPolicy }>(
      '/api/agents/' + encodeURIComponent(owner.id) + '/approval-policy',
    );
    expect(saved.policy).toEqual(policy);
  };
  const visit = async (
    app: Installation,
    initialize: boolean,
    exercise: boolean,
  ) => {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    try {
      await page.route('**/*', (route) => {
        if (new URL(route.request().url()).origin === app.origin)
          return route.continue();
        report.blockedRequests++;
        return route.abort();
      });
      if (initialize) {
        await setup(
          page,
          app,
          provider.model,
          source ? 'upgrade-source' : 'current',
        );
        ownerId = (await readOwner(app)).id;
        await app.setTools(ownerId, ['bash'], policy);
      } else {
        await page.goto(app.launch).catch(() => {
          throw new Error('Upgraded owner console could not open');
        });
      }
      await checkProfile(app);
      if (!exercise) return;
      if (!initialize) {
        // A legacy tool list alone never opts an upgraded owner into host execution.
        await app.setTools(ownerId, ['bash'], policy);
        await checkProfile(app);
        report.reconfirmedCustomShell = true;
      }
      const runs: Run[] = [];
      for (const scenario of cases) {
        const evidence = {};
        tasks.push(evidence);
        runs.push(
          await inspect(page, app, provider, ownerId, scenario, evidence),
        );
      }
      expect(new Set(runs.map((run) => run.id)).size).toBe(cases.length);
      expect(new Set(runs.map((run) => run.sessionId)).size).toBe(1);
      await checkProfile(app);
    } finally {
      await page.close();
    }
  };
  try {
    try {
      await withInstallation(
        provider,
        async (app) => {
          report.candidate = app.build;
          await visit(app, !source, true);
        },
        source
          ? {
              source,
              revision,
              dist,
              async check(app) {
                report.prior = app.build;
                await visit(app, true, false);
              },
              async checkRestored(app) {
                report.restored = app.build;
                expect(report.restored).toEqual(report.prior);
                await checkProfile(app);
              },
            }
          : undefined,
      );
    } finally {
      await provider.stop();
    }
    expect(report.failures).toEqual([]);
    expect(report.blockedRequests).toBe(0);
    report.passed = true;
  } finally {
    await writeFile(
      info.outputPath('evidence.json'),
      JSON.stringify(report, null, 2) + '\n',
      {
        flag: 'wx',
      },
    );
  }
});
