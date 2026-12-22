import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu';
import { companionAgents } from '../lib/active-agent';
import type { AgentDetail } from '../lib/types';
import { AgentAvatar } from './AgentAvatar';
import { PhosphorIcon } from './PhosphorIcon';
import { HaloOrb } from './halo/HaloOrb';
import { CheckIcon, PlusIcon } from './icons';

function avatar(item: AgentDetail) {
  return (
    <AgentAvatar
      id={item.id}
      name={item.name}
      size={20}
      fallback={<HaloOrb energy={0.4} className="agent-switch-orb" />}
    />
  );
}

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
  const companions = companionAgents(agents);

  return (
    <div className="settings-agent-picker">
      <Menu modal={false}>
        <MenuTrigger
          className="settings-agent-picker-trigger"
          aria-label={`Settings agent: ${agent.name}`}
          disabled={locked}
        >
          {avatar(agent)}
          <span className="settings-agent-picker-name">{agent.name}</span>
          <PhosphorIcon name="down" />
        </MenuTrigger>
        <MenuContent
          className="settings-agent-picker-menu"
          aria-label="Choose an agent for settings"
          align="start"
          sideOffset={6}
          collisionPadding={12}
        >
          <MenuRadioGroup
            value={agent.id}
            aria-label="Companions"
            onValueChange={(id) => {
              if (id !== agent.id) onSelect?.(id);
            }}
          >
            {companions.map((item) => (
              <MenuRadioItem
                key={item.id}
                value={item.id}
                label={item.name}
                className="settings-agent-picker-option"
                disabled={locked}
                closeOnSelect
              >
                {avatar(item)}
                <span className="settings-agent-picker-name">{item.name}</span>
                {item.id === agent.id && <CheckIcon />}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuItem
            className="settings-agent-picker-option"
            value="new-agent"
            disabled={locked || !onCreateAgent}
            onSelect={() => onCreateAgent?.()}
          >
            <PlusIcon />
            New agent…
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}
