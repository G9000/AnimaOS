import type {
  LearningCoreEdit,
  LearningProposal,
  LearningReview,
} from '@animaos/sdk';

import { revealInvisible } from './skills';

const CORE_BLOCK_LABEL: Record<LearningCoreEdit['block'], string> = {
  user: 'About you',
  notes: 'Agent notes',
};

/** "Add to About you: …", "Replace in Agent notes: … → …", "Remove from …". */
export function coreEditLine(edit: LearningCoreEdit): string {
  const label = CORE_BLOCK_LABEL[edit.block];
  switch (edit.action) {
    case 'add':
      return `Add to ${label}: ${edit.text ?? ''}`;
    case 'replace':
      return `Replace in ${label}: ${edit.oldText ?? ''} → ${edit.text ?? ''}`;
    case 'remove':
      return `Remove from ${label}: ${edit.oldText ?? ''}`;
  }
}

/** What a lesson became, or could become: a line for memory, a skill, or
 *  only advice. */
export type ProposalKind = 'memory' | 'skill' | 'advice';

export function proposalKind(proposal: LearningProposal): ProposalKind {
  if (proposal.coreEdit) return 'memory';
  return proposal.skillDraftId ? 'skill' : 'advice';
}

/** The skill's own name: "Verify career listings", else from its folder. */
export function proposalSkillName(proposal: LearningProposal): string | null {
  const candidate = proposal.skillCandidate;
  const name = candidate?.name?.trim();
  if (name) return revealInvisible(name).text;
  const words = candidate?.slug.replace(/-+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : null;
}

/** The proposal in one line. */
export function proposalTitle(proposal: LearningProposal): string {
  if (proposal.coreEdit) return coreEditLine(proposal.coreEdit);
  return (
    (proposal.skillDraftId ? proposalSkillName(proposal) : null) ??
    proposal.suggestion
  );
}

/** Where the proposal stands, in the owner's words. */
export function proposalOutcome(proposal: LearningProposal): string {
  const kind = proposalKind(proposal);
  switch (proposal.decision) {
    case 'pending':
      return 'Waits for you';
    case 'failed':
      return 'Not saved';
    case 'dismissed':
      // A dismissed lesson that has a memory was kept, then undone.
      if (proposal.memoryId) return 'Forgotten';
      return kind === 'skill' ? 'Skill not kept' : 'Dismissed';
    case 'acknowledged':
      if (kind === 'skill') return 'Skill kept';
      return kind === 'memory' || proposal.memoryId ? 'Remembered' : 'Seen';
  }
}

const settling = (review: LearningReview) =>
  review.state === 'queued' || review.state === 'running';

export const waitsForOwner = (review: LearningReview) =>
  review.state === 'completed' &&
  review.proposals.some((proposal) => proposal.decision === 'pending');

/** A review with something to read. The rest looked back and found nothing. */
export const worthListing = (review: LearningReview) =>
  settling(review) || review.proposals.length > 0;

/** What a review came to: its first lesson, or why there is none. */
export function reviewTitle(review: LearningReview): string {
  if (settling(review)) return 'Looking back now…';
  if (review.state === 'cancelled') return 'Cancelled';
  if (review.state !== 'completed') return 'Didn’t finish';
  const [first, ...rest] = [...review.proposals].sort(
    (left, right) =>
      Number(right.decision === 'pending') -
      Number(left.decision === 'pending'),
  );
  if (!first) return 'Nothing worth keeping';
  return rest.length === 0
    ? proposalTitle(first)
    : `${proposalTitle(first)} · and ${rest.length} more`;
}
