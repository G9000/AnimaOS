import { useResetOnChange } from '../../hooks/useResetOnChange';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import {
  isTerminalRunStatus,
  type Automation,
  type Session,
  type BrowserSelection,
  type UploadedAttachment,
  type OutcomeDefinition,
} from '@animaos/sdk';

import { useSaveToMemory } from '../../hooks/useSaveToMemory';
import {
  DecidedApprovals,
  useDecidedApprovals,
} from '../../lib/decided-approvals';
import {
  setPresenceSpeaking,
  setPresenceWaitingForAnswer,
} from '../../lib/presence';
import { useSessionDetails } from '../../hooks/useSessionUsage';
import { describeTrigger } from '../../lib/automations';
import type { ComposerIntent } from '../../lib/composer-intents';
import { isActiveRun, type LiveRun } from '../../lib/session-events';
import { SESSION_KIND_LABELS } from '../../lib/session-groups';
import { revealInvisible } from '../../lib/skills';
import type { SlashCommand } from '../../lib/slash-commands';
import type { AgentDetail, ChatMessage } from '../../lib/types';
import { Composer, MessageList, type ComposerUndo } from '../ChatScreen';
import type { WorkspaceFileSource } from '../../hooks/useWorkspaceMentions';
import {
  ComposerApproval,
  ComposerApprovalId,
  decidedInComposer,
} from './ApprovalCard';
import { ownerNameFromSystem } from '../../lib/owner-name';
import { ChatGreeting } from '../ConversationStarters';
import type { RecentChats } from '../ConversationStarters';
import { PreviousLocalResult } from '../PreviousLocalResult';
import type { ComposerModeState, ComposerModelState } from '../ComposerMode';
import {
  buildHistory,
  placeRuns,
  type PendingBubble,
  type TranscriptActions,
} from '../../lib/transcript';
import { ghostBtnCls } from '../ui-bits';
import { useReadAloud } from '../../hooks/useReadAloud';
import { useTalk } from '../../hooks/useTalk';
import type { TalkChat } from '../../lib/talk-turn';
import { useAppearancePreferences } from '../../lib/appearance-preferences';
import type { AttachmentDraft } from '../../lib/attachments';
import type { KnownRunAttachments } from '../../lib/run-attachments';
import { BrowserTaskControls } from './BrowserTaskControls';
import { useOutcomeChecks } from './useOutcomeChecks';
import type { NativeVoiceScope } from '../voice/NativeTranscription';
import { NativeSpeech } from '../voice/NativeSpeech';
import { CallTitle } from '../voice/CallTime';
import { SessionSkillDrafts } from '../learning/SessionSkillDrafts';
import { ChatOptions } from './ChatOptions';
import { PhosphorIcon } from '../PhosphorIcon';
import {
  ChatUsage,
  ContextWarning,
  SessionContinuity,
  getChatUsage,
  sessionTokenLine,
} from './SessionContinuity';
import { useSessionInteractions } from '../../hooks/useSessionInteractions';
import { ClarificationCard, SideQuestionCard } from './InteractionCards';
import { daemon } from '../../lib/daemon-api';
import { ChatWorkflows } from './ChatWorkflows';
import { PendingGoalChecks } from './AutomationNoticeCard';
import {
  ConversationControls,
  ConversationRevisions,
  type ConversationControlProps,
} from './ConversationControls';
import { ChatExportScope } from './ChatExportDownload';
import { ProjectKnowledgeChatScope } from '../projects/ProjectKnowledgeChatScope';
import { WorkspaceArtifactLayout } from '../artifacts/WorkspaceArtifactPreview';
import { ImageGallery } from '../images/ImageGallery';
import {
  useSecondOpinions,
  type SecondOpinionApi,
} from '../../hooks/useSecondOpinions';

export interface SessionComposerState {
  draft: string;
  literalDraft?: boolean;
  setDraft: (value: string) => void;
  sending: boolean;
  disabled: boolean;
  offline: boolean;
  onSend: (text?: string, outcome?: OutcomeDefinition | null) => void;
  outcome?: OutcomeDefinition;
  error: string | null;
  onDismissError: () => void;
  recovery?: {
    count: number;
    text: string;
    restore: () => void;
    dismiss: () => void;
    ready?: boolean;
  };
  commands?: readonly SlashCommand[];
  /** This session's reply is in progress (spec §15.3). */
  runActive?: boolean;
  onStop?: () => void;
  onSteer?: () => void;
  conversationKey?: string | null;
  voiceDisabled?: boolean;
  talk?: TalkChat;
  /** What the empty box suggests, where that is not a message. */
  placeholder?: string;
  nativeVoice?: NativeVoiceScope;
  savedAttachmentCount?: number;
  attachments?: {
    items: readonly AttachmentDraft[];
    onAdd(files: readonly File[]): void;
    onRemove(localId: string): void;
    onUseSaved?(attachment: UploadedAttachment): boolean;
    error?: string | null;
  };
  /** Plan or Do for what is sent next. */
  mode?: ComposerModeState;
  /** The model the companion thinks with, and a way to change it. */
  model?: ComposerModelState;
  /** Workspace files for `@`. */
  files?: WorkspaceFileSource;
  /** Does what a plain request asks for at once; resolves to its Undo. */
  shortcuts?: (intent: ComposerIntent) => Promise<ComposerUndo | null>;
  onOpenPage?: (page: 'look' | 'permissions') => void;
}

