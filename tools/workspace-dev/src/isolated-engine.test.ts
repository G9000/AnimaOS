import { test, expect } from 'vitest';
import {
  mkdtemp,
  readFile,
  readdir,
  writeFile,
  rm,
  mkdir,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  prepareIsolatedEngine,
  readIsolatedEngine,
  isolatedEnvironment,
} from './isolated-engine.js';
test('isolated launcher copies only provider/model into new fixture and preserves material on reopen', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'anima-startup-test-'));
  try {
    const source = join(parent, 'source');
    await mkdir(source);
    const file = join(source, 'control-plane.json');
    await writeFile(
      file,
      JSON.stringify({
        agents: [
          {
            state: {
              config: {
                name: 'Anima',
                provider: 'chatgpt',
                model: 'selected-model',
                system: 'PRIVATE',
                bio: 'PRIVATE',
                knowledge: ['PRIVATE'],
              },
              messages: ['PRIVATE'],
            },
          },
        ],
        connectors: ['PRIVATE'],
        jobs: ['PRIVATE'],
      }),
    );
    const root = join(parent, 'fixture');
    const result = await prepareIsolatedEngine(
      root.split(String.fromCharCode(92)).join('/'),
      file,
      source,
      undefined,
      'installed',
    );
    expect(result.ports).toEqual({ daemon: 29341 });
    expect((await readdir(root)).sort()).toEqual([
      'authority',
      'daemon',
      'isolated-engine.json',
      'runtime',
    ]);
    expect((await readdir(join(root, 'authority'))).sort()).toEqual([
      'daemon.admin-token',
      'daemon.key',
      'daemon.owner',
    ]);
    expect(await readIsolatedEngine(root)).toEqual(result);
    const durable = JSON.parse(
      await readFile(join(root, 'daemon/durable.json'), 'utf8'),
    );
    expect(durable.storage).toEqual({
      execution: join(root, 'daemon/execution.sqlite'),
      memory: join(root, 'daemon/canonical-memory.sqlite'),
      owner: join(root, 'authority/daemon.owner'),
      key: join(root, 'authority/daemon.key'),
    });
    const control = JSON.parse(
      await readFile(join(root, 'daemon/control-plane.json'), 'utf8'),
    );
    expect(control.version).toBe(30);
    expect(control.agents).toHaveLength(1);
    expect(control.agents[0].state.config.tools).toBeNull();
    expect(control.agents[0].state.config.model).toBe('selected-model');
    expect(JSON.stringify(control)).not.toContain('PRIVATE');
    expect(control.connectors).toEqual([]);
    expect(control.jobs).toEqual([]);
    expect(control.agents[0].state.id).toBe(result.agentId);
    const key = await readFile(join(root, 'authority/daemon.key'));
    expect(key.length).toBe(32);
    const admin = await readFile(
      join(root, 'authority/daemon.admin-token'),
      'utf8',
    );
    expect(admin).toMatch(/^[a-f0-9]{64}$/);
    await expect(prepareIsolatedEngine(root, file, source)).rejects.toThrow(
      /EEXIST/,
    );
    expect(await readFile(join(root, 'authority/daemon.key'))).toEqual(key);
    expect(await readFile(file, 'utf8')).toContain('PRIVATE');
    const env = isolatedEnvironment(result, {
      ANIMAOS_RS_PORT: '8080',
      ANIMAOS_RS_MEMORY_FILE: 'real-memory',
      ANIMA_HOME: 'real-home',
      DATABASE_URL: 'real-database',
      PATH: 'fixture-path',
      OPENAI_API_KEY: 'synthetic',
    });
    expect(env.ANIMAOS_RS_PORT).toBe('29341');
    expect(env.ANIMAOS_RS_MEMORY_FILE).toBeUndefined();
    expect(env.ANIMA_HOME).toBe(root);
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.ANIMA_LOCAL_ADMIN_TOKEN_FILE).toBe(
      join(root, 'authority/daemon.admin-token'),
    );
    expect(env.ANIMA_LOCAL_ADMIN_TOKEN).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBe('synthetic');
    expect(env.ANIMAOS_RS_KEYCHAIN_NAMESPACE).toBe('installed');
    expect(env.ANIMAOS_RS_MEMORY_EMBEDDINGS).toBe('off');
    const manifest = join(root, 'isolated-engine.json');
    const legacy = JSON.stringify({
      ...result,
      ports: { daemon: 29341, extra: 29344 },
    });
    await writeFile(manifest, legacy);
    expect(await readIsolatedEngine(root)).toEqual(result);
    expect(await readFile(manifest, 'utf8')).toBe(legacy);
  } finally {
    await rm(parent, {
      recursive: true,
      force: true,
    });
  }
});
test('isolated launcher refuses roots within source profile and reserved ports', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'anima-startup-test-'));
  try {
    const file = join(parent, 'control.json');
    await writeFile(
      file,
      JSON.stringify({
        agents: [
          {
            state: {
              config: {
                name: 'Anima',
                provider: 'chatgpt',
                model: 'fixture',
              },
            },
          },
        ],
      }),
    );
    await expect(
      prepareIsolatedEngine(join(parent, 'nested'), file, parent),
    ).rejects.toThrow(/fixture root must be separate/);
    for (const daemon of [8080, 0, 1023, 65536, 1234.5]) {
      await expect(
        prepareIsolatedEngine(
          join(parent, 'fixture'),
          file,
          join(parent, 'profile'),
          { daemon },
        ),
      ).rejects.toThrow(/isolated daemon port/);
    }
  } finally {
    await rm(parent, {
      recursive: true,
      force: true,
    });
  }
});
