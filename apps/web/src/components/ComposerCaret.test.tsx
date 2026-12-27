import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { Composer } from './ChatScreen';

function renderComposer() {
  const report = {
    path: 'report.md',
    name: 'report.md',
    sizeBytes: 1,
    modifiedAtMs: 1,
  };
  const files = { list: async () => [report], attach: vi.fn(async () => {}) };
  const onSend = vi.fn();
  function Draft() {
    const [draft, setDraft] = useState('');
    return (
      <Composer
        agentName="Nova"
        draft={draft}
        setDraft={setDraft}
        files={files}
        attachments={{ items: [], onAdd: vi.fn(), onRemove: vi.fn() }}
        disabled={false}
        sending={false}
        error={null}
        onSend={onSend}
        onDismissError={vi.fn()}
      />
    );
  }
  render(<Draft />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  return { input, files, onSend };
}

it('keeps typing in order when a frame lands during the next file mention', async () => {
  const user = userEvent.setup();
  const { input, files, onSend } = renderComposer();
  await user.type(input, 'Read @rep');
  await screen.findByRole('option', { name: /report\.md/ });

  const frames: FrameRequestCallback[] = [];
  const frame = vi
    .spyOn(window, 'requestAnimationFrame')
    .mockImplementation((callback) => frames.push(callback));
  try {
    await user.keyboard('{Enter}@');
    expect(files.attach).toHaveBeenCalledOnce();
    expect(input).toHaveValue('Read @');
    act(() => frames.splice(0).forEach((callback) => callback(16)));
    await user.keyboard('rep');
    expect(input).toHaveValue('Read @rep');
    expect(screen.getByRole('option', { name: /report\.md/ })).toBeVisible();
    expect(onSend).not.toHaveBeenCalled();
  } finally {
    frame.mockRestore();
  }
});

it('puts the caret at the removed mention before the next keystroke', async () => {
  const user = userEvent.setup();
  const { input } = renderComposer();
  await user.type(input, 'Read @rep first');
  const end = 'Read @rep'.length;
  input.setSelectionRange(end, end);
  fireEvent.select(input);
  const option = await screen.findByRole('option', { name: /report\.md/ });
  await act(async () => {
    fireEvent.mouseDown(option);
  });
  expect(input).toHaveValue('Read first');
  expect(input.selectionStart).toBe('Read '.length);
  await user.keyboard('this ');
  expect(input).toHaveValue('Read this first');
});
