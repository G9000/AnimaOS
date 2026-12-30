import { describe, expect, it } from 'vitest';
import { createDaemonClient } from './index.js';
import type { AgentTasks } from './agents.js';

function transport(payload: unknown) {
  const requests: { url: string; init?: RequestInit }[] = [];
  const client = createDaemonClient({
    baseUrl: '',
    fetch: async (url, init) => {
      requests.push({ url: String(url), init });
      return Response.json(payload);
    },
  });
  return { agents: client.agents, requests };
}

describe('agent transport', () => {
  it('previews, confirms and resumes agent lifecycle operations using the same encoded ID', async () => {
    const item = { id: 'agent/a', name: 'Nova', pendingErasure: false };
    const { agents, requests } = transport({ agents: [item] });
    expect(await agents.listArchived()).toEqual([item]);
    await agents.setArchived(item.id, true);
    await agents.setArchived(item.id, false);
    await agents.lifecycle(item.id);
    const reviewed = { resetToken: 'reset-1', personalityRevision: 'rev-1' };
    await agents.reset(item.id, reviewed);
    await agents.remove(item.id);
    expect(
      requests.map(({ url, init }) => [url, init?.method ?? 'GET']),
    ).toEqual([
      ['/api/agents/archived', 'GET'],
      ['/api/agents/agent%2Fa/archive', 'PUT'],
      ['/api/agents/agent%2Fa/archive', 'PUT'],
      ['/api/agents/agent%2Fa/lifecycle', 'GET'],
      ['/api/agents/agent%2Fa/reset', 'POST'],
      ['/api/agents/agent%2Fa', 'DELETE'],
    ]);
    expect(JSON.parse(requests[1].init?.body as string)).toEqual({
      archived: true,
    });
    expect(JSON.parse(requests[2].init?.body as string)).toEqual({
      archived: false,
    });
    expect(JSON.parse(requests[4].init?.body as string)).toEqual(reviewed);
  });

  it('FP03 preserves identity and cancellation and accepts a cleared parent omitted on reload', async () => {
    const saved: AgentTasks = { revision: 'structured-r1', tasks: [
      { id: 'root', content: 'Root work', activeForm: 'Planning work', status: 'completed' },
      { id: 'child', parent: 'root', content: 'Child work', activeForm: 'Checking work', status: 'cancelled' },
    ] };
    expect(await transport(saved).agents.tasks('agent/a')).toEqual(saved);
    const cleared: AgentTasks = { revision: 'structured-r2', tasks: [saved.tasks[0], {
      id: 'child', content: 'Child work', activeForm: 'Checking work', status: 'cancelled',
    }] };
    const { agents, requests } = transport(cleared);
    const patch: AgentTasks = { ...saved, tasks: [saved.tasks[0], { ...saved.tasks[1], parent: null }] };
    expect(await agents.updateTasks('agent/a', patch)).toEqual(cleared);
    expect(JSON.parse(requests[0].init?.body as string)).toEqual(patch);
    expect((await agents.tasks('agent/a')).tasks[1]).not.toHaveProperty('parent');
    const legacy: AgentTasks = { revision: 'legacy-r1', tasks: [{ content: 'Legacy work', activeForm: 'Working', status: 'pending' }] };
    const legacyTransport = transport(legacy);
    await legacyTransport.agents.updateTasks('agent/a', legacy);
    const written = JSON.parse(legacyTransport.requests[0].init?.body as string);
    expect(written.tasks[0]).not.toHaveProperty('id');
    expect(written.tasks[0]).not.toHaveProperty('parent');
  });
  it('includes a stable room ID alongside content without changing legacy runs', async () => {
    const { agents, requests } = transport({});
    const input = { text: 'Hello', metadata: { source: 'direct' } };
    await agents.run('agent/a b', input, { roomId: 'conversation-1' });
    await agents.run('agent/a b', input);
    expect(requests.map(({ url }) => url)).toEqual([
      '/api/agents/agent%2Fa%20b/run',
      '/api/agents/agent%2Fa%20b/run',
    ]);
    expect(requests[0].init?.method).toBe('POST');
    expect(JSON.parse(requests[0].init?.body as string)).toEqual({
      ...input,
      roomId: 'conversation-1',
    });
    expect(JSON.parse(requests[1].init?.body as string)).toEqual(input);
  });

  it('sends one peer request and preserves recipient result nulls', async () => {
    const envelope = {
      agent: { state: { id: 'recipient' }, lastTask: null },
      result: {
        status: 'error',
        data: null,
        error: 'unavailable',
        durationMs: 4,
      },
    };
    const { agents, requests } = transport(envelope);
    expect(
      await agents.sendMessage('sender/a b', 'recipient/a b', 'Review this'),
    ).toEqual(envelope);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('/api/agents/sender%2Fa%20b/messages');
    expect(requests[0].init?.method).toBe('POST');
    expect(JSON.parse(requests[0].init?.body as string)).toEqual({
      toAgentId: 'recipient/a b',
      message: 'Review this',
    });
  });

  it('patches supported config fields including clearing tools and defaults', async () => {
    const snapshot = { state: { id: 'agent/a b' }, lastTask: null };
    const { agents, requests } = transport({ agent: snapshot });
    const patch = {
      name: 'New name',
      model: 'local',
      provider: '',
      system: '',
      tools: [],
    };
    expect(await agents.update('agent/a b', patch)).toEqual(snapshot);
    expect(requests[0].url).toBe('/api/agents/agent%2Fa%20b');
    expect(requests[0].init?.method).toBe('PATCH');
    expect(JSON.parse(requests[0].init?.body as string)).toEqual(patch);
  });

  it('removes an encoded agent and consumes the delete envelope', async () => {
    const { agents, requests } = transport({ deleted: true });
    await expect(agents.remove('agent/a b')).resolves.toBeUndefined();
    expect(requests[0].url).toBe('/api/agents/agent%2Fa%20b');
    expect(requests[0].init?.method).toBe('DELETE');
  });

  it('lists agent summaries without transcripts', async () => {
    const summary = {
      state: { id: 'agent/a b' },
      messageCount: 3,
      eventCount: 1,
      lastTask: null,
    };
    const { agents, requests } = transport({ agents: [summary] });
    expect(await agents.listSummaries()).toEqual([summary]);
    expect(requests[0].url).toBe('/api/agents?view=summary');
  });

  it('forwards an abort signal when listing agent summaries', async () => {
    const { agents, requests } = transport({ agents: [] });
    const signal = new AbortController().signal;

    await agents.listSummaries({ signal });

    expect(requests[0].init?.signal).toBe(signal);
  });
});

