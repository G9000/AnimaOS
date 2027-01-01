import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { useRef, useState } from 'react';

import { AGENT_TALK_TOOL_ACCESS, PERMISSION_MODES } from '../lib/agent-access';
import type { AgentDetail } from '../lib/types';
import { AgentAvatar } from './AgentAvatar';
import { PhosphorIcon } from './PhosphorIcon';
import { SettingsCard } from './settings/SettingsKit';
import { tokenLabel } from '../lib/usage';

function communication(agent: AgentDetail) {
  if (agent.isSteward) {
    return {
      label:
        agent.name.trim().toLowerCase() === 'steward'
          ? 'System agent'
          : 'Steward',
      hint: 'The workspace system agent. It works even without a language model.',
    };
  }
  if (
    AGENT_TALK_TOOL_ACCESS.tools.every((tool) => agent.toolNames.includes(tool))
  ) {
    return {
      label: 'Talks with agents',
      hint: 'Can talk with other agents that also allow it.',
    };
  }
  return { label: 'Solo', hint: 'Works alone. Other agents cannot reach it.' };
}

export function AgentsView({
  agents,
  activeAgentId,
  onSelectAgent,
  onCreateAgent,
  locked = false,
}: {
  agents: readonly AgentDetail[];
  activeAgentId: string;
  onSelectAgent?: (agentId: string) => void;
  onCreateAgent?: () => void;
  locked?: boolean;
}) {
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const term = query.trim().toLowerCase();
  const visibleAgents = agents.filter((agent) =>
    `${agent.name} ${agent.provider} ${agent.model} ${agent.status}`
      .toLowerCase()
      .includes(term),
  );

  return (
    <section className="sk-section agent-directory" aria-label="Agent list">
      <div className="agent-directory-tools">
        <Input
          ref={search}
          type="search"
          className="field"
          aria-label="Search agents"
          aria-description="Search by name, model, provider or status."
          placeholder="Search agents…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {onCreateAgent && (
          <Button
            className="ui-button is-primary"
            onClick={onCreateAgent}
            disabled={locked}
          >
            <PhosphorIcon name="plus" />
            New agent
          </Button>
        )}
      </div>
      <span role="status" className="agent-directory-count">
        {term ? `${visibleAgents.length} of ` : ''}
        {agents.length} {agents.length === 1 ? 'agent' : 'agents'}
      </span>
      {!visibleAgents.length ? (
        <div className="agent-directory-empty">
          <p>{term ? 'No agents match your search.' : 'No agents yet.'}</p>
          {term && (
            <Button
              className="ui-button"
              onClick={() => {
                setQuery('');
                search.current?.focus();
              }}
            >
              Clear search
            </Button>
          )}
        </div>
      ) : (
        <SettingsCard>
          {visibleAgents.map((agent) => {
            const isHelper = agent.workspaceRole === 'helper';
            const isActive = !isHelper && agent.id === activeAgentId;
            const kind = isHelper
              ? {
                  label: 'Helper · No direct chat',
                  hint: 'Helpers work on tasks assigned by a companion.',
                }
              : communication(agent);
            const access = isHelper
              ? 'Inherited approval rules'
              : (PERMISSION_MODES.find(
                  ({ value }) => value === agent.permissionMode,
                )?.label ?? 'Legacy settings');
            const messages = agent.messages.length;
            const tokens = agent.token_usage.total_tokens;
            return (
              <article
                key={agent.id}
                aria-label={`${agent.name} agent`}
                aria-current={isActive ? 'true' : undefined}
                className="agent-directory-row"
              >
                <AgentAvatar id={agent.id} name={agent.name} size={36} />
                <div>
                  <div className="agent-directory-name">
                    <h3>{agent.name}</h3>
                    <span title={kind.hint}>{kind.label}</span>
                    {isActive && <span className="agent-current">Current</span>}
                  </div>
                  <p className="agent-directory-model">
                    {agent.provider}/{agent.model}
                  </p>
                </div>
                {!isHelper && onSelectAgent && (
                  <Button
                    className="ui-button"
                    disabled={locked}
                    onClick={() => onSelectAgent(agent.id)}
                    aria-label={`Chat with ${agent.name}`}
                  >
                    <span>Chat</span>
                    <PhosphorIcon name="right" />
                  </Button>
                )}
                <div className="agent-directory-info">
                  <span>{agent.status}</span>
                  <span>
                    <PhosphorIcon name="secure" />
                    {access}
                  </span>
                  <span>
                    {messages} {messages === 1 ? 'message' : 'messages'} ·{' '}
                    {tokenLabel(tokens, agent.token_usage.usage_status)}
                  </span>
                </div>
              </article>
            );
          })}
        </SettingsCard>
      )}
    </section>
  );
}
