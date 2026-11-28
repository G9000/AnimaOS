import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Run } from '@animaos/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { daemon, type TelegramConnector } from '../../lib/daemon-api';
import { ProjectReportPreview } from './ProjectReportPreview';

vi.mock('../../hooks/useProjects', () => ({
  useProjects: (_agentId: string, projectId: string | null) => {
    const project = {
      id: 'garden',
      title: 'Garden',
      status: 'active',
      revision: 8,
      accessEpoch: 2,
    };
    return {
      projects: [project],
      project: projectId ? project : null,
      live: true,
      chats: projectId
        ? [
            {
              ownerAgentId: 'agent-a',
              sessionId: 'planting',
              title: 'Planting',
              projectBindingRevision: 4,
            },
            {
              ownerAgentId: 'agent-a',
              sessionId: 'watering',
              title: 'Watering',
              projectBindingRevision: 2,
            },
            {
              ownerAgentId: 'agent-b',
              sessionId: 'supplies',
              title: 'Supplies',
              projectBindingRevision: 1,
            },
          ]
        : [],
    };
  },
}));

afterEach(() => vi.restoreAllMocks());

describe('Project report preview', () => {
  it('summarizes selected chat records for changed and empty periods without scheduling or sending', async () => {
    const user = userEvent.setup();
    const atMs = new Date(2024, 0, 10, 12).getTime();
    const readRuns = vi.spyOn(daemon, 'sessionRuns').mockResolvedValue([
      {
        id: 'run-1',
        sessionId: 'planting',
        status: 'completed',
        createdAtMs: atMs,
        finishedAtMs: atMs,
        actionReceipts: [
          {
            name: 'edit_file',
            status: 'succeeded',
            startedAtMs: atMs,
            finishedAtMs: atMs,
          },
        ],
      } as Run,
    ]);
    const createSchedule = vi.spyOn(daemon, 'createSchedule');
    const startRun = vi.spyOn(daemon, 'startRun');
    const connector = {
      id: 'paired',
      agentId: 'agent-a',
      enabled: true,
      status: 'ready',
      approvedChat: { id: '42', title: 'Garden chat' },
    } as TelegramConnector;

    render(<ProjectReportPreview agentId="agent-a" connectors={[connector]} />);
    const preview = screen.getByRole('button', { name: 'Preview report' });
    expect(preview).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Project'), 'garden');
    expect(screen.queryByLabelText('Supplies')).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('Planting'));
    await user.selectOptions(screen.getByLabelText('Destination'), 'paired');
    fireEvent.change(screen.getByLabelText('Week ending'), {
      target: { value: '2024-01-12' },
    });
    await user.click(preview);
    const sample = await screen.findByRole('region', { name: 'Report sample' });
    expect(within(sample).getByText('Changed a file × 1')).toBeVisible();
    expect(
      within(sample).getByText('Destination: Telegram · Garden chat'),
    ).toBeVisible();
    expect(readRuns).toHaveBeenCalledExactlyOnceWith('agent-a', 'planting', {
      limit: 50,
      signal: expect.any(AbortSignal),
    });

    fireEvent.change(screen.getByLabelText('Week ending'), {
      target: { value: '2024-01-19' },
    });
    expect(
      screen.queryByRole('region', { name: 'Report sample' }),
    ).not.toBeInTheDocument();
    await user.click(preview);
    expect(
      await screen.findByText(/No completed work, changes, or failures/),
    ).toBeVisible();
    expect(createSchedule).not.toHaveBeenCalled();
    expect(startRun).not.toHaveBeenCalled();
  });
});
