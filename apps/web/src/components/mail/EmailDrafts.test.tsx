import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

import { render, row } from '../../test/render-open';
import { EmailDrafts } from './EmailDrafts';

const api = vi.hoisted(() => ({
  getComparison: vi.fn(),
  mailStatus: vi.fn(),
  mailDrafts: vi.fn(),
  createMailDraft: vi.fn(),
  approveMailDraft: vi.fn(),
  rejectMailDraft: vi.fn(),
}));
vi.mock('@animaos/sdk', () => ({
  createDaemonClient: () => ({
    connectors: api,
    quoteComparisons: { get: api.getComparison },
  }),
}));
const connector = {
  id: 'gmail-1',
  agentId: 'main',
  type: 'gmail',
  accountLabel: 'owner@example.com',
  status: 'active',
};
const draft = {
  id: 'draft-1',
  connectorId: 'gmail-1',
  to: ['friend@example.com'],
  subject: 'Saved subject',
  body: 'Saved message',
  state: 'pending',
  error: null,
};

function Drafts({ online = true }: { online?: boolean }) {
  return (
    <EmailDrafts
      agentId="main"
      agentName="Nova"
      online={online}
      epoch={0}
      disabled={false}
    />
  );
}

/** Only Gmail is connected, unless a test says otherwise. */
beforeEach(() => {
  vi.resetAllMocks();
  api.mailStatus.mockImplementation(async (_agent, provider) => ({
    configured: true,
    connector: provider === 'gmail' ? connector : null,
  }));
  api.mailDrafts.mockResolvedValue([]);
});

it('reads nothing while offline, and nothing but the status without a mailbox', async () => {
  const view = render(<Drafts online={false} />);
  expect(screen.getByText('Reconnect to see drafts.')).toBeVisible();
  expect(api.mailStatus).not.toHaveBeenCalled();
  api.mailStatus.mockResolvedValue({ configured: true, connector: null });
  view.rerender(<Drafts />);
  await waitFor(() => expect(api.mailStatus).toHaveBeenCalledTimes(3));
  expect(screen.getByText(/^No drafts\. An email Nova writes/)).toBeVisible();
  expect(api.mailDrafts).not.toHaveBeenCalled();
});

it('sends a saved draft only when the owner presses Send', async () => {
  api.mailDrafts.mockResolvedValue([draft]);
  api.approveMailDraft.mockResolvedValue({ ...draft, state: 'sent' });
  render(<Drafts />);
  expect(await screen.findByText('Saved message')).toBeVisible();
  expect(row('Saved subject')).toHaveTextContent(
    'Not sent. To friend@example.com',
  );
  expect(api.approveMailDraft).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(api.approveMailDraft).toHaveBeenCalledExactlyOnceWith(
    'main',
    'gmail',
    'gmail-1',
    'draft-1',
  );
});

it('deletes a draft only after asking, and can keep it', async () => {
  const user = userEvent.setup();
  api.mailDrafts.mockResolvedValue([draft]);
  render(<Drafts />);
  await user.click(await screen.findByRole('button', { name: 'Delete' }));
  await user.click(screen.getByRole('button', { name: 'Keep it' }));
  expect(api.rejectMailDraft).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  await user.click(screen.getByRole('button', { name: 'Delete draft' }));
  expect(api.rejectMailDraft).toHaveBeenCalledExactlyOnceWith(
    'main',
    'gmail',
    'gmail-1',
    'draft-1',
  );
  expect(api.approveMailDraft).not.toHaveBeenCalled();
});

