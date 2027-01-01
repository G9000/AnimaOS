import { afterEach, describe, expect, it, vi } from 'vitest';
import { PICTURE_BODY } from '../components/character/character-stage';
import {
  CHARACTER_BODIES,
  characterBody,
  DEFAULT_AGENT_ORB_STYLE,
  giveCharacterBodies,
  readAgentOrbStyle,
  saveAgentOrbStyle,
} from './orb-style-preferences';

const KEY = 'anima.agent-orb-styles';
const style = DEFAULT_AGENT_ORB_STYLE;

afterEach(() => localStorage.clear());

describe('agent looks', () => {
  it('numbers the bodies as the drawing code does', () => {
    expect(CHARACTER_BODIES.map((body) => body.id)).toEqual([
      'wisp',
      'ears',
      'sprout',
      'block',
      'ghost',
      'bunny',
      'cloud',
      'star',
      'bot',
      'mushroom',
      'octopus',
      'frog',
      'orb',
    ]);
    // Every drawn body comes before the picture; the orb draws itself.
    expect(CHARACTER_BODIES.length - 1).toBe(PICTURE_BODY);
  });

  it('shows a picture until the owner picks a body', () => {
    expect(characterBody(style, true)).toBe('picture');
    expect(characterBody({ ...style, body: 'frog' }, true)).toBe('frog');
    expect(characterBody({ ...style, body: 'picture' }, true)).toBe('picture');
    expect(
      characterBody({ ...style, body: 'picture', given: 'bot' }, false),
    ).toBe('bot');
    expect(characterBody(style, false)).toBe('wisp');
  });

  it('gives each further agent its own body once', () => {
    giveCharacterBodies('main', ['main', 'nova', 'scout']);
    const given = ['main', 'nova', 'scout'].map(
      (id) => readAgentOrbStyle(id).given,
    );
    expect(given).toEqual([undefined, 'ghost', 'bot']);

    const changed = vi.fn();
    window.addEventListener('anima:agent-orb-style', changed);
    giveCharacterBodies('main', ['scout', 'main', 'nova']);
    expect(changed).not.toHaveBeenCalled();
    window.removeEventListener('anima:agent-orb-style', changed);

    giveCharacterBodies('main', ['main', 'late', 'nova', 'scout']);
    expect(readAgentOrbStyle('nova').given).toBe('ghost');
    expect(readAgentOrbStyle('late').given).toBe('octopus');
  });

  it('gives a body even when every other one is taken', () => {
    const ids = Array.from({ length: 15 }, (_, index) => 'agent-' + index);
    giveCharacterBodies(undefined, ids);
    expect(ids.every((id) => readAgentOrbStyle(id).given)).toBe(true);
  });

  it('does not give a body another agent already chose', () => {
    saveAgentOrbStyle('nova', { ...style, body: 'ghost' });
    giveCharacterBodies('main', ['main', 'scout', 'nova']);
    expect(readAgentOrbStyle('scout').given).toBe('bot');
    expect(characterBody(readAgentOrbStyle('nova'), false)).toBe('ghost');
  });

  it('ignores damaged saved looks', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        nova: {
          body: 'dragon',
          given: 7,
          eyes: { on: true, x: 40, y: 'up' },
          original: 'yes',
        },
        scout: { eyes: { x: 0, y: 0 } },
      }),
    );
    expect(readAgentOrbStyle('nova')).toEqual({
      ...style,
      eyes: { on: true, x: 0.6, y: 0 },
    });
    expect(readAgentOrbStyle('scout')).toEqual(style);
  });
});
