import { describe, expect, it } from 'vitest';

import type { Run } from '@animaos/sdk';

import { emptyLiveRun, type LiveRun } from './session-events';
import {
  argumentsSummary,
  buildHistory,
  buildTranscript,
  delegatedTaskText,
  formatElapsed,
  hasWrittenInput,
  isAcceptedBudgetWrapupMessage,
  isOwnerWritten,
  liveToolSteps,
  mergeSessionRuns,
  placeRuns,
  previewSummary,
  type TranscriptItem,
} from './transcript';
import type { ChatMessage } from './types';
import { runFixture } from '../test/live';

it('never treats a host-generated recovery prompt as owner-authored resend input', () => {
  const source = runFixture('source', { source: 'web' });
  const child = runFixture('continuation', {
    source: 'web',
    recoveryOf: source.id,
    recoveryAttempt: 1,
  });
  expect(isOwnerWritten(source)).toBe(true);
  expect(isOwnerWritten(child)).toBe(false);
});

it('places opt-in criteria evidence next to its linked reply and leaves ordinary replies quiet', () => {
  const outcome = { definition: { criteria: [{ kind: 'response_text' as const, id: 'result', contains: 'Ready' }] }, revision: 1, rootRunId: 'checked', taskSha256: 'a'.repeat(64), sourceSha256: 'b'.repeat(64), modelSha256: 'c'.repeat(64), workspaceSha256: 'd'.repeat(64), iterations: [], consumedCorrections: 0, status: 'criteria_met' as const, repairPaths: [] };
  const run = runFixture('checked', { status: 'completed', replyMessageId: 'reply', outcome });
  const reply = message('reply', 'Assistant', 'Ready', { runId: run.id });
  const ordinary = runFixture('ordinary', { status: 'completed', replyMessageId: 'ordinary-reply' });
  const items = buildTranscript({ messages: [reply, message('ordinary-reply', 'Assistant', 'Hello', { runId: ordinary.id })], runs: [emptyLiveRun(run), emptyLiveRun(ordinary)] });
  const check = items.findIndex((item) => item.kind === 'outcome-check');
  expect(check).toBe(items.findIndex((item) => item.kind === 'message' && item.message.id === 'reply') + 1);
  expect(items.filter((item) => item.kind === 'outcome-check')).toHaveLength(1);
});

it('places completed action receipts after the linked assistant reply', () => {
  const run = runFixture('receipt-run', {
    status: 'completed',
    startedAtMs: 2,
    finishedAtMs: 4,
    replyMessageId: 'receipt-reply',
    actionReceipts: [
      {
        toolCallId: 'call-read',
        name: 'read_file',
        status: 'succeeded',
        startedAtMs: 2,
        finishedAtMs: 3,
        durationMs: 1,
        argumentsPreview: 'path: board-deck.pdf',
        argumentsTruncated: false,
        resultPreview: 'Deck text',
        resultTruncated: false,
        durability: 'persistent',
      },
    ],
  });
  const assistant = message('receipt-reply', 'Assistant', 'Three takeaways.', {
    runId: run.id,
  });
  const items = buildTranscript({
    messages: [message('receipt-input', 'User', 'Summarize the deck.'), assistant],
    runs: [emptyLiveRun(run)],
  });

  expect(items.map((item) => item.kind)).toEqual([
    'message',
    'message',
    'receipts',
  ]);
  expect(items[2]).toMatchObject({
    kind: 'receipts',
    runId: run.id,
    receipts: [{ toolCallId: 'call-read', name: 'read_file' }],
  });

  for (const metadata of [{ runId: 'other' }, { runId: run.id, revised: true }]) {
    const unlinked = buildTranscript({
      messages: [message('receipt-reply', 'Assistant', 'Different reply', metadata)],
      runs: [emptyLiveRun(run)],
    });
    expect(unlinked.some((item) => item.kind === 'receipts')).toBe(false);
  }
});

it('replaces only a linked persisted recovery input with a short system notice', () => {
  const internal = 'Host recovery evidence: private quoted action details';
  const recovery = runFixture('recovery-child', {
    status: 'completed',
    recoveryOf: 'original',
    recoveryAttempt: 1,
    idempotencyKey: 'recovery:original',
    input: { text: internal, attachmentIds: [] },
  });
  for (const metadata of [
    { runId: recovery.id },
    { clientRequestId: recovery.idempotencyKey },
  ]) {
    const saved = message('saved-recovery', 'User', internal, metadata);
    const owner = message('real-owner', 'User', internal, {
      clientRequestId: 'owner-message',
    });
    const items = buildTranscript({
      messages: [saved, owner],
      runs: [emptyLiveRun(recovery)],
    });
    expect(items).toContainEqual({
      kind: 'model-note',
      key: saved.id,
      text: 'Continuing reviewed work',
    });
    expect(
      items.some(
        (item) => item.kind === 'message' && item.message.id === saved.id,
      ),
    ).toBe(false);
    expect(
      items.some(
        (item) =>
          item.kind === 'message' &&
          item.message.id === owner.id &&
          item.message.content.text === internal,
      ),
    ).toBe(true);
    expect(saved.content.text).toBe(internal);
  }
});

it('keeps the saved recovery notice after the run ledger expires', () => {
  const saved = message('saved-recovery', 'User', 'Host recovery evidence', {
    recoveryOf: 'original',
  });
  const assistant = message('reply', 'Assistant', 'An ordinary reply', {
    recoveryOf: 'original',
  });
  const items = buildTranscript({ messages: [saved, assistant], runs: [] });
  expect(items).toContainEqual({
    kind: 'model-note',
    key: saved.id,
    text: 'Continuing reviewed work',
  });
  expect(items).toContainEqual({
    kind: 'message',
    key: assistant.id,
    message: assistant,
  });
  expect(saved.content.text).toBe('Host recovery evidence');
});

