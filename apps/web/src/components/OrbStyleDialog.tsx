import { useId, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useAgentPicture } from '../hooks/useAgentPicture';
import { useModalDialog } from '../hooks/useModalDialog';
import type { AgentDetail } from '../lib/types';
import { XIcon } from './icons';
import {
  assignedOrbColors,
  CHARACTER_BODIES,
  characterBody,
  DEFAULT_AGENT_ORB_STYLE,
  EYE_REACH,
  ORB_COLORS,
  saveAgentOrbStyle,
  useAgentOrbStyle,
  type AgentOrbStyle,
  type PictureEyes,
} from '../lib/orb-style-preferences';
import { AgentCharacter, usePictureBody } from './character/AgentCharacter';
import {
  CHARACTER_MOODS,
  type CharacterMood,
} from './character/character-pose';

const MOTIONS = [
  ['calm', 'Calm', 'Slow and quiet'],
  ['lively', 'Lively', 'Default'],
  ['restless', 'Restless', 'Always busy'],
] as const;
const GRAINS = [
  ['smooth', 'Smooth', 'Small dots'],
  ['fine', 'Fine', 'Default'],
  ['chunky', 'Chunky', 'Big dots'],
] as const;
const EYES = [
  ['on', 'On', 'Give it a face'],
  ['off', 'Off', 'Only the picture'],
] as const;
const FINISHES = [
  ['pixels', 'Pixels', 'Drawn like Anima'],
  ['original', 'Original', 'As you saved it'],
] as const;

/** How far one arrow key moves the eyes. */
const EYE_STEP = 0.04;
/** The drawn space is a little wider than the body and sits slightly low. */
const PREVIEW_SPAN = 2.07;
const PREVIEW_RISE = 0.05;

const within = (value: number) =>
  Math.max(-EYE_REACH, Math.min(EYE_REACH, value));

