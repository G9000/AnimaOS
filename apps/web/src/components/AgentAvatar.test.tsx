import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentAvatar } from './AgentAvatar';
import { clearOwnerApiKey, setOwnerApiKey } from '../lib/owner-api-key';
import {
  DEFAULT_APPEARANCE_PREFERENCES,
  saveAppearancePreferences,
} from '../lib/appearance-preferences';
import {
  DEFAULT_AGENT_ORB_STYLE,
  saveAgentOrbStyle,
} from '../lib/orb-style-preferences';

afterEach(() => {
  localStorage.clear();
  clearOwnerApiKey();
  vi.unstubAllGlobals();
});

it('uses authenticated blobs and releases the prior image when the agent changes', async () => {
  setOwnerApiKey('owner-secret');
  const fetch = vi.fn().mockImplementation(
    async () =>
      new Response(new Uint8Array([1]), {
        headers: { 'content-type': 'image/png' },
      }),
  );
  vi.stubGlobal('fetch', fetch);
  const createObjectURL = vi
    .fn()
    .mockReturnValueOnce('blob:old-agent')
    .mockReturnValueOnce('blob:new-agent');
  const revokeObjectURL = vi.fn();
  Object.defineProperties(URL, {
    createObjectURL: { configurable: true, value: createObjectURL },
    revokeObjectURL: { configurable: true, value: revokeObjectURL },
  });
  const view = render(<AgentAvatar id="nova" name="Nova" />);
  await waitFor(() =>
    expect(view.container.querySelector('img')).toHaveAttribute(
      'src',
      'blob:old-agent',
    ),
  );
  expect(fetch.mock.calls[0][1].headers).toMatchObject({
    'x-api-key': 'owner-secret',
  });
  expect(fetch.mock.calls[0][0]).toBe('/api/agents/nova/avatar?v=0');
  view.rerender(<AgentAvatar id="scout" name="Scout" />);
  await waitFor(() =>
    expect(view.container.querySelector('img')).toHaveAttribute(
      'src',
      'blob:new-agent',
    ),
  );
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:old-agent');
  view.unmount();
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:new-agent');
});

function authenticatedImages() {
  localStorage.setItem('anima.consoleSession', 'signed-header');
  const fetch = vi.fn().mockImplementation(
    async () =>
      new Response(new Uint8Array([1]), {
        headers: { 'content-type': 'image/png' },
      }),
  );
  vi.stubGlobal('fetch', fetch);
  let index = 0;
  Object.defineProperties(URL, {
    createObjectURL: {
      configurable: true,
      value: vi.fn(() => 'blob:avatar-' + ++index),
    },
    revokeObjectURL: { configurable: true, value: vi.fn() },
  });
  return fetch;
}

it('shows the character after a picture failure and retries when the picture changes', async () => {
  const fetch = authenticatedImages();
  const view = render(<AgentAvatar id="nova" name="Nova" />);
  await waitFor(() =>
    expect(view.container.querySelector('img')).toHaveAttribute(
      'src',
      'blob:avatar-1',
    ),
  );
  fireEvent.error(view.container.querySelector('img')!);
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.querySelector('.halo-orb')).toHaveAttribute(
    'data-body',
    'wisp',
  );
  fireEvent(
    window,
    new CustomEvent('agent-avatar-changed', { detail: 'other' }),
  );
  expect(view.container.querySelector('img')).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent(
    window,
    new CustomEvent('agent-avatar-changed', { detail: 'nova' }),
  );
  await waitFor(() =>
    expect(view.container.querySelector('img')).toHaveAttribute(
      'src',
      'blob:avatar-2',
    ),
  );
  expect(fetch.mock.calls[1][0]).toContain('/api/agents/nova/avatar?v=');
});

it('tries the picture of the new agent when the previous one could not be read', async () => {
  const fetch = authenticatedImages();
  const view = render(<AgentAvatar id="nova" name="Nova" />);
  await waitFor(() =>
    expect(view.container.querySelector('img')).toHaveAttribute(
      'src',
      'blob:avatar-1',
    ),
  );
  fireEvent.error(view.container.querySelector('img')!);
  view.rerender(<AgentAvatar id="scout" name="Scout" />);
  await waitFor(() =>
    expect(view.container.querySelector('img')).toHaveAttribute(
      'src',
      'blob:avatar-2',
    ),
  );
  expect(fetch.mock.calls[1][0]).toBe('/api/agents/scout/avatar?v=0');
});

it('shows the character when the owner is signed out', () => {
  const view = render(<AgentAvatar id="nova" name="Nova" size={72} />);
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.querySelector('.halo-orb')).toBeInTheDocument();
});

it('follows the workspace accent until the owner picks an agent colour and again after reset', () => {
  const view = render(<AgentAvatar id="nova" name="Nova" />);
  const accent = () =>
    view.container
      .querySelector<HTMLElement>('.halo-orb')!
      .style.getPropertyValue('--halo-accent');
  act(() => saveAppearancePreferences({ accent: 'sage' }));
  expect(accent()).toBe('#7FCB8A');
  act(() =>
    saveAgentOrbStyle('nova', { ...DEFAULT_AGENT_ORB_STYLE, color: '#E94DAB' }),
  );
  act(() =>
    saveAppearancePreferences({ accent: 'custom', customAccent: '#283aba' }),
  );
  expect(accent()).toBe('#E94DAB');
  act(() => saveAgentOrbStyle('nova', DEFAULT_AGENT_ORB_STYLE));
  expect(accent()).toBe('#283aba');
  act(() => saveAppearancePreferences(DEFAULT_APPEARANCE_PREFERENCES));
});

it('downloads a picture once for every place that shows the agent', async () => {
  const fetch = authenticatedImages();
  const view = render(
    <>
      <AgentAvatar id="nova" name="Nova" />
      <AgentAvatar id="nova" name="Nova" />
    </>,
  );
  await waitFor(() =>
    expect(
      view.container.querySelectorAll('img[src="blob:avatar-1"]'),
    ).toHaveLength(2),
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  view.rerender(<AgentAvatar id="nova" name="Nova" />);
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:avatar-1');
});

it('keeps the body the owner chose over a saved picture', async () => {
  const fetch = authenticatedImages();
  act(() =>
    saveAgentOrbStyle('nova', { ...DEFAULT_AGENT_ORB_STYLE, body: 'frog' }),
  );
  const view = render(<AgentAvatar id="nova" name="Nova" mood="working" />);
  const character = view.container.querySelector('.halo-orb');
  expect(character).toHaveAttribute('data-body', 'frog');
  expect(character).toHaveAttribute('data-mood', 'working');
  expect(fetch).not.toHaveBeenCalled();
});