it('keeps genuine owner steers visible during a recovery attempt', () => {
  const recovery = runFixture('recovery-child', { recoveryOf: 'original' });
  const saved = message('saved-recovery', 'User', 'Host recovery evidence', {
    runId: recovery.id,
  });
  const steer = message('owner-steer', 'User', 'Use the updated details', {
    runId: recovery.id,
    steer: true,
    clientRequestId: 'owner-steer-key',
  });
  const items = buildTranscript({
    messages: [saved, steer],
    runs: [emptyLiveRun(recovery)],
  });
  expect(items).toContainEqual({
    kind: 'model-note',
    key: saved.id,
    text: 'Continuing reviewed work',
  });
  expect(items).toContainEqual({
    kind: 'message',
    key: steer.id,
    message: steer,
  });
});

function message(
  id: string,
  role: ChatMessage['role'],
  text: string,
  metadata: Record<string, unknown> = {},
  createdAtMs = 1,
): ChatMessage {
  return {
    id,
    role,
    content: { text, metadata },
    created_at_ms: createdAtMs,
  };
}

function kinds(items: TranscriptItem[]): string[] {
  return items.map((item) => item.kind);
}

describe('m83 search source provenance in transcript cards', () => {
  const sourceA = [{ title: 'Returned A', url: 'https://example.com/a' }];
  const sourceB = [{ title: 'Returned B', url: 'https://example.com/b' }];
  const call = (
    id: string,
    runId: string,
    stepId: string,
    name = 'web_search',
  ) =>
    message(id, 'Assistant', '', {
      runId,
      stepId,
      toolCalls: [{ id: 'reused', name, args: { query: 'bounded query' } }],
    });
  const result = (
    id: string,
    runId: string,
    stepId: string,
    webSources: unknown,
    toolStatus = 'success',
  ) =>
    message(id, 'Tool', 'Actual tool result', {
      runId,
      stepId,
      toolCallId: 'reused',
      toolStatus,
      webSources,
    });

  it('attaches delayed saved sources only to their own run, step and call identity', () => {
    const history = buildHistory({
      messages: [
        call('call-a', 'run-a', 'run-a:1'),
        message('between', 'Assistant', 'Waiting', { runId: 'run-a' }),
        call('call-b', 'run-b', 'run-b:1'),
        result('result-b', 'run-b', 'run-b:1', sourceB),
        result('late-a', 'run-a', 'run-a:1', sourceA),
        call('second-a', 'run-a', 'run-a:2', 'memory_search'),
        result('result-second-a', 'run-a', 'run-a:2', sourceB),
      ],
    });
    const steps = history.items.flatMap((item) =>
      item.kind === 'tools' ? item.steps : [],
    );
    expect(
      steps.find((step) => step.runId === 'run-a' && step.stepId === 'run-a:1')
        ?.sources,
    ).toEqual(sourceA);
    expect(steps.find((step) => step.runId === 'run-b')?.sources).toEqual(
      sourceB,
    );
    expect(
      steps.find((step) => step.stepId === 'run-a:2')?.sources ?? [],
    ).toEqual([]);
  });

  it.each(['error', 'denied', 'unknown'])(
    'does not give a %s saved result search provenance',
    (status) => {
      const items = buildHistory({
        messages: [
          call('call', 'run-a', 'run-a:1'),
          result('result', 'run-a', 'run-a:1', sourceA, status),
        ],
      }).items;
      const tools = items.find((item) => item.kind === 'tools');
      expect(tools?.kind === 'tools' && (tools.steps[0].sources ?? [])).toEqual(
        [],
      );
    },
  );

  it('does not mint sources from answer links, non-tool metadata or an orphan result', () => {
    const items = buildHistory({
      messages: [
        message('user', 'User', 'Search this', { webSources: sourceA }),
        message(
          'answer',
          'Assistant',
          '[Answer citation](https://example.com/answer)',
          { webSources: sourceB },
        ),
        result('orphan', 'unknown', 'unknown:1', sourceA),
      ],
    }).items;
    const tools = items.find((item) => item.kind === 'tools');
    expect(tools?.kind === 'tools' && (tools.steps[0].sources ?? [])).toEqual(
      [],
    );
    expect(items.filter((item) => item.kind === 'message')).toHaveLength(2);
  });

  it.each(['runId', 'stepId', 'toolCallId'])(
    'requires saved source identity field %s',
    (field) => {
      const saved = result('result', 'run-a', 'run-a:1', sourceA);
      delete (saved.content.metadata as Record<string, unknown>)[field];
      const items = buildHistory({
        messages: [call('call', 'run-a', 'run-a:1'), saved],
      }).items;
      const tools = items.filter((item) => item.kind === 'tools');
      expect(tools.length).toBeGreaterThan(0);
      expect(
        tools.flatMap((item) =>
          item.steps.flatMap((step) => step.sources ?? []),
        ),
      ).toEqual([]);
    },
  );

  it('keeps live URLs outside the preview and accepts no sources on running or unrelated cards', () => {
    const run = emptyLiveRun(runFixture('run-a'));
    const base = {
      stepId: 'run-a:1',
      toolCallId: 'call',
      name: 'web_search',
      argumentsPreview: '{}',
      argumentsTruncated: false,
      durationMs: 1,
      resultPreview: 'x'.repeat(2048),
      truncated: true,
      sources: sourceA,
    };
    run.tools = [
      { ...base, status: 'success' },
      { ...base, status: 'running', toolCallId: 'pending' },
      { ...base, status: 'success', toolCallId: 'other', name: 'web_fetch' },
    ];
    const steps = liveToolSteps(run);
    expect(steps[0].sources).toEqual(sourceA);
    expect(steps[0].result).not.toContain(sourceA[0].url);
    expect(steps[1].sources ?? []).toEqual([]);
    expect(steps[2].sources ?? []).toEqual([]);
  });
});

