import { readFile, readdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type {
  AgentSummary,
  ApprovalPolicy,
  Run,
  SessionMessage,
  WorkspaceBootstrapRequest,
} from '@animaos/sdk';
import { expect, test, type Page } from '@playwright/test';
import { scenarios, type Scenario } from './cases';
import { withInstallation, digest, type Installation } from './install';
import { startProvider, Turn } from './provider';
import { startLiveProvider } from './live';
import { freezeUsage, matchBaseline, reviewUsage, usagePlan } from './baseline';

type App = Installation;
type Provider = Awaited<
  ReturnType<typeof startProvider | typeof startLiveProvider>
>;
type Files = Record<string, string>;

async function readOwner(app: App) {
  const { agents } = await app.read<{ agents: AgentSummary[] }>(
    '/api/agents?view=summary',
  );
  const matches = agents.filter((agent) => agent.state.config.name === 'Nova');
  expect(matches).toHaveLength(1);
  return matches[0].state;
}

async function setup(page: Page, app: App, model: string) {
  await page.goto(app.launch).catch(() => {
    throw new Error('Owner console could not open');
  });
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Set up Anima').click();
  await page.getByLabel('Model', { exact: true }).selectOption('__custom__');
  await page.getByLabel('Custom model').fill(model);
  await button('Continue').click();
  await page.getByRole('textbox', { name: 'Agent name' }).fill('Nova');
  await button('Continue').click();
  await button('Continue').click();
  await button("Skip, I'll type").click();
  await expect(page).toHaveURL(/#\/s\//);
  await expect(
    page.getByRole('textbox', { name: 'Message Nova' }),
  ).toBeVisible();
}

async function snapshot(root: string, prefix = '', files: Files = {}) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const name = prefix + entry.name;
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files[name + '/'] = 'directory';
      await snapshot(path, name + '/', files);
    } else {
      expect(entry.isFile()).toBe(true);
      files[name] = digest(await readFile(path));
    }
  }
  return files;
}

async function checkFiles(root: string, expected: Files) {
  expect(await snapshot(root)).toEqual(expected);
}

function checkReceipts(run: Run, turn: Turn, task: Scenario) {
  const receipts = run.actionReceipts ?? [];
  const seen = new Set<string>();
  const saved: string[] = [];
  const sources = new Set<string>();
  for (const receipt of receipts) {
    const call = turn.calls.get(receipt.toolCallId);
    expect(receipt.name).toBe(call?.name);
    expect(seen.has(receipt.toolCallId)).toBe(false);
    seen.add(receipt.toolCallId);
    expect(receipt.durability).toBe('persistent');
    expect(receipt.status).toBe('succeeded');
    if (receipt.name === 'write_file') saved.push(String(call?.args.file_path));
    if (receipt.name === 'read_file') sources.add(String(call?.args.file_path));
  }
  expect(saved.sort()).toEqual(Object.keys(task.outputs).sort());
  expect([...sources].sort()).toEqual(Object.keys(task.sources).sort());
  // A stale reference is rejected before handler dispatch, without a write receipt.
  const witnessed = new Set(receipts.map((r) => r.name));
  for (const name of run.toolsStarted) {
    expect(
      witnessed.has(name) || (task.change && name === 'write_file'),
    ).toBeTruthy();
  }
  expect(
    Array.from(turn.calls.entries())
      .filter(([id]) => !seen.has(id))
      .map(([, c]) => c.name),
  ).toEqual(task.change || task.stop ? ['write_file'] : []);
}

