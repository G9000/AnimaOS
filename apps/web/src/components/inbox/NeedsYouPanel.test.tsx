import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { describe, expect, it, vi } from 'vitest';
import type { Approval, LearningProposal, LearningReview } from '@animaos/sdk';

import type { TelegramConnector } from '../../lib/daemon-api';
import type { NeedsYouItem } from '../../lib/needs-you';
import { approvalFixture } from '../../test/live';
import { NeedsYouPanel, type DoneToday } from './NeedsYouPanel';

const approval = {
  id: 'ap-1',
  agentId: 'agent-1',
  sessionId: 'chat:main',
  tool: 'propose_plan',
  class: 'write',
  arguments: JSON.stringify({
    title: 'Lisbon trip',
    steps: ['Compare flights', 'Book the flight'],
  }),
  createdAtMs: Date.now(),
  revision: 3,
} as Approval;

const items: NeedsYouItem[] = [
  { kind: 'approve', id: 'approval:ap-1', atMs: Date.now(), approval },
  {
    kind: 'pair',
    id: 'pair:tg-1',
    atMs: Date.now(),
    connector: { id: 'tg-1' } as TelegramConnector,
    chatId: '101',
    chatName: 'julio',
  },
];

function renderPanel(
  overrides: Partial<Parameters<typeof NeedsYouPanel>[0]> = {},
) {
  const props = {
    items,
    agentName: 'anima',
    decideApproval: vi.fn().mockResolvedValue(null),
    approvePairing: vi.fn().mockResolvedValue(true),
    openSession: vi.fn(),
    openPage: vi.fn(),
    decideLesson: vi.fn().mockResolvedValue(null),
    done: { state: 'loading' } as DoneToday,
    onShowDone: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<NeedsYouPanel {...props} />);
  return props;
}

