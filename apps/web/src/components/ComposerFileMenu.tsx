import { useEffect, useRef } from 'react';
import type { WorkspaceFileEntry } from '@animaos/sdk';
import { revealInvisible } from '../lib/skills';
import { PhosphorIcon } from './PhosphorIcon';

/** Workspace files for `@`; the input keeps focus and moves through them. */
export function ComposerFileMenu({
  id,
  files,
  activePath,
  status,
  onPick,
}: {
  id: string;
  files: readonly WorkspaceFileEntry[];
  activePath: string | null;
  /** Shown instead of files: loading, none, or why they could not load. */
  status: string | null;
  onPick(file: WorkspaceFileEntry): void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    // jsdom has no scrollIntoView.
    list.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activePath]);

  return (
    <div className="slash-menu">
      {status && (
        <p className="slash-menu-status" role="status">
          {status}
        </p>
      )}
      <ul
        ref={list}
        id={id}
        role="listbox"
        aria-label="Workspace files"
        hidden={status !== null}
      >
        {files.map((file, index) => {
          const name = revealInvisible(file.name).text;
          const folder = revealInvisible(
            file.path.slice(0, -file.name.length).replace(/[\\/]$/, ''),
          ).text;
          return (
            <li
              key={file.path}
              id={`${id}-${index}`}
              role="option"
              aria-selected={file.path === activePath}
              className="slash-menu-option slash-menu-action"
              onMouseDown={(event) => {
                event.preventDefault();
                onPick(file);
              }}
            >
              <PhosphorIcon name="doc" />
              <span className="slash-menu-label">{name}</span>
              <span className="slash-menu-description">{folder}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
