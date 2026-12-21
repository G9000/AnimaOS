import type { QuoteComparison } from '@animaos/sdk';
import { act, fireEvent, render, screen } from '@testing-library/react';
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
    { path: 'pine.txt', status: 'current' },
    { path: 'oak.txt', status: 'current' },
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
  expect(await screen.findByRole('textbox')).toHaveValue(report.draft);
  view.rerender(chat());
  expect(await screen.findByRole('textbox')).toHaveValue('Please confirm Friday.');
  await user.clear(screen.getByRole('textbox'));
  view.unmount();
  render(chat());
  expect(await screen.findByRole('textbox')).toHaveValue('');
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
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Private edit' } });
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
    expect(await screen.findByRole('textbox')).toHaveValue(report.draft);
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
  await screen.findByRole('textbox');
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
