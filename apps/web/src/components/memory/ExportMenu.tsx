import { useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import type { MemoryExportFormat } from '@animaos/sdk';

import {
  SettingsChoice,
  SettingsLine,
  SettingsMore,
} from '../settings/SettingsKit';
import { COMPANION_UNREACHABLE } from '../../lib/approvals';
import { daemon } from '../../lib/daemon-api';
import { DaemonHttpError } from '@animaos/sdk';

/** The download's name, as the daemon names it: the agent id kept to safe
 *  characters, and today's date. */
export function exportFilename(
  agentId: string | null,
  format: MemoryExportFormat,
  now: Date = new Date(),
): string {
  const agent =
    agentId === null
      ? 'all'
      : agentId.slice(0, 64).replace(/[^A-Za-z0-9._-]/g, '_') || 'agent';
  return `animaos-memory-${agent}-${now.toISOString().slice(0, 10)}.${format}`;
}

/** Saves memories to a file, for this agent or all, as Markdown or JSON. The
 *  file is fetched through the SDK as a blob and saved from the browser. */
export function MemoryCopy({ agentId }: { agentId: string }) {
  const [whose, setWhose] = useState<'this' | 'all'>('this');
  const [format, setFormat] = useState<MemoryExportFormat>('md');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const saveFile = async () => {
    if (busy) return;
    const all = whose === 'all';
    setBusy(true);
    setError(null);
    let url: string | undefined;
    try {
      const blob = await daemon.exportMemories(
        all ? { format } : { format, agentId },
      );
      url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = exportFilename(all ? null : agentId, format);
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (cause) {
      setError(
        cause instanceof DaemonHttpError
          ? cause.message
          : COMPANION_UNREACHABLE,
      );
    } finally {
      setBusy(false);
      if (url) {
        const revoke = url;
        window.setTimeout(() => URL.revokeObjectURL(revoke), 1000);
      }
    }
  };

  return (
    <SettingsMore
      title="Keep a copy"
      value={format === 'md' ? 'Markdown' : 'JSON'}
      part="copy"
      eager
    >
      <SettingsLine label="Whose memories">
        <SettingsChoice
          label="Whose memories"
          options={[
            { value: 'this', label: 'This agent' },
            { value: 'all', label: 'All agents' },
          ]}
          value={whose}
          onChange={setWhose}
        />
      </SettingsLine>
      <SettingsLine label="File">
        <SettingsChoice
          label="File"
          options={[
            { value: 'md', label: 'Easy to read' },
            { value: 'json', label: 'For other apps' },
          ]}
          value={format}
          onChange={setFormat}
        />
      </SettingsLine>
      <div className="sk-actions">
        <Button
          type="button"
          className="ui-button"
          disabled={busy}
          data-agent-confirm="Download memories to a file"
          onClick={() => void saveFile()}
        >
          {busy ? 'Saving…' : 'Save file'}
        </Button>
      </div>
      {error && (
        <p className="settings-late" role="alert">
          {error}
        </p>
      )}
    </SettingsMore>
  );
}
