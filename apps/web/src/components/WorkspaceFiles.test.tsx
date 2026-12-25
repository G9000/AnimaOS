import {
  act,
  fireEvent,
  screen,
  waitFor,
  render,
} from '@testing-library/react';
import { row, toggleRow } from '../test/render-open';
import { afterEach, expect, it, vi } from 'vitest';
import { daemon } from '../lib/daemon-api';
import { PhosphorIcon } from './PhosphorIcon';
import { WorkspaceFiles } from './WorkspaceFiles';

afterEach(() => vi.restoreAllMocks());
const files = [
  {
    path: 'notes/brief.md',
    name: 'brief.md',
    sizeBytes: 120,
    modifiedAtMs: null,
  },
  { path: 'plan.txt', name: 'plan.txt', sizeBytes: 2000, modifiedAtMs: 1000 },
];

/** Opens a file's row, which reads it. */
async function openFile(name: string) {
  await waitFor(() => row(name));
  toggleRow(name);
}

it('distinguishes file types without adding icon names to the rows', async () => {
  const samples = [
    ['Cover.PNG', 'image'],
    ['interview.wav', 'speaker'],
    ['budget.xlsx', 'chart'],
    ['app.tsx', 'code'],
    ['notes.png.txt', 'doc'],
    ['README', 'doc'],
  ] as const;
  vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
    files: samples.map(([name]) => ({
      ...files[0],
      name,
      path: `work/${name}`,
    })),
    truncated: false,
  });
  render(<WorkspaceFiles online />);
  await waitFor(() => row('Cover.PNG'));
  fireEvent.click(screen.getByRole('button', { name: 'See all' }));
  for (const [name, glyph] of samples) {
    const file = row(name);
    const icon = file.querySelector('.sk-more-icon svg');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    const reference = render(<PhosphorIcon name={glyph} />);
    expect(icon?.querySelector('image')).toHaveAttribute(
      'href',
      reference.container.querySelector('image')!.getAttribute('href'),
    );
    reference.unmount();
  }
});

it('offers a previously saved file as a download without inspecting or fetching its contents', async () => {
  const path = 'reports/copy.docx';
  vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
    files: [{ path, name: 'copy.docx', sizeBytes: 256, modifiedAtMs: null }],
    truncated: false,
  });
  const read = vi.spyOn(daemon, 'readWorkspaceFile').mockResolvedValue({
    path,
    content: 'This previously saved file is available to download.',
    truncated: false,
    previewKind: 'download',
    sha256: 'a'.repeat(64),
  });
  const download = vi
    .spyOn(daemon, 'downloadWorkspaceFile')
    .mockImplementation(() => new Promise(() => {}));
  render(<WorkspaceFiles online />);
  await openFile('copy.docx');
  expect(await screen.findByText(/previously saved file/)).toBeVisible();
  expect(read).toHaveBeenCalledTimes(1);
  expect(download).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Download' }));
  expect(download).toHaveBeenCalledWith(path, expect.any(AbortSignal));
});

it.each(['docx', 'xlsx', 'pptx', 'pdf'])(
  'shows the generated %s content preview and downloads only on request',
  async (extension) => {
    const path = `reports/finished.${extension}`;
    vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
      files: [
        {
          path,
          name: `finished.${extension}`,
          sizeBytes: 800000,
          modifiedAtMs: null,
        },
      ],
      truncated: false,
    });
    vi.spyOn(daemon, 'readWorkspaceFile').mockResolvedValue({
      path,
      content:
        '# Quarterly report\n\n| Region | Total |\n| --- | --- |\n| North | 42 |',
      truncated: false,
      previewKind: 'document',
      sha256: 'a'.repeat(64),
    });
    const download = vi
      .spyOn(daemon, 'downloadWorkspaceFile')
      .mockResolvedValue(
        new Blob(['finished file'], { type: 'application/octet-stream' }),
      );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<WorkspaceFiles online />);
    await openFile(`finished.${extension}`);
    expect(
      await screen.findByRole('heading', { name: 'Quarterly report' }),
    ).toBeVisible();
    expect(screen.getByRole('table')).toHaveTextContent('North42');
    expect(screen.getByText(/open the downloaded file.*layout/i)).toBeVisible();
    expect(download).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() =>
      expect(download).toHaveBeenCalledWith(path, expect.any(AbortSignal)),
    );
  },
);

it('keeps document preview content inert and does not load external images', async () => {
  const path = 'reports/preview.docx';
  vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
    files: [{ path, name: 'preview.docx', sizeBytes: 500, modifiedAtMs: null }],
    truncated: false,
  });
  vi.spyOn(daemon, 'readWorkspaceFile').mockResolvedValue({
    path,
    content:
      '# Preview\n\n<script>danger()</script>\n\n![tracking](https://example.invalid/pixel.png)',
    truncated: false,
    previewKind: 'document',
  });
  const view = render(<WorkspaceFiles online />);
  await openFile('preview.docx');
  expect(await screen.findByRole('heading', { name: 'Preview' })).toBeVisible();
  expect(view.container.querySelector('script')).toBeNull();
  expect(view.container.querySelector('img')).toBeNull();
  expect(screen.getByText('[Image: tracking]')).toBeVisible();
});

