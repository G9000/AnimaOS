import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { close, listen, secureTemporaryRoot } from '../install';
import type { Ask } from './site';

const alias = 'local-autonomy';
const localBlob = /[/\\]blobs[/\\]sha256-([a-f0-9]{64})$/i;

export function localSettings(env: NodeJS.ProcessEnv) {
  assert.equal(
    env.ANIMA_AUTONOMY_RUN,
    'offline',
    'Explicit offline opt-in required',
  );
  assert.ok(!env.ANIMA_PILOT_BILL, 'Billing is incompatible with this suite');
  const server = env.ANIMA_AUTONOMY_SERVER ?? '';
  const model = env.ANIMA_AUTONOMY_MODEL ?? '';
  for (const path of [server, model]) {
    assert.ok(
      isAbsolute(path) && !/^[/\\]{2}/.test(path),
      'Expected absolute local paths',
    );
  }
  assert.ok(
    /\.gguf$/i.test(model) || localBlob.test(model),
    'Expected a GGUF file or a local model blob',
  );
  return { server, model };
}

export function serverArguments(
  model: string,
  port: number,
  secretFile: string,
) {
  return [
    '--offline',
    '--no-webui',
    '--no-slots',
    '--no-mmproj',
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '-m',
    model,
    '--alias',
    alias,
    '--api-key-file',
    secretFile,
    '--parallel',
    '1',
    '-c',
    '32768',
    '--jinja',
    '--reasoning',
    'off',
    '--seed',
    '42',
    '--temp',
    '0',
    '--flash-attn',
    'on',
    '--fit',
    'on',
    '--fit-target',
    '2048',
    '--no-warmup',
    '--log-disable',
  ];
}

async function fingerprint(path: string, checkModel = false) {
  const hash = createHash('sha256');
  let header = '';
  for await (const part of createReadStream(path)) {
    if (checkModel && header.length < 4) {
      header += part.subarray(0, 4 - header.length).toString('latin1');
      assert.ok('GGUF'.startsWith(header), 'Expected a GGUF model');
    }
    hash.update(part);
  }
  if (checkModel) assert.equal(header, 'GGUF', 'Expected a GGUF model');
  return hash.digest('hex');
}

export async function modelFingerprint(path: string) {
  const digest = await fingerprint(path, true);
  const expected = localBlob.exec(path)?.[1];
  if (expected)
    assert.equal(
      digest,
      expected.toLowerCase(),
      'Local model blob digest mismatch',
    );
  return digest;
}

export async function withLocalModel(
  run: (model: LocalModel) => Promise<void>,
) {
  const { model, server } = localSettings(process.env);
  const identity = {
    model: await modelFingerprint(model),
    server: await fingerprint(server),
  };
  const root = await mkdtemp(join(tmpdir(), 'anima-inference-'));
  try {
    secureTemporaryRoot(root);
    const key = randomBytes(32).toString('hex');
    const keyFile = join(root, 'key');
    await writeFile(keyFile, key + '\n', { flag: 'wx' });
    const probe = createServer();
    const port = await listen(probe);
    await close(probe);
    const origin = 'http://127.0.0.1:' + port + '/v1';
    const headers = {
      authorization: 'Bearer ' + key,
      'content-type': 'application/json',
    };
    const child = spawn(server, serverArguments(model, port, keyFile), {
      cwd: root,
      windowsHide: true,
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: root,
        TMP: root,
        HF_HUB_OFFLINE: '1',
      },
    });
    const ended = new Promise<void>((ok) => child.once('close', () => ok()));
    let failed = false;
    child.on('error', () => {
      failed = true;
    });
    const running = () =>
      !failed && child.exitCode === null && child.signalCode === null;
    try {
      const end = Date.now() + 120_000;
      for (;;) {
        assert.ok(running(), 'The local inference process exited');
        assert.ok(Date.now() < end, 'Local model did not load');
        const ready = await fetch(origin + '/models', {
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(2000),
        }).catch(() => null);
        if (ready?.ok) {
          const data = (await ready.json()) as { data: { id: string }[] };
          assert.ok(
            data.data.some((item) => item.id === alias),
            'Unexpected local model',
          );
          break;
        }
        await ready?.body?.cancel();
        await wait(300);
      }
      const unauthenticated = await fetch(origin + '/chat/completions', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: alias, messages: [] }),
      });
      await unauthenticated.body?.cancel();
      assert.equal(
        unauthenticated.status,
        401,
        'Local inference must require a key',
      );
      const ask: Ask = async (messages) => {
        assert.ok(running());
        const response = await fetch(origin + '/chat/completions', {
          method: 'POST',
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(45_000),
          body: JSON.stringify({
            model: alias,
            messages,
            temperature: 0,
            max_tokens: 120,
            stream: false,
          }),
        });
        assert.ok(response.ok, 'Peer inference failed');
        const body = (await response.json()) as {
          choices: { message: { content: string } }[];
        };
        const reply = body.choices[0].message.content;
        assert.ok(typeof reply === 'string' && reply.trim());
        return reply.trim();
      };
      await run({
        provider: { port, key, id: 'openai', model: alias },
        ask,
        identity,
      });
      assert.ok(running(), 'Local inference stopped early');
    } finally {
      if (running()) child.kill();
      await ended;
    }
  } finally {
    await rm(root, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
}

export type LocalModel = {
  provider: { port: number; key: string; id: 'openai'; model: string };
  ask: Ask;
  identity: { model: string; server: string };
};
