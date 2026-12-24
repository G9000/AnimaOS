import { useResetOnChange } from '../../hooks/useResetOnChange';
import { useEffect, useId, useRef, useState } from 'react';

import {
  daemon,
  MAX_DENY_PATTERN_CHARS,
  MAX_DENY_PATTERNS,
  MAX_SMART_POLICY_CHARS,
  type AgentAutonomy,
  type AutonomyPatch,
} from '../../lib/daemon-api';
import { Switch } from '../ui-bits';
import {
  SettingsChoice,
  SettingsLine,
  SettingsRow,
  SettingsSection,
} from '../settings/SettingsKit';

type PresetMode = 'free' | 'strict';

const MODES: readonly { value: PresetMode; label: string; summary: string }[] =
  [
    {
      value: 'free',
      label: 'Only for risky things',
      summary:
        'Works on its own and tells you what it did. Dangerous things still ask.',
    },
    {
      value: 'strict',
      label: 'Before every change',
      summary: 'Asks before it changes or runs anything.',
    },
  ];

/** What asks in every mode (spec 2026-10-19, "the floor"). */
export const ALWAYS_ASKS: readonly string[] = [
  'Sending email',
  'Calendar changes',
  'Editing AGENTS.md or CLAUDE.md',
  'Installing bundles or MCP servers',
  'Handing keys to apps',
];

function errorText(caught: unknown): string {
  if (
    caught &&
    typeof caught === 'object' &&
    (caught as { status?: number }).status === 409
  )
    return "Helpers follow their companion's autonomy.";
  return caught instanceof Error ? caught.message : String(caught);
}

/** Why a new blocked command can't be added, or null when it can. */
export function denyPatternProblem(
  pattern: string,
  existing: readonly string[],
): string | null {
  const value = pattern.trim();
  if (!value) return 'Type a command to block.';
  if (value.length > MAX_DENY_PATTERN_CHARS)
    return `Keep it to ${MAX_DENY_PATTERN_CHARS} characters.`;
  // eslint-disable-next-line no-control-regex -- Control bytes are deliberately rejected from one-line guidance.
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'Keep it to one line.';
  if (existing.includes(value)) return 'That command is already blocked.';
  if (existing.length >= MAX_DENY_PATTERNS)
    return `You can block up to ${MAX_DENY_PATTERNS} commands.`;
  return null;
}

export interface AutonomyView {
  autonomy: AgentAutonomy | null;
  error: string | null;
  saving: boolean;
  save: (patch: AutonomyPatch) => Promise<boolean>;
}

/** How much the agent asks (spec 2026-10-19), read and saved in one place
 *  for the parts of the Permissions page that show it. */
export function useAutonomy(
  agentId: string,
  /** Bumped when the class rules changed elsewhere: read it again. */
  revision = 0,
  /** A preset changed the class rules: whoever shows them reads them again. */
  onModeChanged?: () => void,
): AutonomyView {
  const [autonomy, setAutonomy] = useState<AgentAutonomy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const generation = useRef(0);

  useResetOnChange([agentId, revision], () => setError(null));
  useEffect(() => {
    const current = ++generation.current;
    daemon.autonomy(agentId).then(
      (result) => {
        if (generation.current === current) setAutonomy(result);
      },
      (caught: unknown) => {
        if (generation.current === current) setError(errorText(caught));
      },
    );
  }, [agentId, revision]);

  useResetOnChange([agentId], () => setAutonomy(null));

  const save = async (patch: AutonomyPatch): Promise<boolean> => {
    if (!autonomy || saving) return false;
    const current = generation.current;
    setSaving(true);
    setError(null);
    try {
      const result = await daemon.setAutonomy(agentId, patch);
      if (generation.current !== current) return false;
      setAutonomy(result);
      if (patch.mode) onModeChanged?.();
      return true;
    } catch (caught) {
      if (generation.current === current) setError(errorText(caught));
      return false;
    } finally {
      if (generation.current === current) setSaving(false);
    }
  };

  return { autonomy, error, saving, save };
}

/** Free or Strict; neither is pressed when the rules below are the owner's
 *  own mix. */
export function AutonomyMode({ autonomy, error, saving, save }: AutonomyView) {
  const mode = MODES.find((item) => item.value === autonomy?.mode);
  return (
    <SettingsRow
      title="When it asks you"
      description={
        autonomy
          ? (mode?.summary ?? 'Your own mix, set below')
          : (error ?? 'Reading…')
      }
      control={
        <SettingsChoice
          label="When it asks you"
          ownerOnly
          options={MODES}
          value={mode?.value ?? null}
          disabled={!autonomy || saving}
          onChange={(next) => {
            if (next !== autonomy?.mode) void save({ mode: next });
          }}
        />
      }
    />
  );
}

/** Lets a model approve risky commands it judges safe, and its guidance. */
export function SmartCheck({ autonomy, saving, save }: AutonomyView) {
  const savedGuidance = autonomy?.smartPolicy ?? '';
  const [guidance, setGuidance] = useState(savedGuidance);
  const guidanceId = useId();
  useResetOnChange([savedGuidance], () => setGuidance(savedGuidance));
  if (!autonomy) return null;
  return (
    <SettingsSection
      title="Smart check"
      part="smart-check"
      now={autonomy.smartCheck ? 'On' : 'Off'}
      description="Let the model approve risky commands it judges safe. Each one costs an extra model call."
    >
      <SettingsLine label="Use the smart check">
        <Switch
          checked={autonomy.smartCheck}
          disabled={saving}
          label="Smart check"
          agentConfirmation="Change the agent’s smart check setting."
          onChange={(on) => void save({ smartCheck: on })}
        />
      </SettingsLine>
      {autonomy.smartCheck && (
        <div className="autonomy-guidance">
          <label htmlFor={guidanceId}>Guidance for the smart check</label>
          <textarea
            id={guidanceId}
            className="field"
            value={guidance}
            rows={3}
            maxLength={MAX_SMART_POLICY_CHARS}
            disabled={saving}
            placeholder="Deleting build folders is fine. Never approve anything that touches production."
            onChange={(event) => setGuidance(event.target.value)}
            onBlur={() => {
              if (guidance.trim() !== savedGuidance)
                void save({ smartPolicy: guidance });
            }}
          />
        </div>
      )}
    </SettingsSection>
  );
}

/** What asks in every mode. */
export function AlwaysAsks() {
  return (
    <SettingsSection
      title="What always asks"
      now={`${ALWAYS_ASKS.slice(0, 2).join(', ')} and ${ALWAYS_ASKS.length - 2} more`}
      description="These ask you in every mode."
    >
      <ul className="sk-lines" aria-label="What always asks">
        {ALWAYS_ASKS.map((item) => (
          <SettingsLine as="li" key={item} label={item} />
        ))}
      </ul>
    </SettingsSection>
  );
}
