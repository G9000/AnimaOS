import { useResetOnChange } from '../../hooks/useResetOnChange';
import { useIntervalClock } from '../../hooks/useClock';
import { useListEdges } from '../../hooks/useListEdges';
import { useMenuButton } from '../../hooks/useMenuButton';
import { Input, InputClear, InputGroup } from '@ui-sdk/react/input';
import {
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import type { Session, SessionKind } from '@animaos/sdk';
import { revealInvisible } from '../../lib/skills';
import { PhosphorIcon } from '../PhosphorIcon';
import { canMoveProjectChat } from '../projects/MoveChatDialog';

import {
  SESSION_KIND_FILTER_LABELS,
  SESSION_KIND_LABELS,
  groupSessions,
  presentKinds,
  sessionKey,
  shouldShowSession,
} from '../../lib/session-groups';

/** Typing settles this long before the list is searched. */
export const SESSION_SEARCH_DEBOUNCE_MS = 250;

export interface SessionSidebarProps {
  sessions: readonly Session[];
  agents?: readonly { id: string; name: string }[];
  /** `sessionKey` of the open session. */
  activeKey: string | null;
  query: string;
  onQueryChange: (query: string) => void;
  showArchived: boolean;
  onShowArchivedChange: (show: boolean) => void;
  error?: string | null;
  loading?: boolean;
  now?: Date;
  /** Whether an older page (`useCompanionSessions`' `loadMore`) remains. */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onOpen: (session: Session) => void;
  onRename: (session: Session, title: string) => Promise<boolean>;
  /** Resolves true once the change is saved, false when it failed. */
  onArchive: (session: Session, archived: boolean) => Promise<boolean>;
  onExport: (session: Session) => Promise<void>;
  /** Resolves true once the session is deleted, false when it failed. */
  onDelete: (session: Session) => Promise<boolean>;
  onMoveToProject?: (session: Session) => void;
}

type RowActions = Pick<
  SessionSidebarProps,
  | 'onOpen'
  | 'onRename'
  | 'onArchive'
  | 'onExport'
  | 'onDelete'
  | 'onMoveToProject'
>;

function rowLabel(session: Session, participants: string | null): string {
  return [
    session.title,
    participants,
    session.activeRuns > 0 ? 'working' : null,
    session.pendingApprovals > 0 ? 'needs approval' : null,
    session.unread ? 'unread' : null,
  ]
    .filter(Boolean)
    .join(', ');
}

function placeMenu(popup: HTMLElement) {
  const row = popup.closest('.session-row');
  const list = row?.closest('.session-list');
  if (!row || !list) return;
  const edges = list.getBoundingClientRect();
  const trigger = row.getBoundingClientRect();
  const height = popup.getBoundingClientRect().height;
  const above =
    edges.bottom - trigger.bottom < height && trigger.top - edges.top >= height;
  popup.toggleAttribute('data-above', above);
  popup.scrollIntoView?.({ block: 'nearest' });
}

function SessionRow({
  session,
  active,
  actions,
  agentNames,
}: {
  session: Session;
  active: boolean;
  actions: RowActions;
  agentNames?: ReadonlyMap<string, string>;
}) {
  const name = (id: string) => revealInvisible(agentNames?.get(id) ?? id).text;
  const participants =
    session.kind === 'helper' && session.parentAgentId && agentNames
      ? `${name(session.parentAgentId)} → ${name(session.agentId)}`
      : null;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(session.title);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const menu = useMenuButton(menuTriggerRef);
  if (!menu.open && confirmDelete) setConfirmDelete(false);
  const cancelRename = () => {
    if (saving) return;
    setRenaming(false);
    setTitle(session.title);
    menuTriggerRef.current?.focus();
  };

  const { ref: openMenu } = menu.menuProps;
  const attachMenu = useCallback(
    (popup: HTMLDivElement) => {
      const closeMenu = openMenu(popup);
      placeMenu(popup);
      if (confirmDelete) popup.querySelector('button')?.focus();
      return closeMenu;
    },
    [openMenu, confirmDelete],
  );

  return (
    <div
      className="session-row"
      ref={rowRef}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          renaming &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          cancelRename();
        }
      }}
    >
      {renaming ? (
        <form
          className="flex min-w-0 flex-1 items-center gap-1"
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving || !title.trim()) return;
            setSaving(true);
            try {
              if (await actions.onRename(session, title.trim())) {
                setRenaming(false);
                if (rowRef.current?.contains(document.activeElement)) {
                  menuTriggerRef.current?.focus();
                }
              }
            } finally {
              setSaving(false);
            }
          }}
        >
          <input
            className="session-rename"
            aria-label={`Rename ${session.title}`}
            value={title}
            maxLength={120}
            autoFocus
            onFocus={({ currentTarget }) => {
              currentTarget.select();
              currentTarget.scrollLeft = 0;
            }}
            readOnly={saving}
            onChange={(event) => setTitle(event.target.value)}
          />
          <button
            type="submit"
            className="ui-button is-primary"
            disabled={!title.trim()}
            aria-disabled={saving || undefined}
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </form>
      ) : (
        <button
          type="button"
          data-session-row
          data-session-key={sessionKey(session)}
          className="session-row-button"
          aria-label={rowLabel(session, participants)}
          aria-current={active ? 'page' : undefined}
          title={session.preview ?? session.title}
          onClick={() => actions.onOpen(session)}
        >
          {session.activeRuns > 0 && (
            <span className="session-pulse" aria-hidden />
          )}
          <span className="session-title">
            {session.title}
            {participants && (
              <span
                className="block truncate text-[11px] font-normal text-ink-3"
                aria-hidden
              >
                {participants}
              </span>
            )}
          </span>
          {(session.kind === 'telegram' || session.kind === 'discord') && (
            <span className="session-source" aria-hidden>
              {SESSION_KIND_LABELS[session.kind]}
            </span>
          )}
          {session.origin === 'import' && (
            <span className="session-source" aria-hidden>
              {session.importedFrom?.tool || 'Imported'}
            </span>
          )}
          {session.pendingApprovals > 0 && (
            <span className="session-approval-badge" aria-hidden>
              {session.pendingApprovals}
            </span>
          )}
          {session.unread && (
            <span className="session-unread-dot" aria-hidden />
          )}
        </button>
      )}
      <button
        type="button"
        {...(renaming
          ? {
              ref: menuTriggerRef,
              onClick: cancelRename,
              'aria-disabled': saving || undefined,
            }
          : menu.triggerProps)}
        className="session-row-actions"
        aria-label={renaming ? 'Cancel rename' : `Actions for ${session.title}`}
      >
        <PhosphorIcon name={renaming ? 'close' : 'more'} />
      </button>
      {menu.open && (
        <div
          {...menu.menuProps}
          ref={attachMenu}
          className="session-menu"
          aria-label={`${session.title} actions`}
        >
          {confirmDelete ? (
            <div className="session-delete">
              <strong>Delete “{session.title}”?</strong>
              <p id={`${menu.menuProps.id}-effect`}>
                Messages are deleted. Saved memories are kept.
              </p>
              <div className="ui-dialog-actions">
                <button
                  type="button"
                  role="menuitem"
                  className="ui-button"
                  onClick={menu.close}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="ui-button is-danger"
                  aria-describedby={`${menu.menuProps.id}-effect`}
                  onClick={() => {
                    menu.close();
                    void actions.onDelete(session);
                  }}
                >
                  {session.kind === 'chat' ? 'Delete chat' : 'Delete session'}
                </button>
              </div>
            </div>
          ) : (
            <>
              {actions.onMoveToProject && canMoveProjectChat(session) && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    menu.close();
                    actions.onMoveToProject?.(session);
                  }}
                >
                  <PhosphorIcon name="folder" size={16} />
                  Move to project
                </button>
              )}
              {session.capabilities.rename && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    menu.close();
                    setTitle(session.title);
                    setRenaming(true);
                  }}
                >
                  <PhosphorIcon name="pencil" />
                  Rename
                </button>
              )}
              {session.capabilities.archive && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    menu.close();
                    void actions.onArchive(session, !session.archived);
                  }}
                >
                  <PhosphorIcon name={session.archived ? 'return' : 'inbox'} />
                  {session.archived ? 'Unarchive' : 'Archive'}
                </button>
              )}
              {session.capabilities.export && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    menu.close();
                    void actions.onExport(session);
                  }}
                >
                  <PhosphorIcon name="download" />
                  Export Markdown
                </button>
              )}
              {session.capabilities.delete && (
                <button
                  type="button"
                  role="menuitem"
                  className="is-danger"
                  onClick={() => setConfirmDelete(true)}
                >
                  <PhosphorIcon name="trash" />
                  Delete
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function plainKey(event: KeyboardEvent) {
  return !(
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  );
}

function moveBetweenRows(
  event: KeyboardEvent<HTMLDivElement>,
  search: HTMLInputElement | null,
) {
  if (!plainKey(event)) return;
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[data-session-row]',
    ),
  );
  const index = rows.findIndex((row) => row === document.activeElement);
  if (index === -1) return;
  event.preventDefault();
  if (event.key === 'Home') rows[0]?.focus();
  if (event.key === 'End') rows.at(-1)?.focus();
  if (event.key === 'ArrowDown') rows[index + 1]?.focus();
  if (event.key === 'ArrowUp') (rows[index - 1] ?? search)?.focus();
}

