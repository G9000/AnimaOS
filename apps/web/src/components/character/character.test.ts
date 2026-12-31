import { describe, expect, it } from 'vitest';
import { isCutOut, packPicture } from './character-picture';
import {
  CHARACTER_MOODS,
  characterPose,
  settlePose,
  stillPose,
  type CharacterPose,
} from './character-pose';

const input = {
  time: 0,
  since: 0,
  temperament: 1,
  look: [0, 0] as const,
  following: false,
  level: 0,
};

describe('characterPose', () => {
  it('keeps every number finite in every mood, however long it lasts', () => {
    for (const [mood] of CHARACTER_MOODS)
      for (const temperament of [0.55, 1, 1.9])
        for (let time = 0; time < 4_000; time += 97.3) {
          const pose = characterPose(mood, {
            ...input,
            time,
            since: time,
            temperament,
            look: [1, -1],
            following: true,
            level: 1,
          });
          for (const value of Object.values(pose)) {
            expect(Number.isFinite(value)).toBe(true);
            expect(Math.abs(value)).toBeLessThan(3);
          }
        }
  });

  it('looks where the owner points only while it is not busy', () => {
    const look = [1, 0] as const;
    const at = (mood: 'idle' | 'working' | 'asleep') =>
      characterPose(mood, { ...input, look, following: true }).lookX;
    expect(at('idle')).toBe(1);
    expect(at('working')).toBeLessThan(0);
    expect(at('asleep')).toBeLessThan(0);
  });

  it('moves the mouth only while speaking', () => {
    for (const [mood] of CHARACTER_MOODS)
      expect(characterPose(mood, { ...input, level: 0.8 }).mouth).toBe(
        mood === 'speaking' ? 0.8 : 0,
      );
  });

  it('holds the same still frame every time, on the ground', () => {
    for (const [mood] of CHARACTER_MOODS) {
      const pose = stillPose(mood, 1);
      expect(pose).toEqual(stillPose(mood, 1));
      expect(pose.hop).toBeLessThan(0.02);
    }
  });

  it('settles on its new pose without shaking apart at a slow frame rate', () => {
    const pose = { ...stillPose('asleep', 1) };
    const velocity = Object.fromEntries(
      Object.keys(pose).map((key) => [key, 0]),
    ) as unknown as CharacterPose;
    const target = stillPose('needs', 1);
    for (let frame = 0; frame < 120; frame++)
      settlePose(pose, velocity, target, 0.05);
    for (const key of Object.keys(target) as (keyof CharacterPose)[])
      expect(pose[key]).toBeCloseTo(target[key], 1);
  });
});

describe('an owner picture', () => {
  const size = 64;
  const middle = size / 2;
  const disc = (x: number, y: number) =>
    Math.hypot(x - middle, y - middle) < 20;
  const picture = (inside: (x: number, y: number) => boolean) => {
    const pixels = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        pixels.set(
          [200, 100, 50, inside(x, y) ? 255 : 0],
          (y * size + x) * 4,
        );
    return pixels;
  };

  it('tells a cut-out from an ordinary photo', () => {
    expect(isCutOut(picture(() => true))).toBe(false);
    expect(isCutOut(picture(disc))).toBe(true);
  });

  it('packs a shape that is solid in its middle and empty outside', () => {
    const data = packPicture(picture(disc), size);
    const edge = (x: number, y: number) => data[(y * size + x) * 4 + 3];
    // 128 is the outline: less is inside, more is outside.
    expect(edge(middle, middle)).toBeLessThan(edge(middle + 16, middle));
    expect(edge(middle + 16, middle)).toBeLessThan(128);
    expect(edge(middle + 24, middle)).toBeGreaterThan(128);
    expect(Array.from(data.subarray(0, 3))).toEqual([200, 100, 50]);
  });

  it('turns the picture the right way up for drawing', () => {
    const data = packPicture(
      picture((_, y) => y < 8),
      size,
    );
    const edge = (row: number) => data[(row * size + middle) * 4 + 3];
    expect(edge(size - 1)).toBeLessThan(128);
    expect(edge(0)).toBeGreaterThan(128);
  });
});
