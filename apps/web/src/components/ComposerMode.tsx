import { useEffect, useState } from 'react';
import type {
  CatalogState,
  ChatModelOption,
  ProviderUsageLimit,
} from '@animaos/sdk';
import { connectionLabel, providerName } from '../lib/model-catalog';
import { useMenuButton } from '../hooks/useMenuButton';
import { ComposerMenu } from './ComposerMenu';
import { MODEL_SUGGESTIONS } from '../lib/daemon-api';
import { PhosphorIcon } from './PhosphorIcon';

/** Plan or Do for what the owner sends next. */
export interface ComposerModeState {
  plan: boolean;
  /** Plan needs the plan tool, which comes with editing files. */
  canPlan: boolean;
  onChange(plan: boolean): void;
}

/** The model the companion thinks with, and a way to change it. */
export interface ComposerModelState {
  provider: string;
  current: string;
  busy?: boolean;
  choices?: readonly string[];
  catalog?: readonly ChatModelOption[];
  connection?: CatalogState | null;
  limits?: readonly ProviderUsageLimit[];
  refresh?(): void;
  onInherit?(): void;
  moreLabel?: string;
  error?: string | null;
  onPick(model: string, provider?: string): void;
  /** Every other model lives in Settings. */
  onMore?(): void;
  /** How hard the chosen model thinks, when it offers a choice. */
  efforts?: readonly string[];
  /** null: the model's own default. */
  effort?: string | null;
  onEffort?(effort: string | null): void;
}

function ModelGroup({
  model,
  provider,
  choices,
  close,
}: {
  model: ComposerModelState;
  provider: string;
  choices: readonly ChatModelOption[];
  close: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const primary = provider === model.provider;
  const ids = [
    ...new Set([
      ...(primary ? [model.current] : []),
      ...choices.map((choice) => choice.model),
    ]),
  ].filter(Boolean);
  const label = providerName(provider);
  const suggested = choices.some((choice) => choice.source === 'suggested');
  const state = primary
    ? model.connection
    : choices[0]?.source === 'discovered'
      ? 'ready'
      : null;
  const status = state ? connectionLabel(provider, state) : '';
  const limit = primary ? 4 : 2;
  const visible = expanded ? ids : ids.slice(0, limit);
  return (
    <>
      <span className="composer-menu-label">
        {[label, status, suggested && 'Suggestions']
          .filter(Boolean)
          .join(' · ')}
      </span>
      {visible.map((name) => {
        const current = primary && name === model.current;
        return (
          <button
            key={name}
            type="button"
            role="menuitemradio"
            aria-label={primary ? name : label + ' · ' + name}
            aria-checked={current}
            disabled={model.busy}
            className="composer-menu-item composer-menu-item--model"
            title={name}
            onClick={() => {
              close();
              if (current) return;
              if (primary) model.onPick(name);
              else model.onPick(name, provider);
            }}
          >
            <span>
              <strong>{name}</strong>
            </span>
            {current && <PhosphorIcon name="check" />}
          </button>
        );
      })}
      {ids.length > limit && (
        <button
          type="button"
          role="menuitem"
          className="composer-menu-item composer-menu-more"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? 'Show fewer'
            : 'Show ' + (ids.length - limit) + ' more from ' + label}
        </button>
      )}
    </>
  );
}

function modelGroups(model: ComposerModelState) {
  const groups = new Map<string, ChatModelOption[]>([[model.provider, []]]);
  const choices =
    model.catalog ??
    (model.choices ?? MODEL_SUGGESTIONS[model.provider] ?? []).map((name) => ({
      provider: model.provider,
      model: name,
      reasoningEfforts: [],
    }));
  for (const choice of choices) {
    const group = groups.get(choice.provider);
    if (group) group.push(choice);
    else groups.set(choice.provider, [choice]);
  }
  return [...groups];
}

const EFFORT_LABELS: Record<string, string> = {
  none: 'Off',
  minimal: 'Min',
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};

/**
 * The chip in the composer's controls row: "Do · model" or "Plan · model".
 * It opens a small menu to choose how the companion works (Do it, or Plan
 * first and wait for a go) and which model it uses.
 */
