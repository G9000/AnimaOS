import { useResetOnChange } from '../../hooks/useResetOnChange';
import { useResource } from '../../hooks/useResource';
import { useCallback, useId, useState } from 'react';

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

export function useAutonomy(agentId: string, revision = 0): AutonomyView {
  const load = useCallback(() => daemon.autonomy(agentId), [agentId]);
  const {
    data: autonomy = null,
    error,
    loading,
    isCurrent,
    setData,
    setError,
  } = useResource(load, { version: revision });
  const [saving, setSaving] = useState(false);

  const save = async (patch: AutonomyPatch): Promise<boolean> => {
    if (!autonomy || saving) return false;
    setSaving(true);
    setError(undefined);
    try {
      const result = await daemon.setAutonomy(agentId, patch);
      setData(result);
      return isCurrent();
    } catch (caught) {
      setError(caught);
      return false;
    } finally {
      setSaving(false);
    }
  };

  return {
    autonomy,
    error: loading || error === undefined ? null : errorText(error),
    saving,
    save,
  };
}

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
