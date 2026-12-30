import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const calls = vi.hoisted(() => ({ claim: vi.fn(), loadOwner: vi.fn(), owner: vi.fn(), viewer: vi.fn() }));
vi.mock('./app', () => {
  calls.loadOwner();
  return { App: () => { calls.owner(); return <p>Owner bootstrap</p>; } };
});
vi.mock('../lib/console-session', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/console-session')>(),
  claimConsoleSession: calls.claim,
}));
vi.mock('../components/sessions/SharedConversation', () => ({ SharedConversation: ({ shareId }: {shareId:string}) => { calls.viewer(); return <p>Viewer {shareId}</p>; } }));
import { AppEntry } from './AppEntry';
describe('AppEntry viewer isolation', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { vi.unstubAllGlobals(); });
  it('mounts only the dedicated viewer surface', () => {
    window.location.hash = '#/shared/share-12345678-1234-1234-1234-123456789abc';
    render(<AppEntry />);
    expect(screen.getByText(/Viewer share-/)).toBeTruthy();
    expect(calls.loadOwner).not.toHaveBeenCalled();
    expect(calls.owner).not.toHaveBeenCalled();
    expect(calls.claim).not.toHaveBeenCalled();
  });
  it('keeps malformed viewer links away from owner bootstrap', () => {
    window.location.hash = '#/shared/not-valid';
    render(<AppEntry />);
    expect(screen.getByText(/link is invalid/)).toBeTruthy();
    expect(calls.loadOwner).not.toHaveBeenCalled();
    expect(calls.owner).not.toHaveBeenCalled();
    expect(calls.claim).not.toHaveBeenCalled();
  });
  it('requests a remembered browser only during the owner launch exchange', async () => {
    window.location.hash = '#/settings';
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({})));
    vi.stubGlobal('fetch', fetch);
    calls.claim.mockImplementationOnce(async (_window, exchange: typeof globalThis.fetch) => {
      await exchange('/api/system/session', { method: 'POST', headers: { 'content-type': 'application/json' } });
      return { kind: 'opened' };
    });
    render(<AppEntry />);
    expect(await screen.findByText('Owner bootstrap')).toBeVisible();
    expect(fetch.mock.calls[0][1].headers).toMatchObject({ 'content-type': 'application/json', 'x-anima-remember-browser': '1' });
    expect(fetch.mock.calls[1][1].headers).not.toHaveProperty('x-anima-remember-browser');
  });
});
