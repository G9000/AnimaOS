import { useCallback, useEffect, useRef, useState } from 'react';
import { useResetOnChange } from '../hooks/useResetOnChange';
import type {
  WorkspaceFileEntry,
  WorkspaceFileResponse,
  WorkspaceFilesResponse,
} from '@animaos/sdk';
import { daemon } from '../lib/daemon-api';
import { MarkdownMessage } from './MarkdownMessage';
import { PhosphorIcon, type PhosphorIconName } from './PhosphorIcon';
import {
  SettingsCard,
  SettingsEmpty,
  SettingsMore,
  SettingsSection,
} from './settings/SettingsKit';
import { OfficeContentPreview } from './documents/OfficeContentPreview';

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

/** The newest files a closed list shows. */
const RECENT = 5;

/** The workspace folder's files: the newest few, or all of them with a
 *  search. A file opens in place, read only. */
export function WorkspaceFiles({
  online,
  onUse,
}: {
  online: boolean;
  /** Puts the file into the message being written. */
  onUse?: (file: WorkspaceFileEntry) => Promise<void> | void;
}) {
  const [all, setAll] = useState(false);
  const [using, setUsing] = useState<string | null>(null);
  const [useError, setUseError] = useState<string | null>(null);
  const [listing, setListing] = useState<WorkspaceFilesResponse | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<WorkspaceFileResponse | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const request = useRef(0);
  const downloadGeneration = useRef(0);
  const downloadController = useRef<AbortController | null>(null);
  const downloadUrls = useRef(new Map<string, number>());
  const selectedSupportsDownload = Boolean(
    selected && /\.(?:txt|md|csv|docx|xlsx|pptx|pdf)$/i.test(selected),
  );

  useResetOnChange([online, refresh], () => {
    setDownloading(false);
    setDownloadError(null);
    setSelected(null);
    setPreview(null);
    setPreviewError(null);
    setReading(false);
    setLoading(online);
    if (online) setListError(null);
  });
  const invalidateRequests = useCallback(() => {
    request.current++;
    downloadGeneration.current++;
    downloadController.current?.abort();
    downloadController.current = null;
  }, []);
  useEffect(() => {
    let active = true;
    const ownedUrls = downloadUrls.current;
    const clearUrls = () => {
      for (const [url, timer] of ownedUrls) {
        window.clearTimeout(timer);
        URL.revokeObjectURL(url);
      }
      ownedUrls.clear();
    };
    invalidateRequests();
    clearUrls();
    if (online) {
      daemon
        .listWorkspaceFiles()
        .then((result) => {
          if (active) setListing(result);
        })
        .catch((error) => {
          if (active) setListError(message(error));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }
    return () => {
      active = false;
      invalidateRequests();
      clearUrls();
    };
  }, [online, refresh, invalidateRequests]);

  const read = async (path: string) => {
    if (!online) return;
    downloadGeneration.current++;
    downloadController.current?.abort();
    downloadController.current = null;
    setDownloading(false);
    setDownloadError(null);
    const id = ++request.current;
    setSelected(path);
    setPreview(null);
    setPreviewError(null);
    setReading(true);
    try {
      const result = await daemon.readWorkspaceFile(path);
      if (id === request.current) setPreview(result);
    } catch (error) {
      if (id === request.current) setPreviewError(message(error));
    } finally {
      if (id === request.current) setReading(false);
    }
  };
  const download = async () => {
    if (
      !online ||
      !selected ||
      !selectedSupportsDownload ||
      downloading ||
      downloadController.current
    ) {
      return;
    }
    const path = selected;
    const controller = new AbortController();
    const generation = ++downloadGeneration.current;
    downloadController.current = controller;
    setDownloading(true);
    setDownloadError(null);
    const active = () =>
      downloadGeneration.current === generation && !controller.signal.aborted;
    try {
      const blob = await daemon.downloadWorkspaceFile(path, controller.signal);
      if (!active()) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = path.split('/').at(-1) || 'workspace-file';
      const timer = window.setTimeout(() => {
        URL.revokeObjectURL(url);
        downloadUrls.current.delete(url);
      }, 0);
      downloadUrls.current.set(url, timer);
      link.click();
    } catch (error) {
      if (active()) setDownloadError(message(error));
    } finally {
      if (downloadController.current === controller) {
        downloadController.current = null;
        if (active()) setDownloading(false);
      }
    }
  };
  const needle = query.trim().toLowerCase();
  const found = [...(listing?.files ?? [])]
    .filter((file) => file.path.toLowerCase().includes(needle))
    .sort(
      (left, right) => (right.modifiedAtMs ?? 0) - (left.modifiedAtMs ?? 0),
    );
  const files = all ? found : found.slice(0, RECENT);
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
      action={
        <>
          {(all || listError) && (
            <button
              type="button"
              className="ui-button is-quiet"
              disabled={!online || loading}
              onClick={() => setRefresh((value) => value + 1)}
            >
              Refresh files
            </button>
          )}
          {(listing?.files.length ?? 0) > RECENT && (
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
                    if (open && selected !== file.path) void read(file.path);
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
                              onClick={() => void read(file.path)}
                            >
                              Retry preview
                            </button>
                          </div>
                        </>
                      )}
                      {preview && (
                        <>
                          {preview.previewKind === 'office_content' ? (
                            <OfficeContentPreview
                              key={`${selected}:${preview.sha256 ?? ''}`}
                              path={selected}
                              file={preview}
                            />
                          ) : preview.previewKind === 'document' ? (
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
                          {preview.truncated &&
                            preview.previewKind !== 'office_content' && (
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
                            disabled={downloading}
                            onClick={() => void download()}
                          >
                            {downloading
                              ? 'Downloading…'
                              : downloadError
                                ? 'Retry download'
                                : 'Download'}
                          </button>
                        )}
                      </div>
                      {(downloadError || useError) && (
                        <p role="alert" className="inline-error">
                          {downloadError ?? useError}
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
