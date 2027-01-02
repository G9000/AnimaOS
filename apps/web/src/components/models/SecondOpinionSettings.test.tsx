import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  daemon,
  type DaemonProvider,
  type SecondOpinionSettings as Settings,
} from '../../lib/daemon-api';
import { onSecondOpinionChange } from '../../lib/second-opinion';
import { SecondOpinionSettings } from './SecondOpinionSettings';

afterEach(() => vi.restoreAllMocks());

const PROVIDERS: DaemonProvider[] = [
  {
    id: 'google',
    label: 'Google',
    requiresKey: true,
    configured: true,
    apiKeyEnvs: [],
  },
];
const AGENTS = [
  { id: 'agent-1', name: 'Anima' },
  { id: 'agent-2', name: 'Critic' },
];
const OFF: Settings = { enabled: false, reviewer: { kind: 'same_model' } };

function setup(saved: Settings = OFF, agents = AGENTS) {
  vi.spyOn(daemon, 'secondOpinion').mockResolvedValue(saved);
  const save = vi
    .spyOn(daemon, 'setSecondOpinion')
    .mockImplementation(async (settings) => settings);
  render(<SecondOpinionSettings providers={PROVIDERS} agents={agents} />);
  return save;
}

const offer = () =>
  screen.findByRole('switch', { name: 'Offer it when it matters' });

describe('SecondOpinionSettings', () => {
  it('starts off with the same model, and tells the chat when turned on', async () => {
    const user = userEvent.setup();
    const save = setup();
    const heard = vi.fn();
    const stop = onSecondOpinionChange(heard);
    await vi.waitFor(async () => expect(await offer()).toBeEnabled());
    expect(await offer()).not.toBeChecked();
    expect(screen.getByLabelText('Who gives it')).toHaveValue('same_model');

    await user.click(await offer());
    expect(save).toHaveBeenCalledWith({ ...OFF, enabled: true });
    expect(await offer()).toBeChecked();
    expect(heard).toHaveBeenCalledWith({ ...OFF, enabled: true });
    stop();
  });

  it('saves another agent at once and another model when it is filled in', async () => {
    const user = userEvent.setup();
    const save = setup();
    await vi.waitFor(async () => expect(await offer()).toBeEnabled());
    const who = screen.getByLabelText('Who gives it');

    await user.selectOptions(who, 'Critic');
    expect(save).toHaveBeenLastCalledWith({
      enabled: false,
      reviewer: { kind: 'agent', agentId: 'agent-2' },
    });

    await user.selectOptions(who, 'Another model');
    expect(save).toHaveBeenCalledTimes(1);
    await user.selectOptions(
      screen.getByLabelText('Second opinion provider'),
      'google',
    );
    const model = screen.getByLabelText('Second opinion model id');
    await user.clear(model);
    await user.type(model, 'gemini-x');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(save).toHaveBeenLastCalledWith({
      enabled: false,
      reviewer: { kind: 'model', provider: 'google', model: 'gemini-x' },
    });
  });

  it('puts the choice back when it cannot be saved', async () => {
    const user = userEvent.setup();
    const save = setup();
    save.mockRejectedValueOnce(new Error('Could not save'));
    await vi.waitFor(async () => expect(await offer()).toBeEnabled());
    await user.selectOptions(screen.getByLabelText('Who gives it'), 'Critic');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save');
    expect(screen.getByLabelText('Who gives it')).toHaveValue('same_model');
  });

  it('lists agents only when there is another one, and shows a removed one', async () => {
    setup(
      { enabled: true, reviewer: { kind: 'agent', agentId: 'gone' } },
      AGENTS.slice(0, 1),
    );
    expect(
      await screen.findByRole('option', { name: 'Removed agent' }),
    ).toBeInTheDocument();
  });
});
