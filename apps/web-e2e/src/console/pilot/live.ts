// Explicit, one-shot paid check. Only this relay holds the environment key.
// Buffer each response so disallowed tools never reach the installed daemon.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isAbsolute } from 'node:path';
import { setupReply, type Call } from './actor';
import { close, digest, listen } from './install';
import type { Turn } from './provider';

export const HAIKU = 'claude-haiku-4-5-20251001';
export const CAP = 310_000; // micro-USD, standard pricing without caching
export const allowedTools = [
  'search_tools',
  'describe_tool',
  'read_file',
  'write_file',
  'calculate',
] as const;
export type Sampling = { maxTokens: number; temperature: number | null };

export function reserve(
  remaining: number,
  maxTokens: number,
  measured?: { tokens: number; bytes: number },
) {
  assert.ok(Number.isSafeInteger(maxTokens) && maxTokens > 0);
  const input = measured
    ? Math.min(
        200_000,
        Math.max(count(measured.bytes), 2 * count(measured.tokens)) + 8192,
      )
    : 200_000;
  const maximum = input + maxTokens * 5;
  assert.ok(maximum <= remaining, 'Insufficient headroom for another request');
  return maximum;
}

function count(value: number) {
  assert.ok(Number.isSafeInteger(value) && value >= 0);
  return value;
}

export function decode(stream: string) {
  const events = stream
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice(5)));
  const start = events.filter((e) => e.type === 'message_start');
  const end = events.filter((e) => e.type === 'message_delta');
  assert.ok(
    start.length === 1 &&
      end.length === 1 &&
      events.at(-1)?.type === 'message_stop',
  );
  const { model, usage } = start[0].message;
  assert.equal(model, HAIKU);
  assert.ok(
    !usage.cache_creation_input_tokens && !usage.cache_read_input_tokens,
  );
  const input = count(usage.input_tokens);
  const output = count(end[0].usage.output_tokens);
  const calls = events
    .filter(
      (e) =>
        e.type === 'content_block_start' && e.content_block.type === 'tool_use',
    )
    .map(({ index, content_block: block }) => {
      const json = events
        .filter(
          (e) => e.index === index && e.delta?.type === 'input_json_delta',
        )
        .map((e) => e.delta.partial_json)
        .join('');
      return {
        id: block.id as string,
        name: block.name as Call['name'],
        args: json ? JSON.parse(json) : block.input,
      };
    });
  return { model, input, output, micros: input + 5 * output, calls };
}

export function checkCalls(
  turn: Turn,
  calls: ReturnType<typeof decode>['calls'],
) {
  for (const { id, name, args } of calls) {
    assert.ok(typeof id === 'string' && id && !turn.calls.has(id));
    assert.ok(allowedTools.some((tool) => tool === name));
    if (name === 'read_file') assert.ok(turn.readable.includes(args.file_path));
    if (name === 'write_file') {
      assert.ok(turn.writable.includes(args.file_path));
      assert.ok(
        ![...turn.calls.values()].some(
          (c) => c.name === name && c.args.file_path === args.file_path,
        ),
      );
    }
    turn.calls.set(id, { name, args });
  }
}

