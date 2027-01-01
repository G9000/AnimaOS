/** What an agent is doing, as its character acts it out. */
export const CHARACTER_MOODS = [
  ['idle', 'Ready'],
  ['listening', 'Listening'],
  ['thinking', 'Thinking'],
  ['working', 'Working'],
  ['speaking', 'Speaking'],
  ['needs', 'Needs you'],
  ['done', 'Done'],
  ['asleep', 'Asleep'],
] as const;
export type CharacterMood = (typeof CHARACTER_MOODS)[number][0];

export interface CharacterPose {
  yaw: number;
  pitch: number;
  roll: number;
  /** Where the eyes slide on the face, -1 to 1. */
  lookX: number;
  lookY: number;
  open: number;
  /** 1 draws the eyes as arcs: smiling when `curve` is 1, asleep at -1. */
  arc: number;
  curve: number;
  mouth: number;
  squash: number;
  hop: number;
  /** The tip, ears or antenna: how far it swings and how high it stands. */
  tip: number;
  lift: number;
  energy: number;
  blush: number;
  dim: number;
}

export interface PoseInput {
  /** Seconds on the shared clock. */
  time: number;
  /** Seconds since this mood began. */
  since: number;
  /** 0.55 is calm, 1 lively and 1.9 restless. */
  temperament: number;
  /** Where to look, -1 to 1 on each axis. */
  look: readonly [number, number];
  /** True while it looks at the pointer or the words being typed. */
  following: boolean;
  /** How loud the voice is now, 0 to 1. */
  level: number;
}

/** A stand-in for speech loudness when only "it is talking" is known. */
export function speechLevel(time: number): number {
  if (Math.sin(time * 1.3) <= -0.75) return 0;
  return Math.min(
    1,
    Math.abs(Math.sin(time * 9.1) * 0.6 + Math.sin(time * 14.7 + 1) * 0.45),
  );
}

export function characterPose(
  mood: CharacterMood,
  { time: t, since, temperament, look, following, level }: PoseInput,
): CharacterPose {
  const breath = Math.sin(t * 1.7 * Math.sqrt(temperament));
  const pose: CharacterPose = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    lookX: 0,
    lookY: 0,
    open: 1,
    arc: 0,
    curve: 1,
    mouth: 0,
    squash: 1 + breath * 0.018,
    hop: 0,
    tip: Math.sin(t * 1.1) * 0.35,
    lift: 0,
    energy: 0.35 * temperament,
    blush: 0,
    dim: 0,
  };
  const gaze = (x: number, y: number) => {
    pose.lookX = x;
    pose.lookY = y;
    pose.yaw = x * 0.42;
    pose.pitch = -y * 0.26;
  };
  switch (mood) {
    case 'idle':
      gaze(look[0], look[1]);
      break;
    case 'listening':
      gaze(look[0] * 0.35, following ? look[1] * 0.35 : 0.05);
      pose.open = 1.2;
      pose.roll = 0.09;
      pose.lift = 1 + level * 0.5;
      pose.squash = 1.03 + level * 0.035;
      pose.energy = 0.4 + level * 0.4;
      pose.tip = 0.1;
      break;
    case 'thinking':
      gaze(0.6 + Math.sin(t * 0.7) * 0.25, 0.85);
      pose.roll = -0.14 + Math.sin(t * 0.9) * 0.05;
      pose.open = 0.85;
      pose.tip = Math.sin(t * 2.4) * 0.9;
      pose.lift = 0.3;
      pose.energy = 1;
      break;
    case 'working': {
      // Reads a line left to right, then returns to the start of the next.
      const line = (t * 0.75 * Math.sqrt(temperament)) % 1;
      gaze(line < 0.8 ? -0.7 + line * 1.75 : 0.7 - (line - 0.8) * 7, -0.42);
      pose.open = 0.56;
      pose.squash = 1 + Math.sin(t * 7) * 0.014;
      pose.tip = Math.sin(t * 3.5) * 0.3;
      pose.energy = 0.75;
      break;
    }
    case 'speaking':
      gaze(look[0] * 0.4, look[1] * 0.3);
      pose.mouth = level;
      pose.squash = 0.985 + level * 0.055;
      pose.roll = Math.sin(t * 1.4) * 0.08;
      pose.tip = Math.sin(t * 2.2) * 0.5;
      pose.lift = level * 0.5;
      pose.energy = 0.45 + level * 0.4;
      break;
    case 'needs': {
      // Two hops, then a rest, until the owner answers.
      const beat = (since * 1.05) % 2.6;
      const hop =
        beat < 1
          ? Math.abs(Math.sin(beat * Math.PI * 2)) * (beat < 0.5 ? 1 : 0.55)
          : 0;
      gaze(following ? look[0] * 0.5 : 0, following ? look[1] * 0.5 : 0.05);
      pose.open = 1.22;
      pose.lift = 1;
      pose.hop = hop * 0.15 * Math.min(temperament, 1.2);
      pose.squash = 1 + (hop > 0.1 ? 0.05 : beat < 1 ? -0.03 : 0);
      pose.energy = 0.5;
      pose.tip = 0;
      break;
    }
    case 'done': {
      const jump = since < 0.75 ? Math.sin((since / 0.75) * Math.PI) : 0;
      gaze(0, 0.1);
      pose.arc = 1;
      pose.blush = 1;
      pose.hop = jump * 0.22;
      pose.squash =
        since > 0.75 && since < 0.95 ? 0.86 : 1 + jump * 0.07 + breath * 0.02;
      pose.roll = since > 0.9 && since < 3 ? Math.sin(since * 4) * 0.09 : 0;
      pose.lift = 0.7;
      pose.energy = 0.55;
      break;
    }
    case 'asleep':
      gaze(-0.1, -0.5);
      pose.arc = 1;
      pose.curve = -1;
      pose.squash = 0.93 + Math.sin(t * 0.9) * 0.035;
      pose.roll = 0.16;
      pose.tip = 1.15;
      pose.lift = -0.6;
      pose.energy = 0.08;
      pose.dim = 1;
      break;
  }
  return pose;
}

/** One held frame of a mood, past its entrance and with nothing moving. */
export function stillPose(
  mood: CharacterMood,
  temperament: number,
): CharacterPose {
  return characterPose(mood, {
    time: 0,
    since: 3.4,
    temperament,
    look: [0, 0],
    following: false,
    level: mood === 'speaking' ? 0.5 : 0,
  });
}

/** Stiffness and damping: quick eyes, a loose tip, a body that wobbles. */
const SPRINGS: Partial<Record<keyof CharacterPose, readonly [number, number]>> =
  {
    open: [900, 52],
    mouth: [900, 55],
    hop: [700, 45],
    squash: [420, 22],
    tip: [70, 7],
    lift: [160, 13],
    arc: [500, 40],
    curve: [500, 40],
    lookX: [260, 28],
    lookY: [260, 28],
  };
const SOFT = [90, 15] as const;
const STEPS = 4;

/** Moves a pose toward its target, so each mood flows into the next. */
export function settlePose(
  pose: CharacterPose,
  velocity: CharacterPose,
  target: CharacterPose,
  seconds: number,
) {
  const dt = seconds / STEPS;
  for (const key of Object.keys(target) as (keyof CharacterPose)[]) {
    const [stiffness, damping] = SPRINGS[key] ?? SOFT;
    for (let step = 0; step < STEPS; step++) {
      velocity[key] +=
        ((target[key] - pose[key]) * stiffness - velocity[key] * damping) * dt;
      pose[key] += velocity[key] * dt;
    }
  }
}