describe('M53 accepted budget wrap-up message shape', () => {
  const reply = (metadata: unknown): ChatMessage => ({
    ...message('saved', 'Assistant', 'Saved reply'),
    content: {
      text: 'Saved reply',
      metadata: metadata as ChatMessage['content']['metadata'],
    },
  });

  it.each([
    ['missing tool calls', { budgetWrapup: true }],
    ['null tool calls', { budgetWrapup: true, toolCalls: null }],
    ['empty tool calls', { budgetWrapup: true, toolCalls: [] }],
  ])(
    'accepts the exact marker with %s and no run requirement',
    (_, metadata) => {
      expect(isAcceptedBudgetWrapupMessage(reply(metadata))).toBe(true);
    },
  );

  it.each([
    ['absent', undefined],
    ['null', null],
    ['false', false],
    ['string', 'true'],
    ['number', 1],
    ['object', {}],
    ['array', []],
  ])('rejects a %s marker', (_, marker) => {
    expect(isAcceptedBudgetWrapupMessage(reply({ budgetWrapup: marker }))).toBe(
      false,
    );
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['primitive', true],
    [
      'array with a lookalike property',
      Object.assign([], { budgetWrapup: true }),
    ],
  ])('rejects %s metadata', (_, metadata) => {
    expect(isAcceptedBudgetWrapupMessage(reply(metadata))).toBe(false);
  });

  it.each(['User', 'System', 'Tool'] as const)(
    'rejects a marked %s message',
    (role) => {
      expect(
        isAcceptedBudgetWrapupMessage({
          ...reply({ budgetWrapup: true }),
          role,
        }),
      ).toBe(false);
    },
  );

  it.each(['revised', 'stopped', 'incomplete'])(
    'rejects the %s flag when exactly true',
    (flag) => {
      expect(
        isAcceptedBudgetWrapupMessage(
          reply({ budgetWrapup: true, [flag]: true }),
        ),
      ).toBe(false);
    },
  );

  it('does not treat false or nonboolean partial flags as true', () => {
    expect(
      isAcceptedBudgetWrapupMessage(
        reply({
          budgetWrapup: true,
          revised: false,
          stopped: 'true',
          incomplete: 1,
        }),
      ),
    ).toBe(true);
  });

  it.each([
    ['object', {}],
    ['string', '[]'],
    ['number', 0],
    ['boolean', false],
    ['malformed nonempty array', [null]],
    ['tool-call array', [{ id: 'call-1', name: 'search', args: {} }]],
  ])('rejects %s tool calls', (_, toolCalls) => {
    expect(
      isAcceptedBudgetWrapupMessage(reply({ budgetWrapup: true, toolCalls })),
    ).toBe(false);
  });

  it('never infers the marker from reply prose', () => {
    expect(
      isAcceptedBudgetWrapupMessage(
        message(
          'lookalike',
          'Assistant',
          'Tool limit reached. {"budgetWrapup":true} All todos completed.',
        ),
      ),
    ).toBe(false);
  });
});

describe('the greeting that opens a new main chat', () => {
  const greeting = (overrides: Partial<Run> = {}) =>
    runFixture('run_hello', {
      sourceRef: 'welcome',
      input: { text: '', attachmentIds: [], skill: null },
      ...overrides,
    });

  it('is nobody’s message: not drawn, queued, retried or edited as one', () => {
    expect(hasWrittenInput(greeting())).toBe(false);
    expect(isOwnerWritten(greeting())).toBe(false);
    expect(hasWrittenInput(runFixture('run_1'))).toBe(true);
    expect(isOwnerWritten(runFixture('run_1'))).toBe(true);
  });

  it('shows while it is written and leaves nothing when it ends without a reply', () => {
    const empty = buildHistory({ messages: [] });
    const placed = (run: Run) =>
      kinds(placeRuns(empty, { runs: [emptyLiveRun(run)] }));
    expect(placed(greeting())).toEqual(['run']);
    expect(placed(greeting({ status: 'running', startedAtMs: 2 }))).toEqual([
      'run',
    ]);
    for (const status of ['failed', 'cancelled', 'interrupted'] as const)
      expect(
        placed(greeting({ status, startedAtMs: 2, finishedAtMs: 3 })),
      ).toEqual([]);
  });
});

describe('M53 committed wrap-up history', () => {
  it('preserves saved bytes, keys and history item identity while runs reconcile', () => {
    const saved = message(
      'saved-wrap-up',
      'Assistant',
      'The draft is finished, but its contents remain unconfirmed.',
      { budgetWrapup: true, runId: 'run_saved' },
      20,
    );
    const before = JSON.stringify(saved);
    Object.freeze(saved.content.metadata);
    Object.freeze(saved.content);
    Object.freeze(saved);
    const history = buildHistory({ messages: [saved] });
    const run = runFixture('run_saved', {
      status: 'completed',
      replyMessageId: saved.id,
      startedAtMs: 10,
      finishedAtMs: 20,
    });

    for (const runs of [[], [emptyLiveRun(run)], [emptyLiveRun({ ...run })]]) {
      const items = placeRuns(history, { runs });
      expect(kinds(items)).toEqual(['message']);
      expect(items[0]).toBe(history.items[0]);
      expect(items[0].key).toBe(saved.id);
      expect(items[0].kind === 'message' && items[0].message).toBe(saved);
      expect(JSON.stringify(saved)).toBe(before);
    }
  });

  it('keeps older and newer marked replies in their own chronological entries', () => {
    const older = message(
      'older',
      'Assistant',
      'Older saved reply',
      {
        budgetWrapup: true,
        runId: 'run_old',
      },
      10,
    );
    const newer = message(
      'newer',
      'Assistant',
      'Newer saved reply',
      {
        budgetWrapup: true,
        runId: 'run_new',
      },
      20,
    );

    expect(
      buildTranscript({ messages: [newer] }).map((item) => item.key),
    ).toEqual(['newer']);
    const items = buildTranscript({ messages: [older, newer] });
    expect(kinds(items)).toEqual(['message', 'message']);
    expect(items.map((item) => item.key)).toEqual(['older', 'newer']);
    expect(items[0].kind === 'message' && items[0].message).toBe(older);
    expect(items[1].kind === 'message' && items[1].message).toBe(newer);
  });
});

