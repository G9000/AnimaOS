import { useCallback, useEffect, useState, type RefObject } from 'react';
import type { WorkspaceFileEntry } from '@animaos/sdk';
import { useLatest } from './useLatest';
import { useRenderScope } from './useRenderScope';
import { useResetOnChange } from './useResetOnChange';

/** What `@` in the composer reads files with. */
export interface WorkspaceFileSource {
  list(): Promise<readonly WorkspaceFileEntry[]>;
  /** Attaches a copy of the file to the message being written. */
  attach(file: WorkspaceFileEntry): Promise<void>;
}

const MAX_SHOWN = 8;

/** The `@word` the caret sits at the end of; an address like a@b is not one. */
export function mentionAt(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  return match
    ? { start: caret - match[1].length - 1, query: match[1].toLowerCase() }
    : null;
}

export function matchFiles(
  files: readonly WorkspaceFileEntry[],
  query: string,
): WorkspaceFileEntry[] {
  return files
    .filter((file) => file.path.toLowerCase().includes(query))
    .sort(
      (a, b) =>
        Number(b.name.toLowerCase().startsWith(query)) -
          Number(a.name.toLowerCase().startsWith(query)) ||
        (b.modifiedAtMs ?? 0) - (a.modifiedAtMs ?? 0),
    )
    .slice(0, MAX_SHOWN);
}

/** The `@` menu's state: files are read when the menu first opens for a
 *  mention, so the list is never older than the word being typed. */
export function useWorkspaceMentions(
  field: RefObject<HTMLTextAreaElement | null>,
  source: WorkspaceFileSource | undefined,
  draft: string,
  chatKey: string,
) {
  const [caret, setCaret] = useState(0);
  const [files, setFiles] = useState<readonly WorkspaceFileEntry[] | null>(
    null,
  );
  const [listError, setListError] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scope = useRenderScope(chatKey);
  const latest = useLatest(scope);
  useResetOnChange([chatKey], () => {
    setAdding(null);
    setError(null);
    setCaret(0);
  });
  const mention =
    source && !adding
      ? mentionAt(draft, Math.min(caret, draft.length))
      : null;
  const open = mention !== null;
  const list = source?.list;

  useResetOnChange([open, list, chatKey], () => {
    setFiles(null);
    setListError(false);
  });
  useEffect(() => {
    if (!open || !list) return;
    let current = true;
    list().then(
      (found) => {
        if (!current || latest.current !== scope) return;
        setFiles(found);
        setListError(false);
      },
      () => {
        if (current && latest.current === scope) setListError(true);
      },
    );
    return () => {
      current = false;
    };
  }, [open, list, scope, latest]);

  const syncCaret = useCallback(() => {
    const input = field.current;
    if (input)
      setCaret(
        input.selectionStart === input.selectionEnd ? input.selectionStart : 0,
      );
  }, [field]);

  const matches = mention && files ? matchFiles(files, mention.query) : [];
  const status = listError
    ? 'Workspace files could not be loaded. Press Esc to keep typing or use Send to send as text.'
    : files === null
      ? 'Looking for files…'
      : files.length === 0
        ? 'No files to add in your workspace yet.'
        : matches.length === 0
          ? 'No matching files. Enter sends this as text.'
          : null;
  return {
    mention,
    matches,
    /** Set when there is something to say instead of a list. */
    status,
    waitingForList: files === null,
    adding,
    error,
    dismissError: () => setError(null),
    syncCaret,
    setCaret,
    attach: async (file: WorkspaceFileEntry) => {
      if (!source || adding) return;
      setAdding(file.name);
      setError(null);
      try {
        await source.attach(file);
      } catch {
        if (latest.current === scope)
          setError(`${file.name} could not be added. Try again.`);
      }
      if (latest.current === scope) setAdding(null);
    },
  };
}
