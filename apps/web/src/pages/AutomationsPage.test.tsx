import { act, screen, waitFor, within } from '@testing-library/react';
import { createAgent } from '@ui-sdk/react/agent';
import { render, renderClosed, row as settingsRow } from '../test/render-open';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonHttpError } from '@animaos/sdk';

import type { AutomationsView } from '../hooks/useAutomations';
import {
  AGENT_CREATED_NOTE,
  PHRASE_NOT_UNDERSTOOD,
  localTimeZone,
} from '../lib/automations';
import { daemon } from '../lib/daemon-api';
import {
  automationFixture,
  automationRunFixture,
  homeChannel,
  privateChat,
  teamChat,
} from '../test/automations';
import { AutomationsPage } from './AutomationsPage';

function fakeView(overrides: Partial<AutomationsView> = {}): AutomationsView {
  return {
    automations: [],
    loaded: true,
    error: null,
    errorStatus: null,
    refresh: vi.fn(),
    create: vi.fn().mockResolvedValue(true),
    createHeartbeat: vi.fn().mockResolvedValue(true),
    update: vi.fn().mockResolvedValue(true),
    setEnabled: vi.fn().mockResolvedValue(true),
    remove: vi.fn().mockResolvedValue(true),
    undo: vi.fn().mockResolvedValue(true),
    runNow: vi.fn().mockResolvedValue(true),
    snooze: vi.fn().mockResolvedValue(true),
    complete: vi.fn().mockResolvedValue(true),
    resend: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

function renderPage(
  view: AutomationsView,
  extra: { focusId?: string; online?: boolean } = {},
) {
  const onShowInChat = vi.fn();
  const onFocusHandled = vi.fn();
  const { unmount } = render(
    <AutomationsPage
      view={view}
      agentId="agent-main"
      agentName="Nova"
      version={0}
      online={extra.online ?? true}
      destinations={[privateChat]}
      focusId={extra.focusId ?? null}
      onFocusHandled={onFocusHandled}
      onShowInChat={onShowInChat}
    />,
  );
  return { onShowInChat, onFocusHandled, unmount };
}

/** The switch on an automation's row. */
const turnOn = (name: string) => screen.getByRole('switch', { name });

const agentMade = automationFixture('schedule-1', {
  name: '<b>Stretch</b>',
  prompt: '**Remind** me to stretch',
  activeHours: {
    start: '08:00',
    end: '22:00',
    days: [1, 2, 3, 4, 5],
    timeZone: 'UTC',
  },
  lastOutcome: {
    status: 'error',
    occurredAtMs: 5,
    errorCode: 'schedule_run_failed',
  },
  lastFiredAtMs: 5,
  counters: { runs: 3, failures: 2, consecutiveFailures: 2 },
  createdBy: {
    kind: 'agent',
    agentId: 'agent-main',
    sessionId: 'chat:1',
    runId: 'run_1',
    toolCallId: 'call-1',
  },
});
const heartbeat = automationFixture('schedule-2', {
  name: 'Heartbeat',
  preset: 'heartbeat',
  enabled: false,
});

const interrupted = automationFixture('schedule-interrupted', {
  name: 'Interrupted check-in',
  enabled: false,
  lastFiredAtMs: 5,
  lastOutcome: {
    status: 'error',
    occurredAtMs: 5,
    errorCode: 'schedule_run_interrupted',
  },
});

function expectNoAutomationMutation(view: AutomationsView) {
  for (const method of [
    view.runNow,
    view.setEnabled,
    view.create,
    view.createHeartbeat,
    view.update,
    view.remove,
    view.undo,
  ]) {
    expect(method).not.toHaveBeenCalled();
  }
}

beforeEach(() => {
  // Settled only by the tests that read them, so no update lands after a
  // test ends.
  vi.spyOn(daemon, 'previewAutomation').mockReturnValue(new Promise(() => {}));
  vi.spyOn(daemon, 'automationHistory').mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AutomationsPage', () => {
  it('keeps New reachable from the schedule, and the check-in beside other routines', async () => {
    const view = fakeView();
    renderClosed(
      <AutomationsPage
        view={view}
        agentId="agent-main"
        agentName="Nova"
        version={0}
        online
        onShowInChat={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('region', { name: 'On a schedule' }),
    ).toHaveAttribute('id', 'settings-schedule');
    const routines = screen.getByRole('region', { name: 'Other routines' });
    expect(
      within(routines).getByRole('switch', { name: 'Check in now and then' }),
    ).toBeVisible();
    const ui = createAgent();
    expect(ui.snapshot().some((item) => item.label === 'New')).toBe(true);
    await act(async () => {
      const result = await ui.act({ steps: [{ ref: 'New', action: 'press' }] });
      expect(result.ok, result.error?.message).toBe(true);
    });
    expect(screen.getByRole('form', { name: 'New automation' })).toBeVisible();
    expect(screen.queryByText(/Nothing yet/)).toBeNull();
    expectNoAutomationMutation(view);
  });

  it('m76 reviews an interrupted occurrence without running, resuming, or inventing a thread', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.automationHistory).mockResolvedValue([
      automationRunFixture('interrupted-occurrence', {
        scheduleId: interrupted.id,
        outcome: 'failed',
        errorCode: 'schedule_run_interrupted',
        sessionId: 'saved-session:actual-occurrence',
      }),
    ]);
    const view = fakeView({ automations: [interrupted] });
    const { onShowInChat } = renderPage(view);
    const row = screen.getByRole('article', { name: interrupted.name });
    expect(
      within(row).queryByRole('button', { name: 'Open thread', exact: true }),
    ).not.toBeInTheDocument();
    expect(within(row).getByText('Needs review')).toBeVisible();
    expect(
      within(row).getByText(/may have completed some effects/i),
    ).toBeVisible();
    expect(
      within(row).getByText(
        /main chat.*before you run it again or turn it on/i,
      ),
    ).toBeVisible();
    expectNoAutomationMutation(view);

    await user.click(
      within(row).getByRole('button', { name: 'Review interrupted run' }),
    );
    const drawer = screen.getByRole('complementary', {
      name: `History of ${interrupted.name}`,
    });
    const review = await within(drawer).findByRole('button', {
      name: 'Show in chat',
    });
    expect(daemon.automationHistory).toHaveBeenCalledTimes(1);
    expect(daemon.automationHistory).toHaveBeenCalledWith(
      'agent-main',
      interrupted.id,
      {
        signal: expect.any(AbortSignal),
      },
    );
    expect(onShowInChat).not.toHaveBeenCalled();
    expectNoAutomationMutation(view);
    await user.click(review);
    expect(onShowInChat).toHaveBeenCalledTimes(1);
    expect(onShowInChat).toHaveBeenCalledWith({
      automationId: interrupted.id,
      runId: 'run_1',
    });
    expectNoAutomationMutation(view);
  });

  it('m76 still reviews an interrupted occurrence that kept no thread, in the main chat', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.automationHistory).mockResolvedValue([
      automationRunFixture('interrupted-without-session', {
        scheduleId: interrupted.id,
        outcome: 'failed',
        errorCode: 'schedule_run_interrupted',
        sessionId: null,
      }),
    ]);
    const view = fakeView({ automations: [interrupted] });
    const { onShowInChat } = renderPage(view);
    const row = screen.getByRole('article', { name: interrupted.name });
    await user.click(
      within(row).getByRole('button', { name: 'Review interrupted run' }),
    );
    const drawer = screen.getByRole('complementary', {
      name: `History of ${interrupted.name}`,
    });
    await within(drawer).findByText('Needs review');
    expect(within(drawer).queryByText(/saved thread/i)).not.toBeInTheDocument();
    expect(
      within(row).queryByRole('button', { name: 'Open thread', exact: true }),
    ).not.toBeInTheDocument();
    expect(onShowInChat).not.toHaveBeenCalled();
    expectNoAutomationMutation(view);
    await user.click(
      within(drawer).getByRole('button', { name: 'Close history' }),
    );
    expect(onShowInChat).not.toHaveBeenCalled();
    expectNoAutomationMutation(view);
  });

  it('m76 keeps Run now and Resume as separate explicit actions after interruption guidance', async () => {
    const user = userEvent.setup();
    const view = fakeView({ automations: [interrupted] });
    renderPage(view);
    const row = screen.getByRole('article', { name: interrupted.name });
    expect(within(row).getByText('Needs review')).toBeVisible();
    expectNoAutomationMutation(view);
    await user.click(
      within(row).getByRole('button', { name: 'Run now', exact: true }),
    );
    expect(view.runNow).toHaveBeenCalledTimes(1);
    expect(view.runNow).toHaveBeenCalledWith(interrupted);
    expect(view.setEnabled).not.toHaveBeenCalled();
    await user.click(turnOn(interrupted.name));
    expect(view.setEnabled).toHaveBeenCalledTimes(1);
    expect(view.setEnabled).toHaveBeenCalledWith(interrupted, true);
    expect(view.runNow).toHaveBeenCalledTimes(1);
    expect(view.update).not.toHaveBeenCalled();
    expect(daemon.automationHistory).not.toHaveBeenCalled();
  });

  it('m76 keeps ordinary failure and stopped outcomes outside interruption review', () => {
    const ordinaryFailure = automationFixture('ordinary-failure', {
      lastOutcome: {
        status: 'error',
        occurredAtMs: 5,
        errorCode: 'schedule_run_failed',
      },
    });
    const stopped = automationFixture('owner-stopped', {
      lastOutcome: {
        status: 'stopped',
        occurredAtMs: 5,
        errorCode: 'schedule_run_interrupted',
      },
    });
    const view = fakeView({ automations: [ordinaryFailure, stopped] });
    renderPage(view);
    expect(
      within(
        screen.getByRole('article', { name: ordinaryFailure.name }),
      ).getByText(/Last time: Failed/),
    ).toBeVisible();
    expect(
      within(screen.getByRole('article', { name: stopped.name })).getByText(
        /Last time: Stopped/,
      ),
    ).toBeVisible();
    expect(screen.queryByText('Needs review')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Review interrupted run' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByRole('button', { name: 'Run now', exact: true }),
    ).toHaveLength(2);
    expectNoAutomationMutation(view);
  });

  it('m76 allows offline review entry without history requests or execution', async () => {
    const user = userEvent.setup();
    const view = fakeView({ automations: [interrupted] });
    const { onShowInChat } = renderPage(view, { online: false });
    const row = screen.getByRole('article', { name: interrupted.name });
    expect(within(row).getByText('Needs review')).toBeVisible();
    await user.click(
      within(row).getByRole('button', { name: 'Review interrupted run' }),
    );
    const drawer = screen.getByRole('complementary', {
      name: `History of ${interrupted.name}`,
    });
    expect(drawer).toBeVisible();
    expect(daemon.automationHistory).not.toHaveBeenCalled();
    expect(
      within(row).getByRole('button', { name: 'Run now', exact: true }),
    ).toBeDisabled();
    expect(turnOn(interrupted.name)).toBeDisabled();
    await user.click(
      within(row).getByRole('button', { name: 'Run now', exact: true }),
    );
    await user.click(turnOn(interrupted.name));
    await user.click(
      within(drawer).getByRole('button', { name: 'Close history' }),
    );
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(onShowInChat).not.toHaveBeenCalled();
    expectNoAutomationMutation(view);
  });

  it('lists automations with their schedule, outcome, and creator as text', () => {
    renderPage(fakeView({ automations: [agentMade, heartbeat] }));

    const row = screen.getByRole('article', { name: '<b>Stretch</b>' });
    expect(
      within(settingsRow('<b>Stretch</b>')).getByText('<b>Stretch</b>'),
    ).toBeInTheDocument();
    expect(
      within(row).getByText('**Remind** me to stretch'),
    ).toBeInTheDocument();
    expect(within(row).getByText(/^Every 30 min\. Next run/)).toBeVisible();
    expect(
      within(row).getByText('Only 08:00–22:00, weekdays (UTC).'),
    ).toBeVisible();
    expect(within(row).getByText(/Last time: Failed/)).toBeVisible();
    expect(settingsRow('<b>Stretch</b>')).toHaveTextContent(
      'The last 2 runs failed',
    );
    expect(within(row).getByText(AGENT_CREATED_NOTE)).toBeInTheDocument();
    expect(settingsRow('Heartbeat')).toHaveTextContent('Paused');
    expect(turnOn('Heartbeat')).not.toBeChecked();
    // A check-in that exists is not offered again.
    expect(
      screen.queryByRole('switch', { name: 'Check in now and then' }),
    ).toBeNull();
    expect(document.querySelector('.automations-page strong')).toBeNull();
  });

  it('shows invisible characters of a companion-written name and prompt as markers', async () => {
    const user = userEvent.setup();
    // U+202E (direction override) and U+200B (zero width space), built from
    // code points so no invisible character sits in this file.
    const override = String.fromCodePoint(0x202e);
    const zeroWidth = String.fromCodePoint(0x200b);
    const sneaky = automationFixture('schedule-3', {
      name: `Backup${override}`,
      prompt: `Run${zeroWidth}backup`,
    });
    renderPage(fakeView({ automations: [sneaky] }));

    const row = screen.getByRole('article', { name: 'Backup⟨U+202E⟩' });
    expect(settingsRow('Backup⟨U+202E⟩')).toBeInTheDocument();
    expect(within(row).getByText('Run⟨U+200B⟩backup')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(override);
    expect(row.textContent).not.toContain(zeroWidth);

    await user.click(within(row).getByRole('button', { name: 'Change' }));
    const form = screen.getByRole('form', { name: 'Edit Backup⟨U+202E⟩' });
    expect(
      within(form).getByText('This text contains 2 invisible characters'),
    ).toBeInTheDocument();
  });

  it('runs, turns off and on, and removes after confirming, with no thread to open', async () => {
    const user = userEvent.setup();
    const view = fakeView({ automations: [agentMade, heartbeat] });
    renderPage(view);
    const row = screen.getByRole('article', { name: '<b>Stretch</b>' });

    await user.click(within(row).getByRole('button', { name: 'Run now' }));
    expect(view.runNow).toHaveBeenCalledWith(agentMade);
    await user.click(turnOn('<b>Stretch</b>'));
    expect(view.setEnabled).toHaveBeenCalledWith(agentMade, false);
    await user.click(turnOn('Heartbeat'));
    expect(view.setEnabled).toHaveBeenCalledWith(heartbeat, true);
    expect(
      within(row).queryByRole('button', { name: 'Open thread' }),
    ).toBeNull();

    await user.click(within(row).getByRole('button', { name: 'Remove' }));
    expect(view.remove).not.toHaveBeenCalled();
    await user.click(within(row).getByRole('button', { name: 'Yes, remove' }));
    expect(view.remove).toHaveBeenCalledWith(agentMade);
  });

  it('creates an automation from a phrase with the daemon preview', async () => {
    const user = userEvent.setup();
    const preview = vi
      .mocked(daemon.previewAutomation)
      .mockResolvedValue([
        Date.UTC(2026, 0, 5, 10),
        Date.UTC(2026, 0, 5, 12),
        Date.UTC(2026, 0, 5, 14),
      ]);
    const view = fakeView();
    renderPage(view);

    await user.click(screen.getByRole('button', { name: 'New' }));
    const form = screen.getByRole('form', { name: 'New automation' });
    await user.type(within(form).getByLabelText('Name'), 'Stretch');
    await user.type(
      within(form).getByLabelText('Prompt'),
      'Remind me to stretch',
    );
    await user.type(within(form).getByLabelText('When'), 'every 2 hours');

    const runs = await within(form).findByRole('region', { name: 'Next runs' });
    expect(within(runs).getAllByRole('listitem')).toHaveLength(3);
    expect(preview).toHaveBeenLastCalledWith(
      { trigger: { type: 'interval', intervalMs: 7_200_000 } },
      { signal: expect.any(AbortSignal) },
    );
    await user.click(
      within(form).getByRole('button', { name: 'Create automation' }),
    );

    expect(view.create).toHaveBeenCalledWith({
      prompt: 'Remind me to stretch',
      trigger: { type: 'interval', intervalMs: 7_200_000 },
      target: { type: 'workspace' },
      name: 'Stretch',
    });
    await waitFor(() =>
      expect(screen.queryByRole('form', { name: 'New automation' })).toBeNull(),
    );
  });

  it('explains an unknown phrase and shows the daemon problem with a cron expression', async () => {
    const user = userEvent.setup();
    renderPage(fakeView());
    await user.click(screen.getByRole('button', { name: 'New' }));
    const form = screen.getByRole('form', { name: 'New automation' });
    await user.type(within(form).getByLabelText('Prompt'), 'Check');
    await user.type(within(form).getByLabelText('When'), 'whenever');

    expect(within(form).getByText(PHRASE_NOT_UNDERSTOOD)).toBeInTheDocument();
    expect(
      within(form).getByRole('button', { name: 'Create automation' }),
    ).toBeDisabled();

    vi.mocked(daemon.previewAutomation).mockRejectedValue(
      new DaemonHttpError(400, { error: 'minute: must be from 0 to 59' }),
    );
    await user.click(within(form).getByLabelText('Use a cron expression'));
    await user.type(
      within(form).getByLabelText('Cron expression'),
      '61 * * * *',
    );

    expect(
      await within(form).findByText('minute: must be from 0 to 59'),
    ).toBeInTheDocument();
  });

  it('sends active hours with a new automation', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.previewAutomation).mockResolvedValue([10]);
    const view = fakeView();
    renderPage(view);
    await user.click(screen.getByRole('button', { name: 'New' }));
    const form = screen.getByRole('form', { name: 'New automation' });
    await user.type(within(form).getByLabelText('Prompt'), 'Check');
    await user.type(within(form).getByLabelText('When'), 'every hour');
    await user.click(within(form).getByLabelText('Only run between'));
    await user.click(within(form).getByLabelText('Sun'));
    await user.click(within(form).getByLabelText('Sat'));
    await within(form).findByRole('region', { name: 'Next runs' });
    await user.click(
      within(form).getByRole('button', { name: 'Create automation' }),
    );

    expect(view.create).toHaveBeenCalledWith({
      prompt: 'Check',
      trigger: { type: 'interval', intervalMs: 3_600_000 },
      target: { type: 'workspace' },
      activeHours: {
        start: '08:00',
        end: '22:00',
        days: [1, 2, 3, 4, 5],
        timeZone: localTimeZone(),
      },
    });
  });

  it('edits without touching the schedule and can clear active hours', async () => {
    const user = userEvent.setup();
    const view = fakeView({ automations: [agentMade] });
    renderPage(view);
    await user.click(
      within(screen.getByRole('article', { name: '<b>Stretch</b>' })).getByRole(
        'button',
        { name: 'Change' },
      ),
    );
    const form = screen.getByRole('form', { name: 'Edit <b>Stretch</b>' });
    const prompt = within(form).getByLabelText('Prompt');
    await user.clear(prompt);
    await user.type(prompt, 'Stand up');
    await user.click(within(form).getByLabelText('Only run between'));
    await user.click(
      within(form).getByRole('button', { name: 'Save changes' }),
    );

    // The target and schedule were not touched, so neither is sent.
    expect(view.update).toHaveBeenCalledWith(agentMade, {
      name: '<b>Stretch</b>',
      prompt: 'Stand up',
      activeHours: null,
    });
  });

  it('keeps the target of a Telegram automation when only the prompt changes', async () => {
    const user = userEvent.setup();
    const onTelegram = automationFixture('schedule-4', {
      name: 'Digest',
      target: privateChat.target,
    });
    const view = fakeView({ automations: [onTelegram] });
    renderPage(view);
    await user.click(
      within(screen.getByRole('article', { name: 'Digest' })).getByRole(
        'button',
        { name: 'Change' },
      ),
    );
    const form = screen.getByRole('form', { name: 'Edit Digest' });
    const prompt = within(form).getByLabelText('Prompt');
    await user.clear(prompt);
    await user.type(prompt, 'New text');
    await user.click(
      within(form).getByRole('button', { name: 'Save changes' }),
    );

    expect(view.update).toHaveBeenCalledTimes(1);
    const patch = vi.mocked(view.update).mock.calls[0][1];
    expect(patch).toEqual({
      name: 'Digest',
      prompt: 'New text',
      activeHours: null,
    });
    expect('target' in patch).toBe(false);
  });

  it('sends the target once the owner picks one', async () => {
    const user = userEvent.setup();
    const onTelegram = automationFixture('schedule-4', {
      name: 'Digest',
      target: { type: 'connector', connectorId: 'connector-old' },
    });
    const view = fakeView({ automations: [onTelegram] });
    renderPage(view);
    await user.click(
      within(screen.getByRole('article', { name: 'Digest' })).getByRole(
        'button',
        { name: 'Change' },
      ),
    );
    const form = screen.getByRole('form', { name: 'Edit Digest' });
    await user.click(
      within(form).getByRole('radio', { name: 'Main chat only' }),
    );
    await user.click(
      within(form).getByRole('button', { name: 'Save changes' }),
    );

    expect(view.update).toHaveBeenCalledWith(
      onTelegram,
      expect.objectContaining({ target: { type: 'workspace' } }),
    );
  });

  it('leaves an empty name out of an edit', async () => {
    const user = userEvent.setup();
    const view = fakeView({ automations: [agentMade] });
    renderPage(view);
    await user.click(
      within(screen.getByRole('article', { name: '<b>Stretch</b>' })).getByRole(
        'button',
        { name: 'Change' },
      ),
    );
    const form = screen.getByRole('form', { name: 'Edit <b>Stretch</b>' });
    await user.clear(within(form).getByLabelText('Name'));
    await user.click(
      within(form).getByRole('button', { name: 'Save changes' }),
    );

    const patch = vi.mocked(view.update).mock.calls[0][1];
    expect('name' in patch).toBe(false);
    expect(patch.prompt).toBe('**Remind** me to stretch');
  });

  it('does not crash on a half-typed time zone', async () => {
    const user = userEvent.setup();
    renderPage(fakeView());
    await user.click(screen.getByRole('button', { name: 'New' }));
    const form = screen.getByRole('form', { name: 'New automation' });
    await user.type(within(form).getByLabelText('Prompt'), 'Check');
    await user.type(within(form).getByLabelText('When'), 'tomorrow at 9am');
    const zone = within(form).getByLabelText('Time zone');
    await user.clear(zone);
    expect(within(form).getByText(PHRASE_NOT_UNDERSTOOD)).toBeInTheDocument();
    await user.type(zone, 'Europe/Lon');

    expect(screen.getByRole('form', { name: 'New automation' })).toBeVisible();
    expect(
      within(form).getByRole('button', { name: 'Create automation' }),
    ).toBeDisabled();
  });

  it('saves a new schedule only once the daemon has shown its runs', async () => {
    const user = userEvent.setup();
    const preview = vi.mocked(daemon.previewAutomation);
    renderPage(fakeView());
    await user.click(screen.getByRole('button', { name: 'New' }));
    const form = screen.getByRole('form', { name: 'New automation' });
    const create = () =>
      within(form).getByRole('button', { name: 'Create automation' });
    const when = within(form).getByLabelText('When');
    await user.type(within(form).getByLabelText('Prompt'), 'Check');
    await user.type(when, 'every hour');
    // The preview is still loading.
    expect(create()).toBeDisabled();

    preview.mockRejectedValue(new DaemonHttpError(400, { error: 'Too soon' }));
    await user.clear(when);
    await user.type(when, 'every 5 minutes');
    expect(await within(form).findByText('Too soon')).toBeInTheDocument();
    expect(create()).toBeDisabled();

    preview.mockResolvedValue([10]);
    await user.clear(when);
    await user.type(when, 'every 6 minutes');
    await within(form).findByRole('region', { name: 'Next runs' });
    expect(create()).toBeEnabled();
  });

  it('starts the check-in in the browser time zone', async () => {
    const user = userEvent.setup();
    const view = fakeView();
    renderPage(view);
    await user.click(
      screen.getByRole('switch', { name: 'Check in now and then' }),
    );
    expect(view.createHeartbeat).toHaveBeenCalledWith(localTimeZone());
  });

  it('shows the latest runs in the history drawer', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.automationHistory).mockResolvedValue([
      automationRunFixture('run-a', {
        outcome: 'failed',
        manual: true,
        errorCode: 'schedule_run_failed',
      }),
    ]);
    renderPage(fakeView({ automations: [agentMade] }));
    await user.click(
      within(screen.getByRole('article', { name: '<b>Stretch</b>' })).getByRole(
        'button',
        { name: 'Earlier runs' },
      ),
    );

    const drawer = screen.getByRole('complementary', {
      name: 'History of <b>Stretch</b>',
    });
    expect(await within(drawer).findByText('Failed')).toBeInTheDocument();
    expect(within(drawer).getByText('Run now')).toBeInTheDocument();
    expect(within(drawer).getByText('schedule_run_failed')).toBeInTheDocument();
    expect(daemon.automationHistory).toHaveBeenCalledWith(
      'agent-main',
      'schedule-1',
      { signal: expect.any(AbortSignal) },
    );
    await user.click(
      within(drawer).getByRole('button', { name: 'Close history' }),
    );
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('opens the editor of a focused automation', () => {
    const { onFocusHandled } = renderPage(
      fakeView({ automations: [agentMade] }),
      {
        focusId: 'schedule-1',
      },
    );
    expect(
      screen.getByRole('form', { name: 'Edit <b>Stretch</b>' }),
    ).toBeInTheDocument();
    expect(onFocusHandled).toHaveBeenCalledTimes(1);
  });

  describe('grouped by what they are', () => {
    const FIRED = Date.UTC(2026, 9, 21, 14, 0);
    const upcoming = automationFixture('call-bank', {
      name: 'Call the bank',
      trigger: { type: 'once', atMs: FIRED },
      nextDueAtMs: FIRED,
    });
    const repeating = automationFixture('brief', {
      name: 'Morning brief',
      trigger: { type: 'daily', hour: 9, minute: 0, timeZone: 'UTC' },
    });
    const done = automationFixture('notes', {
      name: 'Stand-up notes',
      trigger: { type: 'once', atMs: FIRED },
      enabled: false,
      lastFiredAtMs: FIRED,
      doneAtMs: FIRED + 60_000,
      removesAtMs: FIRED + 60_000 + 86_400_000,
    });

    const listed = (name: string) =>
      within(screen.getByRole('list', { name }))
        .getAllByRole('article')
        .map((item) => item.getAttribute('aria-label'));

    it('lists what repeats, then what is coming up, then what is done', () => {
      renderPage(fakeView({ automations: [done, upcoming, repeating] }));
      expect(listed('On a schedule')).toEqual([
        'Morning brief',
        'Call the bank',
      ]);
      expect(listed('Done')).toEqual(['Stand-up notes']);
      expect(
        within(screen.getByRole('region', { name: 'Done' })).getByText(
          'Kept for a day so you can find them. The card in the chat stays.',
        ),
      ).toBeVisible();
    });

    it('leaves out Done when nothing is done, and says what to do when empty', () => {
      const first = renderPage(fakeView({ automations: [repeating] }));
      expect(screen.queryByRole('region', { name: 'Done' })).toBeNull();
      expect(screen.queryByText(/Nothing yet/)).toBeNull();
      first.unmount();
      renderPage(fakeView());
      expect(
        within(screen.getByRole('region', { name: 'On a schedule' })).getByText(
          /Nothing yet\. Tell Nova what to do and when/,
        ),
      ).toBeVisible();
    });

    it('puts an interrupted automation above the rest, even the check-in', () => {
      renderPage(
        fakeView({
          automations: [
            repeating,
            { ...interrupted, preset: 'heartbeat' as const },
          ],
        }),
      );
      expect(listed('On a schedule')).toEqual([
        interrupted.name,
        'Morning brief',
      ]);
      expect(settingsRow(interrupted.name)).toHaveTextContent(
        'Needs you to check it',
      );
    });

    it('shows a done reminder in the chat from its row, with no run controls', async () => {
      const user = userEvent.setup();
      const { onShowInChat } = renderPage(fakeView({ automations: [done] }));
      const row = screen.getByRole('article', { name: 'Stand-up notes' });

      expect(within(row).getByText(/^Done at .* · clears /)).toBeVisible();
      expect(within(row).queryByRole('button', { name: 'Run now' })).toBeNull();
      expect(
        screen.queryByRole('switch', { name: 'Stand-up notes' }),
      ).toBeNull();
      await user.click(
        within(row).getByRole('button', { name: 'Show in chat' }),
      );
      expect(onShowInChat).toHaveBeenCalledWith({ automationId: 'notes' });
    });

    it('names where each row goes: the main chat, plus Telegram, or Discord with a note', () => {
      const telegram = automationFixture('tg', {
        name: 'Pay rent',
        target: privateChat.target,
      });
      const discord = automationFixture('dc', {
        name: 'Weekly review',
        target: homeChannel.target,
      });
      render(
        <AutomationsPage
          view={fakeView({ automations: [repeating, telegram, discord] })}
          agentId="agent-main"
          agentName="Nova"
          version={0}
          online
          destinations={[privateChat, homeChannel]}
          onShowInChat={vi.fn()}
        />,
      );
      const goesTo = (name: string) =>
        within(screen.getByRole('article', { name })).getByText(/Goes to/)
          .textContent;

      expect(goesTo('Morning brief')).toMatch(/Goes to your main chat\.$/);
      expect(goesTo('Pay rent')).toMatch(
        /Goes to your main chat and Telegram · @leo · Private · 22\.$/,
      );
      expect(goesTo('Weekly review')).toMatch(
        /Goes to Discord · #home · Channel · 42 and a note in your main chat\.$/,
      );
    });
  });
});