it('searches real paths and renders escaped, read-only truncated previews', async () => {
  const more = ['a', 'b', 'c', 'd'].map((name) => ({
    path: `${name}.txt`,
    name: `${name}.txt`,
    sizeBytes: 1,
    modifiedAtMs: 100,
  }));
  vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
    files: [...files, ...more],
    truncated: true,
  });
  const read = vi.spyOn(daemon, 'readWorkspaceFile').mockResolvedValue({
    path: 'notes/brief.md',
    content: '<script>danger</script>',
    truncated: true,
  });
  render(<WorkspaceFiles online />);
  // The newest few first; the rest and the search come with See all.
  await waitFor(() => row('a.txt'));
  expect(screen.getAllByRole('listitem')).toHaveLength(5);
  expect(screen.queryByRole('searchbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'See all' }));
  expect(screen.getAllByRole('listitem')).toHaveLength(6);
  expect(screen.getByText(/file list is truncated/i)).toBeVisible();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search files' }), {
    target: { value: 'notes/' },
  });
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  toggleRow('brief.md');
  expect(await screen.findByText('<script>danger</script>')).toBeVisible();
  expect(read).toHaveBeenCalledWith('notes/brief.md');
  expect(screen.getByText(/preview is truncated/i)).toBeVisible();
});

it('ignores a late preview after selecting another file', async () => {
  vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
    files,
    truncated: false,
  });
  let finish!: (value: {
    path: string;
    content: string;
    truncated: boolean;
  }) => void;
  vi.spyOn(daemon, 'readWorkspaceFile').mockImplementation((path) =>
    path === 'plan.txt'
      ? Promise.resolve({ path, content: 'New preview', truncated: false })
      : new Promise((resolve) => {
          finish = resolve;
        }),
  );
  render(<WorkspaceFiles online />);
  await openFile('brief.md');
  toggleRow('plan.txt');
  expect(await screen.findByText('New preview')).toBeVisible();
  await act(async () =>
    finish({
      path: 'notes/brief.md',
      content: 'Old preview',
      truncated: false,
    }),
  );
  expect(screen.queryByText('Old preview')).not.toBeInTheDocument();
});

it('avoids requests offline and recovers from listing failure', async () => {
  const list = vi
    .spyOn(daemon, 'listWorkspaceFiles')
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValue({ files: [], truncated: false });
  const { rerender } = render(<WorkspaceFiles online={false} />);
  expect(screen.getByText('Reconnect to see the files.')).toBeVisible();
  expect(list).not.toHaveBeenCalled();
  rerender(<WorkspaceFiles online />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh files' }));
  expect(await screen.findByText('No workspace files yet.')).toBeVisible();
});

it('m68_downloads_a_selected_report_only_after_the_owner_clicks', async () => {
  vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
    files: [
      {
        path: 'reports/annual 2026.csv',
        name: 'annual 2026.csv',
        sizeBytes: 42,
        modifiedAtMs: null,
      },
    ],
    truncated: false,
  });
  vi.spyOn(daemon, 'readWorkspaceFile').mockResolvedValue({
    path: 'reports/annual 2026.csv',
    content: 'month,total\nMay,42\n',
    truncated: false,
  });
  const download = vi.spyOn(daemon, 'downloadWorkspaceFile').mockResolvedValue(
    new Blob(['month,total\r\nMay,42\r\n'], {
      type: 'application/octet-stream',
    }),
  );
  render(<WorkspaceFiles online />);

  await waitFor(() => row('annual 2026.csv'));
  expect(download).not.toHaveBeenCalled();
  toggleRow('annual 2026.csv');
  expect(await screen.findByText(/month,total/)).toBeVisible();
  expect(download).not.toHaveBeenCalled();

  const downloadButton = screen.getByRole('button', {
    name: 'Download',
  });
  expect(downloadButton).toBeEnabled();
  fireEvent.click(downloadButton);
  expect(download).toHaveBeenCalledWith(
    'reports/annual 2026.csv',
    expect.any(AbortSignal),
  );
});

