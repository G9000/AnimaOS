import { useLatest } from '../hooks/useLatest';
import { useResetOnChange } from '../hooks/useResetOnChange';
import { SettingsArtwork } from './PixelArt';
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
import type { HashPage, HashRoute, Navigate } from '../lib/hash-route';
import type { AgentDetail } from '../lib/types';
import { AgentPresence } from './AgentPresence';
import { AgentAvatar } from './AgentAvatar';
import {
  SettingsSidebar,
  DestinationNavigation,
  SETTINGS_DESTINATIONS,
  SETTINGS_PAGE_META,
} from './SettingsNavigation';
import { AgentSwitcher } from './AgentSwitcher';
import { AgentsView } from './AgentsView';
import {
  presenceMode,
  usePresenceSignals,
  type PresenceMode,
} from '../lib/presence';
import { WorkspaceHub } from './WorkspaceHub';
import { WorkspaceFiles } from './WorkspaceFiles';
import { WorkspaceCapabilities } from './WorkspaceCapabilities';
import { CommandMenu, type StudioCommand } from './CommandMenu';
import { PROMPT_LIBRARY } from '../lib/prompt-library';
import { sessionKey, shouldShowSession } from '../lib/session-groups';
import {
  ChevronIcon,
  DownloadIcon,
  FolderIcon,
  GearIcon,
  GlobeIcon,
  HistoryIcon,
  InboxIcon,
  SearchIcon,
  XIcon,
} from './icons';
import { ImportConversationDialog } from './sessions/ImportConversationDialog';
import { onOpenInbox } from '../lib/inbox-events';
import { HeaderContextProvider } from '../lib/header-context';
import { HeaderContextLine } from './HeaderContextLine';
import { AppearancePage } from './AppearancePage';
import { AgentFilesPanel } from './AgentFilesPanel';
import { SettingsSection } from './settings/SettingsKit';
import { NotificationsPage } from './NotificationsPage';
import { accentHex, useDocumentAppearance } from '../lib/appearance-preferences';

/** Pages this release renders; the other hash pages open the conversation
 *  until their milestones build them. */
export const AVAILABLE_PAGES = [
  'agents',
  'new-agent',
  'profile',
  'model',
  'appearance',
  'notifications',
  'runtime',
  'approvals',
  'automations',
  'memory',
  'skills',
  'work',
  'files',
  'connectors',
  'usage',
  'logs',
  'health',
  'capabilities',
] as const satisfies readonly HashPage[];
export type AvailablePage = (typeof AVAILABLE_PAGES)[number];

/** Session titles the command menu offers, newest activity first. */
export const MAX_SESSION_COMMANDS = 50;

export function availablePage(route: HashRoute): AvailablePage | null {
  return route.kind === 'page' &&
    (AVAILABLE_PAGES as readonly HashPage[]).includes(route.page)
    ? (route.page as AvailablePage)
    : null;
}

const ignoreWorkspaceAvatarChange = async () => undefined;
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
  onNewChat,
  onImport,
}: {
  children: ReactNode;
  onClose: () => void;
  onNewChat: () => void;
  /** Opens the dialog that imports a Claude Code or Codex conversation. */
  onImport?: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useLatest(onClose);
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
      if (event.defaultPrevented) return;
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
      <div
        ref={panel}
        tabIndex={-1}
        className="session-drawer-panel"
      >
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
        {onImport && (
          <button
            type="button"
            className="session-drawer-import"
            onClick={onImport}
          >
            <DownloadIcon size={14} />
            Import from Claude Code or Codex
          </button>
        )}
      </div>
      <div className="session-drawer-backdrop" aria-hidden onClick={onClose} />
    </div>
  );
}

