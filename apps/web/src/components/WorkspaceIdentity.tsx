import { useRef, useState } from 'react';
import {
  daemon,
  workspaceAvatarUrl,
  type DaemonWorkspaceConfig,
} from '../lib/daemon-api';
import { APPEARANCE_ACCENT_HEX } from '../lib/appearance-preferences';
import { svgToPngFile } from '../lib/svg-image';
import { useDaemonImage } from '../hooks/useDaemonImage';
import { useResetOnChange } from '../hooks/useResetOnChange';
import { pixelOrb } from './PixelArt';
import { SettingsMore } from './settings/SettingsKit';

const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const ORBS = [
  ['Pink orb', APPEARANCE_ACCENT_HEX.pink],
  ['Green orb', APPEARANCE_ACCENT_HEX.sage],
  ['Blue orb', APPEARANCE_ACCENT_HEX.lavender],
] as const;

/** The workspace's name and picture, as they head the list of agents. */
export function WorkspaceIdentity({
  workspace,
  uploadPicture,
  onRenamed,
  rename = daemon.putWorkspace,
}: {
  workspace: DaemonWorkspaceConfig;
  uploadPicture: (file: File) => Promise<void>;
  onRenamed: () => Promise<unknown>;
  rename?: typeof daemon.putWorkspace;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(workspace.companyName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const picture = useDaemonImage(
    workspace.hasAvatar ? workspaceAvatarUrl(revision) : null,
  );
  useResetOnChange([workspace.companyName], () =>
    setName(workspace.companyName),
  );
  const run = async (work: () => Promise<unknown>, done: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await work();
      setNotice(done);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };
  const save = (file: File) =>
    run(async () => {
      if (!PICTURE_TYPES.includes(file.type))
        throw new Error('Choose a PNG, JPEG, or WebP image.');
      if (file.size > MAX_PICTURE_BYTES)
        throw new Error('Choose an image no larger than 5 MB.');
      await uploadPicture(file);
      setRevision((value) => value + 1);
    }, 'Picture changed.');
  const trimmed = name.trim();
  return (
    <SettingsMore
      title="Workspace name and picture"
      description={workspace.companyName}
      part="workspace"
    >
      <form
        className="sk-inline-form"
        aria-label="Workspace name"
        onSubmit={(event) => {
          event.preventDefault();
          if (!trimmed || trimmed === workspace.companyName) return;
          const { rootPath, mission, values } = workspace;
          void run(async () => {
            await rename({ rootPath, mission, values, companyName: trimmed });
            await onRenamed();
          }, 'Name changed.');
        }}
      >
        <input
          className="field"
          aria-label="Workspace name"
          autoComplete="off"
          value={name}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
        <button
          type="submit"
          className="ui-button"
          disabled={busy || !trimmed || trimmed === workspace.companyName}
        >
          Save
        </button>
      </form>
      <div
        className="workspace-pictures"
        role="group"
        aria-label="Workspace picture"
      >
        {picture.src && (
          <img src={picture.src} alt="Current picture" width={40} height={40} />
        )}
        {ORBS.map(([label, colour]) => (
          <button
            key={label}
            type="button"
            className="workspace-picture"
            aria-label={label}
            disabled={busy}
            style={{ color: colour }}
            onClick={(event) => {
              const svg = event.currentTarget.querySelector('svg');
              if (svg)
                void svgToPngFile(svg, colour, 'workspace.png').then(save, () =>
                  setError('This browser could not draw the picture.'),
                );
            }}
          >
            {pixelOrb}
          </button>
        ))}
        <button
          type="button"
          className="ui-button"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
        >
          Use a photo
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-label="Workspace picture file"
          tabIndex={-1}
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void save(file);
          }}
        />
      </div>
      {error ? (
        <p role="alert" className="settings-late">
          {error}
        </p>
      ) : (
        notice && <p role="status">{notice}</p>
      )}
    </SettingsMore>
  );
}
