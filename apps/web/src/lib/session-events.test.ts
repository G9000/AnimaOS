import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@animaos/sdk';

import {
  EMPTY_LIVE_STATE,
  MAX_FINISHED_LIVE_RUNS,
  MAX_LIVE_STEP_CHARS,
  MAX_LIVE_TOOL_CARDS,
  applyEvent,
  isActiveRun,
  pendingApprovals,
  sessionLiveRuns,
  stepRunId,
  trimCommittedRun,
  type LiveState,
} from './session-events';

it('retains public attachment metadata from steered events and converts image/file message types', () => {
  const run = runFixture('run_1');
  const before = applyEvent(EMPTY_LIVE_STATE, runEvent('run.started', run, 1));
  const attachment = {
    id: 'att_1',
    name: 'photo.png',
    mime: 'image/png',
    size: 3,
    kind: 'image' as const,
    path: 'attachments/photo.png',
    createdAtMs: 1,
  };
  const after = applyEvent(before, {
    ...steeredEvent(run, 'm', '', 2),
    attachmentIds: ['att_1'],
    attachments: [attachment],
  });
  expect(after.runs.run_1.steers[0]).toMatchObject({
    attachmentIds: ['att_1'],
    attachments: [{ ...attachment, type: 'image' }],
  });
});
import {
  approvalEvent,
  approvalFixture,
  automationEvent,
  deltaEvent,
  progressEvent,
  resyncEvent,
  runEvent,
  runFixture,
  skillEvent,
  snapshotEvent,
  snapshotRun,
  steeredEvent,
  toolFinishedEvent,
  toolStartedEvent,
} from '../test/live';

function applyAll(
  events: AgentEvent[],
  state: LiveState = EMPTY_LIVE_STATE,
): LiveState {
  return events.reduce(applyEvent, state);
}

const running = runFixture('run_1', { status: 'running', startedAtMs: 2 });

