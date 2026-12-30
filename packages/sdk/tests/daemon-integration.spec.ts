import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import {
  createServer as createHttpServer,
  type IncomingMessage,
} from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  AUTOMATION_PREVIEW_RUNS,
  MAX_AUTOMATION_HISTORY,
  MAX_AUTOMATION_NAME_CHARS,
  MAX_AUTOMATIONS_PER_AGENT,
  agent,
  createDaemonClient,
  isTerminalRunStatus,
  swarm,
  type OutcomeDefinition,
} from '../src/index.js';
import {
  DAEMON_TEST_OWNER_TOKEN,
  daemonTestEnvironment,
} from './daemon-environment.js';
import {
  createPrivateTestHome,
  preparePrivateTestHome,
} from './private-test-home.js';

const workspaceRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../..',
);
const daemonManifestPath = resolve(workspaceRoot, 'Cargo.toml');
const targetDir = resolve(
  workspaceRoot,
  process.env.CARGO_TARGET_DIR ?? 'target/cargo/validation',
);
const buildDaemon = promisify(execFile);

describe.skipIf(process.env.ANIMA_SKIP_SERVICE_TESTS === '1')(
  '@animaos/sdk real daemon integration',
  { concurrent: false },
  () => {
    let daemonProcess: ChildProcess | null = null;
    let temporaryWorkspace: string | undefined;
    let modelStub:
      Awaited<ReturnType<typeof startOpenAiCompatibleStub>> | undefined;
    let client = createDaemonClient();

    beforeAll(async () => {
      // Compilation has its own deadline. A cold Rust build is not a failed
      // health check, and running the binary directly lets cleanup own its PID.
      await preparePrivateTestHome();
      await buildDaemon(
        'cargo',
        [
          'build',
          '--manifest-path',
          daemonManifestPath,
          '-p',
          'anima-daemon',
          '--target-dir',
          targetDir,
        ],
        {
          cwd: workspaceRoot,
          windowsHide: true,
          timeout: 300_000,
          maxBuffer: 8 * 1024 * 1024,
        },
      );
      temporaryWorkspace = await mkdtemp(join(tmpdir(), 'anima-sdk-test-'));
      modelStub = await startOpenAiCompatibleStub();
      const daemon = await startTestDaemon(
        temporaryWorkspace,
        modelStub.baseUrl,
      );
      daemonProcess = daemon.child;
      client = daemon.client;
    }, 360_000);

    afterAll(async () => {
      await stopDaemonProcess(daemonProcess);
      daemonProcess = null;
      await modelStub?.close();
      if (temporaryWorkspace) {
        await rm(temporaryWorkspace, { recursive: true, force: true });
      }
    });

    it('keeps provider credentials out of saved agent settings', async () => {
      const calls = modelStub!.requests.length;
      for (const settings of [
        { apiKey: 'private-example' },
        { baseUrl: 'http://127.0.0.1:1' },
      ]) {
        await expect(
          client.agents.create({
            name: 'Unsupported override',
            provider: 'openai',
            model: 'sdk-catalog',
            settings,
          }),
        ).rejects.toMatchObject({ status: 400 });
      }
      expect(modelStub!.requests).toHaveLength(calls);
      const agents = await client.agents.list();
      expect(
        agents.some((entry) => entry.state.name === 'Unsupported override'),
      ).toBe(false);
    });

    it('discovers local models, refreshes a key, and reads limits only after a reply', async () => {
      const calls = modelStub!.requests.length;
      const catalog = await client.providerCatalog.list();
      expect(catalog.providers.find((row) => row.id === 'vllm')).toMatchObject({
        state: 'ready',
        models: [{ id: 'local/Chat', contextWindowTokens: 8192 }],
      });
      expect(
        catalog.providers.find((row) => row.id === 'openai'),
      ).toMatchObject({
        state: 'configured',
        models: [],
        limits: [],
      });
      const listing = await client.providerCatalog.refresh('openai');
      expect(listing).toMatchObject({
        state: 'ready',
        models: [{ id: 'sdk-catalog' }],
        limits: [],
      });
      expect(JSON.stringify([catalog, listing])).not.toMatch(
        /sdk-(local|integration)-key/,
      );
      expect(modelStub!.requests).toHaveLength(calls);

      const { state } = await client.agents.create({
        name: 'SDK catalog',
        provider: 'openai',
        model: 'sdk-catalog',
      });
      const chat = await client.sessions.create(state.id);
      const send = async (idempotencyKey: string) => {
        const { run } = await client.runs.start(
          state.id,
          chat.id,
          { text: 'Count this reply' },
          { idempotencyKey },
        );
        let current = run;
        const deadline = Date.now() + 20_000;
        while (!isTerminalRunStatus(current.status) && Date.now() < deadline) {
          await delay(50);
          current = await client.runs.get(state.id, run.id);
        }
        expect(current.status, current.error?.message).toBe('completed');
      };
      await send('catalog-turn');
      const preference = await client.chatModels.get(state.id, chat.id);
      expect(preference).toMatchObject({
        primary: { provider: 'openai', model: 'sdk-catalog' },
        primaryConnection: 'ready',
        primaryLimits: [{ remainingTokens: 19986, limitTokens: 20000 }],
      });
      const { records } = await client.usage.records({
        agentId: state.id,
        to: Date.now() + 1000,
      });
      expect(
        records.find(
          (row) => row.sessionId === chat.id && row.source === 'chat',
        ),
      ).toMatchObject({
        promptTokens: 10,
        completionTokens: 4,
        totalTokens: 14,
      });
      const local = await client.chatModels.update(state.id, chat.id, {
        primary: { mode: 'override', provider: 'vllm', model: 'local/Chat' },
        clearGeneration: preference.clearGeneration,
      });
      expect(local).toMatchObject({
        primary: { provider: 'vllm', model: 'local/Chat' },
        primaryConnection: 'ready',
        primaryLimits: [],
      });
      await send('local-turn');
      const next = await client.sessions.get(state.id, chat.id);
      const callCount = next.usage?.calls ?? 0;
      expect(callCount).toBeGreaterThanOrEqual(2);
      // An automatic title also counts as a model call in the session ledger.
      expect(next.usage).toMatchObject({
        promptTokens: 10 * callCount,
        completionTokens: 4 * callCount,
        totalTokens: 14 * callCount,
        bySource: expect.arrayContaining([
          expect.objectContaining({
            key: 'chat',
            totals: expect.objectContaining({ calls: 2, totalTokens: 28 }),
          }),
        ]),
      });
      expect(next.contextUsage?.budgetTokens).toBe(2458);
      const latest = await client.usage.records({
        agentId: state.id,
        to: Date.now() + 1000,
      });
      expect(
        latest.records
          .filter((row) => row.sessionId === chat.id && row.source === 'chat')
          .map((row) => [row.provider, row.model, row.totalTokens])
          .sort(),
      ).toEqual([
        ['openai', 'sdk-catalog', 14],
        ['vllm', 'local/Chat', 14],
      ]);
      const byModel = await client.usage.summary({
        agentId: state.id,
        sessionId: chat.id,
        groupBy: 'model',
        to: Date.now() + 1000,
      });
      expect(byModel.groups.map((group) => group.key).sort()).toEqual([
        'openai/sdk-catalog',
        'vllm/local/Chat',
      ]);
    }, 60000);

    it('exercises health, memories, and agent reads against the Rust daemon', async () => {
      await expect(client.health()).resolves.toEqual({
        status: 'ok',
      });

      const agentName = `sdk-e2e-agent-${Date.now().toString(36)}`;
      const createdAgent = await client.agents.create(
        agent({
          name: agentName,
          model: 'gpt-5.4',
          settings: { temperature: 0.2, customFlag: true },
        }),
      );

      expect(createdAgent.state.name).toBe(agentName);
      expect(createdAgent.state.config.bio).toBeNull();
      expect(createdAgent.state.config.settings?.additional.customFlag).toBe(
        true,
      );
      expect(createdAgent.state.config.settings?.temperature).toBe(0.2);
      expect(createdAgent.messages).toEqual([]);

      const agents = await client.agents.list();
      expect(
        agents.some((entry) => entry.state.id === createdAgent.state.id),
      ).toBe(true);

      await expect(
        client.agents.get(createdAgent.state.id),
      ).resolves.toMatchObject({
        state: {
          id: createdAgent.state.id,
          name: agentName,
        },
      });

      const memoryToken = `sdk-e2e-${Date.now().toString(36)}`;
      const createdMemory = await client.memories.create({
        agentId: createdAgent.state.id,
        agentName,
        type: 'fact',
        content: `daemon integration memory ${memoryToken}`,
        importance: 0.8,
        tags: ['sdk', 'integration'],
      });

      expect(createdMemory.agentId).toBe(createdAgent.state.id);
      expect(createdMemory.tags).toEqual(['sdk', 'integration']);

      await expect(
        client.memories.search(memoryToken, {
          agentId: createdAgent.state.id,
          limit: 5,
        }),
      ).resolves.toEqual([
        expect.objectContaining({
          id: createdMemory.id,
          agentName,
          type: 'fact',
        }),
      ]);

      await expect(
        client.memories.recent({
          agentId: createdAgent.state.id,
          limit: 1,
        }),
      ).resolves.toEqual([
        expect.objectContaining({
          id: createdMemory.id,
          content: `daemon integration memory ${memoryToken}`,
        }),
      ]);

      await expect(
        client.agents.recentMemories(createdAgent.state.id, {
          limit: 5,
        }),
      ).resolves.toEqual([
        expect.objectContaining({
          id: createdMemory.id,
          agentId: createdAgent.state.id,
          agentName,
        }),
      ]);
    }, 90000);

    it('checks chat readiness and grant removal without calling the model', async () => {
      const { state } = await client.agents.create({
        name: 'Readiness owner',
        model: 'sdk-readiness',
        provider: 'openai',
        tools: ['calculate', 'connected_search'],
      });
      const chat = await client.sessions.create(state.id);
      const calls = modelStub!.requests.length;
      const get = () => client.chatCapabilities.get(state.id, chat.id);
      const first = await get();
      expect(first.basis).toBe('next_owner_turn');
      expect(first.readiness?.checkedAtMs).toBeGreaterThan(0);
      expect(first.readiness?.tools).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'calculate',
            permitted: true,
            verified: true,
            available: true,
          }),
          expect.objectContaining({
            name: 'connected_search',
            permitted: true,
            configured: false,
            available: false,
            repair: 'connections',
          }),
        ]),
      );
      await client.agents.update(state.id, { tools: ['connected_search'] });
      const next = await get();
      expect(next.tools.some((tool) => tool.name === 'calculate')).toBe(false);
      expect(
        next.readiness?.tools.find((tool) => tool.name === 'calculate'),
      ).toMatchObject({
        installed: true,
        permitted: false,
        available: false,
        repair: 'permissions',
      });
      expect(modelStub!.requests).toHaveLength(calls);
    });

    it('keeps Read only, Operate, Full access and Custom consistent with live readiness', async () => {
      const { state: legacy } = await client.agents.create({
        name: 'Legacy tools',
        provider: 'openai',
        model: 'sdk-availability',
        tools: ['bash'],
      });
      const oldChat = await client.sessions.create(legacy.id);
      await client.agents.update(legacy.id, { tools: ['bash', 'read_file'] });
      const previous = await client.chatCapabilities.get(legacy.id, oldChat.id);
      expect(
        previous.readiness?.tools.find((t) => t.name === 'bash'),
      ).toMatchObject({
        configured: false,
        available: false,
        repair: 'permissions',
        reason: expect.stringContaining('Operate'),
      });
      const { state } = await client.agents.create({
        name: 'Local permissions',
        provider: 'openai',
        model: 'sdk-availability',
        permissionMode: 'read_only',
      });
      const session = await client.sessions.create(state.id);
      const capabilities = () =>
        client.chatCapabilities.get(state.id, session.id);
      const readOnly = await capabilities();
      const launchers = ['bash', 'bg_start', 'app_start', 'acp_start'];
      expect(readOnly.tools.map((t) => t.name)).toContain('read_file');
      for (const name of [
        ...launchers,
        'write_file',
        'spawn_helper',
        'manage_mcp',
      ]) {
        expect(readOnly.tools.map((t) => t.name)).not.toContain(name);
      }
      // Linux probes PID namespace support once per daemon, independently of the grant.
      const containmentProblem = expect.stringContaining(
        'cannot stop every child process',
      );
      let canContain =
        process.platform === 'linux' ? undefined : process.platform === 'win32';
      for (const permissionMode of ['operate', 'full_access'] as const) {
        await client.agents.update(state.id, { permissionMode });
        const current = await capabilities();
        canContain ??= current.tools.find(
          (t) => t.name === 'app_start',
        )?.available;
        const approval = permissionMode === 'operate' ? 'ask' : 'allow';
        const reason = canContain ? null : containmentProblem;
        for (const name of launchers) {
          expect(
            current.readiness?.tools.find((t) => t.name === name),
          ).toMatchObject({
            installed: true,
            configured: canContain,
            permitted: true,
            verified: canContain,
            available: canContain,
            approval,
            reason,
            repair: canContain ? null : 'refresh',
          });
          expect(current.tools.find((t) => t.name === name)).toMatchObject({
            available: canContain,
            approval,
            reason,
          });
        }
      }
      const custom = await client.agents.update(state.id, {
        permissionMode: 'custom',
        tools: ['bash'],
        permissionPolicy: {
          write: 'deny',
          exec: 'deny',
          network: 'ask',
          delegate: 'deny',
        },
      });
      expect(custom.state.config.permissionMode).toBe('custom');
      expect(
        (await capabilities()).readiness?.tools.find((t) => t.name === 'bash'),
      ).toMatchObject({
        approval: 'deny',
        available: false,
      });
    });

    it.runIf(process.platform === 'win32')(
      'runs a local command only after Operate approval and without a routine Full access prompt',
      async () => {
        const home = await createPrivateTestHome('sdk-mode-');
        let child: ChildProcess | undefined;
        try {
          const daemon = await startTestDaemon(
            home.workspace,
            modelStub!.baseUrl,
            home.profile,
          );
          child = daemon.child;
          const api = daemon.client;
          for (const mode of ['operate', 'full_access'] as const) {
            const { state } = await api.agents.create({
              name: 'Local ' + mode,
              provider: 'openai',
              model: 'sdk-permissions',
              permissionMode: mode,
            });
            const chat = await api.sessions.create(state.id);
            const firstRequest = modelStub!.requests.length;
            const { run } = await api.runs.start(
              state.id,
              chat.id,
              { text: 'Use bash to echo sdk-mode-ok' },
              { idempotencyKey: 'local-' + mode },
            );
            let current = run;
            let prompts = 0;
            const deadline = Date.now() + 20_000;
            while (
              !isTerminalRunStatus(current.status) &&
              Date.now() < deadline
            ) {
              if (current.status === 'awaiting_approval') {
                const { approvals } = await api.approvals.list({
                  status: 'pending',
                  agentId: state.id,
                });
                for (const approval of approvals) {
                  if (
                    mode !== 'operate' ||
                    prompts !== 0 ||
                    approval.runId !== run.id ||
                    approval.tool !== 'bash' ||
                    JSON.parse(approval.arguments).command !==
                      'echo sdk-mode-ok'
                  ) {
                    throw new Error(
                      `Unexpected ${mode} approval for ${approval.tool} on run ${approval.runId}`,
                    );
                  }
                  await api.approvals.decide(approval.id, {
                    decision: 'allow_once',
                    revision: approval.revision,
                  });
                  prompts++;
                }
              }
              await delay(50);
              current = await api.runs.get(state.id, run.id);
            }
            expect(current.status, current.error?.message).toBe('completed');
            expect(prompts).toBe(mode === 'operate' ? 1 : 0);
            expect(
              current.actionReceipts?.filter(
                (receipt) => receipt.name === 'bash',
              ),
            ).toEqual([expect.objectContaining({ status: 'succeeded' })]);
            const result = modelStub!.requests
              .slice(firstRequest)
              .flatMap(({ messages }) =>
                Array.isArray(messages) ? messages : [],
              )
              .find(
                (message) =>
                  message.role === 'tool' &&
                  message.tool_call_id === 'local-echo',
              );
            expect(result?.content).toContain('sdk-mode-ok');
          }
        } finally {
          await stopDaemonProcess(child ?? null);
          await home.cleanup();
        }
      },
      60_000,
    );

    it('never gives a mailbox password to a mail server it cannot verify', async () => {
      const { state } = await client.agents.create({
        name: 'Mail owner',
        provider: 'openai',
        model: 'sdk-availability',
        permissionMode: 'operate',
      });
      const server = await startMailStub();
      try {
        for (const security of ['tls', 'starttls'] as const) {
          const endpoint = {
            host: '127.0.0.1',
            port: server.port,
            security,
            username: 'agent@example.com',
          };
          await expect(
            client.connectors.connectGenericEmail(state.id, {
              address: 'agent@example.com',
              imap: endpoint,
              smtp: endpoint,
              imapPassword: 'sdk-mailbox-password',
              smtpPassword: 'sdk-mailbox-password',
              autoReply: { enabled: false, allowedSenders: [], authservId: '' },
            }),
          ).rejects.toMatchObject({ status: 503 });
        }
        expect(server.connections()).toBe(2);
        expect(server.received()).toContain('STARTTLS');
        expect(server.received()).not.toMatch(/LOGIN|password/i);
        const status = await client.connectors.mailStatus(state.id, 'email');
        expect(status.connector).toBeNull();
        const saved = await client.agents.get(state.id);
        expect(
          saved.state.config.tools?.filter((tool) =>
            tool.name.startsWith('mail_'),
          ),
        ).toEqual([]);
      } finally {
        await server.close();
      }
    });

    it('refuses checked tasks before calling the model on an ephemeral daemon', async () => {
      const { state } = await client.agents.create({
        name: 'Ephemeral reviewer',
        provider: 'openai',
        model: 'sdk-outcomes',
      });
      const chat = await client.sessions.create(state.id);
      const calls = modelStub!.requests.length;
      await expect(
        client.runs.start(
          state.id,
          chat.id,
          {
            text: 'Confirm the report',
            outcome: {
              criteria: [
                { id: 'reply', kind: 'response_text', contains: 'Ready' },
              ],
            },
          },
          { idempotencyKey: 'ephemeral-report' },
        ),
      ).rejects.toMatchObject({ status: 503 });
      expect(await client.runs.listForSession(state.id, chat.id)).toHaveLength(
        0,
      );
      expect(modelStub!.requests).toHaveLength(calls);
    });

    it('replays a checked chat once and refuses acceptance after a file changes', async () => {
      const home = await createPrivateTestHome('anima-sdk-outcome-');
      let child: ChildProcess | null = null;
      try {
        const daemon = await startTestDaemon(
          home.workspace,
          modelStub!.baseUrl,
          home.profile,
        );
        child = daemon.child;
        const api = daemon.client;
        await api.workspace.put({
          rootPath: home.workspace,
          companyName: 'Outcome checks',
          mission: 'Review a saved file',
          values: [],
        });
        const { state } = await api.agents.create({
          name: 'Report reviewer',
          model: 'sdk-outcomes',
          provider: 'openai',
          tools: ['read_file'],
        });
        const chat = await api.sessions.create(state.id);
        const path = 'review.txt';
        await writeFile(join(home.workspace, path), 'first version');
        const calls = modelStub!.requests.length;
        const outcome: OutcomeDefinition = {
          criteria: [
            { id: 'saved', kind: 'file_exists', path },
            { id: 'reply', kind: 'response_text', contains: 'stubbed:' },
          ],
          acceptance: 'owner_required',
          maxCorrections: 0,
        };
        const start = (checks: OutcomeDefinition) =>
          api.runs.start(
            state.id,
            chat.id,
            { text: 'Confirm the report', outcome: checks },
            { idempotencyKey: 'review-saved-report' },
          );
        const { run } = await start(outcome);
        expect((await start(outcome)).run.id).toBe(run.id);
        await expect(
          start({ ...outcome, acceptance: 'report_only' }),
        ).rejects.toMatchObject({ status: 409 });

        const deadline = Date.now() + 20_000;
        let current = run;
        while (!isTerminalRunStatus(current.status) && Date.now() < deadline) {
          await delay(50);
          current = await api.runs.get(state.id, run.id);
        }
        // Owner review keeps downstream work gated even when all checks pass.
        expect(isTerminalRunStatus(current.status)).toBe(true);
        expect(current.status).not.toBe('completed');
        expect(current.outcome?.status, current.error?.message).toBe(
          'awaiting_owner',
        );
        const report = await api.outcomes.get(state.id, run.id);
        expect(report.status).toBe('awaiting_owner');
        expect(
          report.iterations[0].observations.map((row) => row.verdict),
        ).toEqual(['met', 'met']);
        expect(report.reportSha256).toMatch(/^[0-9a-f]{64}$/);
        await writeFile(join(home.workspace, path), 'second version');
        await expect(
          api.outcomes.accept(state.id, run.id, {
            revision: report.revision,
            reportSha256: report.reportSha256!,
          }),
        ).rejects.toMatchObject({ status: 409 });
        const changed = await api.runs.get(state.id, run.id);
        expect(changed.outcome?.status).toBe('needs_review');
        expect(changed.outcome?.acceptedReportSha256).toBeFalsy();
        expect(await api.runs.listForSession(state.id, chat.id)).toHaveLength(
          1,
        );
        expect(modelStub!.requests).toHaveLength(calls + 1);
      } finally {
        await stopDaemonProcess(child);
        await home.cleanup();
      }
    }, 30_000);

    it('keeps owner feedback on the loaded package across replacement and daemon restart', async () => {
      const home = await createPrivateTestHome('anima-sdk-skill-feedback-');
      let child: ChildProcess | null = null;
      try {
        const start = () =>
          startTestDaemon(home.workspace, modelStub!.baseUrl, home.profile);
        const daemon = await start();
        child = daemon.child;
        const api = daemon.client;
        await api.workspace.put({
          rootPath: home.workspace,
          companyName: 'Feedback',
          mission: 'Review notes',
          values: [],
        });
        const { state } = await api.agents.create({
          name: 'Note reviewer',
          model: 'sdk-feedback',
          provider: 'openai',
          tools: ['load_skill', 'read_file'],
        });
        const chat = await api.sessions.create(state.id);
        const notes = {
          name: 'Notes',
          description: 'Review notes',
          body: 'Check the headings.',
        };
        const original = await api.skills.save('notes', notes);
        const send = async (text: string, key: string, skill?: string) => {
          const outcome: OutcomeDefinition | undefined = skill
            ? {
                criteria: [
                  { id: 'saved', kind: 'file_exists', path: 'notes.txt' },
                ],
                acceptance: 'report_only',
                maxCorrections: 0,
              }
            : undefined;
          const { run } = await api.runs.start(
            state.id,
            chat.id,
            { text, skill, outcome },
            { idempotencyKey: key },
          );
          const deadline = Date.now() + 20_000;
          let current = run;
          while (
            !isTerminalRunStatus(current.status) &&
            Date.now() < deadline
          ) {
            await delay(50);
            current = await api.runs.get(state.id, run.id);
          }
          expect(isTerminalRunStatus(current.status)).toBe(true);
          return current;
        };
        const missing = await send(
          'Check for notes.',
          'missing-notes',
          'notes',
        );
        expect(missing.status).toBe('failed');
        expect(missing.outcome?.status).toBe('exhausted');
        const failed = await api.skills.runFeedback(state.id, missing.id);
        expect(failed.outputCheck).toEqual({
          verdict: 'not_met',
          reportSha256: missing.outcome?.reportSha256,
        });
        expect(failed.observations[0]).toMatchObject({
          status: 'failed',
          corrected: false,
          ownerAttested: false,
        });
        expect(failed.reviews).toEqual([]);

        await writeFile(join(home.workspace, 'notes.txt'), 'private fixture');
        const reviewed = await send('Review the notes.', 'use-notes', 'notes');
        expect(reviewed.status, reviewed.error?.message).toBe('completed');
        const runId = reviewed.id;
        const turn = { agentId: state.id, sessionId: chat.id, runId };
        const loaded = await api.skills.runFeedback(state.id, runId);
        expect(loaded.observations).toHaveLength(1);
        const [use] = loaded.observations;
        expect(use).toMatchObject({
          slug: 'notes',
          version: original.approvedHash,
          corrected: false,
          ownerAttested: false,
          stale: false,
        });
        expect(loaded.outputCheck).toMatchObject({ verdict: 'met' });
        expect(loaded.reviews).toEqual([]);
        await api.skills.save('notes', {
          ...notes,
          body: 'Check the labels too.',
          expectedHash: original.approvedHash,
        });
        const later = await send('The labels were missing.', 'later-turn');
        expect(later.status, later.error?.message).toBe('completed');
        const calls = modelStub!.requests.length;
        const corrected = await api.skills.correctRun(turn, use, later.id);
        expect(corrected.diagnosis.kind).toBe('changed_base');
        expect(corrected.reviews).toEqual([
          expect.objectContaining({
            sourceRunId: later.id,
            skill: { slug: 'notes', version: original.approvedHash },
            stale: true,
            requiresComparison: true,
          }),
        ]);
        await api.skills.attestUse(turn, use);
        await stopDaemonProcess(child);
        const restarted = await start();
        child = restarted.child;
        const failedAgain = await restarted.client.skills.runFeedback(
          state.id,
          missing.id,
        );
        expect(failedAgain.outputCheck).toEqual(failed.outputCheck);
        const replay = await restarted.client.skills.correctRun(
          turn,
          use,
          later.id,
        );
        expect(replay.reviews).toEqual(corrected.reviews);
        expect(replay.diagnosis.kind).toBe('conflicting_feedback');
        expect(replay.observations[0]).toMatchObject({
          corrected: true,
          ownerAttested: true,
          stale: true,
        });
        expect(JSON.stringify(replay)).not.toContain('private fixture');
        expect(modelStub!.requests).toHaveLength(calls);
      } finally {
        await stopDaemonProcess(child);
        await home.cleanup();
      }
    }, 60_000);

    it('shares one owner timeline across chat, a linked job and a daemon restart', async () => {
      const home = await createPrivateTestHome('anima-sdk-goal-');
      let child: ChildProcess | null = null;
      try {
        const start = () =>
          startTestDaemon(home.workspace, modelStub!.baseUrl, home.profile);
        const daemon = await start();
        child = daemon.child;
        const api = daemon.client;
        const { state } = await api.agents.create({
          name: 'Visit planner',
          model: 'sdk-owner-goal',
          provider: 'openai',
          tools: ['manage_chat_goal'],
        });
        const chat = await api.sessions.create(state.id);
        const text = 'Keep track of the venue until we hear back.';
        const { run } = await api.runs.start(
          state.id,
          chat.id,
          { text },
          { idempotencyKey: 'start-visit' },
        );
        const finish = async (started: typeof run) => {
          let current = started;
          const deadline = Date.now() + 20_000;
          while (
            !isTerminalRunStatus(current.status) &&
            Date.now() < deadline
          ) {
            await delay(50);
            current = await api.runs.get(state.id, started.id);
          }
          return current;
        };
        const current = await finish(run);
        expect(current.status, current.error?.message).toBe('completed');
        const { goals, clearGeneration } = await api.sessions.goals(
          state.id,
          chat.id,
        );
        expect(goals).toHaveLength(1);
        const [goal] = goals;
        expect(goal.progress?.originalRequest).toBe(text);
        expect(goal.status).toBe('waiting');
        const job = await api.agents.createJob(state.id, {
          title: 'Collect replies',
          prompt: 'Review the venue response.',
          requestKey: 'visit-replies',
          requiresApproval: true,
        });
        await api.sessions.updateGoal(state.id, chat.id, goal.id, {
          clearGeneration,
          expectedRevision: goal.revision,
          link: { kind: 'job', id: job.id, revision: job.revision },
        });
        const linked = await api.sessions.goals(state.id, chat.id);
        expect(linked.goals[0].progress).toMatchObject({
          currentStep: job.title,
          actor: 'owner',
          links: [{ kind: 'job', id: job.id }],
        });
        const events = linked.goals[0].progress!.timeline;
        expect(
          events.filter((row) => row.needsDecision).map((row) => row.jobId),
        ).toEqual([job.id]);
        expect(
          events.some((row) => row.kind === 'run' && row.runId === run.id),
        ).toBe(true);
        expect(events.some((row) => row.checked)).toBe(false);

        const other = await api.sessions.create(state.id);
        const { run: checked } = await api.runs.start(
          state.id,
          other.id,
          {
            text: 'Track a second visit and confirm the reply.',
            outcome: {
              criteria: [
                { id: 'reply', kind: 'response_text', contains: 'stubbed:' },
              ],
              acceptance: 'owner_required',
              maxCorrections: 0,
            },
          },
          { idempotencyKey: 'check-other-visit' },
        );
        const waiting = await finish(checked);
        expect(waiting.outcome?.status, waiting.error?.message).toBe(
          'awaiting_owner',
        );
        const otherRun = async (owner = api) => {
          const { goals: otherGoals } = await owner.sessions.goals(
            state.id,
            other.id,
          );
          return otherGoals[0]?.progress?.timeline.find(
            (row) => row.id === `run:${checked.id}`,
          );
        };
        expect(await otherRun()).toMatchObject({
          needsDecision: true,
          checked: false,
        });
        const report = await api.outcomes.get(state.id, checked.id);
        await api.outcomes.accept(state.id, checked.id, {
          revision: report.revision,
          reportSha256: report.reportSha256!,
        });
        const acceptance = await otherRun();
        expect(acceptance).toMatchObject({
          status: 'accepted',
          needsDecision: false,
          checked: true,
        });
        expect(await api.sessions.goals(state.id, chat.id)).toEqual(linked);
        const calls = modelStub!.requests.length;
        await stopDaemonProcess(child);
        const restarted = await start();
        child = restarted.child;
        expect(await restarted.client.sessions.goalActivity(state.id)).toEqual({
          goals: [
            { sessionId: chat.id, clearGeneration, goal: linked.goals[0] },
          ],
        });
        expect(
          await restarted.client.sessions.goals(state.id, chat.id),
        ).toEqual(linked);
        // The ledger retains evidence on restart but requires fresh review.
        const restored = await restarted.client.runs.get(state.id, checked.id);
        expect(restored.outcome?.status).toBe('needs_review');
        expect(restored.outcome?.acceptedReportSha256).toBeFalsy();
        expect(restored.outcome?.iterations).toEqual(report.iterations);
        const restoredEvent = await otherRun(restarted.client);
        expect(restoredEvent).toMatchObject({
          id: acceptance!.id,
          atMs: acceptance!.atMs,
          status: 'needs_review',
          needsDecision: true,
          checked: false,
        });
        expect(restoredEvent?.result).toBeUndefined();
        expect(modelStub!.requests).toHaveLength(calls);
      } finally {
        await stopDaemonProcess(child);
        await home.cleanup();
      }
    }, 60_000);

    it('previews and saves a Monday cron inside a Sunday UTC window', async () => {
      const { state } = await client.agents.create(
        agent({ name: 'sdk-cron-preview', model: 'gpt-5.4' }),
      );
      const trigger = {
        type: 'cron' as const,
        expression: '15 0 * * MON-FRI',
        timeZone: 'Asia/Kuala_Lumpur',
      };
      const activeHours = {
        start: '16:00',
        end: '17:00',
        days: [0],
        timeZone: 'UTC',
      };
      const before = Date.now();
      const runs = await client.automations.preview({ trigger, activeHours });
      expect(runs).toHaveLength(AUTOMATION_PREVIEW_RUNS);
      // Only Monday 00:15 in Kuala Lumpur falls on Sunday 16:15 UTC.
      const week = 7 * 86_400_000;
      const first = runs[0];
      expect(first).toBeGreaterThan(before);
      expect(first).toBeLessThanOrEqual(Date.now() + week);
      expect(new Date(first).getUTCDay()).toBe(0);
      expect(new Date(first).toISOString().slice(11)).toBe('16:15:00.000Z');
      expect(runs).toEqual([first, first + week, first + 2 * week]);
      expect(await client.automations.list(state.id)).toEqual([]);

      const saved = await client.automations.create(state.id, {
        prompt: 'Prepare the weekly digest',
        trigger,
        activeHours,
        enabled: false,
      });
      expect(saved).toMatchObject({ trigger, activeHours, enabled: false });
      // Creation might cross the scheduled minute after previewing.
      expect(saved.nextDueAtMs).toBe(runs.find((at) => at > saved.createdAtMs));
    });

    it('matches the advertised name, history and per-agent limits at the daemon boundary', async () => {
      const { state } = await client.agents.create(
        agent({ name: 'sdk-automation-limits', model: 'gpt-5.4' }),
      );
      const draft = {
        prompt: 'Check status',
        trigger: { type: 'interval' as const, intervalMs: 60_000 },
        enabled: false,
      };
      const name = '日'.repeat(MAX_AUTOMATION_NAME_CHARS);
      const saved = await client.automations.create(state.id, {
        ...draft,
        name,
      });
      expect(saved.name).toBe(name);
      await expect(
        client.automations.update(state.id, saved.id, { name: name + 'x' }),
      ).rejects.toMatchObject({ status: 400 });
      const history = (limit: number) =>
        client.automations.history(state.id, saved.id, { limit });
      await expect(history(MAX_AUTOMATION_HISTORY)).resolves.toEqual([]);
      await expect(history(MAX_AUTOMATION_HISTORY + 1)).rejects.toMatchObject({
        status: 400,
      });

      for (let i = 1; i < MAX_AUTOMATIONS_PER_AGENT; i++) {
        await client.automations.create(state.id, draft);
      }
      await expect(
        client.automations.create(state.id, draft),
      ).rejects.toMatchObject({ status: 409 });
      const all = await client.automations.list(state.id);
      expect(all).toHaveLength(MAX_AUTOMATIONS_PER_AGENT);
      expect(all.find((entry) => entry.id === saved.id)?.name).toBe(name);
    });

    it('runs a swarm and streams lifecycle events through the live daemon', async () => {
      const createdSwarm = await client.swarms.create(
        swarm({
          strategy: 'round-robin',
          manager: {
            name: `sdk-e2e-manager-${Date.now().toString(36)}`,
            model: 'gpt-5.4',
            provider: 'openai',
          },
          workers: [
            {
              name: `sdk-e2e-worker-${Date.now().toString(36)}`,
              model: 'gpt-5.4',
              provider: 'openai',
            },
          ],
          maxTurns: 2,
        }),
      );

      expect(createdSwarm.status).toBe('idle');

      const eventsPromise = collectSwarmEvents(
        client.swarms.subscribe(createdSwarm.id),
        'swarm:completed',
      );

      const runResult = await client.swarms.run(createdSwarm.id, {
        text: 'Coordinate a deterministic integration test',
      });
      const events = await eventsPromise;

      expect(runResult.swarm.id).toBe(createdSwarm.id);
      expect(runResult.result.status, JSON.stringify(runResult.result)).toBe(
        'success',
      );
      expect(runResult.result.data).toMatchObject({
        text: expect.stringContaining('stubbed'),
      });
      expect(modelStub!.requests.length).toBeGreaterThanOrEqual(2);

      const eventNames = events.map((event) => event.event);
      expect(eventNames).toContain('swarm:running');
      expect(eventNames).toContain('task:started');
      expect(eventNames).toContain('agent:tokens');
      expect(eventNames).toContain('swarm:completed');

      expect(
        events.some(
          (event) =>
            event.event === 'swarm:running' &&
            typeof event.data === 'object' &&
            event.data !== null &&
            'swarmId' in event.data &&
            event.data.swarmId === createdSwarm.id,
        ),
      ).toBe(true);

      expect(
        events.some(
          (event) =>
            event.event === 'agent:tokens' &&
            typeof event.data === 'object' &&
            event.data !== null &&
            'agentName' in event.data &&
            typeof event.data.agentName === 'string' &&
            event.data.agentName.includes('sdk-e2e-'),
        ),
      ).toBe(true);
    }, 90000);

    it('returns task-level execution errors when runtime provider credentials are missing', async () => {
      const createdAgent = await client.agents.create(
        agent({
          name: `sdk-e2e-missing-key-${Date.now().toString(36)}`,
          model: 'claude-sonnet-4',
          provider: 'anthropic',
        }),
      );

      const runResult = await client.agents.run(createdAgent.state.id, {
        text: 'Fail because there is no Anthropic key configured',
      });

      expect(runResult.result.status).toBe('error');
      expect(runResult.result.error).toContain('ANTHROPIC_API_KEY');
      expect(runResult.agent.lastTask).toMatchObject({
        status: 'error',
        error: expect.stringContaining('ANTHROPIC_API_KEY'),
      });

      await expect(
        client.agents.get(createdAgent.state.id),
      ).resolves.toMatchObject({
        state: {
          id: createdAgent.state.id,
          name: createdAgent.state.name,
        },
        lastTask: {
          status: 'error',
          error: expect.stringContaining('ANTHROPIC_API_KEY'),
        },
      });
    }, 90000);
  },
);