async function perform(
  page: Page,
  app: App,
  provider: Provider,
  task: Scenario,
  workspace: Files,
  replies: string[],
  evidence: Record<string, unknown>,
) {
  for (const [name, text] of Object.entries(task.sources)) {
    if (!(name in workspace))
      await writeFile(join(app.workspace, name), text, { flag: 'wx' });
    workspace[name] = digest(text);
  }
  await checkFiles(app.workspace, workspace);
  const failureText = (message: string | null | undefined) =>
    message && provider.id === 'openai'
      ? message
          .replace(/(?:https?:\/\/|[A-Za-z]:[\\/]|\\\\)\S+/gi, '[location]')
          .replace(/[\w-]{24,}/g, '[identifier]')
          .slice(0, 200)
      : undefined;
  const turn = new Turn(
    task.prompt,
    Boolean(task.change || task.stop),
    Object.keys(task.sources),
    task.writable,
    task.unselected,
  );
  provider.state.turn = turn;
  const started = Date.now();
  const inputs = ['Send'];
  Object.assign(evidence, {
    id: task.id,
    prompt: task.prompt,
    inputs,
    sources: task.sources,
    startedAt: new Date(started).toISOString(),
    passed: false,
  });
  await page.getByRole('textbox', { name: 'Message Nova' }).fill(task.prompt);
  const submitted = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      new URL(res.url()).pathname.endsWith('/runs'),
    { timeout: 10_000 },
  );
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const response = await submitted;
  expect(response.status()).toBe(202);
  const { run: accepted } = (await response.json()) as { run: Run };
  expect(accepted.source).toBe('web');
  expect(accepted.model).toBe(provider.model);
  expect(accepted.provider).toBe(provider.id);
  const agent = '/api/agents/' + encodeURIComponent(accepted.agentId);
  const current = async () =>
    (await app.read<{ run: Run }>(agent + '/runs/' + accepted.id)).run;
  let paused = false;
  try {
    await expect
      .poll(
        async () => {
          const run = await current();
          evidence.status = run.status;
          evidence.receipts = run.actionReceipts?.map((r) => [
            r.name,
            r.status,
          ]);
          if (provider.state.failures.length) return 'error';
          if (turn.paused && !paused) {
            paused = true;
            await checkFiles(app.workspace, workspace);
            if (task.change) {
              inputs.push('Change source');
              evidence.change = task.change;
              for (const [file, content] of Object.entries(task.change)) {
                await writeFile(join(app.workspace, file), content);
                workspace[file] = digest(content);
              }
              turn.release();
            } else if (task.stop) {
              inputs.push('Stop');
              await page
                .getByRole('button', { name: 'Stop', exact: true })
                .click();
            }
          }
          if (run.status === 'awaiting_approval') {
            const card = page.getByLabel('Approval needed: write_file', {
              exact: true,
            });
            await card
              .getByRole('button', { name: 'Allow once', exact: true })
              .click();
            inputs.push('Allow once for file write');
          }
          return ['queued', 'running', 'awaiting_approval'].includes(run.status)
            ? 'pending'
            : 'settled';
        },
        {
          timeout: provider.id === 'anthropic' ? 120_000 : 30_000,
          intervals: [80, 150, 250],
        },
      )
      .not.toBe('pending');
    if (provider.state.failures.length)
      evidence.blockedAt = provider.state.failures[0];
    if (task.stop) {
      expect((await current()).status).toBe('cancelled');
      turn.release();
      await expect.poll(() => turn.phase).toBe('write_file');
    }
    const run = await current();
    Object.assign(evidence, {
      route: run.source,
      terminal: run.status,
      steps: run.steps.length,
      provider: run.provider,
      statuses: run.actionReceipts?.map((r) => {
        const path = turn.calls.get(r.toolCallId)?.args.file_path;
        const file =
          typeof path === 'string' &&
          [...turn.readable, ...turn.writable].includes(path)
            ? path
            : undefined;
        return {
          name: r.name,
          file,
          status: r.status,
          durationMs: r.durationMs,
          failure:
            r.status === 'failed' ? failureText(r.resultPreview) : undefined,
        };
      }),
      replyStored: Boolean(run.replyMessageId),
      error: run.error?.code ?? null,
      failure: failureText(run.error?.message),
    });
    const names = await readdir(app.workspace);
    evidence.unexpectedFiles = names.filter(
      (file) =>
        !(file in workspace) &&
        !(file + '/' in workspace) &&
        !(file in task.outputs),
    ).length;
    evidence.fileChecks = Object.fromEntries(
      await Promise.all(
        Object.entries(task.outputs).map(async ([file, text]) => [
          file,
          names.includes(file) &&
            digest(await readFile(join(app.workspace, file))) === digest(text),
        ]),
      ),
    );
    const history = await app.read<{ messages: SessionMessage[] }>(
      agent + '/sessions/' + encodeURIComponent(run.sessionId) + '/messages',
    );
    const assistant = history.messages.filter((m) => m.role === 'assistant');
    const messages = assistant.filter(
      (m) =>
        !Array.isArray(m.metadata.toolCalls) || !m.metadata.toolCalls.length,
    );
    evidence.progressMessages = assistant.filter(
      (m) => !messages.includes(m) && m.text !== '',
    ).length;
    const checked = [...turn.calls.values()].filter(
      (c) =>
        c.name === 'write_file' &&
        Array.isArray(c.args.source_refs) &&
        c.args.source_refs.length > 0,
    ).length;
    evidence.checkedWriteRequests = checked;
    if (task.unselected) expect(checked).toBe(0);
    if (task.change || task.stop) {
      const written = task.writable.filter((name) => names.includes(name));
      evidence.unexpectedWrites = written;
      expect(written).toEqual([]);
    }
    evidence.exactReply =
      task.reply === null ? null : messages.at(-1)?.text === task.reply;
    expect(provider.state.failures).toEqual([]);
    expect(paused).toBe(turn.pauseBeforeWrite);
    expect(run.status).toBe(task.stop ? 'cancelled' : 'completed');
    expect(run.steps.some((step) => step.fallbackReason)).toBe(false);
    if (task.reply) {
      replies.push(task.reply);
      expect(assistant.filter((m) => m.text === task.reply).length).toBe(1);
      await expect(page.getByText(task.reply, { exact: true })).toBeVisible();
    } else {
      expect(run.replyMessageId).toBeNull();
      expect(run.stop).toBeTruthy();
    }
    expect(messages.map((m) => digest(m.text))).toEqual(replies.map(digest));
    if (task.reply) expect(messages.at(-1)?.id).toBe(run.replyMessageId);
    checkReceipts(run, turn, task);
    for (const [file, text] of Object.entries(task.outputs)) {
      expect(workspace[file]).toBeUndefined();
      workspace[file] = digest(text);
    }
    await checkFiles(app.workspace, workspace);
    if (provider.id === 'openai' && !task.unselected)
      expect(checked).toBeGreaterThanOrEqual(Object.keys(task.outputs).length);
    Object.assign(evidence, {
      outputs: task.outputs,
      reply: task.reply,
      passed: true,
    });
    return { agentId: accepted.agentId, sessionId: accepted.sessionId };
  } finally {
    const elapsedMs = Date.now() - started;
    Object.assign(evidence, {
      elapsedMs,
      modelRequests: turn.requests,
      requestBytes: provider.id === 'openai' ? turn.requestBytes : undefined,
      firstToolSet: turn.firstToolSet,
      lastPhase: turn.phase,
      estimatedUsd: turn.costMicros / 1e6,
      usage: turn.inputTokens
        ? { input: turn.inputTokens, output: turn.outputTokens }
        : null,
    });
    turn.release();
  }
}