/** Changes how an agent looks: its body or picture, colour and character. */
export function OrbStyleDialog({
  agent,
  agents,
  onClose,
}: {
  agent: AgentDetail;
  agents: readonly AgentDetail[];
  onClose: () => void;
}) {
  const titleId = useId();
  const dialog = useModalDialog();
  const saved = useAgentOrbStyle(agent.id);
  const [draft, setDraft] = useState<AgentOrbStyle>(saved);
  const [mood, setMood] = useState<CharacterMood>('idle');
  const [aiming, setAiming] = useState(false);
  const picture = useAgentPicture(agent.id);
  const cut = usePictureBody(picture)?.cut ?? false;
  const assignments = assignedOrbColors();
  const set = <K extends keyof AgentOrbStyle>(
    key: K,
    value: AgentOrbStyle[K],
  ) => setDraft((current) => ({ ...current, [key]: value }));

  const body = characterBody(draft, picture !== null);
  const eyes: PictureEyes = draft.eyes ?? { on: cut, x: 0, y: 0 };
  const placing = body === 'picture' && eyes.on;
  const moveEyes = (x: number, y: number) =>
    set('eyes', { on: true, x: within(x), y: within(y) });
  const aimEyes = (event: MouseEvent<HTMLButtonElement>) => {
    // Enter and Space also click, with no place to aim at.
    if (event.detail === 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    moveEyes(
      ((event.clientX - box.left) / box.width - 0.5) * PREVIEW_SPAN,
      (0.5 - (event.clientY - box.top) / box.height) * PREVIEW_SPAN +
        PREVIEW_RISE,
    );
  };
  const nudgeEyes = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = {
      ArrowLeft: [-EYE_STEP, 0],
      ArrowRight: [EYE_STEP, 0],
      ArrowUp: [0, EYE_STEP],
      ArrowDown: [0, -EYE_STEP],
    }[event.key];
    if (!step) return;
    event.preventDefault();
    moveEyes(eyes.x + step[0], eyes.y + step[1]);
  };
  // It holds still while the owner aims, so the eyes land where they point.
  const preview = (
    <AgentCharacter
      agentId={agent.id}
      look={draft}
      mood={placing && aiming ? 'idle' : mood}
      still={placing && aiming}
      className="orb-style-preview-orb"
    />
  );

  return (
    <dialog
      ref={dialog}
      className="orb-style-backdrop"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={onClose}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="orb-style-dialog">
        <header className="orb-style-header">
          <h2 id={titleId}>How {agent.name} looks</h2>
          <button type="button" aria-label="Close" onClick={onClose}>
            <XIcon size={16} />
          </button>
        </header>

        <div className="orb-style-preview">
          {placing ? (
            <button
              type="button"
              className="orb-style-aim"
              aria-label="Move the eyes with the arrow keys, or click where they belong"
              onClick={aimEyes}
              onKeyDown={nudgeEyes}
              onPointerEnter={() => setAiming(true)}
              onPointerLeave={() => setAiming(false)}
            >
              {preview}
            </button>
          ) : (
            preview
          )}
          {placing && (
            <small>Click where the eyes belong, or use the arrow keys.</small>
          )}
          <div className="orb-style-moods" role="group" aria-label="Try a mood">
            {CHARACTER_MOODS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={mood === id}
                onClick={() => setMood(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <fieldset className="orb-style-fieldset">
          <legend>Body</legend>
          <div className="orb-style-bodies">
            {[
              ...(picture
                ? [{ id: 'picture' as const, name: 'Your picture' }]
                : []),
              ...CHARACTER_BODIES,
            ].map(({ id, name }) => (
              <button
                key={id}
                type="button"
                aria-pressed={body === id}
                onClick={() => set('body', id)}
              >
                <AgentCharacter
                  agentId={agent.id}
                  look={{ ...draft, body: id }}
                  still
                  className="orb-style-body"
                />
                {name}
              </button>
            ))}
          </div>
          {!picture && (
            <small>To use your own picture, add one under Picture first.</small>
          )}
        </fieldset>

        {body === 'picture' && (
          <>
            <ChoiceGroup
              title="Eyes"
              values={EYES}
              value={eyes.on ? 'on' : 'off'}
              onChange={(value) => set('eyes', { ...eyes, on: value === 'on' })}
            />
            <ChoiceGroup
              title="Finish"
              values={FINISHES}
              value={draft.original ? 'original' : 'pixels'}
              onChange={(value) =>
                set('original', value === 'original' ? true : undefined)
              }
            />
          </>
        )}

        <fieldset className="orb-style-fieldset">
          <legend>Colour</legend>
          <div className="orb-style-colors">
            <button
              type="button"
              className="orb-style-color orb-style-default"
              aria-pressed={!draft.color}
              onClick={() => set('color', undefined)}
            >
              <i style={{ backgroundColor: 'var(--color-accent)' }} />
              Workspace accent
            </button>
            {ORB_COLORS.map((color) => {
              const users = agents.filter(
                (item) =>
                  item.id !== agent.id && assignments[item.id] === color.hex,
              );
              const selected = draft.color === color.hex;
              return (
                <button
                  key={color.id}
                  type="button"
                  className="orb-style-color"
                  disabled={users.length > 0 && !selected}
                  aria-label={
                    users.length
                      ? `${color.name}, used by ${users.map((item) => item.name).join(', ')}`
                      : color.name
                  }
                  aria-pressed={selected}
                  title={
                    users.length
                      ? `Used by ${users.map((item) => item.name).join(', ')}`
                      : color.name
                  }
                  onClick={() => set('color', color.hex)}
                >
                  <i style={{ backgroundColor: color.hex }} />
                  <span>
                    {color.name}
                    {users.length > 0 && (
                      <small>
                        Used by {users.map((item) => item.name).join(', ')}
                      </small>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <ChoiceGroup
          title="Temperament"
          values={MOTIONS}
          value={draft.motion}
          onChange={(value) => set('motion', value)}
        />
        <ChoiceGroup
          title="Pixels"
          values={GRAINS}
          value={draft.grain}
          onChange={(value) => set('grain', value)}
        />

        <footer className="orb-style-actions">
          <button
            type="button"
            className="orb-style-reset"
            onClick={() =>
              setDraft({ ...DEFAULT_AGENT_ORB_STYLE, given: draft.given })
            }
          >
            Reset
          </button>
          <span />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="orb-style-save"
            onClick={() => {
              saveAgentOrbStyle(agent.id, draft);
              onClose();
            }}
          >
            Save look
          </button>
        </footer>
      </div>
    </dialog>
  );
}

function ChoiceGroup<T extends string>({
  title,
  values,
  value,
  onChange,
}: {
  title: string;
  values: readonly (readonly [T, string, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="orb-style-fieldset">
      <legend>{title}</legend>
      <div className="orb-style-choices">
        {values.map(([id, label, note]) => (
          <button
            key={id}
            type="button"
            className={value === id ? 'is-selected' : ''}
            aria-pressed={value === id}
            onClick={() => onChange(id)}
          >
            <strong>{label}</strong>
            <small>{note}</small>
          </button>
        ))}
      </div>
    </fieldset>
  );
}
