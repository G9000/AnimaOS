import { useState } from 'react';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu';
import type { MemoryExportFormat } from '@animaos/sdk';

import { PhosphorIcon } from '../PhosphorIcon';
import { COMPANION_UNREACHABLE } from '../../lib/approvals';
import { daemon } from '../../lib/daemon-api';
import { DaemonHttpError } from '@animaos/sdk';

const CHOICES: readonly {
  format: MemoryExportFormat;
  all: boolean;
  label: string;
}[] = [
  { format: 'json', all: false, label: 'JSON, this agent' },
  { format: 'md', all: false, label: 'Markdown, this agent' },
  { format: 'json', all: true, label: 'JSON, all agents' },
  { format: 'md', all: true, label: 'Markdown, all agents' },
];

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

/** Export menu: JSON or Markdown, for this agent or all agents. The file is
 *  fetched through the SDK as a blob and saved from the browser. */
export function ExportMenu({ agentId }: { agentId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (format: MemoryExportFormat, all: boolean) => {
    if (busy) return;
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
    <div className="memory-export">
      <Menu pendingAnnouncement="Exporting memories">
        <MenuTrigger className="memory-action" disabled={busy} title="Export">
          <PhosphorIcon name="download" />
          <span>{busy ? 'Exporting…' : 'Export'}</span>
        </MenuTrigger>
        <MenuContent
          className="memory-export-menu"
          align="end"
          sideOffset={4}
          collisionPadding={12}
        >
          {CHOICES.map((choice) => (
            <MenuItem
              key={choice.label}
              value={choice.label}
              data-agent-confirm={`Download memories as ${choice.label}`}
              onSelect={() => choose(choice.format, choice.all)}
            >
              {choice.label}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      {error && (
        <p className="memory-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
