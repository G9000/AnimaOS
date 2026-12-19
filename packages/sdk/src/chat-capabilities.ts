import type { RuntimeCapabilityObservation } from './capabilities.js';
import type { DaemonClient } from './client.js';

export interface ChatToolCapability {
  name: string;
  description: string;
  origin: 'native' | 'mcp';
  risk: 'read' | 'write' | 'exec' | 'network' | 'delegate';
  /** Policy for an unqualified call; argument rules and safeguards still apply. */
  approval: 'allow' | 'ask' | 'deny';
  argumentDependent: boolean;
  available: boolean;
  reason: string | null;
}

/** Owner-only local checks. These never grant a tool or prove an external operation. */
export interface ChatToolReadiness {
  name: string;
  origin: ChatToolCapability['origin'];
  connectionId?: string;
  installed: boolean;
  configured: boolean;
  permitted: boolean;
  verified: boolean;
  stale: boolean;
  available: boolean;
  approval: ChatToolCapability['approval'] | null;
  check: string;
  reason: string | null;
  repair: 'connections' | 'mcp' | 'permissions' | 'refresh' | null;
}

export interface ChatCapabilities {
  runtime?: RuntimeCapabilityObservation;
  agentId: string;
  sessionId: string;
  basis: 'active_turn' | 'next_owner_turn';
  runId: string | null;
  preparing: boolean;
  tools: ChatToolCapability[];
  connections: { id: string; label: string; state: string }[];
  /** Older hosts omit the scoped readiness snapshot. */
  readiness?: { checkedAtMs: number; tools: ChatToolReadiness[] };
  notice: string;
}

export class ChatCapabilitiesClient {
  constructor(private readonly client: DaemonClient) {}
  get(
    agentId: string,
    sessionId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ChatCapabilities> {
    return this.client.requestJson(
      `/api/agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionId)}/capabilities`,
      { signal: options.signal, cache: 'no-store' },
    );
  }
}