export interface SessionViewProps {
  agent: AgentDetail;
  recentChats?: RecentChats;
  /** null for a new chat that has no session yet. */
  session: Session | null;
  messages: ChatMessage[];
  knownAttachments?: KnownRunAttachments;
  /** Messages on their way to the daemon (spec §15.5). */
  pending?: readonly PendingBubble[];
  /** The session's runs from its stream and ledger (spec §15.2). */
  runs?: readonly LiveRun[];
  actions?: TranscriptActions;
  /** Set for helper sessions: who wrote their user turns. */
  delegatedBy?: string | null;
  /** Read politely to screen readers when a reply finishes (spec §15.5). */
  announcement?: string;
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder?: () => void;
  /** The first page of messages has not arrived yet. */
  loadingHistory?: boolean;
  /** A new agent is writing its greeting: work in progress, not an empty
   *  chat, even before its run is known here. */
  greeting?: boolean;
  /** Optional next steps shown under that greeting. */
  firstChatOffers?: ReactNode;
  /** The session was deleted elsewhere. */
  missing: boolean;
  telegramAvailable: boolean;
  discordAvailable?: boolean;
  scrollerRef: RefObject<HTMLDivElement | null>;
  composer: SessionComposerState;
  onNewChat: () => void;
  onOpenWork: () => void;
  onRename: (title: string) => Promise<boolean>;
  onToggleArchived: () => void;
  onExport: () => void;
  onMoveToProject?: () => void;
  onOpenProject?: (projectId: string) => void;
  /** A check-in's automation, for its header (spec §15.2). */
  automation?: Automation | null;
  /** Opens the automation's editor on the Automations page. */
  onEditAutomation?: (automation: Automation) => void;
  notice?: ReactNode;
  browserTask?: {
    selection: BrowserSelection | null;
    attachments: readonly UploadedAttachment[];
    onSelection(selection: BrowserSelection | null): void;
  };
  /** Skill drafts learned in this chat, offered under its transcript. */
  skillDrafts?: {
    version: number;
    epoch: number;
    enabled: boolean;
    onReview?: () => void;
  };
  /** Root-owned bounded history window for a saved message search result. */
  historyAnchor?: {
    messageId: string;
    loading: boolean;
    error: string | null;
    onReturnToLatest(): void;
  };
  jumpRequestKey?: number;
  /** The transcript's newest message is in view (or not). */
  onAtBottomChange?: (atBottom: boolean) => void;
  /** Activity outside a historical window that refreshes its context estimate. */
  contextRefreshKey?: number | string;
  /** Second opinions on this chat's replies: `offers` puts the button on
   *  those the agent marked as worth checking; `refreshKey` reads
   *  its reviews again (one started with /review). */
  secondOpinions?: {
    api: SecondOpinionApi;
    refreshKey?: unknown;
    offers?: boolean;
  };
  controls?: Pick<
    ConversationControlProps,
    'onRevise' | 'onQueuePatch' | 'onCancel' | 'onOpenSource' | 'revising'
  >;
}

export type SessionFooter =
  | { kind: 'composer'; label?: string }
  | { kind: 'note'; text: string; action?: 'work' };

/** What replaces the composer for each kind (spec §3.2, §15.2). */
export function sessionFooter(
  session: Session | null,
  telegramAvailable: boolean,
  discordAvailable = false,
): SessionFooter {
  if (!session) return { kind: 'composer' };
  switch (session.kind) {
    case 'chat':
      return { kind: 'composer' };
    case 'telegram':
      return telegramAvailable
        ? { kind: 'composer', label: 'Reply on Telegram' }
        : {
            kind: 'note',
            text: 'This Telegram connection is not available. Reconnect it in Connectors to reply.',
          };
    case 'checkin':
      return { kind: 'composer', label: 'Reply to this check-in' };
    case 'discord':
      return discordAvailable
        ? { kind: 'composer', label: 'Reply on Discord' }
        : {
            kind: 'note',
            text: 'This Discord connection cannot deliver right now. Check its status in Connectors before replying.',
          };
    case 'job':
      return {
        kind: 'note',
        text: 'Job sessions are read-only. Follow the job in Work.',
        action: 'work',
      };
    case 'email':
      return {
        kind: 'note',
        text: "Review and send email drafts in Work. Automatic replies follow this mailbox's sender policy.",
        action: 'work',
      };
    case 'helper':
      return { kind: 'note', text: 'Helper sessions are read-only.' };
  }
}

