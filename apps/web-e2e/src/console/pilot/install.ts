import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect } from '@playwright/test';
import { consoleLaunchUrl } from '../../../../../tools/workspace-dev/src/owner-console';

export const digest = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest('hex');

export async function listen(server: Server) {
  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', ready);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

export async function close(server: Server) {
  await new Promise<void>((done, reject) => {
    server.close((error) => (error ? reject(error) : done()));
    server.closeAllConnections();
  });
}

async function ports() {
  const api = createServer();
  const control = createServer();
  try {
    return [await listen(api), await listen(control)];
  } finally {
    await Promise.all([api, control].filter((s) => s.listening).map(close));
  }
}

export async function withInstallation(
  provider: { port: number; key: string; id: string },
  run: (app: {
    workspace: string;
    origin: string;
    launch: string;
    read: <T>(path: string) => Promise<T>;
    setTools: (agent: string, tools: string[]) => Promise<void>;
    build: Record<string, unknown>;
  }) => Promise<void>,
) {
  const revision = process.env.ANIMA_PILOT_REVISION ?? '';
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.equal(
    process.platform,
    'win32',
    'Only the Windows native install is covered',
  );
  const source = resolve(
    process.env.ANIMA_PILOT_BINARY ?? '../../target/cargo/release/anima.exe',
  );
  const dist = resolve(process.env.ANIMA_PILOT_DIST ?? '../web/dist');
  const root = await mkdtemp(join(tmpdir(), 'anima-pilot-'));
  const exe = join(root, 'anima.exe');
  const home = join(root, 'owner');
  const profile = join(home, '.animaos-swarm');
  const workspace = join(home, 'anima-workspace');
  const env = {
    SystemRoot: process.env.SystemRoot,
    PATH: process.env.PATH,
    TEMP: root,
    TMP: root,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: join(home, 'Local'),
    APPDATA: join(home, 'Roaming'),
    ANIMA_HOME: home,
    ANIMA_NO_TRAY: '1',
    ANIMA_NO_DIALOG: '1',
    ANIMA_NO_OPEN: '1',
    ANIMAOS_RS_KEYCHAIN_NAMESPACE: 'pilot-' + randomBytes(8).toString('hex'),
    ANIMAOS_RS_MEMORY_EMBEDDINGS: 'off',
    ...(provider.id === 'anthropic'
      ? {
          ANTHROPIC_API_KEY: provider.key,
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + provider.port,
        }
      : {
          OPENAI_API_KEY: provider.key,
          OPENAI_BASE_URL: 'http://127.0.0.1:' + provider.port + '/v1',
        }),
  };
  const invoke = (...args: string[]) =>
    spawnSync(exe, args, {
      cwd: root,
      env,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 30_000,
    });
  let started = false;
  try {
    await copyFile(source, exe, constants.COPYFILE_EXCL);
    await mkdir(profile, { recursive: true, mode: 0o700 });
    const binary = digest(await readFile(exe));
    assert.equal(binary, digest(await readFile(source)));
    const info = invoke('build-info');
    assert.equal(info.status, 0, 'Could not read the installed build identity');
    const { version, nativeInstall, bundledUi } = JSON.parse(info.stdout);
    assert.ok(nativeInstall === true && bundledUi === true && version);
    const [port, control] = await ports();
    const origin = 'http://127.0.0.1:' + port;
    await writeFile(
      join(profile, 'config.toml'),
      [
        'port = ' + port,
        'control_port = ' + control,
        'autostart = false',
        '[updates]',
        'check = false',
        '',
      ].join('\n'),
      { flag: 'wx' },
    );
    started = true;
    assert.equal(invoke().status, 0, 'First launch failed');
    assert.equal(invoke('status').status, 0, 'Supervisor not running');
    const token = (await readFile(join(profile, 'admin-token'), 'utf8')).trim();
    assert.ok(token.length > 0);
    async function read<T>(path: string): Promise<T> {
      const url = new URL(path, origin);
      assert.equal(url.origin, origin);
      const response = await fetch(url, {
        headers: { authorization: 'Bearer ' + token },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      assert.ok(response.ok, 'Owner read failed with HTTP ' + response.status);
      return response.json() as Promise<T>;
    }
    const { runtime } = await read<{ runtime: { buildRevision: string } }>(
      '/api/capabilities',
    );
    assert.equal(runtime.buildRevision, revision);
    const index = await readFile(join(dist, 'index.html'), 'utf8');
    const entry = index.match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1];
    assert.ok(entry);
    const assets: Record<string, string> = {};
    for (const path of ['/', entry]) {
      const response = await fetch(origin + path, {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      assert.ok(response.ok);
      assets[path] = digest(Buffer.from(await response.arrayBuffer()));
      assert.equal(
        assets[path],
        digest(await readFile(join(dist, path === '/' ? 'index.html' : path))),
      );
    }
    await run({
      origin,
      launch: consoleLaunchUrl(origin, token),
      workspace,
      read,
      async setTools(agent, tools) {
        const response = await fetch(
          origin + '/api/agents/' + encodeURIComponent(agent),
          {
            method: 'PATCH',
            headers: {
              authorization: 'Bearer ' + token,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ permissionMode: 'custom', tools }),
            redirect: 'error',
            signal: AbortSignal.timeout(5000),
          },
        );
        assert.ok(
          response.ok,
          'Comparison grants failed with HTTP ' + response.status,
        );
      },
      build: {
        binary,
        revision,
        version,
        nativeInstall,
        bundledUi,
        assets,
        platform: process.platform,
        arch: process.arch,
      },
    });
  } finally {
    if (started) {
      const status = () => invoke('status').status;
      if (status() !== 3) {
        assert.equal(
          invoke('quit', '--now').status,
          0,
          'Private supervisor failed to quit',
        );
        await expect.poll(status, { timeout: 15_000 }).toBe(3);
      }
    }
    await rm(root, { recursive: true, maxRetries: 6, retryDelay: 250 });
  }
}
