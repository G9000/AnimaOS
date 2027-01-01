import { useEffect, useId, useState } from 'react';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import {
  daemon,
  isMockProvider,
  type DaemonProvider,
  type SecondOpinionReviewer,
  type SecondOpinionSettings as Settings,
} from '../../lib/daemon-api';
import { modelIds } from '../../lib/model-catalog';
import { announceSecondOpinion } from '../../lib/second-opinion';
import { SettingsLine, SettingsSection } from '../settings/SettingsKit';
import { primaryBtnCls } from '../ui-bits';

const AGENT = 'agent:';

function choiceOf(reviewer: SecondOpinionReviewer): string {
  return reviewer.kind === 'agent' ? AGENT + reviewer.agentId : reviewer.kind;
}

/**
 * Whether agents offer a second opinion on replies worth checking, and who
 * gives it: the chat's own model with a clean start unless the owner picks
 * another model or one of their agents.
 */
export function SecondOpinionSettings({
  providers,
  agents,
  disabled = false,
}: {
  providers: readonly DaemonProvider[] | null;
  agents: readonly { id: string; name: string }[];
  disabled?: boolean;
}) {
  const id = useId();
  const [saved, setSaved] = useState<Settings | null>(null);
  const [choice, setChoice] = useState('same_model');
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const show = (settings: Settings) => {
    setSaved(settings);
    setChoice(choiceOf(settings.reviewer));
    if (settings.reviewer.kind === 'model') {
      setProvider(settings.reviewer.provider);
      setModel(settings.reviewer.model);
    }
  };

  useEffect(() => {
    let live = true;
    daemon.secondOpinion().then(
      (settings) => {
        if (live) show(settings);
      },
      (caught: unknown) => {
        if (live)
          setError(caught instanceof Error ? caught.message : String(caught));
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const save = async (next: Settings) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await daemon.setSecondOpinion(next);
      show(result);
      announceSecondOpinion(result);
    } catch (caught) {
      // The control goes back to what is really saved.
      if (saved) setChoice(choiceOf(saved.reviewer));
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const choose = (next: string) => {
    if (!saved) return;
    setChoice(next);
    setError(null);
    // Another model is saved once its name is filled in.
    if (next === 'model') return;
    void save({
      ...saved,
      reviewer: next.startsWith(AGENT)
        ? { kind: 'agent', agentId: next.slice(AGENT.length) }
        : { kind: 'same_model' },
    });
  };

  const locked = disabled || busy || !saved;
  const missing =
    saved?.reviewer.kind === 'agent' &&
    !agents.some((agent) => AGENT + agent.id === choiceOf(saved.reviewer));
  const listed = (providers ?? [])
    .map((item) => item.id)
    .filter((item) => !isMockProvider(item));
  const providerIds =
    provider && !listed.includes(provider) ? [...listed, provider] : listed;
  const unchanged =
    saved?.reviewer.kind === 'model' &&
    saved.reviewer.provider === provider &&
    saved.reviewer.model === model.trim();

  return (
    <SettingsSection
      title="Second opinion"
      part="second-opinion"
      now={
        saved
          ? saved.enabled
            ? 'When it matters'
            : 'Off'
          : error
            ? 'Unavailable'
            : 'Loading…'
      }
      description="Have an important answer checked by a fresh reviewer that sees only your question and the answer."
    >
      <SettingsLine
        as="label"
        label="Offer it when it matters"
        description={
          <span id={id + 'offer'}>
            Your agent decides which answers are worth checking. Nothing runs
            until you ask for it.
          </span>
        }
      >
        <Switch
          aria-label="Offer it when it matters"
          aria-describedby={id + 'offer'}
          checked={saved?.enabled ?? false}
          disabled={locked}
          onCheckedChange={(enabled) => {
            if (saved) void save({ ...saved, enabled });
          }}
        >
          <SwitchThumb />
        </Switch>
      </SettingsLine>
      <SettingsLine as="label" label="Who gives it">
        <select
          aria-label="Who gives it"
          className="field"
          value={choice}
          disabled={locked}
          onChange={(event) => choose(event.target.value)}
        >
          <option value="same_model">Same model</option>
          <option value="model">Another model</option>
          {(agents.length > 1 || saved?.reviewer.kind === 'agent') && (
            <optgroup label="Your agents">
              {agents.map((agent) => (
                <option key={agent.id} value={AGENT + agent.id}>
                  {agent.name}
                </option>
              ))}
              {missing && saved && (
                <option value={choiceOf(saved.reviewer)}>
                  Removed agent
                </option>
              )}
            </optgroup>
          )}
        </select>
      </SettingsLine>
      {choice === 'model' && (
        <div className="side-model-row">
          <select
            aria-label="Second opinion provider"
            className="field"
            value={provider}
            disabled={locked}
            onChange={(event) => {
              const next = event.target.value;
              setProvider(next);
              setModel(modelIds(providers, next)[0] ?? '');
            }}
          >
            <option value="">Choose a provider</option>
            {providerIds.map((item) => (
              <option key={item} value={item}>
                {providers?.find((row) => row.id === item)?.label ?? item}
              </option>
            ))}
          </select>
          <input
            aria-label="Second opinion model id"
            className="field"
            list={id + 'models'}
            value={model}
            placeholder="model id"
            disabled={locked || !provider}
            onChange={(event) => setModel(event.target.value)}
          />
          <datalist id={id + 'models'}>
            {modelIds(providers, provider).map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
          <button
            type="button"
            className={primaryBtnCls}
            disabled={locked || !provider || !model.trim() || unchanged}
            onClick={() => {
              if (saved)
                void save({
                  ...saved,
                  reviewer: { kind: 'model', provider, model: model.trim() },
                });
            }}
          >
            {unchanged ? 'Saved' : 'Save'}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="key-error">
          {error}
        </p>
      )}
    </SettingsSection>
  );
}
