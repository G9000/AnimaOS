import type { MailDraft, MailStatus, QuoteComparison } from '@animaos/sdk';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { daemon, toChatMessage } from '../../lib/daemon-api';
import type { AgentDetail, ChatMessage } from '../../lib/types';
import { markSpokenInput, saveVoiceSettings } from '../../lib/voice-settings';
import { MessageList } from '../ChatScreen';

const message = toChatMessage({
  role: 'assistant',
  id: 'reply',
  text: 'Obsolete recommendation',
  createdAtMs: 1,
  metadata: { quoteComparison: true, runId: 'run' },
  attachments: [],
  hidden: false,
});
const report: QuoteComparison = {
  runId: 'run',
  messageId: 'reply',
  markdown:
    '| Supplier | Delivered |\n| --- | --- |\n| Pine | RM 85 |\n| Oak | RM 90 |\n\nChoose Pine if the date works.',
  draft: 'Hello Pine, can you confirm delivery?',
  sources: [
    { path: 'pine.txt', status: 'current', version: 'a'.repeat(64) },
    { path: 'oak.txt', status: 'current', version: 'b'.repeat(64) },
  ],
};
const agent: AgentDetail = {
  id: 'agent',
  name: 'Nova',
  status: 'Idle',
  provider: 'local',
  model: 'test',
  toolNames: [],
  created_at_ms: 0,
  messages: [],
  token_usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
};
const readAloud = {
  supported: true,
  error: null,
  speakingMessageId: null,
  read: vi.fn(),
  stop: vi.fn(),
};
const secondOpinions = {
  busy: false,
  error: null,
  reviewFor: vi.fn(),
  request: vi.fn(),
  cancel: vi.fn(),
};

function chat(messages: ChatMessage[] = [message], conversationKey = 'first') {
  return (
    <MessageList
      agent={{ ...agent, messages }}
      sending={false}
      scrollerRef={{ current: null }}
      conversationKey={conversationKey}
      actions={{ secondOpinions }}
      readAloud={readAloud}
    />
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  sessionStorage.clear();
  act(() => saveVoiceSettings({ readRepliesAfterSpeech: false }));
});

