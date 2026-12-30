import { useResetOnChange } from '../hooks/useResetOnChange';
import { useEffect, useState, type ReactNode } from 'react';
import type { Automation } from '@animaos/sdk';
import { Button } from '@ui-sdk/react/button';

import {
  AutomationEditor,
  type AutomationDraft,
} from '../components/automations/AutomationEditor';
import {
  AutomationHistory,
  type ShowInChat,
} from '../components/automations/AutomationHistory';
import {
  SettingsCard,
  SettingsEmpty,
  SettingsMore,
  SettingsRow,
  SettingsRows,
  SettingsSection,
} from '../components/settings/SettingsKit';
import { Switch } from '../components/ui-bits';
import type { AutomationsView } from '../hooks/useAutomations';
import { formatWhen } from '../lib/approvals';
import {
  destinationChips,
  groupAutomations,
  isInterrupted,
  type DestinationChip,
} from '../lib/automation-cards';
import {
  AGENT_CREATED_NOTE,
  OUTCOME_LABELS,
  describeActiveHours,
  scheduleSentence,
  localTimeZone,
} from '../lib/automations';
import { revealInvisible } from '../lib/skills';
import {
  needsRecipient,
  NO_DESTINATIONS,
  type AutomationDestination,
} from '../lib/automation-destinations';

export interface AutomationsPageProps {
  view: AutomationsView;
  agentId: string;
  agentName: string;
  /** `LiveState.automationsVersion`, so an open history reads again. */
  version: number;
  online: boolean;
  destinations?: readonly AutomationDestination[];
  /** An automation to open in the editor ("Edit automation" in a check-in). */
  focusId?: string | null;
  onFocusHandled?: () => void;
  /** Goes to the main chat, at the automation's card when it is loaded. */
  onShowInChat: ShowInChat;
  /** The step by step work, between the list and the check-in. */
  steps?: ReactNode;
}

const DESTINATIONS: Record<
  Exclude<DestinationChip['kind'], 'discord' | 'telegram'>,
  string
> = {
  main: 'your main chat',
  origin: 'the chat it was made in',
  note: 'a note in your main chat',
  connector: 'a recipient that needs review',
};

function destination(chip: DestinationChip): string {
  return 'label' in chip
    ? revealInvisible(chip.label).text
    : DESTINATIONS[chip.kind];
}

const rowId = (id: string) => `settings-automation-${id}`;

/** What runs by itself: each automation as one row with its switch, and the
 *  rest when opened. What one says always lands in the main chat; the opened
 *  row says where else it goes. */
