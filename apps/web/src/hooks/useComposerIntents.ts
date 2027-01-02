import { useMemo, useRef, useState } from 'react';

import { useAppearancePreferences } from '../lib/appearance-preferences';
import { localTimeZone } from '../lib/automations';
import { readIntent, type ComposerIntent } from '../lib/composer-intents';
import { useLatest } from './useLatest';
import { useResetOnChange } from './useResetOnChange';

type Undo = () => Promise<void>;

interface Note {
  text: string;
  undo?: Undo;
}

function problem(caught: unknown): string {
  return caught instanceof Error && caught.message
    ? caught.message
    : 'Your companion could not be reached.';
}

export function useComposerIntents({
  draft,
  chatKey,
  enabled,
  apply,
}: {
  draft: string;
  chatKey: string;
  enabled: boolean;
  apply?: (intent: ComposerIntent) => Promise<Undo | null>;
}) {
  const [look] = useAppearancePreferences();
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const chat = useLatest(chatKey);
  const working = useRef(false);
  useResetOnChange([chatKey], () => setNote(null));

  const read = () =>
    readIntent(draft, { look, nowMs: Date.now(), timeZone: localTimeZone() });
  const intent = useMemo(
    () => (enabled && apply ? read() : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft, look, enabled, apply === undefined],
  );

  const attempt = async (work: () => Promise<Note | null>) => {
    if (working.current) return false;
    working.current = true;
    setBusy(true);
    let done = true;
    try {
      const next = await work();
      if (chat.current === chatKey) setNote(next);
    } catch (caught) {
      done = false;
      if (chat.current === chatKey)
        setNote({ text: `Not changed. ${problem(caught)}` });
    }
    working.current = false;
    setBusy(false);
    return done;
  };

  return {
    intent,
    note,
    busy,
    dismissNote: () => setNote(null),
    run: (shown: ComposerIntent) =>
      attempt(async () => {
        // Why: "in 20 minutes" counts from now, not from when it was typed.
        const current = read();
        const chosen = current?.kind === shown.kind ? current : shown;
        const undo = await apply?.(chosen);
        return chosen.done
          ? { text: chosen.done, ...(undo ? { undo } : {}) }
          : null;
      }),
    undo: () => {
      const undo = note?.undo;
      if (!undo) return Promise.resolve(false);
      return attempt(async () => {
        await undo();
        return { text: 'Undone.' };
      });
    },
  };
}
