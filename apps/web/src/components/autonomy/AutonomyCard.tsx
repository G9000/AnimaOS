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
import { SettingsLine, SettingsSection } from '../settings/SettingsKit';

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

/** Command safeguards, which apply on top of the permission mode: read and
 *  saved in one place for the parts of the Permissions page that show them. */
export function useAutonomy(
  agentId: string,
  /** Bumped when the class rules changed elsewhere: read it again. */
  revision = 0,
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

/** Lets a model approve risky commands it judges safe, and its guidance. */
export function SmartCheck({ autonomy, saving, save }: AutonomyView) {
  const savedGuidance = autonomy?.smartPolicy ?? '';
  const [guidance, setGuidance] = useState(savedGuidance);
  const guidanceId = useId();
  useResetOnChange([savedGuidance], () => setGuidance(savedGuidance));
  if (!autonomy || autonomy.mode === 'unrestricted') return null;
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
