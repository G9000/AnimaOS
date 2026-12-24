import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonHttpError } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import { automationFixture } from '../test/automations';
import { useAutomations } from './useAutomations';

beforeEach(() => {
  vi.spyOn(daemon, 'listAutomations').mockResolvedValue([
    automationFixture('schedule-1'),
  ]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useAutomations', () => {
  it('reads the list, and again when an automation event arrives', async () => {
    const { result, rerender } = renderHook(
      (props: { version: number }) =>
        useAutomations({
          agentId: 'agent-main',
          version: props.version,
          epoch: 0,
          enabled: true,
        }),
      { initialProps: { version: 0 } },
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.automations.map((item) => item.id)).toEqual([
      'schedule-1',
    ]);
    expect(daemon.listAutomations).toHaveBeenCalledWith('agent-main', {
      signal: expect.any(AbortSignal),
    });

    rerender({ version: 1 });

    await waitFor(() =>
      expect(daemon.listAutomations).toHaveBeenCalledTimes(2),
    );
  });

  it('reads nothing while disabled or without a companion', async () => {
    const { rerender } = renderHook(
      (props: { enabled: boolean; agentId: string | null }) =>
        useAutomations({
          agentId: props.agentId,
          version: 0,
          epoch: 0,
          enabled: props.enabled,
        }),
      {
        initialProps: {
          enabled: false,
          agentId: 'agent-main' as string | null,
        },
      },
    );
    rerender({ enabled: true, agentId: null });
    expect(daemon.listAutomations).not.toHaveBeenCalled();
  });

  it('acts through the daemon, reads again, and reports refusals', async () => {
    const run = vi
      .spyOn(daemon, 'runAutomationNow')
      .mockResolvedValue(automationFixture('schedule-1', { running: true }));
    vi.spyOn(daemon, 'deleteAutomation').mockRejectedValue(
      new DaemonHttpError(409, { error: 'This automation is already running' }),
    );
    const update = vi
      .spyOn(daemon, 'updateAutomation')
      .mockResolvedValue(automationFixture('schedule-1', { enabled: false }));
    const { result } = renderHook(() =>
      useAutomations({
        agentId: 'agent-main',
        version: 0,
        epoch: 0,
        enabled: true,
      }),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    const first = result.current.runNow;

    let done = false;
    await act(async () => {
      done = await result.current.runNow(result.current.automations[0]);
    });
    expect(done).toBe(true);
    expect(run).toHaveBeenCalledWith('agent-main', 'schedule-1');
    expect(result.current.runNow).toBe(first);

    await act(async () => {
      done = await result.current.setEnabled(
        result.current.automations[0],
        false,
      );
    });
    expect(update).toHaveBeenCalledWith('agent-main', 'schedule-1', {
      enabled: false,
    });

    await act(async () => {
      done = await result.current.remove(result.current.automations[0]);
    });
    expect(done).toBe(false);
    expect(result.current.error).toBe('This automation is already running');
    expect(result.current.errorStatus).toBe(409);
    // Each action, and the 409, read the list again.
    expect(daemon.listAutomations).toHaveBeenCalledTimes(4);
  });

  it('marks a reminder done and snoozes it, reading the list again, and rejects refusals', async () => {
    const complete = vi
      .spyOn(daemon, 'completeAutomation')
      .mockResolvedValue(automationFixture('schedule-1', { doneAtMs: 5 }));
    const snooze = vi
      .spyOn(daemon, 'snoozeAutomation')
      .mockRejectedValueOnce(
        new DaemonHttpError(409, { error: 'It is not a one-time reminder' }),
      )
      .mockResolvedValue(automationFixture('schedule-1'));
    const { result } = renderHook(() =>
      useAutomations({
        agentId: 'agent-main',
        version: 0,
        epoch: 0,
        enabled: true,
      }),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));

    await act(async () => {
      expect(await result.current.complete(result.current.automations[0])).toBe(
        true,
      );
    });
    expect(complete).toHaveBeenCalledWith('agent-main', 'schedule-1');
    expect(daemon.listAutomations).toHaveBeenCalledTimes(2);

    await act(async () => {
      await expect(
        result.current.snooze(result.current.automations[0], 15),
      ).rejects.toThrow('It is not a one-time reminder');
    });
    expect(result.current.error).toBeNull();
    await act(async () => {
      expect(
        await result.current.snooze(result.current.automations[0], 60),
      ).toBe(true);
    });
    expect(snooze).toHaveBeenLastCalledWith('agent-main', 'schedule-1', 60);
  });

  it('rejects an undo the daemon refused, so the card can say why', async () => {
    const refusal = new DaemonHttpError(409, {
      error: 'This automation is already running',
    });
    vi.spyOn(daemon, 'deleteAutomation').mockRejectedValue(refusal);
    const { result } = renderHook(() =>
      useAutomations({
        agentId: 'agent-main',
        version: 0,
        epoch: 0,
        enabled: true,
      }),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));

    await act(async () => {
      await expect(
        result.current.undo(result.current.automations[0]),
      ).rejects.toBe(refusal);
    });
    // The page-level error stays empty; the 409 read the list again.
    expect(result.current.error).toBeNull();
    expect(daemon.listAutomations).toHaveBeenCalledTimes(2);
  });

  it('shows neither the list nor the problem of the agent before', async () => {
    let finish!: (value: []) => void;
    vi.mocked(daemon.listAutomations)
      .mockRejectedValueOnce(new DaemonHttpError(503, { error: 'Busy' }))
      .mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { result, rerender } = renderHook(
      (props: { agentId: string }) =>
        useAutomations({ ...props, version: 0, epoch: 0, enabled: true }),
      { initialProps: { agentId: 'alpha' } },
    );
    await waitFor(() => expect(result.current.error).toBe('Busy'));
    rerender({ agentId: 'beta' });
    expect(result.current.error).toBeNull();
    expect(result.current.loaded).toBe(false);
    expect(result.current.automations).toEqual([]);
    await act(async () => finish([]));
    expect(result.current.loaded).toBe(true);
  });
});
