import { getConfig, screen, waitFor } from '@testing-library/react';
import { render } from '../../test/render-open';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DaemonHttpError } from '@animaos/sdk';

import { daemon } from '../../lib/daemon-api';
import { exportFilename, MemoryCopy } from './ExportMenu';

afterEach(() => vi.restoreAllMocks());

function stubDownload() {
  const create = vi.fn(() => 'blob:export');
  const revoke = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: create,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: revoke,
  });
  const downloads: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(`${this.download} ${this.href}`);
  });
  return { create, downloads };
}

describe('MemoryCopy', () => {
  it('downloads this agent as Markdown through the SDK blob', async () => {
    const { create, downloads } = stubDownload();
    const blob = new Blob(['# export'], { type: 'text/markdown' });
    const exportMemories = vi
      .spyOn(daemon, 'exportMemories')
      .mockResolvedValue(blob);
    const user = userEvent.setup();
    render(<MemoryCopy agentId="agent-1" />);

    // This agent, as something to read, unless the owner says otherwise.
    expect(screen.getByRole('radio', { name: 'This agent' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Easy to read' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save file' }));

    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(exportMemories).toHaveBeenCalledWith({
      format: 'md',
      agentId: 'agent-1',
    });
    expect(create).toHaveBeenCalledWith(blob);
    expect(downloads[0]).toMatch(
      /^animaos-memory-agent-1-\d{4}-\d{2}-\d{2}\.md /,
    );
  });

  it('downloads every agent as JSON without an agent id', async () => {
    const { downloads } = stubDownload();
    const exportMemories = vi
      .spyOn(daemon, 'exportMemories')
      .mockResolvedValue(new Blob(['{}']));
    const user = userEvent.setup();
    render(<MemoryCopy agentId="agent-1" />);

    await user.click(screen.getByRole('radio', { name: 'All agents' }));
    await user.click(screen.getByRole('radio', { name: 'For other apps' }));
    await user.click(screen.getByRole('button', { name: 'Save file' }));

    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(exportMemories).toHaveBeenCalledWith({ format: 'json' });
    expect(downloads[0]).toMatch(
      /^animaos-memory-all-\d{4}-\d{2}-\d{2}\.json /,
    );
  });

  it('requires approval for an agent to export memories', async () => {
    const { downloads } = stubDownload();
    const exportMemories = vi
      .spyOn(daemon, 'exportMemories')
      .mockResolvedValue(new Blob(['{}']));
    let approve = false;
    const agent = createAgent({ allow: (step) => !step.confirm || approve });
    render(<MemoryCopy agentId="agent-1" />);
    const download = () =>
      getConfig().asyncWrapper(() =>
        agent.act({
          steps: [
            { ref: 'Whose memories', action: 'setValue', args: ['all'] },
            { ref: 'File', action: 'setValue', args: ['json'] },
            { ref: 'Save file', action: 'press' },
          ],
        }),
      );

    expect((await download()).ok).toBe(false);
    expect(exportMemories).not.toHaveBeenCalled();
    expect(downloads).toHaveLength(0);
    approve = true;
    expect((await download()).ok).toBe(true);
    expect(exportMemories).toHaveBeenCalledWith({ format: 'json' });
    expect(downloads).toHaveLength(1);
  });

  it('shows a refused export as an alert and downloads nothing', async () => {
    const { downloads } = stubDownload();
    vi.spyOn(daemon, 'exportMemories').mockRejectedValue(
      new DaemonHttpError(404, { error: 'not found' }),
    );
    const user = userEvent.setup();
    render(<MemoryCopy agentId="agent-1" />);

    await user.click(screen.getByRole('button', { name: 'Save file' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('not found');
    expect(downloads).toEqual([]);
  });

  it('names files like the daemon does', () => {
    const day = new Date('2026-10-19T12:00:00Z');
    expect(exportFilename(null, 'json', day)).toBe(
      'animaos-memory-all-2026-10-19.json',
    );
    expect(exportFilename('a/b c', 'md', day)).toBe(
      'animaos-memory-a_b_c-2026-10-19.md',
    );
  });
});
