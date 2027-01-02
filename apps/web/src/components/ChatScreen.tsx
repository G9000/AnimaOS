import { useResetOnChange } from '../hooks/useResetOnChange';
import { useLatest } from '../hooks/useLatest';
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Button } from '@ui-sdk/react/button';
import { AgentCharacter } from './character/AgentCharacter';
import { CopyMessage } from './CopyMessage';
import { ConversationStarters, type RecentChats } from './ConversationStarters';
import { SaveToMemory } from './memory/SaveToMemory';
import {
  SecondOpinionAction,
  SecondOpinionNote,
} from './sessions/SecondOpinion';
import type { SecondOpinions } from '../hooks/useSecondOpinions';
import type { SaveOutcome, SavedState } from '../hooks/useSaveToMemory';
import type {
  ActionReceipt,
  SessionSummary,
  WorkspaceFileEntry,
} from '@animaos/sdk';
import type { AgentDetail, ChatMessage } from '../lib/types';
import { AlertIcon, SendIcon, StopIcon } from './icons';
import { PhosphorIcon } from './PhosphorIcon';
import { ReplyDisplay, useReplyPreferences } from '../lib/reply-preferences';
import { MarkdownMessage } from './MarkdownMessage';
import { DiagramCache, type Diagram } from './markdown/diagram';
import { ErrorBanner, formatTime } from './ui-bits';
import {
  ComposerMode,
  type ComposerModeState,
  type ComposerModelState,
} from './ComposerMode';
import { ComposerAdd, type ComposerAction } from './ComposerAdd';
import { ComposerFileMenu } from './ComposerFileMenu';
import {
  useWorkspaceMentions,
  type WorkspaceFileSource,
} from '../hooks/useWorkspaceMentions';
import { useComposerIntents } from '../hooks/useComposerIntents';
import type { ComposerIntent } from '../lib/composer-intents';
import { isMacPlatform } from '../lib/platform';
import {
  buildTranscript,
  isAcceptedBudgetWrapupMessage,
  type TranscriptActions,
  type TranscriptItem,
} from '../lib/transcript';
import { PendingMessage, RunActivity, ToolBlock } from './sessions/RunActivity';
import { useAppearancePreferences } from '../lib/appearance-preferences';
import { RunOutcomeCard } from './sessions/RunOutcomeCard';
import { OutcomeStatus } from './sessions/OutcomeStatus';
import { AutomationMessageCard } from './sessions/AutomationMessageCard';
import { TaskReviewAction } from './learning/TaskReviewAction';
import { TaskReviewProvider } from './learning/TaskReviewContext';
import {
  DelegatedTurn,
  KeptSummary,
  TrimmedDivider,
} from './sessions/TranscriptNotes';
import { slashSuggestions, type SlashCommand } from '../lib/slash-commands';
import {
  loadSent,
  pushSent,
  recallNewer,
  recallOlder,
  type Recall,
} from '../lib/sent-history';
import { SlashCommandMenu } from './sessions/SlashCommandMenu';
import { toolLabel } from '../lib/tool-labels';
import { AttachmentDropZone } from './attachments/AttachmentControls';
import { AttachmentChips } from './attachments/AttachmentChips';
import { MessageAttachments } from './attachments/MessageAttachments';
import type { AttachmentDraft } from '../lib/attachments';
import { DictationControl } from './voice/DictationControl';
import { TalkButton, TalkPanel } from './voice/TalkControl';
import type { TalkController } from '../hooks/useTalk';
import { useComposerDictation } from '../hooks/useComposerDictation';
import {
  NativeTranscription,
  type NativeVoiceScope,
} from './voice/NativeTranscription';
import { MicrophoneCapture } from './voice/MicrophoneCapture';
import { ReadAloud } from './voice/ReadAloud';
import type { ReadAloudController } from '../hooks/useReadAloud';
import { revealInvisible } from '../lib/skills';
import {
  consumeRecentSpokenInput,
  markSpokenInput,
  useVoiceSettings,
} from '../lib/voice-settings';
import {
  EMPTY_RUN_ATTACHMENTS,
  type KnownRunAttachments,
} from '../lib/run-attachments';

/* ── Messages ── */
function EventPill({ message }: { message: ChatMessage }) {
  const text = message.content.text;
  return (
    <div className="animate-fade-in flex justify-center">
      <span
        className="max-w-md truncate rounded-xs border border-line bg-white/[0.02] px-3 py-1 font-mono text-[11px] text-ink-3"
        title={text}
      >
        {message.role.toLowerCase()} · {text}
      </span>
    </div>
  );
}

/** Why a reply is partial (spec §4.5, §4.6). */
function messageFlag(message: ChatMessage): string | null {
  const metadata = message.content.metadata;
  if (metadata?.stopped === true) return 'Stopped';
  if (metadata?.incomplete === true) return 'Incomplete';
  return null;
}

/** The automation behind a post it made in a channel's own thread (the
 *  daemon's copy of a Discord post): an ordinary reply with a small tag. */
function automationPostName(message: ChatMessage): string | null {
  const metadata = message.content.metadata;
  if (message.role !== 'Assistant' || metadata?.kind !== 'automationPost')
    return null;
  const name = metadata.automationName;
  return typeof name === 'string' && name.trim() ? name : 'Automation';
}

/** Where an owner message came from, when not this console: the owner's
 *  private Telegram chat shares the main chat. */
const SOURCE_LABELS: Record<string, string> = {
  telegram: 'Telegram',
  discord: 'Discord',
  email: 'Email',
};
function messageSource(message: ChatMessage): string | null {
  if (message.role !== 'User') return null;
  const source = message.content.metadata?.source;
  return typeof source === 'string' ? (SOURCE_LABELS[source] ?? null) : null;
}

function MessageActions({ children }: { children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  function dismiss(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !expanded || !toggle.current?.offsetWidth)
      return;
    event.stopPropagation();
    setExpanded(false);
    toggle.current.focus();
  }
  return (
    <>
      <button
        type="button"
        ref={toggle}
        className="chat-actions-toggle"
        aria-label="Message actions"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
        onKeyDown={dismiss}
      >
        <PhosphorIcon name="more" />
      </button>
      <div
        id={id}
        className="chat-actions studio-message-meta"
        role="group"
        aria-label="Actions for this message"
        onKeyDown={dismiss}
      >
        {children}
      </div>
    </>
  );
}

/** Memoized on its message: a committed message renders once, however
 *  often the transcript around it changes (a streamed reply's deltas). */