it('m68_retires_a_late_download_when_the_owner_selects_another_file', async () => {
  vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
    files: [
      { ...files[1], path: 'reports/first.csv', name: 'first.csv' },
      { ...files[1], path: 'reports/second.md', name: 'second.md' },
      { ...files[1], path: 'notes/private.xlsx', name: 'private.xlsx' },
    ],
    truncated: false,
  });
  vi.spyOn(daemon, 'readWorkspaceFile').mockImplementation(async (path) => ({
    path,
    content: `Preview for ${path}`,
    truncated: false,
  }));
  let finish!: (blob: Blob) => void;
  const download = vi.spyOn(daemon, 'downloadWorkspaceFile').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const create = vi
    .spyOn(URL, 'createObjectURL')
    .mockReturnValue('blob:m68-stale');
  render(<WorkspaceFiles online />);

  await openFile('first.csv');
  fireEvent.click(screen.getByRole('button', { name: 'Download' }));
  expect(
    await screen.findByRole('button', { name: 'Downloading…' }),
  ).toBeDisabled();
  const signal = download.mock.calls[0][1]!;
  toggleRow('second.md');
  expect(signal.aborted).toBe(true);

  await act(async () => {
    finish(new Blob(['stale bytes'], { type: 'application/octet-stream' }));
  });
  expect(create).not.toHaveBeenCalled();
  expect(screen.getByText('Preview for reports/second.md')).toBeVisible();
});

it('m68_keeps_download_errors_separate_from_preview_and_allows_retry', async () => {
  vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
    files: [{ ...files[1], path: 'reports/retry.csv', name: 'retry.csv' }],
    truncated: false,
  });
  vi.spyOn(daemon, 'readWorkspaceFile').mockResolvedValue({
    path: 'reports/retry.csv',
    content: 'Preview is still available',
    truncated: false,
  });
  const download = vi
    .spyOn(daemon, 'downloadWorkspaceFile')
    .mockRejectedValueOnce(new Error('Download unavailable'))
    .mockResolvedValueOnce(new Blob(['report']));
  render(<WorkspaceFiles online />);

  await openFile('retry.csv');
  expect(await screen.findByText('Preview is still available')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Download' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Download unavailable',
  );
  expect(screen.getByText('Preview is still available')).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: 'Retry download' }));
  await act(async () => {});
  expect(download).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('m68_aborts_and_ignores_a_download_that_finishes_after_going_offline', async () => {
  vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
    files: [{ ...files[1], path: 'reports/offline.md', name: 'offline.md' }],
    truncated: false,
  });
  vi.spyOn(daemon, 'readWorkspaceFile').mockResolvedValue({
    path: 'reports/offline.md',
    content: 'Offline report preview',
    truncated: false,
  });
  let finish!: (blob: Blob) => void;
  const download = vi.spyOn(daemon, 'downloadWorkspaceFile').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const create = vi
    .spyOn(URL, 'createObjectURL')
    .mockReturnValue('blob:m68-offline');
  const view = render(<WorkspaceFiles online />);

  await openFile('offline.md');
  fireEvent.click(screen.getByRole('button', { name: 'Download' }));
  const signal = download.mock.calls[0][1]!;
  view.rerender(<WorkspaceFiles online={false} />);
  expect(signal.aborted).toBe(true);

  await act(async () => {
    finish(new Blob(['late bytes'], { type: 'application/octet-stream' }));
  });
  expect(create).not.toHaveBeenCalled();
  expect(screen.getByText('Reconnect to see the files.')).toBeVisible();
});

it('m68_downloads_independently_of_preview_and_retires_its_object_url', async () => {
  vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
    files: [{ ...files[1], path: 'reports/plan.txt', name: 'plan.txt' }],
    truncated: false,
  });
  vi.spyOn(daemon, 'readWorkspaceFile').mockRejectedValue(
    new Error('Preview unavailable'),
  );
  vi.spyOn(daemon, 'downloadWorkspaceFile').mockResolvedValue(
    new Blob(['raw\r\nreport'], { type: 'application/octet-stream' }),
  );
  const create = vi
    .spyOn(URL, 'createObjectURL')
    .mockReturnValue('blob:m68-report');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => {});
  render(<WorkspaceFiles online />);

  await openFile('plan.txt');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Preview unavailable',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Download' }));
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:m68-report'));

  expect(create).toHaveBeenCalledWith(expect.any(Blob));
  expect(click).toHaveBeenCalledOnce();
  expect(click.mock.instances[0]).toHaveProperty('download', 'plan.txt');
  expect(revoke).toHaveBeenCalledWith('blob:m68-report');
});

it('puts a file into the message being written, and says when it could not', async () => {
  vi.spyOn(daemon, 'listWorkspaceFiles').mockResolvedValue({
    files,
    truncated: false,
  });
  vi.spyOn(daemon, 'readWorkspaceFile').mockResolvedValue({
    path: 'plan.txt',
    content: 'Plan',
    truncated: false,
  });
  const onUse = vi
    .fn()
    .mockRejectedValueOnce(new Error('Too large to attach'))
    .mockResolvedValue(undefined);
  render(<WorkspaceFiles online onUse={onUse} />);
  await openFile('plan.txt');
  const use = await screen.findByRole('button', { name: 'Use in chat' });
  fireEvent.click(use);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Too large to attach',
  );
  fireEvent.click(use);
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(onUse).toHaveBeenLastCalledWith(
    expect.objectContaining({ path: 'plan.txt' }),
  );
});
