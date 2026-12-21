import type { Session } from '@animaos/sdk';
import type { AgentDetail } from '../../lib/types';
import { WorkflowAgentView } from '../WorkspaceWorkflows';
import { ChatGoals } from './ChatGoals';

/** Chat surfaces active work and owner checkpoints; the full manager lives under Work. */
export function ChatWorkflows({
  agent,
  session,
  online,
  refreshKey,
}: {
  agent: AgentDetail;
  session?: Session | null;
  online: boolean;
  refreshKey?: string | number;
}) {
  return (
    <>
      {online &&
        session?.kind === 'chat' &&
        !session.archived &&
        session.agentId === agent.id &&
        agent.workspaceRole !== 'helper' &&
        (session.origin === 'web' || session.origin === 'api') &&
        !session.parentAgentId &&
        !session.parentRunId && (
          <ChatGoals
            key={JSON.stringify([
              agent.id,
              session.id,
              session.createdAtMs,
              session.clearGeneration,
              session.projectId,
              session.projectBindingRevision,
            ])}
            session={session}
            refreshKey={refreshKey}
          />
        )}
      <WorkflowAgentView
        key={agent.id}
        agentId={agent.id}
        membership={agent.id}
        online={online}
        surface="chat"
        refreshKey={refreshKey}
      />
    </>
  );
}