it('uploads binary avatars and encodes agent IDs for removal', async () => {
  const { agents, requests } = transport({});
  const image = new Blob(['image bytes'], { type: 'image/png' });
  await agents.setAvatar('agent/a b', image);
  await agents.removeAvatar('agent/a b');
  expect(requests[0].url).toBe('/api/agents/agent%2Fa%20b/avatar');
  expect(requests[0].init?.body).toBe(image);
  expect(requests[0].init?.headers).toMatchObject({
    'content-type': 'image/png',
  });
  expect(requests[1].init?.method).toBe('DELETE');
});

it('preserves task revisions and scopes proactive controls to the selected agent', async () => {
  const { agents, requests } = transport({
    tasks: [],
    revision: 'r1',
    schedules: [],
    schedule: { id: 'daily' },
  });
  const tasks = await agents.tasks('agent/a');
  await agents.updateTasks('agent/a', tasks);
  await agents.schedules('agent/b');
  await agents.createSchedule('agent/b', {
    prompt: 'Check tasks',
    trigger: { type: 'interval', intervalMs: 60000 },
    target: { type: 'workspace' },
    enabled: true,
  });
  await agents.updateSchedule('agent/b', 'schedule/1', { enabled: false });
  await agents.removeSchedule('agent/b', 'schedule/1');
  expect(requests.map((item) => item.url)).toEqual([
    '/api/agents/agent%2Fa/tasks',
    '/api/agents/agent%2Fa/tasks',
    '/api/agents/agent%2Fb/schedules',
    '/api/agents/agent%2Fb/schedules',
    '/api/agents/agent%2Fb/schedules/schedule%2F1',
    '/api/agents/agent%2Fb/schedules/schedule%2F1',
  ]);
  expect(JSON.parse(requests[1].init?.body as string).revision).toBe('r1');
  expect(JSON.parse(requests[4].init?.body as string)).toEqual({
    enabled: false,
  });
});
