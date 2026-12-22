import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { daemon, type AgentAutonomy } from '../../lib/daemon-api';
import { AutonomyCard, denyPatternProblem } from './AutonomyCard';

const FREE: AgentAutonomy = {
  mode: 'free',
  smartCheck: false,
  smartPolicy: '',
  denyPatterns: ['rm -rf build/*'],
  policy: {
    write: 'allow',
    exec: 'allow',
    network: 'allow',
    delegate: 'allow',
  },
};

afterEach(() => vi.restoreAllMocks());

function mockDaemon(initial: AgentAutonomy = FREE) {
  let current = initial;
  vi.spyOn(daemon, 'autonomy').mockImplementation(async () => current);
  const save = vi
    .spyOn(daemon, 'setAutonomy')
    .mockImplementation(async (_id, patch) => {
      current = { ...current, ...patch };
      return current;
    });
  return save;
}

describe('AutonomyCard', () => {
  it('keeps advanced controls without offering a second mode selector', async () => {
    vi.spyOn(daemon, 'autonomy')
      .mockResolvedValueOnce(FREE)
      .mockResolvedValue({ ...FREE, mode: 'custom', smartCheck: true });
    const { rerender } = render(<AutonomyCard agentId="agent-1" />);
    const smart = await screen.findByRole('switch', { name: 'Smart check' });
    expect(screen.queryByRole('radio')).toBeNull();
    expect(smart).toHaveAttribute('aria-checked', 'false');
    rerender(<AutonomyCard agentId="agent-1" revision={1} />);
    await waitFor(() => expect(smart).toHaveAttribute('aria-checked', 'true'));
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('turns the smart check on', async () => {
    const user = userEvent.setup();
    const save = mockDaemon();
    render(<AutonomyCard agentId="agent-1" />);
    const smart = await screen.findByRole('switch', { name: 'Smart check' });
    expect(smart).toHaveAttribute('aria-checked', 'false');
    expect(
      screen.getByText(
        "Let anima's model approve risky commands it judges safe. Each one costs an extra model call.",
      ),
    ).toBeVisible();
    await user.click(smart);
    expect(save).toHaveBeenCalledWith('agent-1', { smartCheck: true });
    await waitFor(() => expect(smart).toHaveAttribute('aria-checked', 'true'));
  });

  it('gives the smart check written guidance while it is on', async () => {
    const user = userEvent.setup();
    const save = mockDaemon({ ...FREE, smartCheck: true });
    render(<AutonomyCard agentId="agent-1" />);
    const guidance = await screen.findByRole('textbox', {
      name: 'Guidance for the smart check',
    });
    expect(guidance).toHaveAttribute('maxlength', '1000');
    await user.type(guidance, 'Deleting dist is fine');
    await user.tab();
    expect(save).toHaveBeenCalledWith('agent-1', {
      smartPolicy: 'Deleting dist is fine',
    });
  });

  it('hides the guidance while the smart check is off', async () => {
    mockDaemon();
    render(<AutonomyCard agentId="agent-1" />);
    await screen.findByRole('switch', { name: 'Smart check' });
    expect(
      screen.queryByRole('textbox', { name: 'Guidance for the smart check' }),
    ).toBeNull();
  });

  it('adds and removes blocked commands, refusing empty, long and repeated ones', async () => {
    const user = userEvent.setup();
    const save = mockDaemon();
    render(<AutonomyCard agentId="agent-1" />);
    const blocked = await screen.findByRole('list', { name: 'Always blocked' });
    expect(within(blocked).getByText('rm -rf build/*')).toBeVisible();
    const input = screen.getByRole('textbox', { name: 'Command to block' });
    const add = screen.getByRole('button', { name: 'Add' });

    await user.type(input, '   ');
    await user.click(add);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Type a command to block.',
    );
    await user.clear(input);
    await user.type(input, 'rm -rf build/*');
    await user.click(add);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'That command is already blocked.',
    );
    expect(save).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, ' npm publish* ');
    await user.click(add);
    expect(save).toHaveBeenCalledWith('agent-1', {
      denyPatterns: ['rm -rf build/*', 'npm publish*'],
    });
    expect(await within(blocked).findByText('npm publish*')).toBeVisible();
    expect(input).toHaveValue('');

    await user.click(
      screen.getByRole('button', { name: 'Unblock rm -rf build/*' }),
    );
    expect(save).toHaveBeenLastCalledWith('agent-1', {
      denyPatterns: ['npm publish*'],
    });
    await waitFor(() =>
      expect(within(blocked).queryByText('rm -rf build/*')).toBeNull(),
    );
  });

  it('explains hard restrictions without promising blanket approvals for other apps', async () => {
    mockDaemon();
    render(<AutonomyCard agentId="agent-1" />);
    expect(
      await screen.findByText(/Blocked commands still apply in Full access/),
    ).toBeVisible();
    expect(screen.queryByText('Sending email')).toBeNull();
  });

  it('says a helper follows its companion', async () => {
    vi.spyOn(daemon, 'autonomy').mockRejectedValue(
      Object.assign(new Error('conflict'), { status: 409 }),
    );
    render(<AutonomyCard agentId="helper-1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Helpers follow their companion's autonomy.",
    );
  });
});

describe('denyPatternProblem', () => {
  it('limits length and count', () => {
    expect(denyPatternProblem('x'.repeat(201), [])).toBe(
      'Keep it to 200 characters.',
    );
    expect(denyPatternProblem('x'.repeat(200), [])).toBeNull();
    const full = Array.from({ length: 50 }, (_, index) => `cmd-${index}`);
    expect(denyPatternProblem('another', full)).toBe(
      'You can block up to 50 commands.',
    );
    expect(denyPatternProblem('a\nb', [])).toBe('Keep it to one line.');
  });
});
