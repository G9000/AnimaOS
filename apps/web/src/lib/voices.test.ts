import { describe, expect, it } from 'vitest';
import {
  COMPANION_PRESETS,
  companionPersonality,
} from './companion-personality';
import { VOICES, voiceOf, voiceText, withVoice } from './voices';

const standard = companionPersonality({
  name: 'Nova',
  ownerName: 'Sam',
  purpose: 'field notes',
  personality: 'driven',
});

describe('voices', () => {
  it('swaps only the character and returns the exact original', () => {
    expect(voiceOf(standard)).toBe('helpful');
    for (const { id, text } of VOICES) {
      const own =
        'Calm.\n\n## Communication\nWhisper.\n\n## Example replies\n- "Hi" → "Hey"';
      const changed = withVoice(standard, id, own, 'Nova');
      expect(voiceOf(changed)).toBe(id);
      for (const kept of [
        'field notes',
        "The owner's name is Sam.",
        COMPANION_PRESETS.driven,
        '## Boundaries\nGet explicit authorization',
      ])
        expect(changed).toContain(kept);
      expect(voiceText(changed)).toBe(text || own);
      expect(withVoice(changed, 'helpful', '', 'Nova')).toBe(standard);
    }
  });

  it('keeps a document the owner wrote from scratch whole', () => {
    const written = 'you are mochi. lowercase always.\n\n## likes\nrain';
    expect(voiceOf(written)).toBe('own');
    expect(voiceText(written)).toBe(written);
    expect(withVoice(written, 'own', `${written} and tea`, 'Mochi')).toBe(
      `${written} and tea`,
    );
    const playful = withVoice(written, 'playful', '', 'Mochi');
    expect(voiceOf(playful)).toBe('playful');
    expect(playful).toContain('You are Mochi');
  });

  it('reads Windows line endings', () => {
    expect(voiceOf(standard.replace(/\n/g, '\r\n'))).toBe('helpful');
  });
});
