import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import {
  DEFAULT_AGENT_ORB_STYLE,
  readAgentOrbStyle,
  saveAgentOrbStyle,
} from '../lib/orb-style-preferences';
import type { AgentDetail } from '../lib/types';
import { OrbStyleDialog } from './OrbStyleDialog';

const nova = { id: 'nova', name: 'Nova' } as AgentDetail;
const scout = { id: 'scout', name: 'Scout' } as AgentDetail;

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

function open() {
  const onClose = vi.fn();
  const view = render(
    <OrbStyleDialog agent={nova} agents={[nova, scout]} onClose={onClose} />,
  );
  const preview = () => view.container.querySelector('.orb-style-preview-orb');
  return { onClose, preview };
}

it('tries a body and a mood before saving them', async () => {
  const user = userEvent.setup();
  const { onClose, preview } = open();
  const bodies = within(screen.getByRole('group', { name: 'Body' }));
  expect(bodies.getAllByRole('button')).toHaveLength(13);
  expect(bodies.getByRole('button', { name: 'Wisp' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await user.click(bodies.getByRole('button', { name: 'Octopus' }));
  await user.click(screen.getByRole('button', { name: 'Thinking' }));
  expect(preview()).toHaveAttribute('data-body', 'octopus');
  expect(preview()).toHaveAttribute('data-mood', 'thinking');
  expect(readAgentOrbStyle('nova').body).toBeUndefined();
  await user.click(screen.getByRole('button', { name: 'Save look' }));
  expect(readAgentOrbStyle('nova').body).toBe('octopus');
  expect(onClose).toHaveBeenCalledOnce();
});

it('goes back to the body the agent was given', async () => {
  saveAgentOrbStyle('nova', {
    ...DEFAULT_AGENT_ORB_STYLE,
    given: 'bot',
    body: 'frog',
    motion: 'restless',
  });
  const user = userEvent.setup();
  const { preview } = open();
  await user.click(screen.getByRole('button', { name: 'Reset' }));
  expect(preview()).toHaveAttribute('data-body', 'bot');
  await user.click(screen.getByRole('button', { name: 'Save look' }));
  expect(readAgentOrbStyle('nova')).toEqual({
    ...DEFAULT_AGENT_ORB_STYLE,
    given: 'bot',
  });
});

it('keeps a colour another agent uses out of reach', () => {
  saveAgentOrbStyle('scout', { ...DEFAULT_AGENT_ORB_STYLE, color: '#E94DAB' });
  open();
  expect(screen.getByRole('button', { name: /used by Scout/ })).toBeDisabled();
});

it('places eyes on an owner picture by click and by arrow keys', async () => {
  localStorage.setItem('anima.consoleSession', 'signed-header');
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(new Uint8Array([1]), {
          headers: { 'content-type': 'image/png' },
        }),
    ),
  );
  Object.defineProperties(URL, {
    createObjectURL: { configurable: true, value: () => 'blob:picture' },
    revokeObjectURL: { configurable: true, value: () => undefined },
  });
  const user = userEvent.setup();
  const { preview } = open();
  await waitFor(() =>
    expect(preview()).toHaveAttribute('data-body', 'picture'),
  );
  const eyes = within(screen.getByRole('group', { name: 'Eyes' }));
  // An ordinary photo starts without eyes.
  expect(eyes.getByRole('button', { name: /^Off/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await user.click(eyes.getByRole('button', { name: /^On/ }));
  const aim = screen.getByRole('button', { name: /Move the eyes/ });
  vi.spyOn(aim, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 100, 100),
  );
  fireEvent.click(aim, { clientX: 60, clientY: 50, detail: 1 });
  aim.focus();
  await user.keyboard('{ArrowRight}{ArrowUp}{Enter}');
  await user.click(
    within(screen.getByRole('group', { name: 'Finish' })).getByRole('button', {
      name: /^Original/,
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Save look' }));
  const saved = readAgentOrbStyle('nova');
  expect(saved.original).toBe(true);
  expect(saved.eyes?.on).toBe(true);
  expect(saved.eyes?.x).toBeCloseTo(0.247, 3);
  expect(saved.eyes?.y).toBeCloseTo(0.09, 3);
});
