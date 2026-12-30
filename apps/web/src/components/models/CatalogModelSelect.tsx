import type { RefObject } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { isMockProvider } from '../../lib/daemon-api';
import {
  catalogNote,
  isLocalProvider,
  modelIds,
} from '../../lib/model-catalog';
import type { useProviderCatalog } from '../../hooks/useProviderCatalog';
import { labelCls } from '../ui-bits';

export function CatalogModelSelect({
  catalog,
  provider,
  model,
  customModel,
  onModelChange,
  onCustomModelChange,
  disabled = false,
  onboardingRef,
  replied,
}: {
  catalog: ReturnType<typeof useProviderCatalog>;
  provider: string;
  model: string;
  customModel: string;
  onModelChange: (model: string) => void;
  onCustomModelChange: (model: string) => void;
  disabled?: boolean;
  onboardingRef?: RefObject<HTMLSelectElement | null>;
  replied?: boolean;
}) {
  const options = modelIds(catalog.providers, provider);
  const selected = catalog.providers?.find((item) => item.id === provider);
  const row = selected?.catalog;
  const local = isLocalProvider(provider);
  const mock = isMockProvider(provider);
  const custom = model === '__custom__';
  const id = onboardingRef ? 'onboarding-model' : 'settings-model-id';
  const field = onboardingRef ? 'onboarding__input' : 'field';
  const label = onboardingRef ? 'onboarding__label' : labelCls;
  const refreshing = catalog.busy === provider;
  const canRefresh =
    local ||
    !!selected?.configured ||
    row?.state === 'auth' ||
    row?.state === 'stale';
  const unlisted = !!model && !custom && !options.includes(model);
  return (
    <div className="settings-model-change">
      <div className="model-catalog-heading">
        <label className={label} htmlFor={id}>
          Model
        </label>
        {replied && <span className="onboarding__good">Replied</span>}
        {!mock && canRefresh && (
          <Button
            type="button"
            className={onboardingRef ? 'onboarding__link' : 'ui-button'}
            disabled={disabled || catalog.busy !== null}
            onClick={() => catalog.refresh(provider)}
          >
            {refreshing ? 'Refreshing…' : 'Refresh models'}
          </Button>
        )}
      </div>
      <select
        id={id}
        ref={onboardingRef}
        className={field}
        value={model}
        disabled={disabled}
        aria-describedby={mock ? undefined : id + '-status'}
        onChange={(event) => onModelChange(event.target.value)}
      >
        {!model && (
          <option value="" disabled>
            Choose a model
          </option>
        )}
        {unlisted && <option value={model}>{model} (unverified)</option>}
        {options.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
        <option value="__custom__">Custom model…</option>
      </select>
      {custom && (
        <>
          <label htmlFor={id + '-custom'} className={label}>
            Custom model
          </label>
          <Input
            id={id + '-custom'}
            className={field}
            value={customModel}
            onValueChange={onCustomModelChange}
            placeholder={
              onboardingRef ? 'Enter a model ID' : 'model id, e.g. llama3.1'
            }
            disabled={disabled}
            spellCheck={false}
            maxLength={200}
          />
        </>
      )}
      {!mock && (
        <p
          id={id + '-status'}
          role="status"
          className={onboardingRef ? 'onboarding__hint' : 'settings-field-note'}
        >
          {catalog.busy === ''
            ? 'Checking model availability…'
            : (catalog.error(provider) ?? catalogNote(row))}
          {options.length > 0 &&
            row?.state !== 'ready' &&
            ' These are unverified suggestions.'}
          {row?.truncated && ' Partial list. Use Custom model for another ID.'}
          {row?.state === 'ready' &&
            !row.truncated &&
            unlisted &&
            ' Your selected model is no longer listed.'}
          {local &&
            row?.state === 'unreachable' &&
            (provider === 'vllm'
              ? ' Check VLLM_BASE_URL (default http://127.0.0.1:8000/v1).'
              : ' Check OLLAMA_BASE_URL (default http://127.0.0.1:11434/v1).')}
        </p>
      )}
    </div>
  );
}
