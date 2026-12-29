import { screen } from '@testing-library/react';
import { render } from '../test/render-open';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotificationsPage } from './NotificationsPage';

function stubNotification(permission: NotificationPermission) {
  const created: string[] = [];
  class FakeNotification {
    static permission = permission;
    static requestPermission = vi.fn(async () => {
      FakeNotification.permission = 'granted';
      return 'granted' as const;
    });
    onclick: (() => void) | null = null;
    constructor(title: string) {
      created.push(title);
    }
    close() {}
  }
  vi.stubGlobal('Notification', FakeNotification);
  return { created, FakeNotification };
}

afterEach(() => vi.unstubAllGlobals());

describe('NotificationsPage', () => {
  it('asks only when the owner turns notifications on, then offers a test', async () => {
    const user = userEvent.setup();
    const { created, FakeNotification } = stubNotification('default');
    render(<NotificationsPage />);
    const local = screen.getByRole('region', { name: 'On this computer' });
    expect(local).toHaveAttribute('id', 'settings-notifications');
    expect(local).toHaveTextContent('For all agents');
    expect(
      screen.getByRole('region', { name: 'Away from this computer' }),
    ).toContainElement(screen.getByRole('link', { name: 'Connections' }));
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Off.');

    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(FakeNotification.requestPermission).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent(/^On\./);

    await user.click(screen.getByRole('button', { name: 'Send a test' }));
    expect(created).toEqual(['Notifications are on']);
  });

  it('explains a browser block and what still reaches the owner', () => {
    stubNotification('denied');
    render(<NotificationsPage />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Blocked by your browser',
    );
    expect(
      screen.queryByRole('button', { name: 'Turn on' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/A connected chat app, such as Telegram/),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Connections' })).toHaveAttribute(
      'href',
      '#/connections',
    );
  });
});