export function AutomationsPage({
  view,
  agentId,
  agentName,
  version,
  online,
  destinations = NO_DESTINATIONS,
  focusId = null,
  onFocusHandled,
  onShowInChat,
  steps,
}: AutomationsPageProps) {
  /** The automation being changed, or 'new'. */
  const [editing, setEditing] = useState<string | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  useResetOnChange([focusId, view.automations, onFocusHandled], () => {
    if (!focusId) return;
    const focused = view.automations.find((item) => item.id === focusId);
    if (focused?.goalCheck) setHistoryId(focused.id);
    else if (focused) setEditing(focused.id);
  });
  useEffect(() => {
    if (!focusId || !view.automations.some((item) => item.id === focusId))
      return;
    const row = document.getElementById(rowId(focusId));
    if (row instanceof HTMLDetailsElement) {
      row.open = true;
      row.scrollIntoView?.({ block: 'start' });
    }
    onFocusHandled?.();
  }, [focusId, view.automations, onFocusHandled]);

  const save = async (current: Automation | null, draft: AutomationDraft) => {
    let saved = false;
    if (current) {
      saved = await view.update(current, {
        // The daemon refuses an empty name; the target is sent only when
        // the owner changed it.
        ...(draft.name ? { name: draft.name } : {}),
        prompt: draft.prompt,
        ...(draft.target ? { target: draft.target } : {}),
        activeHours: draft.activeHours,
        ...(current.deliveryHours || draft.deliveryHours
          ? { deliveryHours: draft.deliveryHours }
          : {}),
        ...(draft.trigger ? { trigger: draft.trigger } : {}),
      });
    } else if (draft.trigger) {
      saved = await view.create({
        prompt: draft.prompt,
        trigger: draft.trigger,
        target: draft.target ?? { type: 'workspace' },
        ...(draft.name ? { name: draft.name } : {}),
        ...(draft.activeHours ? { activeHours: draft.activeHours } : {}),
        ...(draft.deliveryHours ? { deliveryHours: draft.deliveryHours } : {}),
      });
    }
    if (saved) setEditing(null);
    return saved;
  };
  const editor = (automation: Automation | null) => (
    <AutomationEditor
      key={automation?.id ?? 'new'}
      automation={automation}
      destinations={destinations}
      onSave={(draft) => save(automation, draft)}
      onCancel={() => setEditing(null)}
    />
  );

  // The check-in has a row of its own, unless one of its runs needs the owner.
  const heartbeat = view.automations.find(
    (item) => item.preset === 'heartbeat' && !isInterrupted(item),
  );
  const groups = groupAutomations(
    view.automations.filter((item) => item !== heartbeat),
  );
  const active = [
    ...groups.needsReview,
    ...groups.repeating,
    ...groups.upcoming,
  ];

  const row = (automation: Automation, finished = false) => {
    // Names and prompts can be the companion's: invisible
    // characters are shown as markers, never rendered.
    const name = revealInvisible(automation.name).text;
    const prompt = revealInvisible(automation.prompt).text;
    const interrupted = isInterrupted(automation);
    const failures = automation.counters.consecutiveFailures;
    const plain = !finished && !automation.goalCheck;
    const chips = destinationChips(automation, destinations);
    const reviewRecipient =
      needsRecipient(automation) ||
      chips.some((item) => item.kind === 'connector');
    const places = chips.map(destination);
    const next = finished
      ? automation.doneAtMs != null
        ? `Done at ${formatWhen(automation.doneAtMs)}${automation.removesAtMs != null ? ` · clears ${formatWhen(automation.removesAtMs)}` : ''}`
        : automation.enabled
          ? `Snoozed until ${formatWhen(automation.nextDueAtMs)}`
          : `Waiting for you since ${formatWhen(automation.lastFiredAtMs ?? 0)}`
      : automation.goalCheck && !automation.enabled
        ? automation.running
          ? 'Checking now'
          : 'Follow-up ended'
        : automation.running
          ? 'Running now'
          : !automation.enabled
            ? 'Paused'
            : automation.trigger.type === 'event'
              ? 'Waiting for event'
              : `Next run ${formatWhen(automation.nextDueAtMs)}`;
    return (
      <SettingsMore
        key={automation.id}
        as={automation === heartbeat ? 'div' : 'li'}
        eager
        part={`automation-${automation.id}`}
        title={name}
        className="automation-row"
        value={
          reviewRecipient ? (
            <span className="settings-late">Choose a recipient</span>
          ) : interrupted ? (
            <span className="settings-late">Needs you to check it</span>
          ) : failures > 0 ? (
            <span className="settings-late">
              {failures === 1
                ? 'The last run failed'
                : `The last ${failures} runs failed`}
            </span>
          ) : finished ? (
            next
          ) : (
            `${scheduleSentence(automation.trigger)}${automation.enabled || automation.goalCheck ? '' : ' · Paused'}`
          )
        }
        control={
          plain ? (
            <Switch
              label={name}
              checked={automation.enabled}
              disabled={!online || (reviewRecipient && !automation.enabled)}
              agentConfirmation="Turn this automation on or off."
              onChange={(enabled) => void view.setEnabled(automation, enabled)}
            />
          ) : undefined
        }
      >
        <article aria-label={name}>
          {editing === automation.id ? (
            editor(automation)
          ) : (
            <>
              <pre className="automation-prompt">{prompt}</pre>
              <p>
                {/* The row above says when, unless something is wrong. */}
                {!finished &&
                  (interrupted || failures > 0) &&
                  `${scheduleSentence(automation.trigger)}. `}
                {next}.
                {automation.lastOutcome &&
                  !interrupted &&
                  ` Last time: ${OUTCOME_LABELS[automation.lastOutcome.status]}.`}
                {!reviewRecipient &&
                  places.length > 0 &&
                  ` Goes to ${places.join(' and ')}.`}
              </p>
              {reviewRecipient && (
                <p className="automation-problem">
                  The saved recipient is unavailable. Choose a destination
                  before running this automation again.
                </p>
              )}
              {automation.activeHours && (
                <p>Only {describeActiveHours(automation.activeHours)}.</p>
              )}
              {automation.deliveryHours && (
                <p>
                  Reports deliver{' '}
                  {describeActiveHours(automation.deliveryHours)}.
                </p>
              )}
              {Boolean(automation.pendingReportCount) && (
                <p>{automation.pendingReportCount} waiting for delivery</p>
              )}
              {automation.createdBy.kind === 'agent' && (
                <p>{AGENT_CREATED_NOTE}</p>
              )}
              {interrupted && (
                <p>
                  <strong>Needs review</strong>. The interrupted run may have
                  completed some effects. Check what it did in the main chat,
                  and anything it touched, before you run it again or turn it
                  on.
                </p>
              )}
              {confirming === automation.id ? (
                <div className="sk-actions">
                  <span>
                    {automation.goalCheck
                      ? 'Cancel this follow-up? Its replies stay in the chat it was made in.'
                      : 'Remove it? Its cards stay in the main chat.'}
                  </span>
                  <button
                    type="button"
                    className="ui-button"
                    onClick={() => {
                      setConfirming(null);
                      void view.remove(automation);
                    }}
                  >
                    Yes, remove
                  </button>
                  <button
                    type="button"
                    className="ui-button"
                    onClick={() => setConfirming(null)}
                  >
                    Keep
                  </button>
                </div>
              ) : (
                <div className="sk-actions">
                  {plain && (
                    <>
                      <button
                        type="button"
                        className="ui-button"
                        disabled={
                          !online || automation.running || reviewRecipient
                        }
                        onClick={() => void view.runNow(automation)}
                      >
                        Run now
                      </button>
                      <button
                        type="button"
                        className="ui-button"
                        disabled={!online}
                        onClick={() => setEditing(automation.id)}
                      >
                        Change
                      </button>
                    </>
                  )}
                  {!plain && reviewRecipient && !automation.goalCheck && (
                    <Button
                      type="button"
                      className="ui-button"
                      disabled={!online}
                      onClick={() => setEditing(automation.id)}
                    >
                      Choose recipient
                    </Button>
                  )}
                  {!plain && (
                    <button
                      type="button"
                      className="ui-button"
                      onClick={() =>
                        onShowInChat({ automationId: automation.id })
                      }
                    >
                      Show in chat
                    </button>
                  )}
                  <button
                    type="button"
                    className="ui-button"
                    aria-expanded={historyId === automation.id}
                    onClick={() =>
                      setHistoryId((open) =>
                        open === automation.id ? null : automation.id,
                      )
                    }
                  >
                    {interrupted ? 'Review interrupted run' : 'Earlier runs'}
                  </button>
                  <button
                    type="button"
                    className="ui-button"
                    disabled={!online}
                    onClick={() => setConfirming(automation.id)}
                  >
                    Remove
                  </button>
                </div>
              )}
              {historyId === automation.id && (
                <AutomationHistory
                  agentId={agentId}
                  automation={automation}
                  version={version}
                  online={online}
                  onResend={view.resend}
                  onClose={() => setHistoryId(null)}
                  onShowInChat={onShowInChat}
                />
              )}
            </>
          )}
        </article>
      </SettingsMore>
    );
  };

  return (
    <div className="automations-page">
      {view.error && (
        <p className="automations-error" role="alert">
          {view.error}
        </p>
      )}
      <SettingsSection
        title="On a schedule"
        part="schedule"
        action={
          <Button
            type="button"
            className="ui-button is-quiet"
            disabled={!online}
            onClick={() => setEditing('new')}
          >
            New
          </Button>
        }
      >
        {editing === 'new' && editor(null)}
        {active.length > 0 ? (
          <SettingsCard as="ul" label="On a schedule">
            {active.map((automation) => row(automation))}
          </SettingsCard>
        ) : (
          view.loaded &&
          editing !== 'new' && (
            <SettingsCard>
              <SettingsEmpty>
                Nothing yet. Tell {agentName} what to do and when, or choose
                New.
              </SettingsEmpty>
            </SettingsCard>
          )
        )}
      </SettingsSection>
      <SettingsSection title="Other routines">
        <SettingsRows>
          {steps}
          {heartbeat ? (
            row(heartbeat)
          ) : (
            <SettingsRow
              title="Check in now and then"
              description="Only report changes that need your attention."
              control={
                <Switch
                  label="Check in now and then"
                  checked={false}
                  disabled={!online || !view.loaded}
                  agentConfirmation="Start the check-in."
                  onChange={() => void view.createHeartbeat(localTimeZone())}
                />
              }
            />
          )}
        </SettingsRows>
      </SettingsSection>
      {groups.done.length > 0 && (
        <SettingsSection
          title="Done"
          description="Kept for a day so you can find them. The card in the chat stays."
        >
          <SettingsCard as="ul" label="Done">
            {groups.done.map((automation) => row(automation, true))}
          </SettingsCard>
        </SettingsSection>
      )}
    </div>
  );
}
