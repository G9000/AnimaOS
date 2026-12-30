import { createAgent } from '@ui-sdk/react/agent';
import {
  homeChannel,
  privateChat,
  teamChat,
  automationFixture,
} from '../../test/automations';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { daemon } from '../../lib/daemon-api';
import { AutomationEditor } from './AutomationEditor';

afterEach(() => vi.restoreAllMocks());

describe('Discord automation destinations', () => {
  it('creates an event trigger without inventing a next fire time', async () => {
    vi.spyOn(daemon, 'previewAutomation').mockResolvedValue([]);
    const save = vi.fn(async () => true);
    const user = userEvent.setup();
    render(
      <AutomationEditor automation={null} onSave={save} onCancel={() => {}} />,
    );
    await user.type(screen.getByLabelText('Prompt'), 'Summarize the event');
    await user.click(screen.getByLabelText('Run when an event arrives'));
    await user.type(screen.getByLabelText('Event topic'), 'files.changed');
    await user.click(
      screen.getByLabelText('Hold reports outside delivery hours'),
    );
    await user.clear(screen.getByLabelText('Delivery time zone'));
    await user.type(
      screen.getByLabelText('Delivery time zone'),
      'Asia/Kuala_Lumpur',
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Create automation' }),
      ).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Create automation' }));
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: { type: 'event', topic: 'files.changed' },
        activeHours: null,
        deliveryHours: {
          start: '08:00',
          end: '22:00',
          timeZone: 'Asia/Kuala_Lumpur',
          days: [0, 1, 2, 3, 4, 5, 6],
        },
      }),
    );
    expect(screen.getByText(/Waits for an authenticated event/)).toBeVisible();
  });
  it('requires separate owner confirmation for a shared Discord home', async () => {
    const save = vi.fn(async () => true);
    const user = userEvent.setup();
    render(
      <AutomationEditor
        automation={automationFixture('review')}
        destinations={[homeChannel, privateChat]}
        onSave={save}
        onCancel={() => {}}
      />,
    );
    await user.click(screen.getByRole('radio', { name: homeChannel.label }));
    const submit = screen.getByRole('button', { name: 'Save changes' });
    expect(submit).toBeDisabled();
    await user.click(
      screen.getByRole('checkbox', { name: /Share every report/ }),
    );
    await user.click(submit);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ target: homeChannel.target }),
    );
  });

  it('defaults to local delivery and clears shared consent on a new choice', async () => {
    const user = userEvent.setup();
    const save = vi.fn(async () => true);
    const bridge = createAgent();
    render(
      <AutomationEditor
        automation={null}
        destinations={[teamChat, privateChat, homeChannel]}
        onSave={save}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByRole('radio', { name: 'Main chat only' })).toBeChecked();
    expect(bridge.snapshot().map((item) => item.label)).toContain('Deliver to');
    await user.click(screen.getByRole('radio', { name: teamChat.label }));
    const consent = screen.getByRole('checkbox', {
      name: /Share every report/,
    });
    expect(
      bridge
        .snapshot()
        .some((item) => item.label?.includes('Share every report')),
    ).toBe(false);
    await user.click(consent);
    expect(consent).toBeChecked();
    await user.click(screen.getByRole('radio', { name: homeChannel.label }));
    expect(
      screen.getByRole('checkbox', { name: /Share every report/ }),
    ).not.toBeChecked();
    await user.click(screen.getByRole('radio', { name: privateChat.label }));
    expect(
      screen.queryByRole('checkbox', { name: /Share every report/ }),
    ).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it('does not substitute a new paired room for the old recipient while editing', async () => {
    const save = vi.fn(async () => true);
    const user = userEvent.setup();
    const props = {
      automation: automationFixture('review', { target: privateChat.target }),
      onSave: save,
      onCancel: () => {},
    };
    const { rerender } = render(
      <AutomationEditor {...props} destinations={[privateChat]} />,
    );
    expect(
      screen.getByRole('radio', { name: privateChat.label }),
    ).toBeChecked();
    const replacement = {
      ...teamChat,
      target: { ...teamChat.target, connectorId: 'tg-1' },
    };
    rerender(<AutomationEditor {...props} destinations={[replacement]} />);
    const submit = screen.getByRole('button', { name: 'Save changes' });
    expect(submit).toBeDisabled();
    expect(screen.getByText(/saved recipient is unavailable/)).toBeVisible();
    await user.click(screen.getByRole('radio', { name: replacement.label }));
    expect(submit).toBeDisabled();
    await user.click(
      screen.getByRole('checkbox', { name: /Share every report/ }),
    );
    await user.click(submit);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ target: replacement.target }),
    );
  });
});
