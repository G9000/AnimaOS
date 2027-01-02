import { useState, useSyncExternalStore } from 'react';

import { SETTINGS_PAGE_IDS } from './settings-pages';

/** Settings is one list and eight pages; agents and their setup sit beside it. */
export const HASH_PAGES = [
  'agents',
  'new-agent',
  'settings',
  ...SETTINGS_PAGE_IDS,
] as const;
export type HashPage = (typeof HASH_PAGES)[number];

/** Where the pages of earlier releases went, so saved links keep working. */
const MOVED_PAGES: Readonly<Record<string, readonly [HashPage, string?]>> = {
  profile: ['you'],
  appearance: ['you', 'look'],
  notifications: ['you', 'notifications'],
  approvals: ['permissions'],
  capabilities: ['permissions', 'tools'],
  connectors: ['connections'],
  files: ['work', 'files'],
  model: ['models'],
  skills: ['models', 'skills'],
  usage: ['system', 'cost'],
  runtime: ['system', 'runs'],
  health: ['system'],
  logs: ['system', 'log'],
};

export type HashRoute =
  | { kind: 'home' }
  | { kind: 'project'; projectId: string | null }
  | {
      kind: 'session';
      sessionId: string;
      /** Set for another agent's session, such as a helper's. */
      agentId?: string;
      /** An exact saved message, loaded as a bounded historical window. */
      messageId?: string;
    }
  | {
      kind: 'page';
      page: HashPage;
      /** The part of the page to open at, as in `#/you/look`. */
      section?: string;
    };

const PAGE_SECTION = /^[a-z][a-z-]{0,39}$/;

/** Session ids (spec §3.1); agent ids fit the same pattern. */
const ROUTE_ID = /^[A-Za-z0-9._:-]{1,200}$/;

/** `#/s/<sessionId>`, `#/s/<agentId>/<sessionId>` for another agent's
 *  session, or `#/<page>` with an optional `/<part>`; anything else is a
 *  new chat. */
export function parseHashRoute(hash: string): HashRoute {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const queryAt = raw.indexOf('?');
  const path = queryAt < 0 ? raw : raw.slice(0, queryAt);
  const query = new URLSearchParams(queryAt < 0 ? '' : raw.slice(queryAt + 1));
  const target = query.get('messageId');
  const messageId =
    query.getAll('messageId').length === 1 &&
    target?.trim() &&
    new TextEncoder().encode(target).length <= 256 &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(target)
      ? target
      : undefined;
  const anchor = messageId ? { messageId } : {};
  if (path === '/projects') return { kind: 'project', projectId: null };
  if (path.startsWith('/p/')) {
    try {
      const projectId = decodeURIComponent(path.slice(3));
      if (ROUTE_ID.test(projectId) && projectId.startsWith('project_')) return { kind: 'project', projectId };
    } catch { /* Invalid project links return to the existing home route. */ }
    return { kind: 'home' };
  }
  if (path.startsWith('/s/')) {
    try {
      const parts = path
        .slice(3)
        .split('/')
        .map((part) => decodeURIComponent(part));
      if (parts.every((part) => ROUTE_ID.test(part))) {
        if (parts.length === 1)
          return { kind: 'session', sessionId: parts[0], ...anchor };
        if (parts.length === 2)
          return {
            kind: 'session',
            agentId: parts[0],
            sessionId: parts[1],
            ...anchor,
          };
      }
    } catch {
      // A malformed escape opens a new chat.
    }
    return { kind: 'home' };
  }
  const [name, part, ...rest] = path.replace(/^\/+/, '').split('/');
  const moved = Object.hasOwn(MOVED_PAGES, name) ? MOVED_PAGES[name] : null;
  const page = moved?.[0] ?? name;
  if (rest.length > 0 || !(HASH_PAGES as readonly string[]).includes(page))
    return { kind: 'home' };
  const section = moved?.[1] ?? part;
  return {
    kind: 'page',
    page: page as HashPage,
    ...(section && PAGE_SECTION.test(section) ? { section } : {}),
  };
}

export function formatHashRoute(route: HashRoute): string {
  switch (route.kind) {
    case 'home':
      return '#/';
    case 'project':
      return route.projectId ? `#/p/${encodeURIComponent(route.projectId)}` : '#/projects';
    case 'session':
      return (
        (route.agentId
          ? `#/s/${encodeURIComponent(route.agentId)}/${encodeURIComponent(route.sessionId)}`
          : `#/s/${encodeURIComponent(route.sessionId)}`) +
        (route.messageId
          ? `?${new URLSearchParams({ messageId: route.messageId })}`
          : '')
      );
    case 'page':
      return `#/${route.page}${route.section ? `/${route.section}` : ''}`;
  }
}

export type Navigate = (
  route: HashRoute,
  options?: { replace?: boolean },
) => void;

/** AppEntry owns this namespace, including malformed viewer links. */
export const isViewerHash = (hash: string) => hash.startsWith('#/shared');

function createHashRoute() {
  let route = parseHashRoute(window.location.hash);
  const watchers = new Set<() => void>();
  const show = (hash: string) => {
    route = parseHashRoute(hash);
    for (const notify of watchers) notify();
  };
  const follow = () => {
    if (!isViewerHash(window.location.hash)) show(window.location.hash);
  };
  const navigate: Navigate = (next, options = {}) => {
    // Why: work that settles late must not replace
    // a viewer link before AppEntry can switch to it.
    if (isViewerHash(window.location.hash)) return;
    const hash = formatHashRoute(next);
    if (options.replace) {
      window.history.replaceState(window.history.state, '', hash);
    } else if (window.location.hash !== hash) {
      window.history.pushState(window.history.state, '', hash);
    }
    show(hash);
  };
  const subscribe = (notify: () => void) => {
    watchers.add(notify);
    window.addEventListener('hashchange', follow);
    window.addEventListener('popstate', follow);
    return () => {
      watchers.delete(notify);
      window.removeEventListener('hashchange', follow);
      window.removeEventListener('popstate', follow);
    };
  };
  return { read: () => route, subscribe, navigate };
}

/** The current hash route; a reload restores it and Back/Forward follow it. */
export function useHashRoute(): [HashRoute, Navigate] {
  const [store] = useState(createHashRoute);
  return [useSyncExternalStore(store.subscribe, store.read), store.navigate];
}