export function ComposerMode({
  mode,
  model,
}: {
  mode?: ComposerModeState;
  model?: ComposerModelState;
}) {
  const { open, close, triggerProps, menuProps } = useMenuButton();

  const refresh = model?.refresh;
  useEffect(() => {
    if (open) refresh?.();
  }, [open, refresh]);

  if (!mode && !model) return null;

  const planning = mode?.plan === true && mode.canPlan;

  return (
    <div className="composer-mode">
      <button
        {...triggerProps}
        type="button"
        className="composer-chip"
        data-plan={planning || undefined}
        aria-label={`${mode ? (planning ? 'Plan' : 'Do') : 'Model'}, ${model ? model.current || model.provider : 'mode'}. Change how it works`}
      >
        {mode && <PhosphorIcon name={planning ? 'list' : 'bolt'} />}
        {mode && <span>{planning ? 'Plan' : 'Do'}</span>}
        {mode && model && <i aria-hidden>·</i>}
        {model && (
          <span className="composer-chip-model">
            {model.current || model.provider}
          </span>
        )}
        <PhosphorIcon name="down" />
      </button>
      {open && (
        <ComposerMenu menu={menuProps}>
          {mode && (
            <div role="group" aria-label="How it works">
              <span className="composer-menu-label">How it works</span>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={!planning}
                className="composer-menu-item"
                onClick={() => {
                  mode.onChange(false);
                  close();
                }}
              >
                <PhosphorIcon name="bolt" />
                <span>
                  <strong>Do</strong>
                  <small>Gets on with it</small>
                </span>
                {!planning && <PhosphorIcon name="check" />}
              </button>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={planning}
                aria-disabled={!mode.canPlan || undefined}
                disabled={!mode.canPlan}
                className="composer-menu-item"
                onClick={() => {
                  mode.onChange(true);
                  close();
                }}
              >
                <PhosphorIcon name="list" />
                <span>
                  <strong>Plan</strong>
                  <small>
                    {mode.canPlan
                      ? 'Shows the steps, waits for your go'
                      : 'Needs permission to propose plans'}
                  </small>
                </span>
                {planning && <PhosphorIcon name="check" />}
              </button>
            </div>
          )}
          {model && (
            <div role="group" aria-label="Model">
              {model.onInherit && (
                <button
                  type="button"
                  role="menuitem"
                  className="composer-menu-item composer-menu-more"
                  disabled={model.busy}
                  onClick={() => {
                    close();
                    model.onInherit?.();
                  }}
                >
                  Use agent default
                </button>
              )}
              {modelGroups(model).map(([provider, choices]) => (
                <ModelGroup
                  key={provider}
                  model={model}
                  provider={provider}
                  choices={choices}
                  close={close}
                />
              ))}
              {model.onEffort && model.efforts && model.efforts.length > 0 && (
                <div
                  className="composer-thinking"
                  role="radiogroup"
                  aria-label="Thinking"
                >
                  <span>Thinking</span>
                  {[null, ...model.efforts].map((effort) => (
                    <button
                      key={effort ?? 'default'}
                      type="button"
                      role="radio"
                      aria-checked={(model.effort ?? null) === effort}
                      disabled={model.busy}
                      onClick={() => {
                        if ((model.effort ?? null) !== effort)
                          model.onEffort?.(effort);
                      }}
                    >
                      {effort === null
                        ? 'Auto'
                        : (EFFORT_LABELS[effort] ?? effort)}
                    </button>
                  ))}
                </div>
              )}
              {model.onMore && (
                <button
                  type="button"
                  role="menuitem"
                  className="composer-menu-item composer-menu-more"
                  onClick={() => {
                    close();
                    model.onMore?.();
                  }}
                >
                  {model.moreLabel ?? 'All models and providers…'}
                  <PhosphorIcon name="right" />
                </button>
              )}
              {model.error && (
                <p role="alert" className="composer-menu-error">
                  {model.error}
                </p>
              )}
            </div>
          )}
        </ComposerMenu>
      )}
    </div>
  );
}