const ChatTurn = memo(function ChatTurn({
  message,
  onSave,
  savedLookup,
  agentId,
  agentName = '',
  readAloud,
  secondOpinions,
  worthChecking = false,
  streaming,
}: {
  message: ChatMessage;
  streaming?: boolean;
  /** Shown beside assistant replies so every reply is attributed. */
  agentName?: string;
  /** Offers Save to memory on the owner's own messages: the agent decides
   *  what of its replies is worth keeping, and the owner can say so. */
  onSave?: (message: ChatMessage) => Promise<SaveOutcome>;
  savedLookup?: (messageId: string) => SavedState | null;
  agentId: string;
  readAloud?: ReadAloudController;
  /** Offered on the companion's saved replies. */
  secondOpinions?: SecondOpinions;
  /** The agent marked this reply as worth checking. */
  worthChecking?: boolean;
}) {
  if (message.role !== 'User' && message.role !== 'Assistant') {
    return <EventPill message={message} />;
  }
  const isUser = message.role === 'User';
  const flag = messageFlag(message);
  const time = formatTime(message.created_at_ms);
  const source = messageSource(message);
  const automationPost = automationPostName(message);
  const review =
    !isUser && secondOpinions ? secondOpinions.reviewFor(message.id) : null;
  return (
    <div
      className={`chat-turn min-w-0 max-w-full animate-msg-in ${isUser ? 'is-user' : 'is-agent'}`}
    >
      <div className={isUser ? 'chat-user-head' : 'chat-agent-head'}>
        {isUser ? (
          <span className="chat-user-name">You</span>
        ) : (
          agentName && <span className="chat-agent-name">{agentName}</span>
        )}
        <span className="chat-time">{time}</span>
        {flag && <span className="message-flag">{flag}</span>}
        {source && <span className="chat-source">via {source}</span>}
        {automationPost && (
          <span className="chat-source">
            Automation · {revealInvisible(automationPost).text}
          </span>
        )}
      </div>
      <div className="chat-body min-w-0 max-w-full break-words text-ink">
        <MarkdownMessage streaming={streaming}>
          {revealInvisible(message.content.text).text}
        </MarkdownMessage>
        {message.content.attachments && (
          <MessageAttachments
            agentId={agentId}
            attachments={message.content.attachments}
          />
        )}
      </div>
      <MessageActions>
        <CopyMessage text={message.content.text} />
        {!isUser && readAloud && (
          <ReadAloud
            messageId={message.id}
            text={message.content.text}
            controller={readAloud}
          />
        )}
        {onSave &&
          message.role === 'User' &&
          message.content.text.trim() !== '' && (
            <SaveToMemory
              message={message}
              save={onSave}
              saved={savedLookup?.(message.id) ?? null}
            />
          )}
        {!isUser &&
          secondOpinions &&
          (review || (secondOpinions.offers && worthChecking)) &&
          message.content.text.trim() !== '' && (
            <SecondOpinionAction
              messageId={message.id}
              review={review}
              busy={secondOpinions.busy}
              onRequest={secondOpinions.request}
            />
          )}
      </MessageActions>
      {review && (
        <SecondOpinionNote review={review} onCancel={secondOpinions!.cancel} />
      )}
    </div>
  );
});

function ThinkingIndicator({
  agentId,
  name,
}: {
  agentId: string;
  name: string;
}) {
  return (
    <div className="chat-thinking animate-fade-in">
      <span className="tool-block-live" aria-hidden>
        <AgentCharacter agentId={agentId} mood="thinking" />
      </span>
      <div className="flex items-center gap-1.5" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="typing-dot h-1.5 w-1.5 rounded-full bg-accent"
            style={{ animationDelay: `${i * 150}ms` }}
          />
        ))}
      </div>
      <span className="chat-thinking-label">{name} is thinking</span>
    </div>
  );
}

function candidateAnchorIds(item: TranscriptItem): string[] {
  switch (item.kind) {
    case 'message':
    case 'automation':
    case 'delegated':
    case 'revised':
      return [item.message.id];
    case 'tools':
      return item.messageIds;
    default:
      return [];
  }
}

/**
 * The ids each transcript item owns for scroll-jump and search-highlight
 * (spec §15.3), one array per item in `transcript` order. A message with
 * both text and tool calls produces two items that both cite its id (its
 * bubble and its tools block); exactly one may claim it, or the jump
 * target and the highlighted item become ambiguous and unmounting either
 * item deletes the id mapping the other still needs. The text bubble
 * (pushed first, see `buildTranscript`) wins.
 */
function anchorsFor(transcript: readonly TranscriptItem[]): string[][] {
  const claimed = new Set<string>();
  return transcript.map((item) => {
    const owned = candidateAnchorIds(item).filter((id) => !claimed.has(id));
    for (const id of owned) claimed.add(id);
    return owned;
  });
}

/** When a transcript item happened, for day dividers; live items have none. */
function itemTime(item: TranscriptItem): number | null {
  return item.kind === 'message' ||
    item.kind === 'automation' ||
    item.kind === 'delegated' ||
    item.kind === 'revised'
    ? item.message.created_at_ms
    : item.kind === 'receipts'
      ? item.createdAtMs
      : null;
}