/** The sessions list of the sidebar and the mobile drawer (spec §15.1). */
export function SessionSidebar({
  sessions: listed,
  agents,
  activeKey,
  query,
  onQueryChange,
  showArchived,
  onShowArchivedChange,
  error = null,
  loading = false,
  now,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  ...actions
}: SessionSidebarProps) {
  const agentNames = useMemo(
    () =>
      agents
        ? new Map(agents.map((agent) => [agent.id, agent.name]))
        : undefined,
    [agents],
  );
  // An automation's check-in thread is not a place to go: its words are in
  // the main chat.
  const sessions = useMemo(() => listed.filter(shouldShowSession), [listed]);
  const [text, setText] = useState(query);
  const [kind, setKind] = useState<SessionKind | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const [listRef, attachList] = useListEdges(
    '.session-row, .session-group-label',
  );
  const searchRef = useRef<HTMLInputElement>(null);
  // D5 (Delete), R4 (Archive/Unarchive): the row and its position are gone
  // once the list drops it, so the target to focus afterward — a sibling
  // row, found before the action — is captured up front and resolved once
  // `sessions` actually drops the key.
  const pendingRemovalRef = useRef<{
    key: string;
    target: HTMLElement | null;
  } | null>(null);
  useResetOnChange([query], () => setText(query));
  useEffect(() => {
    if (text === query) return;
    if (!text) {
      onQueryChange('');
      return;
    }
    const timer = window.setTimeout(
      () => onQueryChange(text),
      SESSION_SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [text, query, onQueryChange]);
  useEffect(() => {
    const pending = pendingRemovalRef.current;
    if (!pending) return;
    if (sessions.some((session) => sessionKey(session) === pending.key)) return;
    pendingRemovalRef.current = null;
    // Only focus the removal dropped is moved: it sits on the body, or on a
    // container around the list that caught it (the mobile drawer's panel).
    // Focus the owner has taken elsewhere meanwhile stays where it is.
    const active = document.activeElement;
    const nav = navRef.current;
    if (active && nav && !active.contains(nav)) return;
    const target = pending.target;
    if (target && target.isConnected) target.focus();
    else searchRef.current?.focus();
  }, [sessions]);

  /** The row to focus once `key`'s row leaves the list: the next row outside
   *  its own list item (a chat's helpers remount at the top level once it
   *  goes, R4), or else the previous row. */
  const rowAfterRemoval = (key: string): HTMLElement | null => {
    const rows = listRef.current
      ? Array.from(
          listRef.current.querySelectorAll<HTMLElement>('[data-session-row]'),
        )
      : [];
    const index = rows.findIndex((row) => row.dataset.sessionKey === key);
    if (index === -1) return null;
    const item = rows[index].closest('li');
    const next = rows
      .slice(index + 1)
      .find((row) => !(item && item.contains(row)));
    return next ?? rows[index - 1] ?? null;
  };
  /** Runs an action that takes the row out of the current list (Delete, or
   *  Archive/Unarchive once the refresh lands) and remembers where focus goes
   *  then; a failed action leaves the row, so nothing stays armed (R4). */
  const removing = (
    session: Session,
    action: () => Promise<boolean>,
  ): Promise<boolean> => {
    const key = sessionKey(session);
    const pending = { key, target: rowAfterRemoval(key) };
    pendingRemovalRef.current = pending;
    const settle = (done: boolean) => {
      if (!done && pendingRemovalRef.current === pending)
        pendingRemovalRef.current = null;
      return done;
    };
    return action().then(settle, (caught: unknown) => {
      settle(false);
      throw caught;
    });
  };
  const wrappedActions: RowActions = {
    ...actions,
    onArchive: (session, archived) =>
      removing(session, () => actions.onArchive(session, archived)),
    onDelete: (session) => removing(session, () => actions.onDelete(session)),
  };

  const kinds = presentKinds(sessions);
  const hasKindChoices = kinds.length > 1 || kinds.includes('helper');
  if (kind && !kinds.includes(kind)) kinds.push(kind);
  const pending = text !== query || loading;
  const resetList = () => {
    if (listRef.current) listRef.current.scrollTop = 0;
  };
  const changeKind = (next: SessionKind | null) => {
    resetList();
    setKind(next);
    if (!next && !hasKindChoices) searchRef.current?.focus();
  };
  const visible = kind
    ? sessions.filter((session) => session.kind === kind)
    : sessions;
  const minute = useIntervalClock(now === undefined ? 60_000 : null);
  const groups = groupSessions(visible, now ?? new Date(minute), kind === null);
  const emptyMessage = () => {
    if (pending) return text.trim() ? 'Searching…' : 'Loading chats…';
    if (error) return null;
    if (kind && sessions.length) return 'No matches for this filter.';
    if (query.trim()) return 'No sessions match.';
    return showArchived ? 'No archived sessions.' : 'No chats yet.';
  };

  return (
    <nav className="session-sidebar" aria-label="Sessions" ref={navRef}>
      <InputGroup className="session-search">
        <PhosphorIcon name="search" />
        <Input
          type="search"
          ref={searchRef}
          aria-label="Search sessions"
          aria-busy={pending || undefined}
          placeholder="Search chats…"
          value={text}
          onChange={(event) => {
            resetList();
            setText(event.target.value);
          }}
          onKeyDown={(event) => {
            if (pending || event.key !== 'ArrowDown' || !plainKey(event))
              return;
            const first =
              listRef.current?.querySelector<HTMLButtonElement>(
                '[data-session-row]',
              );
            if (first) {
              event.preventDefault();
              first.focus();
            }
          }}
        />
        <InputClear aria-label="Clear search">
          <PhosphorIcon name="close" />
        </InputClear>
      </InputGroup>
      {(kind || hasKindChoices) && (
        <div className="session-chips" role="group" aria-label="Session kinds">
          <button
            type="button"
            className="session-chip"
            aria-pressed={kind === null}
            onClick={() => changeKind(null)}
          >
            All
          </button>
          {kinds.map((item) => (
            <button
              key={item}
              type="button"
              className="session-chip"
              aria-pressed={kind === item}
              onClick={() => changeKind(item)}
            >
              {item === 'helper'
                ? 'Agent conversations'
                : SESSION_KIND_FILTER_LABELS[item]}
            </button>
          ))}
        </div>
      )}
      <div
        className="session-list"
        ref={attachList}
        onKeyDown={(event) => moveBetweenRows(event, searchRef.current)}
      >
        {groups.length === 0 ? (
          <p role="status" className="px-2 py-3 text-xs text-ink-3">
            {emptyMessage()}
          </p>
        ) : (
          groups.map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <p className="session-group-label" aria-hidden>
                {group.label}
              </p>
              <ul>
                {group.nodes.map(({ session, helpers }) => (
                  <li key={sessionKey(session)}>
                    <SessionRow
                      session={session}
                      active={activeKey === sessionKey(session)}
                      actions={wrappedActions}
                      agentNames={agentNames}
                    />
                    {helpers.length > 0 && (
                      <ul
                        className="session-children"
                        aria-label={`Helpers of ${session.title}`}
                      >
                        {helpers.map((helper) => (
                          <li key={sessionKey(helper)}>
                            <SessionRow
                              session={helper}
                              active={activeKey === sessionKey(helper)}
                              actions={wrappedActions}
                              agentNames={agentNames}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
        {hasMore && (
          <button
            type="button"
            className="session-load-more"
            aria-label="Load more sessions"
            disabled={loadingMore}
            aria-busy={loadingMore || undefined}
            onClick={() => onLoadMore?.()}
          >
            {loadingMore ? 'Loading more sessions…' : 'Load more sessions'}
          </button>
        )}
      </div>
      <button
        type="button"
        className="session-archived-toggle"
        aria-pressed={showArchived}
        onClick={() => {
          resetList();
          onShowArchivedChange(!showArchived);
        }}
      >
        {showArchived ? 'Hide archived' : 'Show archived'}
      </button>
      {error && (
        <p role="alert" className="px-2 text-xs text-danger">
          {error}
        </p>
      )}
    </nav>
  );
}