describe('m83 retrieved search sources', () => {
  const sources = [
    { title: 'Returned source', url: 'https://example.com/returned?x=1&y=2' },
  ];
  const finished = (seq: number, extra = {}) =>
    ({
      ...toolFinishedEvent(running, 'same-call', 'web_search', seq, {
        resultPreview: 'x'.repeat(2048),
        truncated: true,
      }),
      sources,
      ...extra,
    }) as AgentEvent;

  it('retains successful sources outside the clipped preview and through reconnect snapshots', () => {
    const state = applyAll([
      snapshotEvent([snapshotRun(running)]),
      toolStartedEvent(running, 'same-call', 'web_search', 2),
      finished(3),
    ]);
    const card = state.runs.run_1.tools[0];
    expect(card.sources).toEqual(sources);
    expect(card.resultPreview).not.toContain(sources[0].url);
    const reconnected = applyEvent(
      state,
      snapshotEvent([snapshotRun(running, { tools: [card] })]),
    );
    expect(reconnected.runs.run_1.tools[0].sources).toEqual(sources);
    expect(
      applyEvent(
        reconnected,
        finished(1, {
          sources: [{ title: 'Late', url: 'https://example.com/late' }],
        }),
      ),
    ).toBe(reconnected);
  });

  it('clears a successful card’s sources on error and never carries them to another step or run', () => {
    const other = runFixture('run_2', { status: 'running' });
    let state = applyAll([
      snapshotEvent([snapshotRun(running), snapshotRun(other)]),
      finished(2),
      {
        ...toolStartedEvent(running, 'same-call', 'web_search', 3),
        stepId: 'run_1:2',
      },
      {
        ...toolFinishedEvent(other, 'same-call', 'web_search', 4),
        sources: [{ title: 'Other run', url: 'https://example.com/other' }],
      } as AgentEvent,
    ]);
    expect(state.runs.run_1.tools[0].sources).toEqual(sources);
    expect(state.runs.run_1.tools[1].sources ?? []).toEqual([]);
    expect(state.runs.run_2.tools[0].sources).toEqual([
      { title: 'Other run', url: 'https://example.com/other' },
    ]);
    state = applyEvent(state, finished(5, { status: 'error' }));
    expect(state.runs.run_1.tools[0].sources ?? []).toEqual([]);
    state = applyEvent(state, finished(6, { sources: undefined }));
    expect(state.runs.run_1.tools[0].sources ?? []).toEqual([]);
  });

  it.each(['running', 'error'] as const)(
    'rejects sources on %s reconnect cards',
    (status) => {
      const card = {
        stepId: 'run_1:1',
        toolCallId: 'same-call',
        name: 'web_search',
        argumentsPreview: '',
        argumentsTruncated: false,
        status,
        durationMs: null,
        resultPreview: null,
        truncated: false,
        sources,
      };
      const state = applyEvent(
        EMPTY_LIVE_STATE,
        snapshotEvent([snapshotRun(running, { tools: [card] })]),
      );
      expect(state.runs.run_1.tools[0].sources ?? []).toEqual([]);
    },
  );

  const invalidSources: [string, unknown][] = [
    ['non-array', { title: 'Source', url: 'https://example.com' }],
    ['null row', [null]],
    ['blank title', [{ title: '  ', url: 'https://example.com' }]],
    ['non-string title', [{ title: 7, url: 'https://example.com' }]],
    [
      'UTF-8 title overflow',
      [{ title: '界'.repeat(86), url: 'https://example.com' }],
    ],
    [
      'URL overflow',
      [{ title: 'Source', url: 'https://example.com/' + 'a'.repeat(2048) }],
    ],
    [
      'too many results',
      Array.from({ length: 6 }, (_, i) => ({
        title: 'Source',
        url: `https://example.com/${i}`,
      })),
    ],
    [
      'serialized UTF-8 budget',
      Array.from({ length: 5 }, (_, i) => ({
        title: '界'.repeat(80),
        url: `https://example.com/${i}?q=${'a'.repeat(1900)}`,
      })),
    ],
    ...[
      'javascript:alert(1)',
      '//example.com/path',
      'https://user:secret@example.com/',
      'https://example.com/\npath',
      'http://localhost/',
      'http://name.localhost/',
      'http://127.1/',
      'http://2130706433/',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://192.168.0.1/',
      'http://169.254.169.254/',
      'http://[::1]/',
      'http://[fc00::1]/',
      'http://[fe80::1]/',
      'http://[::ffff:127.0.0.1]/',
    ].map((url): [string, unknown] => [url, [{ title: 'Unsafe source', url }]]),
  ];
  it.each(invalidSources)(
    'rejects malformed or unsafe source projection: %s',
    (_, value) => {
      const card = {
        stepId: 'run_1:1',
        toolCallId: 'call',
        name: 'web_search',
        argumentsPreview: '',
        argumentsTruncated: false,
        status: 'success' as const,
        durationMs: 1,
        resultPreview: 'ok',
        truncated: false,
        sources: value,
      };
      const event = snapshotEvent([
        snapshotRun(running, { tools: [card as never] }),
      ]);
      const state = applyEvent(EMPTY_LIVE_STATE, event);
      expect(state.runs.run_1.tools[0].sources ?? []).toEqual([]);
    },
  );

  it('does not accept source fields from unrelated tools', () => {
    const state = applyAll([
      snapshotEvent([snapshotRun(running)]),
      finished(2, { name: 'read_file' }),
    ]);
    expect(state.runs.run_1.tools[0].sources ?? []).toEqual([]);
  });
});

