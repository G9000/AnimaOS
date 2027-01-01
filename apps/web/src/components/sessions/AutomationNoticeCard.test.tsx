import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DaemonHttpError } from '@animaos/sdk';

import { COMPANION_UNREACHABLE } from '../../lib/approvals';
import { automationFixture } from '../../test/automations';
import {
  AutomationNoticeCard,
  PendingGoalChecks,
} from './AutomationNoticeCard';

const made = automationFixture('schedule-1', { name: 'Stretch' });

it('lists and cancels only pending follow-ups belonging to this chat', async () => {
  const user = userEvent.setup();
  const session = {
    id: 'chat:shopping',
    agentId: 'agent-main',
    archived: false,
    clearGeneration: 1,
  };
  const goalCheck = {
    goalId: 'watch',
    sessionId: session.id,
    clearGeneration: 1,
    reason: 'Look for the newly published price',
    completesGoal: true,
    maxChecks: 3,
    claimedChecks: 1,
  };
  const watch = automationFixture('price', {
    name: 'Check the price',
    goalCheck,
  });
  const onCancel = vi.fn().mockResolvedValue(true);
  render(
    <PendingGoalChecks
      session={session}
      automations={[
        watch,
        made,
        {
          ...watch,
          id: 'other',
          goalCheck: { ...goalCheck, sessionId: 'chat:other' },
        },
        {
          ...watch,
          id: 'cleared',
          goalCheck: { ...goalCheck, clearGeneration: 0 },
        },
        { ...watch, id: 'finished', enabled: false },
      ]}
      onCancel={onCancel}
    />,
  );
  await user.click(screen.getByText('Pending follow-ups (1)'));
  expect(screen.getByText(/newly published price/)).toHaveTextContent(
    '1 of 3 checks started',
  );
  await user.click(screen.getByRole('button', { name: 'Cancel follow-up' }));
  expect(onCancel).toHaveBeenCalledWith(watch);
});

describe('AutomationNoticeCard', () => {
  it("shows the daemon's message when Undo is refused, and allows another try", async () => {
    const user = userEvent.setup();
    const onUndo = vi
      .fn()
      .mockRejectedValueOnce(
        new DaemonHttpError(409, {
          error: 'This automation is already running',
        }),
      )
      .mockResolvedValue(true);
    render(<AutomationNoticeCard automation={made} onUndo={onUndo} />);
    const card = screen.getByRole('note', { name: 'Automation Stretch' });

    await user.click(within(card).getByRole('button', { name: 'Undo' }));
    expect(
      await within(card).findByText('This automation is already running'),
    ).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Undo' })).toBeEnabled();

    await user.click(within(card).getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledTimes(2);
    expect(
      within(card).queryByText('This automation is already running'),
    ).toBeNull();
  });

  it('names the zone of the next run, the schedule’s own when it has one', () => {
    // 2026-10-19 19:00 in New York.
    const evening = Date.UTC(2026, 9, 19, 23, 0);
    render(
      <AutomationNoticeCard
        automation={automationFixture('schedule-2', {
          name: 'Call mom',
          trigger: {
            type: 'cron',
            expression: '0 19 * * *',
            timeZone: 'America/New_York',
          },
          nextDueAtMs: evening,
        })}
      />,
    );
    const card = screen.getByRole('note', { name: 'Automation Call mom' });
    expect(card).toHaveTextContent(/next (?:Oct\s19|19\sOct)/);
    expect(card).toHaveTextContent(/07:00\sPM/i);
    expect(card).toHaveTextContent(/(?:EDT|GMT-4)/);
  });

  it('shows event readiness without turning the absent due time into a date', () => {
    render(
      <AutomationNoticeCard
        automation={automationFixture('event-1', {
          name: 'Changed files',
          trigger: { type: 'event', topic: 'files.changed' },
          nextDueAtMs: Number.MAX_VALUE,
        })}
      />,
    );
    const card = screen.getByRole('note', { name: 'Automation Changed files' });
    expect(card).toHaveTextContent(
      'when files.changed occurs · waiting for event',
    );
    expect(card).not.toHaveTextContent('Invalid Date');
  });

  it('says the companion is unreachable when Undo fails any other way', async () => {
    const user = userEvent.setup();
    const onUndo = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    render(<AutomationNoticeCard automation={made} onUndo={onUndo} />);

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(COMPANION_UNREACHABLE)).toBeInTheDocument();
  });
});
