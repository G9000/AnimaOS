import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import type { AgentSnapshot } from '@animaos/sdk';
import { expect, test } from '@playwright/test';
import { consoleLaunchUrl } from '../../../../tools/workspace-dev/src/owner-console';
import { openRow } from './fixtures/journeys';
import { staticAsset } from './fixtures/static';

const LOOPBACK = '127.0.0.1';
const MODEL = 'ani34-local';
const PROMPT = 'Hello from the isolated onboarding case.';
const GREETING = 'Hi. What should I call you?';
const REPLY = 'Hello from your recovered companion.';

async function listen(server: Server) {
  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, LOOPBACK, ready);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('No fixture port');
  return `http://${LOOPBACK}:${address.port}`;
}

async function close(server: Server) {
  await new Promise<void>((closed, reject) => {
    server.close((error) => (error ? reject(error) : closed()));
    server.closeAllConnections();
  });
}

const loadTestHome = () =>
  import('../../../../packages/sdk/tests/private-test-home.js');

test.beforeAll(async () => {
  test.setTimeout(360_000);
  const { preparePrivateTestHome } = await loadTestHome();
  await preparePrivateTestHome();
});

test('first-run recovery completes one real daemon run and persists its reply', async ({
  page,
}) => {
  const binary = resolve(
    process.env['ANIMA_ANI34_DAEMON_BINARY'] ??
      join(
        process.env['CARGO_TARGET_DIR'] ??
          join(__dirname, '../../../../target/cargo'),
        'debug',
        process.platform === 'win32' ? 'anima-daemon.exe' : 'anima-daemon',
      ),
  );
  const { createPrivateTestHome } = await loadTestHome();
  const {
    profile,
    workspace,
    cleanup: cleanupHome,
  } = await createPrivateTestHome('ani34-');
  const ownerToken = randomBytes(32).toString('hex');
  const providerKey = randomBytes(24).toString('hex');
  const keychainNamespace = `ani34-${randomBytes(8).toString('hex')}`;
  const keyFile = join(profile, 'owner-token');

  let providerReady = false;
  let modelLists = 0;
  let keyRefused = true;
  const providerRequests: Array<
    'refused' | 'test' | 'greeting' | 'turn' | 'title' | 'unexpected'
  > = [];
  const provider = createServer(async (req, res) => {
    if (
      req.method === 'GET' &&
      req.url === '/v1/models' &&
      req.headers.authorization === `Bearer ${providerKey}` &&
      providerReady
    ) {
      modelLists += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [{ id: MODEL }, { id: 'text-embedding-fixture' }],
        }),
      );
      return;
    }
    if (
      req.method !== 'POST' ||
      req.url !== '/v1/chat/completions' ||
      req.headers.authorization !== `Bearer ${providerKey}`
    ) {
      providerRequests.push('unexpected');
      res.writeHead(403).end();
      return;
    }
    if (!providerReady) {
      providerRequests.push('unexpected');
      res.writeHead(503).end();
      return;
    }
    let text = '';
    try {
      for await (const chunk of req) {
        text += String(chunk);
        if (text.length > 128_000)
          throw new Error('Provider fixture request too large');
      }
      const { model, stream, messages } = JSON.parse(text) as {
        model?: string;
        stream?: boolean;
        messages?: Array<{ role: string; content: string }>;
      };
      if (model !== MODEL || stream !== true || !Array.isArray(messages)) {
        providerRequests.push('unexpected');
        res.writeHead(422).end();
        return;
      }
      // Setup asks the model for one word before it creates anything, then the
      // new agent speaks first.
      const system = messages
        .filter(({ role }) => role === 'system')
        .map(({ content }) => content)
        .join('\n');
      const isTest = system === 'Reply with one short word.';
      const isGreeting = system.includes('You are opening this conversation.');
      if (isTest && keyRefused) {
        providerRequests.push('refused');
        res.writeHead(401).end();
        return;
      }
      // Metered title generation uses the same streaming transport as the turn.
      const isTitle =
        messages[0]?.role === 'system' &&
        messages[0].content.startsWith('You name conversations.') &&
        messages[1]?.role === 'user' &&
        messages[1].content === `First message:\n${PROMPT}\n\nReply:\n${REPLY}`;
      if (
        !isTest &&
        !isGreeting &&
        !isTitle &&
        !messages.some(
          ({ role, content }) => role === 'user' && content === PROMPT,
        )
      ) {
        providerRequests.push('unexpected');
        res.writeHead(422).end();
        return;
      }
      const [kind, answer] = isTest
        ? (['test', 'OK'] as const)
        : isGreeting
          ? (['greeting', GREETING] as const)
          : isTitle
            ? (['title', 'Recovered companion greeting'] as const)
            : (['turn', REPLY] as const);
      providerRequests.push(kind);
      const frame = JSON.stringify({
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        choices: [
          {
            index: 0,
            delta: { content: answer },
            finish_reason: 'stop',
          },
        ],
      });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'x-ratelimit-limit-tokens': '20000',
        'x-ratelimit-remaining-tokens': '19986',
      });
      res.end(`data: ${frame}\n\ndata: [DONE]\n\n`);
    } catch {
      providerRequests.push('unexpected');
      res.writeHead(400).end();
    }
  });

  let child: ChildProcess | undefined;
  let daemonOrigin: URL | undefined;
  let providerCatalogUnavailable = false;
  let catalogFailures = 0;
  let runSubmissions = 0;
  let connectorRequests = 0;
  let externalRequests = 0;
  let consoleHost: string;
  const web = createServer(async (req, res) => {
    if (
      req.headers.host !== consoleHost ||
      !req.url?.startsWith('/') ||
      req.url.startsWith('//')
    ) {
      res.writeHead(403).end();
      return;
    }
    const { pathname } = new URL(req.url, `http://${consoleHost}`);
    if (!pathname.startsWith('/api/')) {
      try {
        const asset = await staticAsset(pathname);
        res
          .writeHead(200, { 'Content-Type': asset.contentType })
          .end(asset.body);
      } catch {
        res.writeHead(404).end();
      }
      return;
    }
    const unavailable = () => {
      if (!res.headersSent)
        res
          .writeHead(503, { 'Content-Type': 'application/json' })
          .end('{"error":"Service unavailable"}');
      else res.destroy();
    };
    if (
      providerCatalogUnavailable &&
      req.method === 'GET' &&
      pathname === '/api/providers'
    ) {
      catalogFailures += 1;
      unavailable();
      return;
    }
    if (!daemonOrigin) {
      unavailable();
      return;
    }
    if (req.method === 'POST' && pathname.endsWith('/runs'))
      runSubmissions += 1;
    if (pathname.includes('/connectors/')) connectorRequests += 1;
    const upstream = request(
      {
        hostname: LOOPBACK,
        port: daemonOrigin.port,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
        response.on('error', () => res.destroy());
      },
    );
    upstream.on('error', unavailable);
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });

  async function stopDaemon() {
    daemonOrigin = undefined;
    const owned = child;
    if (
      !owned ||
      owned.exitCode !== null ||
      owned.signalCode !== null ||
      !owned.pid
    ) {
      child = undefined;
      return;
    }
    await new Promise<void>((exited, reject) => {
      const force = setTimeout(() => owned.kill('SIGKILL'), 3000);
      const deadline = setTimeout(
        () => reject(new Error('Isolated daemon did not exit')),
        6000,
      );
      owned.once('exit', () => {
        clearTimeout(force);
        clearTimeout(deadline);
        exited();
      });
      owned.kill('SIGTERM');
    });
    child = undefined;
  }

  const failures: unknown[] = [];
  try {
    await writeFile(keyFile, ownerToken, { flag: 'wx', mode: 0o600 });
    const providerOrigin = await listen(provider);
    const consoleOrigin = await listen(web);
    consoleHost = new URL(consoleOrigin).host;
    await page.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === consoleOrigin)
        return route.continue();
      externalRequests += 1;
      return route.abort();
    });

    async function startDaemon() {
      // Child inherits OS launch requirements only. All runtime stores and keychain
      // credentials belong to the new fixture, and the model authority is loopback.
      const env = Object.fromEntries(
        ['SystemRoot', 'PATH', 'TEMP', 'TMP'].map((key) => [
          key,
          process.env[key],
        ]),
      );
      const processChild = spawn(binary, [], {
        cwd: profile,
        env: {
          ...env,
          NO_COLOR: '1',
          RUST_LOG: 'info',
          ANIMA_HOME: profile,
          ANIMA_ALLOWED_UI_ORIGINS: consoleOrigin,
          ANIMA_LOCAL_ADMIN_TOKEN_FILE: keyFile,
          ANIMAOS_WORKSPACE_ROOT: workspace,
          ANIMAOS_RS_HOST: LOOPBACK,
          ANIMAOS_RS_PORT: '0',
          ANIMAOS_RS_PERSISTENCE_MODE: 'memory',
          ANIMAOS_RS_CONTROL_PLANE_FILE: join(profile, 'control-plane.json'),
          ANIMAOS_RS_HISTORY_SQLITE_FILE: join(profile, 'history.sqlite'),
          ANIMAOS_RS_MEMORY_FILE: join(profile, 'memory.json'),
          ANIMAOS_RS_MEMORY_EMBEDDINGS: 'off',
          ANIMAOS_RS_KEYCHAIN_NAMESPACE: keychainNamespace,
          OPENAI_API_KEY: providerKey,
          OPENAI_BASE_URL: `${providerOrigin}/v1`,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      child = processChild;
      let startupError: Error | undefined;
      let logs = '';
      processChild.on('error', (error) => {
        startupError = error;
      });
      for (const output of [processChild.stdout, processChild.stderr]) {
        output.on('data', (data) => {
          logs = (logs + String(data)).slice(-16_000);
        });
      }
      await expect
        .poll(
          async () => {
            if (startupError) throw startupError;
            if (processChild.exitCode !== null)
              throw new Error(
                `Isolated daemon exited (${processChild.exitCode}): ${logs}`,
              );
            const port =
              /anima-daemon listening[^\r\n]*address=127\.0\.0\.1:(\d+)/.exec(
                logs,
              )?.[1];
            if (!port) return false;
            const origin = new URL(`http://${LOOPBACK}:${port}`);
            const response = await fetch(new URL('/ready', origin), {
              signal: AbortSignal.timeout(800),
              redirect: 'error',
            }).catch(() => null);
            if (!response?.ok) return false;
            daemonOrigin = origin;
            return true;
          },
          { timeout: 15_000, message: 'Isolated daemon readiness' },
        )
        .toBe(true);
    }

    await startDaemon();
    await page.goto(consoleLaunchUrl(consoleOrigin, ownerToken));
    const setup = page.getByRole('button', { name: 'Set up Anima' });
    await expect(setup).toBeEnabled();
    expect(runSubmissions).toBe(0);
    expect(providerRequests).toEqual([]);
    expect(connectorRequests).toBe(0);
    expect(externalRequests).toBe(0);
    const read = async (path: string) => {
      const response = await fetch(new URL(path, daemonOrigin), {
        headers: { Authorization: `Bearer ${ownerToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(1000),
      });
      expect(response.ok).toBe(true);
      return response.json();
    };
    expect((await read('/api/agents')).agents).toEqual([]);
    expect((await read('/api/memories/recent')).memories).toEqual([]);
    await stopDaemon();
    providerCatalogUnavailable = true;
    await page.reload();
    const retryConnection = page.getByRole('button', {
      name: 'Retry connection',
    });
    await expect(retryConnection).toBeVisible();
    await startDaemon();
    await retryConnection.click();
    await expect(setup).toBeEnabled();
    await setup.focus();
    await page.keyboard.press('Enter');
    const permissions = page.getByRole('button', { name: /^Permissions/ });
    await expect(permissions).toContainText('Operate');
    await page.getByRole('button', { name: 'Choose model' }).click();
    const retryProviders = page.getByRole('button', {
      name: 'Retry providers',
    });
    await expect(retryProviders).toBeVisible();
    expect(catalogFailures).toBeGreaterThan(0);
    expect(providerRequests).toEqual([]);
    providerReady = true;
    providerCatalogUnavailable = false;
    await retryProviders.click();
    const model = page.getByLabel('Model', { exact: true });
    await expect(page.getByLabel('Custom model')).toBeVisible();
    expect(modelLists).toBe(0);
    await page.getByRole('button', { name: 'Refresh models' }).click();
    await expect(model).toHaveValue(MODEL);
    await expect(model.getByRole('option')).toHaveCount(2);
    expect(modelLists).toBe(1);
    expect(providerRequests).toEqual([]);
    await model.selectOption('__custom__');
    await page.getByLabel('Custom model').fill(MODEL);
    await page.getByRole('button', { name: 'Create workspace' }).click();
    const refusal = page.getByRole('alert');
    await expect(refusal).toContainText('OpenAI');
    await expect(page.getByLabel('Custom model')).toHaveValue(MODEL);
    expect(providerRequests).toEqual(['refused']);
    expect((await read('/api/workspace')).configured).toBe(false);
    expect((await read('/api/agents')).agents).toEqual([]);
    keyRefused = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page).toHaveURL(/#\/s\//);
    const composer = page.getByRole('textbox', { name: 'Message Anima' });
    await expect(composer).toBeEditable();
    await expect(composer).toHaveValue('');
    await expect(page.getByText(GREETING, { exact: true })).toBeVisible();
    expect(runSubmissions).toBe(0);
    expect(providerRequests).toEqual(['refused', 'test', 'greeting']);
    await composer.fill(PROMPT);
    expect(runSubmissions).toBe(0);
    const accepted = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/runs') &&
        response.status() === 202,
    );
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const { run } = await (await accepted).json();
    expect(run).toMatchObject({ model: MODEL, provider: 'openai' });
    const runPath = `/api/agents/${run.agentId}/runs/${run.id}`;
    await expect
      .poll(async () => {
        const response = await fetch(new URL(runPath, daemonOrigin), {
          headers: { Authorization: `Bearer ${ownerToken}` },
          redirect: 'error',
          signal: AbortSignal.timeout(1000),
        });
        return response.ok
          ? (await response.json()).run.status
          : response.status;
      })
      .toBe('completed');

    const reply = page.getByText(REPLY, { exact: true });
    await expect(reply).toHaveCount(1);
    await expect(reply).toBeVisible();
    const usage = page.getByRole('button', { name: /Token usage.*OpenAI/ });
    const details = page.getByRole('region', { name: 'Token usage details' });
    await usage.click();
    await expect(details).toContainText('Next reply · OpenAI · ' + MODEL);
    await expect(details).toContainText('19,986 of 20,000 tokens left');
    await expect(details).toContainText('Total tokens');
    await usage.click();
    // Windows process.kill('SIGTERM') can terminate the daemon before its history flush.
    const shutdown = await fetch(
      new URL('/api/system/shutdown', daemonOrigin),
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
      },
    );
    expect(shutdown.status).toBe(202);
    daemonOrigin = undefined;
    await expect.poll(() => child?.exitCode, { timeout: 15_000 }).toBe(0);
    await startDaemon();
    const restored = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/agents' && response.ok(),
    );
    const historyPath = `/api/agents/${run.agentId}/sessions/${encodeURIComponent(run.sessionId)}/messages`;
    const reopened = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === historyPath && response.ok(),
    );
    await page.reload();
    const { agents }: { agents: AgentSnapshot[] } = await (
      await restored
    ).json();
    const config = agents.find((agent) => agent.state.id === run.agentId)?.state
      .config;
    expect(config?.permissionMode).toBe('operate');
    const tools = config?.tools?.map((tool) => tool.name);
    expect(tools).toEqual(
      expect.arrayContaining([
        'bash',
        'acp_start',
        'web_search',
        'search_tools',
        'describe_tool',
        'browser_navigate',
        'browser_observe',
        'browser_act',
        'browser_transfer',
        'execute_code',
      ]),
    );
    const policy = await fetch(
      new URL(`/api/agents/${run.agentId}/approval-policy`, daemonOrigin),
      {
        headers: { Authorization: `Bearer ${ownerToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
      },
    );
    expect(policy.ok).toBe(true);
    expect((await policy.json()).policy).toEqual({
      write: 'allow',
      exec: 'ask',
      network: 'allow',
      delegate: 'ask',
    });
    const { messages } = await (await reopened).json();
    expect(
      messages.filter(
        (message: { role: string }) => message.role === 'assistant',
      ),
    ).toEqual([
      expect.objectContaining({ text: GREETING }),
      expect.objectContaining({ text: REPLY }),
    ]);
    await expect(reply).toHaveCount(1);
    await expect(reply).toBeVisible();

    await usage.click();
    await expect(details).toContainText('Total tokens');
    await expect(details).not.toContainText('19,986');
    expect(modelLists).toBe(1);

    await page.goto(`${consoleOrigin}/#/approvals`);
    await openRow(page, 'Permission mode');
    const choices = page.getByRole('radiogroup', { name: 'Permission mode' });
    await expect(
      choices.getByRole('radio', { name: /^Operate/ }),
    ).toBeChecked();
    const blocked = page
      .getByRole('radiogroup', { name: 'Default decision for Runs commands' })
      .getByRole('radio', { name: 'Block', exact: true });
    for (const [mode, label] of [
      ['read_only', /^Read only/],
      ['full_access', /^Full access/],
      ['unrestricted', /^Unrestricted/],
      ['custom', /^Custom/],
      ['operate', /^Operate/],
    ] as const) {
      const option = choices.getByRole('radio', { name: label });
      await option.check();
      if (mode === 'full_access') {
        await expect(
          page.getByText(/Programs can read and change files outside/),
        ).toBeVisible();
      }
      if (mode === 'unrestricted') {
        await expect(
          page.getByRole('button', { name: 'Save changes', exact: true }),
        ).toBeDisabled();
        await page
          .getByRole('checkbox', { name: /understand the risks/ })
          .click();
      }
      if (mode === 'custom') await blocked.click();
      const update = page.waitForResponse(
        (response) =>
          response.request().method() === 'PATCH' &&
          new URL(response.url()).pathname === `/api/agents/${run.agentId}`,
      );
      await page
        .getByRole('button', { name: 'Save changes', exact: true })
        .click();
      const response = await update;
      expect(response.status()).toBe(200);
      expect((await response.json()).agent.state.config.permissionMode).toBe(
        mode,
      );
      await page.reload();
      await openRow(page, 'Permission mode');
      await expect(option).toBeChecked();
      if (mode === 'custom') await expect(blocked).toBeChecked();
    }
    const agentPath = `/api/agents/${run.agentId}`;
    const management = async () => {
      await page.goto(`${consoleOrigin}/#/settings`);
      await page
        .getByRole('list', { name: 'Settings pages' })
        .getByRole('button', { name: /^You and / })
        .click();
      return openRow(page, 'Manage agent');
    };
    const confirmChange = async (
      action: 'Archive' | 'Reset' | 'Delete',
      method: 'PUT' | 'POST' | 'DELETE',
      suffix: string,
    ) => {
      const row = await management();
      await row
        .getByRole('button', { name: `${action}…`, exact: true })
        .click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toHaveAttribute('data-agent-hidden', /./);
      const changed = page.waitForResponse(
        (response) =>
          response.request().method() === method &&
          new URL(response.url()).pathname === agentPath + suffix,
      );
      await dialog
        .getByRole('button', {
          name: action === 'Reset' ? action : `${action} agent`,
          exact: true,
        })
        .click();
      const response = await changed;
      expect(response.status()).toBe(200);
      return response.json();
    };

    await test.step('Archive keeps the original chat available after a restore', async () => {
      expect(await confirmChange('Archive', 'PUT', '/archive')).toMatchObject({
        archived: true,
      });
      const archive = page.getByRole('region', { name: 'Archived agents' });
      await expect(archive).toBeVisible();
      expect((await read('/api/agents/archived')).agents).toContainEqual(
        expect.objectContaining({ id: run.agentId, pendingErasure: false }),
      );
      await page.reload();
      await archive.getByRole('button', { name: 'Restore' }).click();
      await expect(reply).toBeVisible();
      expect((await read('/api/agents/archived')).agents).toEqual([]);
    });
    await test.step('Reset opens a new chat while the earlier transcript survives', async () => {
      const receipt = await confirmChange('Reset', 'POST', '/reset');
      expect(receipt.mainSessionId).toBeTruthy();
      expect(receipt.mainSessionId).not.toBe(run.sessionId);
      await expect
        .poll(() => decodeURIComponent(new URL(page.url()).hash))
        .toContain(receipt.mainSessionId);
      await expect(composer).toBeEditable();
      await expect(reply).toHaveCount(0);
      expect((await read(historyPath)).messages).toContainEqual(
        expect.objectContaining({ text: REPLY }),
      );
      expect((await read(agentPath + '/lifecycle')).resetMemories).toBe(0);
    });
    await test.step('Permanent deletion leaves no restorable agent', async () => {
      expect(await confirmChange('Delete', 'DELETE', '')).toMatchObject({
        deleted: true,
      });
      await expect(setup).toBeVisible();
      expect((await read('/api/agents/archived')).agents).toEqual([]);
      expect((await read('/api/agents')).agents).not.toContainEqual(
        expect.objectContaining({
          state: expect.objectContaining({ id: run.agentId }),
        }),
      );
    });
    expect(runSubmissions).toBe(1);
    const setupRequests = ['refused', 'test', 'greeting'];
    expect([
      [...setupRequests, 'turn'],
      [...setupRequests, 'turn', 'title'],
    ]).toContainEqual(providerRequests);
  } catch (error) {
    failures.push(error);
  } finally {
    const cleanup = await Promise.allSettled([
      stopDaemon(),
      ...[web, provider].filter((server) => server.listening).map(close),
    ]);
    if (!child) cleanup.push(...(await Promise.allSettled([cleanupHome()])));
    failures.push(
      ...cleanup.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      ),
    );
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, 'Acceptance and cleanup failures');
});
