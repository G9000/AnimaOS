import {
  act,
  fireEvent,
  getConfig,
  screen,
  waitFor,
} from '@testing-library/react';
import { createAgent } from '@ui-sdk/react/agent';
import { render } from '../test/render-open';
import userEvent from '@testing-library/user-event';
import {
  DaemonConnectionError,
  DaemonHttpError,
  type SupervisorStatusJson,
  type SystemInFlight,
  type SystemStatus,
} from '@animaos/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AnimaAppCard } from './AnimaAppCard';
import { AnimaUpdateNotice } from './AnimaUpdateNotice';

const STOPPED_COPY =
  'Anima is stopped. Start it from the tray or run `anima start`.';

const noWork: SystemInFlight = {
  chatRuns: 0,
  queuedRuns: 0,
  swarmRuns: 0,
  helperRuns: 0,
  jobs: 0,
  backgroundProcesses: 0,
  appSessions: 0,
  acpSessions: 0,
};

function supervised(
  overrides: Partial<SupervisorStatusJson> = {},
): SupervisorStatusJson {
  return {
    version: '0.3.0',
    state: { kind: 'running' },
    serverUrl: 'http://127.0.0.1:8787',
    workspace: '/Users/me/anima-workspace',
    workspaceProblem: null,
    dataDir: '/Users/me/.animaos-swarm/data',
    autostart: true,
    connectors: 1,
    pending: null,
    update: { available: null, lastError: null },
    ...overrides,
  };
}

function draining(
  inFlight: Partial<SystemInFlight>,
  overrides: Partial<SupervisorStatusJson> = {},
): SupervisorStatusJson {
  return supervised({
    state: {
      kind: 'draining',
      action: 'stop',
      inFlight: { ...noWork, ...inFlight },
    },
    pending: 'stop',
    ...overrides,
  });
}

function mockClient(status: SystemStatus) {
  return {
    status: vi.fn().mockResolvedValue(status),
    action: vi.fn().mockResolvedValue(status),
    setAutostart: vi.fn().mockResolvedValue(status),
  };
}

async function renderCard(client: ReturnType<typeof mockClient>) {
  render(<AnimaAppCard client={client} />);
  await act(async () => {});
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  vi.restoreAllMocks();
});

const verified = {
  channel: 'preview',
  available: '0.4.0-preview.12',
  lastError: null,
} as const;

const checkingInstallation = {
  stage: 'Checking Windows installation',
  available: null,
  lastError: null,
};

async function showNotice(
  status: SystemStatus = supervised({ update: verified }),
) {
  const client = mockClient(status);
  const view = render(<AnimaUpdateNotice client={client} />);
  await act(async () => {});
  return { client, ...view };
}

