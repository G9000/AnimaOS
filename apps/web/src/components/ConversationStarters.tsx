import { useState } from 'react';
import type { Session } from '@animaos/sdk';
import { Button } from '@ui-sdk/react/button';
import { revealInvisible } from '../lib/skills';
import { PhosphorIcon } from './PhosphorIcon';
import { formatTime } from './ui-bits';

const SUGGESTIONS = [
  {
    icon: 'list',
    text: 'What can you do for me?',
    label: 'What can you do?',
  },
  {
    icon: 'calendar',
    text: 'Help me plan my day',
    label: 'Plan my day',
  },
  {
    icon: 'clock',
    text: 'Check in on me every hour',
    label: 'Set a check-in',
  },
] as const;

export function ChatGreeting({ name }: { name?: string }) {
  const [hour] = useState(() => new Date().getHours());
  const time = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
  return (
    <p className="chat-greeting">
      Good {time}
      {name && <>, <bdi>{name}</bdi></>}.
    </p>
  );
}

export interface RecentChats {
  agentId: string;
  sessions: readonly Session[];
  onOpen: (session: Session) => void;
}

function recentTime(date: Date) {
  const today = new Date();
  if (date.toDateString() === today.toDateString())
    return formatTime(date.getTime());
  today.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

export function ConversationStarters({
  recentChats,
  onPick,
}: {
  recentChats?: RecentChats;
  onPick: (text: string) => void;
}) {
  const [showIdeas, setShowIdeas] = useState(false);
  // Why: the history list can still hold the previous agent during a switch.
  const chats =
    recentChats?.sessions
      .filter(
        (session) =>
          session.agentId === recentChats.agentId &&
          session.kind === 'chat' &&
          !session.mainChat &&
          !session.archived &&
          session.messageCount > 0,
      )
      .sort((a, b) => b.lastActivityAtMs - a.lastActivityAtMs)
      .slice(0, 3) ?? [];
  const showChats = recentChats && !showIdeas && chats.length > 0;
  return (
    <div className="chat-start">
      <div className="chat-start-heading">
        <h3>{showChats ? 'Recent chats' : 'Conversation starters'}</h3>
        {chats.length > 0 && (
          <Button onClick={() => setShowIdeas(!showIdeas)}>
            {showChats ? 'Try a prompt' : 'Recent chats'}
          </Button>
        )}
      </div>
      {showChats ? (
        <div className="chat-recents" role="group" aria-label="Recent chats">
          {chats.map((chat) => {
            const title =
              revealInvisible(chat.title).text.trim() || 'Untitled chat';
            const date = new Date(chat.lastActivityAtMs);
            return (
              <Button
                key={chat.id}
                title={title}
                onClick={() => recentChats.onOpen(chat)}
              >
                <PhosphorIcon name="clock" />
                <span className="truncate">{title}</span>
                {Number.isFinite(date.getTime()) && (
                  <time dateTime={date.toISOString()}>{recentTime(date)}</time>
                )}
                <PhosphorIcon name="right" />
              </Button>
            );
          })}
        </div>
      ) : (
        <div
          className="chat-starters"
          role="group"
          aria-label="Conversation starters"
        >
          {SUGGESTIONS.map((s) => (
            <Button
              key={s.text}
              aria-description={s.text}
              onClick={() => onPick(s.text)}
              className="studio-suggestion"
            >
              <PhosphorIcon name={s.icon} />
              {s.label}
              <PhosphorIcon name="right" className="starter-arrow" />
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
