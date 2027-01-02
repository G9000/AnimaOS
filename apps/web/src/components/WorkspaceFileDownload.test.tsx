import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FileDownloadButton } from './WorkspaceFileDownload';

const createUrl = vi.fn(() => 'blob:report');
const revokeUrl = vi.fn();
const saved = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('URL', {
    createObjectURL: createUrl,
    revokeObjectURL: revokeUrl,
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved(this.download);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function pendingFile() {
  let finish!: (file: Blob) => void;
  const file = new Promise<Blob>((resolve) => {
    finish = resolve;
  });
  const fetchFile = vi.fn((signal: AbortSignal) => {
    void signal;
    return file;
  });
  return { fetchFile, finish: () => act(async () => finish(new Blob(['x']))) };
}

it('saves the file under its own name and releases it afterwards', async () => {
  const { fetchFile, finish } = pendingFile();
  render(<FileDownloadButton path="out/report.pdf" fetchFile={fetchFile} />);
  fireEvent.click(screen.getByRole('button', { name: 'Download file' }));
  expect(screen.getByRole('button')).toBeDisabled();
  await finish();
  expect(saved).toHaveBeenCalledExactlyOnceWith('report.pdf');
  expect(screen.getByRole('button')).toBeEnabled();
  act(() => vi.runAllTimers());
  expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:report');
});

it('stops the download and saves nothing when its page closes', async () => {
  const { fetchFile, finish } = pendingFile();
  const view = render(
    <FileDownloadButton path="report.pdf" fetchFile={fetchFile} />,
  );
  fireEvent.click(screen.getByRole('button'));
  view.unmount();
  expect(fetchFile.mock.calls[0][0].aborted).toBe(true);
  await finish();
  expect(createUrl).not.toHaveBeenCalled();
});

it('drops the old download when it becomes a different file', async () => {
  const { fetchFile, finish } = pendingFile();
  const view = render(
    <FileDownloadButton path="old.pdf" fetchFile={fetchFile} />,
  );
  fireEvent.click(screen.getByRole('button'));
  view.rerender(<FileDownloadButton path="new.pdf" fetchFile={fetchFile} />);
  expect(screen.getByRole('button')).toBeEnabled();
  await finish();
  expect(saved).not.toHaveBeenCalled();
});

it('shows why a download failed and allows another try', async () => {
  const fetchFile = vi
    .fn<(signal: AbortSignal) => Promise<Blob>>()
    .mockRejectedValueOnce(new Error('File is gone'))
    .mockResolvedValueOnce(new Blob(['x']));
  render(<FileDownloadButton path="report.pdf" fetchFile={fetchFile} />);
  await act(async () => fireEvent.click(screen.getByRole('button')));
  expect(screen.getByRole('alert')).toHaveTextContent('File is gone');
  await act(async () => fireEvent.click(screen.getByRole('button')));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(saved).toHaveBeenCalledOnce();
});
