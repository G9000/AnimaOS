import { useResetOnChange } from '../../hooks/useResetOnChange';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

import {
  daemon,
  MAX_DENY_PATTERN_CHARS,
  MAX_DENY_PATTERNS,
  MAX_SMART_POLICY_CHARS,
  type AgentAutonomy,
  type AutonomyPatch,
} from '../../lib/daemon-api';
import { PhosphorIcon } from '../PhosphorIcon';
import { Switch } from '../ui-bits';
import {
  SettingsCard,
  SettingsEmpty,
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

/**
 * How much the agent asks (spec 2026-10-19): Free or Strict, Custom when
 * the class rules below match neither, the optional smart check, the
 * owner's own blocked commands, and what asks in every mode.
 */
export function AutonomyCard({
  agentId,
  revision = 0,
  onModeChanged,
}: {
  agentId: string;
  /** Bumped when the class rules changed elsewhere: read it again. */
  revision?: number;
  /** A preset changed the class rules: whoever shows them reads them again. */
  onModeChanged?: () => void;
}) {
  const [autonomy, setAutonomy] = useState<AgentAutonomy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [guidance, setGuidance] = useState('');
  const guidanceId = useId();
  const generation = useRef(0);
  const savedGuidance = autonomy?.smartPolicy ?? '';

  useResetOnChange([savedGuidance], () => setGuidance(savedGuidance));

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

  useResetOnChange([agentId], () => {
    setAutonomy(null);
    setDraft('');
    setProblem(null);
  });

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

  const addPattern = async (event: FormEvent) => {
    event.preventDefault();
    if (!autonomy) return;
    const reason = denyPatternProblem(draft, autonomy.denyPatterns);
    setProblem(reason);
    if (reason) return;
    if (await save({ denyPatterns: [...autonomy.denyPatterns, draft.trim()] }))
      setDraft('');
  };

  const removePattern = (pattern: string) => {
    if (!autonomy) return;
    setProblem(null);
    void save({
      denyPatterns: autonomy.denyPatterns.filter((item) => item !== pattern),
    });
  };

  return (
    <div className="sk-page autonomy">
      <SettingsSection
        id="approvals-autonomy"
        title="When it checks with you"
        description="How much anima asks before it acts. Everything it does shows up in Work, and you can stop it any time."
      >
        {error && (
          <p className="approvals-error" role="alert">
            {error}
          </p>
        )}
        {autonomy === null ? (
          !error && (
            <SettingsCard>
              <SettingsEmpty>Reading autonomy…</SettingsEmpty>
            </SettingsCard>
          )
        ) : (
          <div
            className="sk-card autonomy-modes"
            role="radiogroup"
            aria-label="How much it asks"
          >
            {MODES.map((mode) => (
              <label
                key={mode.value}
                className={`sk-row sk-choice${autonomy.mode === mode.value ? ' is-selected' : ''}`}
              >
                <div className="sk-row-main">
                  <span className="sk-row-text">
                    <PhosphorIcon name={mode.value === 'free' ? 'secure' : 'lock'} />
                    <span className="sk-row-title">{mode.label}</span>
                    <span className="sk-row-desc">{mode.summary}</span>
                  </span>
                  {mode.value === 'free' && (
                    <span className="sk-badge is-accent">Recommended</span>
                  )}
                  <input
                    type="radio"
                    name={`autonomy-${agentId}`}
                    value={mode.value}
                    checked={autonomy.mode === mode.value}
                    disabled={saving}
                    onChange={() => void save({ mode: mode.value })}
                  />
                </div>
              </label>
            ))}
            <div
              className="sk-row sk-row-text autonomy-custom"
              data-selected={autonomy.mode === 'custom' || undefined}
              aria-current={autonomy.mode === 'custom' || undefined}
            >
              <PhosphorIcon name="sliders" />
              <span className="sk-row-title">Custom</span>
              <span className="sk-row-desc">
                Appears when you've set your own rules. Pick one of the above to
                reset.
              </span>
            </div>
          </div>
        )}
      </SettingsSection>

      {autonomy && (
        <>
          <SettingsSection
            id="autonomy-smart"
            title="Smart check"
            description="Let anima's model approve risky commands it judges safe. Each one costs an extra model call."
          >
            <SettingsCard>
              <SettingsRow
                icon="spark"
                title="Use the smart check"
                control={
                  <Switch
                    checked={autonomy.smartCheck}
                    disabled={saving}
                    label="Smart check"
                    agentConfirmation="Change the agent’s smart check setting."
                    onChange={(on) => void save({ smartCheck: on })}
                  />
                }
              >
                {autonomy.smartCheck && (
                  <div className="autonomy-guidance">
                    <label className="sk-row-desc" htmlFor={guidanceId}>
                      Guidance for the smart check
                    </label>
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
              </SettingsRow>
            </SettingsCard>
          </SettingsSection>

          <SettingsSection
            id="autonomy-blocked"
            title="Always blocked"
            description={`Commands matching these never run, in any mode. Use * and ? as wildcards; up to ${MAX_DENY_PATTERNS}. Deleting system folders, formatting disks and similar are always blocked too.`}
          >
            <SettingsCard>
              {autonomy.denyPatterns.length > 0 && (
                <ul
                  className="autonomy-list"
                  aria-labelledby="autonomy-blocked"
                >
                  {autonomy.denyPatterns.map((pattern) => (
                    <li key={pattern} className="autonomy-list-row">
                      <code>{pattern}</code>
                      <button
                        type="button"
                        className="ui-button is-quiet"
                        aria-label={`Unblock ${pattern}`}
                        disabled={saving}
                        onClick={() => removePattern(pattern)}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <form
                className="autonomy-add"
                aria-label="Block a command"
                onSubmit={(event) => void addPattern(event)}
              >
                <input
                  className="field"
                  aria-label="Command to block"
                  value={draft}
                  placeholder="npm publish*"
                  maxLength={MAX_DENY_PATTERN_CHARS + 1}
                  aria-invalid={problem ? true : undefined}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setProblem(null);
                  }}
                />
                <button type="submit" className="ui-button" disabled={saving}>
                  <PhosphorIcon name="plus" />
                  Add
                </button>
              </form>
            </SettingsCard>
            {problem && (
              <p className="approvals-error" role="alert">
                {problem}
              </p>
            )}
          </SettingsSection>

          <SettingsSection
            id="autonomy-always-asks"
            title="Always asks, in any mode"
            description="Never skipped. You can relax one at a time."
          >
            <SettingsCard as="ul" label="Always asks, in any mode">
              {ALWAYS_ASKS.map((item) => (
                <SettingsRow
                  as="li"
                  key={item}
                  title={item}
                  control={<span className="autonomy-asks">Asks</span>}
                />
              ))}
            </SettingsCard>
          </SettingsSection>
        </>
      )}
    </div>
  );
}
