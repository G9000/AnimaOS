import { expect, it } from 'vitest';
import type { Skill, SkillDetail } from '@animaos/sdk';
import { skillReview, mergedSkill } from './skill-review';

const original: Skill = {
  slug: 'notes',
  name: 'Notes',
  description: 'Summarize engineering meeting notes',
  agentCreated: true,
  approvedHash: 'aaa',
  approvedAtMs: 1,
  updatedAtMs: 1,
  enabled: true,
  status: 'active',
};
const target = {
  ...original,
  slug: 'minutes',
  approvedHash: 'bbb',
  agentCreated: false,
};
const now = 40 * 86_400_000;
it('flags stale learned skills using observed uses and approval dates, and offers disabled skills for restoration', () => {
  expect(skillReview([original, target], now)).toEqual([
    { skill: original, stale: true, match: target, identical: false },
  ]);
  expect(skillReview([{ ...original, lastUsedAtMs: now }], now)).toEqual([]);
  expect(
    skillReview([{ ...original, approvedAtMs: now, enabled: false }], now),
  ).toHaveLength(1);
});
it('recognizes matching instructions even when names and descriptions differ', () => {
  const other = {
    ...target,
    name: 'Audit',
    description: 'Check a receipt',
    instructionsHash: 'same',
  };
  const [row] = skillReview(
    [{ ...original, instructionsHash: 'same' }, other],
    2,
  );
  expect(row.match).toBe(other);
  expect(row.identical).toBe(true);
});
function detail(skill: Skill, content: string): SkillDetail {
  return {
    skill,
    file: {
      hash: skill.approvedHash,
      name: skill.name,
      description: skill.description,
      problem: null,
      body: skill.name,
      files: [{ path: 'assets/example.txt', content }],
    },
  };
}
it('combines reviewed packages and refuses conflicting files or changed hashes', () => {
  const from = detail(original, 'shared');
  const into = detail(target, 'shared');
  expect(mergedSkill(original, target, from, into).files).toHaveLength(1);
  expect(() =>
    mergedSkill(original, target, from, detail(target, 'changed')),
  ).toThrow(/conflict/);
  expect(() =>
    mergedSkill(original, { ...target, approvedHash: 'new' }, from, into),
  ).toThrow(/changed/);
});