describe('buildTranscript', () => {
  it('turns a run’s tool calls and results into one block of steps', () => {
    const items = buildTranscript({
      messages: [
        message('u1', 'User', 'What is 2+2?', { runId: 'run_1' }),
        message('a1', 'Assistant', 'Let me check.', {
          runId: 'run_1',
          stepId: 'run_1:1',
          toolCalls: [
            { id: 'call_1', name: 'calculate', args: { expression: '2+2' } },
          ],
        }),
        message('t1', 'Tool', '4', {
          runId: 'run_1',
          toolCallId: 'call_1',
          toolStatus: 'success',
          toolDurationMs: 40,
        }),
        message('a2', 'Assistant', 'It is 4.', {
          runId: 'run_1',
          stepId: 'run_1:2',
        }),
      ],
    });

    expect(kinds(items)).toEqual(['message', 'message', 'tools', 'message']);
    const block = items[2];
    expect(block.kind === 'tools' && block.messageIds).toEqual(['a1', 't1']);
    expect(block.kind === 'tools' && block.steps).toEqual([
      {
        stepId: 'run_1:1',
        toolCallId: 'call_1',
        name: 'calculate',
        argumentsPreview: 'expression: 2+2',
        status: 'success',
        durationMs: 40,
        result: '4',
        truncated: false,
        runId: 'run_1',
        helper: null,
      },
    ]);
  });

  // Ruling 3: the daemon never writes `taskResult` on committed messages
  // (it stays filtered — hosts/rust-daemon EXPOSED_MESSAGE_METADATA). A
  // failed tool result's error lives in the tool message's own JSON text,
  // the shape `content_from_tool_result` (anima-core runtime.rs) writes on
  // the wire: `{"status":"error","data":null,"error":"…"}`.
  it('shows a failed tool’s error and keeps results whose call is not loaded', () => {
    const items = buildTranscript({
      messages: [
        message(
          't0',
          'Tool',
          '{"status":"error","data":null,"error":"file not found"}',
          { toolCallId: 'call_0', toolStatus: 'error', toolDurationMs: 12 },
        ),
        message('a1', 'Assistant', '', {
          toolCalls: [{ id: 'call_1', name: 'bash', args: {} }],
        }),
      ],
    });

    expect(kinds(items)).toEqual(['tools']);
    const block = items[0];
    expect(block.kind === 'tools' && block.steps).toEqual([
      expect.objectContaining({
        toolCallId: 'call_0',
        // The call itself is on an older, unloaded page: nothing named
        // it, so the card falls back to the generic label.
        name: 'tool',
        status: 'error',
        result: 'file not found',
        durationMs: 12,
      }),
      // A stored call with no recorded result is not left spinning.
      expect.objectContaining({
        toolCallId: 'call_1',
        status: 'error',
        result: null,
      }),
    ]);
  });

  // A result can arrive detached from its call's block: a recovered or
  // delayed result recorded after the run moved on (spec §4.6's restart
  // recovery), here after an unrelated later run's own turn closed the
  // block. Within the same run it answers its call's earlier card, rather
  // than leaving that card stuck at ✗ beside a second card (T17).
  it('merges a recovered result into its call’s earlier card in the same run', () => {
    const messages = [
      message('a0', 'Assistant', 'On it.', {
        runId: 'run_1',
        toolCalls: [{ id: 'call_9', name: 'search', args: {} }],
      }),
      message('a1', 'Assistant', 'Retrying separately.', {
        runId: 'run_2',
      }),
      message(
        't0',
        'Tool',
        '{"status":"error","data":null,"error":"timed out"}',
        { runId: 'run_1', toolCallId: 'call_9', toolStatus: 'error' },
      ),
    ];
    const items = buildTranscript({ messages });

    expect(kinds(items)).toEqual(['message', 'tools', 'message']);
    const block = items[1];
    expect(block.kind === 'tools' && block.steps).toEqual([
      expect.objectContaining({
        toolCallId: 'call_9',
        name: 'search',
        status: 'error',
        result: 'timed out',
      }),
    ]);
    expect(block.kind === 'tools' && block.messageIds).toEqual(['a0', 't0']);
    // The run's last item is still its card, not the later run's turn.
    expect(buildHistory({ messages }).lastOfRun.get('run_1')).toBe(1);
  });

  // Ruling 3 (web part): an orphan card — a tool result whose call is not
  // in the same block, and not known to be of the same run — takes its
  // name from the matching assistant message's `toolCalls` (found anywhere
  // in the loaded history), never from a `toolName` metadata key the
  // daemon does not write.
  it('names an orphan card from the assistant message that made its call', () => {
    const items = buildTranscript({
      messages: [
        message('a0', 'Assistant', 'On it.', {
          toolCalls: [{ id: 'call_9', name: 'search', args: {} }],
        }),
        message('a1', 'Assistant', 'Retrying separately.'),
        message('t0', 'Tool', '{"status":"success","data":"found"}', {
          toolCallId: 'call_9',
          toolStatus: 'success',
        }),
      ],
    });

    expect(kinds(items)).toEqual(['message', 'tools', 'message', 'tools']);
    const orphanBlock = items[3];
    expect(orphanBlock.kind === 'tools' && orphanBlock.steps).toEqual([
      expect.objectContaining({
        toolCallId: 'call_9',
        name: 'search',
        status: 'success',
      }),
    ]);
  });

  it('reads a legacy tool result’s status from its JSON text when `toolStatus` is absent', () => {
    // Pre-M3 tool messages carry no `toolStatus` marker at all.
    const items = buildTranscript({
      messages: [
        message('a1', 'Assistant', '', {
          toolCalls: [{ id: 'call_1', name: 'bash', args: {} }],
        }),
        message('t1', 'Tool', '{"status":"error","data":null,"error":"boom"}', {
          toolCallId: 'call_1',
        }),
      ],
    });

    expect(kinds(items)).toEqual(['tools']);
    const block = items[0];
    expect(block.kind === 'tools' && block.steps).toEqual([
      expect.objectContaining({
        toolCallId: 'call_1',
        status: 'error',
        result: 'boom',
      }),
    ]);
  });

  it('starts a new tool block when the run changes, even with no message in between', () => {
    const items = buildTranscript({
      messages: [
        message('a1', 'Assistant', '', {
          runId: 'run_a',
          toolCalls: [{ id: 'c1', name: 'search', args: {} }],
        }),
        message('t1', 'Tool', 'ok', {
          runId: 'run_a',
          toolCallId: 'c1',
          toolStatus: 'success',
        }),
        // run_b's first visible message is itself a tool call, with
        // nothing textual closing run_a's block first.
        message('a2', 'Assistant', '', {
          runId: 'run_b',
          toolCalls: [{ id: 'c2', name: 'write', args: {} }],
        }),
      ],
    });

    expect(kinds(items)).toEqual(['tools', 'tools']);
    expect(
      items[0].kind === 'tools' && items[0].steps.map((s) => s.toolCallId),
    ).toEqual(['c1']);
    expect(
      items[1].kind === 'tools' && items[1].steps.map((s) => s.toolCallId),
    ).toEqual(['c2']);
  });

  it('collapses a multi-step run’s tool calls into one block', () => {
    const items = buildTranscript({
      messages: [
        message('a1', 'Assistant', '', {
          runId: 'run_1',
          stepId: 'run_1:1',
          toolCalls: [{ id: 'call_1', name: 'search', args: {} }],
        }),
        message('t1', 'Tool', 'found', {
          runId: 'run_1',
          toolCallId: 'call_1',
          toolStatus: 'success',
        }),
        message('a2', 'Assistant', '', {
          runId: 'run_1',
          stepId: 'run_1:2',
          toolCalls: [{ id: 'call_2', name: 'write', args: {} }],
        }),
        message('t2', 'Tool', 'done', {
          runId: 'run_1',
          toolCallId: 'call_2',
          toolStatus: 'success',
        }),
      ],
    });

    expect(kinds(items)).toEqual(['tools']);
    expect(
      items[0].kind === 'tools' && items[0].steps.map((s) => s.toolCallId),
    ).toEqual(['call_1', 'call_2']);
  });

  it('gives a result to the call of its own step when steps reuse a call id', () => {
    // Step 1's call never got a result; step 2 reuses its id.
    const items = buildTranscript({
      messages: [
        message('a1', 'Assistant', '', {
          runId: 'run_1',
          stepId: 'run_1:1',
          toolCalls: [{ id: 'call_0', name: 'search', args: {} }],
        }),
        message('a2', 'Assistant', '', {
          runId: 'run_1',
          stepId: 'run_1:2',
          toolCalls: [{ id: 'call_0', name: 'search', args: {} }],
        }),
        message('t2', 'Tool', 'found', {
          runId: 'run_1',
          stepId: 'run_1:2',
          toolCallId: 'call_0',
          toolStatus: 'success',
        }),
      ],
    });

    expect(
      items[0].kind === 'tools' &&
        items[0].steps.map((step) => [step.stepId, step.status, step.result]),
    ).toEqual([
      ['run_1:1', 'error', null],
      ['run_1:2', 'success', 'found'],
    ]);
  });

  it('hides an old failed run this page never saw stream, because it is old — not because it failed', () => {
    const oldFailed = runFixture('run_old_f', {
      status: 'failed',
      createdAtMs: 1,
      error: { code: 'model_error', message: 'gone' },
    });
    const items = buildTranscript({
      messages: [message('u1', 'User', 'hi', {}, 100)],
      runs: [emptyLiveRun(oldFailed)],
    });

    expect(items.map((item) => item.key)).toEqual(['u1']);
  });

  it('keeps same-anchor outcome inserts in the order they were given', () => {
    // buildTranscript's own contract does not require a pre-deduplicated
    // `runs` list (mergeSessionRuns is what normally deduplicates before
    // this is called); if a caller passes the same run twice — e.g. a
    // stale copy from a race between the live stream and a ledger refetch
    // — both outcome inserts share the same anchor and must not flip
    // relative order.
    const first = runFixture('run_dup', {
      status: 'failed',
      startedAtMs: 1,
      error: { code: 'model_error', message: 'first' },
    });
    const staleCopy = {
      ...first,
      error: { code: 'model_error', message: 'stale' },
    };
    const items = buildTranscript({
      messages: [message('u1', 'User', 'go', { runId: 'run_dup' }, 1)],
      runs: [emptyLiveRun(first), emptyLiveRun(staleCopy)],
    });

    expect(items.map((item) => item.key)).toEqual([
      'u1',
      'outcome:run_dup',
      'outcome:run_dup',
    ]);
    expect(items[1].kind === 'outcome' && items[1].run.error?.message).toBe(
      'first',
    );
    expect(items[2].kind === 'outcome' && items[2].run.error?.message).toBe(
      'stale',
    );
  });

  it('collapses revised drafts and credits delegated turns to their author', () => {
    const items = buildTranscript({
      delegatedBy: 'Nova',
      messages: [
        message(
          'u1',
          'User',
          'Task requested by agent Nova (agent-main). Return the result and any blockers. Do not pass it on.\n\nCompare vendors',
        ),
        message('a1', 'Assistant', 'Draft one', { revised: true }),
        message('a2', 'Assistant', 'Final comparison'),
      ],
    });

    expect(kinds(items)).toEqual(['delegated', 'revised', 'message']);
    const delegated = items[0];
    expect(delegated.kind === 'delegated' && delegated.from).toBe('Nova');
    expect(
      delegated.kind === 'delegated' && delegated.message.content.text,
    ).toBe('Compare vendors');
  });

  it('places the trimmed divider after the dropped-through message, or first', () => {
    const messages = [
      message('m1', 'User', 'old'),
      message('m2', 'Assistant', 'old reply'),
      message('m3', 'User', 'new'),
    ];

    expect(kinds(buildTranscript({ messages, trimmedThrough: 'm2' }))).toEqual([
      'message',
      'message',
      'trimmed',
      'message',
    ]);
    expect(
      kinds(buildTranscript({ messages, trimmedThrough: 'older' })),
    ).toEqual(['trimmed', 'message', 'message', 'message']);
  });

  it('shows uncommitted runs at the end and outcomes after committed ones', () => {
    const failed = runFixture('run_f', {
      status: 'failed',
      startedAtMs: 2,
      finishedAtMs: 3,
      error: { code: 'model_error', message: 'provider unavailable' },
    });
    const done = runFixture('run_d', { status: 'completed', startedAtMs: 4 });
    const cancelledEarly = runFixture('run_c', {
      status: 'cancelled',
      createdAtMs: 5,
    });
    const interrupted = runFixture('run_i', {
      status: 'interrupted',
      createdAtMs: 6,
      error: { code: 'restart_before_start', message: 'restarted' },
    });
    const oldDone = runFixture('run_o', {
      status: 'completed',
      createdAtMs: 0,
    });
    const active = runFixture('run_a', { status: 'running', createdAtMs: 7 });
    const queued = runFixture('run_q', { createdAtMs: 8 });

    const items = buildTranscript({
      messages: [
        message('u1', 'User', 'first', { runId: 'run_f' }, 1),
        message('u2', 'User', 'second', { runId: 'run_d' }, 4),
        message('a2', 'Assistant', 'answer', { runId: 'run_d' }, 4),
      ],
      runs: [
        emptyLiveRun(oldDone),
        emptyLiveRun(failed),
        emptyLiveRun(done),
        emptyLiveRun(cancelledEarly),
        emptyLiveRun(interrupted),
        emptyLiveRun(active),
        emptyLiveRun(queued),
      ],
      pending: [{ key: 'k1', text: 'next', createdAtMs: 9, status: 'sending' }],
    });

    expect(items.map((item) => item.key)).toEqual([
      'u1',
      'outcome:run_f',
      'u2',
      'a2',
      'run:run_i',
      'outcome:run_i',
      'run:run_a',
      'run:run_q',
      'pending:k1',
    ]);
  });

  it('places a finished run with nothing committed where it happened', () => {
    const failed = runFixture('run_f', {
      status: 'failed',
      createdAtMs: 5,
      startedAtMs: 5,
      finishedAtMs: 6,
      error: { code: 'model_error', message: 'provider unavailable' },
    });
    const interrupted = runFixture('run_i', {
      status: 'interrupted',
      createdAtMs: 12,
      error: { code: 'restart_before_start', message: 'restarted' },
    });
    const active = runFixture('run_a', { status: 'running', createdAtMs: 3 });
    const items = buildTranscript({
      messages: [
        message('u1', 'User', 'first', { runId: 'run_1' }, 1),
        message('a1', 'Assistant', 'reply', { runId: 'run_1' }, 2),
        message('u2', 'User', 'second', { runId: 'run_2' }, 10),
        message('a2', 'Assistant', 'reply', { runId: 'run_2' }, 11),
      ],
      runs: [
        emptyLiveRun(active),
        emptyLiveRun(failed),
        emptyLiveRun(interrupted),
      ],
    });

    expect(items.map((item) => item.key)).toEqual([
      'u1',
      'a1',
      'run:run_f',
      'outcome:run_f',
      'u2',
      'a2',
      'run:run_i',
      'outcome:run_i',
      // A run still going stays at the end, whenever it was accepted.
      'run:run_a',
    ]);
  });

  it('places a run older than the loaded page only once no older page is left', () => {
    const failed = runFixture('run_f', {
      status: 'failed',
      createdAtMs: 1,
      error: { code: 'model_error', message: 'gone' },
    });
    const history = buildHistory({
      messages: [message('u1', 'User', 'hi', {}, 100)],
    });

    expect(
      placeRuns(history, { runs: [emptyLiveRun(failed)] }).map(
        (item) => item.key,
      ),
    ).toEqual(['u1']);
    expect(
      placeRuns(history, {
        runs: [emptyLiveRun(failed)],
        olderHistory: false,
      }).map((item) => item.key),
    ).toEqual(['run:run_f', 'outcome:run_f', 'u1']);
  });

  it('keeps the history’s own items when placing runs', () => {
    const history = buildHistory({
      messages: [message('u1', 'User', 'hi', {}, 1)],
    });
    const items = placeRuns(history, {
      runs: [emptyLiveRun(runFixture('run_a', { status: 'running' }))],
    });

    expect(items[0]).toBe(history.items[0]);
    expect(history.items).toHaveLength(1);
  });

  it('keeps a finished run it saw stream until its messages arrive', () => {
    const done = runFixture('run_1', { status: 'completed', startedAtMs: 1 });
    const live = {
      ...emptyLiveRun(done),
      steps: [{ stepId: 'run_1:1', text: 'Streamed', textOffset: 0 }],
    };

    expect(kinds(buildTranscript({ messages: [], runs: [live] }))).toEqual([
      'run',
    ]);
    expect(
      kinds(
        buildTranscript({
          messages: [
            message('a1', 'Assistant', 'Streamed', { runId: 'run_1' }),
          ],
          runs: [live],
        }),
      ),
    ).toEqual(['message']);
  });

  it('labels a stopped run only through its committed partial reply', () => {
    const stopped = runFixture('run_s', {
      status: 'cancelled',
      startedAtMs: 1,
    });
    const items = buildTranscript({
      messages: [
        message('u1', 'User', 'go', { runId: 'run_s' }),
        message('a1', 'Assistant', 'Half', { runId: 'run_s', stopped: true }),
      ],
      runs: [emptyLiveRun(stopped)],
    });

    expect(kinds(items)).toEqual(['message', 'message']);
  });
});

