import { getConfig, screen, waitFor, within } from '@testing-library/react';
import { render } from '../../test/render-open';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { daemon, type AgentAutonomy } from '../../lib/daemon-api';
import { SettingsRows } from '../settings/SettingsKit';
import {
  ALWAYS_ASKS,
  AlwaysAsks,
  AutonomyMode,
  denyPatternProblem,
  SmartCheck,
  useAutonomy,
} from './AutonomyCard';

const FREE: AgentAutonomy = {
  mode: 'free',
  smartCheck: false,
  smartPolicy: '',
  denyPatterns: ['rm -rf build/*'],
  policy: { write: 'allow', exec: 'allow', network: 'allow', delegate: 'allow' },
};

afterEach(() => vi.restoreAllMocks());

function mockDaemon(initial: AgentAutonomy = FREE) {
  let current = initial;
  vi.spyOn(daemon, 'autonomy').mockImplementation(async () => current);
  const save = vi
    .spyOn(daemon, 'setAutonomy')
    .mockImplementation(async (_id, patch) => {
      current = {
        ...current,
        ...patch,
        ...(patch.mode === 'strict'
          ? {
              policy: {
                write: 'ask',
                exec: 'ask',
                network: 'allow',
                delegate: 'ask',
              },
            }
          : {}),
      };
      return current;
    });
  return save;
}

/** The parts of the Permissions page that read and set autonomy. */
function AutonomyCard({
  agentId,
  revision,
  onModeChanged,
}: {
  agentId: string;
  revision?: number;
  onModeChanged?: () => void;
}) {
  const view = useAutonomy(agentId, revision, onModeChanged);
  return (
    <SettingsRows>
      <AutonomyMode {...view} />
      <SmartCheck {...view} />
      <AlwaysAsks />
    </SettingsRows>
  );
}

const mode = (name: string) => screen.getByRole('radio', { name });
const free = 'Only for risky things';
const strict = 'Before every change';

describe('AutonomyCard', () => {
  it('switches between the preset modes and tells whoever shows the rules', async () => {
    const user = userEvent.setup();
    const save = mockDaemon();
    const onModeChanged = vi.fn();
    render(<AutonomyCard agentId="agent-1" onModeChanged={onModeChanged} />);
    await waitFor(() => expect(mode(free)).toBeChecked());
    expect(screen.getByText(/Dangerous things still ask/)).toBeVisible();
    await user.click(mode(strict));
    await waitFor(() => expect(mode(strict)).toBeChecked());
    expect(
      screen.getByText('Asks before it changes or runs anything.'),
    ).toBeVisible();
    expect(save).toHaveBeenCalledWith('agent-1', { mode: 'strict' });
    expect(onModeChanged).toHaveBeenCalledOnce();
  });

  it('shows an own mix as neither choice, and reads again on a new revision', async () => {
    vi.spyOn(daemon, 'autonomy')
      .mockResolvedValueOnce(FREE)
      .mockResolvedValue({ ...FREE, mode: 'custom' });
    const { rerender } = render(<AutonomyCard agentId="agent-1" />);
    await waitFor(() => expect(mode(free)).toBeChecked());
    rerender(<AutonomyCard agentId="agent-1" revision={1} />);
    expect(await screen.findByText('Your own mix, set below')).toBeVisible();
    expect(mode(free)).not.toBeChecked();
    expect(mode(strict)).not.toBeChecked();
  });

  it('keeps how much an agent asks out of the agent’s own reach', async () => {
    const save = mockDaemon();
    const agent = createAgent({ allow: () => true });
    render(<AutonomyCard agentId="agent-1" />);
    await waitFor(() => expect(mode(free)).toBeChecked());
    expect(agent.snapshot().map((entry) => entry.label)).not.toContain(
      'When it asks you',
    );
    const result = await getConfig().asyncWrapper(() =>
      agent.act({
        steps: [
          { ref: 'When it asks you', action: 'setValue', args: ['strict'] },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    expect(save).not.toHaveBeenCalled();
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

  it('lists what always asks, in any mode', () => {
    mockDaemon();
    render(<AutonomyCard agentId="agent-1" />);
    const asks = screen.getByRole('list', { name: 'What always asks' });
    expect(ALWAYS_ASKS).toContain('Sending email');
    for (const item of ALWAYS_ASKS)
      expect(within(asks).getByText(item)).toBeVisible();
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