it('creates the selected group report only after the owner confirms its audience', async () => {
  const user = userEvent.setup();
  const view = fakeView();
  vi.mocked(daemon.previewAutomation).mockResolvedValue([
    Date.UTC(2027, 1, 1, 10),
  ]);
  render(
    <AutomationsPage
      agentId="agent-main"
      agentName="Nova"
      view={view}
      version={0}
      online
      destinations={[privateChat, teamChat]}
      onShowInChat={vi.fn()}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'New' }));
  const form = within(screen.getByRole('form', { name: 'New automation' }));
  await user.type(form.getByLabelText('Prompt'), 'Share the team digest');
  await user.type(form.getByLabelText('When'), 'every 2 hours');
  await form.findByRole('region', { name: 'Next runs' });
  expect(form.getByRole('radio', { name: 'Main chat only' })).toBeChecked();
  await user.click(form.getByRole('radio', { name: teamChat.label }));
  expect(
    within(form.getByRole('region', { name: 'Next runs' })).getByText(
      teamChat.label,
    ),
  ).toBeVisible();
  const submit = form.getByRole('button', { name: 'Create automation' });
  expect(submit).toBeDisabled();
  await user.click(submit);
  expect(view.create).not.toHaveBeenCalled();
  await user.click(
    form.getByRole('checkbox', {
      name: /Share every report with everyone in Telegram · Team/,
    }),
  );
  await user.click(submit);
  expect(view.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      target: teamChat.target,
    }),
  );
});