function SessionHeader({
  session,
  projectActions,
  revisions,
  onRename,
  onToggleArchived,
  onExport,
  automation,
  onEditAutomation,
  usage,
}: {
  session: Session;
  projectActions: ReactNode;
  revisions?: ReactNode;
  onRename: (title: string) => Promise<boolean>;
  onToggleArchived: () => void;
  onExport: () => void;
  automation: Automation | null;
  onEditAutomation?: (automation: Automation) => void;
  usage: ReactNode;
}) {
  const [title, setTitle] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (title !== null) {
    return (
      <ChatOptions keepOpen>
        <form
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            if (!saving) setTitle(null);
          }}
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving || !title.trim()) return;
            setSaving(true);
            try {
              if (await onRename(title.trim())) setTitle(null);
            } finally {
              setSaving(false);
            }
          }}
        >
          <label>
            {session.kind === 'chat' ? 'Chat title' : 'Session title'}
            <Input
              className="session-rename"
              value={title}
              maxLength={120}
              autoFocus
              readOnly={saving}
              onFocus={({ currentTarget }) => {
                currentTarget.select();
                currentTarget.scrollLeft = 0;
              }}
              onValueChange={setTitle}
            />
          </label>
          <Button
            type="button"
            className="ui-button"
            data-stays=""
            disabled={saving}
            onClick={() => setTitle(null)}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            className="ui-button is-primary"
            data-stays=""
            disabled={saving || !title.trim()}
            focusableWhenDisabled={saving}
          >
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </form>
      </ChatOptions>
    );
  }

  return (
    <ChatOptions>
      <span className="session-kind-badge">
        {SESSION_KIND_LABELS[session.kind]}
        {automation
          ? ` · ${revealInvisible(describeTrigger(automation.trigger)).text}`
          : ''}
      </span>
      {usage}
      {session.capabilities.rename && (
        <button
          type="button"
          className={ghostBtnCls}
          data-stays=""
          onClick={() => setTitle(session.title)}
        >
          <PhosphorIcon name="pencil" />
          Rename
        </button>
      )}
      {session.capabilities.archive && (
        <button
          type="button"
          className={ghostBtnCls}
          onClick={onToggleArchived}
        >
          <PhosphorIcon name={session.archived ? 'return' : 'inbox'} />
          {session.archived ? 'Unarchive' : 'Archive'}
        </button>
      )}
      {session.capabilities.export && (
        <button type="button" className={ghostBtnCls} onClick={onExport}>
          <PhosphorIcon name="download" />
          Export
        </button>
      )}
      {automation && onEditAutomation && (
        <button
          type="button"
          className={ghostBtnCls}
          onClick={() => onEditAutomation(automation)}
        >
          <PhosphorIcon name="clock" />
          Edit automation
        </button>
      )}
      {projectActions}
      {revisions}
    </ChatOptions>
  );
}

function imageTool(name: unknown) {
  return name === 'generate_image' || name === 'edit_image';
}

function imageActivity(
  runs: readonly LiveRun[],
  agentId: string | null,
  sessionId: string | null,
) {
  const changes: unknown[] = [];
  for (const { run, tools } of runs) {
    if (run.agentId !== agentId || run.sessionId !== sessionId) continue;
    const before = changes.length;
    for (const name of run.toolsStarted)
      if (imageTool(name)) changes.push(name);
    for (const tool of tools)
      if (imageTool(tool.name))
        changes.push([tool.stepId, tool.toolCallId, tool.status]);
    for (const receipt of run.actionReceipts ?? [])
      if (imageTool(receipt.name))
        changes.push([receipt.toolCallId, receipt.status]);
    if (changes.length > before) changes.push([run.id, run.status]);
  }
  return changes.length ? JSON.stringify(changes) : '';
}

function browserRunId(runs: readonly LiveRun[]) {
  let active;
  let latest;
  for (const { run } of runs) {
    if (isActiveRun(run)) {
      if (!active || run.createdAtMs > active.createdAtMs) active = run;
    } else if (
      run.status !== 'queued' &&
      (!latest || run.createdAtMs > latest.createdAtMs)
    ) {
      latest = run;
    }
  }
  return (active ?? latest)?.id ?? null;
}

const EMPTY_PENDING: readonly PendingBubble[] = [];
const EMPTY_RUNS: readonly LiveRun[] = [];
// One element, so a render of the view keeps the message list's props.
const NO_MESSAGES = <p className="session-footer-note">No messages yet.</p>;

/** The name saved with a memory when the agent's own name is not at hand. */
const GENERIC_SAVE_AGENT_NAME = 'Helper agent';