it('limits verification to marked assistant replies and hides malformed saved comparisons', () => {
  const get = vi.spyOn(daemon.quoteComparisons, 'get');
  render(
    chat([
      {
        ...message,
        id: 'owner',
        role: 'User',
        content: { ...message.content, text: 'Owner input' },
      },
      { ...message, id: 'plain', content: { text: 'Plain reply', metadata: { runId: 'other' } } },
      { ...message, content: { ...message.content, metadata: { quoteComparison: true } } },
    ]),
  );
  expect(screen.getByText('Owner input')).toBeVisible();
  expect(screen.getByText('Plain reply')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('could not be verified');
  expect(screen.queryByText(message.content.text)).toBeNull();
  expect(get).not.toHaveBeenCalled();
});

it('renders only the checked answer, keeps edits in this chat and copies only the local reply', async () => {
  const user = userEvent.setup();
  const get = vi.spyOn(daemon.quoteComparisons, 'get').mockResolvedValue(report);
  const send = vi.spyOn(daemon, 'startRun');
  saveVoiceSettings({ readRepliesAfterSpeech: true });
  const view = render(chat([]));
  markSpokenInput('first');
  view.rerender(chat());
  expect(screen.queryByText(message.content.text)).toBeNull();
  expect(await screen.findByRole('table')).toHaveTextContent('RM 85');
  expect(screen.getByText('Choose Pine if the date works.')).toBeVisible();
  expect(
    screen.queryByRole('button', { name: /Message actions|Copy message|Read aloud|Send/ }),
  ).toBeNull();
  expect(readAloud.read).not.toHaveBeenCalled();
  expect(secondOpinions.reviewFor).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledWith('agent', 'run', { signal: expect.any(AbortSignal) });
  const editor = screen.getByRole('textbox', { name: 'Unsent reply' });
  expect(editor).toHaveValue(report.draft);
  fireEvent.change(editor, { target: { value: 'Please confirm Friday.' } });
  await user.click(screen.getByRole('button', { name: 'Copy draft' }));
  expect(await screen.findByText('Draft copied.')).toBeVisible();
  expect(await navigator.clipboard.readText()).toBe('Please confirm Friday.');
  view.rerender(chat([message], 'second'));
  expect(await screen.findByRole('textbox', { name: 'Unsent reply' })).toHaveValue(report.draft);
  view.rerender(chat());
  expect(await screen.findByRole('textbox', { name: 'Unsent reply' })).toHaveValue('Please confirm Friday.');
  await user.clear(screen.getByRole('textbox', { name: 'Unsent reply' }));
  view.unmount();
  render(chat());
  expect(await screen.findByRole('textbox', { name: 'Unsent reply' })).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Copy draft' })).toBeDisabled();
  expect(send).not.toHaveBeenCalled();
});

it.each(['changed', 'expired', 'unavailable'] as const)(
  'withdraws the draft when a quote is %s while keeping checked rows and the owner’s notes',
  async (status) => {
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    const get = vi.spyOn(daemon.quoteComparisons, 'get').mockResolvedValue(report);
    const view = render(chat());
    fireEvent.change(await screen.findByRole('textbox', { name: 'Unsent reply' }), { target: { value: 'Private edit' } });
    get.mockResolvedValue({
      ...report,
      markdown: '| Supplier | Delivered |\n| --- | --- |\n| Oak | RM 90 |',
      sources: [{ path: 'pine.txt', status }, report.sources[1]],
    });
    await user.click(screen.getByRole('button', { name: 'Copy draft' }));
    const notes = await screen.findByText(/Withdrawn draft/);
    expect(copy).not.toHaveBeenCalled();
    expect(screen.getByRole('table')).toHaveTextContent('RM 90');
    expect(screen.queryByText(/Choose Pine|Obsolete/)).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Copy/ })).toBeNull();
    await user.click(notes);
    expect(screen.getByText('Private edit')).toBeVisible();
    view.unmount();
    get.mockResolvedValue(report);
    render(chat());
    expect(await screen.findByRole('textbox', { name: 'Unsent reply' })).toHaveValue(report.draft);
    expect(screen.getByText(/Withdrawn draft/)).toBeVisible();
  },
);

it('rejects wrong identities, incomplete evidence and failures without falling back to saved text', async () => {
  const get = vi
    .spyOn(daemon.quoteComparisons, 'get')
    .mockResolvedValueOnce({ ...report, messageId: 'other' })
    .mockResolvedValueOnce({ ...report, runId: 'other' })
    .mockResolvedValueOnce({ ...report, sources: [] })
    .mockRejectedValueOnce(new Error('Private backend details'))
    .mockResolvedValueOnce({ ...report, draft: null, markdown: 'What is the delivery fee?' });
  render(chat());
  for (let index = 0; index < 4; index++) {
    expect(await screen.findByRole('alert')).toHaveTextContent(/verify these quotes/);
    expect(screen.queryByText(/Obsolete|Choose Pine|Private backend/)).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh comparison' }));
  }
  expect(await screen.findByText('What is the delivery fee?')).toBeVisible();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(get).toHaveBeenCalledTimes(5);
});

it('clears old conclusions on focus and ignores late reads from an older refresh', async () => {
  let finish!: (result: QuoteComparison) => void;
  const pending = new Promise<QuoteComparison>((resolve) => {
    finish = resolve;
  });
  const get = vi
    .spyOn(daemon.quoteComparisons, 'get')
    .mockResolvedValueOnce(report)
    .mockReturnValueOnce(pending)
    .mockRejectedValueOnce(new Error('Disconnected'));
  render(chat());
  await screen.findByRole('textbox', { name: 'Unsent reply' });
  fireEvent.focus(window);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByText(/Choose Pine/)).toBeNull();
  fireEvent.focus(window);
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(get.mock.calls[1][2]?.signal?.aborted).toBe(true);
  await act(async () => {
    finish(report);
    await pending;
  });
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByText(/Choose Pine/)).toBeNull();
});

