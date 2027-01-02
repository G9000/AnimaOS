import { useContext, type ReactNode } from 'react';
import { useFileDownload } from '../hooks/useFileDownload';
import { daemon } from '../lib/daemon-api';
import { ChatExportScope } from './sessions/ChatExportDownload';

// Why: only this known relative endpoint may
// use the owner's authenticated transport.
export function workspaceFileTarget(url: string | undefined): string | null {
  const match =
    url && /^\/api\/workspace\/file\/download\?path=([^&#]+)$/.exec(url);
  if (!match) return null;
  try {
    const path = decodeURIComponent(match[1].replace(/\+/g, ' '));
    if (
      new TextEncoder().encode(path).length > 1024 ||
      !/\.(?:txt|md|csv|docx|xlsx|pptx|pdf)$/i.test(path) ||
      path.includes('\\') ||
      path.includes(':') ||
      [...path].some(
        (character) =>
          character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ) ||
      path.split('/').some((part) => !part || part === '.' || part === '..')
    )
      return null;
    return path;
  } catch {
    return null;
  }
}

export function WorkspaceFileDownload({
  url,
  children,
}: {
  url: string;
  children?: ReactNode;
}) {
  const scope = useContext(ChatExportScope);
  const path = workspaceFileTarget(url);
  if (!scope || !path)
    return <span>{children ?? 'File download unavailable'}</span>;
  return (
    <FileDownloadButton
      key={JSON.stringify([url, scope.agentId, scope.sessionId])}
      path={path}
      fetchFile={(signal) => daemon.downloadWorkspaceFile(path, signal)}
    >
      {children}
    </FileDownloadButton>
  );
}

export function FileDownloadButton({
  path,
  children,
  fetchFile,
}: {
  path: string;
  children?: ReactNode;
  fetchFile: (signal: AbortSignal) => Promise<Blob>;
}) {
  const { busy, error, start } = useFileDownload(path);
  return (
    <span>
      <button
        type="button"
        className="text-accent underline underline-offset-2"
        disabled={busy}
        onClick={() => void start(fetchFile)}
      >
        {busy ? 'Preparing download…' : (children ?? 'Download file')}
      </button>
      {error && (
        <span role="alert" className="ml-2 text-danger">
          {error}
        </span>
      )}
    </span>
  );
}