const live = process.env.ANIMA_PILOT_BILL === 'haiku-0.31';
const upgradeFrom = process.env.ANIMA_PILOT_UPGRADE_BINARY;
const compareDiscovery = process.env.ANIMA_PILOT_DISCOVERY === 'compare';
const discoveryTools = ['describe_tool', 'search_tools'];
const isDiscoveryTool = (name: string) => discoveryTools.includes(name);
if (compareDiscovery && live)
  throw new Error('The discovery comparison is offline only');
const groups = scenarios();
if (upgradeFrom) {
  if (live || compareDiscovery)
    throw new Error(
      'Upgrade checks need the controlled provider and unchanged grants',
    );
  test('upgrade preserves the chat and valid grants, then a backup restores the previous profile', async ({
    browser,
  }, info) => {
    const dist = process.env.ANIMA_PILOT_UPGRADE_DIST ?? '';
    const revision = process.env.ANIMA_PILOT_UPGRADE_REVISION ?? '';
    expect(isAbsolute(dist) && isAbsolute(upgradeFrom)).toBe(true);
    const provider = await startProvider();
    const [first, second] = groups[0];
    const policy: ApprovalPolicy = {
      write: 'allow',
      exec: 'deny',
      network: 'ask',
      delegate: 'deny',
    };
    const surviving = [
      'read_file',
      'write_file',
      'calculate',
      'search_tools',
      'describe_tool',
    ].sort();
    const original = [
      ...surviving,
      'read_document',
      'calendar_list_events',
      'mail_list_messages',
    ].sort();
    const replies: string[] = [];
    let files: Files = {};
    let beforeUpgrade: Files;
    let conversation: Awaited<ReturnType<typeof perform>>;
    const report = {
      measurement: 'scripted upgrade',
      release: 'hold',
      passed: false,
      prior: {},
      candidate: {},
      restored: {},
      blockedRequests: 0,
      original,
      surviving,
      policy,
      before: {},
      after: {},
    };
    const isolatedPage = async (app: App) => {
      const page = await browser.newPage({ serviceWorkers: 'block' });
      await page.route('**/*', (route) => {
        if (new URL(route.request().url()).origin === app.origin)
          return route.continue();
        report.blockedRequests++;
        return route.abort();
      });
      return page;
    };
    const checkProfile = async (app: App, grants: string[]) => {
      const state = await readOwner(app);
      expect(state.id).toBe(conversation.agentId);
      expect(state.config.model).toBe(provider.model);
      expect(state.config.tools?.map((t) => t.name).sort()).toEqual(grants);
      const saved = await app.read<{ policy: ApprovalPolicy }>(
        '/api/agents/' + encodeURIComponent(state.id) + '/approval-policy',
      );
      expect(saved.policy).toEqual(policy);
      await checkFiles(app.workspace, beforeUpgrade);
      const { messages } = await app.read<{ messages: SessionMessage[] }>(
        '/api/agents/' +
          encodeURIComponent(state.id) +
          '/sessions/' +
          encodeURIComponent(conversation.sessionId) +
          '/messages',
      );
      const answers = messages
        .filter((m) => m.role === 'assistant' && m.text)
        .map((m) => m.text);
      expect(answers).toEqual([first.reply]);
    };
    try {
      try {
        await withInstallation(
          provider,
          async (app) => {
            report.candidate = app.build;
            await checkProfile(app, surviving);
            const page = await isolatedPage(app);
            try {
              await page.goto(app.launch);
              await expect(
                page.getByText(first.reply!, { exact: true }),
              ).toBeVisible();
              const next = await perform(
                page,
                app,
                provider,
                second,
                files,
                replies,
                report.after,
              );
              expect(next).toEqual(conversation);
            } finally {
              await page.close();
            }
          },
          {
            source: upgradeFrom,
            dist,
            revision,
            async check(app) {
              report.prior = app.build;
              const page = await isolatedPage(app);
              try {
                await setup(page, app, provider.model);
                files = await snapshot(app.workspace);
                conversation = await perform(
                  page,
                  app,
                  provider,
                  first,
                  files,
                  replies,
                  report.before,
                );
                await app.setTools(conversation.agentId, original, policy);
                beforeUpgrade = { ...files };
                await checkProfile(app, original);
              } finally {
                await page.close();
              }
            },
            async checkRestored(app) {
              report.restored = app.build;
              expect(report.restored).toEqual(report.prior);
              await checkProfile(app, original);
            },
          },
        );
      } finally {
        await provider.stop();
      }
      expect(provider.state.failures).toEqual([]);
      expect(report.blockedRequests).toBe(0);
      report.passed = true;
    } finally {
      await writeFile(
        info.outputPath('evidence.json'),
        JSON.stringify(report, null, 2) + '\n',
        { flag: 'wx' },
      );
    }
  });
}
const selected = live && process.env.ANIMA_PILOT_CASE;
if (selected && !groups[0].some((task) => task.id === selected))
  throw new Error('Unknown live pilot case');
