import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  SkillEvaluationReport,
  SkillEvaluationSuiteRecord,
} from '@animaos/sdk';
import { afterEach, expect, it, vi } from 'vitest';

import { daemon } from '../../lib/daemon-api';
import { skillDraftFixture } from '../../test/skills';
import { SkillVersionComparison } from './SkillVersionComparison';

const hash = 'a'.repeat(64);
const draft = skillDraftFixture('skd_compare', {
  baseHash: hash,
  currentHash: hash,
});
const prompt = 'Return the invoice total.';
const expected = '$9';
const suite: SkillEvaluationSuiteRecord = {
  workspace: 'workspace',
  revision: 1,
  suite: {
    enforced: false,
    agentId: 'agent-main',
    fixtures: [
      {
        id: 'Saved example',
        heldout: false,
        required: true,
        prompt,
        oracle: { kind: 'exactText', expected },
      },
    ],
    minImprovement: 0,
    trialsPerFixture: 1,
    maxOutputTokens: 1024,
    trialTimeoutMs: 15000,
  },
};
const trial = {
  fixtureId: 'Saved example',
  repetition: 0,
  error: null,
  usage: {
    prompt_tokens: 10,
    completion_tokens: 2,
    total_tokens: 12,
    cached_prompt_tokens: 0,
    reasoning_tokens: 0,
  },
  usageReported: true,
  usageComplete: true,
  durationMs: 50,
};
const completed: SkillEvaluationReport = {
  id: 'ske_compare',
  identity: {
    workspace: suite.workspace,
    slug: draft.slug,
    suiteRevision: suite.revision,
    suiteDigest: 'suite',
    baselineHash: hash,
    candidateHash: 'b'.repeat(64),
    draftId: draft.id,
    draftDigest: 'draft',
    modelConfigDigest: 'model',
    grader: 'response-oracle-v1',
  },
  agentId: suite.suite.agentId,
  model: 'test-model',
  provider: 'test',
  status: 'passed',
  reservedAtMs: 1,
  finishedAtMs: 2,
  retiredAtMs: 2,
  error: null,
  responseOnly: true,
  usageComplete: true,
  trials: [
    { ...trial, variant: 'baseline', response: '$10' },
    { ...trial, variant: 'candidate', response: expected },
  ],
};

afterEach(() => vi.restoreAllMocks());

it('saves one example, compares both sides, and reloads the saved result without running it again', async () => {
  const user = userEvent.setup();
  const loadSuite = vi
    .spyOn(daemon, 'skillEvaluationSuite')
    .mockResolvedValueOnce(null)
    .mockResolvedValue(suite);
  vi.spyOn(daemon, 'skillDraftComparison')
    .mockResolvedValueOnce(null)
    .mockResolvedValue(completed);
  const save = vi
    .spyOn(daemon, 'saveSkillComparisonExample')
    .mockResolvedValue(suite);
  const compare = vi
    .spyOn(daemon, 'compareSkillDraft')
    .mockResolvedValue({ ...completed, status: 'running', trials: [] });
  const approve = vi.spyOn(daemon, 'approveSkillDraft');
  const view = render(<SkillVersionComparison draft={draft} />);

  await user.click(screen.getByText('Compare versions on saved examples'));
  await user.type(await screen.findByLabelText('Example prompt'), prompt);
  await user.type(screen.getByLabelText('Expected exact response'), expected);
  await user.click(screen.getByRole('button', { name: 'Save example' }));
  expect(save).toHaveBeenCalledWith(draft.slug, suite.suite);
  expect(compare).not.toHaveBeenCalled();
  expect(screen.getByText(prompt)).toBeVisible();

  await user.click(
    screen.getByRole('button', { name: 'Compare approved version and draft' }),
  );
  await screen.findByText('Matches expected response', {}, { timeout: 3000 });
  const result = screen.getByRole('table', {
    name: 'Responses for Saved example',
  });
  const [approved, candidate] = within(result).getAllByRole('cell');
  expect(approved).toHaveTextContent('$10');
  expect(approved).toHaveTextContent('Differs from expected response');
  expect(candidate).toHaveTextContent('$9');
  expect(candidate).toHaveTextContent('Matches expected response');
  expect(approve).not.toHaveBeenCalled();
  expect(compare).toHaveBeenCalledExactlyOnceWith(draft.id);

  view.unmount();
  render(<SkillVersionComparison draft={draft} />);
  await user.click(screen.getByText('Compare versions on saved examples'));
  expect(await screen.findByText(prompt)).toBeVisible();
  expect(loadSuite).toHaveBeenCalledTimes(2);
  expect(compare).toHaveBeenCalledTimes(1);
});

it('does not run a comparison when the approved version changed since the draft', async () => {
  vi.spyOn(daemon, 'skillEvaluationSuite').mockResolvedValue(suite);
  vi.spyOn(daemon, 'skillDraftComparison').mockResolvedValue(null);
  const compare = vi.spyOn(daemon, 'compareSkillDraft');
  render(
    <SkillVersionComparison
      draft={{ ...draft, stale: true, currentHash: 'c'.repeat(64) }}
    />,
  );
  await userEvent.click(screen.getByText('Compare versions on saved examples'));
  expect(
    await screen.findByText(/approved version for this draft is unavailable/),
  ).toBeVisible();
  expect(
    await screen.findByRole('button', {
      name: 'Compare approved version and draft',
    }),
  ).toBeDisabled();
  expect(compare).not.toHaveBeenCalled();
});
