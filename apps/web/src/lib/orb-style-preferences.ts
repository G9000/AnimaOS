import { useCallback, useSyncExternalStore } from 'react';

export const ORB_COLORS = [
  { id: 'pink', name: 'Anima pink', hex: '#E94DAB' },
  { id: 'blue', name: 'Blue', hex: '#66B7FF' },
  { id: 'amber', name: 'Amber', hex: '#F2B44B' },
  { id: 'green', name: 'Green', hex: '#72D59A' },
  { id: 'coral', name: 'Coral', hex: '#FF766E' },
  { id: 'violet', name: 'Violet', hex: '#A78BFA' },
  { id: 'cyan', name: 'Cyan', hex: '#50D5D4' },
  { id: 'paper', name: 'Paper', hex: '#ECE6DA' },
] as const;

/** Every body an agent can have. The order is the shader's numbering, except
 *  the orb, which has its own drawing. */
export const CHARACTER_BODIES = [
  { id: 'wisp', name: 'Wisp' },
  { id: 'ears', name: 'Ears' },
  { id: 'sprout', name: 'Sprout' },
  { id: 'block', name: 'Block' },
  { id: 'ghost', name: 'Ghost' },
  { id: 'bunny', name: 'Bunny' },
  { id: 'cloud', name: 'Cloud' },
  { id: 'star', name: 'Star' },
  { id: 'bot', name: 'Bot' },
  { id: 'mushroom', name: 'Mushroom' },
  { id: 'octopus', name: 'Octopus' },
  { id: 'frog', name: 'Frog' },
  { id: 'orb', name: 'Orb' },
] as const;
export type CharacterBody = (typeof CHARACTER_BODIES)[number]['id'];

/** Bodies handed to further agents, the easiest to tell apart first. */
const GIVEN_BODIES: readonly CharacterBody[] = [
  'ghost',
  'bot',
  'octopus',
  'frog',
  'mushroom',
  'sprout',
  'ears',
  'star',
  'cloud',
  'block',
  'bunny',
];

/** Where the eyes sit on an owner's picture, from its middle. */
export interface PictureEyes {
  on: boolean;
  x: number;
  y: number;
}
/** How far from the middle the eyes can go. */
export const EYE_REACH = 0.6;

export type OrbMotion = 'calm' | 'lively' | 'restless';
export type OrbGrain = 'smooth' | 'fine' | 'chunky';
export interface AgentOrbStyle {
  /** Absent until the owner assigns a colour to this agent. */
  color?: string;
  /** Absent until the owner picks: their picture, or the given body. */
  body?: CharacterBody | 'picture';
  /** Set once for a further agent, so agents differ from the start. */
  given?: CharacterBody;
  /** Absent leaves it to the picture: a cut-out has eyes, a photo does not. */
  eyes?: PictureEyes;
  /** The picture keeps its own colours and sharpness. */
  original?: boolean;
  motion: OrbMotion;
  grain: OrbGrain;
}

export const DEFAULT_AGENT_ORB_STYLE: AgentOrbStyle = {
  motion: 'lively',
  grain: 'fine',
};
const DEFAULT_ORB_STYLE_SNAPSHOT = JSON.stringify(DEFAULT_AGENT_ORB_STYLE);

const KEY = 'anima.agent-orb-styles';
const CHANGE = 'anima:agent-orb-style';

function readAll(): Record<string, Partial<AgentOrbStyle>> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return typeof value === 'object' && value !== null
      ? (value as Record<string, Partial<AgentOrbStyle>>)
      : {};
  } catch {
    return {};
  }
}

function knownBody(value: unknown): CharacterBody | undefined {
  return CHARACTER_BODIES.find((item) => item.id === value)?.id;
}

function knownEyes(value: unknown): PictureEyes | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { on, x, y } = value as Record<string, unknown>;
  if (typeof on !== 'boolean') return undefined;
  const place = (number: unknown) =>
    typeof number === 'number' && Number.isFinite(number)
      ? Math.max(-EYE_REACH, Math.min(EYE_REACH, number))
      : 0;
  return { on, x: place(x), y: place(y) };
}

