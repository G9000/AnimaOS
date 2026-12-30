import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveAppearancePreferences } from '../../lib/appearance-preferences';
import { sessionFixture } from '../../test/sessions';
import { runFixture } from '../../test/live';
import { ConversationControls, ConversationRevisions } from './ConversationControls';

beforeEach(() => saveAppearancePreferences({ showWork: true }));
afterEach(() => saveAppearancePreferences({ showWork: false }));

describe('ConversationControls', () => {
  it('keeps the waiting messages to itself in the simple view', () => {
    saveAppearancePreferences({ showWork: false });
    render(
      <ConversationControls
        session={sessionFixture('room-7')}
        messages={[]}
        runs={[
          runFixture('waiting', {
            sessionId: 'room-7',
            status: 'queued',
            source: 'web',
          }),
        ]}
        enabled
        onQueuePatch={vi.fn()}
      />,
    );
    expect(screen.queryByText(/Waiting messages/)).not.toBeInTheDocument();
  });

  it('offers safe revisions and a link to the source', () => {
    const revise = vi.fn();
    const openSource = vi.fn();
    render(
      <ConversationRevisions
        session={sessionFixture('revision', { parentSessionId: 'source' })}
        messages={[]}
        runs={[]}
        enabled
        onRevise={revise}
        onOpenSource={openSource}
      />,
    );
    fireEvent.click(screen.getByText('Branch, undo or retry'));
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry latest prompt' }),
    );
    expect(revise).toHaveBeenCalledWith('retry');
    expect(
      screen.getByText(/cannot reverse completed actions/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open original chat' }));
    expect(openSource).toHaveBeenCalledWith('source');
  });

  it('allows a checked request to move without editing the reviewed message', async () => {
    const patch = vi.fn().mockResolvedValue(true);
    const first = runFixture('first', { sessionId: 'room-7', status: 'queued', queueOrder: 0, source: 'web' });
    const checked = runFixture('checked', {
      sessionId: 'room-7', status: 'queued', queueOrder: 1, source: 'web',
      outcome: {
        definition: { criteria: [{ kind: 'file_exists', id: 'saved', path: 'budget.xlsx' }] },
        rootRunId: 'checked', revision: 1, status: 'pending', iterations: [], repairPaths: [],
        taskSha256: '1'.repeat(64), modelSha256: '2'.repeat(64), workspaceSha256: '3'.repeat(64),
        sourceSha256: '4'.repeat(64), consumedCorrections: 0,
      },
    });
    render(<ConversationControls session={sessionFixture('room-7')} messages={[]}
      runs={[first, checked]} enabled onQueuePatch={patch} />);
    expect(screen.getByText(/Cancel and resend/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit queued message 2' })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Move queued message 2 up' })));
    expect(patch.mock.calls).toEqual([[checked, { beforeRunId: 'first' }]]);
  });

  it('edits and reorders ordinary waiting prompts without exposing protected inputs', async () => {
    const patch = vi.fn().mockResolvedValue(true);
    const first = runFixture('first', {
      sessionId: 'room-7',
      status: 'queued',
      queueOrder: 0,
      source: 'web',
      plan: true,
    });
    const second = runFixture('second', {
      sessionId: 'room-7',
      status: 'queued',
      queueOrder: 1,
      source: 'api',
    });
    const system = runFixture('system', {
      sessionId: 'room-7',
      status: 'queued',
      source: 'schedule',
    });
    render(
      <ConversationControls
        session={sessionFixture('room-7')}
        messages={[]}
        runs={[second, system, first]}
        enabled
        onQueuePatch={patch}
      />,
    );
    await act(async () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'Move queued message 2 up' }),
      ),
    );
    expect(patch).toHaveBeenCalledWith(second, { beforeRunId: 'first' });
    expect(
      screen.queryByRole('button', { name: 'Edit queued message 3' }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Edit queued message 1' }),
    );
    expect(screen.getByText('Plan · Review before changes')).toBeVisible();
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Edit waiting message 1' }),
      { target: { value: 'Changed waiting instruction' } },
    );
    await act(async () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'Save waiting message' }),
      ),
    );
    expect(patch).toHaveBeenLastCalledWith(first, {
      text: 'Changed waiting instruction',
    });
  });
});