it('says when an email may have been sent, and offers no second send', async () => {
  api.mailDrafts.mockResolvedValue([{ ...draft, state: 'unknown' }]);
  render(<Drafts />);
  expect(await screen.findByText('It may have been sent')).toBeVisible();
  expect(screen.getByText(/Check your sent mail before/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
});

it('folds away what was sent or deleted', async () => {
  api.mailDrafts.mockResolvedValue([
    { ...draft, id: 'a', subject: 'Went out', state: 'sent' },
    { ...draft, id: 'b', subject: 'Dropped', state: 'rejected' },
  ]);
  render(<Drafts />);
  await waitFor(() => row('2 earlier from Gmail'));
  const earlier = within(row('2 earlier from Gmail'));
  expect(earlier.getByText('Went out').closest('.sk-line')).toHaveTextContent(
    /Sent$/,
  );
  expect(earlier.getByText('Dropped').closest('.sk-line')).toHaveTextContent(
    /Deleted$/,
  );
});

it('cannot send from a mailbox that needs a new sign-in, and says so', async () => {
  api.mailStatus.mockImplementation(async (_agent, provider) => ({
    configured: true,
    connector:
      provider === 'gmail' ? { ...connector, status: 'reauthRequired' } : null,
  }));
  api.mailDrafts.mockResolvedValue([draft]);
  render(<Drafts />);
  expect(await screen.findByRole('button', { name: 'Send' })).toBeDisabled();
  expect(
    screen.getByText('Sign in to Gmail again under Connections to send it.'),
  ).toBeVisible();
});

it('says when drafts could not be loaded, without the provider’s words, and tries again', async () => {
  api.mailDrafts
    .mockRejectedValueOnce(new Error('private provider detail'))
    .mockResolvedValue([draft]);
  render(<Drafts />);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not load the Gmail drafts. They are safe; try again.',
  );
  expect(screen.queryByText(/private provider detail/)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Saved message')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('saves the owner’s own draft without sending it', async () => {
  api.createMailDraft.mockResolvedValue(draft);
  const user = userEvent.setup();
  render(<Drafts />);
  await user.type(
    await screen.findByRole('textbox', { name: 'Gmail draft recipients' }),
    'friend@example.com, other@example.com',
  );
  await user.type(
    screen.getByRole('textbox', { name: 'Gmail draft subject' }),
    'New subject',
  );
  await user.type(
    screen.getByRole('textbox', { name: 'Gmail draft message' }),
    'New unsent message',
  );
  await user.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(api.createMailDraft).toHaveBeenCalledWith('main', 'gmail', 'gmail-1', {
    to: ['friend@example.com', 'other@example.com'],
    subject: 'New subject',
    body: 'New unsent message',
  });
  expect(api.approveMailDraft).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(
      screen.getByRole('textbox', { name: 'Gmail draft message' }),
    ).toHaveValue(''),
  );
});

it('shows the account and exact quote sources and sends only the approved version', async () => {
  const sources = [
    { path: 'oak.txt', version: 'a'.repeat(64) },
    { path: 'pine.txt', version: 'b'.repeat(64) },
  ];
  const linked = {
    ...draft,
    quoteReview: {
      runId: 'run',
      messageId: 'reply',
      provider: 'gmail',
      accountLabel: connector.accountLabel,
      version: 'c'.repeat(64),
      sources,
    },
  };
  api.mailStatus.mockImplementation(async (_agent, provider) => ({
    configured: true,
    connector: provider === 'gmail' ? connector : null,
  }));
  api.mailDrafts.mockResolvedValue([linked]);
  api.getComparison.mockResolvedValue({
    runId: 'run',
    messageId: 'reply',
    markdown: 'Checked quotes',
    draft: 'Original',
    sources: sources.map((source) => ({ ...source, status: 'current' })),
    mailDraft: linked,
  });
  api.approveMailDraft.mockResolvedValue({ ...linked, state: 'sent' });
  render(<Drafts />);
  const review = within(
    await screen.findByRole('region', { name: 'Quote email review' }),
  );
  expect(await review.findByText('owner@example.com · Gmail')).toBeVisible();
  expect(review.getByText('Saved subject')).toBeVisible();
  expect(review.getByText('Saved message')).toBeVisible();
  expect(review.getByText('friend@example.com')).toBeVisible();
  expect(review.getByText('oak.txt')).toBeVisible();
  expect(review.getByText('b'.repeat(64))).toBeVisible();
  expect(api.approveMailDraft).not.toHaveBeenCalled();
  fireEvent.click(review.getByRole('button', { name: 'Send saved draft' }));
  await waitFor(() =>
    expect(api.approveMailDraft).toHaveBeenCalledWith(
      'main',
      'gmail',
      'gmail-1',
      'draft-1',
      'c'.repeat(64),
    ),
  );
  expect(api.getComparison).toHaveBeenCalledTimes(2);
  expect(await review.findByText('Email sent.')).toBeVisible();
});
