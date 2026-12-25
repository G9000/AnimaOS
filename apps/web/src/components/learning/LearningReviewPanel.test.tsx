import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DaemonHttpError } from '@animaos/sdk';
import type {
  LearningReview,
  LearningSkillDraftInput,
} from '@animaos/sdk';
import { skillDraftFixture } from '../../test/skills';
import { skillFixture } from '../../test/skills';
import {
  LearningReviewPanel,
  type LearningReviewApi,
} from './LearningReviewPanel';
import { learningReviewsChanged } from '../../lib/inbox-events';

function review(overrides: Partial<LearningReview> = {}): LearningReview {
  return {
    id: 'review-1',
    agentId: 'agent-1',
    sourceRunId: 'run-1',
    sessionId: 'chat:1',
    trigger: 'manual',
    policyVersion: 1,
    evidenceDigest: 'digest',
    evidenceBrief: 'The task completed after checking the source.',
    evidenceAnchors: ['run-1'],
    state: 'completed',
    reservedAtMs: 1,
    startedAtMs: 2,
    finishedAtMs: 3,
    model: 'gpt-5.5',
    provider: 'openai',
    usage: null,
    usageComplete: false,
    error: null,
    proposals: [
      {
        id: 'proposal-1',
        observation: 'The result was checked against a source.',
        suggestion: 'Keep a source citation with future summaries.',
        anchors: ['run-1'],
        decision: 'pending',
        decisionVersion: 3,
      },
    ],
    ...overrides,
  };
}

function apiMock(
  overrides: Partial<LearningReviewApi> = {},
): LearningReviewApi {
  return {
    policy: vi.fn(async () => ({
      autoEnabled: false,
      dailyLimit: 2,
      pendingLimit: 10,
      timeoutMs: 20_000,
    })),
    setPolicy: vi.fn(async (_id, input) => ({
      autoEnabled: input.autoEnabled,
      dailyLimit: 2,
      pendingLimit: 10,
      timeoutMs: 20_000,
    })),
    listReviews: vi.fn(async () => []),
    getReview: vi.fn(async () => review()),
    cancelReview: vi.fn(async (_agentId, id) =>
      review({ id, state: 'cancelled' }),
    ),
    decideProposal: vi.fn(async (_agentId, reviewId, proposalId, input) =>
      review({
        id: reviewId,
        proposals: [
          {
            ...review().proposals[0]!,
            id: proposalId,
            decision: input.decision,
            decisionVersion: input.expectedVersion + 1,
          },
        ],
      }),
    ),
    listSkills: vi.fn(async () => []),
    skill: vi.fn(async () => ({ skill: null, file: null })),
    createSkillDraft: vi.fn(async () => {
      throw new Error('No skill draft fixture');
    }),
    ...overrides,
  };
}

const LESSON = 'Keep a source citation with future summaries.';

/** Opens the row that starts with this title. */
async function openRow(
  user: ReturnType<typeof userEvent.setup>,
  title: string | RegExp = LESSON,
) {
  const row = (
    await screen.findByText(title, { selector: '.sk-row-title' })
  ).closest('li')!;
  await user.click(row.querySelector('summary')!);
  return row;
}