const account: MailStatus = {
  configured: true,
  connector: {
    id: 'gmail-1', agentId: 'agent', type: 'gmail', status: 'active',
    accountLabel: 'me@example.com', createdAtMs: 1, updatedAtMs: 2,
  },
};
const pending: MailDraft = {
  id: 'd1', connectorId: 'gmail-1', state: 'pending', error: null,
  createdAtMs: 3, resolvedAtMs: null,
  to: ['pine@example.com', 'sales@example.com'], subject: 'Friday delivery',
  body: 'Please confirm Friday.\nThanks!',
  quoteReview: {
    runId: report.runId, messageId: report.messageId, provider: 'gmail',
    accountLabel: 'me@example.com', version: 'c'.repeat(64),
    sources: report.sources.map(({ path, version }) => ({ path, version: version! })),
  },
};
const saved = { ...report, mailDraft: pending };

function setupMail(current: QuoteComparison = report) {
  const get = vi.spyOn(daemon.quoteComparisons, 'get').mockResolvedValue(current);
  const status = vi.spyOn(daemon, 'mailStatus').mockImplementation(async (_, provider) =>
    provider === 'gmail' ? account : { configured: false, connector: null });
  const create = vi.spyOn(daemon.quoteComparisons, 'createDraft').mockImplementation(async () => {
    get.mockResolvedValue(saved);
    return pending;
  });
  const approve = vi.spyOn(daemon, 'approveMailDraft').mockResolvedValue({ ...pending, state: 'sent' });
  const reject = vi.spyOn(daemon, 'rejectMailDraft').mockImplementation(async () => {
    get.mockResolvedValue(report);
    return { ...pending, state: 'rejected' };
  });
  const view = render(chat());
  return { get, status, create, approve, reject, view };
}

async function editReply() {
  for (const [name, value] of [
    ['To', pending.to.join(',')], ['Subject', pending.subject], ['Unsent reply', pending.body],
  ]) fireEvent.change(await screen.findByRole('textbox', { name }), { target: { value } });
}

it('keeps all fields in the tab until account selection and creates only an explicitly requested local review', async () => {
  const user = userEvent.setup();
  const { status, create, approve, reject, view } = setupMail();
  await editReply();
  view.unmount();
  render(chat());
  expect(await screen.findByRole('textbox', { name: 'Subject' })).toHaveValue(pending.subject);
  expect(screen.getByRole('textbox', { name: 'To' })).toHaveValue(pending.to.join(','));
  expect(screen.getByRole('textbox', { name: 'Unsent reply' })).toHaveValue(pending.body);
  expect(status).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Choose email account' }));
  expect(status.mock.calls).toEqual([['agent', 'gmail'], ['agent', 'outlook'], ['agent', 'email']]);
  const review = screen.getByRole('button', { name: 'Review email' });
  expect(review).toBeDisabled();
  await user.selectOptions(screen.getByRole('combobox', { name: 'From' }), 'gmail-1');
  expect(create).not.toHaveBeenCalled();
  await user.click(review);
  expect(await screen.findByRole('button', { name: 'Send saved draft' })).toBeEnabled();
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith('agent', 'run', {
    messageId: 'reply', sourceVersions: ['a'.repeat(64), 'b'.repeat(64)], provider: 'gmail',
    connectorId: 'gmail-1', accountLabel: 'me@example.com',
    to: pending.to, subject: pending.subject, body: pending.body,
  });
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByText('me@example.com · Gmail')).toBeVisible();
  expect(screen.getByText(pending.to.join(', '))).toBeVisible();
  expect(screen.getByText(pending.subject)).toBeVisible();
  expect(screen.getByText('Please confirm Friday. Thanks!')).toBeVisible();
  expect(screen.getByText('a'.repeat(64))).toBeVisible();
  expect(approve).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Discard review and edit' }));
  expect(await screen.findByRole('textbox', { name: 'Subject' })).toHaveValue(pending.subject);
  expect(reject).toHaveBeenCalledWith('agent', 'gmail', 'gmail-1', 'd1');
  expect(approve).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Send saved draft' })).toBeNull();
});