describe('tool steps', () => {
  it('names helpers from their arguments and results', () => {
    const items = buildTranscript({
      messages: [
        message('a1', 'Assistant', '', {
          runId: 'run_1',
          toolCalls: [
            {
              id: 'h1',
              name: 'spawn_helper',
              args: { name: 'Researcher', task: 'find vendors' },
            },
            {
              id: 'd1',
              name: 'delegate_to_agent',
              args: { agent_id: 'agent-ops', task: 'book' },
            },
          ],
        }),
        message('t1', 'Tool', '{"agentId":"helper-7","status":"success"}', {
          runId: 'run_1',
          toolCallId: 'h1',
        }),
      ],
    });
    const block = items[0];

    expect(
      block.kind === 'tools' && block.steps.map((step) => step.helper),
    ).toEqual([
      { label: 'Researcher', agentId: 'helper-7' },
      { label: 'agent-ops', agentId: 'agent-ops' },
    ]);
  });

  it('reads live cards the way it reads stored calls', () => {
    const steps = liveToolSteps({
      ...emptyLiveRun(runFixture('run_1', { status: 'running' })),
      tools: [
        {
          stepId: 'run_1:1',
          toolCallId: 'call_1',
          name: 'web_search',
          argumentsPreview: '{"query":"cheap flights"}',
          argumentsTruncated: false,
          status: 'running',
          durationMs: null,
          resultPreview: null,
          truncated: false,
        },
      ],
    });

    expect(steps).toEqual([
      expect.objectContaining({
        name: 'web_search',
        argumentsPreview: 'query: cheap flights',
        status: 'running',
        result: null,
        runId: 'run_1',
      }),
    ]);
  });

  it('summarizes arguments on one short line', () => {
    expect(argumentsSummary({ path: 'notes.md', lines: [1, 2] })).toBe(
      'path: notes.md, lines: [1,2]',
    );
    expect(argumentsSummary({})).toBe('');
    expect(argumentsSummary({ text: 'x'.repeat(200) })).toHaveLength(120);
    expect(previewSummary('{"query": "cut off')).toBe('{"query": "cut off');
    expect(delegatedTaskText('plain task')).toBe('plain task');
    expect(formatElapsed(400)).toBe('<1s');
    expect(formatElapsed(4_400)).toBe('4s');
  });
});

