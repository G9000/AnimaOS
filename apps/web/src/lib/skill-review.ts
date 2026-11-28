import type { Skill, SkillDetail, SkillSupportingFile } from '@animaos/sdk';

const MONTH = 30 * 86_400_000;
const COMMON = new Set([
  'a',
  'an',
  'and',
  'for',
  'from',
  'into',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
  'use',
  'when',
  'this',
  'skill',
]);

function terms(skill: Skill) {
  return new Set(
    (skill.name + ' ' + skill.description)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.filter((word) => !COMMON.has(word)),
  );
}

export function skillReview(skills: Skill[], now: number) {
  const active = skills.filter((skill) => skill.status === 'active');
  const candidates = active
    .filter((skill) => skill.enabled)
    .map((skill) => ({ skill, words: terms(skill) }));
  return active
    .filter((skill) => skill.agentCreated)
    .flatMap((skill) => {
      const stale =
        now - Math.max(skill.lastUsedAtMs ?? 0, skill.approvedAtMs) > MONTH;
      const own = terms(skill);
      let best: Skill | undefined;
      let bestScore = 0;
      if (skill.enabled)
        for (const candidate of candidates) {
          if (candidate.skill.slug === skill.slug) continue;
          const exact =
            skill.instructionsHash &&
            skill.instructionsHash === candidate.skill.instructionsHash;
          const shared = [...own].filter((word) =>
            candidate.words.has(word),
          ).length;
          const score = exact
            ? 2
            : shared >= 3
              ? shared / (own.size + candidate.words.size - shared)
              : 0;
          if (score >= 0.6 && score > bestScore) {
            best = candidate.skill;
            bestScore = score;
          }
        }
      return stale || best || !skill.enabled
        ? [{ skill, stale, match: best, identical: bestScore === 2 }]
        : [];
    });
}

export function mergedSkill(
  source: Skill,
  target: Skill,
  from: SkillDetail,
  into: SkillDetail,
) {
  const checked = (skill: Skill, detail: SkillDetail) => {
    if (
      detail.skill?.approvedHash !== skill.approvedHash ||
      detail.skill.status !== 'active' ||
      detail.file?.hash !== skill.approvedHash ||
      detail.file.problem ||
      !detail.file.body
    )
      throw new Error(
        'A skill has changed. Refresh the list and review both versions again.',
      );
    return detail.file;
  };
  const input = checked(source, from);
  const output = checked(target, into);
  const files = new Map<string, SkillSupportingFile>();
  for (const file of [...(output.files ?? []), ...(input.files ?? [])]) {
    const key = file.path.normalize('NFC').toLowerCase();
    const existing = files.get(key);
    if (
      existing &&
      (existing.path !== file.path ||
        existing.content !== file.content ||
        (existing.encoding ?? 'utf8') !== (file.encoding ?? 'utf8'))
    )
      throw new Error(
        'Supporting files conflict at ' +
          file.path +
          '. Resolve the conflict before merging.',
      );
    files.set(key, file);
  }
  const body =
    output.body!.trim() === input.body!.trim()
      ? output.body!
      : output.body!.trimEnd() +
        '\n\n## ' +
        source.name +
        '\n\n' +
        input.body!.trim() +
        '\n';
  return {
    slug: target.slug,
    name: target.name,
    description: target.description,
    body,
    files: [...files.values()],
  };
}
