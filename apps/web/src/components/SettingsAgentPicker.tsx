import { useMenuButton } from '../hooks/useMenuButton';
import { companionAgents } from '../lib/active-agent';
import type { AgentDetail } from '../lib/types';
import { AgentAvatar } from './AgentAvatar';
import { PenIcon } from './PenIcon';
import { HaloOrb } from './halo/HaloOrb';
import { CheckIcon, PlusIcon } from './icons';

export function SettingsAgentPicker({
  agent,
  agents,
  onSelect,
  onCreateAgent,
  locked,
}: {
  agent: AgentDetail;
  agents: readonly AgentDetail[];
  onSelect?: (agentId: string) => void;
  onCreateAgent?: () => void;
  locked: boolean;
}) {
  const { open, close, triggerProps, menuProps } = useMenuButton();
  const companions = companionAgents(agents);

  const choose = (id: string) => {
    close();
    if (id !== agent.id) onSelect?.(id);
  };

  return (
    <div className="settings-agent-picker">
      <button
        {...triggerProps}
        type="button"
        className="settings-agent-picker-trigger"
        aria-label={`Settings agent: ${agent.name}`}
        disabled={locked}
      >
        <AgentAvatar
          id={agent.id}
          name={agent.name}
          size={20}
          fallback={<HaloOrb energy={0.4} className="agent-switch-orb" />}
        />
        <span className="settings-agent-picker-name">{agent.name}</span>
        <PenIcon name="caret-down" size={12} />
      </button>
      {open && (
        <div
          {...menuProps}
          className="settings-agent-picker-menu"
          aria-label="Choose an agent for settings"
        >
          {companions.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitemradio"
              aria-checked={item.id === agent.id}
              className="settings-agent-picker-option"
              disabled={locked}
              onClick={() => choose(item.id)}
            >
              <AgentAvatar
                id={item.id}
                name={item.name}
                size={20}
                fallback={<HaloOrb energy={0.4} className="agent-switch-orb" />}
              />
              <span>{item.name}</span>
              {item.id === agent.id && (
                <span className="settings-agent-picker-check" aria-hidden>
                  <CheckIcon size={14} />
                </span>
              )}
            </button>
          ))}
          <div className="settings-agent-picker-divider" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="settings-agent-picker-create"
            disabled={locked || !onCreateAgent}
            onClick={() => {
              close();
              onCreateAgent?.();
            }}
          >
            <PlusIcon size={14} />
            New agent…
          </button>
        </div>
      )}
    </div>
  );
}