describe('mergeSessionRuns', () => {
  it('prefers the stream’s view and takes a finish only the ledger saw', () => {
    const running = runFixture('run_1', { status: 'running', createdAtMs: 2 });
    const live = {
      ...emptyLiveRun(running),
      steps: [{ stepId: 'run_1:1', text: 'Hi', textOffset: 0 }],
    };
    const finished = { ...running, status: 'failed' as const };
    const other = runFixture('run_0', {
      status: 'interrupted',
      createdAtMs: 1,
    });

    const merged = mergeSessionRuns([live], [finished, other]);

    expect(merged.map((item) => item.run.id)).toEqual(['run_0', 'run_1']);
    expect(merged[1].run.status).toBe('failed');
    expect(merged[1].steps[0].text).toBe('Hi');
    expect(mergeSessionRuns([live], [running])[0]).toBe(live);
  });

  it('prefers the more advanced status when live and ledger are both mid-flight', () => {
    const queued = runFixture('run_1', { status: 'queued', createdAtMs: 1 });
    const staleQueuedLive = emptyLiveRun(queued);
    const ledgerRunning = { ...queued, status: 'running' as const };

    // A stale live `queued` snapshot must not shadow the ledger's `running`
    // (it would otherwise still show "Queued" with a Cancel button).
    expect(
      mergeSessionRuns([staleQueuedLive], [ledgerRunning])[0].run.status,
    ).toBe('running');

    // The reverse never regresses a fresher live status back down.
    const runningLive = emptyLiveRun({ ...queued, status: 'running' });
    expect(mergeSessionRuns([runningLive], [queued])[0].run.status).toBe(
      'running',
    );

    // Running and awaiting approval are both in flight: the stream's view
    // wins, so a stale ledger read never puts a resumed run back to
    // "awaiting approval" (M4 Review Focus 5).
    const awaitingLedger = { ...queued, status: 'awaiting_approval' as const };
    expect(
      mergeSessionRuns([runningLive], [awaitingLedger])[0].run.status,
    ).toBe('running');
    expect(
      mergeSessionRuns(
        [emptyLiveRun(awaitingLedger)],
        [{ ...queued, status: 'running' as const }],
      )[0].run.status,
    ).toBe('awaiting_approval');
    expect(
      mergeSessionRuns([staleQueuedLive], [awaitingLedger])[0].run.status,
    ).toBe('awaiting_approval');
  });
});