describe('NeedsYouPanel', () => {
  it.each([
    'desktop_act',
    'desktop_observe',
    'bash',
    'bg_start',
    'app_start',
    'acp_start',
    'acp_execute',
  ])(
    'keeps %s details and the approval decision in the full owner review',
    async (tool) => {
      const user = userEvent.setup();
      const request = approvalFixture('private', {
        tool,
        arguments: JSON.stringify({
          command: 'private-command ' + 'x'.repeat(150),
          cwd: 'private-folder',
          target: 'private-window',
          value: 'private-entry',
        }),
      });
      const props = renderPanel({
        items: [
          { kind: 'approve', id: request.id, atMs: 1, approval: request },
        ],
      });
      const list = screen.getByRole('list', { name: 'Waiting for you' });
      expect(list).not.toHaveTextContent('private-');
      expect(
        within(list).queryByRole('button', { name: 'Allow once' }),
      ).toBeNull();
      const review = within(list).getByRole('button', {
        name: 'Review request',
      });
      expect(review.closest('[data-agent-hidden]')).toBeTruthy();
      const agent = createAgent({ allow: () => true });
      expect(
        agent.snapshot().some((entry) => entry.label === 'Review request'),
      ).toBe(false);
      review.focus();
      await user.keyboard('{Enter}');
      expect(props.openSession).not.toHaveBeenCalled();
      expect(props.onClose).not.toHaveBeenCalled();
      expect(props.decideApproval).not.toHaveBeenCalled();
      const details = within(list).getByRole('region', {
        name: `Approval needed: ${tool}`,
      });
      expect(details).toHaveTextContent('private-folder');
      expect(details).toHaveTextContent('private-window');
      expect(details).toHaveTextContent('private-entry');
      expect(details).toHaveTextContent('x'.repeat(150));
      expect(JSON.stringify(agent.snapshot())).not.toContain('private-');
      expect(
        within(details).getByRole('button', { name: 'Allow once' }),
      ).toBeVisible();
      await user.click(
        within(list).getByRole('button', { name: 'Hide request' }),
      );
      expect(list).not.toHaveTextContent('private-');
      await user.click(within(list).getByRole('button', { name: 'Open chat' }));
      expect(props.openSession).toHaveBeenCalledExactlyOnceWith(
        request.agentId,
        request.sessionId,
      );
      expect(props.onClose).toHaveBeenCalledOnce();
      expect(props.decideApproval).not.toHaveBeenCalled();
    },
  );

  it('allows exact inspections for this run without creating a broader rule', async () => {
    const user = userEvent.setup();
    const request = approvalFixture('inspect', {
      tool: 'bash',
      class: 'exec',
      arguments: '{"command":"pwd"}',
      canAllowRun: true,
      matcherKinds: ['command_prefix', 'any'],
      suggestedMatcher: { kind: 'command_prefix', value: 'pwd' },
    });
    const props = renderPanel({
      items: [{ kind: 'approve', id: request.id, atMs: 1, approval: request }],
    });
    await user.click(screen.getByRole('button', { name: 'Review request' }));
    const card = within(
      screen.getByRole('region', { name: 'Approval needed: bash' }),
    );
    expect(
      card.queryByRole('button', { name: 'Allow for this session' }),
    ).toBeNull();
    expect(card.queryByRole('button', { name: 'Always allow' })).toBeNull();
    await user.click(
      card.getByRole('button', { name: 'Allow exact repeats this run' }),
    );
    expect(props.decideApproval).toHaveBeenCalledExactlyOnceWith(
      request,
      expect.objectContaining({ decision: 'allow_run' }),
    );
  });

  it('starts a plan with the approval’s own decision and approves a Telegram chat', async () => {
    const user = userEvent.setup();
    const props = renderPanel();
    const list = screen.getByRole('list', { name: 'Waiting for you' });
    expect(
      within(list).getByRole('region', { name: 'Plan: Lisbon trip' }),
    ).toBeVisible();

    expect(within(list).getByText('Book the flight')).toBeVisible();
    expect(within(list).getByRole('button', { name: 'Revise' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Start plan' }));
    expect(props.decideApproval).toHaveBeenCalledWith(approval, {
      decision: 'allow_once',
    });

    await user.click(screen.getByRole('button', { name: 'Approve chat' }));
    expect(props.approvePairing).toHaveBeenCalledWith('tg-1', '101');
  });

  it('shows why a decision failed next to the item', async () => {
    const user = userEvent.setup();
    renderPanel({
      decideApproval: vi
        .fn()
        .mockResolvedValue('This approval is no longer waiting.'),
    });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This approval is no longer waiting.',
    );
  });

  it('opens the chat an approval came from and closes', async () => {
    const user = userEvent.setup();
    const props = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Open chat' }));
    expect(props.openSession).toHaveBeenCalledWith('agent-1', 'chat:main');
    expect(props.onClose).toHaveBeenCalled();
  });

  it('reads today’s activity when Done today opens', async () => {
    const user = userEvent.setup();
    const props = renderPanel({
      done: {
        state: 'ready',
        actions: [
          {
            id: 'a',
            runId: 'run-1',
            sessionId: 'chat:main',
            atMs: Date.now(),
            title: 'Changed a file',
            detail: 'anima.toml',
            failed: false,
          },
        ],
      },
    });
    screen.getByRole('tab', { name: /Needs you/ }).focus();
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: /Done today/ })).toHaveFocus();
    expect(props.onShowDone).not.toHaveBeenCalled();
    await user.keyboard(' ');
    expect(props.onShowDone).toHaveBeenCalledOnce();
    const done = screen.getByRole('list', { name: 'Done today' });
    expect(within(done).getByText('Changed a file')).toBeVisible();
    expect(within(done).getByText('anima.toml')).toBeVisible();
  });

  it('settles a memory edit in place and sends a new skill to where its steps are', async () => {
    const user = userEvent.setup();
    const proposal: LearningProposal = {
      id: 'p-1',
      observation: 'You asked for kilometres twice.',
      suggestion: 'Use metric units.',
      anchors: ['input'],
      decision: 'pending',
      decisionVersion: 0,
      coreEdit: { action: 'add', block: 'user', text: 'Prefers metric units' },
    };
    const skill: LearningProposal = {
      ...proposal,
      id: 'p-2',
      coreEdit: null,
      skillDraftId: 'skd_1',
      skillCandidate: { slug: 'verify-listings', expected_hash: null },
    };
    const review = { id: 'r-1', agentId: 'agent-1' } as LearningReview;
    const props = renderPanel({
      items: [
        { kind: 'review', id: 'one', atMs: Date.now(), review, proposal },
        {
          kind: 'review',
          id: 'two',
          atMs: Date.now(),
          review,
          proposal: skill,
        },
      ],
    });
    expect(
      screen.getByText('Add to About you: Prefers metric units'),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Remember it' }));
    expect(props.decideLesson).toHaveBeenCalledWith(
      review,
      proposal,
      'acknowledged',
    );
    expect(props.onClose).not.toHaveBeenCalled();

    expect(screen.getByText('Verify listings')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Look at it' }));
    expect(props.openPage).toHaveBeenCalledWith('models', 'skills');
  });

  it('says plainly when nothing waits', () => {
    renderPanel({ items: [] });
    expect(screen.getByText(/Nothing needs you right now/)).toBeVisible();
  });
});
