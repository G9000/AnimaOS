import type { AgentDetail } from './types';
import { selectDefaultAgent } from './agent-access';

const STORAGE_KEY = 'anima.activeAgent';

export function readActiveAgent(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveActiveAgent(agentId: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, agentId);
  } catch {
  }
}

export function companionAgents(
  agents: readonly AgentDetail[],
): AgentDetail[] {
  return agents.filter((agent) => agent.workspaceRole !== 'helper');
}

export function selectActiveAgent(
  agents: readonly AgentDetail[],
  preferredId: string | null,
): AgentDetail | null {
  return (
    companionAgents(agents).find((agent) => agent.id === preferredId) ??
    selectDefaultAgent(agents)
  );
}