describe('applyEvent', () => {
  it('starts every stream from its snapshot', () => {
    const before = applyAll([
      snapshotEvent([]),
      runEvent('run.queued', runFixture('run_0'), 2),
    ]);
    const state = applyEvent(
      before,
      snapshotEvent([
        snapshotRun(running, { stepId: 'run_1:1', text: 'Hello' }),
      ]),
    );

    expect(state.seq).toBe(1);
    expect(state.epoch).toBe(before.epoch + 1);
    expect(Object.keys(state.runs)).toEqual(['run_1']);
    expect(state.runs.run_1.steps).toEqual([
      { stepId: 'run_1:1', text: 'Hello', textOffset: 0 },
    ]);
  });

  it('ignores events this stream already applied', () => {
    const once = applyAll([
      snapshotEvent([snapshotRun(running)]),
      deltaEvent(running, 'run_1:1', 0, 'Hi', 2),
    ]);

    expect(applyEvent(once, deltaEvent(running, 'run_1:1', 0, 'Hi', 2))).toBe(
      once,
    );
    expect(
      applyEvent(once, deltaEvent(running, 'run_1:1', 2, ' there', 1)),
    ).toBe(once);
    expect(once.runs.run_1.steps[0].text).toBe('Hi');
  });

  it('joins a step mid-stream without repeating text its snapshot carried', () => {
    // "Hi 👋" is 5 UTF-16 units; the next delta was coalesced before the
    // snapshot was taken and starts inside it (Review Focus 1).
    const state = applyAll([
      snapshotEvent([
        snapshotRun(running, { stepId: 'run_1:1', text: 'Hi 👋' }),
      ]),
      deltaEvent(running, 'run_1:1', 3, '👋 there', 2),
      deltaEvent(running, 'run_1:1', 11, '!', 3),
    ]);

    expect(state.runs.run_1.steps[0].text).toBe('Hi 👋 there!');
  });

  it('keeps the offset of text the snapshot left out', () => {
    const state = applyAll([
      snapshotEvent([
        snapshotRun(running, {
          stepId: 'run_1:1',
          text: 'world',
          textOffset: 6,
        }),
      ]),
      deltaEvent(running, 'run_1:1', 8, 'rld and more', 2),
    ]);

    expect(state.runs.run_1.steps[0]).toEqual({
      stepId: 'run_1:1',
      text: 'world and more',
      textOffset: 6,
    });
  });

  it('ignores a delta past the end of its step until the stream resyncs', () => {
    const state = applyAll([
      snapshotEvent([snapshotRun(running, { stepId: 'run_1:1', text: 'Hel' })]),
      deltaEvent(running, 'run_1:1', 5, 'world', 2),
    ]);

    expect(state.runs.run_1.steps[0].text).toBe('Hel');
  });

  it('keeps earlier steps and their tool cards when a new step starts', () => {
    const state = applyAll([
      snapshotEvent([snapshotRun(running)]),
      deltaEvent(running, 'run_1:1', 0, 'Checking', 2),
      toolStartedEvent(
        running,
        'call_1',
        'calculate',
        3,
        '{"expression":"2+2"}',
      ),
      toolFinishedEvent(running, 'call_1', 'calculate', 4, {
        resultPreview: '4',
        durationMs: 40,
      }),
      deltaEvent(running, 'run_1:2', 0, 'It is 4', 5),
    ]);

    expect(state.runs.run_1.steps.map((step) => step.text)).toEqual([
      'Checking',
      'It is 4',
    ]);
    expect(state.runs.run_1.tools).toEqual([
      {
        stepId: 'run_1:1',
        toolCallId: 'call_1',
        name: 'calculate',
        argumentsPreview: '{"expression":"2+2"}',
        argumentsTruncated: false,
        status: 'success',
        durationMs: 40,
        resultPreview: '4',
        truncated: false,
      },
    ]);
  });

  it('keeps a card per step when two steps reuse one tool-call id', () => {
    // Some providers number their calls per response, so `call_0` comes
    // back in every step of a run.
    const state = applyAll([
      snapshotEvent([snapshotRun(running)]),
      toolStartedEvent(running, 'call_0', 'search', 2, '{}', 'run_1:1'),
      toolFinishedEvent(running, 'call_0', 'search', 3, {
        stepId: 'run_1:1',
        resultPreview: 'first',
      }),
      toolStartedEvent(running, 'call_0', 'search', 4, '{}', 'run_1:2'),
      // A late start of step 1's call changes nothing.
      toolStartedEvent(running, 'call_0', 'search', 5, '{}', 'run_1:1'),
    ]);

    expect(
      state.runs.run_1.tools.map((tool) => [
        tool.stepId,
        tool.status,
        tool.resultPreview,
      ]),
    ).toEqual([
      ['run_1:1', 'success', 'first'],
      ['run_1:2', 'running', null],
    ]);

    const finished = applyEvent(
      state,
      toolFinishedEvent(running, 'call_0', 'search', 6, {
        stepId: 'run_1:2',
        status: 'error',
        resultPreview: 'second',
      }),
    );
    expect(
      finished.runs.run_1.tools.map((tool) => [
        tool.stepId,
        tool.status,
        tool.resultPreview,
      ]),
    ).toEqual([
      ['run_1:1', 'success', 'first'],
      ['run_1:2', 'error', 'second'],
    ]);
  });

  it('adds a finished tool whose start it never saw', () => {
    const state = applyAll([
      snapshotEvent([snapshotRun(running)]),
      toolFinishedEvent(running, 'call_9', 'read_file', 2, {
        status: 'error',
        resultPreview: 'missing',
      }),
    ]);

    expect(state.runs.run_1.tools).toEqual([
      expect.objectContaining({
        toolCallId: 'call_9',
        status: 'error',
        resultPreview: 'missing',
      }),
    ]);
  });

  it('never moves a finished run back to an earlier status', () => {
    const done = { ...running, status: 'completed' as const, finishedAtMs: 9 };
    const state = applyAll([
      snapshotEvent([]),
      runEvent('run.started', running, 2),
      runEvent('run.completed', done, 3),
      runEvent('run.started', running, 4),
    ]);

    expect(state.runs.run_1.run.status).toBe('completed');
    expect(isActiveRun(state.runs.run_1.run)).toBe(false);
  });

  it('records each steer once and shows a phase until the run moves on', () => {
    const compacting = applyAll([
      snapshotEvent([snapshotRun(running)]),
      progressEvent(running, 'compacting', 2),
    ]);
    expect(compacting.runs.run_1.phase).toBe('compacting');

    const moved = applyAll(
      [
        steeredEvent(running, 'm1', 'also this', 3),
        steeredEvent(running, 'm1', 'also this', 4),
        deltaEvent(running, 'run_1:1', 0, 'Ok', 5),
      ],
      compacting,
    );
    expect(moved.runs.run_1.steers).toEqual([
      { messageId: 'm1', text: 'also this' },
    ]);
    expect(moved.runs.run_1.phase).toBeNull();
  });

  it('asks views to refetch after a resync', () => {
    const state = applyAll([snapshotEvent([]), resyncEvent(12, 2)]);
    expect(state.epoch).toBe(2);
    expect(state.seq).toBe(2);
  });

  it('keeps the newest 50 finished runs', () => {
    let state = applyEvent(EMPTY_LIVE_STATE, snapshotEvent([]));
    for (let index = 0; index <= MAX_FINISHED_LIVE_RUNS; index += 1) {
      state = applyEvent(
        state,
        runEvent(
          'run.completed',
          runFixture(`run_${index}`, {
            status: 'completed',
            finishedAtMs: index + 1,
          }),
          index + 2,
        ),
      );
    }

    expect(Object.keys(state.runs)).toHaveLength(MAX_FINISHED_LIVE_RUNS);
    expect(state.runs.run_0).toBeUndefined();
    expect(state.runs[`run_${MAX_FINISHED_LIVE_RUNS}`]).toBeDefined();
  });

  it('caps tool cards at 50 per run, dropping the oldest first (S3b-B)', () => {
    let state = applyEvent(
      EMPTY_LIVE_STATE,
      snapshotEvent([snapshotRun(running)]),
    );
    for (let index = 0; index <= MAX_LIVE_TOOL_CARDS; index += 1)
      state = applyEvent(
        state,
        toolStartedEvent(running, `call_${index}`, 'search', index + 2),
      );

    expect(state.runs.run_1.tools).toHaveLength(MAX_LIVE_TOOL_CARDS);
    expect(state.runs.run_1.tools[0].toolCallId).toBe('call_1');
    expect(state.runs.run_1.tools[MAX_LIVE_TOOL_CARDS - 1].toolCallId).toBe(
      `call_${MAX_LIVE_TOOL_CARDS}`,
    );
  });

  it('caps a long step without splitting a character', () => {
    const long = `👋${'a'.repeat(MAX_LIVE_STEP_CHARS - 1)}`;
    const state = applyAll([
      snapshotEvent([snapshotRun(running)]),
      deltaEvent(running, 'run_1:1', 0, long, 2),
      deltaEvent(running, 'run_1:1', long.length, 'b', 3),
    ]);
    const step = state.runs.run_1.steps[0];

    expect(step.text.length).toBeLessThanOrEqual(MAX_LIVE_STEP_CHARS);
    expect(step.text.charCodeAt(0)).toBe('a'.charCodeAt(0));
    expect(step.text.endsWith('ab')).toBe(true);
    expect(step.textOffset + step.text.length).toBe(long.length + 1);
  });
});

