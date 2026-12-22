import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import type { FirstTaskResult } from '@animaos/sdk';
import { consoleLaunchUrl } from '../../../../tools/workspace-dev/src/owner-console';
import { staticAsset } from './fixtures/static';

const LOOPBACK = '127.0.0.1';
const MODEL = 'ani34-local';
const PROMPT = 'Hello from the isolated onboarding case.';
const REPLY = 'Hello from your recovered companion.';
const NOTES = [
  'Decision: Use the north hall for the showcase.',
  'Action: Inez will reserve the projector by Thursday.',
  'Question: Who will unlock the hall?',
].join('\n');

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

test('first-run recovery completes one real daemon run and persists its reply', async ({
  page,
}) => {
  const binary = resolve(
    process.env['ANIMA_ANI34_DAEMON_BINARY'] ??
      join(
        __dirname,
        '../../../../target/cargo/debug',
        process.platform === 'win32' ? 'anima-daemon.exe' : 'anima-daemon',
      ),
  );
  const root = await mkdtemp(join(tmpdir(), 'ani34-'));
  const profile = join(root, 'profile');
  const ownerToken = randomBytes(32).toString('hex');
  const providerKey = randomBytes(24).toString('hex');
  const keychainNamespace = `ani34-${randomBytes(8).toString('hex')}`;
  const keyFile = join(profile, 'owner-token');
  const workspace = join(root, 'workspace');
  await mkdir(profile, { mode: 0o700 });
  await mkdir(workspace);
  await writeFile(keyFile, ownerToken, { flag: 'wx', mode: 0o600 });

  let providerReady = false;
  const providerRequests: Array<'turn' | 'title' | 'unexpected'> = [];
  const provider = createServer(async (req, res) => {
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
      if (
        model !== MODEL ||
        stream !== true ||
        !Array.isArray(messages) ||
        /Cedar Press|Quartz Print|reserve the projector/.test(JSON.stringify(messages))
      ) {
        providerRequests.push('unexpected');
        res.writeHead(422).end();
        return;
      }
      // Metered title generation uses the same streaming transport as the turn.
      const isTitle =
        messages[0]?.role === 'system' &&
        messages[0].content.startsWith('You name conversations.') &&
        messages[1]?.role === 'user' &&
        messages[1].content === `First message:\n${PROMPT}\n\nReply:\n${REPLY}`;
      if (
        !isTitle &&
        !messages.some(
          ({ role, content }) => role === 'user' && content === PROMPT,
        )
      ) {
        providerRequests.push('unexpected');
        res.writeHead(422).end();
        return;
      }
      providerRequests.push(isTitle ? 'title' : 'turn');
      const frame = JSON.stringify({
        choices: [
          {
            index: 0,
            delta: {
              content: isTitle ? 'Recovered companion greeting' : REPLY,
            },
            finish_reason: 'stop',
          },
        ],
      });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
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
  let guideSubmissions = 0;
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
    if (req.method === 'POST' && pathname === '/api/first-task')
      guideSubmissions += 1;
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
    const started = performance.now();
    await page.goto(consoleLaunchUrl(consoleOrigin, ownerToken));
    const setup = page.getByRole('button', { name: 'Set up Anima' });
    await expect(setup).toBeEnabled();
    const guide = page.getByRole('region', { name: 'First task', exact: true });
    const button = (name: string) => guide.getByRole('button', { name, exact: true });
    const taskRequest = guide.getByRole('textbox', { name: 'Task request' });
    const result = page.getByRole('region', { name: 'Task result', exact: true });
    const keys = { tabs: 0, enters: 0 };
    async function activate(control: Locator) {
      await expect(control).toBeVisible();
      await expect(control).toBeEnabled();
      for (let i = 0; i < 32; i++) {
        if (await control.evaluate((node) => document.activeElement === node)) break;
        await page.keyboard.press('Tab');
        keys.tabs += 1;
      }
      await expect(control).toBeFocused();
      await page.keyboard.press('Enter');
      keys.enters += 1;
    }
    const firstTask = () => page.waitForResponse((response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/first-task',
    );
    await activate(setup);
    await activate(page.getByRole('button', { name: 'Try a task', exact: true }));
    await activate(button('Compare two quotes'));
    await expect(guide).toContainText('Local example');
    await expect(guide).toContainText(/model/i);
    await expect(taskRequest).toHaveValue('Compare supplier quotes');
    const quoteRequest = firstTask();
    await activate(taskRequest);
    const quoteResponse = await quoteRequest;
    expect(quoteResponse.ok()).toBe(true);
    expect(quoteResponse.request().postDataJSON()).toEqual({
      task: 'quotes', example: true, prompt: 'Compare supplier quotes', files: [],
    });
    const quotes: FirstTaskResult = await quoteResponse.json();
    expect(quotes).toMatchObject({ task: 'quotes', example: true, checked: true });
    expect(quotes.sources).toHaveLength(2);
    await expect(guide).toContainText('Result ready');
    await activate(button('Open result'));
    await expect(result).toContainText('Cedar');
    await expect(result).toContainText('563.20');
    await expect(result.getByRole('heading', { name: 'Evidence' })).toBeVisible();
    console.log(JSON.stringify({
      journey: 'first-task', task: 'quotes', example: true, keyboardOnly: true,
      from: 'clean-profile navigation', to: 'checked result with visible evidence',
      elapsedMs: Math.round(performance.now() - started),
      interventions: keys.tabs + keys.enters, ...keys, providerRequests: providerRequests.length,
    }));
    const source = quotes.sources[0];
    expect(source.version).toMatch(/^[a-f0-9]{64}$/);
    expect(source.text).toContain('line 1 | Quartz Print');
    await activate(button('Show source ' + source.name));
    await expect(result).toContainText(source.text.split('\n')[0]);
    expect(guideSubmissions).toBe(1);
    await activate(button('Choose another task'));
    await activate(button('Prepare a meeting brief'));
    await activate(button('Use my files'));
    await expect(taskRequest).toHaveValue('Prepare a meeting brief');
    await guide.getByLabel('Choose files').setInputFiles({
      name: 'showcase.txt', mimeType: 'text/plain', buffer: Buffer.from(NOTES),
    });
    expect(guideSubmissions).toBe(1);
    const briefRequest = firstTask();
    await activate(button('Send'));
    const briefResponse = await briefRequest;
    expect(briefResponse.ok()).toBe(true);
    expect(briefResponse.request().postDataJSON()).toEqual({
      task: 'meeting', example: false, prompt: 'Prepare a meeting brief',
      files: [{ name: 'showcase.txt', dataBase64: Buffer.from(NOTES).toString('base64') }],
    });
    expect(await briefResponse.json()).toMatchObject({
      task: 'meeting', example: false, checked: true,
      sources: [{ name: 'showcase.txt', version: createHash('sha256').update(NOTES).digest('hex') }],
    });
    await activate(button('Open result'));
    await expect(result).toContainText('reserve the projector');
    await expect(result.getByRole('heading', { name: 'Open questions' })).toBeVisible();
    await expect(result).toContainText('Who will unlock the hall?');
    await activate(button('Back to setup'));
    await activate(page.getByRole('button', { name: 'Back', exact: true }));
    await expect(setup).toBeVisible();
    expect(guideSubmissions).toBe(2);
    expect(runSubmissions).toBe(0);
    expect(providerRequests).toEqual([]);
    expect(connectorRequests).toBe(0);
    expect(externalRequests).toBe(0);
    if (process.platform === 'win32') {
      const files = ['m54-selected.docx', 'm55-selected.pdf', 'm66-selected.xlsx'];
      const picked = await Promise.all(files.map(async (name) => {
        const bytes = await readFile(resolve(
          __dirname, '../../../../hosts/rust-daemon/tests/fixtures/documents', name,
        ));
        return { name, dataBase64: bytes.toString('base64') };
      }));
      const documents = await fetch(new URL('/api/first-task', daemonOrigin), {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ task: 'meeting', prompt: 'Prepare a meeting brief', example: false, files: picked }),
        redirect: 'error', signal: AbortSignal.timeout(20_000),
      });
      const output = await documents.json();
      expect(documents.status).toBe(200);
      expect(output).toMatchObject({
        task: 'meeting', example: false, checked: false,
        sources: picked.map((item) => ({
          name: item.name,
          version: createHash('sha256').update(Buffer.from(item.dataBase64, 'base64')).digest('hex'),
          text: expect.stringMatching(/\S/),
        })),
      });
      expect(output.questions.length).toBeGreaterThan(0);
    }
    for (const [path, field] of [
      ['/api/agents', 'agents'], ['/api/memories/recent', 'memories'],
    ] as const) {
      const response = await fetch(new URL(path, daemonOrigin), {
        headers: { Authorization: `Bearer ${ownerToken}` },
        redirect: 'error', signal: AbortSignal.timeout(1000),
      });
      expect(response.ok).toBe(true);
      expect((await response.json())[field]).toEqual([]);
    }
    await stopDaemon();
    providerCatalogUnavailable = true;
    await page.reload();
    const retryConnection = page.getByRole('button', {
      name: 'Retry connection',
    });
    await expect(retryConnection).toBeVisible();
    await startDaemon();
    await retryConnection.click();
    await setup.click();
    const retryProviders = page.getByRole('button', {
      name: 'Retry providers',
    });
    await expect(retryProviders).toBeVisible();
    expect(catalogFailures).toBeGreaterThan(0);
    expect(providerRequests).toEqual([]);
    providerReady = true;
    providerCatalogUnavailable = false;
    await retryProviders.click();
    await page.getByLabel('Model', { exact: true }).selectOption('__custom__');
    await page.getByLabel('Custom model').fill(MODEL);
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    await next.click();
    await page.getByRole('textbox', { name: 'Agent name' }).fill('Nova');
    await next.click();
    await next.click();
    await page.getByRole('button', { name: "Skip, I'll type" }).click();
    await expect(page).toHaveURL(/#\/s\//);
    await page.getByRole('button', { name: 'Try a task', exact: true }).click();
    await button('Open result').click();
    await expect(result).toContainText('reserve the projector');
    await button('Clear result').click();
    await expect(guide).toHaveCount(0);
    expect(guideSubmissions).toBe(2);
    await page.getByRole('textbox', { name: 'Message Nova' }).fill(PROMPT);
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
    // Windows process.kill('SIGTERM') can terminate the daemon before its history flush.
    const shutdown = await fetch(new URL('/api/system/shutdown', daemonOrigin), {
      method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
      redirect: 'error', signal: AbortSignal.timeout(3000),
    });
    expect(shutdown.status).toBe(202);
    daemonOrigin = undefined;
    await expect.poll(() => child?.exitCode, { timeout: 15_000 }).toBe(0);
    await startDaemon();
    const historyPath = `/api/agents/${run.agentId}/sessions/${encodeURIComponent(run.sessionId)}/messages`;
    const reopened = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === historyPath && response.ok(),
    );
    await page.reload();
    const { messages } = await (await reopened).json();
    expect(
      messages.filter(
        (message: { role: string }) => message.role === 'assistant',
      ),
    ).toEqual([expect.objectContaining({ text: REPLY })]);
    await expect(reply).toHaveCount(1);
    await expect(reply).toBeVisible();
    expect(runSubmissions).toBe(1);
    expect(guideSubmissions).toBe(2);
    expect([['turn'], ['turn', 'title']]).toContainEqual(providerRequests);
  } catch (error) {
    failures.push(error);
  } finally {
    const cleanup = await Promise.allSettled([
      stopDaemon(),
      ...[web, provider].filter((server) => server.listening).map(close),
    ]);
    if (!child) {
      cleanup.push(
        ...(await Promise.allSettled([rm(root, { recursive: true })])),
      );
    }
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
