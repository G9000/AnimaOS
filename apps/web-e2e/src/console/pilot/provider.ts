import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { decide, setupReply, type Call, type Request } from './actor';
import { close, listen } from './install';

export const MODEL = 'pilot-scripted-control';
export class Turn {
  calls = new Map<string, Call>();
  phase = 'waiting for request';
  requests = 0;
  requestBytes: number[] = [];
  firstToolSet?: {
    count: number;
    bytes: number;
    discovery: boolean;
    fileAndCalculationBytes: number;
  };
  paused = false;
  costMicros = 0;
  inputTokens = 0;
  outputTokens = 0;
  release = () => {};

  constructor(
    readonly prompt: string,
    readonly pauseBeforeWrite: boolean,
    readonly readable: string[],
    readonly writable: string[],
    readonly unselected = false,
  ) {}

  async respond({ messages, tools }: Request, bytes: number) {
    this.requestBytes.push(bytes);
    this.phase = 'owner prompt';
    const i = messages.map((m) => m.role).lastIndexOf('user');
    if (i < 0 || messages[i].content !== this.prompt || ++this.requests > 12)
      throw new Error('Unexpected turn');
    if (tools && this.requests === 1) {
      const names = new Set(tools.map((t) => t.function.name));
      const files = tools.filter((t) =>
        ['read_file', 'write_file', 'calculate'].includes(t.function.name),
      );
      this.firstToolSet = {
        count: tools.length,
        bytes: Buffer.byteLength(JSON.stringify(tools)),
        discovery: names.has('search_tools') && names.has('describe_tool'),
        fileAndCalculationBytes: Buffer.byteLength(JSON.stringify(files)),
      };
    }
    this.phase = 'tool results';
    const results = messages
      .slice(i + 1)
      .filter((m) => m.role === 'tool')
      .map((m) => {
        const call = this.calls.get(m.tool_call_id ?? '');
        if (!call) throw new Error('Unmatched tool result');
        return { name: call.name, content: m.content };
      });
    this.phase = 'after ' + (results.at(-1)?.name ?? 'request');
    const response = decide(this.prompt, tools, results, this.unselected);
    if (typeof response === 'string') {
      this.phase = 'reply';
      return { content: response };
    }
    if (this.pauseBeforeWrite && response[0].name === 'write_file') {
      this.phase = 'before write';
      this.paused = true;
      await new Promise<void>((resume) => {
        this.release = resume;
      });
    }
    this.phase = response[0].name;
    return {
      tool_calls: response.map((call, index) => {
        const id = 'call_' + randomBytes(10).toString('hex');
        this.calls.set(id, call);
        return {
          index,
          id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        };
      }),
    };
  }
}

export async function startProvider() {
  const key = randomBytes(32).toString('hex');
  const state = {
    turn: undefined as Turn | undefined,
    failures: [] as string[],
    titles: 0,
  };
  const server = createServer(async (req, res) => {
    const turn = state.turn;
    try {
      if (
        req.method !== 'POST' ||
        req.url !== '/v1/chat/completions' ||
        req.headers.authorization !== 'Bearer ' + key
      )
        throw new Error('Unexpected provider request');
      let text = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        text += chunk;
        if (text.length > 256_000)
          throw new Error('Oversized provider request');
      }
      const request = JSON.parse(text) as Request;
      if (!request.stream || request.model !== MODEL)
        throw new Error('Unexpected model');
      const first = request.messages[0];
      const setup = setupReply(
        request.messages
          .filter((message) => message.role === 'system')
          .map((message) => message.content)
          .join('\n'),
      );
      if (!setup && !turn) throw new Error('Unexpected turn');
      const title =
        first.role === 'system' &&
        first.content.startsWith('You name conversations.');
      if (title) state.titles++;
      const review =
        first.role === 'system' &&
        first.content.startsWith('Review this server-selected evidence');
      const delta = setup
        ? { content: setup }
        : title
          ? { content: 'Everyday tasks' }
          : review
            ? { content: '{"proposals":[]}' }
            : await turn!.respond(request, Buffer.byteLength(text));
      const finish_reason = 'tool_calls' in delta ? 'tool_calls' : 'stop';
      const frame = JSON.stringify({
        choices: [{ index: 0, delta, finish_reason }],
      });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + frame + '\n\ndata: [DONE]\n\n');
    } catch {
      state.failures.push(turn?.phase ?? 'unexpected request');
      res.writeHead(422).end();
    }
  });
  const port = await listen(server);
  return {
    key,
    port,
    state,
    id: 'openai' as const,
    model: MODEL,
    async stop() {
      state.turn?.release();
      await close(server);
    },
  };
}