describe('trimCommittedRun (S3b-B)', () => {
  it('drops a finished run’s steps and tool cards once its messages are committed', () => {
    const done = runFixture('run_1', {
      status: 'completed',
      finishedAtMs: 9,
    });
    const state = applyAll([
      snapshotEvent([snapshotRun(running)]),
      deltaEvent(running, 'run_1:1', 0, 'Working on it', 2),
      toolStartedEvent(running, 'call_1', 'search', 3),
      runEvent('run.completed', done, 4),
    ]);
    expect(state.runs.run_1.steps).not.toEqual([]);
    expect(state.runs.run_1.tools).not.toEqual([]);

    const trimmed = trimCommittedRun(state, 'run_1');

    expect(trimmed.runs.run_1.steps).toEqual([]);
    expect(trimmed.runs.run_1.tools).toEqual([]);
    // Nothing else about the run changes.
    expect(trimmed.runs.run_1.run).toBe(state.runs.run_1.run);
  });

  it('never trims a run still going', () => {
    const state = applyAll([
      snapshotEvent([snapshotRun(running)]),
      deltaEvent(running, 'run_1:1', 0, 'Working on it', 2),
    ]);

    expect(trimCommittedRun(state, 'run_1')).toBe(state);
  });

  it('is a no-op once a run is already trimmed, or unknown', () => {
    const done = runFixture('run_1', { status: 'completed' });
    const state = applyAll([runEvent('run.completed', done, 1)]);

    expect(trimCommittedRun(state, 'run_1')).toBe(state);
    expect(trimCommittedRun(state, 'run_missing')).toBe(state);
  });
});

