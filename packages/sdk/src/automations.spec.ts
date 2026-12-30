import { describe, expect, it } from 'vitest';

import {
  createDaemonClient,
  type Automation,
  type AutomationRun,
} from './index.js';

interface ClientRequest {
  url: string;
  init?: RequestInit;
}

function requestData({ url, init }: ClientRequest) {
  return [
    init?.method ?? 'GET',
    url,
    init?.body == null ? undefined : JSON.parse(String(init.body)),
  ];
}

function transport(respond: (url: string, init?: RequestInit) => Response) {
  const requests: ClientRequest[] = [];
  const client = createDaemonClient({
    baseUrl: '',
    fetch: async (url, init) => {
      requests.push({ url: String(url), init });
      return respond(String(url), init);
    },
  });
  return { automations: client.automations, requests };
}

const automation: Automation = {
  id: 'schedule/1',
  agentId: 'agent/a',
  name: 'Stretch',
  prompt: 'Remind me to stretch',
  trigger: { type: 'interval', intervalMs: 1_800_000 },
  activeHours: null,
  enabled: true,
  target: { type: 'workspace' },
  nextDueAtMs: 10,
  lastFiredAtMs: null,
  doneAtMs: null,
  removesAtMs: null,
  lastOutcome: null,
  running: false,
  createdBy: {
    kind: 'agent',
    agentId: 'agent/a',
    sessionId: 'chat:1',
    runId: 'run_1',
    toolCallId: 'call-1',
  },
  preset: null,
  counters: { runs: 0, failures: 0, consecutiveFailures: 0 },
  importIdempotencyKey: null,
  createdAtMs: 1,
  updatedAtMs: 1,
};

const run: AutomationRun = {
  id: 'schedule:schedule/1:5',
  scheduleId: 'schedule/1',
  agentId: 'agent/a',
  firedAtMs: 5,
  finishedAtMs: 9,
  outcome: 'failed',
  runId: 'run_2',
  sessionId: 'schedule:schedule/1',
  errorCode: 'schedule_run_failed',
  manual: true,
};