describe('AnimaUpdateNotice', () => {
  it.each([
    { supervised: false, version: '0.3.0' } as const,
    supervised(),
    supervised({ update: { available: '0.4.0', lastError: null } }),
  ])(
    'stops polling installations without the Windows channel',
    async (status) => {
      const { container, client } = await showNotice(status);
      await act(async () => vi.advanceTimersByTimeAsync(120_000));
      expect(container).toBeEmptyDOMElement();
      expect(client.status).toHaveBeenCalledTimes(1);
      expect(client.action).not.toHaveBeenCalled();
    },
  );

  it('waits for verification and never restarts on a timer', async () => {
    const { client, container } = await showNotice(
      supervised({
        update: { ...verified, available: null, stage: 'Verifying' },
      }),
    );
    expect(container).toBeEmptyDOMElement();
    client.status.mockResolvedValue(supervised({ update: verified }));
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByRole('status')).toHaveTextContent(
      'Anima v0.4.0-preview.12 is ready',
    );
    expect(
      screen.getByRole('button', { name: 'Restart to update' }),
    ).toBeEnabled();
    expect(client.action).not.toHaveBeenCalled();
    expect(client.status.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('waits for the Windows installation check to establish the channel', async () => {
    const { client, container } = await showNotice(
      supervised({ state: { kind: 'starting' }, update: checkingInstallation }),
    );
    expect(container).toBeEmptyDOMElement();
    client.status.mockResolvedValue(supervised({ update: verified }));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole('status')).toHaveTextContent('is ready');
    expect(client.action).not.toHaveBeenCalled();
  });

  it('leaves the update out of sight during a background poll problem, then refreshes on return', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const { client, container } = await showNotice();
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(client.status).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    client.status.mockRejectedValueOnce(new DaemonConnectionError('offline'));
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'));
    });
    expect(container).toBeEmptyDOMElement();
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByText(/Anima v0.4.0-preview.12 is ready/)).toBeVisible();
    expect(client.action).not.toHaveBeenCalled();
  });

  it('honors Remind me later across visits for one day and shows a newer version immediately', async () => {
    const first = await showNotice();
    const later = screen.getByRole('button', { name: 'Remind me later' });
    later.focus();
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .keyboard('{Enter}');
    expect(first.container).toBeEmptyDOMElement();
    first.unmount();
    const second = await showNotice();
    expect(second.container).toBeEmptyDOMElement();
    second.client.status.mockResolvedValue(
      supervised({
        update: { ...verified, available: '0.4.0-preview.13' },
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByRole('status')).toHaveTextContent('0.4.0-preview.13');
    second.unmount();
    vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
    const third = await showNotice();
    expect(screen.getByRole('status')).toHaveTextContent('0.4.0-preview.12');
    expect(third.client.action).not.toHaveBeenCalled();
  });

  it('requires confirmation through the agent bridge and waits for active work', async () => {
    const { client } = await showNotice();
    const agent = createAgent({ allow: (step) => !step.confirm });
    const blocked = await getConfig().asyncWrapper(() =>
      agent.act({ steps: [{ ref: 'Restart to update', action: 'press' }] }),
    );
    expect(blocked.ok).toBe(false);
    expect(client.action).not.toHaveBeenCalled();
    client.action.mockResolvedValue(
      supervised({
        state: {
          kind: 'draining',
          action: 'update',
          inFlight: { ...noWork, jobs: 1 },
        },
        pending: 'update',
        update: verified,
      }),
    );
    const restart = screen.getByRole('button', { name: 'Restart to update' });
    await act(async () => {
      fireEvent.click(restart);
      fireEvent.click(restart);
    });
    expect(client.action.mock.calls).toEqual([
      ['update', { expectedVersion: verified.available }],
    ]);
    expect(screen.getByRole('status')).toHaveTextContent(/finish/i);
    expect(screen.queryByRole('button', { name: /restart/i })).toBeNull();
    client.status.mockRejectedValue(new DaemonConnectionError('offline'));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole('status')).toHaveTextContent(/come back/);
    client.status.mockResolvedValueOnce(
      supervised({
        state: { kind: 'starting' },
        version: verified.available,
        update: checkingInstallation,
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    client.status.mockResolvedValueOnce(
      supervised({ version: verified.available, update: checkingInstallation }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole('status')).toHaveTextContent(/come back/);
    client.status.mockResolvedValue(
      supervised({
        version: verified.available,
        update: { ...verified, available: null },
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.queryByText(/come back/)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Reload console' }),
    ).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent(/is running/);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/is running/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Restart to update' }),
    ).toBeNull();
    expect(client.action).toHaveBeenCalledTimes(1);
  });

  it('still offers a reload when automatic checks are disabled after restart', async () => {
    const { client } = await showNotice();
    client.action.mockResolvedValue(
      supervised({
        update: verified,
        pending: 'update',
        state: { kind: 'stopping' },
      }),
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Restart to update' }),
      );
    });
    client.status.mockResolvedValue(
      supervised({ version: verified.available }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(
      screen.getByRole('button', { name: 'Reload console' }),
    ).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(client.status).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/is running/)).toBeNull();
  });

  it('waits for status after a lost response, then shows a rollback without retrying', async () => {
    const { client } = await showNotice();
    client.action.mockRejectedValue(new DaemonConnectionError('offline'));
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Restart to update' }),
      );
    });
    expect(screen.getByRole('status')).toHaveTextContent(/come back/);
    client.status.mockResolvedValueOnce(
      supervised({ update: checkingInstallation }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    client.status.mockResolvedValue(
      supervised({
        update: {
          ...verified,
          available: null,
          lastError: 'Update failed to start. Rolled back.',
        },
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole('alert')).toHaveTextContent(/rolled back/i);
    client.status.mockResolvedValue(
      supervised({
        update: {
          ...verified,
          available: '0.4.0-preview.13',
          lastError: 'Update failed to start. Rolled back.',
        },
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByRole('status')).toHaveTextContent(
      '0.4.0-preview.13 is ready',
    );
    expect(client.action).toHaveBeenCalledTimes(1);
  });

  it('shows a refused restart and preserves a manual retry', async () => {
    const { client } = await showNotice();
    client.action.mockRejectedValue(
      new DaemonHttpError(409, { error: 'Another action is in progress' }),
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Restart to update' }),
      );
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Another action is in progress',
    );
    expect(
      screen.getByRole('button', { name: 'Restart to update' }),
    ).toBeEnabled();
    expect(client.action).toHaveBeenCalledTimes(1);
  });
});

describe('AnimaAppCard', () => {
  it('offers an optional console reload after a manual Windows update with automatic checks disabled', async () => {
    const client = mockClient(supervised({ update: verified }));
    await renderCard(client);
    client.action.mockResolvedValue(
      supervised({
        update: verified,
        pending: 'update',
        state: { kind: 'stopping' },
      }),
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Restart to update' }),
      );
    });
    expect(client.action.mock.calls).toEqual([
      ['update', { expectedVersion: verified.available }],
    ]);
    expect(screen.queryByText(STOPPED_COPY)).toBeNull();
    client.status.mockResolvedValue(
      supervised({ version: verified.available }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(
      screen.getByRole('button', { name: 'Reload console' }),
    ).toBeEnabled();
    expect(client.action).toHaveBeenCalledTimes(1);
  });

  it('shows the update channel and background progress in settings', async () => {
    const client = mockClient(
      supervised({
        update: {
          ...verified,
          channel: 'stable',
          available: null,
          stage: 'Verifying installer',
        },
      }),
    );
    await renderCard(client);
    expect(screen.getByText('Stable')).toBeVisible();
    expect(screen.getByText('Verifying installer')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Check for updates' }),
    ).toBeDisabled();
    client.status.mockResolvedValue(supervised({ update: verified }));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByText('Preview')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Restart to update' }),
    ).toBeEnabled();
  });

  it('only offers cancellation while draining for a Windows update', async () => {
    await renderCard(
      mockClient(
        supervised({
          state: {
            kind: 'draining',
            action: 'update',
            inFlight: { ...noWork, jobs: 2 },
          },
          pending: 'update',
          update: verified,
        }),
      ),
    );
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Update now' })).toBeNull();
  });

  it('shows the app facts and its buttons while running', async () => {
    await renderCard(mockClient(supervised()));

    expect(screen.getByText('The Anima app')).toBeVisible();
    expect(screen.getByText('v0.3.0, running')).toBeVisible();
    expect(screen.getByText('/Users/me/anima-workspace')).toBeVisible();
    expect(screen.getByText('/Users/me/.animaos-swarm/data')).toBeVisible();
    expect(
      screen.getByRole('switch', { name: 'Start at login' }),
    ).toBeChecked();
    expect(
      screen.getByRole('button', { name: 'Check for updates' }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Restart' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeVisible();
  });

  it('warns about a workspace problem', async () => {
    await renderCard(
      mockClient(
        supervised({ workspace: null, workspaceProblem: 'Folder is missing' }),
      ),
    );
    expect(screen.getByText('Folder is missing')).toBeVisible();
  });

  it('offers the available update and installs it', async () => {
    const client = mockClient(
      supervised({ update: { available: '0.4.0', lastError: null } }),
    );
    await renderCard(client);

    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole('button', { name: 'Update to v0.4.0' }));
    expect(client.action).toHaveBeenCalledWith('update');
  });

  it('checks for updates when none is known', async () => {
    const client = mockClient(supervised());
    await renderCard(client);

    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(client.action).toHaveBeenCalledWith('check-update');
  });

  it('reconnects after an update and reports a rollback with the restored version', async () => {
    const client = mockClient(
      supervised({ update: { available: '0.4.0', lastError: null } }),
    );
    const installing = supervised({
      state: { kind: 'updating', stage: 'Installing' },
      pending: 'update',
      update: { available: '0.4.0', lastError: null },
    });
    client.action.mockResolvedValue(installing);
    await renderCard(client);
    client.status.mockResolvedValue(installing);
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole('button', { name: 'Update to v0.4.0' }));
    expect(client.action).toHaveBeenCalledWith('update');

    client.status.mockRejectedValue(new DaemonConnectionError('offline'));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByText(/Waiting for Anima to come back/)).toBeVisible();
    client.status.mockResolvedValue(
      supervised({
        update: {
          available: '0.4.0',
          lastError: 'Update to v0.4.0 failed to start; rolled back',
        },
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'failed to start; rolled back',
    );
    expect(screen.getByText('v0.3.0')).toBeVisible();
    expect(screen.queryByText(/Waiting for Anima to come back/)).toBeNull();
  });

  it('shows the drain with the work still going', async () => {
    await renderCard(mockClient(draining({ chatRuns: 2, jobs: 1 })));

    expect(screen.getByText('Waiting for 3 tasks to finish')).toBeVisible();
    expect(screen.getByText('Agent runs: 2')).toBeVisible();
    expect(screen.getByText('Jobs: 1')).toBeVisible();
    expect(screen.queryByText(/Swarm runs/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop now' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull();
  });

  it('counts native learning, repair, command, and sign-in work during a drain', async () => {
    await renderCard(
      mockClient(
        draining({
          memoryReviews: 1,
          doctorRepairs: 1,
          standingIntentChanges: 1,
          executionJobs: 1,
          mcpOperations: 1,
          browserProfileLogins: 1,
        }),
      ),
    );

    expect(screen.getByText('Waiting for 6 tasks to finish')).toBeVisible();
    for (const label of [
      'Learning reviews',
      'Repairs',
      'Saved instruction changes',
      'Commands',
      'Connected tool operations',
      'Browser sign-ins',
    ]) {
      expect(screen.getByText(`${label}: 1`)).toBeVisible();
    }
    expect(screen.getByRole('button', { name: 'Stop now' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();
  });

  it('includes task comparisons in the drain total and names the remaining comparisons', async () => {
    const client = mockClient(draining({ taskRegressions: 2, jobs: 1 }));
    await renderCard(client);

    expect(screen.getByText('Waiting for 3 tasks to finish')).toBeVisible();
    expect(screen.getByText('Task comparisons: 2')).toBeVisible();
    expect(screen.getByText('Jobs: 1')).toBeVisible();
    expect(client.action).not.toHaveBeenCalled();
  });

  it('names what happens after the drain', async () => {
    await renderCard(mockClient(draining({ jobs: 1 })));

    expect(screen.getByText('Anima will stop.')).toBeVisible();
  });

  it('offers Quit now while a quit waits for work', async () => {
    await renderCard(
      mockClient(
        draining(
          { jobs: 1 },
          {
            state: {
              kind: 'draining',
              action: 'quit',
              inFlight: { ...noWork, jobs: 1 },
            },
            pending: 'quit',
          },
        ),
      ),
    );

    expect(screen.getByText('Anima will quit.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Quit now' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Stop now' })).toBeNull();
  });

  it('Stop now forces the draining action', async () => {
    const client = mockClient(draining({ chatRuns: 2, jobs: 1 }));
    await renderCard(client);

    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole('button', { name: 'Stop now' }));
    expect(client.action).toHaveBeenCalledWith('stop', { force: true });
  });

  it('Cancel ends the drain, and hides while the cancel is confirmed', async () => {
    const client = mockClient(draining({ jobs: 1 }));
    await renderCard(client);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(client.action).toHaveBeenCalledWith('cancel');

    client.status.mockResolvedValue(
      draining({ jobs: 1 }, { pending: 'cancel' }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByText('Cancelling…')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('shows the stopped message after Stop succeeds', async () => {
    const client = mockClient(supervised());
    client.action.mockResolvedValue(supervised({ state: { kind: 'stopped' } }));
    await renderCard(client);

    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole('button', { name: 'Stop' }));

    expect(client.action).toHaveBeenCalledWith('stop');
    expect(await screen.findByText(STOPPED_COPY)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull();
  });

  it('keeps showing the drain when Stop starts one', async () => {
    const client = mockClient(supervised());
    client.action.mockResolvedValue(draining({ jobs: 2 }));
    await renderCard(client);

    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole('button', { name: 'Stop' }));

    expect(
      await screen.findByText('Waiting for 2 tasks to finish'),
    ).toBeVisible();
    expect(screen.queryByText(STOPPED_COPY)).toBeNull();
  });

  it('shows the stopped message when the status stops answering after a Stop', async () => {
    const client = mockClient(supervised());
    client.action.mockResolvedValue(draining({ jobs: 1 }));
    await renderCard(client);

    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole('button', { name: 'Stop' }));
    client.status.mockRejectedValue(
      new DaemonConnectionError('', new TypeError('fetch failed')),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(screen.getByText(STOPPED_COPY)).toBeVisible();
  });

  it('shows the stopped message when Quit drops the connection', async () => {
    const client = mockClient(supervised());
    client.action.mockRejectedValue(
      new DaemonConnectionError('', new TypeError('fetch failed')),
    );
    await renderCard(client);

    // Quit is not a button here; a drain's forced quit is the same call.
    client.status.mockResolvedValue(
      draining(
        { jobs: 1 },
        {
          state: {
            kind: 'draining',
            action: 'quit',
            inFlight: { ...noWork, jobs: 1 },
          },
          pending: 'quit',
        },
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole('button', { name: 'Quit now' }));

    expect(client.action).toHaveBeenCalledWith('quit', { force: true });
    expect(await screen.findByText(STOPPED_COPY)).toBeVisible();
  });

  it('shows a refused action as text', async () => {
    const client = mockClient(supervised());
    client.action.mockRejectedValue(
      new DaemonHttpError(409, { error: 'Another action is in progress' }),
    );
    await renderCard(client);

    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole('button', { name: 'Restart' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Another action is in progress',
    );
    expect(screen.getByRole('button', { name: 'Restart' })).toBeEnabled();
  });

  it('shows a crash and when it retries', async () => {
    await renderCard(
      mockClient(
        supervised({
          state: { kind: 'crashed', message: 'port in use', retryInSecs: 4 },
        }),
      ),
    );
    expect(screen.getByText('Crashed')).toBeVisible();
    expect(screen.getByText(/port in use/)).toBeVisible();
    expect(screen.getByText(/4 seconds/)).toBeVisible();
  });

  it('turns start at login on and off', async () => {
    const client = mockClient(supervised({ autostart: false }));
    await renderCard(client);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const toggle = screen.getByRole('switch', { name: 'Start at login' });
    expect(toggle).not.toBeChecked();

    client.setAutostart.mockResolvedValue(supervised({ autostart: true }));
    await user.click(toggle);
    expect(client.setAutostart).toHaveBeenLastCalledWith(true);
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toBeChecked();

    client.setAutostart.mockResolvedValue(supervised({ autostart: false }));
    await user.click(toggle);
    expect(client.setAutostart).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();
  });

  it('holds the switch while the change is on its way, past an older read', async () => {
    const client = mockClient(supervised({ autostart: false }));
    await renderCard(client);
    let answer!: (status: SystemStatus) => void;
    client.setAutostart.mockReturnValue(
      new Promise<SystemStatus>((resolve) => {
        answer = resolve;
      }),
    );
    const toggle = screen.getByRole('switch', { name: 'Start at login' });
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(toggle);
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();

    // A read begun before the answer still says off, and lands after it.
    let late!: (status: SystemStatus) => void;
    client.status.mockReturnValueOnce(
      new Promise<SystemStatus>((resolve) => {
        late = resolve;
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    await act(async () => answer(supervised({ autostart: true })));
    await act(async () => late(supervised({ autostart: false })));
    expect(toggle).toBeChecked();
    expect(toggle).toBeEnabled();
  });

  it('says why start at login could not change and keeps it as it was', async () => {
    const client = mockClient(supervised({ autostart: false }));
    client.setAutostart.mockRejectedValue(
      new DaemonHttpError(500, { error: 'Windows refused the login item' }),
    );
    await renderCard(client);
    const toggle = screen.getByRole('switch', { name: 'Start at login' });
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(toggle);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Windows refused the login item',
    );
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeEnabled();
    // The next status read does not take the reason away.
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole('alert')).toBeVisible();
  });

  it('polls the status every two seconds', async () => {
    const client = mockClient(supervised());
    await renderCard(client);
    expect(client.status).toHaveBeenCalledTimes(1);

    client.status.mockResolvedValue(
      supervised({ state: { kind: 'updating', stage: 'Downloading' } }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(client.status).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/updating/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
  });

  it('shows only the version without the Anima app', async () => {
    await renderCard(mockClient({ supervised: false, version: '0.3.0' }));

    expect(
      screen.getByText('v0.3.0 (running without the Anima app)'),
    ).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders nothing when the daemon has no system route', async () => {
    const client = mockClient(supervised());
    client.status.mockRejectedValue(new DaemonHttpError(404, {}));
    const { container } = render(<AnimaAppCard client={client} />);
    await act(async () => {});

    expect(container).toBeEmptyDOMElement();
  });

  it('says so when the supervisor is not responding', async () => {
    const client = mockClient(supervised());
    client.status.mockRejectedValue(
      new DaemonHttpError(502, {
        error: 'The Anima supervisor is not responding',
      }),
    );
    await renderCard(client);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The Anima supervisor is not responding',
    );
  });

  it('renders nothing while the daemon is unreachable', async () => {
    const client = mockClient(supervised());
    client.status.mockRejectedValue(
      new DaemonConnectionError('', new TypeError('fetch failed')),
    );
    const { container } = render(<AnimaAppCard client={client} />);
    await act(async () => {});

    expect(container).toBeEmptyDOMElement();
  });
});