describe('selectors', () => {
  it('drops cleared chat activity while preserving other conversations', () => {
    const old = runFixture('old', {
      sessionId: 'chat:main',
      status: 'completed',
    });
    const other = runFixture('other', { sessionId: 'chat:other' });
    const before = applyEvent(
      EMPTY_LIVE_STATE,
      snapshotEvent([snapshotRun(old), snapshotRun(other)]),
    );
    const after = applyEvent(before, {
      type: 'session.cleared',
      agentId: 'agent-main',
      sessionId: 'chat:main',
      seq: before.seq + 1,
      atMs: 5,
    });
    expect(Object.keys(after.runs)).toEqual(['other']);
  });
  it('lists one session’s runs oldest first and names a step’s run', () => {
    const later = runFixture('run_a', { createdAtMs: 5 });
    const earlier = runFixture('run_b', { createdAtMs: 3 });
    const elsewhere = runFixture('run_c', { sessionId: 'chat:2' });
    const state = applyEvent(
      EMPTY_LIVE_STATE,
      snapshotEvent([
        snapshotRun(later),
        snapshotRun(earlier),
        snapshotRun(elsewhere),
      ]),
    );

    expect(
      sessionLiveRuns(state, 'agent-main', 'chat:1').map((live) => live.run.id),
    ).toEqual(['run_b', 'run_a']);
    expect(stepRunId('run_a:3')).toBe('run_a');
  });
});