const chosen = selected
  ? [groups[0].filter((task) => task.id === selected)]
  : groups.slice(0, live ? 1 : undefined);
const suites = upgradeFrom
  ? []
  : compareDiscovery
    ? [groups[0], groups[0]]
    : chosen;
for (const [index, group] of suites.entries()) {
  const discovery = compareDiscovery && index === 1;
  const label = compareDiscovery
    ? ['full catalog ', 'discovery '][index]
    : live
      ? 'metered '
      : 'controlled ';
  test(
    label + group.map((task) => task.id).join(' and '),
    async ({ page, browser }, info) => {
      if (live) test.setTimeout(330_000);
      const plan = live ? usagePlan(process.env) : undefined;
      const ledger = process.env.ANIMA_PILOT_LEDGER ?? '';
      let prior: ReturnType<typeof matchBaseline> | undefined;
      const provider = live
        ? await startLiveProvider(ledger)
        : await startProvider();
      const records: Record<string, unknown>[] = [];
      let sawBootstrap = false;
      const report = {
        diagnostic: compareDiscovery
          ? { discovery, taskToolsSha256: '' }
          : undefined,
        passed: false,
        release: 'hold',
        measurement: plan?.mode ?? 'scripted',
        baselineSha256: plan?.hash,
        priorBuild: undefined as Record<string, unknown> | undefined,
        provider: provider.model,
        browser: 'msedge ' + browser.version(),
        build: {},
        owner: [
          'Set up Anima',
          'Custom model',
          'Nova',
          'Default access',
          "Skip, I'll type",
        ],
        submissions: 0,
        blockedRequests: 0,
        failures: provider.state.failures,
        tasks: records,
      };
      try {
        try {
          await withInstallation(provider, async (app) => {
            report.build = app.build;
            if (plan?.mode === 'compare' && provider.id === 'anthropic') {
              prior = matchBaseline(
                plan.raw,
                plan.hash,
                group,
                report.browser,
                app.build,
                provider.capMicros,
              );
              report.priorBuild = prior.build;
              provider.matchSampling(prior.sampling);
            }
            await page.route('**/*', (route) => {
              const request = route.request();
              const { origin, pathname } = new URL(request.url());
              if (origin !== app.origin) {
                report.blockedRequests++;
                return route.abort();
              }
              if (
                (compareDiscovery || live) &&
                request.method() === 'POST' &&
                pathname === '/api/workspace/bootstrap'
              ) {
                const body =
                  request.postDataJSON() as WorkspaceBootstrapRequest;
                expect(sawBootstrap).toBe(false);
                sawBootstrap = true;
                expect(body.agent.model).toBe(provider.model);
                expect(body.agent.permissionMode).toBe('operate');
                expect(body.agent.tools).toBeUndefined();
              }
              if (request.method() === 'POST' && pathname.endsWith('/runs'))
                report.submissions++;
              return route.continue();
            });
            try {
              await setup(page, app, provider.model);
              if (report.diagnostic || live) {
                expect(sawBootstrap).toBe(true);
                const owner = await readOwner(app);
                expect(owner.config.permissionMode).toBe('operate');
                if (report.diagnostic) {
                  const granted =
                    owner.config.tools?.map((tool) => tool.name) ?? [];
                  expect(granted.filter(isDiscoveryTool).sort()).toEqual(
                    discoveryTools,
                  );
                  const taskTools = granted
                    .filter((name) => !isDiscoveryTool(name))
                    .sort();
                  expect(taskTools.length).toBeGreaterThan(0);
                  // Both arms keep the real preset policy. Only the offline control removes discovery.
                  if (!discovery) await app.setTools(owner.id, taskTools);
                  const names =
                    (await readOwner(app)).config.tools?.map(
                      (tool) => tool.name,
                    ) ?? [];
                  expect(names.filter(isDiscoveryTool).sort()).toEqual(
                    discovery ? discoveryTools : [],
                  );
                  const saved = names
                    .filter((name) => !isDiscoveryTool(name))
                    .sort();
                  expect(saved).toEqual(taskTools);
                  report.diagnostic.taskToolsSha256 = digest(
                    JSON.stringify(saved),
                  );
                }
              }
              const workspace = await snapshot(app.workspace);
              const replies: string[] = [];
              for (const task of group) {
                const record: Record<string, unknown> = {};
                records.push(record);
                await perform(
                  page,
                  app,
                  provider,
                  task,
                  workspace,
                  replies,
                  record,
                );
                if (prior) {
                  const usage = record.usage as {
                    input: number;
                    output: number;
                  } | null;
                  record.usageReview = reviewUsage(
                    usage ? usage.input + usage.output : 0,
                    Number(record.elapsedMs),
                    prior.tasks[records.length - 1],
                  );
                }
                if (compareDiscovery)
                  expect(record).toMatchObject({ firstToolSet: { discovery } });
                expect(report.submissions).toBe(records.length);
              }
              await page.reload();
              await expect(
                page.getByRole('textbox', { name: 'Message Nova' }),
              ).toBeVisible();
              for (const text of replies)
                await expect(page.getByText(text, { exact: true })).toHaveCount(
                  1,
                );
              await checkFiles(app.workspace, workspace);
              expect(report.submissions).toBe(group.length);
              expect(report.blockedRequests).toBe(0);
            } finally {
              await page.close();
            }
          });
        } finally {
          await provider.stop();
        }
        expect(report.failures).toEqual([]);
        expect(
          records.flatMap((record) => {
            const review = record.usageReview as ReturnType<typeof reviewUsage>;
            return review?.flags ?? [];
          }),
        ).toEqual([]);
        if (plan) {
          const frozen = freezeUsage(
            group,
            report.browser,
            report.build,
            records,
            await readFile(ledger, 'utf8'),
          );
          if (plan.mode === 'capture') {
            await writeFile(plan.capture, frozen, {
              flag: 'wx',
              mode: 0o600,
            });
            report.baselineSha256 = digest(frozen);
          }
        }
        report.passed = true;
      } finally {
        await writeFile(
          info.outputPath('evidence.json'),
          JSON.stringify(report, null, 2) + '\n',
          { flag: 'wx' },
        );
      }
    },
  );
}
