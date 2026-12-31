import { useEffect, useRef, useState } from 'react';
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@ui-sdk/react/alert-dialog';
import type { AgentLifecyclePreview, AgentResetRequest } from '@animaos/sdk';
import { daemon } from '../../lib/daemon-api';
import type { AgentDetail } from '../../lib/types';
import { ArchivedAgents } from './ArchivedAgents';
import { SettingsLine, SettingsMore } from './SettingsKit';

type Action = 'archive' | 'reset' | 'delete';

const count = (n: number, singular: string, plural = singular + 's') =>
  `${n.toLocaleString()} ${n === 1 ? singular : plural}`;

const memories = (n: number) => count(n, 'private memory', 'private memories');

function describe(action: Action, view: AgentLifecyclePreview) {
  const chats = view.chats ? count(view.chats, 'chat') : 'existing chats';
  const privateData = view.privateMemories
    ? memories(view.privateMemories)
    : 'private memory';
  const helpers = count(view.helpers, 'helper');
  if (action === 'archive') {
    return `Hide this agent and pause its work${view.helpers ? `, including ${helpers}` : ''}. Keep ${chats}, ${privateData} and current permissions. Restore it here to resume.`;
  }
  if (action === 'delete') {
    return `Permanently remove this agent, its ${chats}, ${privateData}, local automations and grants${view.helpers ? `, plus ${helpers} and their data` : ''}. Generated memory files are cleared. Shared memories, project files, personal instructions, usage totals, backups, past exports and remote copies remain. You can’t undo this.`;
  }
  if (view.resetBlocked) return view.resetBlocked;
  const step =
    view.resetStage === 'personality'
      ? 'Private memory cleanup finished. Resume with the personality reset.'
      : `${view.resetStage ? 'Finish clearing' : 'Clear'} ${view.resetMemories ? memories(view.resetMemories) : 'private memory'}, including private core notes.`;
  return `${step} Restore the Balanced personality, update personal instructions and generated memory files, and start a new main chat. Keep ${chats}, shared memories, helpers, permissions, project files and any remote copies.`;
}

export function AgentManagement({
  agent,
  main,
  saving,
  resetting,
  resetError,
  resetAgent,
  deleteAgent,
  archiveAgent,
  onRestored,
}: {
  agent: AgentDetail;
  main: boolean;
  saving: boolean;
  resetting: boolean;
  resetError: string | null;
  resetAgent: (request: AgentResetRequest) => void;
  deleteAgent: () => void;
  archiveAgent?: () => void;
  onRestored?: (id: string) => void | Promise<void>;
}) {
  const [last, setLast] = useState<Action>('reset');
  const [view, setView] = useState<AgentLifecyclePreview>();
  const [error, setError] = useState<string>();
  const [resuming, setResuming] = useState(false);
  const generation = useRef(0);
  const disabled = saving || resetting;

  useEffect(() => {
    if (!resetError || last !== 'reset' || resetting) return;
    const ticket = generation.current;
    let active = true;
    void daemon.agentLifecycle(agent.id).then(
      (current) => {
        if (active && ticket === generation.current)
          setResuming(!!current.resetStage);
      },
      () => {
        // The dialog reloads the preview before the next attempt.
      },
    );
    return () => {
      active = false;
    };
  }, [agent.id, last, resetError, resetting]);

  function inspect() {
    const ticket = ++generation.current;
    setView(undefined);
    setError(undefined);
    void daemon.agentLifecycle(agent.id).then(
      (preview) => {
        if (ticket !== generation.current) return;
        setView(preview);
        setResuming(!!preview.resetStage);
      },
      (caught) => {
        if (ticket === generation.current) {
          setError(caught instanceof Error ? caught.message : String(caught));
        }
      },
    );
  }

  function row(action: Action, label: string, help: string, confirm: string) {
    const title =
      action === 'reset' && resuming
        ? `Resume reset for ${agent.name}`
        : `${label} ${agent.name}`;
    const blocked =
      !view ||
      disabled ||
      (action === 'reset' &&
        !!(
          view.resetBlocked ||
          !view.resetToken ||
          !view.personalityRevision
        )) ||
      (action === 'archive' && !!view.resetStage);
    return (
      <SettingsLine
        label={
          <span id={action === 'reset' ? 'settings-reset' : undefined}>
            {title}
          </span>
        }
        description={help}
      >
        <AlertDialog
          onOpenChange={(open, details) => {
            if (details.source === 'agent') return details.cancel();
            if (open) {
              inspect();
              return;
            }
            ++generation.current;
            if (details.returnValue !== 'confirm' || blocked) return;
            setLast(action);
            if (action === 'archive') archiveAgent?.();
            if (action === 'delete') deleteAgent();
            if (
              action === 'reset' &&
              view?.resetToken &&
              view.personalityRevision
            ) {
              resetAgent({
                resetToken: view.resetToken,
                personalityRevision: view.personalityRevision,
              });
            }
          }}
        >
          <AlertDialogTrigger
            data-agent-hidden
            className={
              action === 'delete' ? 'ui-button is-danger' : 'ui-button'
            }
            aria-describedby={
              resetError && last === action ? 'settings-reset-error' : undefined
            }
            disabled={disabled}
          >
            {resetting && last === action ? 'Working…' : `${label}…`}
          </AlertDialogTrigger>
          <AlertDialogBackdrop className="ui-dialog-backdrop" />
          <AlertDialogContent className="ui-dialog" data-agent-hidden>
            <AlertDialogTitle>{title}?</AlertDialogTitle>
            <AlertDialogDescription aria-live="polite">
              {view
                ? action === 'archive' && view.resetStage
                  ? 'Finish the pending reset before archiving this agent.'
                  : describe(action, view)
                : (error ?? 'Checking this agent’s data…')}
            </AlertDialogDescription>
            <div className="ui-dialog-actions">
              <AlertDialogClose className="ui-button">Cancel</AlertDialogClose>
              <AlertDialogClose
                className={
                  action === 'archive'
                    ? 'ui-button is-primary'
                    : 'ui-button is-danger'
                }
                data-action={action}
                value="confirm"
                disabled={blocked}
              >
                {confirm}
              </AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      </SettingsLine>
    );
  }

  return (
    <SettingsMore
      title="Manage agent"
      className="settings-manage"
      value={resetting ? 'Working…' : undefined}
      onOpenChange={(open) => {
        if (open && main) inspect();
      }}
      part="delete"
      eager
    >
      {main &&
        !agent.isSteward &&
        archiveAgent &&
        row(
          'archive',
          'Archive',
          'Pause work and hide this agent. You can restore it later.',
          'Archive agent',
        )}
      {main &&
        row(
          'reset',
          resuming ? 'Resume reset' : 'Reset',
          resuming
            ? 'This agent is paused until you finish its reset.'
            : 'Reset personal instructions to Balanced and clear private memory. Keep existing chats.',
          resuming ? 'Resume reset' : 'Reset',
        )}
      {!agent.isSteward &&
        row(
          'delete',
          'Delete',
          'Permanently remove this agent and its private data.',
          'Delete agent',
        )}
      {onRestored && (
        <ArchivedAgents disabled={disabled} onRestored={onRestored} />
      )}
    </SettingsMore>
  );
}
