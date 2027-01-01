import helpful from '../../../../packages/core-rust/crates/anima-core/src/default_personality.md?raw';
import treatPeople from './voices/how-you-treat-people.md?raw';
import playful from './voices/playful.md?raw';
import straight from './voices/straight-talker.md?raw';
import ownPrompt from './voices/write-your-own-prompt.md?raw';
import {
  COMPANION_PRESETS,
  companionPersonality,
} from './companion-personality';
import { ownerNameFromSystem } from './owner-name';
import { headings } from './personality-document';

export type VoiceId = 'helpful' | 'playful' | 'straight' | 'own';

export const SAMPLE_MESSAGE = 'This spreadsheet is a mess.';
export const OWN_WORDS_PROMPT = ownPrompt.trim();

const clean = (text: string) => text.replace(/\r\n/g, '\n').trim();
const template = (text: string) => `${clean(text)}\n\n${clean(treatPeople)}`;

export const VOICES: readonly {
  id: VoiceId;
  icon: 'check' | 'smile' | 'chat' | 'pencil';
  label: string;
  summary: string;
  sample: string;
  text: string;
}[] = [
  {
    id: 'helpful',
    icon: 'check',
    label: 'Helpful',
    summary: 'Clear, friendly and to the point.',
    sample:
      'Column F mixes dates and notes. Splitting it into two columns would fix most of this. Want me to do that?',
    text: clean(helpful),
  },
  {
    id: 'playful',
    icon: 'smile',
    label: 'Playful',
    summary: 'Warm, teasing, quick to laugh.',
    sample:
      'Ooh, it really is. Column F is doing two jobs. Split it and most of this sorts itself out.',
    text: template(playful),
  },
  {
    id: 'straight',
    icon: 'chat',
    label: 'Straight talker',
    summary: 'Answer first. Dry, and on your side.',
    sample:
      'Yes. Column F has dates and notes in it. Split it. The rest is fine.',
    text: template(straight),
  },
  {
    id: 'own',
    icon: 'pencil',
    label: 'In your own words',
    summary: 'You tell me who to be.',
    sample: '',
    text: '',
  },
];

const OWN_HEADING = '## Personality and temperament\n';

// Why: words without a heading would become part of the goals above them.
function underHeading(words: string) {
  const text = words.trim();
  return /^#{1,6}\s/.test(text) ? text : OWN_HEADING + text;
}

const PRESETS = Object.entries(COMPANION_PRESETS) as [
  keyof typeof COMPANION_PRESETS,
  string,
][];

function voiceRange(document: string) {
  const all = headings(document);
  const goals = all.findIndex(({ title }) => title === 'Goals and priorities');
  const boundaries = all.map(({ title }) => title).lastIndexOf('Boundaries');
  const start = all[goals + 1]?.start;
  if (
    goals < 1 ||
    boundaries <= goals ||
    start === undefined ||
    all[goals - 1].title !== 'Identity and role'
  )
    return null;
  const before = all[boundaries - 1];
  const lead =
    before.title === 'Communication' &&
    PRESETS.some(
      ([, text]) =>
        document.slice(before.body, all[boundaries].start).trim() === text,
    );
  return { start, end: lead ? before.start : all[boundaries].start };
}

export function voiceText(document: string) {
  const range = voiceRange(document);
  if (!range) return document;
  const text = clean(document.slice(range.start, range.end));
  const bare = text.slice(OWN_HEADING.length);
  return text.startsWith(OWN_HEADING) &&
    underHeading(bare) === text &&
    bare[0] !== '\n'
    ? bare
    : text;
}

export function voiceOf(document: string): VoiceId {
  const text = clean(voiceText(document));
  return (
    VOICES.find((voice) => voice.id !== 'own' && voice.text === text)?.id ??
    'own'
  );
}

export function withVoice(
  document: string,
  voice: VoiceId,
  ownWords: string,
  agentName: string,
) {
  const text =
    VOICES.find(({ id }) => id === voice)?.text || underHeading(ownWords);
  const range = voiceRange(document);
  if (range)
    return `${document.slice(0, range.start)}${text}\n\n${document.slice(range.end)}`;
  if (voice === 'own') return ownWords;
  const standard = companionPersonality({
    name: agentName,
    ownerName: ownerNameFromSystem(document),
    personality: PRESETS.find(([, preset]) => document.includes(preset))?.[0],
  });
  return withVoice(standard, voice, '', agentName);
}