describe('the note after a fallback', () => {
  const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2 };
  const fallbackStep = (stepId: string, reason = 'was rate limited') => ({
    stepId,
    usage,
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    fallbackReason: reason,
  });
  const completed = (
    steps: LiveRun['run']['steps'],
    replyMessageId = 'reply',
  ) =>
    emptyLiveRun(
      runFixture('run-1', {
        status: 'completed',
        startedAtMs: 1,
        model: 'gpt-5',
        provider: 'openai',
        replyMessageId,
        steps,
      }),
    );
  const reply = (stepId = 'run-1:1') =>
    message('reply', 'Assistant', 'Done.', { runId: 'run-1', stepId });
  const notes = (items: TranscriptItem[]) =>
    items.flatMap((item) => (item.kind === 'model-note' ? [item.text] : []));

  it('shows which model answered after a fallback', () => {
    const items = buildTranscript({
      messages: [message('ask', 'User', 'Hi', { runId: 'run-1' }), reply()],
      runs: [completed([fallbackStep('run-1:1')])],
    });
    expect(kinds(items)).toEqual(['message', 'message', 'model-note']);
    expect(notes(items)).toEqual([
      'Answered by anthropic claude-sonnet-5-5 because gpt-5 was rate limited.',
    ]);
  });

  it('shows nothing for a run the primary answered', () => {
    const items = buildTranscript({
      messages: [reply()],
      runs: [completed([{ stepId: 'run-1:1', usage }])],
    });
    expect(notes(items)).toEqual([]);
  });

  it('says it once while the run stays on the fallback', () => {
    const items = buildTranscript({
      messages: [
        message('calls', 'Assistant', '', {
          runId: 'run-1',
          stepId: 'run-1:1',
          toolCalls: [{ id: 'c1', name: 'calculate', args: {} }],
        }),
        message('result', 'Tool', '4', {
          runId: 'run-1',
          stepId: 'run-1:1',
          toolCallId: 'c1',
          toolStatus: 'success',
        }),
        reply('run-1:2'),
      ],
      runs: [completed([fallbackStep('run-1:1'), fallbackStep('run-1:2')])],
    });
    expect(notes(items)).toHaveLength(1);
    // Placed after the tool work of the step that fell back, before the reply.
    expect(kinds(items)).toEqual(['tools', 'model-note', 'message']);
  });

  it('says it again when the reason changes', () => {
    const items = buildTranscript({
      messages: [
        message('calls', 'Assistant', 'Checking', {
          runId: 'run-1',
          stepId: 'run-1:1',
        }),
        reply('run-1:2'),
      ],
      runs: [
        completed([
          fallbackStep('run-1:1'),
          fallbackStep('run-1:2', 'was overloaded'),
        ]),
      ],
    });
    expect(notes(items)).toEqual([
      'Answered by anthropic claude-sonnet-5-5 because gpt-5 was rate limited.',
      'Answered by anthropic claude-sonnet-5-5 because gpt-5 was overloaded.',
    ]);
  });

  it('says it again when a primary step came between', () => {
    const items = buildTranscript({
      messages: [
        message('one', 'Assistant', 'Checking', {
          runId: 'run-1',
          stepId: 'run-1:1',
        }),
        message('two', 'Assistant', 'Still checking', {
          runId: 'run-1',
          stepId: 'run-1:2',
        }),
        reply('run-1:3'),
      ],
      runs: [
        completed([
          fallbackStep('run-1:1'),
          { stepId: 'run-1:2', usage },
          fallbackStep('run-1:3'),
        ]),
      ],
    });
    expect(notes(items)).toEqual([
      'Answered by anthropic claude-sonnet-5-5 because gpt-5 was rate limited.',
      'Answered by anthropic claude-sonnet-5-5 because gpt-5 was rate limited.',
    ]);
  });

  it('shows the note of a run still streaming, from its live event', () => {
    const live: LiveRun = {
      ...emptyLiveRun(
        runFixture('run-1', {
          status: 'running',
          startedAtMs: 1,
          model: 'gpt-5',
          provider: 'openai',
        }),
      ),
      steps: [{ stepId: 'run-1:1', text: 'Working', textOffset: 0 }],
      fallbacks: [
        {
          stepId: 'run-1:1',
          provider: 'anthropic',
          model: 'claude-sonnet-5-5',
          reason: 'was out of credit',
          primary: { provider: 'openai', model: 'gpt-5' },
        },
      ],
    };
    const items = buildTranscript({ messages: [], runs: [live] });
    expect(kinds(items)).toEqual(['run', 'model-note']);
    expect(notes(items)).toEqual([
      'Answered by anthropic claude-sonnet-5-5 because gpt-5 was out of credit.',
    ]);
  });
});