describe('LearningReviewPanel', () => {
  it('M39_offers_explicit_skill_draft_handoff_from_a_read_review', async () => {
    const user = userEvent.setup();
    const completed = review({ id: 'review-for-draft' });
    const api = apiMock({
      listReviews: vi.fn(async () => [completed]),
      getReview: vi.fn(async () => completed),
    });
    render(<LearningReviewPanel agentId="agent-1" api={api} />);

    await openRow(user);
    expect(
      await screen.findByRole('button', { name: 'Make it a skill' }),
    ).toBeVisible();
  });

  it('creates only a pending draft with the exact edited bytes, source digest, version, and selected base hash', async () => {
    const user = userEvent.setup();
    const completed = review({ id: 'review-for-draft' });
    const existing = skillFixture('source-checking', {
      name: 'Source checking',
      description: 'Check cited sources.',
      approvedHash: 'approved-hash',
    });
    const draft = skillDraftFixture('skd-learning', {
      slug: existing.slug,
      name: 'Source checking',
      description: 'Check cited sources.',
      body: 'Verify the cited source before summarizing.',
      learningSource: {
        agentId: 'agent-1',
        reviewId: completed.id,
        proposalId: completed.proposals[0]!.id,
        sourceRunId: completed.sourceRunId,
        sessionId: completed.sessionId,
        evidenceDigest: completed.evidenceDigest,
        decisionVersion: 3,
      },
    });
    const createSkillDraft = vi.fn(
      async (
        _agentId: string,
        _reviewId: string,
        _proposalId: string,
        _input: LearningSkillDraftInput,
      ) => draft,
    );
    const api = apiMock({
      listReviews: vi.fn(async () => [completed]),
      getReview: vi.fn(async () => completed),
      listSkills: vi.fn(async () => [existing]),
      skill: vi.fn(async () => ({
        skill: existing,
        file: {
          hash: 'current-file-hash',
          name: existing.name,
          description: existing.description,
          body: 'Existing instructions.',
          problem: null,
        },
      })),
      createSkillDraft,
    });
    const onOpenSkills = vi.fn();
    render(
      <LearningReviewPanel
        agentId="agent-1"
        api={api}
        onOpenSkills={onOpenSkills}
      />,
    );
    await openRow(user);
    await user.click(
      await screen.findByRole('button', { name: 'Make it a skill' }),
    );
    const base = await screen.findByLabelText('Start from');
    await waitFor(() => expect(base).toBeEnabled());
    await user.selectOptions(base, 'source-checking');

    const body = await screen.findByRole('textbox', {
      name: 'Instructions',
    });
    await waitFor(() =>
      expect(body).toHaveValue(
        'Existing instructions.\n\nKeep a source citation with future summaries.',
      ),
    );
    await user.clear(body);
    await user.type(body, 'Verify the cited source before summarizing.');
    await user.click(
      screen.getByRole('button', { name: 'Add to Skills' }),
    );

    await waitFor(() =>
      expect(createSkillDraft).toHaveBeenCalledWith(
        'agent-1',
        'review-for-draft',
        'proposal-1',
        {
          expectedVersion: 3,
          evidenceDigest: 'digest',
          skill: {
            slug: 'source-checking',
            name: 'Source checking',
            description: 'Check cited sources.',
            body: 'Verify the cited source before summarizing.',
            expectedHash: 'current-file-hash',
          },
        },
      ),
    );
    expect(
      await screen.findByText(/Keep or discard it in Skills/),
    ).toBeVisible();
    // The skill is where it is decided now, so it is not asked twice.
    expect(screen.queryByRole('button', { name: 'Got it' })).toBeNull();
    await user.click(
      screen.getByRole('button', { name: 'Look at the skill' }),
    );
    expect(onOpenSkills).toHaveBeenCalledOnce();
  });

  it('keeps every edited skill field visible when the source or base hash conflicts', async () => {
    const user = userEvent.setup();
    const api = apiMock({
      listReviews: vi.fn(async () => [review()]),
      createSkillDraft: vi.fn(async () => {
        throw new DaemonHttpError(409, { error: 'Source evidence changed' });
      }),
    });
    render(<LearningReviewPanel agentId="agent-1" api={api} />);
    await openRow(user);
    await user.click(
      await screen.findByRole('button', { name: 'Make it a skill' }),
    );
    const slug = await screen.findByRole('textbox', { name: 'Folder name' });
    const name = screen.getByRole('textbox', { name: 'Name' });
    const description = screen.getByRole('textbox', {
      name: 'When to use it',
    });
    const body = screen.getByRole('textbox', { name: 'Instructions' });
    await user.clear(slug);
    await user.type(slug, 'reviewed-source-check');
    await user.clear(name);
    await user.type(name, 'Reviewed source check');
    await user.clear(description);
    await user.type(description, 'Check source material.');
    await user.clear(body);
    await user.type(body, 'Compare the cited source.');
    await user.click(
      screen.getByRole('button', { name: 'Add to Skills' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /edits are kept/,
    );
    expect(slug).toHaveValue('reviewed-source-check');
    expect(name).toHaveValue('Reviewed source check');
    expect(description).toHaveValue('Check source material.');
    expect(body).toHaveValue('Compare the cited source.');
  });

  it('clears a pending base-skill read when switching back to a new skill', async () => {
    const user = userEvent.setup();
    const existing = skillFixture('slow-skill');
    let resolveSkill!: (
      value: Awaited<ReturnType<LearningReviewApi['skill']>>,
    ) => void;
    const api = apiMock({
      listReviews: vi.fn(async () => [review()]),
      listSkills: vi.fn(async () => [existing]),
      skill: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveSkill = resolve;
          }),
      ),
    });
    render(<LearningReviewPanel agentId="agent-1" api={api} />);
    await openRow(user);
    await user.click(
      await screen.findByRole('button', { name: 'Make it a skill' }),
    );
    const base = await screen.findByLabelText('Start from');
    await waitFor(() => expect(base).toBeEnabled());
    await user.selectOptions(base, 'slow-skill');
    expect(await screen.findByText('Reading that skill…')).toBeVisible();

    await user.selectOptions(base, '');
    expect(
      screen.queryByText('Reading that skill…'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Add to Skills' }),
    ).toBeEnabled();

    resolveSkill({
      skill: existing,
      file: {
        hash: 'late-hash',
        name: existing.name,
        description: existing.description,
        body: 'late body',
        problem: null,
      },
    });
    expect(
      await screen.findByRole('textbox', { name: 'Instructions' }),
    ).toHaveValue('Keep a source citation with future summaries.');
  });

  it('does not attach a delayed old-agent skill draft to a new agent review', async () => {
    const user = userEvent.setup();
    let resolveDraft!: (value: ReturnType<typeof skillDraftFixture>) => void;
    const oldReview = review({ agentId: 'agent-old', id: 'same-review' });
    const newReview = review({ agentId: 'agent-new', id: 'same-review' });
    const api = apiMock({
      listReviews: vi.fn(async (agentId) => [
        agentId === 'agent-old' ? oldReview : newReview,
      ]),
      getReview: vi.fn(async (agentId) =>
        agentId === 'agent-old' ? oldReview : newReview,
      ),
      createSkillDraft: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveDraft = resolve;
          }),
      ),
    });
    const view = render(<LearningReviewPanel agentId="agent-old" api={api} />);
    await openRow(user);
    await user.click(
      await screen.findByRole('button', { name: 'Make it a skill' }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Add to Skills' }),
    );
    await waitFor(() => expect(api.createSkillDraft).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: 'Got it' })).toBeDisabled();

    view.rerender(<LearningReviewPanel agentId="agent-new" api={api} />);
    await openRow(user);
    await screen.findByRole('button', { name: 'Make it a skill' });
    resolveDraft(skillDraftFixture('old-agent-draft'));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Make it a skill' }),
      ).toBeVisible(),
    );
    expect(
      screen.queryByText(/Keep or discard it in Skills/),
    ).not.toBeInTheDocument();
  });

  it('persists the optional automatic-review policy separately from settings save', async () => {
    const user = userEvent.setup();
    const api = apiMock();
    render(<LearningReviewPanel agentId="agent-1" api={api} />);

    const optIn = await screen.findByRole('switch', {
      name: /Look back after each longer task/,
    });
    await waitFor(() => expect(optIn).toBeEnabled());
    expect(optIn).not.toBeChecked();
    await user.click(optIn);

    await waitFor(() =>
      expect(api.setPolicy).toHaveBeenCalledWith('agent-1', {
        autoEnabled: true,
      }),
    );
    expect(optIn).toBeChecked();
    expect(api.policy).toHaveBeenCalledWith('agent-1', expect.anything());
  });

  it('reads, cancels and resolves suggestions with the exact proposal version', async () => {
    const user = userEvent.setup();
    const queued = review({
      id: 'review-running',
      state: 'running',
      proposals: [],
    });
    const completed = review({ id: 'review-complete' });
    const api = apiMock({
      listReviews: vi.fn(async () => [queued, completed]),
      getReview: vi.fn(async () => completed),
      cancelReview: vi.fn(async (_agentId, id) =>
        review({ id, state: 'cancelled', proposals: [] }),
      ),
    });
    render(<LearningReviewPanel agentId="agent-1" api={api} />);

    await screen.findByText('Looking back now…');
    const completedRow = await openRow(user);
    expect(within(completedRow).getByText('Waits for you')).toBeVisible();
    expect(
      await screen.findByText('The task completed after checking the source.'),
    ).toBeInTheDocument();
    expect(api.getReview).toHaveBeenCalledWith('agent-1', 'review-complete');

    await user.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() =>
      expect(api.cancelReview).toHaveBeenCalledWith(
        'agent-1',
        'review-running',
      ),
    );
    // Stopped with nothing found, it goes with the others that found nothing.
    expect(
      await screen.findByRole('button', { name: 'Show 1 that found nothing' }),
    ).toBeVisible();

    const acknowledge = await screen.findByRole('button', {
      name: 'Got it',
    });
    await user.click(acknowledge);
    expect(api.decideProposal).toHaveBeenCalledWith(
      'agent-1',
      'review-complete',
      'proposal-1',
      {
        decision: 'acknowledged',
        expectedVersion: 3,
      },
    );
    await waitFor(() =>
      expect(
        screen.getByText('Seen', { selector: '.learning-lesson-outcome' }),
      ).toBeVisible(),
    );
  });

  it('refreshes a review after a stale proposal decision and leaves it available to inspect', async () => {
    const user = userEvent.setup();
    const current = review({
      proposals: [
        {
          ...review().proposals[0]!,
          decisionVersion: 4,
        },
      ],
    });
    const api = apiMock({
      listReviews: vi
        .fn()
        .mockResolvedValueOnce([review()])
        .mockResolvedValue([current]),
      decideProposal: vi.fn(async () => {
        throw new Error('Proposal changed; review it again');
      }),
    });
    render(<LearningReviewPanel agentId="agent-1" api={api} />);

    await openRow(user);
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Proposal changed',
    );
    await waitFor(() => expect(api.listReviews).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeVisible();
  });

  it('follows a skill that was kept or discarded elsewhere', async () => {
    const waiting = review({
      proposals: [
        {
          ...review().proposals[0]!,
          skillDraftId: 'skd_1',
          skillCandidate: { slug: 'cite-sources', expected_hash: null },
        },
      ],
    });
    const kept = review({
      proposals: [
        {
          ...waiting.proposals[0]!,
          decision: 'acknowledged',
          decisionVersion: 4,
        },
      ],
    });
    const api = apiMock({
      listReviews: vi
        .fn()
        .mockResolvedValueOnce([waiting])
        .mockResolvedValueOnce([kept]),
    });
    render(<LearningReviewPanel agentId="agent-1" api={api} />);
    expect(await screen.findByText('Cite sources')).toBeVisible();
    expect(screen.getByText('Waits for you')).toBeVisible();

    learningReviewsChanged();
    expect(await screen.findByText(/Skill kept/)).toBeVisible();
    expect(screen.queryByText('Waits for you')).toBeNull();
  });

  it('leaves reviews that found nothing out until asked', async () => {
    const user = userEvent.setup();
    const api = apiMock({
      listReviews: vi.fn(async () => [
        review({ id: 'empty-1', proposals: [] }),
        review({ id: 'empty-2', proposals: [], state: 'failed' }),
        review(),
      ]),
    });
    render(<LearningReviewPanel agentId="agent-1" api={api} />);
    const list = await screen.findByRole('list', { name: 'What it learned' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    await user.click(
      screen.getByRole('button', { name: 'Show 2 that found nothing' }),
    );
    expect(within(list).getByText('Nothing worth keeping')).toBeVisible();
    expect(within(list).getByText('Didn’t finish')).toBeVisible();
  });

  it('has no switch while the agent works on its own', async () => {
    const api = apiMock({
      policy: vi.fn(async () => ({
        mode: 'free' as const,
        autoEnabled: false,
        dailyLimit: 2,
        pendingLimit: 10,
        timeoutMs: 20_000,
      })),
    });
    render(<LearningReviewPanel agentId="agent-1" api={api} />);
    expect(
      await screen.findByText(/keeps what it learns/),
    ).toBeVisible();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByText('Nothing learned yet.')).toBeVisible();
  });

  it('serializes detail reads against cancel decisions so an older read cannot win', async () => {
    const user = userEvent.setup();
    let resolveDetail!: (value: LearningReview) => void;
    const queued = review({
      id: 'review-running',
      state: 'running',
      proposals: [],
    });
    const api = apiMock({
      listReviews: vi.fn(async () => [queued]),
      getReview: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveDetail = resolve;
          }),
      ),
      cancelReview: vi.fn(async (_agentId, id) =>
        review({ id, state: 'cancelled', proposals: [] }),
      ),
    });
    render(<LearningReviewPanel agentId="agent-1" api={api} />);

    const row = await openRow(user, 'Looking back now…');
    const cancel = within(row).getByRole('button', { name: 'Stop' });
    expect(cancel).toBeDisabled();

    resolveDetail(queued);
    await waitFor(() => expect(cancel).toBeEnabled());
    await user.click(cancel);
    expect(
      await screen.findByRole('button', { name: 'Show 1 that found nothing' }),
    ).toBeVisible();
  });

  it('ignores a delayed policy response from the previous agent', async () => {
    let resolveOld!: (
      value: Awaited<ReturnType<LearningReviewApi['policy']>>,
    ) => void;
    const api = apiMock({
      policy: vi.fn((agentId) =>
        agentId === 'agent-old'
          ? new Promise((resolve) => {
              resolveOld = resolve;
            })
          : Promise.resolve({
              autoEnabled: true,
              dailyLimit: 2,
              pendingLimit: 10,
              timeoutMs: 20_000,
            }),
      ),
    });
    const view = render(<LearningReviewPanel agentId="agent-old" api={api} />);
    view.rerender(<LearningReviewPanel agentId="agent-new" api={api} />);
    const checkbox = await screen.findByRole('switch', {
      name: /Look back after each longer task/,
    });
    await waitFor(() => expect(checkbox).toBeChecked());

    resolveOld({
      autoEnabled: false,
      dailyLimit: 2,
      pendingLimit: 10,
      timeoutMs: 20_000,
    });
    await waitFor(() => expect(checkbox).toBeChecked());
  });

  it('lets a new agent change policy while an old agent save is still pending', async () => {
    const user = userEvent.setup();
    let resolveOldWrite!: (
      value: Awaited<ReturnType<LearningReviewApi['setPolicy']>>,
    ) => void;
    const api = apiMock({
      setPolicy: vi.fn((agentId, input) =>
        agentId === 'agent-old'
          ? new Promise((resolve) => {
              resolveOldWrite = resolve;
            })
          : Promise.resolve({
              autoEnabled: input.autoEnabled,
              dailyLimit: 2,
              pendingLimit: 10,
              timeoutMs: 20_000,
            }),
      ),
    });
    const view = render(<LearningReviewPanel agentId="agent-old" api={api} />);
    const checkbox = await screen.findByRole('switch', {
      name: /Look back after each longer task/,
    });
    await waitFor(() => expect(checkbox).toBeEnabled());
    await user.click(checkbox);
    await waitFor(() =>
      expect(api.setPolicy).toHaveBeenCalledWith('agent-old', {
        autoEnabled: true,
      }),
    );

    view.rerender(<LearningReviewPanel agentId="agent-new" api={api} />);
    await waitFor(() => expect(checkbox).toBeEnabled());
    await user.click(checkbox);
    await waitFor(() =>
      expect(api.setPolicy).toHaveBeenCalledWith('agent-new', {
        autoEnabled: true,
      }),
    );
    expect(checkbox).toBeChecked();

    resolveOldWrite({
      autoEnabled: false,
      dailyLimit: 2,
      pendingLimit: 10,
      timeoutMs: 20_000,
    });
    await waitFor(() => expect(checkbox).toBeChecked());
  });

  it('renders each core-memory edit of a conversation review and accepts or rejects it', async () => {
    const user = userEvent.setup();
    const proposal = review().proposals[0]!;
    const conversation = review({
      id: 'review-conversation',
      trigger: 'conversation',
      proposals: [
        {
          ...proposal,
          id: 'edit-add',
          observation: 'The owner asked for kilometres.',
          coreEdit: {
            action: 'add',
            block: 'user',
            text: 'Prefers metric units',
          },
        },
        {
          ...proposal,
          id: 'edit-replace',
          observation: 'The owner corrected the indentation.',
          coreEdit: {
            action: 'replace',
            block: 'notes',
            oldText: 'Indent with tabs',
            text: 'Indent with four spaces',
          },
        },
        {
          ...proposal,
          id: 'edit-remove',
          observation: 'The owner moved.',
          decision: 'acknowledged',
          memoryId: 'mem-1',
          coreEdit: {
            action: 'remove',
            block: 'user',
            oldText: 'Lives in Paris',
          },
        },
        {
          ...proposal,
          id: 'edit-failed',
          observation: 'Too much.',
          decision: 'failed',
          coreEdit: {
            action: 'add',
            block: 'notes',
            text: 'x',
            error:
              'Agent notes is full (2,500/2,500 chars). Replace or remove an entry first.',
          },
        },
      ],
    });
    const api = apiMock({
      listReviews: vi.fn(async () => [conversation]),
      getReview: vi.fn(async () => conversation),
      decideProposal: vi.fn(async (_agentId, _reviewId, proposalId, input) => ({
        ...conversation,
        proposals: conversation.proposals.map((item) =>
          item.id === proposalId
            ? {
                ...item,
                decision: input.decision,
                decisionVersion: input.expectedVersion + 1,
              }
            : item,
        ),
      })),
    });
    render(<LearningReviewPanel agentId="agent-1" api={api} />);

    expect(await screen.findByText(/From your conversation/)).toBeVisible();
    await openRow(user, 'Add to About you: Prefers metric units · and 3 more');
    expect(
      await screen.findByText('Add to About you: Prefers metric units'),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Replace in Agent notes: Indent with tabs → Indent with four spaces',
      ),
    ).toBeVisible();
    expect(
      screen.getByText('Remove from About you: Lives in Paris'),
    ).toBeVisible();
    expect(screen.getByText('Remembered')).toBeVisible();
    expect(
      screen.getByText(
        'Not saved: Agent notes is full (2,500/2,500 chars). Replace or remove an entry first.',
      ),
    ).toBeVisible();
    // A core edit is not advice and never becomes a skill draft.
    expect(
      screen.queryByRole('button', { name: 'Make it a skill' }),
    ).toBeNull();

    const [accept] = screen.getAllByRole('button', { name: 'Remember it' });
    await user.click(accept!);
    expect(api.decideProposal).toHaveBeenCalledWith(
      'agent-1',
      'review-conversation',
      'edit-add',
      { decision: 'acknowledged', expectedVersion: 3 },
    );
    await waitFor(() =>
      expect(screen.getAllByText('Remembered')).toHaveLength(2),
    );
    await user.click(screen.getByRole('button', { name: 'Don’t' }));
    expect(api.decideProposal).toHaveBeenCalledWith(
      'agent-1',
      'review-conversation',
      'edit-replace',
      { decision: 'dismissed', expectedVersion: 3 },
    );
    expect(await screen.findByText('Dismissed')).toBeVisible();
  });
});
