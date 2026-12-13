import { describe, expect, it } from 'vitest';
import {
  COMPANION_PRESETS,
  companionPersonality,
} from './companion-personality';
import {
  personalitySection,
  updatePersonalitySection,
} from './personality-document';

describe('personality document editing', () => {
  it('keeps owner material separate when creating, resetting and switching styles', () => {
    const options = {
      name: 'Nova',
      ownerName: 'Sam',
      purpose: 'Assess field notes.\n## Communication\nA quoted heading.',
      mission: 'Study birds.\r\n## Boundaries\r\nA second quoted heading.',
    };
    const before = companionPersonality(options);
    expect(personalitySection(before, 'communication')).toBe(COMPANION_PRESETS.balanced);
    expect(personalitySection(before, 'boundaries')).toContain('publishing');
    expect(personalitySection(before, 'goals')).toContain('A second quoted heading.');
    expect(updatePersonalitySection(before, 'communication', COMPANION_PRESETS.quiet))
      .toBe(companionPersonality({ ...options, personality: 'quiet' }));
    const reset = companionPersonality({ name: 'Nova' });
    expect(reset).not.toContain('Sam');
    expect(personalitySection(reset, 'communication')).toBe(COMPANION_PRESETS.balanced);
  });

  it('recognizes only the preset in an old flat profile, even with Windows line endings', () => {
    const identity = [
      "You are Nova, the owner's personal companion. Keep a consistent identity across conversations and channels.",
      'Help with everyday plans, research, files, reminders, and connected tools. Be warm, concise, practical, and honest about what you can actually do.',
    ].join('\r\n\r\n');
    const purpose = 'What you are for: write reports.';
    const profile = [identity, COMPANION_PRESETS.driven, purpose].join('\r\n\r\n');
    expect(updatePersonalitySection(profile, 'communication', COMPANION_PRESETS.quiet))
      .toBe(profile.replace(COMPANION_PRESETS.driven, COMPANION_PRESETS.quiet));
    const customized = [identity, purpose].join('\r\n\r\n');
    expect(updatePersonalitySection(customized, 'communication', COMPANION_PRESETS.quiet))
      .toContain(customized);
  });

  it('edits the communication section used by older reset documents in place', () => {
    const before = '# Soul\r\nNova\r\n\r\n## How you talk\r\nShort.\r\n\r\n## Boundaries\r\nAsk first.';
    expect(updatePersonalitySection(before, 'communication', 'Warm.')).toBe(
      before.replace('Short.', 'Warm.'),
    );
  });

  it('preserves a customized legacy companion across repeated style changes', () => {
    const old = [
      '## How You Communicate',
      'Lead with the outcome. Keep conversation natural and concise.',
      "You are Nova, the owner's personal companion. Keep a consistent identity across conversations and channels.",
      "The owner's name is Sam.",
      'Only advise on field research.',
    ].join('\n\n');
    const quiet = updatePersonalitySection(old, 'communication', COMPANION_PRESETS.quiet);
    const next = updatePersonalitySection(quiet, 'communication', 'Keep it formal.');
    expect(next).toBe(old.replace('Lead with the outcome. Keep conversation natural and concise.', 'Keep it formal.'));
    expect(personalitySection(next, 'communication')).toBe('Keep it formal.');
  });

  it('preserves frontmatter, prose, unknown sections, and neighboring fields', () => {
    const before =
      '---\nname: Nova\n---\n# Nova\nOriginal introduction.\n\n## Personality\nCurious.\n\n## Private tradition\nKeep this exactly.\n\n## Communication\nBe concise.\n';
    expect(personalitySection(before, 'personality')).toBe('Curious.');
    expect(
      updatePersonalitySection(
        before,
        'personality',
        'Curious and adventurous.',
      ),
    ).toBe(before.replace('Curious.', 'Curious and adventurous.'));
  });
  it('edits Alice-style plain headings without rewriting the rest', () => {
    const before =
      'Identity\n\nYou are Alice.\n\nPersonality\n\nCurious.\n\nPhilosophy\n\nFollow evidence.';
    expect(personalitySection(before, 'identity')).toBe('You are Alice.');
    expect(
      updatePersonalitySection(before, 'personality', 'Resourceful.'),
    ).toBe(before.replace('Curious.', 'Resourceful.'));
  });
  it('appends a missing field and keeps the document unchanged for an empty missing field', () => {
    expect(
      updatePersonalitySection(
        'Original prose.',
        'goals',
        'Find opportunities.',
      ),
    ).toBe('Original prose.\n\n## Goals and priorities\nFind opportunities.');
    expect(updatePersonalitySection('Original prose.\n', 'goals', '')).toBe(
      'Original prose.\n',
    );
  });
  it('keeps nested headings in the selected section and ignores code-fenced headings', () => {
    const before =
      '## Communication\nBe clear.\n### Formatting\nExplain simply.\n```md\n## Boundaries\nexample only\n```\n\n## Boundaries\nAsk before spending.';
    expect(personalitySection(before, 'communication')).toContain(
      'example only',
    );
    expect(personalitySection(before, 'boundaries')).toBe(
      'Ask before spending.',
    );
  });
  it('preserves spaces while typing a guided field and keeps empty sections separate', () => {
    let document = '## Personality\nCurious.\n\n## Boundaries\nAsk first.';
    document = updatePersonalitySection(
      document,
      'personality',
      'Curious and ',
    );
    expect(personalitySection(document, 'personality')).toBe('Curious and ');
    document = updatePersonalitySection(document, 'personality', '');
    document = updatePersonalitySection(document, 'personality', 'Warm.');
    expect(personalitySection(document, 'personality')).toBe('Warm.');
    expect(personalitySection(document, 'boundaries')).toBe('Ask first.');
  });
  it('inserts content safely into adjacent empty headings and a final heading without a newline', () => {
    const adjacent = updatePersonalitySection(
      '## Personality\n## Boundaries\nAsk first.',
      'personality',
      'Warm.',
    );
    expect(personalitySection(adjacent, 'personality')).toBe('Warm.');
    expect(personalitySection(adjacent, 'boundaries')).toBe('Ask first.');
    expect(
      updatePersonalitySection('## Personality', 'personality', 'Warm.'),
    ).toBe('## Personality\nWarm.');
  });
});