function ActionReceiptCard({
  receipts,
  createdAtMs,
}: {
  receipts: ActionReceipt[];
  createdAtMs: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const [{ showWork }] = useAppearancePreferences();
  // With Show work off the reply speaks for itself: no list of tool calls.
  if (!receipts.length || !showWork) return null;
  const successes = receipts.filter(
    (receipt) => receipt.status === 'succeeded',
  ).length;
  const failures = receipts.length - successes;
  const visibleReceipts = expanded ? receipts : receipts.slice(0, 4);
  return (
    <section className="action-receipts-card" aria-label="What I did">
      <header className="action-receipts-head">
        <span>WHAT I DID</span>
        <span>
          {receipts.length} {receipts.length === 1 ? 'ACTION' : 'ACTIONS'}
          {successes > 0 && ` · ${successes} REPORTED SUCCESS`}
          {failures > 0 && ` · ${failures} REPORTED FAILURE`}
        </span>
        {receipts.length > 4 && (
          <button
            type="button"
            className="action-receipts-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? 'Show fewer' : `Show all ${receipts.length}`}
          </button>
        )}
      </header>
      <ul className="action-receipts">
        {visibleReceipts.map((receipt) => {
          const status =
            receipt.status === 'succeeded'
              ? 'success'
              : receipt.status === 'failed'
                ? 'failed'
                : 'unknown';
          const accessibleStatus =
            status === 'success'
              ? 'Reported success'
              : status === 'failed'
                ? 'Reported failure'
                : 'Outcome unknown';
          return (
            <li key={receipt.toolCallId} data-status={status}>
              <span className="action-receipt-status" aria-hidden>
                {status === 'success' ? '✓' : status === 'failed' ? '!' : '·'}
              </span>
              <span className="action-receipt-label">
                {toolLabel(receipt.name)}
              </span>
              <time>{formatTime(receipt.finishedAtMs ?? createdAtMs)}</time>
              <span className="sr-only">{accessibleStatus}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const shortDay = { weekday: 'short', day: 'numeric', month: 'short' } as const;
const dateWithinYear = new Intl.DateTimeFormat([], shortDay);
const dateWithYear = new Intl.DateTimeFormat([], {
  ...shortDay,
  year: 'numeric',
});
const weekday = new Intl.DateTimeFormat([], { weekday: 'short' });
const month = new Intl.DateTimeFormat([], { month: 'short' });

function midnight(date: Date) {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

function transcriptDays(
  transcript: readonly TranscriptItem[],
  anchors: string[][],
) {
  const now = new Date();
  const today = midnight(now);
  const days: (string | null)[] = [];
  const dayKeys: (string | null)[] = [];
  const dayStops: { key: string; label: string; id: string }[] = [];
  const dates = new Map<string, { divider: string; rail: string }>();
  let newestDay: string | null = null;
  for (const [index, item] of transcript.entries()) {
    const ms = itemTime(item);
    if (ms === null) {
      days.push(null);
      dayKeys.push(null);
      continue;
    }
    const day = new Date(ms);
    const key = day.toDateString();
    let labels = dates.get(key);
    if (!labels) {
      const diff = Math.round((today - midnight(day)) / 86_400_000);
      const date =
        day.getFullYear() === now.getFullYear() ? dateWithinYear : dateWithYear;
      labels = Number.isNaN(diff)
        ? { divider: key, rail: key }
        : {
            divider:
              diff === 0
                ? 'Today'
                : diff === 1
                  ? 'Yesterday'
                  : date.format(day),
            rail:
              diff === 0
                ? 'Today'
                : diff < 7
                  ? weekday.format(day)
                  : diff < 14
                    ? 'Last wk'
                    : month.format(day),
          };
      dates.set(key, labels);
    }
    dayKeys.push(key);
    days.push(newestDay !== null && key !== newestDay ? labels.divider : null);
    newestDay = key;
    // A dated receipt can start a day but has no message to jump to.
    const id = anchors[index]?.[0];
    if (id && key !== dayStops.at(-1)?.key)
      dayStops.push({ key, label: labels.rail, id });
  }
  return { days, dayKeys, dates, dayStops, newestDay };
}

/** Memoized on its item: history items keep their identity while a run
 *  streams, so only the items that changed render again. */
const TranscriptEntry = memo(function TranscriptEntry({
  item,
  agentName,
  actions,
  agentId,
  readAloud,
  knownAttachments,
  turnTime,
}: {
  item: TranscriptItem;
  agentName: string;
  /** When the reply this tool work leads into was sent. */
  turnTime?: number | null;
  actions?: TranscriptActions;
  agentId: string;
  readAloud?: ReadAloudController;
  knownAttachments: KnownRunAttachments;
}) {
  const renderTurn = (message: ChatMessage, streaming?: boolean) => (
    <ChatTurn
      message={message}
      streaming={streaming}
      agentId={agentId}
      agentName={agentName}
      readAloud={readAloud}
    />
  );
  switch (item.kind) {
    case 'message':
      return (
        <>
          <ChatTurn
            message={item.message}
            onSave={actions?.onSaveToMemory}
            savedLookup={actions?.savedToMemory}
            agentId={agentId}
            agentName={agentName}
            readAloud={readAloud}
            secondOpinions={actions?.secondOpinions}
            worthChecking={item.worthChecking}
          />
          {isAcceptedBudgetWrapupMessage(item.message) && (
            <div className="mt-2 max-w-[85%] rounded-xl border border-line bg-panel-2/90 px-4 py-3 text-sm text-ink-2">
              <h3 className="font-medium text-ink">Tool limit reached</h3>
              <p className="mt-1">
                This saved reply could not run further tools. Review the tool
                results and any remaining work.
              </p>
            </div>
          )}
        </>
      );
    case 'automation':
      return (
        <AutomationMessageCard
          meta={item.meta}
          actions={actions?.automationCards}
        />
      );
    case 'revised':
      return (
        <details className="revised-draft">
          <summary>Earlier draft (revised)</summary>
          <ChatTurn
            message={item.message}
            agentId={agentId}
            agentName={agentName}
          />
        </details>
      );
    case 'delegated':
      return (
        <DelegatedTurn from={item.from} text={item.message.content.text} />
      );
    case 'tools':
      return (
        <ToolBlock
          steps={item.steps}
          active={false}
          actions={actions}
          head={{
            name: agentName,
            time: turnTime == null ? undefined : formatTime(turnTime),
          }}
        />
      );
    case 'run':
      return (
        <RunActivity
          live={item.live}
          agentName={agentName}
          actions={actions}
          renderMessage={renderTurn}
          knownAttachments={knownAttachments}
        />
      );
    case 'outcome':
      return (
        <RunOutcomeCard
          run={item.run}
          onSendAgain={actions?.onSendAgain}
          resent={actions?.resentRunIds?.has(item.run.id) ?? false}
        />
      );
    case 'receipts':
      return (
        <ActionReceiptCard
          receipts={item.receipts}
          createdAtMs={item.createdAtMs}
        />
      );
    case 'learning-review':
      return <TaskReviewAction run={item.run} />;
    case 'outcome-check':
      return (
        <OutcomeStatus
          run={item.run}
          enabled={actions?.outcomeReviewEnabled ?? true}
        />
      );
    case 'model-note':
      return <p className="model-note">{item.text}</p>;
    case 'pending':
      return (
        <PendingMessage
          pending={item.pending}
          onCancel={actions?.onCancelPending}
          renderMessage={renderTurn}
        />
      );
    case 'trimmed':
      return (
        <TrimmedDivider
          onCompact={actions?.onCompact}
          compacting={actions?.compacting}
        />
      );
  }
});

function ConversationMarkdown({
  diagrams,
  children,
}: {
  diagrams: Map<string, Diagram> | null;
  children: ReactNode;
}) {
  const display = useReplyPreferences();
  return (
    <ReplyDisplay.Provider value={display}>
      <DiagramCache.Provider value={diagrams}>{children}</DiagramCache.Provider>
    </ReplyDisplay.Provider>
  );
}

function isNearEnd({ scrollHeight, scrollTop, clientHeight }: HTMLElement) {
  return scrollHeight - scrollTop - clientHeight < 80;
}

export const MessageList = memo(function MessageList({
  agent,
  sending,
  scrollerRef,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  loading = false,
  emptyState,
  tail,
  underFirst,
  items,
  actions,
  readAloud,
  conversationKey,
  knownAttachments = EMPTY_RUN_ATTACHMENTS,
  highlightMessageId = null,
  jumpRequestKey = 0,
  jumpReady = true,
  onJumpToLatest,
  onAtBottomChange,
  summary,
  summaryKey,
}: {
  agent: AgentDetail;
  sending: boolean;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  /** The first page of history is still on its way: show nothing rather
   *  than the welcome, which would flash before the messages arrive. */
  loading?: boolean;
  /** Replaces the welcome screen for sessions that are not new chats. */
  emptyState?: ReactNode;
  /** Agent-scoped controls rendered after the transcript inside its scroller. */
  tail?: ReactNode;
  /** Shown right under the first message, where a new chat's greeting is. */
  underFirst?: ReactNode;
  /** The session's transcript with its live runs and sends (spec §15.2);
   *  built from `agent.messages` when absent. */
  items?: readonly TranscriptItem[];
  actions?: TranscriptActions;
  readAloud?: ReadAloudController;
  conversationKey?: string | null;
  knownAttachments?: KnownRunAttachments;
  /** A bounded history result; waits for its transcript anchor to mount. */
  highlightMessageId?: string | null;
  jumpRequestKey?: number;
  /** The requested historical window has finished loading successfully. */
  jumpReady?: boolean;
  onJumpToLatest?: () => void;
  /** Tells the page whether the newest message is in view, so a toast for a
   *  new automation card shows only when it would otherwise be missed. */
  onAtBottomChange?: (atBottom: boolean) => void;
  /** Persisted summary shown as the first card in the main chat. */
  summary?: SessionSummary;
  /** Remounts the summary disclosure when the active conversation changes. */
  summaryKey?: string;
}) {
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  useEffect(() => {
    onAtBottomChange?.(!awayFromBottom);
  }, [awayFromBottom, onAtBottomChange]);
  const highlightedMessageId = jumpReady ? highlightMessageId : null;
  const atBottom = useRef(true);
  const viewport = useRef<{ width: number; height: number } | null>(null);
  const seenTop = useRef(0);
  const scrollToEnd = useCallback((scroller: HTMLDivElement) => {
    scroller.scrollTop = scroller.scrollHeight;
    seenTop.current = scroller.scrollTop;
  }, []);
  const followReply = useCallback(
    (scroller: HTMLDivElement) => {
      // Why: new text can land after the reader scrolls up but before the
      // browser reports it, and following would undo their scroll.
      const readerMovedUp =
        scroller.scrollTop < seenTop.current - 1 && !isNearEnd(scroller);
      if (atBottom.current && !readerMovedUp) scrollToEnd(scroller);
    },
    [scrollToEnd],
  );
  const transcript = useMemo(
    () => items ?? buildTranscript({ messages: agent.messages }),
    [items, agent.messages],
  );
  const messagesRef = useRef<HTMLDivElement>(null);
  const hasTranscript = transcript.length > 0 || sending;
  const [diagrams, setDiagrams] = useState<Map<string, Diagram> | null>(null);
  useResetOnChange([agent.id, conversationKey, hasTranscript], () => {
    setDiagrams(hasTranscript ? new Map() : null);
  });
  const tailRef = useRef<HTMLDivElement>(null);
  const hasTail = tail != null;
  const firstMessageId = agent.messages[0]?.id;
  const requestedHead = useRef<string | null>(null);
  const checkHistory = useCallback(
    (scroller: HTMLDivElement) => {
      if (
        !hasOlder ||
        loadingOlder ||
        !onLoadOlder ||
        highlightMessageId ||
        !firstMessageId
      )
        return;
      const { clientHeight, scrollHeight, scrollTop } = scroller;
      // Fill a short window even when there is no room to scroll up yet.
      if (
        !clientHeight ||
        (atBottom.current && scrollHeight - clientHeight > 80)
      )
        return;
      if (scrollTop > Math.min(320, clientHeight / 2)) return;
      if (requestedHead.current === firstMessageId) return;
      requestedHead.current = firstMessageId;
      onLoadOlder();
    },
    [hasOlder, loadingOlder, onLoadOlder, highlightMessageId, firstMessageId],
  );
  const checkHistoryRef = useLatest(checkHistory);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      viewport.current = {
        width: scroller.clientWidth,
        height: scroller.clientHeight,
      };
      followReply(scroller);
      checkHistoryRef.current(scroller);
    });
    // Window resizing and late diagram or equation layout both change height.
    // Follow the reply only while the reader is at the bottom.
    observer.observe(scroller);
    if (messagesRef.current) observer.observe(messagesRef.current);
    if (tailRef.current) observer.observe(tailRef.current);
    return () => observer.disconnect();
  }, [hasTail, hasTranscript, scrollerRef, checkHistoryRef, followReply]);
  const messageElements = useRef(new Map<string, HTMLDivElement>());
  const anchor = useRef<{
    firstId: string | undefined;
    height: number;
    turn?: Element;
    offset?: number;
  }>({
    firstId: firstMessageId,
    height: 0,
  });
  const externalJump = useRef<{
    messageId: string | null;
    requestKey: number;
    agentId: string;
    done: boolean;
  }>({
    messageId: null,
    requestKey: 0,
    agentId: agent.id,
    done: false,
  });
  const voiceSettings = useVoiceSettings();
  const latestAssistant = useMemo(() => {
    for (let index = transcript.length - 1; index >= 0; index--) {
      const item = transcript[index];
      if (item.kind === 'message' && item.message.role === 'Assistant')
        return item.message;
    }
    return null;
  }, [transcript]);
  const lastAutoRead = useRef<{
    conversationKey: string | null | undefined;
    messageId: string | null;
  }>({ conversationKey, messageId: latestAssistant?.id ?? null });
  useEffect(() => {
    if (lastAutoRead.current.conversationKey !== conversationKey) {
      lastAutoRead.current = {
        conversationKey,
        messageId: latestAssistant?.id ?? null,
      };
      return;
    }
    if (
      !latestAssistant ||
      lastAutoRead.current.messageId === latestAssistant.id
    )
      return;
    lastAutoRead.current.messageId = latestAssistant.id;
    if (
      !voiceSettings.readRepliesAfterSpeech ||
      !readAloud?.supported ||
      readAloud.disabled ||
      !consumeRecentSpokenInput(conversationKey)
    )
      return;
    readAloud.read(latestAssistant.id, latestAssistant.content.text);
  }, [
    latestAssistant,
    conversationKey,
    readAloud,
    voiceSettings.readRepliesAfterSpeech,
  ]);
  const anchorsByItem = useMemo(() => anchorsFor(transcript), [transcript]);
  const showsReviews = useMemo(
    () => transcript.some((item) => item.kind === 'learning-review'),
    [transcript],
  );
  const { days, dayKeys, dates, dayStops, newestDay } = useMemo(
    () => transcriptDays(transcript, anchorsByItem),
    [transcript, anchorsByItem],
  );
  // The day at the top of the screen follows the scroll; before any scroll it
  // is the newest day, since the chat opens at the bottom.
  const [topDay, setTopDay] = useState<string | null>(null);
  const currentDay = topDay !== null && dates.has(topDay) ? topDay : newestDay;
  const trackFrame = useRef<number | null>(null);
  const showDayRail = dayStops.length > 1;
  const trackTopDay = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let found: string | null = null;
    if (showDayRail) {
      const top = scroller.getBoundingClientRect().top;
      for (const element of scroller.querySelectorAll<HTMLElement>(
        '[data-day]',
      )) {
        if (element.getBoundingClientRect().bottom > top + 4) {
          found = element.dataset.day ?? null;
          break;
        }
      }
    }
    setTopDay(found);
  }, [scrollerRef, showDayRail]);
  const scheduleTrackTopDay = useCallback(() => {
    if (typeof requestAnimationFrame !== 'function') {
      trackTopDay();
      return;
    }
    if (trackFrame.current !== null) return;
    trackFrame.current = requestAnimationFrame(() => {
      trackFrame.current = null;
      trackTopDay();
    });
  }, [trackTopDay]);
  useEffect(
    () => () => {
      if (trackFrame.current !== null) cancelAnimationFrame(trackFrame.current);
    },
    [],
  );
  const jumpToMessage = useCallback((id: string) => {
    atBottom.current = false;
    setAwayFromBottom(true);
    messageElements.current.get(id)?.scrollIntoView?.({ block: 'center' });
  }, []);
  const jumpToLatest = () => {
    if (highlightMessageId && onJumpToLatest) {
      onJumpToLatest();
      return;
    }
    const element = scrollerRef.current;
    if (element) scrollToEnd(element);
    atBottom.current = true;
    setAwayFromBottom(false);
  };
  const [previousHighlight, setPreviousHighlight] =
    useState(highlightMessageId);
  useResetOnChange(
    [
      highlightMessageId,
      highlightMessageId ? jumpRequestKey : null,
      highlightMessageId ? jumpReady : null,
      agent.id,
      highlightMessageId ? transcript : null,
      highlightMessageId ? firstMessageId : null,
      highlightMessageId ? scrollerRef : null,
    ],
    () => {
      if (highlightMessageId) setAwayFromBottom(true);
      else if (previousHighlight) setAwayFromBottom(false);
      setPreviousHighlight(highlightMessageId);
    },
  );
  useLayoutEffect(() => {
    const previous = externalJump.current;
    const changed =
      previous.messageId !== highlightMessageId ||
      previous.requestKey !== jumpRequestKey ||
      previous.agentId !== agent.id;
    if (changed) {
      externalJump.current = {
        messageId: highlightMessageId,
        requestKey: jumpRequestKey,
        agentId: agent.id,
        done: false,
      };
      if (!highlightMessageId && previous.messageId) {
        atBottom.current = true;
        const scroller = scrollerRef.current;
        if (scroller) scrollToEnd(scroller);
      }
    }
    if (!highlightMessageId) return;
    // Disable bottom-follow even while the requested window is loading.
    atBottom.current = false;
    if (!jumpReady || externalJump.current.done) return;
    const element = messageElements.current.get(highlightMessageId);
    if (!element) return;
    externalJump.current.done = true;
    element.scrollIntoView?.({ block: 'center' });
    // The ordinary prepend-preservation effect below must not offset the
    // position we just chose when the anchor window replaced the page.
    anchor.current = {
      firstId: firstMessageId,
      height:
        (scrollerRef.current?.scrollHeight ?? 0) -
        (tailRef.current?.offsetHeight ?? 0),
    };
  }, [
    highlightMessageId,
    jumpRequestKey,
    jumpReady,
    agent.id,
    transcript,
    firstMessageId,
    scrollerRef,
    scrollToEnd,
  ]);
  useLayoutEffect(() => {
    if (scrollerRef.current) followReply(scrollerRef.current);
  }, [transcript, sending, scrollerRef, followReply]);
  // Keep the reading position when older messages are prepended.
  useLayoutEffect(() => {
    const element = scrollerRef.current;
    if (!element) return;
    const height = element.scrollHeight - (tailRef.current?.offsetHeight ?? 0);
    const offset = (turn: Element) =>
      turn.getBoundingClientRect().top -
      element.getBoundingClientRect().top +
      element.scrollTop;
    const previous = anchor.current;
    if (
      previous.firstId !== undefined &&
      previous.firstId !== firstMessageId &&
      !atBottom.current
    ) {
      // A day divider can appear above the old first turn while live replies
      // arrive below it. Measure that turn, not the change in total height.
      element.scrollTop +=
        previous.turn?.isConnected && previous.offset !== undefined
          ? offset(previous.turn) - previous.offset
          : height - previous.height;
    }
    const turn = loadingOlder
      ? element.querySelector('.studio-message-anchor > :not(.chat-day)')
      : null;
    anchor.current = turn?.getClientRects().length
      ? { firstId: firstMessageId, height, turn, offset: offset(turn) }
      : { firstId: firstMessageId, height };
  }, [firstMessageId, agent.messages, loadingOlder, scrollerRef]);
  // After the effects above settle the scroll position.
  useLayoutEffect(() => {
    if (!hasOlder || !firstMessageId) requestedHead.current = null;
    if (scrollerRef.current) checkHistory(scrollerRef.current);
  }, [checkHistory, firstMessageId, hasOlder, scrollerRef]);
  useLayoutEffect(() => {
    trackTopDay();
  }, [transcript, trackTopDay]);

  return (
    <ConversationMarkdown diagrams={diagrams}>
      <div className="studio-conversation-body">
        {showDayRail && (
          <nav className="day-rail" aria-label="Jump to a day">
            {dayStops.map((stop) => (
              <button
                key={stop.key}
                type="button"
                className="day-rail-stop"
                data-current={stop.key === currentDay || undefined}
                onClick={() => jumpToMessage(stop.id)}
              >
                {stop.label}
                <i aria-hidden />
              </button>
            ))}
          </nav>
        )}
        <div
          ref={scrollerRef}
          className="studio-message-scroller relative z-[1] min-h-0 flex-1 overflow-y-auto"
          aria-label={`Conversation with ${agent.name}`}
          aria-busy={loadingOlder || undefined}
          tabIndex={hasOlder ? 0 : undefined}
          onScroll={(event) => {
            const element = event.currentTarget;
            // A scroll from the last layout can arrive after the viewport
            // changed, before its resize notification. It isn't a scroll up.
            const size = viewport.current;
            if (
              atBottom.current &&
              size &&
              (size.width !== element.clientWidth ||
                size.height !== element.clientHeight)
            )
              return;
            atBottom.current = isNearEnd(element);
            seenTop.current = element.scrollTop;
            setAwayFromBottom(!atBottom.current);
            if (showDayRail) scheduleTrackTopDay();
            checkHistory(element);
          }}
        >
          {!hasTranscript && loading ? (
            <div className="studio-transcript-loading" aria-busy="true">
              <span className="sr-only">Loading conversation…</span>
            </div>
          ) : !hasTranscript ? (
            (emptyState ?? (
              <h2 className="chat-empty-heading sr-only">
                Say something to {agent.name}
              </h2>
            ))
          ) : (
            <TaskReviewProvider
              agentId={agent.id}
              active={showsReviews}
              api={actions?.taskReviews}
            >
              <div
                ref={messagesRef}
                className="studio-messages mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6"
              >
                {summary && (
                  <KeptSummary
                    key={summaryKey ?? summary.createdAtMs}
                    summary={summary}
                    onShowOriginals={hasOlder ? onLoadOlder : undefined}
                  />
                )}
                {transcript.map((item, index) => {
                  const ids = anchorsByItem[index];
                  // This item's own last-registered element, so cleanup
                  // only ever removes what THIS ref put there — never a
                  // different item's registration for the same id.
                  let ownElement: HTMLDivElement | null = null;
                  return (
                    <div
                      key={item.key}
                      ref={(element) => {
                        if (element) {
                          ownElement = element;
                          for (const id of ids)
                            messageElements.current.set(id, element);
                        } else {
                          for (const id of ids)
                            if (messageElements.current.get(id) === ownElement)
                              messageElements.current.delete(id);
                          ownElement = null;
                        }
                      }}
                      data-search-match={
                        (highlightedMessageId !== null &&
                          ids.includes(highlightedMessageId)) ||
                        undefined
                      }
                      data-day={dayKeys[index] ?? undefined}
                      data-latest={index === transcript.length - 1 || undefined}
                      className="studio-message-anchor"
                    >
                      {days[index] && (
                        <div className="chat-day" role="separator">
                          <span>{days[index]}</span>
                        </div>
                      )}
                      <TranscriptEntry
                        item={item}
                        agentName={agent.name}
                        actions={actions}
                        agentId={agent.id}
                        readAloud={readAloud}
                        knownAttachments={knownAttachments}
                        turnTime={
                          item.kind === 'tools'
                            ? itemTime(transcript[index + 1] ?? item)
                            : undefined
                        }
                      />
                      {index === 0 && underFirst}
                    </div>
                  );
                })}
                {sending && (
                  <ThinkingIndicator agentId={agent.id} name={agent.name} />
                )}
              </div>
            </TaskReviewProvider>
          )}
          {tail != null && (
            <div
              ref={tailRef}
              className="studio-message-tail mx-auto w-full max-w-3xl px-4 pb-6 sm:px-6"
            >
              {tail}
            </div>
          )}
          {awayFromBottom && (
            <Button
              className="ui-button studio-jump-latest"
              aria-label="Jump to latest"
              title="Jump to latest"
              onClick={jumpToLatest}
            >
              <PhosphorIcon name="send" />
            </Button>
          )}
        </div>
      </div>
    </ConversationMarkdown>
  );
});

/* ── Composer ── */
/** Set when a focused composer is replaced (the chat settling on its main
 *  session, a loading state): the next composer takes focus back so the
 *  owner's typing continues instead of landing on the page. */
let composerFocusHandoff = false;

/** Takes back something the composer did at once. */
export type ComposerUndo = () => Promise<void>;

export function Composer({
  agentName,
  showStarters = false,
  recentChats,
  label,
  placeholder,
  draft,
  setDraft,
  sending,
  disabled,
  onSend,
  error,
  onDismissError,
  offline = false,
  recovery,
  commands,
  runActive = false,
  onStop,
  onSteer,
  attachments,
  conversationKey,
  nativeVoice,
  savedAttachmentCount = 0,
  voiceDisabled = false,
  talk,
  tools,
  onBrowserTask,
  onAddChecks,
  mode,
  modeChip = true,
  model,
  files,
  shortcuts,
  onOpenPage,
  approval,
}: {
  agentName: string;
  /** Suggestions belong to the editable input, only in an empty chat. */
  showStarters?: boolean;
  recentChats?: RecentChats;
  /** The textarea's name and placeholder; defaults to "Message <agent>". */
  label?: string;
  /** Shown in the empty box in place of the label. */
  placeholder?: string;
  draft: string;
  setDraft: (v: string) => void;
  sending: boolean;
  disabled: boolean;
  /** Sends the draft, or `text` — a command picked from the menu. */
  onSend: (text?: string) => void;
  error: string | null;
  onDismissError: () => void;
  offline?: boolean;
  recovery?: {
    count: number;
    text: string;
    restore: () => void;
    dismiss: () => void;
    /** False while the chat cannot take the message back yet (loading,
     *  offline): Restore waits instead of silently doing nothing. */
    ready?: boolean;
  };
  /** The slash commands the menu offers (spec §15.3); none without them. */
  commands?: readonly SlashCommand[];
  /** This session's reply is in progress: Send becomes Stop and
   *  ⌘/Ctrl+Enter steers it (spec §15.3). */
  runActive?: boolean;
  onStop?: () => void;
  onSteer?: () => void;
  conversationKey?: string | null;
  voiceDisabled?: boolean;
  talk?: TalkController;
  nativeVoice?: NativeVoiceScope;
  savedAttachmentCount?: number;
  /** Additional session actions shown beside the composer. */
  tools?: ReactNode;
  onBrowserTask?: () => void;
  onAddChecks?: () => void;
  /** Plan or Do for what is sent next; with `model`, the chip beside the
   *  message. */
  mode?: ComposerModeState;
  /** Without the chip, planning shows as "Plan first" above the draft. */
  modeChip?: boolean;
  model?: ComposerModelState;
  /** Workspace files for `@`. */
  files?: WorkspaceFileSource;
  /** Does what a plain request asks for at once; resolves to its Undo. */
  shortcuts?: (intent: ComposerIntent) => Promise<ComposerUndo | null>;
  onOpenPage?: (page: 'look' | 'permissions') => void;
  /** The decision the box asks for, given how much of it to show. */
  approval?: {
    id: string;
    render(part: { words: boolean; onStop?: () => void }): ReactNode;
  };
  attachments?: {
    items: readonly AttachmentDraft[];
    onAdd(files: readonly File[]): void;
    onRemove(localId: string): void;
    error?: string | null;
  };
}) {
  const taRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const textarea = taRef.current;
    if (
      composerFocusHandoff &&
      textarea &&
      (document.activeElement === null ||
        document.activeElement === document.body)
    ) {
      textarea.focus();
      const end = textarea.value.length;
      textarea.setSelectionRange(end, end);
    }
    composerFocusHandoff = false;
    return () => {
      composerFocusHandoff =
        textarea !== null && document.activeElement === textarea;
    };
  }, []);
  const historyKey = conversationKey ?? agentName;
  const voice = useComposerDictation(taRef, historyKey, draft, setDraft);
  const { changeDraft, shownDraft } = voice;
  const [voiceStatus, setVoiceStatus] = useState<HTMLDivElement | null>(null);
  const [transcriptionOpen, setTranscriptionOpen] = useState(false);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  // On a narrow screen the box folds to one line when it is left. It waits
  // for the tap that left it, or what was tapped would move away first.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const settle = () => {
      if (document.activeElement !== taRef.current) setOpen(false);
    };
    document.addEventListener('click', settle);
    document.addEventListener('keyup', settle);
    return () => {
      document.removeEventListener('click', settle);
      document.removeEventListener('keyup', settle);
    };
  }, [open]);
  const fileInput = useRef<HTMLInputElement>(null);
  const recallRef = useRef<Recall>({ cursor: -1, stash: '' });
  const send = (text?: string) => {
    if (voice.active) return;
    if (voice.consumeSpokenInput()) markSpokenInput(conversationKey);
    pushSent(historyKey, text ?? draft);
    recallRef.current = { cursor: -1, stash: '' };
    intents.dismissNote();
    mentions.dismissError();
    onSend(text);
  };
  const menuId = useId();
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [blurred, setBlurred] = useState(false);
  const inputLabel = label ?? `Message ${agentName}`;
  const canPick = !disabled && !sending && !offline;
  const mentions = useWorkspaceMentions(
    taRef,
    attachments && canPick ? files : undefined,
    draft,
    historyKey,
  );
  const attachmentsBlocked =
    mentions.adding !== null ||
    (attachments?.items.some((item) => item.status !== 'ready') ?? false);
  const hasAttachments =
    (attachments?.items.some((item) => item.status === 'ready') ?? false) ||
    savedAttachmentCount > 0;
  const canSend =
    !voice.active &&
    !disabled &&
    !sending &&
    !offline &&
    !attachmentsBlocked &&
    (draft.trim().length > 0 || hasAttachments);
  const planning = mode?.plan === true && mode.canPlan;
  const empty =
    draft.trim().length === 0 &&
    !mentions.adding &&
    !attachments?.items.length &&
    !savedAttachmentCount;
  const intents = useComposerIntents({
    draft,
    chatKey: historyKey,
    enabled:
      canPick &&
      !voice.active &&
      !mentions.adding &&
      !planning &&
      !attachments?.items.length &&
      !savedAttachmentCount,
    apply: shortcuts,
  });
  const intent = dismissed ? null : intents.intent;
  const showStarterArea =
    showStarters &&
    !voice.active &&
    !transcriptionOpen &&
    !disabled &&
    !sending &&
    !hasAttachments &&
    !attachmentsBlocked &&
    !recovery;
  const steerable = runActive && onSteer !== undefined;
  // The box asks for the decision. A message of the owner's own stays
  // visible under it and is never read as an answer.
  const asking = approval?.id ?? null;
  const writing = !asking || !empty || voice.active;
  const askingFocus = useRef(false);
  useLayoutEffect(() => {
    const active = document.activeElement;
    // The answered request took its focus with it. Phones keep the
    // keyboard closed.
    const lost =
      askingFocus.current &&
      active === document.body &&
      !window.matchMedia?.('(pointer: coarse)').matches;
    askingFocus.current = false;
    if (!asking) {
      if (lost) taRef.current?.focus();
    } else if (!writing && (lost || active === taRef.current)) {
      // The empty field gives way: typing continues in the answer.
      box?.querySelector<HTMLElement>('[data-approval-words]')?.focus();
    }
    // Only a new question moves focus, not each keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asking]);

  const applyIntent = async (found: ComposerIntent) => {
    const text = draft;
    pushSent(historyKey, text);
    recallRef.current = { cursor: -1, stash: '' };
    changeDraft('');
    if (!(await intents.run(found)) && taRef.current?.value === '')
      changeDraft(text);
  };
  const startDraft = (text: string) => {
    changeDraft(text, text.length);
    taRef.current?.focus();
  };
  const addMention = () => {
    const input = taRef.current;
    const at = input?.selectionStart ?? draft.length;
    const before = draft.slice(0, at);
    const mark = before && !/\s$/.test(before) ? ' @' : '@';
    const caret = at + mark.length;
    changeDraft(before + mark + draft.slice(at), caret);
    input?.focus();
    mentions.setCaret(caret);
  };
  const fresh = draft.trim() === '';
  // From the / list the draft is only the slash, which the action replaces.
  const actionsFor = (slash: boolean): ComposerAction[] => {
    const needsEmpty = !slash && !fresh;
    const blocked = disabled || voice.active;
    const start = 'Start from an empty message';
    return [
      ...(attachments
        ? [
            {
              id: 'attach',
              icon: 'attach' as const,
              label: 'Attach files',
              detail: 'Images, PDFs and documents',
              disabled: !canPick,
              onSelect: () => fileInput.current?.click(),
            },
          ]
        : []),
      ...(attachments && files
        ? [
            {
              id: 'workspace',
              icon: 'at' as const,
              label: 'Add from your workspace',
              detail: 'Or type @ and a file name',
              disabled: !canPick || blocked || !!mentions.adding,
              onSelect: slash
                ? () => {
                    startDraft('@');
                    mentions.setCaret(1);
                  }
                : addMention,
            },
          ]
        : []),
      ...(mode && !planning
        ? [
            {
              id: 'plan',
              icon: 'list' as const,
              label: 'Plan first',
              detail: mode.canPlan
                ? `See the steps before ${agentName} starts`
                : 'Plan proposals are unavailable in this chat',
              disabled: !mode.canPlan || blocked,
              onSelect: () => {
                mode.onChange(true);
                taRef.current?.focus();
              },
            },
          ]
        : []),
      ...(onAddChecks
        ? [
            {
              id: 'checks',
              icon: 'check' as const,
              label: 'Success criteria',
              detail: 'Choose how to check the next result',
              disabled: blocked,
              onSelect: onAddChecks,
            },
          ]
        : []),
      ...(shortcuts
        ? [
            {
              id: 'remind',
              icon: 'calendar' as const,
              label: 'Set a reminder',
              detail: needsEmpty ? start : 'Like “call Lena at 15:00”',
              disabled: blocked || needsEmpty,
              onSelect: () => startDraft('Remind me to '),
            },
          ]
        : []),
      ...(onOpenPage
        ? [
            {
              id: 'look',
              icon: 'palette' as const,
              label: 'Change the look',
              detail: 'Theme, accent and spacing',
              onSelect: () => onOpenPage('look'),
            },
            {
              id: 'permissions',
              icon: 'secure' as const,
              label: 'Permissions',
              detail: `What ${agentName} may do on its own`,
              onSelect: () => onOpenPage('permissions'),
            },
          ]
        : []),
      ...(nativeVoice && attachments && !voiceDisabled && !voice.active
        ? [
            {
              id: 'transcribe',
              icon: 'mic' as const,
              label: 'Transcribe audio',
              detail: 'Turn a recording into text',
              disabled: !canPick,
              onSelect: () => setTranscriptionOpen(true),
            },
          ]
        : []),
      ...(onBrowserTask
        ? [
            {
              id: 'browser',
              icon: 'globe' as const,
              label: 'Use a browser',
              detail: 'Open pages, click and fill in forms',
              onSelect: onBrowserTask,
            },
          ]
        : []),
      ...(commands && !slash
        ? [
            {
              id: 'commands',
              icon: 'terminal' as const,
              label: 'Commands',
              detail: needsEmpty ? start : 'Or type / in the message',
              disabled: blocked || needsEmpty,
              onSelect: () => {
                changeDraft('/');
                taRef.current?.focus();
              },
            },
          ]
        : []),
    ];
  };

  const slashed = commands ? /^\/([a-z-]*)$/.exec(draft)?.[1] : undefined;
  const slashActions =
    slashed === undefined
      ? []
      : actionsFor(true).filter(
          (action) =>
            !action.disabled &&
            action.label
              .toLowerCase()
              .split(' ')
              .some((word) => word.startsWith(slashed)),
        );
  const suggestions = commands ? slashSuggestions(draft, commands) : [];
  const listable = !voice.active && !dismissed && !blurred;
  const optionCount = slashActions.length + suggestions.length;
  const menuOpen = listable && optionCount > 0;
  const filesOpen = listable && mentions.mention !== null;
  const listSize = filesOpen
    ? mentions.matches.length
    : menuOpen
      ? optionCount
      : 0;
  const activeOption = Math.min(activeIndex, Math.max(0, listSize - 1));
  const selectedFile = filesOpen ? mentions.matches[activeOption] : undefined;
  const selectedAction = menuOpen ? slashActions[activeOption] : undefined;
  const selected = menuOpen
    ? suggestions[activeOption - slashActions.length]
    : undefined;
  const listOpen = menuOpen || filesOpen;
  const activeName = selectedAction
    ? `+${selectedAction.id}`
    : (selected?.name ?? null);
  const pickAction = (action: ComposerAction) => {
    changeDraft('');
    action.onSelect();
  };
  const pickFile = (file: WorkspaceFileEntry) => {
    const at = mentions.mention;
    if (!at) return;
    const end = at.start + 1 + at.query.length;
    const next = draft.slice(0, at.start) + draft.slice(end).replace(/^ /, '');
    changeDraft(next, at.start);
    mentions.setCaret(at.start);
    void mentions.attach(file);
  };

  useResetOnChange([draft, historyKey], () => {
    setActiveIndex(0);
    setDismissed(false);
  });
  useResetOnChange([historyKey], () => {
    setTranscriptionOpen(false);
    recallRef.current = { cursor: -1, stash: '' };
  });

  // Fit the field to its text. It measures again when its width changes:
  // measured before layout, at no width, the empty field filled its
  // 192px cap.
  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 192)}px`;
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [shownDraft]);

  /** Runs a command that needs nothing more; completes one that does, and
   *  a skill, which takes the request after its name (spec §15.3). */
  const pick = (command: SlashCommand, complete = false) => {
    const takesText = Boolean(command.needs || command.skill || command.turn);
    if (takesText || complete) {
      setDraft(`/${command.name}${takesText ? ' ' : ''}`);
      taRef.current?.focus();
      return;
    }
    if (canPick && !mentions.adding) send(`/${command.name}`);
  };

  return (
    <div
      className="studio-composer safe-composer"
      data-starting={showStarterArea || undefined}
    >
      <div className="composer-inner mx-auto w-full max-w-3xl">
        {recovery && (
          <div className="studio-draft-recovery">
            <div>
              <p>
                {recovery.count} recoverable{' '}
                {recovery.count === 1 ? 'message' : 'messages'}. Check the
                conversation before retrying—it may have reached the daemon.
              </p>
              <blockquote>{recovery.text}</blockquote>
            </div>
            <div>
              <button
                type="button"
                className="studio-tool-button"
                disabled={recovery.ready === false}
                title={
                  recovery.ready === false
                    ? 'Available once this chat has loaded'
                    : undefined
                }
                onClick={() => {
                  recovery.restore();
                  taRef.current?.focus();
                }}
              >
                Restore message
              </button>
              <button
                type="button"
                className="studio-tool-button"
                onClick={recovery.dismiss}
                aria-label="Dismiss recoverable message"
              >
                ×
              </button>
            </div>
          </div>
        )}
        {error && (
          <div className="mb-2.5">
            <ErrorBanner
              message={error}
              onDismiss={onDismissError}
              icon={<AlertIcon size={14} />}
            />
          </div>
        )}
        {menuOpen && (
          <SlashCommandMenu
            id={menuId}
            actions={slashActions}
            commands={suggestions}
            activeName={activeName}
            onPick={(command) => pick(command)}
            onAction={pickAction}
          />
        )}
        {filesOpen && (
          <ComposerFileMenu
            id={menuId}
            files={mentions.matches}
            activePath={selectedFile?.path ?? null}
            status={mentions.status}
            onPick={pickFile}
          />
        )}
        {mentions.error && (
          <p role="alert" className="text-xs text-danger">
            {mentions.error}
          </p>
        )}
        {attachments?.error && (
          <p role="alert" className="text-xs text-danger">
            {attachments.error}
          </p>
        )}
        {talk?.open && (
          <TalkPanel
            key={talk.active ? 'active' : talk.error ? 'error' : 'confirm'}
            talk={talk}
          />
        )}
        {transcriptionOpen && nativeVoice && attachments && (
          <section
            aria-label="Transcribe audio"
            className="composer-transcription"
          >
            <MicrophoneCapture
              conversationKey={historyKey}
              disabled={!canPick || voiceDisabled}
              onAdd={attachments.onAdd}
            />
            <NativeTranscription
              scope={nativeVoice}
              conversationKey={historyKey}
              items={attachments.items}
              disabled={!canPick || voiceDisabled}
              onUse={voice.append}
            />
            <button
              type="button"
              className="studio-tool-button"
              onClick={() => setTranscriptionOpen(false)}
            >
              <PhosphorIcon name="close" /> Close transcription
            </button>
          </section>
        )}
        {tools}
        {voice.edit && !voice.active && (
          <button
            type="button"
            className="studio-tool-button mb-1"
            disabled={!canPick}
            onClick={voice.toggleCleanup}
          >
            {voice.edit.applied ? 'Undo cleanup' : 'Clean up dictation'}
          </button>
        )}
        {intents.note && (
          <div className="composer-note" role="status">
            <span>{intents.note.text}</span>
            {intents.note.undo && (
              <button
                type="button"
                className="studio-tool-button"
                disabled={intents.busy}
                onClick={() => void intents.undo()}
              >
                Undo
              </button>
            )}
          </div>
        )}
        <AttachmentDropZone disabled={!canPick} onAdd={attachments?.onAdd}>
          <div
            ref={setBox}
            className="studio-composer-box composer-bar"
            data-empty={(empty && !planning) || undefined}
            data-open={open || undefined}
            data-voice={voice.active || undefined}
            data-asking={asking ? true : undefined}
          >
            {approval && (
              <div
                className="composer-approval"
                onFocus={() => {
                  askingFocus.current = true;
                }}
                onBlur={(event) => {
                  if (
                    event.relatedTarget &&
                    !event.currentTarget.contains(event.relatedTarget)
                  )
                    askingFocus.current = false;
                }}
              >
                {approval.render({
                  words: !writing,
                  onStop: writing || !runActive ? undefined : onStop,
                })}
              </div>
            )}
            {((attachments?.items.length ?? 0) > 0 ||
              (planning && !modeChip) ||
              mentions.adding) && (
              <div className="composer-tray">
                {attachments && (
                  <AttachmentChips
                    items={attachments.items}
                    onRemove={attachments.onRemove}
                    onEmpty={() => taRef.current?.focus()}
                  />
                )}
                {mentions.adding && (
                  <span className="composer-tray-chip" role="status">
                    Adding {revealInvisible(mentions.adding).text}…
                  </span>
                )}
                {planning && !modeChip && (
                  <span className="composer-tray-chip">
                    <PhosphorIcon name="list" />
                    Plan first
                    <button
                      type="button"
                      aria-label="Remove Plan first"
                      onClick={() => {
                        mode.onChange(false);
                        taRef.current?.focus();
                      }}
                    >
                      <PhosphorIcon name="close" />
                    </button>
                  </span>
                )}
              </div>
            )}
            <div className="composer-row" hidden={!writing}>
              <textarea
                data-workspace-composer
                ref={taRef}
                value={shownDraft}
                // Held still while words are being heard, so typing never
                // races the transcript.
                readOnly={voice.active}
                disabled={disabled}
                onChange={(e) => {
                  // Typing makes a recalled message the user's own draft.
                  recallRef.current = { cursor: -1, stash: '' };
                  changeDraft(e.target.value);
                  mentions.syncCaret();
                }}
                onSelect={mentions.syncCaret}
                onKeyDown={(e) => {
                  if (voice.active) {
                    if (e.key === 'Enter') e.preventDefault();
                    return;
                  }
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  // ↑ on the first line brings back the last message sent
                  // here, ↓ on the last line walks forward to the draft.
                  if (
                    !listSize &&
                    !disabled &&
                    (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
                    !e.shiftKey &&
                    !e.altKey &&
                    !e.ctrlKey &&
                    !e.metaKey
                  ) {
                    const field = e.currentTarget;
                    const up = e.key === 'ArrowUp';
                    const onEdge = up
                      ? !field.value
                          .slice(0, field.selectionStart)
                          .includes('\n')
                      : !field.value.slice(field.selectionEnd).includes('\n');
                    const free =
                      recallRef.current.cursor !== -1 || draft.length === 0;
                    if (
                      onEdge &&
                      (up ? free : recallRef.current.cursor !== -1)
                    ) {
                      const items = loadSent(historyKey);
                      const step = up
                        ? recallOlder(items, recallRef.current, draft)
                        : recallNewer(items, recallRef.current);
                      if (step) {
                        e.preventDefault();
                        recallRef.current = step.recall;
                        changeDraft(step.draft, step.draft.length);
                        return;
                      }
                    }
                  }
                  if (e.key === 'Escape' && (listOpen || intent)) {
                    e.preventDefault();
                    e.stopPropagation();
                    setDismissed(true);
                    return;
                  }
                  if (listSize > 0) {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      const step = e.key === 'ArrowDown' ? 1 : -1;
                      setActiveIndex(
                        (index) =>
                          (Math.min(index, listSize - 1) + step + listSize) %
                          listSize,
                      );
                      return;
                    }
                    if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey) {
                      e.preventDefault();
                      if (selectedFile) pickFile(selectedFile);
                      else if (selectedAction) pickAction(selectedAction);
                      else if (selected) pick(selected, e.key === 'Tab');
                      return;
                    }
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (!canSend || (filesOpen && mentions.waitingForList))
                      return;
                    if (intent && !e.metaKey && !e.ctrlKey)
                      void applyIntent(intent);
                    else if ((e.metaKey || e.ctrlKey) && steerable) onSteer?.();
                    else send();
                  }
                }}
                onFocus={() => {
                  voice.onFocus();
                  setBlurred(false);
                  setOpen(true);
                }}
                onBlur={() => setBlurred(true)}
                rows={1}
                aria-label={inputLabel}
                aria-autocomplete={commands || files ? 'list' : undefined}
                aria-controls={listSize ? menuId : undefined}
                aria-activedescendant={
                  selectedFile
                    ? `${menuId}-${activeOption}`
                    : activeName
                      ? `${menuId}-${activeName}`
                      : undefined
                }
                placeholder={`${placeholder ?? inputLabel}…`}
                className="max-h-48 flex-1 resize-none bg-transparent px-2 py-[7px] text-[15px] leading-6 text-ink placeholder-ink-3 outline-none"
              />
              <ComposerAdd
                actions={actionsFor(false)}
                anchor={box}
                fileInput={fileInput}
                attachments={
                  attachments && {
                    disabled: !canPick,
                    onAdd: attachments.onAdd,
                  }
                }
              />
              {/* While words are heard, the waveform takes the tools' place. */}
              <div ref={setVoiceStatus} className="composer-voice-status" />
              <div className="composer-hint" aria-live="polite">
                {intent ? (
                  <strong>
                    <PhosphorIcon name={intent.icon} />
                    <span>{intent.label}</span>
                  </strong>
                ) : attachments?.items.some(
                    (item) => item.status === 'error',
                  ) ? (
                  <span className="text-danger">Check attachments</span>
                ) : runActive && draft.trim() ? (
                  <span>
                    Sends next
                    {steerable && (
                      <span className="composer-hint-more">
                        . {isMacPlatform() ? '⌘' : 'Ctrl'}+Enter adds it now
                      </span>
                    )}
                  </span>
                ) : attachments && attachments.items.length > 1 ? (
                  <span>{attachments.items.length} files</span>
                ) : null}
              </div>
              {empty && !planning && !runActive && commands && (
                <span className="composer-hint composer-hint-keys" aria-hidden>
                  Type / for actions
                  {files && attachments ? ' or @ to add a file' : ''}
                </span>
              )}
              <div
                className="composer-controls"
                onMouseDown={(event) => {
                  // Pressing a button here keeps the keyboard in the message.
                  if (
                    document.activeElement === taRef.current &&
                    (event.target as Element).closest('.composer-send')
                  )
                    event.preventDefault();
                }}
              >
                {modeChip ? (
                  <ComposerMode mode={mode} model={model} />
                ) : (
                  <ComposerMode model={model} />
                )}
                {runActive && onStop && !empty && (
                  <button
                    type="button"
                    onClick={onStop}
                    aria-label="Stop"
                    title="Stop this reply"
                    className="composer-icon"
                  >
                    <StopIcon size={16} />
                  </button>
                )}
                <DictationControl
                  scope={nativeVoice}
                  statusTarget={voiceStatus}
                  compact
                  prominent={!talk && empty && !(runActive && onStop)}
                  disabled={!canPick || voiceDisabled || transcriptionOpen}
                  conversationKey={historyKey}
                  onStart={voice.begin}
                  onFinish={voice.finish}
                  onTranscript={voice.receive}
                  onInterim={voice.setInterim}
                />
                {talk && !voice.active && (
                  <TalkButton
                    talk={talk}
                    compact={!empty || Boolean(runActive && onStop)}
                    disabled={!canPick || transcriptionOpen}
                  />
                )}
                {runActive && onStop && empty ? (
                  <button
                    type="button"
                    onClick={onStop}
                    className="composer-chip composer-stop"
                  >
                    <StopIcon size={16} />
                    Stop
                  </button>
                ) : intent ? (
                  <button
                    type="button"
                    onClick={() => void applyIntent(intent)}
                    disabled={!canSend || intents.busy}
                    className="composer-send composer-apply"
                  >
                    <PhosphorIcon name="check" />
                    {intent.action}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={(event) => {
                      send();
                      // Pressed from the keyboard: the button now hides.
                      if (event.detail === 0) taRef.current?.focus();
                    }}
                    disabled={!canSend}
                    aria-label="Send"
                    className="composer-send flex shrink-0 cursor-pointer items-center justify-center transition active:scale-95 disabled:cursor-not-allowed disabled:active:scale-100"
                  >
                    <SendIcon size={20} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </AttachmentDropZone>
        {showStarterArea && !shownDraft && (
          <ConversationStarters
            key={historyKey}
            recentChats={recentChats}
            onPick={(text) => {
              changeDraft(text);
              taRef.current?.focus();
            }}
          />
        )}
      </div>
    </div>
  );
}
