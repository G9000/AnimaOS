import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  applyDictationDictionary,
  cleanDictation,
} from '../lib/dictation-cleanup';
import { readVoiceSettings } from '../lib/voice-settings';
import { useResetOnChange } from './useResetOnChange';

interface Insertion {
  source: string;
  start: number;
  end: number;
}

interface Transcript {
  raw: string;
  cleaned: string;
  applied: boolean;
  rawEnd: number;
  cleanedEnd: number;
}

const unspaced =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}，。！？、]/u;

function joinWords(left: string, right: string) {
  if (
    !left ||
    !right ||
    /[\s([{“‘/]$/u.test(left) ||
    /^[\s.,!?;:)\]}，。！？、’”]/u.test(right)
  ) {
    return left + right;
  }
  return unspaced.test(left.slice(-1)) && unspaced.test(right[0])
    ? left + right
    : left + ' ' + right;
}

function atEnd(source: string): Insertion {
  return { source, start: source.length, end: source.length };
}

function insert({ source, start, end }: Insertion, words: string) {
  if (!words) return { value: source, caret: end };
  const before = source.slice(0, start);
  const after = source.slice(end);
  // Double-click selection can include a space. Keep the word boundary
  // without adding spaces to deliberate replacements inside a word.
  const left =
    start === end || /\s/u.test(source[start])
      ? joinWords(before, words)
      : before + words;
  // Whisper can supply the same punctuation that's already in the draft.
  if (/^[.,!?;:，。！？、]/u.test(after) && words.endsWith(after[0])) {
    return { value: left + after.slice(1), caret: left.length };
  }
  const value =
    start === end || /\s/u.test(source[end - 1])
      ? joinWords(left, after)
      : left + after;
  return { value, caret: left.length };
}

/** Preview speech separately from the stored draft. Only a completed
 * recording commits an edit, so Escape can restore the original selection. */
export function useComposerDictation(
  field: RefObject<HTMLTextAreaElement | null>,
  key: string,
  draft: string,
  setDraft: (value: string) => void,
) {
  const [selection, setSelection] = useState<Insertion | null>(null);
  const [interim, setInterim] = useState('');
  const [confirmed, setConfirmed] = useState('');
  const finalWords = useRef('');
  const [edit, setEdit] = useState<Transcript | null>(null);
  const restore = useRef<Insertion | null>(null);
  const spoken = useRef(false);
  const focused = useRef(false);
  const edited = edit?.applied ? edit.cleaned : edit?.raw;
  if (edit && edited !== draft) setEdit(null);

  useResetOnChange([key], () => {
    setSelection(null);
    setConfirmed('');
    setInterim('');
    setEdit(null);
  });
  useLayoutEffect(() => {
    focused.current = false;
    spoken.current = false;
    restore.current = null;
    finalWords.current = '';
  }, [key]);

  useLayoutEffect(() => {
    const position = restore.current;
    const input = field.current;
    if (!position || selection || !input) return;
    restore.current = null;
    if (position.source !== draft) return;
    const active = document.activeElement;
    if (
      active === document.body ||
      active?.closest('.studio-dictation-control')
    ) {
      input.focus({ preventScroll: true });
    }
    input.setSelectionRange(position.start, position.end);
  });

  function begin() {
    const input = field.current;
    const source = draft;
    finalWords.current = '';
    setConfirmed('');
    setInterim('');
    setSelection(
      input &&
        (focused.current || input.selectionEnd > 0) &&
        input.value === source
        ? { source, start: input.selectionStart, end: input.selectionEnd }
        : atEnd(source),
    );
  }

  function receive(text: string) {
    finalWords.current = joinWords(finalWords.current, text.trim());
    setConfirmed(finalWords.current);
  }

  function write(value: string, caret: number) {
    restore.current = { source: value, start: caret, end: caret };
    setDraft(value);
  }

  function commit(words: string, target: Insertion) {
    if (!words.trim()) return;
    // An external edit (for example a restored draft) always survives.
    const location = target.source === draft ? target : atEnd(draft);
    const { dictionary, autoClean } = readVoiceSettings();
    const raw = insert(location, applyDictationDictionary(words, dictionary));
    const cleaned = insert(
      location,
      applyDictationDictionary(cleanDictation(words), dictionary),
    );
    const chosen = autoClean ? cleaned : raw;
    spoken.current = true;
    write(chosen.value, chosen.caret);
    setEdit(
      raw.value === cleaned.value
        ? null
        : {
            raw: raw.value,
            rawEnd: raw.caret,
            cleaned: cleaned.value,
            cleanedEnd: cleaned.caret,
            applied: autoClean,
          },
    );
  }

  function finish(discard = false) {
    if (selection) {
      if (!discard && finalWords.current) commit(finalWords.current, selection);
      else restore.current = selection;
    }
    finalWords.current = '';
    setSelection(null);
    setConfirmed('');
    setInterim('');
  }

  function toggleCleanup() {
    if (!edit || edited !== draft || selection) return;
    if (edit.applied) write(edit.raw, edit.rawEnd);
    else write(edit.cleaned, edit.cleanedEnd);
    setEdit({ ...edit, applied: !edit.applied });
    field.current?.focus();
  }

  const target = selection?.source === draft ? selection : atEnd(draft);
  return {
    active: selection !== null,
    shownDraft: selection
      ? insert(target, joinWords(confirmed, interim)).value
      : draft,
    begin,
    receive,
    finish,
    setInterim,
    changeDraft: (value: string, caret?: number) => {
      setEdit(null);
      if (!value) spoken.current = false;
      if (caret === undefined) setDraft(value);
      else write(value, caret);
    },
    consumeSpokenInput: () => {
      const wasSpoken = spoken.current;
      spoken.current = false;
      setEdit(null);
      return wasSpoken;
    },
    onFocus: () => {
      focused.current = true;
    },
    // The attachment preview may already contain deliberate user edits.
    append: (text: string) => {
      const next = insert(atEnd(draft), text);
      spoken.current = true;
      setEdit(null);
      write(next.value, next.caret);
    },
    edit,
    toggleCleanup,
  };
}
