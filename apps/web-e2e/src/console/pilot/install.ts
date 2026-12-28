import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { ApprovalPolicy } from '@animaos/sdk';
import { expect } from '@playwright/test';
import { consoleLaunchUrl } from '../../../../../tools/workspace-dev/src/owner-console';

function windowsTool(name: string, args: string[]) {
  const system = process.env.SystemRoot;
  assert.ok(system);
  return spawnSync(join(system, 'System32', name + '.exe'), args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
}

export function secureTemporaryRoot(root: string) {
  const owner = windowsTool('whoami', ['/user', '/fo', 'csv', '/nh']);
  assert.equal(owner.status, 0, 'Cannot identify the pilot owner');
  const sid = owner.stdout.match(/,"(S-1-(?:\d+-)+\d+)"\s*$/i)?.[1];
  assert.ok(sid, 'Cannot identify the pilot owner');
  // Only change the new, empty directory. TEMP can grant other users write access.
  const acl = windowsTool('icacls', [
    root,
    '/inheritance:r',
    '/grant:r',
    '*' + sid + ':(OI)(CI)F',
    '*S-1-5-18:(OI)(CI)F',
  ]);
  assert.equal(acl.status, 0, 'Cannot secure the pilot directory');
}

function backupProfile(home: string, backup: string) {
  // The daemon requires protected ACLs on private subdirectories after restore.
  const copy = windowsTool('robocopy', [
    home,
    backup,
    '/E',
    '/COPY:DATS',
    '/DCOPY:DAT',
    '/XJ',
    '/R:0',
    '/W:0',
    '/NFL',
    '/NDL',
  ]);
  assert.equal(copy.status, 1, 'Expected a new, complete profile backup');
}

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

const agentPath = (agent: string) => '/api/agents/' + encodeURIComponent(agent);

export type Installation = {
  workspace: string;
  origin: string;
  launch: string;
  read: <T>(path: string) => Promise<T>;
  create: <T>(path: string, body: unknown) => Promise<T>;
  selectOperate: (agent: string) => Promise<void>;
  decide: (
    id: string,
    revision: number,
    decision: 'allow_once' | 'allow_run' | 'deny',
  ) => Promise<void>;
  setTools: (
    agent: string,
    tools: string[],
    policy?: ApprovalPolicy,
  ) => Promise<void>;
  build: Record<string, unknown>;
};
type Check = (app: Installation) => Promise<void>;
type Upgrade = {
  revision: string;
  source: string;
  dist: string;
  check: Check;
  checkRestored: Check;
};

type Portable = { portableSha256: string };

export function portablePilot(env: NodeJS.ProcessEnv): Portable | undefined {
  const hash = env.ANIMA_PILOT_PORTABLE_SHA256;
  if (hash === undefined) return;
  assert.match(
    hash,
    /^[a-f0-9]{64}$/i,
    'Expected the extracted executable digest',
  );
  assert.ok(
    isAbsolute(env.ANIMA_PILOT_BINARY ?? ''),
    'Select the extracted executable',
  );
  assert.ok(
    !env.ANIMA_PILOT_BILL &&
      !env.ANIMA_PILOT_DISCOVERY &&
      !env.ANIMA_PILOT_UPGRADE_BINARY &&
      !env.ANIMA_PILOT_UPGRADE_DIST &&
      !env.ANIMA_PILOT_UPGRADE_REVISION,
    'Portable checks require a fresh offline pilot',
  );
  return { portableSha256: hash.toLowerCase() };
}

export async function withInstallation(
  provider: { port: number; key: string; id: string },
  run: Check,
  variant?: Upgrade | Portable,
  browserConfig?: string,
) {
  const previous = variant && 'source' in variant ? variant : undefined;
  const portable = variant && 'portableSha256' in variant ? variant : undefined;
  const revision = process.env.ANIMA_PILOT_REVISION ?? '';
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.equal(
    process.platform,
    'win32',
    'Only the Windows packages are covered',
  );
  const source = resolve(
    process.env.ANIMA_PILOT_BINARY ?? '../../target/cargo/release/anima.exe',
  );
  const dist = resolve(process.env.ANIMA_PILOT_DIST ?? '../web/dist');
  if (previous) {
    assert.equal(provider.id, 'openai', 'Upgrade trials are offline only');
    assert.match(previous.revision, /^[a-f0-9]{40}$/);
    assert.notEqual(previous.revision, revision);
  }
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
    ...(browserConfig ? { ANIMAOS_RS_BROWSER_CONFIG_FILE: browserConfig } : {}),
    ...(provider.id === 'openai'
      ? {
          HTTP_PROXY: 'http://127.0.0.1:9',
          HTTPS_PROXY: 'http://127.0.0.1:9',
          NO_PROXY: '127.0.0.1,localhost,::1',
        }
      : {}),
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
      stdio: args.length === 0 ? 'ignore' : 'pipe',
      windowsHide: true,
      encoding: 'utf8',
      timeout: 30_000,
    });
  let shutdownUncertain = false;
  try {
    secureTemporaryRoot(root);
    await mkdir(profile, { recursive: true, mode: 0o700 });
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
    const candidate = { revision, source, dist, check: run };
    const backup = join(root, 'before-upgrade');
    const stages = previous
      ? [previous, candidate, { ...previous, check: previous.checkRestored }]
      : [candidate];
    for (const stage of stages) {
      await copyFile(stage.source, exe, constants.COPYFILE_EXCL);
      const binary = digest(await readFile(exe));
      assert.equal(binary, digest(await readFile(stage.source)));
      if (portable) assert.equal(binary, portable.portableSha256);
      const info = invoke('build-info');
      assert.equal(
        info.status,
        0,
        'Could not read the installed build identity',
      );
      const { version, nativeInstall, bundledUi, portableBuild } = JSON.parse(
        info.stdout,
      );
      assert.ok(bundledUi === true && version);
      assert.equal(nativeInstall, !portable);
      if (portable) {
        assert.equal(portableBuild, `ANIMAOS-PORTABLE-BUNDLED-UI[${version}]`);
      }
      shutdownUncertain = true;
      try {
        const launch = invoke();
        assert.ifError(launch.error);
        assert.equal(launch.status, 0, 'First launch failed');
        assert.equal(invoke('status').status, 0, 'Supervisor not running');
        const token = (
          await readFile(join(profile, 'admin-token'), 'utf8')
        ).trim();
        assert.ok(token.length > 0);
        async function read<T>(path: string): Promise<T> {
          const url = new URL(path, origin);
          assert.equal(url.origin, origin);
          const response = await fetch(url, {
            headers: { authorization: 'Bearer ' + token },
            redirect: 'error',
            signal: AbortSignal.timeout(5000),
          });
          assert.ok(
            response.ok,
            'Owner read failed with HTTP ' + response.status,
          );
          return response.json() as Promise<T>;
        }
        const { runtime } = await read<{ runtime: { buildRevision: string } }>(
          '/api/capabilities',
        );
        assert.equal(runtime.buildRevision, stage.revision);
        const index = await readFile(join(stage.dist, 'index.html'), 'utf8');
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
            digest(
              await readFile(
                join(stage.dist, path === '/' ? 'index.html' : path),
              ),
            ),
          );
        }
        const save = async (
          path: string,
          method: 'PATCH' | 'PUT' | 'POST',
          body: unknown,
        ) => {
          const url = new URL(path, origin);
          assert.equal(url.origin, origin);
          const response = await fetch(url, {
            method,
            headers: {
              authorization: 'Bearer ' + token,
              'content-type': 'application/json',
            },
            body: JSON.stringify(body),
            redirect: 'error',
            signal: AbortSignal.timeout(5000),
          });
          assert.ok(
            response.ok,
            'Pilot permissions failed with HTTP ' + response.status,
          );
          return response;
        };
        await stage.check({
          origin,
          launch: consoleLaunchUrl(origin, token),
          workspace,
          read,
          create: async <T>(path: string, body: unknown) =>
            (await save(path, 'POST', body)).json() as Promise<T>,
          async selectOperate(agent) {
            await save(agentPath(agent), 'PATCH', {
              permissionMode: 'operate',
            });
          },
          async decide(id, cardRevision, decision) {
            await save(
              '/api/approvals/' + encodeURIComponent(id) + '/decision',
              'POST',
              { revision: cardRevision, decision },
            );
          },
          async setTools(agent, tools, policy) {
            await save(agentPath(agent), 'PATCH', {
              permissionMode: 'custom',
              tools,
            });
            if (policy)
              await save(agentPath(agent) + '/approval-policy', 'PUT', policy);
          },
          build: {
            binary,
            revision: stage.revision,
            version,
            nativeInstall,
            bundledUi,
            assets,
            platform: process.platform,
            arch: process.arch,
          },
        });
      } finally {
        const status = () => invoke('status').status;
        if (status() !== 3) {
          assert.equal(
            invoke('quit', '--now').status,
            0,
            'Private supervisor failed to quit',
          );
          await expect.poll(status, { timeout: 15_000 }).toBe(3);
        }
        shutdownUncertain = false;
      }
      if (stage === stages.at(-1)) break;
      await rm(exe, { maxRetries: 6, retryDelay: 250 });
      // Only copy a stopped profile. Keep the upgraded state separate during restore.
      if (stage === previous) {
        backupProfile(home, backup);
      } else {
        await rename(home, join(root, 'upgraded'));
        await rename(backup, home);
      }
    }
  } finally {
    if (!shutdownUncertain)
      await rm(root, { recursive: true, maxRetries: 6, retryDelay: 250 });
  }
}
