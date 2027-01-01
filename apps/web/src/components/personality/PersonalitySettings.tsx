import { useId, useRef, useState } from 'react';
import type { AgentPersonality, PersonalityGrowth } from '@animaos/sdk';
import { daemon } from '../../lib/daemon-api';
import {
  OWN_WORDS_PROMPT,
  SAMPLE_MESSAGE,
  VOICES,
  voiceOf,
  voiceText,
  withVoice,
  type VoiceId,
} from '../../lib/voices';
import { PhosphorIcon, type PhosphorIconName } from '../PhosphorIcon';
import { SettingsMore } from '../settings/SettingsKit';
import './personality.css';

const TIME = [
  {
    grows: true,
    icon: 'idea',
    label: 'Grow with you',
    summary:
      'I pick up our jokes, habits and opinions. I ask before anything bigger.',
  },
  {
    grows: false,
    icon: 'lock',
    label: 'Stay as I am',
    summary: 'I change only when you ask. I still learn facts you tell me.',
  },
] as const;

const since = (ms: number) =>
  `Since ${new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}`;
const reason = (caught: unknown, fallback: string) =>
  caught instanceof Error ? caught.message : fallback;

interface Draft {
  saved: AgentPersonality;
  growth: PersonalityGrowth;
  voice: VoiceId;
  ownWords: string;
  grows: boolean;
}

function draftOf(saved: AgentPersonality, growth: PersonalityGrowth): Draft {
  const voice = voiceOf(saved.content);
  return {
    saved,
    growth,
    voice,
    ownWords: voice === 'own' ? voiceText(saved.content) : '',
    grows: growth.evolving,
  };
}

function Option({
  group,
  icon,
  label,
  summary,
  checked,
  disabled,
  onChoose,
}: {
  group: string;
  icon: PhosphorIconName;
  label: string;
  summary: string;
  checked: boolean;
  disabled: boolean;
  onChoose(): void;
}) {
  return (
    <label className="voice-option">
      <input
        type="radio"
        name={group}
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={onChoose}
      />
      <PhosphorIcon name={icon} />
      <span>
        <strong>{label}</strong>
        <small>{summary}</small>
      </span>
    </label>
  );
}

