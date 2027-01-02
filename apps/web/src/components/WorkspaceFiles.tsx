import { useMemo, useState } from 'react';
import type { WorkspaceFileEntry } from '@animaos/sdk';
import { useFileDownload } from '../hooks/useFileDownload';
import { useResetOnChange } from '../hooks/useResetOnChange';
import { useResource } from '../hooks/useResource';
import { daemon } from '../lib/daemon-api';
import { MarkdownMessage } from './MarkdownMessage';
import { PhosphorIcon, type PhosphorIconName } from './PhosphorIcon';
import {
  SettingsCard,
  SettingsEmpty,
  SettingsMore,
  SettingsSection,
} from './settings/SettingsKit';

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
function sizeLabel(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileIcon(name: string): PhosphorIconName {
  if (/\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(name)) return 'image';
  if (/\.(wav|mp3|m4a|flac|ogg)$/i.test(name)) return 'speaker';
  if (/\.(csv|tsv|xlsx?)$/i.test(name)) return 'chart';
  if (/\.(json|ya?ml|toml|html|css|[jt]sx?|py|rs|sh)$/i.test(name))
    return 'code';
  return 'doc';
}

const RECENT = 5;
const listFiles = () => daemon.listWorkspaceFiles();

export function WorkspaceFiles({
  online,
  onUse,
}: {
  online: boolean;
  onUse?: (file: WorkspaceFileEntry) => Promise<void> | void;
}) {
  const [all, setAll] = useState(false);
  const [using, setUsing] = useState<string | null>(null);
  const [useError, setUseError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  useResetOnChange([online], () => setSelected(null));
  const list = useResource(listFiles, { enabled: online });
  const { loading, data: listing } = list;
  const listError = loading || !list.error ? null : message(list.error);
  const readSelected = useMemo(
    () => (selected === null ? null : () => daemon.readWorkspaceFile(selected)),
    [selected],
  );
  const opened = useResource(readSelected, { enabled: online });
  const { loading: reading, data: preview } = opened;
  const previewError = opened.error ? message(opened.error) : null;
  const download = useFileDownload(selected);
  const selectedSupportsDownload = Boolean(
    selected && /\.(?:txt|md|csv|docx|xlsx|pptx|pdf)$/i.test(selected),
  );
  const needle = query.trim().toLowerCase();
  const found = [...(listing?.files ?? [])]
    .filter((file) => file.path.toLowerCase().includes(needle))
    .sort(
      (left, right) => (right.modifiedAtMs ?? 0) - (left.modifiedAtMs ?? 0),
    );
  const files = all ? found : found.slice(0, RECENT);
  const fileCount = listing?.files.length ?? 0;
  const status = !online ? (
    'Offline'
  ) : listError ? (
    <span className="settings-late">Could not load files</span>
  ) : loading || !listing ? (
    'Loading…'
  ) : (
    `${fileCount}${listing.truncated ? '+' : ''} ${fileCount === 1 && !listing.truncated ? 'file' : 'files'}`
  );
  const useFile = async (file: WorkspaceFileEntry) => {
    if (!onUse || using) return;
    setUsing(file.path);
    setUseError(null);
    try {
      await onUse(file);
    } catch (error) {
      setUseError(message(error));
    } finally {
      setUsing(null);
    }
  };

  return (
    <SettingsSection
      id="workspace-files-heading"
      title="Files"
      part="files"
      now={status}
      action={
        <>
          {(all || listError) && (
            <button
              type="button"
              className="ui-button is-quiet"
              disabled={!online || loading}
              onClick={() => {
                setSelected(null);
                void list.refresh();
              }}
            >
              Refresh files
            </button>
          )}
          {fileCount > RECENT && (
            <button
              type="button"
              className="ui-button is-quiet"
              aria-expanded={all}
              onClick={() => {
                setAll((open) => !open);
                setQuery('');
              }}
            >
              {all ? 'See fewer' : 'See all'}
            </button>
          )}
        </>
      }
    >
      {!online ? (
        <SettingsCard>
          <SettingsEmpty>Reconnect to see the files.</SettingsEmpty>
        </SettingsCard>
      ) : (
        <>
          {all && (
            <label className="files-search">
              <span className="sr-only">Search files</span>
              <PhosphorIcon name="search" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Name or path"
              />
            </label>
          )}
          {loading && !listing && <p role="status">Loading files…</p>}
          {listError && (
            <p role="alert" className="inline-error">
              {listError}
              {listing ? ' Showing the last loaded file list.' : ''}
            </p>
          )}
          {all && listing?.truncated && (
            <p>
              The file list is truncated. Search filters only the files shown
              here.
            </p>
          )}
          {listing && (
            <SettingsCard as="ul" label="Files">
              {files.map((file) => (
                <SettingsMore
                  key={file.path}
                  as="li"
                  group="workspace-files"
                  icon={<PhosphorIcon name={fileIcon(file.name)} size={16} />}
                  title={file.name}
                  description={
                    <>
                      {file.path !== file.name && `${file.path} · `}
                      {file.modifiedAtMs === null
                        ? sizeLabel(file.sizeBytes)
                        : `Changed ${new Date(file.modifiedAtMs).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`}
                    </>
                  }
                  onOpenChange={(open) => {
                    if (open) setSelected(file.path);
                  }}
                >
                  {selected === file.path && (
                    <section
                      aria-label={`Preview of ${file.name}`}
                      className="files-preview"
                    >
                      {reading && <p role="status">Loading preview…</p>}
                      {previewError && (
                        <>
                          <p role="alert" className="inline-error">
                            {previewError}
                          </p>
                          <div className="sk-actions">
                            <button
                              type="button"
                              className="ui-button"
                              onClick={() => {
                                download.cancel();
                                void opened.restart();
                              }}
                            >
                              Retry preview
                            </button>
                          </div>
                        </>
                      )}
                      {preview && (
                        <>
                          {preview.previewKind === 'document' ? (
                            <div className="files-preview-body">
                              <MarkdownMessage>
                                {preview.content}
                              </MarkdownMessage>
                            </div>
                          ) : (
                            <pre className="files-preview-body">
                              {preview.content || '(Empty file)'}
                            </pre>
                          )}
                          {preview.previewKind === 'document' && (
                            <p>
                              Open the downloaded file to see its final layout.
                            </p>
                          )}
                          {preview.truncated && (
                            <p>
                              This preview is truncated.{' '}
                              {selectedSupportsDownload
                                ? 'Download the current file to get its full contents.'
                                : 'Open the file locally to see its full contents.'}
                            </p>
                          )}
                        </>
                      )}
                      <div className="sk-actions">
                        {onUse && (
                          <button
                            type="button"
                            className="ui-button"
                            disabled={using !== null}
                            onClick={() => void useFile(file)}
                          >
                            Use in chat
                          </button>
                        )}
                        {selectedSupportsDownload && (
                          <button
                            type="button"
                            className="ui-button"
                            disabled={download.busy}
                            onClick={() =>
                              void download.start((signal) =>
                                daemon.downloadWorkspaceFile(file.path, signal),
                              )
                            }
                          >
                            {download.busy
                              ? 'Downloading…'
                              : download.error
                                ? 'Retry download'
                                : 'Download'}
                          </button>
                        )}
                      </div>
                      {(download.error || useError) && (
                        <p role="alert" className="inline-error">
                          {download.error ?? useError}
                        </p>
                      )}
                    </section>
                  )}
                </SettingsMore>
              ))}
              {!loading && !listError && !files.length && (
                <li>
                  <SettingsEmpty>
                    {listing.files.length
                      ? 'No files match your search.'
                      : 'No workspace files yet.'}
                  </SettingsEmpty>
                </li>
              )}
            </SettingsCard>
          )}
        </>
      )}
    </SettingsSection>
  );
}
