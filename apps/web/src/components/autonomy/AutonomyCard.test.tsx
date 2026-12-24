import { getConfig, screen, waitFor, within } from '@testing-library/react';
import { render } from '../../test/render-open';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { daemon, type AgentAutonomy } from '../../lib/daemon-api';
import { SettingsRows } from '../settings/SettingsKit';
import { denyPatternProblem, SmartCheck, useAutonomy } from './AutonomyCard';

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

/** The parts of the Permissions page that read and set autonomy. */
function AutonomyCard({
  agentId,
  revision,
}: {
  agentId: string;
  revision?: number;
}) {
  const view = useAutonomy(agentId, revision);
  return (
    <SettingsRows>
      <SmartCheck {...view} />
      {view.error && <p role="alert">{view.error}</p>}
    </SettingsRows>
  );
}

describe('AutonomyCard', () => {
  it('offers no second mode selector, and reads again on a new revision', async () => {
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
        'Let the model approve risky commands it judges safe. Each one costs an extra model call.',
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

  it('leaves the choice of mode to the permission modes', async () => {
    mockDaemon();
    render(<AutonomyCard agentId="agent-1" />);
    await screen.findByRole('switch', { name: 'Smart check' });
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText('Sending email')).toBeNull();
  });

  it('says a helper follows its companion', async () => {
    vi.spyOn(daemon, 'autonomy').mockRejectedValue(
      Object.assign(new Error('conflict'), { status: 409 }),
    );
    render(<AutonomyCard agentId="helper-1" />);
    expect(
      await screen.findByText("Helpers follow their companion's autonomy."),
    ).toBeVisible();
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