function routeSession(
  route: HashRoute,
  sessions: readonly Session[],
): Session | null {
  if (route.kind !== 'session') return null;
  return (
    sessions.find(
      (session) =>
        session.id === route.sessionId &&
        (!route.agentId || session.agentId === route.agentId),
    ) ?? null
  );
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
  if (waitingForAnswer) return compact ? 'Needs reply' : 'Waiting for your answer';
  if (presence === 'speaking') return 'Speaking';
  if (presence === 'attention') return compact ? 'Needs OK' : 'Waiting for your OK';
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
  connectors = null,
  chatTools = null,
  builtinTools = null,
  approvals = null,
  automations = null,
  skills = null,
  memory = null,
  usage = null,
  logs = null,
  health = null,
  pendingApprovals = 0,
  pendingSkills = 0,
  sessions = [],
  onOpenSession,
  workspaceState = null,
  profile = null,
  model = null,
  runtime = null,
  locked = false,
  onChangeWorkspaceAvatar = ignoreWorkspaceAvatarChange,
  onPickPrompt,
  onNewChat,
  onSelectAgent,
  newAgent = null,
  searchMessages,
  searchMemories,
  onOpenMessage,
  inbox = null,
  onOpenReport,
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
  connectors?:
    ReactNode | ((mode: 'connections' | 'tools') => ReactNode) | null;
  /** Readiness for the actual open chat, even when filtered out of History. */
  chatTools?: ReactNode | null;
  /** Built-in tool permissions. */
  builtinTools?: ReactNode | null;
  /** The Approvals page, shown at `#/approvals` as Permissions. */
  approvals?: ReactNode | null;
  /** The Automations page, shown at `#/automations`. */
  automations?: ReactNode | null;
  /** The Skills page, shown at `#/skills`. */
  skills?: ReactNode | null;
  /** The Memory page, shown at `#/memory`. */
  memory?: ReactNode | null;
  /** The Usage page, shown at `#/usage`. */
  usage?: ReactNode | null;
  /** The Logs page, shown at `#/logs`. */
  logs?: ReactNode | null;
  /** The Health page, shown at `#/health` as Diagnostics. */
  health?: ReactNode | null;
  /** Approvals waiting for the owner, for the destination's badge. */
  pendingApprovals?: number;
  /** Skill drafts waiting for the owner, for the Skills destination badge. */
  pendingSkills?: number;
  /** The listed sessions the command menu and thread button use. */
  sessions?: readonly Session[];
  onOpenSession?: (session: Session) => void;
  workspaceState?: DaemonWorkspaceState | null;
  /** The companion's own settings pages: identity, model, and runtime. */
  profile?: ReactNode | null;
  model?: ReactNode | null;
  runtime?: ReactNode | null;
  /** Holds the Settings window on its page while a save or reset settles. */
  locked?: boolean;
  onChangeWorkspaceAvatar?: (file: File) => Promise<void>;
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
  /** Switches the conversation to another companion. */
  onSelectAgent?: (agentId: string) => void;
  /** Existing companion setup, opened by the agent dropdown. */
  newAgent?: ReactNode;
  /** The "Needs you" inbox: how many things wait, and its panel. */
  inbox?: {
    count: number;
    render: (close: () => void) => ReactNode;
  } | null;
  /** Opens the weekly report. */
  onOpenReport?: () => void;
  /** Downloads the conversation on screen as Markdown; absent when it
   *  cannot be exported. */
  onExportConversation?: () => void;
  /** Opens who may read this chat. */
  onShareConversation?: () => void;
}) {
  const page = availablePage(route);
  const projectShown = route.kind === 'project';
  const connectorContent =
    typeof connectors === 'function'
      ? connectors(page === 'capabilities' ? 'tools' : 'connections')
      : connectors;
  const appearance = useDocumentAppearance();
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
  const [settingsQuery, setSettingsQuery] = useState('');
  const settingsSearchRef = useRef<HTMLInputElement>(null);
  const settingsPageRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (settingsPageRef.current) settingsPageRef.current.scrollTop = 0;
  }, [page, settingsAgent.id]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const desktopNavigation = useDesktopNavigation();
  const drawerShown = drawerOpen && sidebar !== null;
  const sessionsButtonRef = useRef<HTMLButtonElement>(null);
  const historyOpener = useRef<HTMLButtonElement | null>(null);
  const drawerWasShown = useRef(false);
  useEffect(() => {
    if (drawerWasShown.current && !drawerShown) {
      const opener = historyOpener.current;
      (opener?.isConnected ? opener : sessionsButtonRef.current)?.focus();
      historyOpener.current = null;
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
  const currentSession = routeSession(lastConversation, sessions);
  // One main chat (OpenClaw-style): everything else is a side thread you
  // visit and leave.
  const sideThread =
    lastConversation.kind === 'session' &&
    currentSession !== null &&
    currentSession.mainChat !== true
      ? currentSession
      : null;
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
    setSettingsQuery('');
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
        if (page !== null && desktopNavigation) {
          settingsSearchRef.current?.focus();
          settingsSearchRef.current?.select();
        } else {
          setCommandsOpen(true);
        }
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [page, desktopNavigation]);

  const commands: StudioCommand[] = [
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
      id: 'review-approvals',
      title: 'Review tool approvals',
      description:
        pendingApprovals > 0
          ? `${pendingApprovals} waiting for you`
          : 'Nothing is waiting',
      group: 'Navigate',
      run: () => navigate({ kind: 'page', page: 'approvals' }),
    },
    ...(onOpenReport
      ? [
          {
            id: 'weekly-report',
            title: 'Weekly report',
            description: 'What it did this week, what it cost, what went wrong',
            group: 'Navigate',
            run: onOpenReport,
          },
        ]
      : []),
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
    ...SETTINGS_DESTINATIONS.map((item) => ({
      id: item.page,
      icon: item.icon,
      title: `Go to ${item.label}`,
      description: `Open ${item.label.toLowerCase()}`,
      group: 'Settings',
      run: () => navigate({ kind: 'page', page: item.page }),
    })),
    ...(onOpenSession
      ? sessions
          .filter((session) => !session.archived && shouldShowSession(session))
          .slice(0, MAX_SESSION_COMMANDS)
          .map((session) => ({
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
        : page
          ? (SETTINGS_DESTINATIONS.find((item) => item.page === page)?.label ??
            null)
          : null;

  return (
    <HeaderContextProvider>
      <div
        className="studio-shell companion-shell scenic-shell friendly-shell relative z-[1] flex min-h-0 flex-1 flex-col"
        data-presence={page === null ? presence : 'calm'}
        inert={commandsOpen || drawerShown || undefined}
        aria-hidden={commandsOpen || drawerShown || undefined}
      >
        <div className="studio-frame relative flex min-h-0 flex-1">
          <main className="studio-main workspace-mobile-safe relative min-h-0 min-w-0 flex-1">
            <header
              className="studio-topbar scenic-topbar"
              data-chat={(page === null && !projectShown) || undefined}
            >
              <div className="scenic-identity">
                {sideThread && !projectShown && page === null && (
                  <button
                    type="button"
                    className="scenic-back"
                    aria-label="Main chat"
                    title="Main chat"
                    onClick={newChat}
                  >
                    <ChevronIcon size={12} className="rotate-90" />
                    <span>Main chat</span>
                  </button>
                )}
                <AgentSwitcher
                  agent={mainAgent}
                  agents={agents}
                  online={connection === 'online'}
                  status={agentStatusText(statusSignals)}
                  compactStatus={desktopNavigation ? undefined : agentStatusText({ ...statusSignals, compact: true })}
                  busy={presence !== 'calm'}
                  locked={locked}
                  onSelect={onSelectAgent}
                  onNewAgent={() =>
                    navigate({ kind: 'page', page: 'new-agent' })
                  }
                  onManageAgents={() =>
                    navigate({ kind: 'page', page: 'agents' })
                  }
                  title={page === null && !projectShown ? sideThread?.title : undefined}
                  subtitle={
                    sideThread
                      ? sideThread.kind === 'telegram'
                        ? 'Telegram chat'
                        : sideThread.kind === 'discord'
                          ? 'Discord chat'
                          : 'Side thread'
                      : undefined
                  }
                  needsYou={(inbox?.count ?? 0) > 0}
                  presence={page === null ? presence : 'calm'}
                  appearanceAccent={accentHex(appearance)}
                  onOpenConversations={
                    sidebar !== null ? () => setDrawerOpen(true) : undefined
                  }
                  onImport={() => setImportOpen(true)}
                  onOpenMemory={() =>
                    navigate({ kind: 'page', page: 'memory' })
                  }
                  onOpenSettings={() =>
                    navigate({ kind: 'page', page: 'profile' })
                  }
                  menuTriggerRef={sessionsButtonRef}
                />
              </div>
              {page === null && !projectShown && <HeaderContextLine />}
              <nav className="studio-topbar-actions" aria-label="Console">
                {inbox ? (
                  <InboxButton inbox={inbox} />
                ) : (
                  pendingApprovals > 0 && (
                    <button
                      type="button"
                      className="studio-tool-button scenic-waiting"
                      aria-label={`Approvals, ${pendingApprovals} waiting`}
                      onClick={() =>
                        navigate({ kind: 'page', page: 'approvals' })
                      }
                    >
                      <InboxIcon size={16} />
                      {pendingApprovals} <span>waiting</span>
                    </button>
                  )
                )}
                {projectShown ? (
                  <button
                    type="button"
                    className="studio-tool-button"
                    aria-label="Back to chat"
                    title="Back to chat"
                    onClick={openConversation}
                  >
                    <ChevronIcon size={16} className="rotate-90" />
                    <span>Back to chat</span>
                  </button>
                ) : sidebar !== null && (
                  <button
                    type="button"
                    className="studio-tool-button console-history"
                    aria-label="History"
                    aria-haspopup="dialog"
                    title="Other conversations"
                    disabled={locked}
                    onClick={(event) => {
                      historyOpener.current = event.currentTarget;
                      setDrawerOpen(true);
                    }}
                  >
                    <HistoryIcon size={16} />
                    <span>History</span>
                  </button>
                )}
                {projectPage !== null && !projectShown && (
                  <button
                    type="button"
                    className="studio-tool-button"
                    aria-label="Projects"
                    title="Projects"
                    disabled={locked}
                    onClick={() =>
                      navigate({ kind: 'project', projectId: null })
                    }
                  >
                    <FolderIcon size={16} />
                    <span>Projects</span>
                  </button>
                )}
                <button
                  type="button"
                  className="studio-command-trigger"
                  onClick={() => setCommandsOpen(true)}
                  aria-label="Open command menu"
                  title="Search commands, messages and memories"
                >
                  <SearchIcon size={16} />
                  <span className="studio-command-trigger-label">Search</span>
                  {page === null && <kbd>{isMacPlatform() ? '⌘K' : 'Ctrl K'}</kbd>}
                </button>
                {!page && !projectShown && (
                  <button
                    type="button"
                    className="studio-tool-button console-memory"
                    aria-label="Open memory"
                    title="Memory"
                    disabled={locked}
                    onClick={() => navigate({ kind: 'page', page: 'memory' })}
                  >
                    <PhosphorIcon name="memory" />
                  </button>
                )}
                {page === null && (
                  <button
                    type="button"
                    className="studio-tool-button console-settings"
                    aria-label="Open settings"
                    title="Settings"
                    disabled={locked}
                    onClick={() => navigate({ kind: 'page', page: 'profile' })}
                  >
                    <GearIcon size={16} />
                  </button>
                )}
              </nav>
            </header>
            <div className="studio-view">
              {/* Keep the conversation mounted so drafts and scroll survive page visits. */}
              <div
                className="companion-chat-panel"
                hidden={page !== null || projectShown}
              >
                {conversation}
              </div>
              {projectShown && projectPage}
              {page !== null && (
                <section
                  className="settings-window"
                  data-page={page}
                  aria-label="Settings"
                >
                  {desktopNavigation && (
                    <SettingsSidebar
                      agent={settingsAgent}
                      agents={agents}
                      onSelectAgent={onSelectAgent}
                      onCreateAgent={() =>
                        navigate({ kind: 'page', page: 'new-agent' })
                      }
                      page={page}
                      navigate={navigate}
                      pendingApprovals={pendingApprovals}
                      pendingSkills={pendingSkills}
                      locked={locked}
                      searchRef={settingsSearchRef}
                      query={settingsQuery}
                      onQueryChange={setSettingsQuery}
                    />
                  )}
                  <div className="settings-window-content">
                    <div className="settings-window-head">
                      <div className="settings-heading">
                        {!desktopNavigation && (
                          <DestinationNavigation
                            page={page}
                            navigate={navigate}
                            placement="mobile"
                            pendingApprovals={pendingApprovals}
                            pendingSkills={pendingSkills}
                            locked={locked}
                          />
                        )}
                        <h2
                          className={
                            desktopNavigation || page === 'agents' || page === 'new-agent'
                              ? 'settings-page-title'
                              : 'sr-only'
                          }
                        >
                          {pageLabel}
                        </h2>
                        {page && SETTINGS_PAGE_META[page] && (
                          <span
                            className="settings-scope"
                            data-scope={SETTINGS_PAGE_META[page]?.scope}
                          >
                            {SETTINGS_PAGE_META[page]?.scope === 'agent' ? (
                              <>
                                <AgentAvatar
                                  id={settingsAgent.id}
                                  name={settingsAgent.name}
                                  size={16}
                                />
                                <strong>{settingsAgent.name}</strong>
                                <span className="settings-scope-sub">
                                  · only this agent
                                </span>
                              </>
                            ) : (
                              <>
                                <GlobeIcon size={12} />
                                All agents
                              </>
                            )}
                          </span>
                        )}
                        {page === 'agents' && (
                          <p className="settings-profile-description">
                            Check each agent’s model, access and recent activity.
                          </p>
                        )}
                        {page && SETTINGS_PAGE_META[page] && (
                          <p className="settings-profile-description">
                            {SETTINGS_PAGE_META[page]?.description(
                              settingsAgent.name,
                              mainAgent.name,
                              settingsAgent.workspaceRole === 'helper',
                            )}
                          </p>
                        )}
                      </div>
                      <SettingsArtwork page={page} />
                      {locked && (
                        <span id="settings-window-locked" className="sr-only">
                          Settings stay on this page until the change finishes.
                        </span>
                      )}
                      <button
                        type="button"
                        className="studio-tool-button"
                        aria-label="Open companion chat"
                        title="Back to chat"
                        aria-describedby={
                          locked ? 'settings-window-locked' : undefined
                        }
                        disabled={locked}
                        onClick={openConversation}
                      >
                        <XIcon size={18} />
                      </button>
                    </div>
                    <div className="settings-window-page" ref={settingsPageRef}>
                      {page === 'new-agent' ? (
                        newAgent
                      ) : page === 'agents' ? (
                        <AgentsView
                          agents={agents}
                          activeAgentId={mainAgent.id}
                          locked={locked}
                          onCreateAgent={
                            newAgent
                              ? () => navigate({ kind: 'page', page: 'new-agent' })
                              : undefined
                          }
                          onSelectAgent={(id) => {
                            onSelectAgent?.(id);
                            openConversation();
                          }}
                        />
                      ) : page === 'profile' ? (
                        profile
                      ) : page === 'model' ? (
                        model
                      ) : page === 'appearance' ? (
                        <div className="sk-page settings-appearance-page">
                          <AppearancePage />
                          {/* The workspace's own name and picture, shown in
                              the sidebar: how it looks, so it lives here. */}
                          <SettingsSection
                            id="workspace-identity"
                            className="settings-workspace-identity"
                            title="Workspace name & picture"
                            description="How this workspace shows in the sidebar. Click the picture to change it."
                          >
                            <div className="sk-card workspace-identity-card">
                              <AgentPresence
                                agent={mainAgent}
                                connection={connection}
                                companyName={companyName}
                                placement="sidebar"
                                hasAvatar={hasAvatar}
                                onChangeWorkspaceAvatar={
                                  onChangeWorkspaceAvatar
                                }
                              />
                            </div>
                          </SettingsSection>
                        </div>
                      ) : page === 'notifications' ? (
                        <NotificationsPage />
                      ) : page === 'runtime' ? (
                        runtime
                      ) : page === 'approvals' ? (
                        approvals
                      ) : page === 'automations' ? (
                        automations
                      ) : page === 'memory' ? (
                        memory
                      ) : page === 'skills' ? (
                        skills
                      ) : page === 'usage' ? (
                        usage
                      ) : page === 'logs' ? (
                        logs
                      ) : page === 'health' ? (
                        <div className="sk-page settings-health-page">
                          {health}
                          <div className="settings-form">
                            <AgentFilesPanel agentId={settingsAgent.id} />
                          </div>
                        </div>
                      ) : page === 'connectors' ? (
                        <>
                          <button
                            type="button"
                            className="ui-button"
                            onClick={() => navigate({ kind: 'page', page: 'capabilities' })}
                          >
                            <PhosphorIcon name="tool" />
                            Manage external tools (MCP)
                          </button>
                          {connectorContent}
                        </>
                      ) : page === 'files' ? (
                        <WorkspaceFiles online={connection === 'online'} />
                      ) : page === 'capabilities' ? (
                        <>
                          {chatTools}
                          {builtinTools}
                          <details className="sk-disclosure tools-inventory-details">
                            <summary>
                              Registered tools and runtime details
                            </summary>
                            <WorkspaceCapabilities
                              online={connection === 'online'}
                            />
                          </details>
                          {connectorContent}
                        </>
                      ) : page === 'work' ? (
                        <WorkspaceHub
                          agents={agents}
                          online={connection === 'online'}
                          initialSection="Tasks"
                        />
                      ) : null}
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
          onNewChat={() => {
            setDrawerOpen(false);
            newChat();
          }}
          onImport={() => {
            setDrawerOpen(false);
            setImportOpen(true);
          }}
        >
          {sidebar}
        </SessionDrawer>
      )}
      {importOpen && (
        <ImportConversationDialog
          agentId={mainAgent.id}
          agentName={mainAgent.name}
          onClose={() => setImportOpen(false)}
          onImported={(imported) => {
            setImportOpen(false);
            navigate({
              kind: 'session',
              agentId: mainAgent.id,
              sessionId: imported.sessionId,
            });
          }}
        />
      )}
      {commandsOpen && (
        <CommandMenu
          commands={commands}
          close={() => setCommandsOpen(false)}
          searchMessages={searchMessages}
          searchMemories={searchMemories}
          onOpenMessage={onOpenMessage}
          onOpenMemory={() => navigate({ kind: 'page', page: 'memory' })}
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
          className="studio-tool-button needs-you-button has-items"
          aria-label={`Inbox, ${inbox.count} need you`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <InboxIcon size={16} />
          <span>Needs you</span> {inbox.count}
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
