import type { FirstTaskResult } from '@animaos/sdk';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { daemon } from '../../lib/daemon-api';
import { loadSent, pushSent } from '../../lib/sent-history';
import { FirstTaskLauncher } from './FirstTaskGuide';
import { keepResult, previousResult, selectionError, validResult } from './first-task';

const notes = 'Decision: Meet on Tuesday.';
const example: FirstTaskResult = {
  task: 'meeting',
  example: true,
  checked: false,
  markdown: '## Meeting brief\n\nMeet on Tuesday. (launch.md · line 1)',
  questions: ['What are the next steps and who owns them?'],
  reply: null,
  sources: [{ name: 'launch.md', text: 'line 1 | ' + notes, version: 'a'.repeat(64) }],
};

const button = (name: string) => screen.getByRole('button', { name, exact: true });
const request = () => screen.getByRole('textbox', { name: 'Task request' });
const file = (name: string, text = notes) => new File([text], name, { type: 'text/plain' });

async function begin() {
  const user = userEvent.setup();
  render(<FirstTaskLauncher location="chat" />);
  await user.click(button('Try a task'));
  await user.click(button('Prepare a meeting brief'));
  return user;
}

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it('keeps example prompts separate from ordinary recall and leaves incomplete evidence reviewable', async () => {
  const send = vi.spyOn(daemon, 'firstTask').mockResolvedValue(example);
  pushSent('Anima', 'Original private chat');
  const user = await begin();
  expect(request()).toHaveFocus();
  await user.clear(request());
  await user.keyboard('{ArrowUp}');
  expect(request()).toHaveValue('');
  await user.type(request(), 'Prepare a meeting brief for the launch');
  expect(send).not.toHaveBeenCalled();
  await user.keyboard('{Enter}');
  expect(send).toHaveBeenCalledExactlyOnceWith({
    task: 'meeting', example: true, prompt: 'Prepare a meeting brief for the launch', files: [],
  }, expect.any(AbortSignal));
  expect(loadSent('Anima')).toEqual(['Original private chat']);
  expect(await screen.findByText('More evidence needed')).toBeVisible();
  await user.click(button('Open result'));
  expect(screen.getByText(example.questions[0])).toBeVisible();
  await user.click(button('Back to chat'));
  await user.click(button('Try a task'));
  expect(screen.getByText('Local example')).toBeVisible();
  expect(button('Open result')).toHaveFocus();
  expect(send).toHaveBeenCalledTimes(1);
  await user.click(button('Clear result'));
  expect(previousResult()).toBeNull();
  await user.click(button('Try a task'));
  expect(button('Compare two quotes')).toHaveFocus();
});

it('requires a deliberate send and rejects a different example or source before accepting selected notes', async () => {
  const selected = {
    ...example, example: false,
    markdown: '![remote](https://outside.invalid/pixel) [open](https://outside.invalid/) <img src="remote"> Decision',
  };
  const send = vi.spyOn(daemon, 'firstTask')
    .mockResolvedValueOnce(example)
    .mockResolvedValueOnce({ ...selected, sources: [{ ...example.sources[0], name: 'other.md' }] })
    .mockResolvedValueOnce(selected);
  const user = await begin();
  await user.click(button('Use my files'));
  expect(button('Send')).toBeDisabled();
  await user.upload(screen.getByLabelText('Choose files'), file('launch.md'));
  expect(send).not.toHaveBeenCalled();
  for (let attempt = 0; attempt < 2; attempt++) {
    await user.click(button('Send'));
    expect(await screen.findByText(/did not match your selection/)).toBeVisible();
    expect(previousResult()).toBeNull();
  }
  await user.click(button('Send'));
  await screen.findByText('More evidence needed');
  expect(send).toHaveBeenLastCalledWith({
    task: 'meeting', example: false, prompt: 'Prepare a meeting brief',
    files: [{ name: 'launch.md', dataBase64: btoa(notes) }],
  }, expect.any(AbortSignal));
  expect(previousResult()).toEqual(selected);
  expect(JSON.stringify(sessionStorage)).not.toContain(btoa(notes));
  await user.click(button('Open result'));
  const result = within(screen.getByRole('region', { name: 'Task result' }));
  expect(result.queryByRole('link')).toBeNull();
  expect(result.queryByRole('img')).toBeNull();
  await user.click(button('Show source launch.md'));
  expect(result.getByText('line 1 | ' + notes)).toBeVisible();
  await user.click(button('Choose another task'));
  expect(previousResult()).toBeNull();
});

it('cancels an outstanding request when leaving the guide', async () => {
  let finish!: (value: FirstTaskResult) => void;
  const late = new Promise<FirstTaskResult>((resolve) => { finish = resolve; });
  const send = vi.spyOn(daemon, 'firstTask').mockReturnValue(late);
  const user = await begin();
  await user.click(button('Send'));
  expect(screen.getByRole('status')).toHaveTextContent('Checking the local example');
  await user.click(button('Back to chat'));
  expect(send.mock.calls[0][1].aborted).toBe(true);
  await act(async () => { finish(example); await late; });
  expect(previousResult()).toBeNull();
});

it('can review the result even with tab storage disabled', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  vi.spyOn(daemon, 'firstTask').mockResolvedValue(example);
  const user = await begin();
  await user.click(button('Send'));
  expect(await screen.findByText(/storage is unavailable/)).toBeVisible();
  await user.click(button('Open result'));
  expect(screen.getByText(example.questions[0])).toBeVisible();
  expect(previousResult()).toBeNull();
});

it('ignores invalid stored results and refuses ambiguous or oversized selections', () => {
  keepResult({ ...example, questions: [] });
  expect(previousResult()).toBeNull();
  expect(validResult({ ...example, reply: 'Send this' })).toBe(false);
  expect(validResult({ ...example, sources: [{ ...example.sources[0], version: 'short' }] })).toBe(false);
  expect(selectionError('quotes', [file('one.txt')])).toMatch(/exactly two/);
  expect(selectionError('quotes', [file('one.txt'), file('ONE.txt')])).toMatch(/different names/);
  expect(selectionError('meeting', [file('empty.txt', '')])).toMatch(/content/);
  expect(selectionError('meeting', [file('large.md', 'x'.repeat(32769))])).toMatch(/32 KiB/);
  expect(selectionError('meeting', [file('../outside.md')])).toMatch(/filenames/);
  expect(selectionError('meeting', [file('script.js')])).toMatch(/TXT/);
  expect(selectionError('meeting', [file('Meeting (1).XLSX'), file('会議.pdf')])).toBeNull();
});