/** A plain-text mail server without a certificate. It keeps what it is sent. */
async function startMailStub() {
  let received = '';
  let connections = 0;
  const server = createServer((socket) => {
    connections++;
    socket.on('error', () => undefined);
    let line = '';
    socket.on('data', (chunk) => {
      received += chunk.toString('latin1');
      line += chunk.toString('latin1');
      // One command can arrive in several pieces. A TLS hello is not a line.
      if (!line.startsWith('\x16') && !line.includes('\r\n')) return;
      // It offers no encryption, whatever the daemon asks for.
      const tag = /^(\S+) STARTTLS/.exec(line)?.[1];
      socket.end(tag ? `${tag} NO unavailable\r\n` : '');
    });
    socket.write('* OK ready\r\n');
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('mail stub has no port');
  return {
    port: address.port,
    received: () => received,
    connections: () => connections,
    close: () => new Promise((closed) => server.close(closed)),
  };
}

async function reservePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();

    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('failed to reserve test port')));
        return;
      }

      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolvePort(port);
      });
    });
  });
}

async function startTestDaemon(
  workspace: string,
  modelUrl: string,
  profile?: string,
) {
  const port = await reservePort();
  const client = createDaemonClient({
    baseUrl: `http://127.0.0.1:${port}`,
    ownerToken: DAEMON_TEST_OWNER_TOKEN,
  });
  const child = spawn(
    join(
      targetDir,
      'debug',
      process.platform === 'win32' ? 'anima-daemon.exe' : 'anima-daemon',
    ),
    [],
    {
      cwd: workspace,
      env: {
        ...daemonTestEnvironment(process.env, workspace, port),
        ...(profile && {
          ANIMAOS_RS_CONTROL_PLANE_FILE: join(profile, 'control-plane.json'),
          ANIMAOS_RS_KEYCHAIN_NAMESPACE: `sdk-outcomes-test-${port}`,
        }),
        OPENAI_API_KEY: 'sdk-integration-key',
        OPENAI_BASE_URL: `${modelUrl}/v1`,
        VLLM_API_KEY: 'sdk-local-key',
        VLLM_BASE_URL: `${modelUrl}/vllm/v1`,
        OLLAMA_BASE_URL: modelUrl,
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  const capture = (chunk: Buffer) => {
    output += chunk.toString();
  };
  child.stdout?.on('data', capture);
  child.stderr?.on('data', capture);
  try {
    await waitForDaemonHealthy(client, child, () => output);
    return { child, client };
  } catch (error) {
    await stopDaemonProcess(child);
    throw error;
  }
}

async function waitForDaemonHealthy(
  client: ReturnType<typeof createDaemonClient>,
  daemonProcess: ChildProcess,
  getOutput: () => string,
): Promise<void> {
  const startedAt = Date.now();

  while (Date.now() - startedAt < 45000) {
    if (daemonProcess.exitCode !== null) {
      throw new Error(
        `daemon exited before becoming healthy (code ${String(
          daemonProcess.exitCode,
        )}).\n${getOutput()}`,
      );
    }

    try {
      const health = await client.health();
      if (health.status === 'ok') {
        return;
      }
    } catch {
      // The server may still be starting up.
    }

    await delay(250);
  }

  throw new Error(`timed out waiting for daemon health.\n${getOutput()}`);
}

async function stopDaemonProcess(
  daemonProcess: ChildProcess | null,
): Promise<void> {
  if (!daemonProcess || daemonProcess.exitCode !== null) {
    return;
  }

  daemonProcess.kill();

  await new Promise<void>((resolveStop) => {
    const timeout = setTimeout(() => {
      daemonProcess.kill('SIGKILL');
      resolveStop();
    }, 5000);

    daemonProcess.once('exit', () => {
      clearTimeout(timeout);
      resolveStop();
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    setTimeout(resolveDelay, ms);
  });
}

async function collectSwarmEvents(
  stream: AsyncGenerator<{ event: string; data: unknown }>,
  stopEventName: string,
): Promise<Array<{ event: string; data: unknown }>> {
  const events: Array<{ event: string; data: unknown }> = [];

  for await (const event of stream) {
    events.push(event);
    if (event.event === stopEventName) {
      break;
    }
  }

  return events;
}

async function startOpenAiCompatibleStub(): Promise<{
  baseUrl: string;
  requests: Array<Record<string, unknown>>;
  close: () => Promise<void>;
}> {
  const requests: Array<Record<string, unknown>> = [];
  const server = createHttpServer(async (request, response) => {
    const local = request.url?.startsWith('/vllm/v1/');
    if (local && request.headers.authorization !== 'Bearer sdk-local-key') {
      response.writeHead(401).end();
      return;
    }
    if (request.method === 'GET') {
      const cloud =
        request.url === '/v1/models' &&
        request.headers.authorization === 'Bearer sdk-integration-key';
      if (
        cloud ||
        request.url === '/vllm/v1/models' ||
        request.url === '/api/tags'
      ) {
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify(
            request.url === '/api/tags'
              ? { models: [] }
              : {
                  data: cloud
                    ? [{ id: 'sdk-catalog' }]
                    : [{ id: 'local/Chat', max_model_len: 8192 }],
                },
          ),
        );
        return;
      }
    }
    if (
      request.method !== 'POST' ||
      (request.url !== '/v1/chat/completions' &&
        request.url !== '/vllm/v1/chat/completions')
    ) {
      response.statusCode = 404;
      response.end('not found');
      return;
    }

    const rawBody = await readIncomingMessage(request);
    const body = JSON.parse(rawBody) as Record<string, unknown>;
    requests.push(body);
    if (local !== (body.model === 'local/Chat')) {
      response.writeHead(400).end();
      return;
    }

    const messages = Array.isArray(body.messages)
      ? (body.messages as Array<Record<string, unknown>>)
      : [];
    let lastUserMessage: Record<string, unknown> | undefined;
    for (const message of messages) {
      if (message.role === 'user') lastUserMessage = message;
    }
    const userContent =
      typeof lastUserMessage?.content === 'string'
        ? lastUserMessage.content
        : 'no-user-content';

    const startGoal =
      body.model === 'sdk-owner-goal' &&
      !messages.some((message) => message.role === 'tool');
    const command =
      body.model === 'sdk-permissions' &&
      userContent.includes('echo sdk-mode-ok') &&
      !messages.some((message) => message.tool_call_id === 'local-echo');
    const discover =
      command &&
      !messages.some((message) => message.role === 'tool') &&
      !(body.tools as Array<{ function: { name: string } }> | undefined)?.some(
        (tool) => tool.function.name === 'bash',
      );
    const tool = startGoal
      ? {
          id: 'start-visit-goal',
          name: 'manage_chat_goal',
          args: {
            action: 'start',
            objective: 'Plan a visit',
            status: 'waiting',
          },
        }
      : discover
        ? {
            id: 'discover-shell',
            name: 'describe_tool',
            args: { name: 'bash' },
          }
        : command
          ? {
              id: 'local-echo',
              name: 'bash',
              args: { command: 'echo sdk-mode-ok' },
            }
          : undefined;
    if (body.model === 'sdk-catalog') {
      response.setHeader('x-ratelimit-limit-tokens', '20000');
      response.setHeader('x-ratelimit-remaining-tokens', '19986');
    }
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        choices: [
          {
            message: tool
              ? {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: tool.id,
                      type: 'function',
                      function: {
                        name: tool.name,
                        arguments: JSON.stringify(tool.args),
                      },
                    },
                  ],
                }
              : { content: `stubbed: ${userContent}` },
            finish_reason: tool ? 'tool_calls' : 'stop',
          },
        ],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 4,
          total_tokens: 14,
        },
      }),
    );
  });

  const port = await new Promise<number>((resolvePort, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('failed to bind model stub server'));
        return;
      }

      resolvePort(address.port);
    });
  });

  return {
    baseUrl: `http://127.0.0.1:${String(port)}`,
    requests,
    close: () =>
      new Promise<void>((resolveClose, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolveClose();
        });
      }),
  };
}

async function readIncomingMessage(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks).toString('utf8');
}
