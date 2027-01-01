import { useLatest } from '../hooks/useLatest';
import { useResetOnChange } from '../hooks/useResetOnChange';
import { PhosphorIcon } from './PhosphorIcon';
import { isMacPlatform } from '../lib/platform';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  MemorySearchResult,
  Session,
  SessionMessageSearchHit,
  SessionMessageSearchPage,
} from '@animaos/sdk';
import type { DaemonConnection } from '../hooks/useDaemonBootstrap';
import type { DaemonWorkspaceState } from '../lib/daemon-api';
import {
  HASH_PAGES,
  type HashPage,
  type HashRoute,
  type Navigate,
} from '../lib/hash-route';
import {
  SETTINGS_SHORTCUTS,
  isSettingsPage,
  personalTab,
  settingsPages,
  type SettingsPageId,
} from '../lib/settings-pages';
import type { AgentDetail } from '../lib/types';
import {
  SettingsIndex,
  SettingsNavigation,
  type SettingsWaiting,
} from './SettingsNavigation';
import { AgentSwitcher } from './AgentSwitcher';
import { AnimaUpdateNotice } from './AnimaUpdateNotice';
import { AgentsView } from './AgentsView';
import {
  presenceMode,
  usePresenceSignals,
  type PresenceMode,
} from '../lib/presence';
import { CommandMenu, type StudioCommand } from './CommandMenu';
import { PROMPT_LIBRARY } from '../lib/prompt-library';
import { sessionKey, shouldShowSession } from '../lib/session-groups';
import {
  AgentsIcon,
  DownloadIcon,
  FolderIcon,
  HistoryIcon,
  SearchIcon,
  XIcon,
} from './icons';
import { onOpenInbox } from '../lib/inbox-events';
import {
  HeaderContextProvider,
  HeaderOptionsSlot,
} from '../lib/header-context';
import { HeaderContextLine } from './HeaderContextLine';
import { selectDefaultAgent } from '../lib/agent-access';
import { useDocumentAppearance } from '../lib/appearance-preferences';
import { giveCharacterBodies } from '../lib/orb-style-preferences';

/** Other chats the agent menu shows before "See all". */
const MAX_MENU_CHATS = 3;

/** Session titles the command menu offers, newest activity first. */
const MAX_SESSION_COMMANDS = 50;

/** The Settings page a route opens; a page this release does not know opens
 *  the conversation. */
export function availablePage(route: HashRoute): HashPage | null {
  return route.kind === 'page' && HASH_PAGES.includes(route.page)
    ? route.page
    : null;
}

/** What a page is for, under its title, when the title does not say it. */
const PAGE_INTROS: Partial<Record<HashPage, (agent: string) => string>> = {
  permissions: (agent) =>
    `What ${agent} may do on its own, and when it asks you first.`,
  agents: () => 'Check each agent’s model, access and recent activity.',
};

/** Room for the page list beside the page; narrower windows open the list. */
const WIDE_SETTINGS_QUERY = '(min-width: 1180px)';

function linkedPart(element: HTMLElement, section: string) {
  const target = element.querySelector<HTMLElement>(`#settings-${section}`);
  // Turning dictation off hides the language and shortcut controls.
  if (!target && personalTab(section) === 'voice')
    return element.querySelector<HTMLElement>('#settings-microphone');
  return target;
}

function settingControl(part: HTMLElement) {
  return (
    part.querySelector<HTMLElement>(
      ':scope > summary, :scope > .sk-section-head h2, :scope > .sk-row-main :is(button, input, select, a[href])',
    ) ??
    part.closest('details')?.querySelector('summary') ??
    part
  );
}

/** Keeps a linked part of a page in view while the panels above it load,
 *  until the owner scrolls or uses the page. */
