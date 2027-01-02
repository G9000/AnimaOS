import { useCallback } from 'react';
import {
  DaemonHttpError,
  type AgentFileManifestEntry,
  type AgentFilesPreview,
} from '@animaos/sdk';
import { daemon } from '../lib/daemon-api';
import { useResource } from '../hooks/useResource';
import { PhosphorIcon } from './PhosphorIcon';
import {
  SettingsCard,
  SettingsEmpty,
  SettingsLine,
} from './settings/SettingsKit';

type PreviewLoader = (
  id: string,
  options: { signal?: AbortSignal },
) => Promise<AgentFilesPreview>;

const PROJECT_SOURCE_LABELS = {
  anima: 'Anima',
  agents: 'AGENTS.md',
  claude: 'CLAUDE.md',
  cursor: 'Cursor rules',
};

const IDENTITY_LABELS: Record<AgentFilesPreview['identitySource'], string> = {
  legacy: 'Saved in settings (no SOUL.md file)',
  workspace_soul: 'SOUL.md in the workspace',
  profile_soul: 'This agent’s own SOUL.md',
};

const STATE_LABELS: Record<AgentFileManifestEntry['state'], string> = {
  loaded: 'Used',
  truncated: 'Used, cut short',
  shadowed: 'Not used: a higher-priority source was selected',
  duplicate: 'Not used: same as another file',
  empty: 'Not used: empty',
  missing: 'Not found',
  unreadable: 'Not used: could not be read',
  invalid_utf8: 'Not used: not UTF-8 text',
  linked: 'Not used: a link, not a file',
  non_regular: 'Not used: not a regular file',
  oversized: 'Not used: too large',
  blocked: 'Blocked: suspicious instructions',
  budget_excluded: 'Not used: over the size budget',
  timed_out: 'Not used: took too long to read',
  cancelled: 'Not used: reading was cancelled',
};

const used = (entry: AgentFileManifestEntry) =>
  entry.state === 'loaded' || entry.state === 'truncated';

export function AgentFilesPanel({
  agentId,
  loadPreview = daemon.agentFilesPreview,
}: {
  agentId: string;
  loadPreview?: PreviewLoader;
}) {
  const load = useCallback(
    (signal: AbortSignal) => loadPreview(agentId, { signal }),
    [agentId, loadPreview],
  );
  const { data: preview, error, loading, refresh } = useResource(load);
  const failed = !loading && error !== undefined;
  const unavailable = error instanceof DaemonHttpError && error.status === 404;
  return (
    <div className="agent-files">
      <p className="sk-note">
        Change them in your folder. New replies follow the current files; a
        reply in progress keeps the ones it started with.
      </p>
      {loading && (
        <SettingsCard>
          <p role="status" className="sk-empty">
            Loading project rules…
          </p>
        </SettingsCard>
      )}
      {failed && unavailable && (
        <SettingsCard>
          <p role="status" className="sk-empty">
            The rules preview is unavailable for this agent.
          </p>
        </SettingsCard>
      )}
      {failed && !unavailable && (
        <div role="alert" className="agent-files-error">
          <p>Could not load the rules preview.</p>
          <button type="button" className="ui-button" onClick={refresh}>
            <PhosphorIcon name="again" />
            Retry preview
          </button>
        </div>
      )}
      {!loading && !failed && preview && (
        <>
          <PreviewDetails preview={preview} />
          <div className="sk-actions">
            <button type="button" className="ui-button" onClick={refresh}>
              Refresh
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function PreviewDetails({ preview }: { preview: AgentFilesPreview }) {
  if (preview.availability !== 'available') {
    return (
      <SettingsCard>
        <p role="status" className="sk-empty">
          {preview.availability === 'unavailable_workspace'
            ? 'Configure a workspace to preview project rules.'
            : 'Agent settings changed during the preview. Refresh to try again.'}
        </p>
      </SettingsCard>
    );
  }
  const found = preview.entries.filter((entry) => entry.state !== 'missing');
  return (
    <>
      <ul className="sk-lines" aria-label="Files found">
        {found.length === 0 ? (
          <li>
            <SettingsEmpty>No rule files found in the workspace.</SettingsEmpty>
          </li>
        ) : (
          found.map((entry, index) => (
            <SettingsLine
              as="li"
              key={`${entry.relativePath}-${index}`}
              label={
                <code className="agent-file-path">{entry.relativePath}</code>
              }
              description={
                used(entry)
                  ? `${entry.admittedCharCount.toLocaleString()} characters`
                  : undefined
              }
            >
              <span
                className={
                  entry.state === 'blocked' ? 'settings-late' : undefined
                }
              >
                {STATE_LABELS[entry.state] ?? entry.state}
              </span>
            </SettingsLine>
          ))
        )}
      </ul>
      <SettingsLine label="Project rules come from">
        <span>
          {preview.projectSourceKind
            ? PROJECT_SOURCE_LABELS[preview.projectSourceKind]
            : 'None found'}
        </span>
      </SettingsLine>
      <SettingsLine label="Its own words are">
        <span>{IDENTITY_LABELS[preview.identitySource]}</span>
      </SettingsLine>
      <SettingsLine label="Added to every reply">
        <span>About {preview.estimatedTokens.toLocaleString()} tokens</span>
      </SettingsLine>
      <details className="sk-disclosure agent-files-technical">
        <summary>Technical details</summary>
        <div className="agent-files-technical-body">
          <p>
            Current preview · Captured{' '}
            {new Date(preview.capturedAtMs).toLocaleString()}
          </p>
          <p className="agent-files-mono">
            Snapshot digest: {preview.snapshotDigest}
          </p>
          {preview.entries.map((entry, index) => (
            <div key={`${entry.relativePath}-${index}`}>
              <p className="agent-files-mono">{entry.relativePath}</p>
              <p>
                {entry.state} · {entry.rawByteCount} bytes ·{' '}
                {entry.admittedCharCount} admitted characters
                {entry.truncated ? ' · truncated' : ''}
              </p>
              {entry.digest && (
                <p className="agent-files-mono">Digest: {entry.digest}</p>
              )}
              {entry.reasonCode && <p>Reason: {entry.reasonCode}</p>}
              {entry.threatIds.length > 0 && (
                <p>Threat IDs: {entry.threatIds.join(', ')}</p>
              )}
            </div>
          ))}
        </div>
      </details>
    </>
  );
}
