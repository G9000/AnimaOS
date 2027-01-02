import { useMemo, useState } from 'react';
import type { OutcomeDefinition } from '@animaos/sdk';
import { useResetOnChange } from '../../hooks/useResetOnChange';
import { OutcomeControls } from './OutcomeControls';
import {
  EMPTY_OUTCOME_DRAFT,
  outcomeDefinitionFromDraft,
  suggestOutcome,
  type OutcomeDraft,
} from './outcomeDraft';

interface Options {
  scope: string;
  text: string;
  advanced: boolean;
  eligible: boolean;
  disabled: boolean;
  recovered?: OutcomeDefinition;
}

type Choice = {
  mode: 'suggested' | 'recovered' | 'manual';
  value: OutcomeDraft;
};

export function useOutcomeChecks({
  scope,
  text,
  advanced,
  eligible,
  disabled,
  recovered,
}: Options) {
  const [choice, setChoice] = useState<Choice | 'dismissed' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reset = () => {
    setChoice(null);
    setError(null);
  };
  useResetOnChange([scope, eligible, recovered], reset);
  useResetOnChange([text], () => {
    // A manual check can be configured before typing. Suggestions belong to a specific input.
    setChoice((previous) =>
      advanced &&
      text &&
      previous &&
      previous !== 'dismissed' &&
      previous.mode === 'manual'
        ? previous
        : null,
    );
    setError(null);
  });
  useResetOnChange([advanced], () => {
    setChoice((previous) =>
      previous && previous !== 'dismissed' && previous.mode === 'manual'
        ? null
        : previous,
    );
    setError(null);
  });

  const proposed = useMemo(
    () => (eligible && !recovered ? suggestOutcome(text) : null),
    [eligible, recovered, text],
  );
  const initial: Choice | null = recovered
    ? {
        mode: 'recovered',
        value: {
          enabled: true,
          criteria: recovered.criteria,
          maxCorrections: recovered.maxCorrections ?? 2,
          ownerRequired: recovered.acceptance === 'owner_required',
        },
      }
    : proposed
      ? { mode: 'suggested', value: proposed }
      : null;
  const shown =
    !eligible || choice === 'dismissed' ? null : (choice ?? initial);
  const enabled = Boolean(shown?.value.enabled);
  const addManual =
    advanced && eligible && !disabled && !shown && !recovered
      ? () => setChoice({ mode: 'manual', value: EMPTY_OUTCOME_DRAFT })
      : undefined;
  const controls = (
    <>
      {shown && (
        <OutcomeControls
          key={
            shown.mode === 'manual'
              ? scope
              : JSON.stringify([scope, shown.mode, text])
          }
          mode={shown.mode}
          value={shown.value}
          disabled={disabled}
          onChange={(value) => {
            setChoice({ mode: shown.mode, value });
            setError(null);
          }}
          onDismiss={() => {
            setChoice('dismissed');
            setError(null);
          }}
        />
      )}
      {error && (
        <p role="alert" className="mb-2 text-xs text-danger">
          {error}
        </p>
      )}
    </>
  );

  function submit(send: (definition?: OutcomeDefinition | null) => void) {
    if (disabled) return;
    if (recovered && !eligible) {
      setError(
        'Remove the other task selection before resending these checks.',
      );
      return;
    }
    if (shown && enabled) {
      const result =
        recovered && choice === null
          ? { definition: recovered }
          : outcomeDefinitionFromDraft(shown.value);
      if (result.error) {
        setError(result.error);
        return;
      }
      send(result.definition);
    } else {
      send(recovered ? null : undefined);
    }
    reset();
  }
  return { controls, enabled, submit, addManual };
}