function useSettingsPart(route: HashRoute, agentId: string) {
  const view = useRef<HTMLElement>(null);
  const previous = useRef(route);
  const isTab =
    route.kind === 'page' &&
    route.page === 'you' &&
    route.section === personalTab(route.section);
  useEffect(() => {
    const from = previous.current;
    previous.current = route;
    const element = view.current;
    if (from === route || !element || route.kind !== 'page') return;
    if (
      route.page === 'settings' &&
      from.kind === 'page' &&
      isSettingsPage(from.page)
    ) {
      element
        .querySelector<HTMLElement>(
          `.settings-index [data-page="${from.page}"]`,
        )
        ?.focus();
      return;
    }
    if (!isSettingsPage(route.page) && route.page !== 'settings') return;
    const part = route.section ? linkedPart(element, route.section) : null;
    const tab = isTab
      ? element.querySelector<HTMLElement>(
          '.settings-personal [role="tab"][aria-selected="true"]',
        )
      : null;
    const heading = element.querySelector<HTMLElement>(
      '.settings-view-head h2',
    );
    const destination = tab ?? (part && settingControl(part));
    destination?.focus({ preventScroll: true });
    if (!destination || document.activeElement !== destination)
      heading?.focus({ preventScroll: true });
  }, [route, isTab]);
  useLayoutEffect(() => {
    const element = view.current;
    if (!element || route.kind !== 'page') return;
    if (!route.section || isTab) {
      element.scrollTop = 0;
      return;
    }
    const section = route.section;
    const show = () => {
      const target = linkedPart(element, section);
      if (!target) return;
      for (
        let row = target.closest('details');
        row;
        row = row.parentElement?.closest('details') ?? null
      )
        row.open = true;
      target.scrollIntoView?.({ block: 'start' });
      // Memory and connection rows can arrive after the page heading.
      if (
        document.activeElement ===
        element.querySelector('.settings-view-head h2')
      )
        settingControl(target).focus({ preventScroll: true });
    };
    show();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(show);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    const stop = () => observer.disconnect();
    const timer = window.setTimeout(stop, 3000);
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    // Ignore the Enter key still bubbling from the search that opened the row.
    for (const name of events)
      window.addEventListener(name, stop, { passive: true, capture: true });
    return () => {
      stop();
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, stop, true);
    };
  }, [route, agentId, isTab]);
  return view;
}

const DESKTOP_NAVIGATION_QUERY = '(min-width: 768px)';

