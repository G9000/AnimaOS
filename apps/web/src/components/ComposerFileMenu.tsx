import type { WorkspaceFileEntry } from '@animaos/sdk';
import { revealNearest } from '../lib/element-refs';
import { revealInvisible } from '../lib/skills';
import { PhosphorIcon } from './PhosphorIcon';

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
  status: string | null;
  onPick(file: WorkspaceFileEntry): void;
}) {
  return (
    <div className="slash-menu">
      {status && (
        <p className="slash-menu-status" role="status">
          {status}
        </p>
      )}
      <ul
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
              ref={file.path === activePath ? revealNearest : undefined}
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