describe('automations client', () => {
  it('submits an owner event with a stable event id and bounded source payload', async () => {
    const { automations, requests } = transport(() =>
      Response.json({ accepted: 1, duplicate: 0 }),
    );
    expect(
      await automations.emitEvent('agent/a', {
        eventId: 'file-7',
        topic: 'files.changed',
        payload: { path: 'report.txt' },
      }),
    ).toEqual({ accepted: 1, duplicate: 0 });
    expect(requests[0].url).toBe('/api/agents/agent%2Fa/automation-events');
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({
      eventId: 'file-7',
      topic: 'files.changed',
      payload: { path: 'report.txt' },
    });
  });
  it('lists, creates, edits, runs, and deletes with encoded ids', async () => {
    const { automations, requests } = transport((url, init) => {
      if (init?.method === 'DELETE') return Response.json({ deleted: true });
      if (!init?.method) return Response.json({ schedules: [automation] });
      if (url.endsWith('/run'))
        return Response.json({ schedule: automation }, { status: 202 });
      return Response.json({ schedule: automation });
    });

    expect(await automations.list('agent/a')).toEqual([automation]);
    const deliveryHours = {
      start: '09:00',
      end: '17:00',
      days: [1, 2],
      timeZone: 'Asia/Kuala_Lumpur',
    };
    await automations.create('agent/a', {
      deliveryHours,
      prompt: 'Remind me to stretch',
      trigger: { type: 'cron', expression: '0 9 * * 1-5', timeZone: 'UTC' },
      name: 'Stretch',
      activeHours: {
        start: '08:00',
        end: '22:00',
        days: [1, 2],
        timeZone: 'UTC',
      },
    });
    await automations.createHeartbeat('agent/a', { timeZone: 'Europe/London' });
    await automations.update('agent/a', 'schedule/1', {
      enabled: false,
      activeHours: null,
      deliveryHours: null,
    });
    expect(await automations.runNow('agent/a', 'schedule/1')).toEqual(
      automation,
    );
    await automations.remove('agent/a', 'schedule/1');

    expect(requests.map(requestData)).toEqual([
      ['GET', '/api/agents/agent%2Fa/schedules', undefined],
      [
        'POST',
        '/api/agents/agent%2Fa/schedules',
        {
          prompt: 'Remind me to stretch',
          trigger: { type: 'cron', expression: '0 9 * * 1-5', timeZone: 'UTC' },
          name: 'Stretch',
          activeHours: {
            start: '08:00',
            end: '22:00',
            days: [1, 2],
            timeZone: 'UTC',
          },
          deliveryHours,
        },
      ],
      [
        'POST',
        '/api/agents/agent%2Fa/schedules',
        { preset: 'heartbeat', timeZone: 'Europe/London' },
      ],
      [
        'PATCH',
        '/api/agents/agent%2Fa/schedules/schedule%2F1',
        {
          enabled: false,
          activeHours: null,
          deliveryHours: null,
        },
      ],
      ['POST', '/api/agents/agent%2Fa/schedules/schedule%2F1/run', undefined],
      ['DELETE', '/api/agents/agent%2Fa/schedules/schedule%2F1', undefined],
    ]);
  });

  it('sends a requested history limit or leaves it to the daemon', async () => {
    const { automations, requests } = transport(() =>
      Response.json({ runs: [run] }),
    );

    expect(
      await automations.history('agent/a', 'schedule/1', { limit: 10 }),
    ).toEqual([run]);
    expect(await automations.history('agent/a', 'schedule/1')).toEqual([run]);
    const path = '/api/agents/agent%2Fa/schedules/schedule%2F1/history';
    expect(requests.map(requestData)).toEqual([
      ['GET', `${path}?limit=10`, undefined],
      ['GET', path, undefined],
    ]);
  });

  it('previews only the timing fields of a cron draft and preserves daemon fire times', async () => {
    const nextRuns = [5, 6, 7].map((day) => Date.UTC(2026, 0, day, 1));
    const { automations, requests } = transport(() =>
      Response.json({ nextRuns }),
    );
    const trigger = {
      type: 'cron' as const,
      expression: '0 9 * * MON-FRI',
      timeZone: 'Asia/Kuala_Lumpur',
    };
    const activeHours = {
      start: '00:00',
      end: '02:00',
      days: [1, 2, 3, 4, 5],
      timeZone: 'UTC',
    };
    const draft = { ...automation, trigger, activeHours };
    const preview = await automations.preview(draft);
    expect(preview).toEqual(nextRuns);
    const interval = { type: 'interval' as const, intervalMs: 86_400_000 };
    await automations.preview({ trigger: interval });
    expect(requests.map(requestData)).toEqual([
      ['POST', '/api/schedules/preview', { trigger, activeHours }],
      ['POST', '/api/schedules/preview', { trigger: interval }],
    ]);
  });

  it('marks a reminder done and snoozes it by the minute, accepting either response shape', async () => {
    const bare = transport(() => Response.json({ ...automation, doneAtMs: 5 }));
    expect(
      (await bare.automations.complete('agent/a', 'schedule/1')).doneAtMs,
    ).toBe(5);
    expect(bare.requests[0].url).toBe(
      '/api/agents/agent%2Fa/schedules/schedule%2F1/done',
    );
    expect(bare.requests[0].init?.method).toBe('POST');
    expect(bare.requests[0].init?.body).toBeUndefined();

    const wrapped = transport(() => Response.json({ schedule: automation }));
    expect(
      await wrapped.automations.snooze('agent/a', 'schedule/1', 15),
    ).toEqual(automation);
    expect(wrapped.requests[0].url).toBe(
      '/api/agents/agent%2Fa/schedules/schedule%2F1/snooze',
    );
    expect(JSON.parse(wrapped.requests[0].init?.body as string)).toEqual({
      minutes: 15,
    });
  });
});

it('binds an owner-selected recipient and resends one uncertain attempt without a new run', async () => {
  const target = {
    type: 'connector',
    connectorId: 'tg-1',
    recipient: { kind: 'group', botId: '111', chatId: '-12', allowGroup: true },
  } as const;
  const { automations, requests } = transport(() =>
    Response.json({ schedule: { ...automation, target } }),
  );
  const input = { prompt: 'Daily brief', trigger: automation.trigger, target };
  const retry = {
    occurrenceId: 'run/1',
    outboundId: 'out/1',
    attemptedAtMs: 50,
    acceptDuplicateRisk: true,
  } as const;
  await automations.create('agent/a', input);
  await automations.update('agent/a', 'schedule/1', { target });
  expect(
    (await automations.resend('agent/a', 'schedule/1', retry)).target,
  ).toEqual(target);
  expect(requests.map(requestData)).toEqual([
    ['POST', '/api/agents/agent%2Fa/schedules', input],
    ['PATCH', '/api/agents/agent%2Fa/schedules/schedule%2F1', { target }],
    ['POST', '/api/agents/agent%2Fa/schedules/schedule%2F1/resend', retry],
  ]);
});
