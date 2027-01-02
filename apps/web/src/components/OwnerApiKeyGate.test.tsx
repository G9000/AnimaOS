import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OwnerApiKeyGate } from './OwnerApiKeyGate';
import { clearOwnerApiKey, ownerApiKeyHeaders } from '../lib/owner-api-key';
import { CONSOLE_SIGNED_OUT, LAUNCH_CODE_EXPIRED_WARNING, type ConsoleSessionClaim } from '../lib/console-session';

afterEach(() => { localStorage.clear(); clearOwnerApiKey(); vi.unstubAllGlobals(); });

it('does not mount owner children until access is verified', async () => {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  const fetch = vi.fn(() => pending);
  vi.stubGlobal('fetch', fetch);
  render(<OwnerApiKeyGate><p>Owner workspace</p></OwnerApiKeyGate>);
  expect(screen.queryByText('Owner workspace')).not.toBeInTheDocument();
  resolve(Response.json({}));
  expect(await screen.findByText('Owner workspace')).toBeInTheDocument();
  // Why: the launch URL can hold a one-time login
  // code, so only its origin may be sent as referrer.
  expect(fetch).toHaveBeenCalledWith('/api/capabilities', expect.objectContaining({ method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'origin' }));
});

it('verifies a submitted key before granting memory-only owner transport', async () => {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 401 })).mockReturnValueOnce(pending);
  vi.stubGlobal('fetch', fetch);
  render(<OwnerApiKeyGate><p>Owner workspace</p></OwnerApiKeyGate>);
  fireEvent.change(await screen.findByLabelText('Owner API key'), { target: { value: 'owner-secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Unlock owner console' }));
  expect(ownerApiKeyHeaders()).toEqual({});
  await waitFor(() => expect(fetch.mock.calls[1]?.[1].headers).toMatchObject({ 'x-api-key': 'owner-secret' }));
  resolve(Response.json({}));
  expect(await screen.findByText('Owner workspace')).toBeInTheDocument();
  expect(ownerApiKeyHeaders()).toEqual({ 'x-api-key': 'owner-secret' });
  expect(window.location.href).not.toContain('owner-secret');
});

it('keeps forbidden local-owner access outside the workspace', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({}, { status: 403 })));
  render(<OwnerApiKeyGate><p>Owner workspace</p></OwnerApiKeyGate>);
  expect(await screen.findByText(/this tab will connect automatically/i)).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByText('bun dev --console')).toBeInTheDocument();
  expect(screen.queryByText('Owner workspace')).not.toBeInTheDocument();
});

function changeBrowserSession(newValue: string | null) {
  const key = 'anima.consoleSession';
  if (newValue === null) localStorage.removeItem(key);
  else localStorage.setItem(key, newValue);
  fireEvent(window, new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
}

it('rechecks the real session when another tab pairs and signs out when it is forgotten', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal('fetch', fetch);
  render(<OwnerApiKeyGate><p>Owner workspace</p></OwnerApiKeyGate>);
  await screen.findByText('bun dev --console');
  changeBrowserSession('unverified');
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('Owner workspace')).not.toBeInTheDocument();
  changeBrowserSession('paired');
  expect(await screen.findByText('Owner workspace')).toBeInTheDocument();
  expect(fetch.mock.calls[2][1].headers).toMatchObject({ 'x-anima-console-session': 'paired' });
  changeBrowserSession(null);
  expect(screen.queryByText('Owner workspace')).not.toBeInTheDocument();
  expect(await screen.findByText('bun dev --console')).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('explains an expired launch link before the owner workspace can mount', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({}, { status: 403 })));
  const claim = Promise.resolve<ConsoleSessionClaim>({ kind: 'refused', warning: LAUNCH_CODE_EXPIRED_WARNING });
  render(<OwnerApiKeyGate sessionClaim={claim}><p>Owner workspace</p></OwnerApiKeyGate>);
  expect(await screen.findByRole('alert')).toHaveTextContent(LAUNCH_CODE_EXPIRED_WARNING);
  expect(screen.getByText('bun dev --console')).toBeInTheDocument();
  expect(screen.queryByText('Owner workspace')).not.toBeInTheDocument();
});

it('cannot restore owner authority from a late login after unmount', async () => {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({}, { status: 401 })).mockReturnValueOnce(pending));
  const { unmount } = render(<OwnerApiKeyGate><p>Owner workspace</p></OwnerApiKeyGate>);
  fireEvent.change(await screen.findByLabelText('Owner API key'), { target: { value: 'owner-secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Unlock owner console' }));
  unmount();
  resolve(Response.json({}));
  await waitFor(() => expect(ownerApiKeyHeaders()).toEqual({}));
});

it('waits for the signed session exchange before probing private access', async () => {
  let complete!: (claim: ConsoleSessionClaim) => void;
  const claim = new Promise<ConsoleSessionClaim>((resolve) => { complete = resolve; });
  const fetch = vi.fn().mockResolvedValue(Response.json({})); vi.stubGlobal('fetch', fetch);
  localStorage.setItem('anima.consoleSession', 'signed-header');
  render(<OwnerApiKeyGate sessionClaim={claim}><p>Owner workspace</p></OwnerApiKeyGate>);
  expect(fetch).not.toHaveBeenCalled();
  complete({ kind: 'opened' });
  expect(await screen.findByText('Owner workspace')).toBeInTheDocument();
  expect(fetch.mock.calls[0][1].headers).toMatchObject({ 'x-anima-console-session': 'signed-header' });
  localStorage.clear();
});

it('stays signed out when an earlier access check finishes afterwards', async () => {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  vi.stubGlobal('fetch', vi.fn().mockReturnValue(pending));
  render(<OwnerApiKeyGate><p>Owner workspace</p></OwnerApiKeyGate>);
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  fireEvent(window, new Event(CONSOLE_SIGNED_OUT));
  await act(async () => resolve(Response.json({})));
  expect(screen.queryByText('Owner workspace')).not.toBeInTheDocument();
  expect(screen.getByText('bun dev --console')).toBeInTheDocument();
});