describe('approvals', () => {
  const awaiting = runFixture('run_1', {
    status: 'awaiting_approval',
    startedAtMs: 2,
  });
  const cancelled = {
    ...awaiting,
    status: 'cancelled' as const,
    finishedAtMs: 9,
  };

  it.each(['steer', 'deny'] as const)(
    'removes the repeat choice on %s without losing requests or changing other runs',
    (change) => {
      const pending = approvalFixture('keep', { canAllowRun: true });
      const denied = approvalFixture('other');
      const elsewhere = approvalFixture('elsewhere', {
        runId: 'run_2',
        canAllowRun: true,
      });
      const before = applyAll([
        snapshotEvent([snapshotRun(awaiting)], 1, 'agent-main', [
          pending,
          denied,
          elsewhere,
        ]),
      ]);
      const after = applyEvent(
        before,
        change === 'steer'
          ? steeredEvent(awaiting, 'new', 'Change direction', 2)
          : approvalEvent(
              'approval.resolved',
              { ...denied, status: 'denied' },
              2,
            ),
      );
      expect(after.approvals.keep.canAllowRun).not.toBe(true);
      expect(after.approvals.keep.status).toBe('pending');
      expect(after.runs.run_1.approvals).toContain(after.approvals.keep);
      expect(after.approvals.elsewhere.canAllowRun).toBe(true);
      expect(before.approvals.keep.canAllowRun).toBe(true);
      const fresh = approvalFixture('fresh', { canAllowRun: true });
      expect(
        applyEvent(after, approvalEvent('approval.requested', fresh, 3))
          .approvals.fresh.canAllowRun,
      ).toBe(true);
    },
  );

  it('keeps the snapshot pending approvals on their runs, once', () => {
    const first = approvalFixture('apr_1', { createdAtMs: 5 });
    const second = approvalFixture('apr_2', { createdAtMs: 3 });
    const decided = approvalFixture('apr_3', { status: 'allowed' });
    const state = applyAll([
      snapshotEvent([snapshotRun(awaiting)], 1, 'agent-main', [
        first,
        second,
        decided,
      ]),
      approvalEvent('approval.requested', first, 2),
    ]);

    expect(pendingApprovals(state.approvals).map((item) => item.id)).toEqual([
      'apr_2',
      'apr_1',
    ]);
    expect(state.runs.run_1.approvals.map((item) => item.id)).toEqual([
      'apr_2',
      'apr_1',
    ]);

    const reconnected = applyEvent(
      state,
      snapshotEvent([snapshotRun(awaiting)], 1, 'agent-main', [first]),
    );
    expect(Object.keys(reconnected.approvals)).toEqual(['apr_1']);
    expect(reconnected.runs.run_1.approvals).toEqual([first]);
  });

  it('adds a requested approval and removes it once resolved', () => {
    const approval = approvalFixture('apr_1');
    const requested = applyAll([
      snapshotEvent([]),
      runEvent('run.awaiting_approval', awaiting, 2),
      approvalEvent('approval.requested', approval, 3),
    ]);
    expect(requested.runs.run_1.approvals).toEqual([approval]);

    const resolved = applyAll(
      [
        approvalEvent(
          'approval.resolved',
          { ...approval, status: 'allowed', revision: 2 },
          4,
        ),
        runEvent('run.started', { ...awaiting, status: 'running' }, 5),
      ],
      requested,
    );
    expect(resolved.approvals).toEqual({});
    expect(resolved.runs.run_1.approvals).toEqual([]);
    expect(resolved.runs.run_1.run.status).toBe('running');
  });

  it('attaches an approval that arrived before its run', () => {
    const approval = approvalFixture('apr_1');
    const state = applyAll([
      snapshotEvent([]),
      approvalEvent('approval.requested', approval, 2),
      runEvent('run.awaiting_approval', awaiting, 3),
    ]);

    expect(state.runs.run_1.approvals).toEqual([approval]);
  });

  it('drops a finished run approvals and ignores ones it never saw', () => {
    const approval = approvalFixture('apr_1');
    const state = applyAll([
      snapshotEvent([snapshotRun(awaiting)], 1, 'agent-main', [approval]),
      approvalEvent(
        'approval.resolved',
        approvalFixture('apr_unknown', { status: 'denied' }),
        2,
      ),
    ]);
    expect(Object.keys(state.approvals)).toEqual(['apr_1']);
    expect(state.runs.run_1.approvals).toEqual([approval]);

    const finished = applyEvent(state, runEvent('run.cancelled', cancelled, 3));
    expect(finished.approvals).toEqual({});
    expect(finished.runs.run_1.approvals).toEqual([]);
  });

  it('settles a request it never saw without a phantom entry', () => {
    const state = applyAll([
      snapshotEvent([snapshotRun(awaiting)]),
      approvalEvent(
        'approval.resolved',
        approvalFixture('apr_lost', { status: 'stopped', revision: 2 }),
        2,
      ),
    ]);

    expect(state.approvals).toEqual({});
    expect(state.runs.run_1.approvals).toEqual([]);
  });

  it('leaves a stopped run to its terminal event', () => {
    const approval = approvalFixture('apr_1');
    const waiting = applyAll([
      snapshotEvent([snapshotRun(awaiting)], 1, 'agent-main', [approval]),
      approvalEvent(
        'approval.resolved',
        { ...approval, status: 'stopped', revision: 2 },
        2,
      ),
    ]);
    // A stop publishes no `run.started`; the terminal event ends the wait.
    expect(waiting.runs.run_1.approvals).toEqual([]);

    const stopped = applyEvent(
      waiting,
      runEvent('run.cancelled', cancelled, 3),
    );
    expect(stopped.runs.run_1.run.status).toBe('cancelled');
    expect(isActiveRun(stopped.runs.run_1.run)).toBe(false);
    expect(stopped.approvals).toEqual({});
  });

  it('ignores a late request for a run that already finished', () => {
    const state = applyAll([
      snapshotEvent([]),
      runEvent('run.cancelled', cancelled, 2),
      approvalEvent('approval.requested', approvalFixture('apr_late'), 3),
    ]);

    expect(state.approvals).toEqual({});
    expect(state.runs.run_1.approvals).toEqual([]);
  });

  it('keeps an empty suggested matcher value as given', () => {
    const approval = approvalFixture('apr_1', {
      suggestedMatcher: { kind: 'command_prefix', value: '' },
    });
    const state = applyAll([
      snapshotEvent([snapshotRun(awaiting)]),
      approvalEvent('approval.requested', approval, 2),
    ]);

    expect(state.runs.run_1.approvals[0].suggestedMatcher.value).toBe('');
  });
});