it('excludes unnamed, inactive and cross-agent accounts and keeps the copy option', async () => {
  const { status, create } = setupMail();
  status.mockImplementation(async (_, type) => ({ configured: true,
    connector: { ...account.connector!, type,
      ...(type === 'email' ? { agentId: 'other' } : type === 'gmail' ?
        { accountLabel: null } : { status: 'reauthRequired' as const }) } }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose email account' }));
  expect(await screen.findByText(/No available email/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Copy draft' })).toBeEnabled();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(create).not.toHaveBeenCalled();
});

it('rechecks the exact reviewed snapshot, then sends only once even on double click', async () => {
  const { get, approve } = setupMail(saved);
  const button = await screen.findByRole('button', { name: 'Send saved draft' });
  expect(approve).not.toHaveBeenCalled();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(await screen.findByText('Email sent.')).toBeVisible();
  expect(get).toHaveBeenCalledTimes(2);
  expect(approve).toHaveBeenCalledTimes(1);
  expect(approve).toHaveBeenCalledWith('agent', 'gmail', 'gmail-1', 'd1', 'c'.repeat(64));
  expect(screen.queryByRole('button', { name: 'Send saved draft' })).toBeNull();
});

it('blocks replacement accounts even if the connector ID stays the same', async () => {
  const { status, approve } = setupMail(saved);
  status.mockResolvedValue({ configured: true,
    connector: { ...account.connector!, accountLabel: 'other@example.com' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Send saved draft' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/account changed/);
  expect(approve).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Send saved draft' })).toBeNull();
});

it('preserves different local notes when a review from another tab takes the place of the editor', async () => {
  const { get, create, reject } = setupMail();
  const user = userEvent.setup();
  await editReply();
  fireEvent.change(screen.getByRole('textbox', { name: 'Unsent reply' }), { target: { value: 'Private local note' } });
  await user.click(screen.getByRole('button', { name: 'Choose email account' }));
  await user.selectOptions(screen.getByRole('combobox', { name: 'From' }), 'gmail-1');
  get.mockResolvedValue(saved);
  await user.click(screen.getByRole('button', { name: 'Review email' }));
  expect(create).not.toHaveBeenCalled();
  expect(screen.getByText('Please confirm Friday. Thanks!')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Discard review and edit' }));
  expect(reject).toHaveBeenCalledWith('agent', 'gmail', 'gmail-1', 'd1');
  expect(await screen.findByRole('textbox', { name: 'Unsent reply' })).toHaveValue(pending.body);
  await user.click(screen.getByText(/Withdrawn draft/));
  expect(screen.getByText(/Private local note/)).toBeVisible();
});

it.each(['rejected', 'replaced', 'altered'] as const)(
  'requires a new decision if the saved review is %s in another tab',
  async (change) => {
    const { get, approve } = setupMail(saved);
    const send = await screen.findByRole('button', { name: 'Send saved draft' });
    get.mockResolvedValue({ ...report, mailDraft: change === 'rejected' ? null : {
      ...pending, body: 'Changed elsewhere', id: change === 'replaced' ? 'new' : pending.id,
    } });
    fireEvent.click(send);
    const nextView = change === 'rejected'
      ? screen.findByRole('textbox', { name: 'Unsent reply' })
      : screen.findByText('Changed elsewhere');
    expect(await nextView).toBeVisible();
    expect(approve).not.toHaveBeenCalled();
  },
);

it('keeps a refused approval distinct from a lost acknowledgement and permits discarding it', async () => {
  const { approve, reject } = setupMail(saved);
  approve.mockRejectedValue({ status: 409 });
  fireEvent.click(await screen.findByRole('button', { name: 'Send saved draft' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/Approval was refused/);
  expect(screen.queryByRole('button', { name: 'Send saved draft' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Discard review and edit' }));
  expect(await screen.findByRole('textbox', { name: 'Unsent reply' })).toHaveValue(pending.body);
  expect(reject).toHaveBeenCalledTimes(1);
  expect(approve).toHaveBeenCalledTimes(1);
});

it('requires a new explicit review after a confirmed failure', async () => {
  const user = userEvent.setup();
  const failed = { ...pending, state: 'failed' as const };
  const { approve, create } = setupMail({ ...report, mailDraft: failed });
  await user.click(await screen.findByRole('button', { name: 'Prepare a new review' }));
  expect(screen.getByRole('textbox', { name: 'Subject' })).toHaveValue(pending.subject);
  expect(screen.queryByRole('button', { name: 'Send saved draft' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Choose email account' }));
  await user.selectOptions(screen.getByRole('combobox', { name: 'From' }), 'gmail-1');
  expect(create).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Review email' }));
  expect(create).toHaveBeenCalledTimes(1);
  expect(await screen.findByRole('button', { name: 'Send saved draft' })).toBeVisible();
  expect(approve).not.toHaveBeenCalled();
});

it('withdraws a pending version on a stale source and keeps only the discard action', async () => {
  const { get, approve, reject } = setupMail(saved);
  const button = await screen.findByRole('button', { name: 'Send saved draft' });
  get.mockResolvedValue({
    ...saved, markdown: 'Please check the changed quote.', draft: null,
    sources: [{ path: 'pine.txt', status: 'changed' }, report.sources[1]],
    mailDraft: { ...pending, body: '', to: [], subject: '' },
  });
  fireEvent.click(button);
  expect(await screen.findByText(/Please check the changed quote/)).toBeVisible();
  expect(screen.queryByText(/Please confirm Friday|RM 85/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Send saved draft' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reject draft' }));
  await waitFor(() => expect(reject).toHaveBeenCalledTimes(1));
  expect(approve).not.toHaveBeenCalled();
});

it('drops obsolete preflight responses when the conversation changes', async () => {
  const { get, view, approve } = setupMail(saved);
  const button = await screen.findByRole('button', { name: 'Send saved draft' });
  let finish!: (value: QuoteComparison) => void;
  get.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  fireEvent.click(button);
  view.rerender(chat([message], 'second'));
  await act(async () => finish(saved));
  expect(approve).not.toHaveBeenCalled();
});

it.each(['sending', 'failed', 'unknown'] as const)('reports %s without offering another send', async (state) => {
  const { approve } = setupMail(saved);
  approve.mockResolvedValue({ ...pending, state });
  fireEvent.click(await screen.findByRole('button', { name: 'Send saved draft' }));
  const expected = { sending: /Sending\. Refresh/, failed: /Sending failed/, unknown: /Delivery is uncertain/ };
  expect(await screen.findByText(expected[state])).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Send saved draft' })).toBeNull();
  expect(screen.queryByText('Email sent.')).toBeNull();
  expect(approve).toHaveBeenCalledTimes(1);
});

it('keeps an interrupted send blocked across reload, then reconciles a confirmed delivery', async () => {
  const { get, approve, view } = setupMail(saved);
  approve.mockRejectedValue(new Error('Secret transport details'));
  fireEvent.click(await screen.findByRole('button', { name: 'Send saved draft' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/Delivery is uncertain/);
  view.unmount();
  render(chat());
  expect(await screen.findByRole('alert')).toHaveTextContent(/Do not resend/);
  expect(screen.queryByRole('button', { name: 'Send saved draft' })).toBeNull();
  expect(screen.queryByText(/Secret transport/)).toBeNull();
  get.mockResolvedValue({ ...saved, mailDraft: { ...pending, state: 'sent' } });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh delivery status' }));
  expect(await screen.findByText('Email sent.')).toBeVisible();
  expect(approve).toHaveBeenCalledTimes(1);
});