/** A free local answer for setup's own requests. */
function localReply(text: string) {
  return [
    {
      type: 'message_start',
      message: {
        id: 'msg_setup',
        type: 'message',
        role: 'assistant',
        model: HAIKU,
        content: [],
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: 0 },
    },
    { type: 'message_stop' },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');
}

// Carry forward only a fully settled, closed ledger. Never refund an interrupted call.
export function balance(previous: string) {
  const rows = previous
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const first = rows.shift();
  const last = rows.pop();
  assert.ok(first.model === HAIKU && count(first.capMicros) <= CAP);
  assert.ok(last?.finished === true && rows.length % 2 === 0);
  assert.deepEqual(last.failures ?? [], []);
  let remaining = first.capMicros;
  for (let i = 0; i < rows.length; i += 2) {
    const start = rows[i],
      finish = rows[i + 1];
    assert.ok(start.attempt === i / 2 + 1 && start.attempt === finish.attempt);
    assert.ok(
      finish.model === HAIKU && count(start.reservedMicros) <= remaining,
    );
    assert.equal(
      count(finish.micros),
      count(finish.input) + 5 * count(finish.output),
    );
    assert.ok(finish.micros <= start.reservedMicros);
    remaining -= finish.micros;
    assert.equal(finish.remaining, remaining);
  }
  assert.equal(last.remaining, remaining);
  return remaining;
}

export async function startLiveProvider(ledger: string) {
  assert.equal(process.env.ANIMA_PILOT_BILL, 'haiku-0.31');
  assert.ok(isAbsolute(ledger));
  const credential = process.env.ANTHROPIC_API_KEY ?? '';
  assert.ok(credential.trim());
  assert.ok(
    !process.env.ANTHROPIC_BASE_URL ||
      process.env.ANTHROPIC_BASE_URL === 'https://api.anthropic.com',
  );
  const previous = process.env.ANIMA_PILOT_PREVIOUS;
  const prior = previous ? readFileSync(previous, 'utf8') : undefined;
  const capMicros = prior === undefined ? CAP : balance(prior);
  let remaining = capMicros;
  writeFileSync(
    ledger,
    JSON.stringify({
      capMicros,
      model: HAIKU,
      previous: prior === undefined ? undefined : digest(prior),
    }) + '\n',
    { flag: 'wx', mode: 0o600 },
  );
  const record = (row: object) =>
    appendFileSync(ledger, JSON.stringify(row) + '\n');
  const state = {
    turn: undefined as Turn | undefined,
    failures: [] as string[],
    titles: 0,
  };
  const key = randomBytes(32).toString('hex');
  let sequence = 0;
  let pending = Promise.resolve();
  let sampling: Sampling | undefined;

  const server = createServer((req, res) => {
    const turn = state.turn;
    pending = pending.then(async () => {
      let stage = 'preflight';
      try {
        assert.ok(
          !state.failures.length &&
            req.method === 'POST' &&
            req.url === '/v1/messages',
        );
        assert.ok(req.headers['x-api-key'] === key);
        let raw = '';
        req.setEncoding('utf8');
        for await (const chunk of req) {
          raw += chunk;
          assert.ok(raw.length <= 256_000);
        }
        const body = JSON.parse(raw);
        const setup = setupReply(body.system);
        if (setup) {
          res
            .writeHead(200, { 'Content-Type': 'text/event-stream' })
            .end(localReply(setup));
          return;
        }
        assert.ok(turn);
        assert.ok(
          !/[a-z]:\\+Users\\+/i.test(raw),
          'Unexpected local owner path',
        );
        assert.ok(body.model === HAIKU && body.stream === true);
        assert.ok(
          Object.keys(body).every((k) =>
            [
              'model',
              'messages',
              'system',
              'max_tokens',
              'stream',
              'temperature',
              'tools',
            ].includes(k),
          ),
        );
        assert.ok((body.tools ?? []).every((t: { type?: string }) => !t.type));
        assert.ok(
          !raw.includes('"cache_control":') &&
            !raw.includes(key) &&
            !raw.includes(credential),
        );
        const title = body.system.startsWith('You name conversations.');
        const review = body.system.startsWith(
          'Review this server-selected evidence',
        );
        assert.ok(
          review || raw.includes(JSON.stringify(turn.prompt).slice(1, -1)),
        );
        if (title) state.titles++;
        else if (!review) {
          const settings = {
            maxTokens: body.max_tokens,
            temperature: body.temperature ?? null,
          };
          sampling ??= settings;
          assert.deepEqual(
            settings,
            sampling,
            'Sampling settings changed before dispatch',
          );
          turn.requests++;
        }
        const post = (
          path: 'messages' | 'messages/count_tokens',
          data: string,
        ) =>
          fetch('https://api.anthropic.com/v1/' + path, {
            method: 'POST',
            body: data,
            redirect: 'error',
            signal: AbortSignal.timeout(40_000),
            headers: {
              'content-type': 'application/json',
              'x-api-key': credential,
              'anthropic-version': '2023-06-01',
            },
          });
        let measured;
        if (200_000 + body.max_tokens * 5 > remaining) {
          stage = 'token preflight';
          const { model, system, messages, tools } = body;
          const counted = await post(
            'messages/count_tokens',
            JSON.stringify({ model, system, messages, tools }),
          );
          assert.ok(counted.ok);
          measured = {
            tokens: count((await counted.json()).input_tokens),
            bytes: Buffer.byteLength(raw),
          };
        }
        stage = 'budget';
        const maximum = reserve(remaining, body.max_tokens, measured);
        remaining -= maximum;
        const attempt = ++sequence;
        const toolBytes = Buffer.byteLength(JSON.stringify(body.tools ?? []));
        const systemBytes = Buffer.byteLength(body.system);
        record({
          attempt,
          title,
          review,
          promptDigest: digest(turn.prompt),
          measured,
          toolBytes,
          systemBytes,
          maxTokens: body.max_tokens,
          temperature: body.temperature ?? null,
          reservedMicros: maximum,
          at: new Date().toISOString(),
        });
        stage = 'transport';
        const upstream = await post('messages', raw);
        stage = 'HTTP ' + upstream.status;
        assert.ok(
          upstream.ok &&
            upstream.headers
              .get('content-type')
              ?.startsWith('text/event-stream'),
        );
        stage = 'usage';
        const stream = await upstream.text();
        const { calls, ...usage } = decode(stream);
        assert.ok(usage.micros <= maximum);
        remaining += maximum - usage.micros;
        if (!title && !review) {
          turn.costMicros += usage.micros;
          turn.inputTokens += usage.input;
          turn.outputTokens += usage.output;
        }
        record({ attempt, ...usage, remaining });
        stage = 'permission or duplicate tool';
        assert.ok(!(title || review) || !calls.length);
        checkCalls(turn, calls);
        if (!title && !review) turn.phase = calls.at(-1)?.name ?? 'reply';
        res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(stream);
      } catch {
        state.failures.push(stage);
        res.writeHead(422).end();
      }
    });
  });
  const port = await listen(server);
  return {
    key,
    port,
    state,
    model: HAIKU,
    id: 'anthropic' as const,
    capMicros,
    matchSampling(settings: Sampling) {
      assert.equal(sequence, 0);
      sampling = settings;
    },
    async stop() {
      await close(server);
      await pending;
      record({ finished: true, remaining, failures: state.failures });
    },
  };
}
