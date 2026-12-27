import { useResetOnChange } from '../hooks/useResetOnChange';
import { useListEdges } from '../hooks/useListEdges';
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@ui-sdk/react/button';
import type {
  MemorySearchResult,
  SessionMessageSearchHit,
  SessionMessageSearchPage,
} from '@animaos/sdk';
import './sessions/session-continuity.css';
import {
  ArrowRightIcon,
  BoltIcon,
  BrainIcon,
  HistoryIcon,
  ReturnKeyIcon,
  SearchIcon,
  XIcon,
} from './icons';

export interface StudioCommand {
  id: string;
  title: string;
  description: string;
  icon?: ReactNode;
  group: string;
  run: () => void;
  /** More words a search finds it by. */
  words?: string;
}

export function CommandMenu({
  commands,
  close,
  searchMessages,
  searchMemories,
  onOpenMessage,
  onOpenMemory,
  mainSessionId,
}: {
  commands: StudioCommand[];
  close: () => void;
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
  mainSessionId?: string;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const resultsRef = useListEdges(
    '.studio-command-option, .studio-command-heading, .studio-command-subheading, .studio-command-message-heading',
  );
  const id = useId();
  const trimmedQuery = query.trim();
  const [retry, setRetry] = useState(0);
  const [messageRead, setMessageRead] = useState<{
    query: string;
    search: typeof searchMessages;
    memorySearch: typeof searchMemories;
    status: 'loading' | 'ready' | 'failed';
    page: SessionMessageSearchPage;
    memories: MemorySearchResult[];
    messageFailed: boolean;
    memoryFailed: boolean;
  } | null>(null);
  const terms = trimmedQuery.toLowerCase().split(/\s+/);
  const results = commands.filter((command) => {
    const text = `${command.title} ${command.description} ${command.group} ${command.words ?? ''}`.toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  // Callback identity changes with the selected companion/connection. Never
  // expose a prior companion's results while its replacement request starts.
  const currentRead =
    messageRead?.query === trimmedQuery &&
    messageRead.search === searchMessages &&
    messageRead.memorySearch === searchMemories
      ? messageRead
      : null;
  const messageResults =
    currentRead?.status === 'ready' ? currentRead.page.results : [];
  const memoryResults =
    currentRead?.status === 'ready' ? currentRead.memories : [];
  const orderedMessages = mainSessionId
    ? [
        ...messageResults.filter((hit) => hit.sessionId === mainSessionId),
        ...messageResults.filter((hit) => hit.sessionId !== mainSessionId),
      ]
    : messageResults;
  const keys = [
    ...results.map((command) => `command:${command.id}`),
    ...orderedMessages.map((hit) => `message:${hit.sessionId}\u0000${hit.messageId}`),
    ...memoryResults.map((memory) => `memory:${memory.id}`),
  ];
  const totalResults = keys.length;
  const selected = active === null ? 0 : Math.max(0, keys.indexOf(active));
  const hasWorkspaceSearch = Boolean(searchMessages || searchMemories);

  useResetOnChange([trimmedQuery, searchMessages, searchMemories, retry], () => {
    setActive(null);
    setMessageRead(
      trimmedQuery && hasWorkspaceSearch
        ? {
            query: trimmedQuery,
            search: searchMessages,
            memorySearch: searchMemories,
            page: { results: [], hasMore: false },
            memories: [],
            messageFailed: false,
            memoryFailed: false,
            status: 'loading',
          }
        : null,
    );
  });
  useEffect(() => {
    if (!trimmedQuery || (!searchMessages && !searchMemories)) return;
    const controller = new AbortController();
    let current = true;
    const state = {
      query: trimmedQuery,
      search: searchMessages,
      memorySearch: searchMemories,
      page: { results: [], hasMore: false },
      memories: [],
      messageFailed: false,
      memoryFailed: false,
    };
    const timer = setTimeout(() => {
      void Promise.allSettled([
        searchMessages
          ? searchMessages(trimmedQuery, controller.signal)
          : Promise.resolve({ results: [], hasMore: false }),
        searchMemories
          ? searchMemories(trimmedQuery, controller.signal)
          : Promise.resolve([]),
      ]).then(([messageRead, memoryRead]) => {
        if (!current || controller.signal.aborted) return;
        const succeeded =
          (searchMessages !== undefined &&
            messageRead.status === 'fulfilled') ||
          (searchMemories !== undefined &&
            memoryRead.status === 'fulfilled');
        setMessageRead({
          ...state,
          page:
            messageRead.status === 'fulfilled'
              ? messageRead.value
              : { results: [], hasMore: false },
          memories:
            memoryRead.status === 'fulfilled' ? memoryRead.value : [],
          messageFailed:
            searchMessages !== undefined && messageRead.status === 'rejected',
          memoryFailed:
            searchMemories !== undefined && memoryRead.status === 'rejected',
          status: succeeded ? 'ready' : 'failed',
        });
      });
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmedQuery, searchMessages, searchMemories, retry]);

  useEffect(() => {
    const trigger =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    input.current?.focus();
    return () => {
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  useEffect(() => {
    if (selected === 0 && resultsRef.current) {
      resultsRef.current.scrollTop = 0;
      return;
    }
    document
      .getElementById(`${id}-${selected}`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [id, selected, resultsRef]);

  function changeQuery(value: string) {
    if (resultsRef.current) resultsRef.current.scrollTop = 0;
    setQuery(value);
  }

  function choose(command: StudioCommand) {
    close();
    command.run();
  }

  function chooseMessage(hit: SessionMessageSearchHit) {
    close();
    onOpenMessage?.(hit);
  }

  function chooseMemory(hit: MemorySearchResult) {
    close();
    onOpenMemory?.(hit, trimmedQuery);
  }

  function chooseSelected() {
    if (selected < results.length) choose(results[selected]);
    else if (selected < results.length + orderedMessages.length) {
      const hit = orderedMessages[selected - results.length];
      if (hit) chooseMessage(hit);
    } else {
      const hit = memoryResults[selected - results.length - orderedMessages.length];
      if (hit) chooseMemory(hit);
    }
  }

  function resultSummary() {
    if (!hasWorkspaceSearch || !trimmedQuery) {
      return results.length ? null : 'No commands found. Try different words.';
    }
    if (!currentRead || currentRead.status === 'loading') {
      if (searchMessages && searchMemories) return 'Searching messages and memory…';
      return searchMessages ? 'Searching messages…' : 'Searching memory…';
    }
    if (currentRead.status === 'failed') {
      return searchMemories
        ? 'Search is unavailable. Try again.'
        : 'Message search is unavailable. Try again.';
    }
    if (currentRead.messageFailed || currentRead.memoryFailed) {
      return 'Some search results are unavailable.';
    }
    if (!totalResults) return 'No results found. Try different words.';
    if (!messageResults.length && !memoryResults.length) {
      if (searchMessages && searchMemories) return 'No matching messages or memories.';
      return searchMessages ? 'No messages found.' : 'No memories found.';
    }
    if (currentRead.page.hasMore) {
      return 'Showing the newest matches. Narrow your search to find more.';
    }
    return totalResults === 1 ? '1 result found.' : `${totalResults} results found.`;
  }

  const summary = resultSummary();

  return (
    <div
      className="studio-command-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Command menu"
        className="studio-command-menu"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
          if (event.key === 'Tab') {
            const focusable = dialog.current?.querySelectorAll<HTMLElement>(
              'input, button:not([tabindex="-1"])',
            );
            if (!focusable?.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <div className="studio-command-search">
          <span aria-hidden><SearchIcon size={16} /></span>
          <input
            ref={input}
            role="combobox"
            aria-label="Search commands"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={`${id}-results`}
            aria-activedescendant={
              totalResults ? `${id}-${selected}` : undefined
            }
            placeholder={
              hasWorkspaceSearch
                ? 'Search this workspace…'
                : 'Where do you want to go?'
            }
            maxLength={200}
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229)
                return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                if (totalResults)
                  setActive(keys[(selected + step + totalResults) % totalResults]);
              }
              if (event.key === 'Enter' && totalResults > 0) {
                event.preventDefault();
                chooseSelected();
              }
            }}
          />
          {query && (
            <Button
              className="studio-command-clear"
              aria-label="Clear search"
              onClick={() => {
                changeQuery('');
                input.current?.focus();
              }}
            >
              Clear
            </Button>
          )}
          <Button
            className="studio-tool-button"
            aria-label="Close command menu"
            onClick={close}
          >
            <span>Esc</span>
            <XIcon size={16} />
          </Button>
        </div>
        <div
          ref={resultsRef}
          className="studio-command-results"
          role="listbox"
          id={`${id}-results`}
          aria-label={hasWorkspaceSearch ? 'Workspace search results' : 'Commands'}
        >
          {results.map((command, index) => (
            <Fragment key={command.id}>
              {results[index - 1]?.group !== command.group && (
                <div className="studio-command-heading" aria-hidden>
                  {command.group === 'Navigate' ? 'Go to' : command.group}
                </div>
              )}
              <button
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={selected === index}
                id={`${id}-${index}`}
                className="studio-command-option"
                onMouseMove={() => setActive(keys[index])}
                onClick={() => choose(command)}
              >
                <span className="studio-command-symbol" aria-hidden>
                  {command.icon ?? (command.group === 'Navigate' ? (
                    <ArrowRightIcon size={14} />
                  ) : (
                    <BoltIcon size={14} />
                  ))}
                </span>
                <span>
                  <strong>{command.title}</strong>
                  {command.group !== 'Settings' && <small>{command.description}</small>}
                </span>
                <span className="studio-command-group">{command.group}</span>
                <span className="studio-command-enter" aria-hidden>
                  <ReturnKeyIcon size={14} />
                </span>
              </button>
            </Fragment>
          ))}
          {orderedMessages.length > 0 && (
            <div role="group" aria-labelledby={`${id}-messages-heading`}>
              <div
                className="studio-command-message-heading"
                id={`${id}-messages-heading`}
              >
                Messages
              </div>
              {orderedMessages.map((hit, index) => {
                const position = results.length + index;
                const group =
                  mainSessionId && hit.sessionId === mainSessionId
                    ? 'Main chat'
                    : mainSessionId
                      ? 'Elsewhere'
                      : null;
                const previous = orderedMessages[index - 1];
                const previousGroup =
                  previous && mainSessionId
                    ? previous.sessionId === mainSessionId
                      ? 'Main chat'
                      : 'Elsewhere'
                    : null;
                return (
                  <Fragment key={`${hit.sessionId}\u0000${hit.messageId}`}>
                    {group && group !== previousGroup && (
                      <div className="studio-command-subheading">{group}</div>
                    )}
                    <button
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={selected === position}
                      id={`${id}-${position}`}
                      className="studio-command-option"
                      onMouseMove={() => setActive(keys[position])}
                      onClick={() => chooseMessage(hit)}
                    >
                      <span className="studio-command-symbol" aria-hidden>
                        <HistoryIcon size={14} />
                      </span>
                      <span>
                        <strong>{hit.title}</strong>
                        <small className="studio-command-message-snippet">
                          {hit.snippet}
                        </small>
                        <small>
                          {hit.role === 'user'
                            ? 'You'
                            : hit.role === 'assistant'
                              ? 'anima'
                              : 'Tool'}{' '}
                          ·{' '}
                          <time
                            dateTime={new Date(hit.createdAtMs).toISOString()}
                          >
                            {new Date(hit.createdAtMs).toLocaleString()}
                          </time>
                        </small>
                      </span>
                    </button>
                  </Fragment>
                );
              })}
            </div>
          )}
          {memoryResults.length > 0 && (
            <div role="group" aria-label="Memory">
              <div className="studio-command-message-heading">Memory</div>
              {memoryResults.map((memory, index) => {
                const position = results.length + orderedMessages.length + index;
                return (
                  <button
                    key={memory.id}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={selected === position}
                    id={`${id}-${position}`}
                    className="studio-command-option"
                    onMouseMove={() => setActive(keys[position])}
                    onClick={() => chooseMemory(memory)}
                  >
                    <span className="studio-command-symbol" aria-hidden><BrainIcon size={14} /></span>
                    <span>
                      <strong>{memory.agentName} · {memory.type.replace('_', ' ')}</strong>
                      <small className="studio-command-message-snippet">{memory.content}</small>
                      <small>{memory.scope} · {new Date(memory.createdAt).toLocaleDateString()}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {summary && (
          <div className="studio-command-empty" role="status">
            <span>{summary}</span>
            {(currentRead?.messageFailed || currentRead?.memoryFailed) && (
              <Button
                className="studio-tool-button"
                onClick={() => {
                  setRetry((value) => value + 1);
                  input.current?.focus();
                }}
              >
                Search again
              </Button>
            )}
          </div>
        )}
        <footer>
          <span>↑ ↓ Select · Enter Open</span>
          <span>Prompts go into your draft.</span>
        </footer>
      </div>
    </div>
  );
}
