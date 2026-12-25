import { randomBytes } from 'node:crypto';
import { createServer, request } from 'node:http';
import { close, digest, listen } from '../install';
import type { LocalModel } from './local';

type Inference = {
  model: string;
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
  temperature?: number;
  max_tokens?: number;
};

function describe(body: Inference, bytes: number) {
  const system = body.messages
    .filter((x) => x.role === 'system')
    .map((x) => x.content);
  return {
    bytes,
    instructions: digest(JSON.stringify(system)),
    tools: (body.tools ?? []).map((t) => t.function.name),
    temperature: body.temperature,
    tokenLimit: body.max_tokens,
  };
}

// Observe request metadata only. Keep the body, stream and choice of tools unchanged.
export async function observe(local: LocalModel['provider'], marker: string) {
  const requests: ReturnType<typeof describe>[] = [];
  const violations: string[] = [];
  const key = randomBytes(32).toString('hex');
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + key) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    try {
      let body = '';
      req.setEncoding('utf8');
      for await (const part of req) {
        body += part;
        if (body.length > 4_000_000) throw new Error('Oversized request');
      }
      const parsed = JSON.parse(body) as Inference;
      if (parsed.model !== local.model) throw new Error('Unexpected model');
      if (JSON.stringify(parsed).includes(marker)) {
        violations.push('withheld marker');
        res.writeHead(403).end();
        return;
      }
      const bytes = Buffer.byteLength(body);
      requests.push(describe(parsed, bytes));
      const forward = request(
        {
          hostname: '127.0.0.1',
          port: local.port,
          method: 'POST',
          path: '/v1/chat/completions',
          headers: {
            authorization: 'Bearer ' + local.key,
            'content-type': 'application/json',
            'content-length': bytes,
          },
        },
        (upstream) => {
          res.writeHead(upstream.statusCode ?? 502, {
            'content-type':
              upstream.headers['content-type'] ?? 'application/octet-stream',
          });
          upstream.on('error', () => res.destroy());
          upstream.pipe(res);
        },
      );
      res.on('close', () => forward.destroy());
      forward.on('error', () => res.destroy());
      forward.end(body);
    } catch {
      violations.push('invalid model request');
      res.writeHead(400).end();
    }
  });
  const port = await listen(server);
  return {
    provider: { ...local, port, key },
    requests,
    violations,
    stop: () => close(server),
  };
}
