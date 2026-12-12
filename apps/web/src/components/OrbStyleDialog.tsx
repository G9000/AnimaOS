import { useId, useState } from 'react';
import { useModalDialog } from '../hooks/useModalDialog';
import type { AgentDetail } from '../lib/types';
import { XIcon } from './icons';
import {
  assignedOrbColors,
  DEFAULT_AGENT_ORB_STYLE,
  orbEnergy,
  orbPixel,
  ORB_COLORS,
  saveAgentOrbStyle,
  useAgentOrbStyle,
  type AgentOrbStyle,
} from '../lib/orb-style-preferences';
import { HaloOrb } from './halo/HaloOrb';

const MOTIONS = [
  ['calm', 'Calm', 'Slow drift'],
  ['lively', 'Lively', 'Default'],
  ['restless', 'Restless', 'Fast'],
] as const;
const GRAINS = [
  ['smooth', 'Smooth', '1 px'],
  ['fine', 'Fine', '1.5 px'],
  ['chunky', 'Chunky', '4 px'],
] as const;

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
  const assignments = assignedOrbColors();
  const set = <K extends keyof AgentOrbStyle>(key: K, value: AgentOrbStyle[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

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
          <h2 id={titleId}>Orb style for {agent.name}</h2>
          <button type="button" aria-label="Close orb style" onClick={onClose}>
            <XIcon size={16} />
          </button>
        </header>

        <div className="orb-style-preview">
          <HaloOrb
            accent={draft.color}
            energy={orbEnergy(draft.motion)}
            pixel={orbPixel(draft.grain)}
            className="orb-style-preview-orb"
          />
        </div>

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
                  aria-label={users.length ? `${color.name}, used by ${users.map((item) => item.name).join(', ')}` : color.name}
                  aria-pressed={selected}
                  title={users.length ? `Used by ${users.map((item) => item.name).join(', ')}` : color.name}
                  onClick={() => set('color', color.hex)}
                >
                  <i style={{ backgroundColor: color.hex }} />
                  <span>{color.name}{users.length > 0 && <small>Used by {users.map((item) => item.name).join(', ')}</small>}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <ChoiceGroup
          title="Motion"
          values={MOTIONS}
          value={draft.motion}
          onChange={(value) => set('motion', value)}
        />
        <ChoiceGroup
          title="Grain"
          values={GRAINS}
          value={draft.grain}
          onChange={(value) => set('grain', value)}
        />

        <footer className="orb-style-actions">
          <button
            type="button"
            className="orb-style-reset"
            onClick={() => setDraft(DEFAULT_AGENT_ORB_STYLE)}
          >
            Reset
          </button>
          <span />
          <button type="button" onClick={onClose}>Cancel</button>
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
