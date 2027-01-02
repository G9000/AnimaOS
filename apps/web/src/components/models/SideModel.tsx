import { modelIds } from '../../lib/model-catalog';
import { useCallback, useRef, useState } from 'react';

import { useResource } from '../../hooks/useResource';
import {
  daemon,
  isMockProvider,
  type DaemonProvider,
  type ModelChoice,
} from '../../lib/daemon-api';
import { PhosphorIcon } from '../PhosphorIcon';
import { primaryBtnCls } from '../ui-bits';
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from '../settings/SettingsKit';

function errorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

const loadSideModel = () => daemon.sideModel();

export function SideModel({
  providers,
  disabled = false,
}: {
  providers: readonly DaemonProvider[] | null;
  disabled?: boolean;
}) {
  const {
    data: saved,
    error,
    setData,
    setError,
  } = useResource<ModelChoice | null>(loadSideModel);
  const [edited, setEdited] = useState<ModelChoice | null>(null);
  const { provider, model } = edited ?? saved ?? { provider: '', model: '' };
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(false);
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stopFlashOnClose = useCallback(
    () => () => clearTimeout(flashTimer.current),
    [],
  );

  const choice: ModelChoice | null = provider
    ? { provider, model: model.trim() }
    : null;
  const unchanged =
    saved === undefined ||
    (saved === null
      ? choice === null
      : choice?.provider === saved.provider && choice.model === saved.model);
  const valid = choice === null || choice.model !== '';
  const listed = (providers ?? [])
    .map((p) => p.id)
    .filter((id) => !isMockProvider(id));
  const ids = listed.concat(
    provider && !listed.includes(provider) ? [provider] : [],
  );

  const submit = async () => {
    if (unchanged || !valid || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await daemon.setSideModel(choice);
      setData(result);
      setFlash(true);
      clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlash(false), 2000);
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection
      id="settings-side-model"
      title="Side-task model"
      now={error !== undefined ? 'Unavailable' : saved === undefined ? 'Loading…' : saved?.model ?? 'Use main model'}
      description="Titles, summaries, the smart check and task reviews. Leave empty to use each agent's own model."
    >
      <SettingsCard>
        <SettingsRow icon="spark" title="Model for small background tasks">
          <div ref={stopFlashOnClose} className="side-model-row">
            <select
              aria-label="Side-task provider"
              className="field"
              value={provider}
              disabled={busy || disabled}
              onChange={(event) => {
                const next = event.target.value;
                setEdited({
                  provider: next,
                  model: next ? (modelIds(providers, next)[0] ?? '') : '',
                });
              }}
            >
              <option value="">Each agent's own model</option>
              {ids.map((id) => (
                <option key={id} value={id}>
                  {providers?.find((p) => p.id === id)?.label ?? id}
                </option>
              ))}
            </select>
            <input
              aria-label="Side-task model id"
              className="field"
              list="side-model-suggestions"
              value={model}
              disabled={busy || disabled || !provider}
              placeholder="model id"
              onChange={(event) =>
                setEdited({ provider, model: event.target.value })
              }
            />
            <datalist id="side-model-suggestions">
              {modelIds(providers, provider).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            <button
              type="button"
              className={primaryBtnCls}
              disabled={unchanged || !valid || busy || disabled}
              onClick={() => void submit()}
            >
              {flash && !busy && <PhosphorIcon name="check" />}
              {busy ? 'Saving…' : flash ? 'Saved' : 'Save'}
            </button>
          </div>
          {error !== undefined ? (
            <p role="alert" className="key-error">
              {errorText(error)}
            </p>
          ) : null}
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