export function readAgentOrbStyle(agentId: string): AgentOrbStyle {
  const stored = readAll()[agentId];
  return {
    color: ORB_COLORS.find((item) => item.hex === stored?.color)?.hex,
    body: stored?.body === 'picture' ? 'picture' : knownBody(stored?.body),
    given: knownBody(stored?.given),
    eyes: knownEyes(stored?.eyes),
    original: stored?.original === true ? true : undefined,
    motion:
      stored?.motion === 'calm' ||
      stored?.motion === 'lively' ||
      stored?.motion === 'restless'
        ? stored.motion
        : DEFAULT_AGENT_ORB_STYLE.motion,
    grain:
      stored?.grain === 'smooth' ||
      stored?.grain === 'fine' ||
      stored?.grain === 'chunky'
        ? stored.grain
        : DEFAULT_AGENT_ORB_STYLE.grain,
  };
}

export function assignedOrbColors(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(readAll())
      .filter(([, style]) =>
        ORB_COLORS.some((color) => color.hex === style.color),
      )
      .map(([agentId, style]) => [agentId, style.color!]),
  );
}

function writeAll(
  all: Record<string, Partial<AgentOrbStyle>>,
  agentId?: string,
): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // The preview remains usable for this render when storage is unavailable.
  }
  window.dispatchEvent(new CustomEvent(CHANGE, { detail: agentId }));
}

export function saveAgentOrbStyle(agentId: string, style: AgentOrbStyle): void {
  writeAll({ ...readAll(), [agentId]: style }, agentId);
}

/** Gives each agent after the first a body of its own, once. The first
 *  keeps the wisp, and an owner's own choice always wins. */
export function giveCharacterBodies(
  firstId: string | undefined,
  agentIds: readonly string[],
): void {
  const all = readAll();
  const taken = new Set(
    agentIds.flatMap((id) => [all[id]?.body, all[id]?.given]),
  );
  let changed = false;
  for (const [index, id] of agentIds.entries()) {
    if (id === firstId || knownBody(all[id]?.given)) continue;
    const given =
      GIVEN_BODIES.find((body) => !taken.has(body)) ??
      GIVEN_BODIES[index % GIVEN_BODIES.length];
    taken.add(given);
    all[id] = { ...all[id], given };
    changed = true;
  }
  if (changed) writeAll(all);
}

/** The body to draw. A picture shows unless the owner chose something else. */
export function characterBody(
  style: AgentOrbStyle,
  hasPicture: boolean,
): CharacterBody | 'picture' {
  if (hasPicture && (style.body ?? 'picture') === 'picture') return 'picture';
  if (style.body && style.body !== 'picture') return style.body;
  return style.given ?? 'wisp';
}

/** How big one drawn pixel of a character is, compared with the usual. */
export function characterGrain(grain: OrbGrain): number {
  return grain === 'smooth' ? 0.67 : grain === 'chunky' ? 1.75 : 1;
}

/** How quickly a character breathes, glances and moves. */
export function characterTemperament(motion: OrbMotion): number {
  return motion === 'calm' ? 0.55 : motion === 'restless' ? 1.9 : 1;
}

export function orbPixel(grain: OrbGrain): number {
  return grain === 'smooth' ? 1 : grain === 'chunky' ? 4 : 1.5;
}

export function orbEnergy(motion: OrbMotion): number {
  return motion === 'calm' ? 0.25 : motion === 'restless' ? 0.95 : 0.65;
}

export function useAgentOrbStyle(agentId: string): AgentOrbStyle {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const update = (event: Event) => {
        if (event.type === 'storage') {
          if ((event as StorageEvent).key === KEY) onChange();
          return;
        }
        const changedId = (event as CustomEvent<string>).detail;
        if (!changedId || changedId === agentId) onChange();
      };
      window.addEventListener(CHANGE, update);
      window.addEventListener('storage', update);
      return () => {
        window.removeEventListener(CHANGE, update);
        window.removeEventListener('storage', update);
      };
    },
    [agentId],
  );
  const getSnapshot = useCallback(
    () => JSON.stringify(readAgentOrbStyle(agentId)),
    [agentId],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => DEFAULT_ORB_STYLE_SNAPSHOT,
  );
  return JSON.parse(snapshot) as AgentOrbStyle;
}