export function PersonalitySettings({
  agentId,
  agentName,
  disabled = false,
  client = daemon,
}: {
  agentId: string;
  agentName: string;
  disabled?: boolean;
  client?: Pick<
    typeof daemon,
    | 'agentPersonality'
    | 'saveAgentPersonality'
    | 'previewPersonality'
    | 'personalityGrowth'
    | 'savePersonalityGrowth'
    | 'removePersonalityTrait'
    | 'clearPersonalityTraits'
  >;
}) {
  const id = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [previous, setPrevious] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const working = useRef(false);

  const run = async (work: () => Promise<void>, fallback: string) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (caught) {
      setError(reason(caught, fallback));
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const load = () =>
    run(async () => {
      const [saved, growth] = await Promise.all([
        client.agentPersonality(agentId),
        client.personalityGrowth(agentId),
      ]);
      setDraft(draftOf(saved, growth));
    }, 'Could not load the personality.');
  const edit = (change: Partial<Draft>) => {
    setNotice('');
    setReply('');
    setDraft((now) => now && { ...now, ...change });
  };
  const wanted = draft
    ? withVoice(draft.saved.content, draft.voice, draft.ownWords, agentName)
    : '';
  const voiceChanged =
    !!draft &&
    (draft.voice !== voiceOf(draft.saved.content) ||
      (draft.voice === 'own' &&
        draft.ownWords.trim() !== voiceText(draft.saved.content).trim()));
  const growthChanged = !!draft && draft.grows !== draft.growth.evolving;
  const tooLong = !!draft && [...wanted].length > draft.saved.maxChars;
  const empty = draft?.voice === 'own' && !draft.ownWords.trim();
  const blocked = disabled || busy;

  const store = async (content: string, latest: AgentPersonality) => {
    const saved = await client.saveAgentPersonality(agentId, {
      content,
      revision: latest.revision,
    });
    window.dispatchEvent(
      new CustomEvent('anima:personality-changed', { detail: agentId }),
    );
    return saved;
  };
  const save = () =>
    run(async () => {
      if (!draft) return;
      let { saved, growth } = draft;
      if (voiceChanged) {
        const latest = await client.agentPersonality(agentId);
        if (voiceText(latest.content) !== voiceText(saved.content)) {
          setDraft({ ...draft, saved: latest });
          throw new Error(
            'This personality was changed somewhere else. Save again to replace it.',
          );
        }
        saved = await store(
          withVoice(latest.content, draft.voice, draft.ownWords, agentName),
          latest,
        );
        setPrevious(latest.content);
        setDraft({ ...draft, saved });
      }
      if (growthChanged)
        growth = await client.savePersonalityGrowth(agentId, draft.grows);
      setDraft(draftOf(saved, growth));
      setNotice('Saved. It starts with your next message.');
    }, 'Could not save. Nothing else was changed.');
  const undo = () =>
    run(async () => {
      if (!draft || previous === null) return;
      const latest = await client.agentPersonality(agentId);
      if (latest.content !== draft.saved.content) {
        setPrevious(null);
        setDraft(draftOf(latest, draft.growth));
        throw new Error(
          'This personality was changed somewhere else, so it was left as it is.',
        );
      }
      setDraft(draftOf(await store(previous, latest), draft.growth));
      setPrevious(null);
      setNotice('Your earlier personality is back.');
    }, 'Could not undo.');
  const forget = (work: () => Promise<PersonalityGrowth>) =>
    run(async () => {
      const growth = await work();
      setDraft((now) => now && { ...now, growth });
    }, 'Could not remove it.');
  const copyPrompt = () =>
    run(async () => {
      await navigator.clipboard.writeText(OWN_WORDS_PROMPT);
      setNotice('Copied. Paste it into an assistant that knows you.');
    }, 'Could not copy the prompt.');
  const tryIt = () =>
    run(async () => {
      const { text } = await client.previewPersonality(agentId, {
        content: wanted,
        prompt: SAMPLE_MESSAGE,
      });
      setReply(text);
    }, 'Could not get a reply.');

  const traits = draft?.growth.traits ?? [];
  const answer =
    reply || VOICES.find(({ id: voice }) => voice === draft?.voice)?.sample;
  return (
    <SettingsMore
      className="voice-settings"
      title="Personality"
      part="tone"
      description="How I talk and whether I grow"
      onOpenChange={(open) => {
        if (open && !voiceChanged && !growthChanged) void load();
      }}
    >
      {!draft && !error && <p role="status">Loading…</p>}
      {draft && (
        <>
          {draft.saved.source === 'workspace_soul' && (
            <p className="sk-note">
              Other agents share this personality file. Changing it changes them
              too.
            </p>
          )}
          <fieldset>
            <legend>How I talk</legend>
            {VOICES.map((voice) => (
              <Option
                key={voice.id}
                group={`${id}-voice`}
                {...voice}
                checked={draft.voice === voice.id}
                disabled={blocked}
                onChoose={() => edit({ voice: voice.id })}
              />
            ))}
          </fieldset>
          {draft.voice === 'own' && (
            <div className="voice-own">
              <label htmlFor={`${id}-words`}>Who should I be?</label>
              <textarea
                id={`${id}-words`}
                className="field"
                rows={7}
                value={draft.ownWords}
                disabled={blocked}
                placeholder="You’re calm and a bit sarcastic. Keep it short. Call me out when I’m putting things off."
                onChange={(event) => edit({ ownWords: event.target.value })}
              />
              <p className="sk-note">
                Paste the prompt into ChatGPT, or any assistant that knows you,
                and put its answer here.
              </p>
              <div className="sk-actions">
                <button
                  type="button"
                  className="ui-button"
                  disabled={blocked}
                  onClick={() => void copyPrompt()}
                >
                  Copy a prompt
                </button>
                <button
                  type="button"
                  className="ui-button"
                  disabled={blocked || empty || tooLong}
                  onClick={() => void tryIt()}
                >
                  Try it
                </button>
              </div>
            </div>
          )}
          {answer && (
            <div className="voice-sample" aria-live="polite">
              <p>
                <small>You</small>
                {SAMPLE_MESSAGE}
              </p>
              <p>
                <small>{agentName}</small>
                {answer}
              </p>
            </div>
          )}
          {draft.growth.available ? (
            <fieldset>
              <legend>Do I change over time?</legend>
              {TIME.map(({ grows, ...option }) => (
                <Option
                  key={option.label}
                  group={`${id}-time`}
                  {...option}
                  checked={draft.grows === grows}
                  disabled={blocked}
                  onChoose={() => edit({ grows })}
                />
              ))}
            </fieldset>
          ) : (
            <p className="sk-note">
              M.O.T.H.E.R supplies this companion’s personality, so it does not
              grow here.
            </p>
          )}
          {(traits.length > 0 || (draft.grows && draft.growth.available)) && (
            <section aria-labelledby={`${id}-traits`}>
              <h3 id={`${id}-traits`}>What I picked up</h3>
              {!draft.grows ? (
                <p className="sk-note">
                  Set aside while I stay as I am. It comes back if you let me
                  grow again, unless you clear it.
                </p>
              ) : traits.length === 0 ? (
                <p className="sk-note">Nothing yet. It comes with time.</p>
              ) : (
                <ul className="voice-traits">
                  {traits.map((trait) => (
                    <li key={trait.id}>
                      <span>
                        {trait.text}
                        <small>{since(trait.sinceMs)}</small>
                      </span>
                      <button
                        type="button"
                        className="ui-button"
                        aria-label={`Remove “${trait.text}”`}
                        disabled={blocked}
                        onClick={() =>
                          void forget(() =>
                            client.removePersonalityTrait(agentId, trait.id),
                          )
                        }
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {traits.length > 0 && (
                <button
                  type="button"
                  className="ui-button"
                  disabled={blocked}
                  onClick={() =>
                    void forget(() => client.clearPersonalityTraits(agentId))
                  }
                >
                  {draft.grows ? 'Clear all' : 'Clear it'}
                </button>
              )}
            </section>
          )}
          <p className="sk-note">
            None of this changes what I may do. You can also just tell me in
            chat, like “be more sarcastic from now on”.
          </p>
          {tooLong && (
            <p role="alert">
              That is too long. Keep it under{' '}
              {draft.saved.maxChars.toLocaleString()} characters.
            </p>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="personality-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <div className="sk-actions">
        {draft ? (
          <button
            type="button"
            className="ui-button is-primary"
            disabled={
              blocked || empty || tooLong || (!voiceChanged && !growthChanged)
            }
            onClick={() => void save()}
          >
            {busy ? 'One moment…' : 'Save'}
          </button>
        ) : (
          error && (
            <button
              type="button"
              className="ui-button"
              disabled={blocked}
              onClick={() => void load()}
            >
              Try again
            </button>
          )
        )}
        {previous !== null && (
          <button
            type="button"
            className="ui-button"
            disabled={blocked}
            onClick={() => void undo()}
          >
            Undo
          </button>
        )}
      </div>
    </SettingsMore>
  );
}
