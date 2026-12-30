import { renderHook, waitFor } from '@testing-library/react';
import type { Approval, ApprovalResolution } from '@animaos/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { approvalFixture } from '../test/live';
import { daemon } from './daemon-api';
import {
  decidedForSteps,
  decidedText,
  useDecidedApprovals,
} from './decided-approvals';
import type { ToolStep } from './transcript';

afterEach(() => vi.restoreAllMocks());

function decided(
  id: string,
  resolution: Partial<ApprovalResolution> = {},
  overrides: Partial<Approval> = {},
): Approval {
  return approvalFixture(id, {
    status: 'allowed',
    resolution: {
      decision: 'allow_once',
      note: null,
      matcher: null,
      ruleId: null,
      resolvedBy: 'owner',
      resolvedAtMs: 5,
      ...resolution,
    },
    ...overrides,
  });
}

function step(overrides: Partial<ToolStep> = {}): ToolStep {
  return {
    stepId: null,
    toolCallId: 'call_1',
    name: 'bash',
    argumentsPreview: '',
    status: 'success',
    durationMs: 1,
    result: null,
    truncated: false,
    runId: 'run_1',
    helper: null,
    ...overrides,
  };
}

describe('decidedText', () => {
  it('says what the owner did, and never claims an answer they did not give', () => {
    expect(decidedText(decided('a'))).toBe('You allowed this');
    expect(decidedText(decided('auto', { resolvedBy: 'unrestricted' }))).toBe(
      'Allowed by Unrestricted mode',
    );
    expect(decidedText(decided('a', { decision: 'deny' }))).toBe('You said no');
    expect(
      decidedText(decided('a', { decision: 'deny', note: 'Use main' })),
    ).toBe('You asked for a change');
    expect(
      decidedText(decided('a', { decision: null, resolvedBy: 'stop' })),
    ).toBe('You stopped this');
    expect(
      decidedText(decided('a', { decision: null, resolvedBy: 'timeout' })),
    ).toBe('This went unanswered');
  });
});

describe('decidedForSteps', () => {
  it('gives each request to one step of its own run, call and tool', () => {
    const [one, two] = [decided('one'), decided('two')];
    expect(decidedForSteps([one, two], [step()])).toEqual([one]);
    expect(decidedForSteps([one, two], [step(), step()])).toEqual([one, two]);
    for (const other of [
      { runId: 'run_2' },
      { toolCallId: 'call_2' },
      { name: 'web_fetch' },
    ])
      expect(decidedForSteps([one], [step(other)])).toEqual([]);
  });
});

describe('useDecidedApprovals', () => {
  it('reads this chat’s answered requests, oldest first, again as each settles', async () => {
    const list = vi.spyOn(daemon, 'listApprovals').mockResolvedValue({
      approvals: [
        decided('late', {}, { createdAtMs: 9 }),
        decided('early', {}, { createdAtMs: 2 }),
        decided('elsewhere', {}, { sessionId: 'chat:2' }),
        decided('restart', { resolvedBy: 'restart' }),
      ],
      nextCursor: null,
    });
    const { result, rerender } = renderHook(
      ({ settled }: { settled: string | null }) =>
        useDecidedApprovals('agent-main', 'chat:1', settled),
      { initialProps: { settled: null as string | null } },
    );
    expect(list).not.toHaveBeenCalled();
    rerender({ settled: 'early' });
    await waitFor(() =>
      expect(result.current.map(({ id }) => id)).toEqual(['early', 'late']),
    );
    rerender({ settled: '' });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it('shows nothing when the read fails or the chat changes', async () => {
    const list = vi
      .spyOn(daemon, 'listApprovals')
      .mockResolvedValueOnce({ approvals: [decided('a')], nextCursor: null })
      .mockRejectedValue(new Error('offline'));
    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useDecidedApprovals('agent-main', id, ''),
      { initialProps: { id: 'chat:1' } },
    );
    await waitFor(() => expect(result.current).toHaveLength(1));
    rerender({ id: 'chat:2' });
    expect(result.current).toHaveLength(0);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(result.current).toHaveLength(0);
  });
});
