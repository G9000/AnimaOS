import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  formatHashRoute,
  parseHashRoute,
  useHashRoute,
  type HashRoute,
} from './hash-route';

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('hash routes', () => {
  it('round trips stable project homes and a projects index', () => {
    for (const route of [{ kind: 'project', projectId: null }, { kind: 'project', projectId: 'project_shared' }] as const)
      expect(parseHashRoute(formatHashRoute(route))).toEqual(route);
    expect(parseHashRoute('#/p/../private')).toEqual({ kind: 'home' });
    expect(parseHashRoute('#/p/%2Fprivate')).toEqual({ kind: 'home' });
  });
  it('retains an exact message anchor across reload and helper deep links', () => {
    for (const route of [
      {
        kind: 'session' as const,
        sessionId: 'chat:main',
        messageId: 'msg/a ?1',
      },
      {
        kind: 'session' as const,
        agentId: 'helper-1',
        sessionId: 'room:1',
        messageId: 'msg-12-3',
      },
    ])
      expect(parseHashRoute(formatHashRoute(route))).toEqual(route);
    expect(parseHashRoute('#/s/chat%3Amain?messageId=msg%2Fa+%3F1')).toEqual({
      kind: 'session',
      sessionId: 'chat:main',
      messageId: 'msg/a ?1',
    });
    for (const value of ['%00', 'x'.repeat(257), '']) {
      expect(parseHashRoute(`#/s/chat%3Amain?messageId=${value}`)).toEqual({
        kind: 'session',
        sessionId: 'chat:main',
      });
    }
  });

  it('parses sessions and pages and falls back to a new chat', () => {
    expect(parseHashRoute('')).toEqual({ kind: 'home' });
    expect(parseHashRoute('#/')).toEqual({ kind: 'home' });
    expect(parseHashRoute('#/s/chat%3Aabc')).toEqual({
      kind: 'session',
      sessionId: 'chat:abc',
    });
    expect(parseHashRoute('#/s/legacy-room:0f')).toEqual({
      kind: 'session',
      sessionId: 'legacy-room:0f',
    });
    expect(parseHashRoute('#/work')).toEqual({ kind: 'page', page: 'work' });
    expect(parseHashRoute('#/you/look')).toEqual({
      kind: 'page',
      page: 'you',
      section: 'look',
    });
    for (const hash of [
      '#/unknown',
      '#/you/look/more',
      '#/constructor',
      '#/s/', '#/s/bad%20id', '#/s/%E0%A4%A']) {
      expect(parseHashRoute(hash)).toEqual({ kind: 'home' });
    }
  });

  it.each([
    ['profile', '#/you'],
    ['appearance', '#/you/look'],
    ['notifications', '#/you/notifications'],
    ['approvals', '#/permissions'],
    ['capabilities', '#/permissions/tools'],
    ['connectors', '#/connections'],
    ['files', '#/work/files'],
    ['model', '#/models'],
    ['skills', '#/models/skills'],
    ['usage', '#/system/cost'],
    ['runtime', '#/system/runs'],
    ['health', '#/system'],
    ['logs', '#/system/log'],
  ])('opens a saved link to the old %s page where it lives now', (old, now) => {
    expect(formatHashRoute(parseHashRoute(`#/${old}`))).toBe(now);
  });

  it('ignores a part of a page that is not one', () => {
    for (const part of ['Look', '1', '%20', 'x'.repeat(41)])
      expect(parseHashRoute(`#/you/${part}`)).toEqual({
        kind: 'page',
        page: 'you',
      });
  });

  it('formats routes that parse back to themselves', () => {
    const routes: HashRoute[] = [
      { kind: 'home' },
      { kind: 'session', sessionId: 'chat:abc' },
      { kind: 'page', page: 'connections' },
      { kind: 'page', page: 'settings' },
      { kind: 'page', page: 'system', section: 'cost' },
      { kind: 'page', page: 'agents' },
      { kind: 'page', page: 'new-agent' },
    ];
    for (const route of routes) {
      expect(parseHashRoute(formatHashRoute(route))).toEqual(route);
    }
    expect(formatHashRoute({ kind: 'session', sessionId: 'chat:abc' })).toBe(
      '#/s/chat%3Aabc',
    );
  });

  it('names another agent’s session by agent and session', () => {
    expect(parseHashRoute('#/s/helper-7/room%3A9')).toEqual({
      kind: 'session',
      agentId: 'helper-7',
      sessionId: 'room:9',
    });
    expect(
      formatHashRoute({
        kind: 'session',
        agentId: 'helper-7',
        sessionId: 'room:9',
      }),
    ).toBe('#/s/helper-7/room%3A9');
    for (const hash of ['#/s/helper-7/', '#/s/a/b/c', '#/s/bad%20agent/room']) {
      expect(parseHashRoute(hash)).toEqual({ kind: 'home' });
    }
  });

  it('follows the location and navigates with or without a history entry', () => {
    window.history.replaceState(null, '', '/#/work');
    const { result } = renderHook(() => useHashRoute());
    expect(result.current[0]).toEqual({ kind: 'page', page: 'work' });

    const before = window.history.length;
    act(() => result.current[1]({ kind: 'session', sessionId: 'chat:1' }));
    expect(window.location.hash).toBe('#/s/chat%3A1');
    expect(window.history.length).toBe(before + 1);
    expect(result.current[0]).toEqual({ kind: 'session', sessionId: 'chat:1' });

    act(() => result.current[1]({ kind: 'home' }, { replace: true }));
    expect(window.location.hash).toBe('#/');
    expect(window.history.length).toBe(before + 1);

    act(() => {
      window.history.replaceState(null, '', '/#/memory');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(result.current[0]).toEqual({ kind: 'page', page: 'memory' });
  });

  it('leaves viewer hashes to AppEntry and fences late owner navigation', () => {
    window.history.replaceState(null, '', '/#/s/chat%3Amain');
    const { result } = renderHook(() => useHashRoute());
    for (const viewerHash of ['#/shared/share-11111111-2222-4333-8444-555555555555', '#/shared/invalid']) {
      act(() => {
        window.history.replaceState(null, '', `/${viewerHash}`);
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      expect(result.current[0]).toEqual({ kind: 'session', sessionId: 'chat:main' });
      act(() => result.current[1]({ kind: 'session', sessionId: 'chat:late' }, { replace: true }));
      expect(window.location.hash).toBe(viewerHash);
    }
    act(() => {
      window.history.replaceState(null, '', '/#/memory');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(result.current[0]).toEqual({ kind: 'page', page: 'memory' });
  });
});
