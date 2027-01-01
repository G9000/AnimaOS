import {
  useEffect,
  useId,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type { Session } from '@animaos/sdk';
import { useDaemonImage } from '../hooks/useDaemonImage';
import { useMenuButton } from '../hooks/useMenuButton';
import { companionAgents } from '../lib/active-agent';
import { workspaceAvatarUrl } from '../lib/daemon-api';
import type { PresenceMode } from '../lib/presence';
import { sessionKey } from '../lib/session-groups';
import type { AgentDetail } from '../lib/types';
import { AgentAvatar } from './AgentAvatar';
import { AnimaWordmark } from './AnimaWordmark';
import { PhosphorIcon, type PhosphorIconName } from './PhosphorIcon';
import type { CharacterMood } from './character/character-pose';

function agentName(name: string) {
  return name.trim().toLowerCase() === 'anima' ? (
    <AnimaWordmark alt={name} />
  ) : (
    name
  );
}

/** What another agent is doing, said only when it is worth a look. */
function agentNote(agent: AgentDetail, online: boolean): string | null {
  if (!online) return 'Offline';
  if (agent.status === 'Running') return 'Working';
  if (agent.status === 'Failed') return 'Needs attention';
  if (agent.status === 'Terminated') return 'Stopped';
  return null;
}

/** How long an agent looks pleased after it finishes. */
const DONE_MS = 2_200;

/** True for a moment after this agent finishes its work, never after a
 *  failure or a change of agent. */
function useJustFinished({ id, status }: AgentDetail): boolean {
  const [seen, setSeen] = useState({ id, status });
  const [finished, setFinished] = useState(false);
  if (seen.id !== id || seen.status !== status) {
    setSeen({ id, status });
    setFinished(
      seen.id === id && seen.status === 'Running' && status === 'Completed',
    );
  }
  useEffect(() => {
    if (!finished) return;
    const timer = window.setTimeout(() => setFinished(false), DONE_MS);
    return () => window.clearTimeout(timer);
  }, [finished]);
  return finished;
}

const PRESENCE_MOODS: Record<PresenceMode, CharacterMood> = {
  calm: 'idle',
  thinking: 'working',
  speaking: 'speaking',
  attention: 'needs',
};

function WorkspacePicture({ hasAvatar }: { hasAvatar: boolean }) {
  const { src } = useDaemonImage(hasAvatar ? workspaceAvatarUrl(0) : null);
  return src ? <img src={src} alt="" /> : null;
}

/** Who you are talking with and, behind it, the one menu for getting
 *  anywhere: the main chat, recent chats, the console's places, and the
 *  other agents. */
export function AgentSwitcher({
  agent,
  agents,
  online,
  status,
  busy,
  presence = 'calm',
  locked = false,
  inMainChat = false,
  onOpenMainChat,
  chats = [],
  activeChat = null,
  onOpenChat,
  onSeeAllChats,
  onOpenProjects,
  onOpenMemory,
  onOpenSettings,
  place = null,
  workspaceName = null,
  hasWorkspacePicture = false,
  onSelect,
  onNewAgent,
  menuTriggerRef,
}: {
  agent: AgentDetail;
  agents: readonly AgentDetail[];
  online: boolean;
  /** What the agent is doing now, from its presence. */
  status: string;
  /** The agent is doing something. */
  busy: boolean;
  /** What the agent is doing: its character acts it out. */
  presence?: PresenceMode;
  /** Settings hold their page while a change settles. */
  locked?: boolean;
  inMainChat?: boolean;
  onOpenMainChat: () => void;
  /** The most recent other chats, newest first. */
  chats?: readonly Session[];
  /** The open chat's key, when it is not the main chat. */
  activeChat?: string | null;
  onOpenChat?: (session: Session) => void;
  onSeeAllChats?: () => void;
  onOpenProjects?: () => void;
  onOpenMemory: () => void;
  onOpenSettings: () => void;
  /** Where the owner is when it is not a chat. */
  place?: 'projects' | 'memory' | 'settings' | null;
  workspaceName?: string | null;
  hasWorkspacePicture?: boolean;
  onSelect?: (agentId: string) => void;
  onNewAgent: () => void;
  /** The button, so the opener of a panel can take focus back. */
  menuTriggerRef?: RefObject<HTMLButtonElement | null>;
}) {
  const menu = useMenuButton(menuTriggerRef);
  const chatsId = useId();
  const agentsId = useId();
  const finished = useJustFinished(agent);
  const mood = !online
    ? 'asleep'
    : finished && presence === 'calm'
      ? 'done'
      : PRESENCE_MOODS[presence];
  const unrestricted = agent.permissionMode === 'unrestricted';
  const pick = (action: () => void) => () => {
    menu.close();
    action();
  };
  const item = (
    label: ReactNode,
    run: () => void,
    {
      icon,
      current = false,
      held = false,
      name,
    }: {
      icon?: PhosphorIconName;
      current?: boolean;
      held?: boolean;
      name?: string;
    } = {},
  ) => (
    <button
      type="button"
      role="menuitem"
      aria-label={name}
      aria-current={current ? 'page' : undefined}
      disabled={held && locked}
      onClick={pick(run)}
    >
      {icon && <PhosphorIcon name={icon} size={16} />}
      <span>{label}</span>
    </button>
  );

  return (
    <div className="agent-switch">
      <button
        {...menu.triggerProps}
        type="button"
        className="agent-switch-trigger"
        aria-label={`${agent.name}${unrestricted ? ', Unrestricted' : ''}, menu`}
      >
        <AgentAvatar
          id={agent.id}
          name={agent.name}
          size={40}
          mood={mood}
          dozes
        />
        <span className="agent-switch-text">
          <span className="agent-switch-name" title={agent.name}>
            {agentName(agent.name)}
          </span>
          <span
            className={`agent-switch-status${online ? '' : ' is-offline'}${busy ? ' is-busy' : ''}`}
            role="status"
            title={
              unrestricted
                ? 'Unrestricted · Change in Settings → Permissions'
                : status
            }
          >
            {unrestricted && (
              <strong className="agent-unrestricted">Unrestricted · </strong>
            )}
            {status}
          </span>
        </span>
        <PhosphorIcon name="down" />
      </button>
      {menu.open && (
        <div
          {...menu.menuProps}
          className="agent-switch-menu"
          aria-label={`${agent.name} menu`}
        >
          <div role="group" aria-label="Main chat">
            {item('Main chat', onOpenMainChat, {
              icon: 'chat',
              current: inMainChat,
            })}
          </div>
          {onSeeAllChats && (
            <div role="group" aria-labelledby={chatsId}>
              <div className="agent-switch-heading">
                <span id={chatsId}>Chats</span>
                {item('See all', onSeeAllChats, {
                  held: true,
                  name: 'See all chats',
                })}
              </div>
              {chats.map((chat) => {
                const key = sessionKey(chat);
                return (
                  <button
                    key={key}
                    type="button"
                    role="menuitem"
                    aria-current={key === activeChat ? 'page' : undefined}
                    title={chat.title}
                    onClick={pick(() => onOpenChat?.(chat))}
                  >
                    <span>{chat.title}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div role="group" aria-label="Places">
            {onOpenProjects &&
              item('Projects', onOpenProjects, {
                icon: 'folder',
                current: place === 'projects',
                held: true,
              })}
            {item('Memory', onOpenMemory, {
              icon: 'memory',
              current: place === 'memory',
              held: true,
            })}
            {item('Settings', onOpenSettings, {
              icon: 'settings',
              current: place === 'settings',
              held: true,
            })}
          </div>
          <div role="group" aria-labelledby={agentsId}>
            <div className="agent-switch-heading">
              <WorkspacePicture hasAvatar={hasWorkspacePicture} />
              <span id={agentsId}>
                {workspaceName ? `Agents in ${workspaceName}` : 'Agents'}
              </span>
              {item('New agent', onNewAgent, { held: true })}
            </div>
            {companionAgents(agents).map((other) => {
              const active = other.id === agent.id;
              const note = active ? null : agentNote(other, online);
              return (
                <button
                  key={other.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  title={other.bio?.trim() || undefined}
                  onClick={pick(() => {
                    if (!active) onSelect?.(other.id);
                  })}
                >
                  <AgentAvatar
                    id={other.id}
                    name={other.name}
                    size={32}
                    mood={
                      !online
                        ? 'asleep'
                        : active
                          ? mood
                          : other.status === 'Running'
                            ? 'working'
                            : 'idle'
                    }
                  />
                  <span>{other.name}</span>
                  {note && <small>{note}</small>}
                  {active && <PhosphorIcon name="check" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