describe('automation messages in the main chat', () => {
  const metadata = {
    kind: 'automation',
    automationId: 'rem',
    automationName: 'Call the bank',
    reminder: true,
    body: 'Their cut-off is 3:00 PM.',
    delivery: 'main',
    runId: 'run-1',
    firedAtMs: 5,
  };

  it('turns an assistant message with automation metadata into a card item', () => {
    const items = buildTranscript({
      messages: [
        message('hi', 'User', 'Hello'),
        message('card', 'Assistant', 'written for the model', metadata),
      ],
    });
    expect(items.map((item) => item.kind)).toEqual(['message', 'automation']);
    expect(items[1]).toMatchObject({
      kind: 'automation',
      key: 'card',
      meta: { kind: 'automation', automationName: 'Call the bank' },
    });
  });

  it('turns a Discord note into an item too', () => {
    const items = buildTranscript({
      messages: [
        message('note', 'Assistant', 'text', {
          kind: 'automationNote',
          automationId: 'weekly',
          automationName: 'Weekly review',
          body: 'full text',
          delivery: 'discord',
          destinationLabel: '#home',
          runId: 'run-2',
          firedAtMs: 6,
        }),
      ],
    });
    expect(items[0]).toMatchObject({
      kind: 'automation',
      meta: { kind: 'automationNote', destinationLabel: '#home' },
    });
  });

  it('keeps an ordinary reply, and the same metadata on a user message, as messages', () => {
    const items = buildTranscript({
      messages: [
        message('reply', 'Assistant', 'Sure.'),
        message('odd', 'User', 'text', metadata),
        message('broken', 'Assistant', 'text', { kind: 'automation' }),
      ],
    });
    expect(items.map((item) => item.kind)).toEqual([
      'message',
      'message',
      'message',
    ]);
  });
});
