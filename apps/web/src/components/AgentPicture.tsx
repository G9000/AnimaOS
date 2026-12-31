import { useRef, useState } from 'react';
import { daemon } from '../lib/daemon-api';
import type { AgentDetail } from '../lib/types';
import { refreshAgentAvatar } from '../hooks/useAgentPicture';
import {
  readAgentOrbStyle,
  saveAgentOrbStyle,
} from '../lib/orb-style-preferences';
import { AgentAvatar } from './AgentAvatar';
import { SettingsLine } from './settings/SettingsKit';

/** The agent's picture: choose one, or go back to its character. */
export function AgentPicture({
  agent,
  disabled,
}: {
  agent: AgentDetail;
  disabled: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const change = async (file: File | null) => {
    setError(null);
    setNotice('');
    if (
      file &&
      (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
        file.size > 5 * 1024 * 1024)
    ) {
      setError('Choose a PNG, JPEG, or WebP image up to 5 MB.');
      return;
    }
    setBusy(true);
    try {
      if (file) {
        await daemon.setAgentAvatar(agent.id, file);
        // A new picture shows at once, with its eyes in their usual place.
        saveAgentOrbStyle(agent.id, {
          ...readAgentOrbStyle(agent.id),
          body: 'picture',
          eyes: undefined,
        });
      } else await daemon.removeAgentAvatar(agent.id);
      refreshAgentAvatar(agent.id);
      setNotice(file ? 'Picture saved.' : 'Picture removed.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsLine
      label="Picture"
      description={
        error ? (
          <span role="alert" className="settings-late">
            {error}
          </span>
        ) : (
          <span role="status">
            {busy ? 'Saving…' : notice || 'PNG, JPEG or WebP, up to 5 MB'}
          </span>
        )
      }
    >
      <span className="sk-actions">
        <AgentAvatar id={agent.id} name={agent.name} size={36} />
        <button
          type="button"
          className="ui-button"
          disabled={disabled || busy}
          onClick={() => inputRef.current?.click()}
        >
          Use a photo
        </button>
        <button
          type="button"
          className="ui-button is-quiet"
          disabled={disabled || busy}
          onClick={() => void change(null)}
        >
          Remove
        </button>
        <input
          ref={inputRef}
          aria-label="Agent picture file"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          disabled={disabled || busy}
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void change(file);
          }}
        />
      </span>
    </SettingsLine>
  );
}
