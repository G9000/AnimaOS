import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  DaemonHttpError,
  type SupervisorStatusJson,
  type SystemStatus,
} from '@animaos/sdk';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';

import type { FirstChatOffer } from '../../lib/first-chat';
import { FirstChatOffers, type FirstChatOffersProps } from './FirstChatOffers';

const supervised = (autostart: boolean): SupervisorStatusJson => ({
  version: '0.3.0',
  state: { kind: 'running' },
  serverUrl: 'http://127.0.0.1:8787',
  workspace: null,
  workspaceProblem: null,
  dataDir: '/data',
  autostart,
  connectors: 0,
  pending: null,
  update: { available: null, lastError: null },
});

async function renderOffers({
  status = supervised(false),
  closed: initial = [],
  ...overrides
}: Partial<FirstChatOffersProps> & { status?: SystemStatus | Error } = {}) {
  const client = {
    status: vi.fn(async (): Promise<SystemStatus> => {
      if (status instanceof Error) throw status;
      return status;
    }),
    setAutostart: vi.fn(
      async (enabled: boolean): Promise<SystemStatus> => supervised(enabled),
    ),
  };
  const onClose = vi.fn();
  const onOpenTelegram = vi.fn();
  const onOpenProfile = vi.fn();
  function Host({ active }: { active: boolean }) {
    const [closed, setClosed] = useState<readonly FirstChatOffer[]>(initial);
    return (
      <>
        <FirstChatOffers
          offerTelegram
          onOpenTelegram={onOpenTelegram}
          onOpenProfile={onOpenProfile}
          client={client}
          {...overrides}
          active={active}
          closed={closed}
          onClose={(offer) => {
            onClose(offer);
            setClosed((current) => [...current, offer]);
          }}
        />
        <textarea aria-label="Message" data-workspace-composer />
      </>
    );
  }
  const { rerender } = render(<Host active />);
  await act(async () => {});
  return {
    client,
    onClose,
    onOpenTelegram,
    onOpenProfile,
    setActive: async (active: boolean) => {
      rerender(<Host active={active} />);
      await act(async () => {});
    },
  };
}

const rows = () =>
  screen
    .queryAllByRole('listitem')
    .map((row) => row.querySelector('span > span')?.textContent);

it('offers the three steps, each with one action and a dismiss', async () => {
  await renderOffers();
  expect(rows()).toEqual([
    'Keep me running',
    'Reach me on Telegram',
    'Make it yours',
  ]);
  for (const row of screen.getAllByRole('listitem'))
    expect(row.querySelectorAll('button')).toHaveLength(2);
});

it.each([
  ['without the Anima app', { supervised: false, version: '1' } as const],
  ['while it is already on', supervised(true)],
  ['when the app does not answer', new DaemonHttpError(502, { error: 'x' })],
])('does not offer to keep running %s', async (_when, status) => {
  await renderOffers({ status });
  expect(rows()).toEqual(['Reach me on Telegram', 'Make it yours']);
});

it('offers Telegram only without a connection', async () => {
  await renderOffers({ offerTelegram: false });
  expect(rows()).toEqual(['Keep me running', 'Make it yours']);
});

it('shows nothing once every offer is closed', async () => {
  const { client } = await renderOffers({
    closed: ['autostart', 'telegram', 'profile'],
  });
  expect(screen.queryByRole('list')).toBeNull();
  expect(client.status).not.toHaveBeenCalled();
});

it('turns start at login on in place and says so', async () => {
  const { client, onClose, setActive } = await renderOffers();
  let answer!: (status: SystemStatus) => void;
  client.setAutostart.mockReturnValue(
    new Promise<SystemStatus>((resolve) => {
      answer = resolve;
    }),
  );
  const user = userEvent.setup();
  const action = screen.getByRole('button', { name: 'Turn on start at login' });
  await user.click(action);
  await user.click(action);
  expect(client.setAutostart).toHaveBeenCalledTimes(1);
  expect(client.setAutostart).toHaveBeenCalledWith(true);
  expect(action).toHaveAttribute('aria-busy', 'true');

  await act(async () => answer(supervised(true)));
  expect(action).toHaveAccessibleName('On: start at login');
  expect(action).toHaveTextContent('On');
  expect(action).toHaveFocus();
  expect(onClose).toHaveBeenCalledWith('autostart');
  // It keeps saying so when the owner comes back to the chat.
  await setActive(false);
  await setActive(true);
  expect(action).toBeVisible();
});

it('says why start at login stayed off and lets the owner try again', async () => {
  const { client, onClose } = await renderOffers();
  client.setAutostart.mockRejectedValueOnce(
    new DaemonHttpError(500, { error: 'Windows refused the login item' }),
  );
  const user = userEvent.setup();
  const action = screen.getByRole('button', { name: 'Turn on start at login' });
  await user.click(action);
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Windows refused the login item',
  );
  expect(action).toHaveTextContent('Turn on');
  expect(onClose).not.toHaveBeenCalled();

  await user.click(action);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(action).toHaveTextContent('On');
});

it('hides the offer when it was turned on in Settings meanwhile', async () => {
  const { client, setActive } = await renderOffers();
  client.status.mockResolvedValue(supervised(true));
  await setActive(false);
  await setActive(true);
  expect(rows()).toEqual(['Reach me on Telegram', 'Make it yours']);
});

it('opens Telegram settings and keeps the offer until it is connected', async () => {
  const { onOpenTelegram, onClose } = await renderOffers();
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Set up Telegram' }));
  expect(onOpenTelegram).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
});

it('opens the profile page once', async () => {
  const { onOpenProfile, onClose } = await renderOffers();
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Open profile settings' }));
  expect(onOpenProfile).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledWith('profile');
});

it('moves keyboard focus on as offers are dismissed, ending in the message box', async () => {
  await renderOffers();
  const user = userEvent.setup();
  screen.getByRole('button', { name: 'Dismiss Keep me running' }).focus();
  await user.keyboard('{Enter}');
  expect(rows()).toEqual(['Reach me on Telegram', 'Make it yours']);
  expect(screen.getByRole('button', { name: 'Set up Telegram' })).toHaveFocus();

  screen.getByRole('button', { name: 'Dismiss Make it yours' }).focus();
  await user.keyboard('{Enter}');
  screen.getByRole('button', { name: 'Dismiss Reach me on Telegram' }).focus();
  await user.keyboard('{Enter}');
  expect(screen.queryByRole('list')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus();
});