/** One session (or a new chat): its transcript and composer (spec §15.2). */
export function SessionView({
  agent,
  recentChats,
  session,
  messages,
  knownAttachments,
  pending = EMPTY_PENDING,
  runs = EMPTY_RUNS,
  actions,
  delegatedBy = null,
  announcement = '',
  hasOlder,
  loadingOlder,
  onLoadOlder,
  loadingHistory = false,
  greeting = false,
  firstChatOffers,
  missing,
  telegramAvailable,
  discordAvailable = false,
  scrollerRef,
  composer,
  onNewChat,
  onOpenWork,
  onRename,
  onToggleArchived,
  onExport,
  automation = null,
  onMoveToProject,
  onOpenProject,
  onEditAutomation,
  notice = null,
  browserTask,
  skillDrafts,
  historyAnchor,
  jumpRequestKey,
  onAtBottomChange,
  contextRefreshKey,
  controls,
  secondOpinions: secondOpinionOptions,
}: SessionViewProps) {
  // The session record names its agent, so a helper's session saves to that
  // helper even when the agents list does not hold it (then `agent` is the
  // companion); the name is the agent's only when the ids match.
  const saveAgentId = session?.agentId ?? null;
  const saveAgentName =
    saveAgentId === agent.id ? agent.name : GENERIC_SAVE_AGENT_NAME;
  const sessionId = session?.id ?? null;
  const viewRef = useRef<HTMLElement | null>(null);
  const [imageSelectionError, setImageSelectionError] = useState<string | null>(
    null,
  );
  const [imageDraftFocus, setImageDraftFocus] = useState(0);
  useResetOnChange(
    [
      session?.agentId,
      sessionId,
      session?.clearGeneration,
      composer.disabled,
      composer.offline,
    ],
    () => {
      setImageSelectionError(null);
      setImageDraftFocus(0);
    },
  );
  const chooseSavedImage = (attachment: UploadedAttachment): boolean => {
    if (
      !session?.capabilities.send ||
      composer.disabled ||
      composer.offline ||
      composer.sending ||
      !composer.attachments?.onUseSaved
    )
      return false;
    const otherImage = composer.attachments.items.some(
      (item) =>
        (item.kind === 'image' ||
          item.attachment?.kind === 'image' ||
          item.savedAttachmentId) &&
        (item.attachment?.id ?? item.savedAttachmentId) !== attachment.id,
    );
    if (otherImage) {
      setImageSelectionError(
        'Remove the other selected image before choosing this version to edit.',
      );
      return false;
    }
    if (!composer.attachments.onUseSaved(attachment)) {
      setImageSelectionError(
        'This saved image could not be added. Remove an attachment and try again.',
      );
      return false;
    }
    setImageSelectionError(null);
    setImageDraftFocus((value) => value + 1);
    return true;
  };
  useEffect(() => {
    if (!imageDraftFocus) return;
    const frame = requestAnimationFrame(() =>
      viewRef.current
        ?.querySelector<HTMLTextAreaElement>('[data-workspace-composer]')
        ?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [imageDraftFocus]);
  // Text deltas replace the runs array without changing image history.
  const imageKey = useMemo(
    () => imageActivity(runs, saveAgentId, sessionId),
    [runs, saveAgentId, sessionId],
  );
  const imageRefresh = useMemo(
    () => ({ messages, imageKey, contextRefreshKey }),
    [messages, imageKey, contextRefreshKey],
  );
  const savedImageWork = useMemo(() => {
    const imageCalls = new Set(
      messages.flatMap((message) => {
        const calls =
          message.role === 'Assistant'
            ? message.content.metadata?.toolCalls
            : null;
        return Array.isArray(calls)
          ? calls.flatMap((call: unknown) => {
              if (
                !call ||
                typeof call !== 'object' ||
                !('name' in call) ||
                !('id' in call)
              )
                return [];
              return imageTool(call.name) && typeof call.id === 'string'
                ? [call.id]
                : [];
            })
          : [];
      }),
    );
    return messages.some(
      (message) =>
        message.role === 'Tool' &&
        typeof message.content.metadata?.toolCallId === 'string' &&
        imageCalls.has(message.content.metadata.toolCallId),
    );
  }, [messages]);
  const exportScope = useMemo(
    () =>
      saveAgentId && sessionId ? { agentId: saveAgentId, sessionId } : null,
    [saveAgentId, sessionId],
  );
  const interactions = useSessionInteractions({
    agentId: session?.agentId ?? null,
    sessionId,
    client: daemon.interactions,
    enabled:
      Boolean(daemon.interactions) &&
      session?.kind === 'chat' &&
      !composer.offline &&
      !missing,
    refreshKey: `${messages.length}:${runs.length}`,
    resetKey: session?.clearGeneration,
  });
  const [{ advancedInput }] = useAppearancePreferences();
  const checks = useOutcomeChecks({
    scope: JSON.stringify([
      session?.agentId ?? agent.id,
      sessionId,
      session?.clearGeneration,
      session?.projectId,
      session?.projectBindingRevision,
      composer.savedAttachmentCount,
      composer.attachments?.items.map(
        (item) => item.attachment?.id ?? item.savedAttachmentId ?? item.localId,
      ),
    ]),
    text: composer.draft,
    advanced: advancedInput,
    eligible:
      !browserTask?.selection &&
      (!session ||
        (session.kind === 'chat' &&
          ['web', 'api'].includes(session.origin) &&
          !session.parentRunId &&
          session.capabilities.send)) &&
      Boolean(
        composer.outcome ||
        composer.literalDraft ||
        !/^\s*\//.test(composer.draft),
      ),
    disabled: composer.disabled || composer.offline || composer.sending,
    project: Boolean(session?.projectId),
    recovered: composer.outcome,
  });
  const waitingRunKey = JSON.stringify(
    interactions.clarifications
      .filter((request) => request.status === 'pending')
      .map((request) => request.runId),
  );
  useEffect(() => {
    setPresenceWaitingForAnswer(JSON.parse(waitingRunKey));
    return () => setPresenceWaitingForAnswer([]);
  }, [waitingRunKey]);
  const sendWithSideQuestion = (override?: string) => {
    const text = override ?? composer.draft;
    if (
      !composer.literalDraft &&
      !composer.outcome &&
      session?.kind === 'chat' &&
      /^\s*\/btw(?:\s|$)/.test(text)
    ) {
      const question = text.trimStart().slice(4).trim();
      if (!question) {
        composer.setDraft('/btw ');
        return;
      }
      void interactions.ask(question);
      composer.setDraft('');
      return;
    }
    if (text !== composer.draft) {
      composer.onSend(override);
      return;
    }
    checks.submit((definition) => {
      if (definition === undefined) composer.onSend(override);
      else composer.onSend(override, definition);
    });
  };
  const voiceKey =
    composer.conversationKey ??
    `${session?.agentId ?? agent.id}\u0000${sessionId ?? 'home'}`;
  const [browserOpen, setBrowserOpen] = useState(false);
  useResetOnChange([voiceKey, missing], () => setBrowserOpen(false));
  const footer = sessionFooter(session, telegramAvailable, discordAvailable);
  const voiceUnavailable =
    missing ||
    composer.disabled ||
    composer.offline ||
    composer.voiceDisabled === true;
  const talk = useTalk(
    composer.talk,
    session,
    voiceKey,
    voiceUnavailable || footer.kind !== 'composer',
    runs,
    messages,
  );
  const readAloud = useReadAloud(
    voiceKey,
    voiceUnavailable || !!talk?.active,
    session?.kind === 'chat' &&
      composer.nativeVoice?.agentId === session.agentId &&
      composer.nativeVoice.sessionId === session.id
      ? { agentId: session.agentId, sessionId: session.id, messages }
      : undefined,
  );
  const speaking = readAloud.speakingMessageId !== null || !!talk?.speaking;
  useEffect(() => {
    setPresenceSpeaking(speaking);
  }, [speaking]);
  useEffect(() => () => setPresenceSpeaking(false), []);
  const saveTarget = useMemo(
    () =>
      saveAgentId && sessionId
        ? { agentId: saveAgentId, agentName: saveAgentName, sessionId }
        : null,
    [saveAgentId, saveAgentName, sessionId],
  );
  const { save, savedState } = useSaveToMemory(saveTarget);
  const finishedRuns = runs.filter((item) =>
    isTerminalRunStatus(item.run.status),
  ).length;
  const contextModel = JSON.stringify([
    composer.model?.provider ?? agent.provider,
    composer.model?.current ?? agent.model,
  ]);
  const sessionDetails = useSessionDetails(
    session
      ? {
          agentId: session.agentId,
          sessionId: session.id,
          clearGeneration: session.clearGeneration,
        }
      : null,
    JSON.stringify([
      contextModel,
      finishedRuns,
      messages.length,
      session?.summary?.createdAtMs,
      session?.contextTrimmed?.atMs,
      contextRefreshKey,
    ]),
    !composer.offline && !missing,
    contextModel,
  );
  const secondOpinions = useSecondOpinions(
    session ? secondOpinionOptions?.api : undefined,
    session?.agentId ?? '',
    session?.id ?? '',
    session?.clearGeneration ?? 0,
    secondOpinionOptions?.refreshKey,
    secondOpinionOptions?.offers,
  );
  const transcriptActions = useMemo<TranscriptActions>(
    () => ({
      ...actions,
      outcomeReviewEnabled: !composer.offline && !missing,
      onSaveToMemory: save,
      savedToMemory: savedState,
      secondOpinions,
    }),
    [actions, save, savedState, secondOpinions, composer.offline, missing],
  );
  const conversation = useMemo(
    () => ({ ...agent, id: session?.agentId ?? agent.id, messages }),
    [agent, session?.agentId, messages],
  );
  const trimmedThrough =
    session?.contextTrimmed?.droppedThroughMessageId ?? null;
  // History is built apart from the runs and sends, so a streamed delta
  // rebuilds only what it changes and history items keep their identity.
  const history = useMemo(
    () => buildHistory({ messages, trimmedThrough, delegatedBy }),
    [messages, trimmedThrough, delegatedBy],
  );
  const items = useMemo(
    () => placeRuns(history, { runs, pending, olderHistory: hasOlder }),
    [history, runs, pending, hasOlder],
  );
  const usedTools = items.some(
    (item) =>
      item.kind === 'tools' ||
      (item.kind === 'run' && item.live.tools.length > 0),
  );
  const decided = useDecidedApprovals(
    session?.agentId ?? agent.id,
    sessionId,
    usedTools
      ? runs
          .flatMap(({ approvals }) => approvals.map(({ id }) => id))
          .join('\u0000')
      : null,
  );
  if (missing) {
    return (
      <section
        className="flex h-full min-h-0 flex-col items-center justify-center gap-3 p-6 text-center"
        aria-label="Session"
      >
        <p className="text-sm text-ink-2">This session was deleted.</p>
        <button type="button" className={ghostBtnCls} onClick={onNewChat}>
          Return to main chat
        </button>
      </section>
    );
  }
  // A run the transcript shows speaks for itself; the thinking indicator
  // covers active runs it does not know about (no stream).
  const thinking =
    composer.sending ||
    (greeting && items.length === 0) ||
    ((session?.activeRuns ?? 0) > 0 &&
      !runs.some((item) => !isTerminalRunStatus(item.run.status)));
  const ownChat = !session || session.kind === 'chat';
  // The oldest request waits in the box; any others keep their own buttons.
  const boxApproval =
    footer.kind === 'composer'
      ? runs
          .filter(({ run }) => isActiveRun(run))
          .flatMap(({ approvals }) => approvals)
          .find(decidedInComposer)
      : undefined;
  // The browser panel opens from the composer's + button, or stands alone
  // when the session has no composer.
  const browserControls = browserTask &&
    (!session || session.kind === 'chat') && (
      <BrowserTaskControls
        key={voiceKey}
        onDismiss={
          footer.kind === 'composer'
            ? () => {
                browserTask.onSelection(null);
                setBrowserOpen(false);
              }
            : undefined
        }
        agentId={agent.id}
        runId={browserRunId(runs)}
        disabled={
          composer.disabled ||
          composer.sending ||
          Boolean(composer.runActive) ||
          checks.enabled
        }
        offline={composer.offline}
        attachments={browserTask.attachments}
        selection={browserTask.selection}
        onSelection={browserTask.onSelection}
      />
    );
  const sessionTools = (
    <>
      {browserControls}
      {session?.kind === 'chat' &&
        composer.nativeVoice?.agentId === session.agentId &&
        composer.nativeVoice.sessionId === session.id && (
          <details className="composer-speech-options">
            <summary>Spoken replies</summary>
            <NativeSpeech
              agentId={session.agentId}
              sessionId={session.id}
              conversationKey={voiceKey}
              messages={messages}
              disabled={
                missing ||
                composer.disabled ||
                composer.offline ||
                composer.sending ||
                Boolean(composer.runActive) ||
                !!talk?.active ||
                composer.voiceDisabled === true
              }
            />
          </details>
        )}
    </>
  );
  const renderMessages = (inlineResults?: ReactNode) => (
    <MessageList
      agent={conversation}
      items={items}
      actions={transcriptActions}
      sending={thinking}
      scrollerRef={scrollerRef}
      hasOlder={hasOlder}
      loadingOlder={loadingOlder}
      onLoadOlder={onLoadOlder}
      loading={loadingHistory}
      underFirst={firstChatOffers}
      emptyState={session && session.kind !== 'chat' ? NO_MESSAGES : undefined}
      readAloud={readAloud}
      conversationKey={voiceKey}
      knownAttachments={knownAttachments}
      highlightMessageId={historyAnchor?.messageId}
      jumpRequestKey={jumpRequestKey}
      jumpReady={
        !historyAnchor || (!historyAnchor.loading && !historyAnchor.error)
      }
      onJumpToLatest={historyAnchor?.onReturnToLatest}
      onAtBottomChange={onAtBottomChange}
      summary={session?.mainChat ? (session.summary ?? undefined) : undefined}
      summaryKey={session?.id ?? 'new'}
      tail={
        <>
          {inlineResults}
          {session?.kind === 'chat' && (
            <div
              className="conversation-questions"
              aria-label="Conversation questions"
            >
              {interactions.clarifications.map((request) => (
                <ClarificationCard
                  key={request.id}
                  request={request}
                  onAnswer={interactions.answer}
                />
              ))}
              {interactions.sideQuestions.map((question) => (
                <SideQuestionCard
                  key={question.id}
                  question={question.question}
                  pending={question.pending}
                  answer={question.answer}
                  error={question.error}
                />
              ))}
              {interactions.error && (
                <p role="status">
                  Questions unavailable: {interactions.error}{' '}
                  <button
                    type="button"
                    className={ghostBtnCls}
                    onClick={interactions.refresh}
                  >
                    Retry questions
                  </button>
                </p>
              )}
            </div>
          )}
          {agent.workspaceRole !== 'helper' &&
          (!session ||
            (session.kind === 'chat' && session.agentId === agent.id)) ? (
            <ChatWorkflows
              key={`${agent.id}:${session?.id ?? 'new'}`}
              agent={agent}
              session={session}
              online={!composer.offline}
              refreshKey={`${messages.length}:${messages.at(-1)?.id ?? ''}:${runs.map(({ run }) => `${run.id}:${run.status}`).join(',')}:${session?.activeRuns ?? 0}:${composer.sending}:${contextRefreshKey ?? ''}`}
            />
          ) : undefined}
        </>
      }
    />
  );
  const usage =
    footer.kind === 'composer' && session && !missing
      ? getChatUsage({
          model: composer.model,
          totals: sessionDetails.usage,
          usage: composer.offline
            ? undefined
            : sessionDetails.settled
              ? sessionDetails.contextUsage
              : session.contextUsage,
        })
      : null;
  const usageLine =
    footer.kind === 'note' ? sessionTokenLine(sessionDetails.usage) : null;
  const usageOption =
    usage && session ? (
      <ChatUsage
        key={JSON.stringify([
          session.agentId,
          session.id,
          session.clearGeneration,
        ])}
        data={usage}
        stale={sessionDetails.stale}
      />
    ) : usageLine ? (
      <span className="session-usage-line">{usageLine}</span>
    ) : null;
  const projectId = session?.projectId;
  const projectActions =
    session && (onMoveToProject || (projectId && onOpenProject)) ? (
      <>
        {projectId && onOpenProject && (
          <button type="button" onClick={() => onOpenProject(projectId)}>
            <PhosphorIcon name="folder" size={16} />
            Open project
          </button>
        )}
        {onMoveToProject && (
          <button type="button" onClick={onMoveToProject}>
            <PhosphorIcon name="folder" size={16} />
            Move to project
          </button>
        )}
      </>
    ) : null;
  // Under a Settings page the box asks about that page, so nothing greets.
  const emptyChat =
    !composer.placeholder &&
    (!session || session.kind === 'chat') &&
    !loadingHistory &&
    !thinking &&
    items.length === 0;
  const view = (
    <section
      ref={viewRef}
      className="flex h-full min-h-0 flex-col"
      aria-label={session?.title ?? 'New chat'}
      data-main-chat={session?.mainChat ? 'true' : undefined}
    >
      {session && session.mainChat !== true ? (
        <SessionHeader
          key={`${session.agentId}\u0000${session.id}`}
          session={session}
          projectActions={projectActions}
          revisions={
            controls && (
              <ConversationRevisions
                key={`${session.agentId}:${session.id}`}
                session={session}
                messages={messages}
                runs={runs.map((item) => item.run)}
                enabled={!composer.disabled && !composer.offline}
                revising={controls.revising}
                onRevise={controls.onRevise}
                onOpenSource={controls.onOpenSource}
              />
            )
          }
          onRename={onRename}
          onToggleArchived={onToggleArchived}
          onExport={onExport}
          automation={automation}
          onEditAutomation={onEditAutomation}
          usage={usageOption}
        />
      ) : usageOption || projectActions ? (
        <ChatOptions>
          {usageOption}
          {projectActions}
        </ChatOptions>
      ) : null}
      {/* Notices start below the bar; the messages start behind it. */}
      <div className="chat-notices">
        {session && (
          <SessionContinuity
            key={`${session.agentId}\u0000${session.id}`}
            session={session}
          />
        )}
        {notice}
        {session?.kind === 'chat' && actions?.automationCards && (
          <PendingGoalChecks
            session={session}
            automations={actions.automationCards.automations}
            onCancel={
              actions.automationCards.online
                ? actions.onUndoAutomation
                : undefined
            }
          />
        )}
        {session && controls && (
          <ConversationControls
            key={`${session.agentId}:${session.id}`}
            session={session}
            runs={runs.map((item) => item.run)}
            enabled={!composer.disabled && !composer.offline}
            onQueuePatch={controls.onQueuePatch}
            onCancel={controls.onCancel}
          />
        )}
        {historyAnchor && (
          <div className="session-history-anchor">
            <p role={historyAnchor.error ? 'alert' : 'status'}>
              {historyAnchor.loading
                ? 'Loading saved message…'
                : (historyAnchor.error ??
                  'Viewing a saved message in its conversation.')}
            </p>
            {hasOlder && onLoadOlder && !historyAnchor.loading && (
              <button
                type="button"
                className={ghostBtnCls}
                disabled={loadingOlder}
                onClick={onLoadOlder}
              >
                {historyAnchor.error
                  ? 'Retry older messages'
                  : 'Load older messages'}
              </button>
            )}
            <button
              type="button"
              className={ghostBtnCls}
              onClick={historyAnchor.onReturnToLatest}
            >
              Return to latest messages
            </button>
          </div>
        )}
        {/* Mounted empty and filled when an error arrives, so it is
         *  announced (S3b-E). */}
        <div role="status">
          {session?.compactionError ? (
            <p className="px-4 pt-3 text-xs text-ink-3">
              Earlier messages could not be summarized:{' '}
              {session.compactionError.message}
            </p>
          ) : null}
        </div>
      </div>
      {renderMessages()}
      {(!session || session.kind === 'chat') &&
        !loadingHistory &&
        items.length === 0 && <PreviousLocalResult />}
      {session?.kind === 'chat' && (
        <ImageGallery
          agentId={session.agentId}
          sessionId={session.id}
          clearGeneration={session.clearGeneration ?? 0}
          refreshKey={imageRefresh}
          knownImageWork={Boolean(imageKey) || savedImageWork}
          enabled={!composer.offline && !missing}
        />
      )}
      {imageSelectionError && (
        <p role="alert" className="px-4 text-sm text-danger">
          {imageSelectionError}
        </p>
      )}
      {session?.kind === 'chat' && skillDrafts && (
        <SessionSkillDrafts
          sessionId={session.id}
          version={skillDrafts.version}
          epoch={skillDrafts.epoch}
          enabled={skillDrafts.enabled}
          onReview={skillDrafts.onReview}
        />
      )}
      {readAloud.error && (
        <p role="alert" className="px-4 text-sm text-danger">
          {readAloud.error}{' '}
          {readAloud.showVoiceSettings && (
            <a className="underline" href="#/you/voice">
              Voice settings
            </a>
          )}
        </p>
      )}
      {footer.kind !== 'composer' && (
        <div className="session-tools">{sessionTools}</div>
      )}
      {usage?.context && (
        <ContextWarning usage={usage.context} agentName={agent.name} />
      )}
      {footer.kind === 'composer' ? (
        <Composer
          agentName={agent.name}
          recentChats={recentChats}
          showStarters={emptyChat}
          label={footer.label}
          placeholder={composer.placeholder}
          draft={composer.draft}
          setDraft={composer.setDraft}
          sending={composer.sending}
          disabled={composer.disabled}
          offline={composer.offline}
          onSend={sendWithSideQuestion}
          error={composer.error}
          onDismissError={composer.onDismissError}
          recovery={composer.recovery}
          commands={
            composer.literalDraft || composer.outcome
              ? undefined
              : session?.kind === 'discord'
                ? composer.commands?.filter((command) => !command.skill)
                : session?.kind === 'chat'
                  ? [
                      ...(composer.commands ?? []),
                      {
                        name: 'btw',
                        description: 'Ask a side question while work continues',
                        needs: 'a question',
                        placeholder: '<question>',
                      },
                    ]
                  : composer.commands
          }
          runActive={composer.runActive}
          onStop={composer.onStop}
          onSteer={
            checks.enabled || composer.outcome ? undefined : composer.onSteer
          }
          conversationKey={voiceKey}
          voiceDisabled={composer.voiceDisabled || talk?.open}
          talk={talk}
          onBrowserTask={
            browserControls && !browserOpen
              ? () => setBrowserOpen(true)
              : undefined
          }
          nativeVoice={
            !session || session.kind === 'chat'
              ? composer.nativeVoice
              : undefined
          }
          attachments={
            session?.kind === 'discord' ? undefined : composer.attachments
          }
          savedAttachmentCount={composer.savedAttachmentCount}
          onAddChecks={checks.addManual}
          mode={ownChat ? composer.mode : undefined}
          // Without the chip a planning chat says so above the draft, so it
          // never plans unseen.
          modeChip={advancedInput}
          files={ownChat ? composer.files : undefined}
          shortcuts={
            ownChat &&
            !browserTask?.selection &&
            !composer.literalDraft &&
            !composer.outcome &&
            !checks.enabled
              ? composer.shortcuts
              : undefined
          }
          onOpenPage={ownChat ? composer.onOpenPage : undefined}
          approval={
            boxApproval && {
              id: boxApproval.id,
              render: (part) => (
                <ComposerApproval
                  key={boxApproval.id}
                  approval={boxApproval}
                  onDecide={actions?.onDecideApproval}
                  canPersist={boxApproval.agentId === actions?.companionAgentId}
                  {...part}
                />
              ),
            }
          }
          model={advancedInput ? composer.model : undefined}
          tools={
            <>
              {emptyChat &&
                !composer.draft &&
                !composer.disabled &&
                !composer.attachments?.items.length && (
                  <div className="chat-welcome">
                    <ChatGreeting
                      name={
                        agent.workspaceRole === 'helper'
                          ? undefined
                          : ownerNameFromSystem(agent.system)
                      }
                    />
                  </div>
                )}
              {browserOpen && browserControls && (
                <div className="session-tools composer-browser-tools">
                  {browserControls}
                </div>
              )}
              {checks.controls}
              {session?.kind === 'chat' &&
                !composer.outcome &&
                !composer.literalDraft &&
                /^\s*\/btw\s+\S/.test(composer.draft) && (
                  <button
                    type="button"
                    className={ghostBtnCls}
                    disabled={composer.offline || composer.disabled}
                    onClick={() => sendWithSideQuestion()}
                  >
                    Ask side question
                  </button>
                )}
            </>
          }
        />
      ) : (
        <div className="session-footer-note" role="note">
          <p>{footer.text}</p>
          {session?.kind === 'discord' &&
            session.capabilities.stop &&
            composer.onStop && (
              <button
                type="button"
                className={ghostBtnCls}
                onClick={composer.onStop}
              >
                Stop
              </button>
            )}
          {footer.action === 'work' && (
            <button type="button" className={ghostBtnCls} onClick={onOpenWork}>
              Open Work
            </button>
          )}
        </div>
      )}
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
    </section>
  );
  return (
    <ChatExportScope.Provider value={exportScope}>
      <ComposerApprovalId.Provider value={boxApproval?.id ?? null}>
        <DecidedApprovals.Provider value={decided}>
          {talk && <CallTitle talk={talk} />}
          <ProjectKnowledgeChatScope
            agentId={session?.agentId ?? agent.id}
            projectId={session?.projectId ?? null}
            sessionId={sessionId ?? ''}
            clearGeneration={session?.clearGeneration ?? 0}
            bindingRevision={session?.projectBindingRevision ?? 0}
          >
            {session?.kind === 'chat' ? (
              <WorkspaceArtifactLayout
                agentId={session.agentId}
                sessionId={session.id}
                clearGeneration={session.clearGeneration ?? 0}
                onUseSavedImage={
                  session.capabilities.send &&
                  !composer.disabled &&
                  !composer.offline &&
                  composer.attachments?.onUseSaved
                    ? chooseSavedImage
                    : undefined
                }
              >
                {view}
              </WorkspaceArtifactLayout>
            ) : (
              view
            )}
          </ProjectKnowledgeChatScope>
        </DecidedApprovals.Provider>
      </ComposerApprovalId.Provider>
    </ChatExportScope.Provider>
  );
}
