import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DaemonConnectionError, DaemonHttpError } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import { runFixture } from '../test/live';
import {
  SEND_RETRY_DELAYS_MS,
  isRetryableSendError,
  useSessionSends,
  type NewSessionSend,
} from './useSessionSends';

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function message(key: string, sessionId = 'chat:1'): NewSessionSend {
  return {
    key,
    agentId: 'agent-main',
    sessionId,
    conversation: `agent-main\u0000session:${sessionId}`,
    text: `text ${key}`,
    mode: 'queue',
    telegram: false,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('isRetryableSendError', () => {
  it('retries only failures a retry can fix', () => {
    expect(
      isRetryableSendError(new DaemonConnectionError('', new Error('down'))),
    ).toBe(true);
    for (const status of [408, 502, 504])
      expect(isRetryableSendError(new DaemonHttpError(status, null))).toBe(
        true,
      );
    for (const status of [400, 409, 429, 503])
      expect(isRetryableSendError(new DaemonHttpError(status, null))).toBe(
        false,
      );
    expect(isRetryableSendError(new Error('boom'))).toBe(false);
  });
});

describe('useSessionSends', () => {
  it('queues a spoken plan separately and never restores a live Talk permission', async () => {
    const start = vi.spyOn(daemon, 'startRun').mockResolvedValue({
      run: runFixture('planned', { status: 'queued', plan: true }),
    });
    const onAccepted = vi.fn();
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted, onFailed: vi.fn() }),
    );
    act(() =>
      result.current.send({
        ...message('spoken-correction'),
        spoken: true,
        mode: 'steer',
        plan: true,
      }),
    );
    expect(start).toHaveBeenCalledWith(
      'agent-main',
      'chat:1',
      {
        text: 'text spoken-correction',
        spoken: true,
        mode: 'queue',
        plan: true,
        timeZone: expect.any(String),
      },
      'spoken-correction',
    );
    expect(
      JSON.parse(sessionStorage.getItem('animaos.pendingSends') ?? '[]')[0],
    ).not.toHaveProperty('spoken');
    await waitFor(() => expect(onAccepted).toHaveBeenCalledOnce());
    expect(result.current.sends).toEqual([]);
  });

  it('restores a Plan input with its original key across reload and rejects malformed modes', () => {
    const gate = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
    const start = vi.spyOn(daemon, 'startRun').mockReturnValue(gate.promise);
    const view = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn() }),
    );
    act(() => view.result.current.send({ ...message('plan'), plan: true }));
    const [saved] = JSON.parse(sessionStorage.getItem('animaos.pendingSends')!);
    expect(saved).toMatchObject({ key: 'plan', text: 'text plan', plan: true });
    view.unmount();
    sessionStorage.setItem(
      'animaos.pendingSends',
      JSON.stringify([saved, { ...saved, key: 'malformed', plan: 'true' }]),
    );
    const onRestore = vi.fn();
    renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn(), onRestore }),
    );
    expect(onRestore).toHaveBeenCalledExactlyOnceWith(saved);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('offers an outcome send for reload recovery with its exact scope and criteria, without dispatch', () => {
    const outcome = {
      criteria: [
        {
          id: 'result',
          kind: 'file_text',
          path: 'reports/summary.txt',
          contains: 'Ready',
        },
        { id: 'saved', kind: 'file_exists', path: 'reports/totals.csv' },
        { id: 'sources', kind: 'source_coverage' },
      ],
      maxCorrections: 1,
      acceptance: 'owner_required',
    };
    sessionStorage.setItem(
      'animaos.pendingSends',
      JSON.stringify([
        {
          key: 'outcome',
          text: 'Prepare it',
          conversation: 'agent-main\u0000session:chat:1',
          createdAtMs: 1,
          agentId: 'agent-main',
          sessionId: 'chat:1',
          outcome,
        },
      ]),
    );
    const onRestore = vi.fn();
    const startRun = vi.spyOn(daemon, 'startRun');
    renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn(), onRestore }),
    );
    expect(onRestore).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'outcome',
        outcome,
        agentId: 'agent-main',
        sessionId: 'chat:1',
      }),
    );
    expect(startRun).not.toHaveBeenCalled();
  });

  it('rejects malformed or foreign recovered criteria and never attaches criteria to a steer', async () => {
    const base = {
      key: 'outcome',
      text: 'Prepare it',
      conversation: 'agent-main\u0000session:chat:1',
      createdAtMs: 1,
      agentId: 'agent-main',
      sessionId: 'chat:1',
    };
    const outcome = {
      criteria: [
        { id: 'result', kind: 'response_text' as const, contains: 'Ready' },
      ],
    };
    sessionStorage.setItem(
      'animaos.pendingSends',
      JSON.stringify([
        { ...base, outcome: { criteria: [] } },
        { ...base, sessionId: 'foreign', outcome },
      ]),
    );
    const onRestore = vi.fn();
    const onFailed = vi.fn();
    const startRun = vi.spyOn(daemon, 'startRun');
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed, onRestore }),
    );
    expect(onRestore).not.toHaveBeenCalled();
    await act(async () =>
      result.current.send({
        ...message('steer-outcome'),
        mode: 'steer',
        outcome,
      }),
    );
    await act(async () => {
      result.current.send({
        ...message('other-outcome'),
        sessionId: 'chat:other',
        outcome,
      });
      result.current.send({
        ...message('browser-outcome'),
        browserSelection: { policyId: 'limited', selectedInputIds: [] },
        outcome,
      });
    });
    expect(startRun).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenCalledTimes(3);
  });
  it('retains exact criteria through same-key transport retries', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const startRun = vi
      .spyOn(daemon, 'startRun')
      .mockRejectedValue(new DaemonConnectionError('', new Error('down')));
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn() }),
    );
    const outcome = {
      criteria: [
        { id: 'result', kind: 'response_text' as const, contains: 'Ready' },
      ],
      maxCorrections: 1,
    };
    await act(async () =>
      result.current.send({ ...message('outcome-key'), outcome }),
    );
    outcome.criteria[0].contains = 'Changed after send';
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(
      startRun.mock.calls.map(([, , input, key]) => [input.outcome, key]),
    ).toEqual([
      [
        {
          criteria: [
            { id: 'result', kind: 'response_text', contains: 'Ready' },
          ],
          maxCorrections: 1,
        },
        'outcome-key',
      ],
      [
        {
          criteria: [
            { id: 'result', kind: 'response_text', contains: 'Ready' },
          ],
          maxCorrections: 1,
        },
        'outcome-key',
      ],
    ]);
    expect(
      JSON.parse(sessionStorage.getItem('animaos.pendingSends')!)[0].outcome,
    ).toEqual({
      criteria: [{ id: 'result', kind: 'response_text', contains: 'Ready' }],
      maxCorrections: 1,
    });
  });
  it('does not restore retired scoped sends or silently drop a retired outcome', () => {
    const base = {
      key: 'saved',
      text: 'Rewrite',
      conversation: 'agent-main\u0000session:chat:1',
      createdAtMs: 1,
      agentId: 'agent-main',
      sessionId: 'chat:1',
    };
    sessionStorage.setItem(
      'animaos.pendingSends',
      JSON.stringify([
        { ...base, documentEditContext: { version: 1 } },
        { ...base, text: 'Rewrite\nBEGIN_PREVIEW_EDIT_CONTEXT\n{}' },
        {
          ...base,
          outcome: {
            criteria: [
              {
                id: 'old',
                kind: 'document',
                path: 'saved.docx',
                check: 'complete_rendering',
              },
            ],
          },
        },
      ]),
    );
    const onRestore = vi.fn();
    const startRun = vi.spyOn(daemon, 'startRun');
    renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn(), onRestore }),
    );
    expect(onRestore).not.toHaveBeenCalled();
    expect(startRun).not.toHaveBeenCalled();
  });

  it('carries one explicit browser selection without persisting browser authority for reload', async () => {
    const gate = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
    const startRun = vi.spyOn(daemon, 'startRun').mockReturnValue(gate.promise);
    const { result, unmount } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn() }),
    );
    await act(async () =>
      result.current.send({
        ...message('browser-key'),
        browserSelection: {
          policyId: 'quotes',
          profileId: 'dedicated-account',
          selectedInputIds: ['att-input'],
        },
      }),
    );
    expect(startRun).toHaveBeenCalledWith(
      'agent-main',
      'chat:1',
      expect.objectContaining({
        browserSelection: {
          policyId: 'quotes',
          profileId: 'dedicated-account',
          selectedInputIds: ['att-input'],
        },
      }),
      'browser-key',
    );
    const saved = JSON.parse(
      sessionStorage.getItem('animaos.pendingSends') ?? '[]',
    );
    expect(saved).toHaveLength(1);
    expect(saved[0]).not.toHaveProperty('browserSelection');
    unmount();
    const onRestore = vi.fn();
    const restored = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn(), onRestore }),
    );
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore.mock.calls[0][0]).not.toHaveProperty('browserSelection');
    expect(startRun).toHaveBeenCalledTimes(1);
    restored.unmount();
    await act(async () => gate.resolve({ run: runFixture('browser-run') }));
  });
  it('keeps ordered attachment IDs and safe metadata through retries and manual recovery', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const attachment = {
      id: 'att_1',
      name: 'brief.txt',
      mime: 'text/plain',
      size: 4,
      kind: 'text' as const,
      path: 'attachments/brief.txt',
      createdAtMs: 1,
    };
    const failure = new DaemonConnectionError('', new Error('down'));
    const startRun = vi.spyOn(daemon, 'startRun').mockRejectedValue(failure);
    const onFailed = vi.fn();
    const { result, unmount } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed }),
    );
    await act(async () =>
      result.current.send({
        ...message('with-files'),
        text: '',
        attachmentIds: ['att_2', 'att_1'],
        skill: 'notes',
        attachments: [
          {
            ...attachment,
            previewUrl: 'blob:secret',
            data: 'private',
          } as typeof attachment,
        ],
      }),
    );
    const saved = JSON.parse(
      sessionStorage.getItem('animaos.pendingSends') ?? 'null',
    )[0];
    expect(saved).toMatchObject({
      agentId: 'agent-main',
      sessionId: 'chat:1',
      attachmentIds: ['att_2', 'att_1'],
      attachments: [attachment],
      skill: 'notes',
    });
    expect(JSON.stringify(saved)).not.toMatch(/blob:|private/);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(
      startRun.mock.calls.map(([, , input, key]) => [input.attachmentIds, key]),
    ).toEqual([
      [['att_2', 'att_1'], 'with-files'],
      [['att_2', 'att_1'], 'with-files'],
    ]);
    unmount();
    const onRestore = vi.fn();
    renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed, onRestore }),
    );
    expect(onRestore).toHaveBeenCalledWith(
      expect.objectContaining({
        attachmentIds: ['att_2', 'att_1'],
        attachments: [attachment],
      }),
    );
    expect(startRun).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed attachment recovery and bounds recovered messages', () => {
    const base = {
      key: 'r',
      text: 'restore',
      conversation: 'agent-main\u0000session:chat:1',
      createdAtMs: 1,
      agentId: 'agent-main',
      sessionId: 'chat:1',
    };
    sessionStorage.setItem(
      'animaos.pendingSends',
      JSON.stringify([
        { ...base, attachmentIds: ['same', 'same'] },
        {
          ...base,
          attachmentIds: Array.from({ length: 11 }, (_, i) => `att_${i}`),
        },
        { ...base, attachmentIds: ['bad\u200B'] },
        { ...base, attachmentIds: ['att_1'], attachments: [{ id: 'att_1' }] },
        { ...base, attachmentIds: ['att_1'], sessionId: 'another' },
        { ...base, text: 'x'.repeat(200001) },
      ]),
    );
    const onRestore = vi.fn();
    renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn(), onRestore }),
    );
    expect(onRestore).not.toHaveBeenCalled();
  });
  it('sends a skill message with its skill', async () => {
    const startRun = vi.spyOn(daemon, 'startRun').mockResolvedValue({
      run: runFixture('run_1'),
    });
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn() }),
    );

    act(() => result.current.send({ ...message('k1'), skill: 'notes' }));

    await waitFor(() =>
      expect(startRun).toHaveBeenCalledWith(
        'agent-main',
        'chat:1',
        {
          text: 'text k1',
          mode: 'queue',
          skill: 'notes',
          timeZone: expect.any(String),
        },
        'k1',
      ),
    );
  });

  it('sends one message at a time per session, in the order written', async () => {
    const first = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
    const startRun = vi
      .spyOn(daemon, 'startRun')
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ run: runFixture('run_2') });
    const onAccepted = vi.fn();
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted, onFailed: vi.fn() }),
    );

    act(() => {
      result.current.send(message('a'));
      result.current.send(message('b'));
      result.current.send(message('c', 'chat:2'));
    });

    expect(
      startRun.mock.calls.map(([, sessionId, , key]) => [sessionId, key]),
    ).toEqual([
      ['chat:1', 'a'],
      ['chat:2', 'c'],
    ]);
    await waitFor(() =>
      expect(result.current.sends.map((send) => send.key)).toEqual(['a', 'b']),
    );
    await act(async () => first.resolve({ run: runFixture('run_1') }));
    await waitFor(() => expect(startRun).toHaveBeenCalledTimes(3));
    expect(startRun.mock.calls[2][3]).toBe('b');
    await waitFor(() => expect(result.current.sends).toEqual([]));
    expect(onAccepted.mock.calls.map(([send]) => send.key)).toEqual([
      'c',
      'a',
      'b',
    ]);
  });

  it('retries a send that may not have arrived with its key, then gives up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const failure = new DaemonConnectionError('', new Error('down'));
    const startRun = vi.spyOn(daemon, 'startRun').mockRejectedValue(failure);
    const onFailed = vi.fn();
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed }),
    );

    act(() => result.current.send(message('k')));
    await waitFor(() => expect(result.current.sends[0]?.failures).toBe(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        SEND_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0),
      );
    });

    await waitFor(() => expect(onFailed).toHaveBeenCalled());
    expect(startRun).toHaveBeenCalledTimes(SEND_RETRY_DELAYS_MS.length + 1);
    expect(new Set(startRun.mock.calls.map(([, , , key]) => key))).toEqual(
      new Set(['k']),
    );
    expect(onFailed).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'k', failures: 3 }),
      failure,
    );
    expect(result.current.sends).toEqual([]);
  });

  it('waits 1, 2, then 4 seconds before each retry', async () => {
    vi.useFakeTimers();
    const startRun = vi
      .spyOn(daemon, 'startRun')
      .mockRejectedValue(new DaemonHttpError(502, null));
    const onFailed = vi.fn();
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed }),
    );
    const elapse = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });

    act(() => result.current.send(message('k')));
    await elapse(0);
    for (const [index, delay] of SEND_RETRY_DELAYS_MS.entries()) {
      await elapse(delay - 1);
      expect(startRun).toHaveBeenCalledTimes(index + 1);
      await elapse(1);
      expect(startRun).toHaveBeenCalledTimes(index + 2);
    }
    expect(onFailed).toHaveBeenCalledTimes(1);
  });

  it('gives an answer from the daemon back at once', async () => {
    const refused = new DaemonHttpError(429, {
      error:
        'This companion already has 8 queued messages; wait for one to start',
    });
    const startRun = vi.spyOn(daemon, 'startRun').mockRejectedValue(refused);
    const onFailed = vi.fn();
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed }),
    );

    act(() => result.current.send(message('k')));

    await waitFor(() =>
      expect(onFailed).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'k' }),
        refused,
      ),
    );
    expect(startRun).toHaveBeenCalledTimes(1);
  });

  it('keeps a steer until the run it joined applies it', async () => {
    vi.spyOn(daemon, 'startRun').mockResolvedValue({
      run: runFixture('run_1', { status: 'running' }),
      steer: { status: 'pending' },
    });
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn() }),
    );

    act(() => result.current.send({ ...message('s'), mode: 'steer' }));
    await waitFor(() =>
      expect(result.current.sends[0]?.steeringRunId).toBe('run_1'),
    );
    act(() => result.current.settle('s'));
    expect(result.current.sends).toEqual([]);
  });

  it('keeps a retried steer that the daemon answers as a steer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // The first attempt joined the run, but its answer was lost.
    vi.spyOn(daemon, 'startRun')
      .mockRejectedValueOnce(new DaemonConnectionError('', new Error('down')))
      .mockResolvedValue({
        run: runFixture('run_1', { status: 'running' }),
        steer: { status: 'pending' },
      });
    const onAccepted = vi.fn();
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted, onFailed: vi.fn() }),
    );

    act(() => result.current.send({ ...message('s'), mode: 'steer' }));
    await waitFor(() => expect(result.current.sends[0]?.failures).toBe(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEND_RETRY_DELAYS_MS[0]);
    });

    await waitFor(() =>
      expect(result.current.sends[0]?.steeringRunId).toBe('run_1'),
    );
    expect(result.current.sends.map((send) => send.key)).toEqual(['s']);
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it('forgets a deleted companion’s sends without reporting them', async () => {
    const first = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
    const startRun = vi
      .spyOn(daemon, 'startRun')
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ run: runFixture('run_2') });
    const onAccepted = vi.fn();
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted, onFailed: vi.fn() }),
    );

    act(() => {
      result.current.send(message('a'));
      result.current.send(message('b'));
    });
    act(() => result.current.forgetAgent('agent-main'));
    expect(result.current.sends).toEqual([]);
    await act(async () => first.resolve({ run: runFixture('run_1') }));

    expect(onAccepted).not.toHaveBeenCalled();
    expect(startRun).toHaveBeenCalledTimes(1);
    // The session is free again for the next message.
    await act(async () => result.current.send(message('c')));
    expect(startRun).toHaveBeenCalledTimes(2);
    expect(onAccepted.mock.calls.map(([send]) => send.key)).toEqual(['c']);
  });

  it('persists each unaccepted send, and drops it once the daemon accepts it (S3b-A)', async () => {
    const first = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
    vi.spyOn(daemon, 'startRun').mockReturnValue(first.promise);
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn() }),
    );

    act(() => result.current.send(message('a')));
    expect(
      JSON.parse(sessionStorage.getItem('animaos.pendingSends') ?? 'null'),
    ).toEqual([
      {
        key: 'a',
        text: 'text a',
        conversation: 'agent-main\u0000session:chat:1',
        createdAtMs: expect.any(Number),
      },
    ]);

    await act(async () => first.resolve({ run: runFixture('run_1') }));
    await waitFor(() => expect(result.current.sends).toEqual([]));
    expect(sessionStorage.getItem('animaos.pendingSends')).toBeNull();
  });

  it('does not save a steer the daemon already accepted, so a reload never offers it again', async () => {
    vi.spyOn(daemon, 'startRun').mockResolvedValue({
      run: runFixture('run_1', { status: 'running' }),
      steer: { status: 'pending' },
    });
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn() }),
    );

    act(() => result.current.send({ ...message('s'), mode: 'steer' }));
    await waitFor(() =>
      expect(result.current.sends[0]?.steeringRunId).toBe('run_1'),
    );
    // The bubble stays on the page until the run applies it, but the daemon
    // holds the steer now, so nothing is saved for a reload to restore.
    expect(sessionStorage.getItem('animaos.pendingSends')).toBeNull();
  });

  it('restores a send left over from a previous load to the recovery panel, its key reused (S3b-A)', () => {
    sessionStorage.setItem(
      'animaos.pendingSends',
      JSON.stringify([
        {
          key: 'r',
          text: 'still retrying',
          conversation: 'agent-main\u0000session:chat:1',
          createdAtMs: 1000,
        },
      ]),
    );
    const onRestore = vi.fn();
    renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn(), onRestore }),
    );

    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledWith({
      key: 'r',
      text: 'still retrying',
      conversation: 'agent-main\u0000session:chat:1',
      createdAtMs: 1000,
    });
    // Handed off once: a second mount finds nothing left to restore.
    expect(sessionStorage.getItem('animaos.pendingSends')).toBeNull();
  });

  it('never throws when session storage is blocked (S3b-A)', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    vi.spyOn(daemon, 'startRun').mockResolvedValue({ run: runFixture('r') });
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn() }),
    );

    await act(async () => {
      expect(() => result.current.send(message('a'))).not.toThrow();
    });
  });

  it('cancels a retrying send: its retry never fires and the next one goes (S3b-I)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const startRun = vi
      .spyOn(daemon, 'startRun')
      .mockRejectedValueOnce(new DaemonConnectionError('', new Error('down')))
      .mockResolvedValue({ run: runFixture('run_2') });
    const onAccepted = vi.fn();
    const onFailed = vi.fn();
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted, onFailed }),
    );

    act(() => {
      result.current.send(message('a'));
      result.current.send(message('b'));
    });
    await waitFor(() => expect(result.current.sends[0]?.failures).toBe(1));
    let cancelled: ReturnType<typeof result.current.cancel> = null;
    act(() => {
      cancelled = result.current.cancel('a');
    });
    expect(cancelled).toMatchObject({ key: 'a', text: 'text a' });
    await waitFor(() =>
      expect(onAccepted.mock.calls.map(([send]) => send.key)).toEqual(['b']),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(startRun.mock.calls.map(([, , , key]) => key)).toEqual(['a', 'b']);
    expect(onFailed).not.toHaveBeenCalled();
    expect(result.current.sends).toEqual([]);
    expect(sessionStorage.getItem('animaos.pendingSends')).toBeNull();
  });

  it('cancels a send waiting its turn without sending it, but not a steer (S3b-I)', async () => {
    const first = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
    const startRun = vi
      .spyOn(daemon, 'startRun')
      .mockReturnValueOnce(first.promise);
    const { result } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn() }),
    );

    act(() => {
      result.current.send(message('a'));
      result.current.send(message('b'));
    });
    act(() => {
      expect(result.current.cancel('b')).toMatchObject({ key: 'b' });
    });
    expect(result.current.sends.map((item) => item.key)).toEqual(['a']);
    await act(async () =>
      first.resolve({
        run: runFixture('run_1'),
        steer: { status: 'pending' },
      }),
    );
    expect(startRun).toHaveBeenCalledTimes(1);
    // A steer the daemon took is no longer the page's to cancel.
    act(() => {
      expect(result.current.cancel('a')).toBeNull();
    });
    expect(result.current.sends.map((item) => item.key)).toEqual(['a']);
    expect(result.current.cancel('missing')).toBeNull();
  });

  it('stops retrying once the page closes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const startRun = vi
      .spyOn(daemon, 'startRun')
      .mockRejectedValue(new DaemonHttpError(504, null));
    const { result, unmount } = renderHook(() =>
      useSessionSends({ onAccepted: vi.fn(), onFailed: vi.fn() }),
    );

    act(() => result.current.send(message('k')));
    await waitFor(() => expect(startRun).toHaveBeenCalledTimes(1));
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(startRun).toHaveBeenCalledTimes(1);
  });
});