describe('skill events', () => {
  it('count skill.updated events, ignore repeats, and survive a snapshot', () => {
    let state = applyEvent(EMPTY_LIVE_STATE, snapshotEvent([], 1));
    expect(state.skillsVersion).toBe(0);
    state = applyEvent(state, skillEvent(2));
    state = applyEvent(state, skillEvent(2));
    state = applyEvent(state, skillEvent(3, null));
    expect(state.skillsVersion).toBe(2);
    const reconnected = applyEvent(state, snapshotEvent([], 1));
    expect(reconnected.skillsVersion).toBe(2);
    expect(reconnected.epoch).toBe(state.epoch + 1);
  });
});

describe('automation events', () => {
  it('count automation.updated events, ignore repeats, and survive a snapshot', () => {
    let state = applyEvent(EMPTY_LIVE_STATE, snapshotEvent([], 1));
    expect(state.automationsVersion).toBe(0);
    state = applyEvent(state, automationEvent(2));
    state = applyEvent(state, automationEvent(2));
    state = applyEvent(state, automationEvent(3, 'schedule-2'));
    expect(state.automationsVersion).toBe(2);
    expect(state.skillsVersion).toBe(0);
    const reconnected = applyEvent(state, snapshotEvent([], 1));
    expect(reconnected.automationsVersion).toBe(2);
  });
});

it('keeps the model a fallback answered with, once per step', () => {
  const run = runFixture('run_1');
  const fallback = (seq: number): AgentEvent => ({
    type: 'model.fallback',
    agentId: run.agentId,
    sessionId: run.sessionId,
    runId: run.id,
    seq,
    at: 1,
    stepId: 'run_1:1',
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    reason: 'was rate limited',
    primary: { provider: 'openai', model: 'gpt-4.1' },
  });
  const started = applyEvent(EMPTY_LIVE_STATE, runEvent('run.started', run, 1));
  const once = applyEvent(started, fallback(2));
  expect(once.runs.run_1.fallbacks).toEqual([
    {
      stepId: 'run_1:1',
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      reason: 'was rate limited',
      primary: { provider: 'openai', model: 'gpt-4.1' },
    },
  ]);
  expect(applyEvent(once, fallback(3)).runs.run_1.fallbacks).toHaveLength(1);
});