function useDesktopNavigation() {
  const [desktop, setDesktop] = useState(
    () =>
      typeof window.matchMedia !== 'function' ||
      window.matchMedia(DESKTOP_NAVIGATION_QUERY).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(DESKTOP_NAVIGATION_QUERY);
    const update = () => setDesktop(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return desktop;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The thread switcher: a modal panel rendered outside the inert shell. It
 *  takes focus, keeps Tab inside, and closes on Escape; the shell returns
 *  focus to the thread button. */
function SessionDrawer({
  children,
  onClose,
  onClosed,
  onNewChat,
}: {
  children: ReactNode;
  onClose: () => void;
  /** After it closed, however that happened. */
  onClosed?: () => void;
  onNewChat: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useLatest(onClose);
  useEffect(() => () => onClosed?.(), [onClosed]);
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    (element.querySelector<HTMLElement>(FOCUSABLE) ?? element).focus();
    // A control that unmounts while focused, such as a row menu item after
    // Archive, drops focus to the body; bring it back into the panel.
    const observer = new MutationObserver(() => {
      const active = document.activeElement;
      if (!active || active === document.body) element.focus();
    });
    observer.observe(element, { childList: true, subtree: true });
    // Keys are handled at the document so they work wherever focus is. A
    // control that handles its own Escape (a row menu or the rename field)
    // closes only itself.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229)
        return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(
        element.querySelectorAll<HTMLElement>(FOCUSABLE),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        element.focus();
        return;
      }
      const index = focusable.indexOf(document.activeElement as HTMLElement);
      const next =
        index === -1
          ? event.shiftKey
            ? focusable.length - 1
            : 0
          : event.shiftKey && index === 0
            ? focusable.length - 1
            : !event.shiftKey && index === focusable.length - 1
              ? 0
              : null;
      if (next === null) return;
      event.preventDefault();
      focusable[next].focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      observer.disconnect();
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [closeRef]);
  return (
    <div
      className="session-drawer"
      role="dialog"
      aria-modal="true"
      aria-label="History"
    >
      <div ref={panel} tabIndex={-1} className="session-drawer-panel">
        <div className="session-drawer-head">
          <h2 className="session-drawer-title">History</h2>
          <button
            type="button"
            className="studio-tool-button"
            onClick={onNewChat}
          >
            Main chat
          </button>
          <button
            type="button"
            className="studio-tool-button"
            aria-label="Close history"
            onClick={onClose}
          >
            <XIcon size={16} />
          </button>
        </div>
        {children}
      </div>
      <div className="session-drawer-backdrop" aria-hidden onClick={onClose} />
    </div>
  );
}

function routeSession(
  route: HashRoute,
  sessions: readonly Session[],
  openChat: Session | null,
): Session | null {
  if (route.kind !== 'session') return null;
  const matches = (session: Session) =>
    session.id === route.sessionId &&
    (!route.agentId || session.agentId === route.agentId);
  return openChat && matches(openChat)
    ? openChat
    : (sessions.find(matches) ?? null);
}

function recentSessions(
  sessions: readonly Session[],
  limit: number,
  includeMain: boolean,
) {
  const recent: Session[] = [];
  for (const session of sessions) {
    if (
      session.archived ||
      (!includeMain && session.mainChat) ||
      !shouldShowSession(session)
    )
      continue;
    recent.push(session);
    if (recent.length === limit) break;
  }
  return recent;
}

/** What the agent is doing, in the header under its name. */
export function agentStatusText({
  online,
  presence,
  workingHelpers,
  waitingForAnswer = false,
  compact = false,
}: {
  online: boolean;
  presence: PresenceMode;
  workingHelpers: number;
  waitingForAnswer?: boolean;
  compact?: boolean;
}): string {
  if (!online) return 'Offline';
  if (waitingForAnswer)
    return compact ? 'Needs reply' : 'Waiting for your answer';
  if (presence === 'speaking') return 'Speaking';
  if (presence === 'attention')
    return compact ? 'Needs OK' : 'Waiting for your OK';
  if (compact && (presence === 'thinking' || workingHelpers)) return 'Working';
  const helpers =
    workingHelpers > 0
      ? `${workingHelpers} ${workingHelpers === 1 ? 'helper' : 'helpers'} working`
      : null;
  if (presence === 'thinking')
    return helpers ? `Working · ${helpers}` : 'Working on your request';
  return helpers ?? 'Ready';
}

export function WorkspaceShell({
  mainAgent,
  settingsAgent = mainAgent,
  agents,
  connection,
  route,
  navigate,
  conversation,
  conversationRoute,
  projectPage = null,
  sidebar = null,
  settings = {},
  settingsNow,
  pendingApprovals = 0,
  pendingSkills = 0,
  sessions = [],
  openChat = null,
  onOpenSession,
  onChatListClosed,
  workspaceState = null,
  locked = false,
  onPickPrompt,
  onNewChat,
  onSelectAgent,
  newAgent = null,
  searchMessages,
  searchMemories,
  onOpenMessage,
  onOpenMemory,
  inbox = null,
  onExportConversation,
  onShareConversation,
}: {
  mainAgent: AgentDetail;
  /** The agent currently selected for agent-scoped Settings pages. */
  settingsAgent?: AgentDetail;
  agents: readonly AgentDetail[];
  connection: Exclude<DaemonConnection, 'unknown'>;
  route: HashRoute;
  navigate: Navigate;
  /** The chat or session view; kept mounted so drafts and scroll survive page visits. */
  conversation: ReactNode;
  /** The chat or session a page returns to; defaults to the last one visited. */
  conversationRoute?: HashRoute;
  /** Profile-owned shared work, rendered outside Settings while chat drafts stay mounted. */
  projectPage?: ReactNode | null;
  /** The sessions list shown by the thread switcher. */
  sidebar?: ReactNode | null;
  /** What each Settings page shows. */
  settings?: Partial<Record<SettingsPageId, ReactNode>>;
  /** One line on each page's current state, for the list of pages. */
  settingsNow?: Partial<Record<SettingsPageId, ReactNode>>;
  /** Approvals waiting for the owner, for the destination's badge. */
  pendingApprovals?: number;
  /** Skill drafts waiting for the owner, for the Skills destination badge. */
  pendingSkills?: number;
  /** The listed sessions the command menu and thread button use. */
  sessions?: readonly Session[];
  /** The open chat, which a search or a short list may leave out. */
  openChat?: Session | null;
  onOpenSession?: (session: Session) => void;
  /** The chat list closed: the menu goes back to the most recent chats. */
  onChatListClosed?: () => void;
  workspaceState?: DaemonWorkspaceState | null;
  /** Holds the Settings window on its page while a save or reset settles. */
  locked?: boolean;
  onPickPrompt?: (prompt: string) => void;
  onNewChat?: () => void;
  searchMessages?: (
    query: string,
    signal: AbortSignal,
  ) => Promise<SessionMessageSearchPage>;
  searchMemories?: (
    query: string,
    signal: AbortSignal,
  ) => Promise<MemorySearchResult[]>;
  onOpenMessage?: (hit: SessionMessageSearchHit) => void;
  onOpenMemory?: (hit: MemorySearchResult, query: string) => void;
  /** Switches the conversation to another companion. */
  onSelectAgent?: (agentId: string) => void;
  /** Existing companion setup, opened by the agent dropdown. */
  newAgent?: ReactNode;
  /** The "Needs you" inbox: how many things wait, and its panel. */
  inbox?: {
    count: number;
    render: (close: () => void) => ReactNode;
  } | null;
  /** Downloads the conversation on screen as Markdown; absent when it
   *  cannot be exported. */
  onExportConversation?: () => void;
  /** Opens who may read this chat. */
  onShareConversation?: () => void;
}) {
  const page = availablePage(route);
  const projectShown = route.kind === 'project';
  // The message box stays under a Settings page, to ask for a change there.
  const docked = isSettingsPage(page) || page === 'settings';
  useDocumentAppearance();
  const firstAgentId = selectDefaultAgent(agents)?.id;
  const agentIds = JSON.stringify(agents.map((agent) => agent.id));
  useEffect(
    () => giveCharacterBodies(firstAgentId, JSON.parse(agentIds)),
    [firstAgentId, agentIds],
  );
  const presenceSignals = usePresenceSignals();
  const presence = presenceMode({
    signals: presenceSignals,
    running: connection === 'online' && mainAgent.status === 'Running',
    waiting: pendingApprovals > 0,
  });
  const [visitedConversation, setVisitedConversation] = useState<HashRoute>(
    route.kind === 'session' ? route : { kind: 'home' },
  );
  const lastConversation = conversationRoute ?? visitedConversation;
  const [commandsOpen, setCommandsOpen] = useState(false);
  const settingsRef = useSettingsPart(route, settingsAgent.id);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const desktopNavigation = useDesktopNavigation();
  const drawerShown = drawerOpen && sidebar !== null;
  const sessionsButtonRef = useRef<HTMLButtonElement>(null);
  const drawerWasShown = useRef(false);
  useEffect(() => {
    if (drawerWasShown.current && !drawerShown) {
      sessionsButtonRef.current?.focus();
    }
    drawerWasShown.current = drawerShown;
  }, [drawerShown]);
  const companyName = workspaceState?.configured
    ? (workspaceState.workspace?.companyName ?? null)
    : null;
  const hasAvatar =
    workspaceState?.configured === true &&
    workspaceState.workspace?.hasAvatar === true;
  const workingHelpers = agents.filter(
    (agent) => agent.workspaceRole === 'helper' && agent.status === 'Running',
  ).length;
  const newChat = onNewChat ?? (() => navigate({ kind: 'home' }));
  const openConversation = () => navigate(lastConversation);
  const currentSession = routeSession(lastConversation, sessions, openChat);
  // One main chat (OpenClaw-style): everything else is a side thread you
  // visit and leave.
  const sideThread =
    lastConversation.kind === 'session' &&
    currentSession !== null &&
    currentSession.mainChat !== true
      ? currentSession
      : null;
  const chatShown = page === null && !projectShown;
  const menuChats = recentSessions(sessions, MAX_MENU_CHATS, false);
  // The open chat is always in the menu, so the menu says where you are.
  if (
    sideThread &&
    !menuChats.some((chat) => sessionKey(chat) === sessionKey(sideThread))
  )
    menuChats.splice(MAX_MENU_CHATS - 1, 1, sideThread);
  // Names what is on screen: in the bar's middle, or to screen readers only
  // while messages run behind it.
  const placeName = projectShown
    ? 'Projects'
    : page !== null
      ? 'Settings'
      : (sideThread?.title ??
        (lastConversation.kind === 'session' && !currentSession
          ? 'Chat'
          : 'Main chat'));
  const statusSignals = {
    online: connection === 'online',
    presence,
    workingHelpers,
    waitingForAnswer: Boolean(presenceSignals.waitingRunIds?.length),
  };

  useResetOnChange([route], () => {
    if (route.kind === 'session' || route.kind === 'home')
      setVisitedConversation(route);
    setDrawerOpen(false);
  });

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'k' &&
        !event.isComposing
      ) {
        if (document.querySelector('[aria-modal="true"]')) return;
        event.preventDefault();
        if (!locked) setCommandsOpen(true);
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [locked]);

  const pages = settingsPages(settingsAgent.name);
  const waiting: SettingsWaiting = {
    permissions: pendingApprovals,
    models: pendingSkills,
  };
  const commandsForMenu = (): StudioCommand[] => [
    ...(projectPage !== null
      ? [
          {
            id: 'projects',
            icon: <FolderIcon size={15} />,
            title: 'Projects',
            description: 'Shared work across selected agents',
            group: 'Navigate',
            run: () => navigate({ kind: 'project', projectId: null }),
          },
        ]
      : []),
    {
      id: 'new-chat',
      title: 'Main chat',
      description: 'Resume your ongoing conversation',
      group: 'Navigate',
      run: newChat,
    },
    {
      id: 'agents',
      icon: <AgentsIcon size={15} />,
      title: 'Manage agents',
      description: 'Check each agent’s model, access and recent activity',
      group: 'Navigate',
      run: () => navigate({ kind: 'page', page: 'agents' }),
    },
    {
      id: 'review-approvals',
      title: 'Review tool approvals',
      description:
        pendingApprovals > 0
          ? `${pendingApprovals} waiting for you`
          : 'Nothing is waiting',
      group: 'Navigate',
      run: () => navigate({ kind: 'page', page: 'permissions' }),
    },
    ...(onExportConversation
      ? [
          {
            id: 'export-conversation',
            icon: <DownloadIcon size={15} />,
            title: 'Export this conversation',
            description: 'Download it as Markdown',
            group: 'Conversation',
            run: onExportConversation,
          },
        ]
      : []),
    ...(onShareConversation
      ? [
          {
            id: 'share-conversation',
            title: 'Share this conversation',
            description: 'Read-only access for someone you choose',
            group: 'Conversation',
            run: onShareConversation,
          },
        ]
      : []),
    ...pages.map((item) => ({
      id: item.id,
      icon: <PhosphorIcon name={item.icon} />,
      title: item.label,
      description: 'Settings',
      words: `Go to ${item.label}`,
      group: 'Settings',
      run: () => navigate({ kind: 'page', page: item.id }),
    })),
    ...SETTINGS_SHORTCUTS.filter(
      (item) => item.section !== 'workspace' || companyName !== null,
    ).map((item) => ({
      id: `settings:${item.page}/${item.section}`,
      icon: (
        <PhosphorIcon
          name={
            pages.find((entry) => entry.id === item.page)?.icon ?? 'settings'
          }
        />
      ),
      title: item.title,
      description: item.description,
      words: item.keywords,
      group: 'Settings',
      run: () =>
        navigate({ kind: 'page', page: item.page, section: item.section }),
    })),
    ...(onOpenSession
      ? recentSessions(sessions, MAX_SESSION_COMMANDS, true).map((session) => ({
          id: `session:${sessionKey(session)}`,
          icon: <HistoryIcon size={15} />,
          title: session.title,
          description: 'Open this conversation',
          group: 'Sessions',
          run: () => onOpenSession(session),
        }))
      : []),
    ...(onPickPrompt
      ? PROMPT_LIBRARY.map((prompt) => ({
          id: prompt.id,
          title: prompt.title,
          description: prompt.description,
          group: prompt.category,
          run: () => {
            if (page !== null || projectShown) openConversation();
            onPickPrompt(prompt.prompt);
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLTextAreaElement>('[data-workspace-composer]')
                ?.focus(),
            );
          },
        }))
      : []),
  ];

  const pageLabel =
    page === 'agents'
      ? 'Agents'
      : page === 'new-agent'
        ? 'New agent'
        : page === 'settings'
          ? 'Settings'
          : (pages.find((item) => item.id === page)?.label ?? null);

  return (
    <HeaderContextProvider>
      <div
        className="studio-shell companion-shell scenic-shell friendly-shell relative z-[1] flex min-h-0 flex-1 flex-col"
        data-presence={page === null ? presence : 'calm'}
        inert={commandsOpen || drawerShown || undefined}
        aria-hidden={commandsOpen || drawerShown || undefined}
      >
        {!import.meta.env.DEV && page !== 'system' && !locked && (
          <AnimaUpdateNotice />
        )}
        <div className="studio-frame relative flex min-h-0 flex-1">
          <main className="studio-main workspace-mobile-safe relative min-h-0 min-w-0 flex-1">
            <header
              className="studio-topbar scenic-topbar"
              data-chat={chatShown || undefined}
            >
              <AgentSwitcher
                agent={mainAgent}
                agents={agents}
                online={connection === 'online'}
                status={
                  // Messages run behind the bar's middle: a quiet agent
                  // gives its status line to the open chat's name.
                  chatShown &&
                  sideThread &&
                  connection === 'online' &&
                  presence === 'calm'
                    ? sideThread.title
                    : agentStatusText({
                        ...statusSignals,
                        compact: !desktopNavigation,
                      })
                }
                busy={presence !== 'calm'}
                presence={presence}
                locked={locked}
                inMainChat={placeName === 'Main chat' && !sideThread}
                onOpenMainChat={newChat}
                chats={onOpenSession ? menuChats : []}
                activeChat={
                  chatShown && sideThread ? sessionKey(sideThread) : null
                }
                onOpenChat={onOpenSession}
                onSeeAllChats={
                  sidebar !== null ? () => setDrawerOpen(true) : undefined
                }
                onOpenProjects={
                  projectPage !== null
                    ? () => navigate({ kind: 'project', projectId: null })
                    : undefined
                }
                onOpenMemory={() => navigate({ kind: 'page', page: 'memory' })}
                onOpenSettings={() =>
                  navigate({
                    kind: 'page',
                    page:
                      typeof window.matchMedia !== 'function' ||
                      window.matchMedia(WIDE_SETTINGS_QUERY).matches
                        ? 'you'
                        : 'settings',
                  })
                }
                place={
                  projectShown
                    ? 'projects'
                    : page === 'memory'
                      ? 'memory'
                      : page !== null
                        ? 'settings'
                        : null
                }
                workspaceName={companyName}
                hasWorkspacePicture={hasAvatar}
                onSelect={onSelectAgent}
                onNewAgent={() => navigate({ kind: 'page', page: 'new-agent' })}
                menuTriggerRef={sessionsButtonRef}
              />
              <div className="scenic-place">
                {/* The projects page has its own top heading. */}
                {projectShown ? (
                  <p>{placeName}</p>
                ) : (
                  <h1
                    className={chatShown ? 'sr-only' : undefined}
                    title={chatShown ? undefined : placeName}
                  >
                    {placeName}
                  </h1>
                )}
                {chatShown && <HeaderContextLine />}
              </div>
              <nav className="studio-topbar-actions" aria-label="Console">
                {inbox ? (
                  <InboxButton inbox={inbox} />
                ) : (
                  pendingApprovals > 0 && (
                    <button
                      type="button"
                      className="needs-you-button"
                      aria-label={`Approvals, ${pendingApprovals} waiting`}
                      onClick={() =>
                        navigate({ kind: 'page', page: 'permissions' })
                      }
                    >
                      <i aria-hidden />
                      {pendingApprovals} waiting
                    </button>
                  )
                )}
                {!chatShown && (
                  <button
                    type="button"
                    aria-label={
                      projectShown ? 'Close projects' : 'Close settings'
                    }
                    aria-describedby={
                      locked && page !== null
                        ? 'settings-window-locked'
                        : undefined
                    }
                    disabled={locked && page !== null}
                    onClick={openConversation}
                  >
                    <PhosphorIcon name="close" />
                    <span>
                      {projectShown ? 'Close projects' : 'Close settings'}
                    </span>
                  </button>
                )}
                {chatShown && <HeaderOptionsSlot />}
                {(page === null || docked) && (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => setCommandsOpen(true)}
                    aria-label="Search"
                    aria-keyshortcuts={isMacPlatform() ? 'Meta+K' : 'Control+K'}
                    title={`Search everything (${isMacPlatform() ? '⌘K' : 'Ctrl K'})`}
                  >
                    <SearchIcon size={16} />
                    <span>Search</span>
                  </button>
                )}
              </nav>
            </header>
            <div className="studio-view">
              {/* Keep the conversation mounted so drafts and scroll survive page visits. */}
              <div
                className="companion-chat-panel"
                hidden={(page !== null && !docked) || projectShown}
                data-docked={docked || undefined}
                inert={(docked && locked) || undefined}
              >
                {conversation}
              </div>
              {projectShown && projectPage}
              {page !== null && (
                <section
                  ref={settingsRef}
                  className="settings-window settings-view"
                  data-page={page}
                  aria-label="Settings"
                >
                  <div className="settings-view-column">
                    {isSettingsPage(page) && (
                      <SettingsNavigation
                        page={page}
                        workspace={companyName !== null}
                        helper={settingsAgent.workspaceRole === 'helper'}
                        agentName={settingsAgent.name}
                        navigate={navigate}
                        waiting={waiting}
                        locked={locked}
                      />
                    )}
                    <div className="settings-view-head">
                      <h2 tabIndex={-1}>{pageLabel}</h2>
                      {PAGE_INTROS[page] && (
                        <p>{PAGE_INTROS[page](settingsAgent.name)}</p>
                      )}
                      {locked && (
                        <span id="settings-window-locked" className="sr-only">
                          Settings stay on this page until the change finishes.
                        </span>
                      )}
                    </div>
                    <div className="settings-window-page">
                      {page === 'settings' ? (
                        <SettingsIndex
                          agentName={settingsAgent.name}
                          workspace={companyName !== null}
                          helper={settingsAgent.workspaceRole === 'helper'}
                          navigate={navigate}
                          now={settingsNow}
                          waiting={waiting}
                          locked={locked}
                        />
                      ) : page === 'new-agent' ? (
                        newAgent
                      ) : page === 'agents' ? (
                        <AgentsView
                          agents={agents}
                          activeAgentId={mainAgent.id}
                          locked={locked}
                          onCreateAgent={
                            newAgent
                              ? () =>
                                  navigate({ kind: 'page', page: 'new-agent' })
                              : undefined
                          }
                          onSelectAgent={(id) => {
                            onSelectAgent?.(id);
                            openConversation();
                          }}
                        />
                      ) : (
                        settings[page]
                      )}
                    </div>
                  </div>
                </section>
              )}
            </div>
          </main>
        </div>
      </div>
      {drawerShown && (
        <SessionDrawer
          onClose={() => setDrawerOpen(false)}
          onClosed={onChatListClosed}
          onNewChat={() => {
            setDrawerOpen(false);
            newChat();
          }}
        >
          {sidebar}
        </SessionDrawer>
      )}
      {commandsOpen && (
        <CommandMenu
          commands={commandsForMenu()}
          close={() => setCommandsOpen(false)}
          searchMessages={searchMessages}
          searchMemories={searchMemories}
          onOpenMessage={onOpenMessage}
          onOpenMemory={
            onOpenMemory ?? (() => navigate({ kind: 'page', page: 'memory' }))
          }
          mainSessionId={sessions.find((session) => session.mainChat)?.id}
        />
      )}
    </HeaderContextProvider>
  );
}

/** Keep the inbox out of the way until it needs the owner's attention. */
function InboxButton({
  inbox,
}: {
  inbox: { count: number; render: (close: () => void) => ReactNode };
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // The chat's "Open Inbox" on a suggested lesson.
  useEffect(() => onOpenInbox(() => setOpen(true)), []);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const [contentClose, setContentClose] = useState(0);
  useLayoutEffect(() => {
    if (contentClose > 0) button.current?.focus();
  }, [contentClose]);
  const close = () => {
    setOpen(false);
    setContentClose((version) => version + 1);
  };
  const waiting = inbox.count > 0;
  if (!waiting && !open) return null;
  return (
    <div ref={root} className="needs-you-anchor">
      {waiting && (
        <button
          ref={button}
          type="button"
          className="needs-you-button"
          aria-label={`Inbox, ${inbox.count} waiting`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <i aria-hidden />
          {inbox.count} waiting
        </button>
      )}
      {open && (
        <div className="needs-you-popover" role="dialog" aria-label="Inbox">
          {inbox.render(close)}
        </div>
      )}
    </div>
  );
}
