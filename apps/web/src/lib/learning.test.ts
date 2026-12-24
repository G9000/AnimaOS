import { describe, expect, it } from 'vitest';
import type { LearningProposal, LearningReview } from '@animaos/sdk';

import {
  proposalOutcome,
  proposalSkillName,
  proposalTitle,
  reviewTitle,
  waitsForOwner,
  worthListing,
} from './learning';

function proposal(overrides: Partial<LearningProposal> = {}): LearningProposal {
  return {
    id: 'p-1',
    observation: 'A listing was closed.',
    suggestion: 'Check that a listing is open first.',
    anchors: ['input'],
    decision: 'pending',
    decisionVersion: 0,
    ...overrides,
  };
}

function review(overrides: Partial<LearningReview> = {}): LearningReview {
  return {
    id: 'r-1',
    state: 'completed',
    proposals: [proposal()],
    ...overrides,
  } as LearningReview;
}

const skill = {
  skillDraftId: 'skd_1',
  skillCandidate: { slug: 'verify-career-listings', expected_hash: null },
};

describe('a lesson in words', () => {
  it('names a skill by its name, then by its folder', () => {
    expect(proposalSkillName(proposal(skill))).toBe('Verify career listings');
    expect(
      proposalTitle(
        proposal({
          ...skill,
          skillCandidate: { ...skill.skillCandidate, name: 'Check listings' },
        }),
      ),
    ).toBe('Check listings');
    // A suggested change that never became a skill is still only advice.
    expect(proposalTitle(proposal({ ...skill, skillDraftId: null }))).toBe(
      'Check that a listing is open first.',
    );
  });

  it('says where each kind of lesson stands', () => {
    const outcome = (overrides: Partial<LearningProposal>) =>
      proposalOutcome(proposal(overrides));
    expect(outcome({})).toBe('Waits for you');
    expect(outcome({ ...skill, decision: 'acknowledged' })).toBe('Skill kept');
    expect(outcome({ ...skill, decision: 'dismissed' })).toBe('Skill not kept');
    expect(outcome({ decision: 'acknowledged' })).toBe('Seen');
    expect(outcome({ decision: 'acknowledged', memoryId: 'm' })).toBe(
      'Remembered',
    );
    expect(outcome({ decision: 'dismissed', memoryId: 'm' })).toBe('Forgotten');
  });
});

describe('a review in words', () => {
  it('leads with what waits and counts the rest', () => {
    const settled = proposal({ id: 'p-0', decision: 'dismissed' });
    const listed = review({
      proposals: [{ ...settled, suggestion: 'Old' }, proposal()],
    });
    expect(reviewTitle(listed)).toBe(
      'Check that a listing is open first. · and 1 more',
    );
    expect(waitsForOwner(listed)).toBe(true);
    expect(waitsForOwner(review({ proposals: [settled] }))).toBe(false);
  });

  it('sets aside reviews that found nothing', () => {
    expect(worthListing(review({ proposals: [] }))).toBe(false);
    expect(worthListing(review({ proposals: [], state: 'failed' }))).toBe(
      false,
    );
    expect(worthListing(review({ proposals: [], state: 'running' }))).toBe(
      true,
    );
  });
});
