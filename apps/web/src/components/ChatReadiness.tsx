import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChatCapabilities,
  ChatToolReadiness,
  Session,
} from '@animaos/sdk';
import { chatCapabilitiesApi } from '../lib/daemon-api';
import type { Navigate } from '../lib/hash-route';
import type { AgentDetail } from '../lib/types';
import { PhosphorIcon } from './PhosphorIcon';
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from './settings/SettingsKit';

type Props = {
  agent: Pick<AgentDetail, 'id' | 'name' | 'workspaceRole' | 'toolNames'>;
  session: Session | null;
  online: boolean;
  epoch: number;
  runId?: string;
  busy?: boolean;
  navigate: Navigate;
};

const PREVIEW_SIZE = 4;

export function ChatReadiness({
  agent,
  session,
  online,
  epoch,
  runId,
  busy,
  navigate,
}: Props) {
  if (
    !online ||
    busy ||
    !session?.id ||
    session.agentId !== agent.id ||
    agent.workspaceRole === 'helper' ||
    session.kind !== 'chat' ||
    session.archived ||
    !['web', 'api'].includes(session.origin) ||
    session.parentRunId ||
    session.parentAgentId
  ) {
    return (
      <SettingsSection
        id="chat-readiness"
        className="chat-readiness"
        title="Tools for this chat"
        part="readiness"
        now={!online ? 'Offline' : busy ? 'Updating…' : 'No direct chat'}
      >
        <p className="sk-note">
          {!online
            ? 'Chat tools are unknown while offline or reconnecting.'
            : busy
              ? 'Waiting for tool settings to finish updating…'
              : `Open a direct chat with ${agent.name} to check its tools.`}
        </p>
      </SettingsSection>
    );
  }

  return (
    <ScopedReadiness
      key={JSON.stringify([
        agent.id,
        session.id,
        epoch,
        session.clearGeneration,
        session.activeRuns,
        runId,
        [...agent.toolNames].sort(),
      ])}
      agentName={agent.name}
      session={session}
      navigate={navigate}
    />
  );
}

function ScopedReadiness({
  agentName,
  session,
  navigate,
}: {
  agentName: string;
  session: Session;
  navigate: Navigate;
}) {
  const { agentId, id: sessionId } = session;
  const [snapshot, setSnapshot] = useState<ChatCapabilities | 'failed' | null>(
    null,
  );
  const pending = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const load = useCallback(() => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    void chatCapabilitiesApi.get(agentId, sessionId, { signal }).then(
      (result) => {
        if (signal.aborted) return;
        setSnapshot(
          result?.agentId === agentId &&
            result.sessionId === sessionId &&
            validSnapshot(result)
            ? result
            : 'failed',
        );
      },
      () => {
        if (!signal.aborted) setSnapshot('failed');
      },
    );
  }, [agentId, sessionId]);
  useEffect(() => {
    load();
    return () => pending.current?.abort();
  }, [load]);
  function recheck() {
    setSnapshot(null);
    load();
  }

  const data = snapshot !== 'failed' && snapshot?.readiness ? snapshot : null;
  const scope = data?.basis === 'active_turn' ? 'Current turn' : 'Next message';
  const checks = data?.readiness;
  const checkedAt = checks && new Date(checks.checkedAtMs);
  const tools = checks?.tools ?? [];
  const rows = useMemo(() => (data ? chatToolRows(data) : []), [data]);
  const search = query.trim().toLowerCase();
  const matches = search
    ? rows.filter((row) => row.searchable.includes(search))
    : rows;

  return (
    <SettingsSection
      id="chat-readiness"
      className="chat-readiness"
      title="Tools for this chat"
      part="readiness"
      now={data ? scope : snapshot ? 'Unavailable' : 'Checking…'}
      description={`${agentName} · ${session.title || sessionId}${data ? ' · ' + scope : ''}`}
      action={
        <button
          className="ui-button"
          type="button"
          disabled={!snapshot}
          onClick={recheck}
        >
          <PhosphorIcon name="again" />
          Recheck chat tools
        </button>
      }
    >
      {!snapshot ? (
        <p className="sk-note" role="status">
          Checking local tool settings…
        </p>
      ) : snapshot === 'failed' ? (
        <p className="sk-note" role="alert">
          Couldn’t check this chat’s tools. Try again.
        </p>
      ) : !checks || !checkedAt ? (
        <p className="sk-note">
          This daemon does not report tool readiness for individual chats.
        </p>
      ) : data?.preparing ? (
        <p className="sk-note" role="status">
          This turn is preparing its tools. Recheck in a moment.
        </p>
      ) : (
        <>
          <p className="sk-note">
            Checked locally{' '}
            <time dateTime={checkedAt.toISOString()}>
              {checkedAt.toLocaleString()}
            </time>
            . No tools or external services were called. Each action still has
            its own checks.
          </p>
          <div className="tools-section-head">
            <span className="sk-note" role="status">
              {tools.filter((tool) => tool.available).length} of {tools.length}{' '}
              available
              {search && ` · ${matches.length} matching`}
            </span>
            <input
              type="search"
              className="field tools-search"
              aria-label="Search chat tools"
              placeholder="Find a tool or service…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setExpanded(false);
              }}
            />
          </div>
          {!matches.length ? (
            <p className="sk-note">
              {search
                ? 'No chat tools match your search.'
                : 'No tools were reported for this chat.'}
            </p>
          ) : (
            <SettingsCard as="ul" label="Chat tool checks">
              {(expanded ? matches : matches.slice(0, PREVIEW_SIZE)).map(
                ({ tool, source, status, facts, description }) => (
                  <SettingsRow
                    key={`${tool.origin}:${tool.connectionId ?? ''}:${tool.name}`}
                    as="li"
                    title={
                      <>
                        <code>{tool.name}</code> · {source}
                      </>
                    }
                    description={facts}
                    control={
                      <span
                        className={`sk-badge${tool.available && tool.verified ? ' is-ok' : ''}`}
                      >
                        {status}
                      </span>
                    }
                  >
                    {description && tool.origin === 'mcp' && (
                      <p className="sk-note">{description}</p>
                    )}
                    <p className="sk-note">{tool.check}</p>
                    {tool.reason && <p className="sk-note">{tool.reason}</p>}
                    <RepairAction
                      tool={tool}
                      navigate={navigate}
                      recheck={recheck}
                    />
                  </SettingsRow>
                ),
              )}
            </SettingsCard>
          )}
          {matches.length > PREVIEW_SIZE && (
            <button
              className="sk-link"
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded
                ? 'Show fewer tools'
                : `Show all ${matches.length} tools`}
            </button>
          )}
        </>
      )}
    </SettingsSection>
  );
}

function chatToolRows(data: ChatCapabilities) {
  const descriptions = new Map(
    data.tools.map((tool) => [tool.name, tool.description]),
  );
  const servers = new Map(
    data.connections.map((server) => [server.id, server.label]),
  );
  const rows = (data.readiness?.tools ?? []).map((tool) => {
    const description = descriptions.get(tool.name);
    const server = tool.connectionId && servers.get(tool.connectionId);
    const source =
      tool.origin === 'native' ? 'Native' : server ? `MCP · ${server}` : 'MCP';
    const status = tool.stale
      ? 'Stale · Unavailable'
      : !tool.available
        ? 'Unavailable'
        : tool.approval === 'ask'
          ? 'Needs approval'
          : 'Available';
    const facts = [
      tool.installed ? 'Installed' : 'Not installed',
      tool.configured ? 'Configured' : 'Not configured',
      tool.permitted
        ? 'Permitted'
        : tool.approval === 'deny'
          ? 'Not permitted by policy'
          : 'Not permitted',
      tool.verified && !tool.stale ? 'Verified locally' : 'Unverified',
    ].join(' · ');
    const searchable = [
      tool.name,
      source,
      status,
      facts,
      description,
      tool.reason,
      tool.check,
    ]
      .join(' ')
      .toLowerCase();
    return { tool, source, status, facts, description, searchable };
  });
  return rows.sort(
    (a, b) => Number(b.tool.available) - Number(a.tool.available),
  );
}

function validSnapshot({
  readiness,
  tools,
  connections,
  basis,
}: ChatCapabilities) {
  if (!readiness) return true;
  return (
    (basis === 'next_owner_turn' || basis === 'active_turn') &&
    Number.isSafeInteger(readiness.checkedAtMs) &&
    readiness.checkedAtMs > 0 &&
    Number.isFinite(new Date(readiness.checkedAtMs).getTime()) &&
    Array.isArray(readiness.tools) &&
    readiness.tools.every(validTool) &&
    Array.isArray(tools) &&
    tools.every((tool) => typeof tool?.description === 'string') &&
    Array.isArray(connections) &&
    connections.every((server) => typeof server?.label === 'string')
  );
}

function validTool(tool: ChatToolReadiness) {
  return (
    typeof tool?.name === 'string' &&
    tool.name.length > 0 &&
    ['native', 'mcp'].includes(tool.origin) &&
    (tool.approval === null ||
      ['allow', 'ask', 'deny'].includes(tool.approval)) &&
    (!tool.available ||
      (tool.installed &&
        tool.configured &&
        tool.permitted &&
        !tool.stale &&
        (tool.approval === 'allow' || tool.approval === 'ask') &&
        (tool.origin !== 'mcp' || !!tool.connectionId))) &&
    [
      tool.installed,
      tool.configured,
      tool.permitted,
      tool.verified,
      tool.stale,
      tool.available,
    ].every((value) => typeof value === 'boolean') &&
    typeof tool.check === 'string' &&
    (tool.reason === null || typeof tool.reason === 'string')
  );
}

function RepairAction({
  tool,
  navigate,
  recheck,
}: {
  tool: ChatToolReadiness;
  navigate: Navigate;
  recheck: () => void;
}) {
  const reviewGrants =
    tool.origin === 'native' && !tool.permitted && tool.approval !== 'deny';
  const action = {
    connections: {
      label: 'Open Connections',
      run: () => navigate({ kind: 'page', page: 'connections' }),
    },
    permissions: {
      label: reviewGrants ? 'Review tool access' : 'Open Permissions',
      run: () => {
        if (reviewGrants) {
          const findGrant = (attribute: string) =>
            Array.from(
              document.querySelectorAll<HTMLInputElement>(
                `input[${attribute}]`,
              ),
            ).find((input) =>
              input.getAttribute(attribute)?.split(' ').includes(tool.name),
            );
          const control =
            findGrant('data-tool-grants') ?? findGrant('data-tool-group');
          if (control && !control.matches(':disabled')) {
            for (
              let row = control.closest('details');
              row;
              row = row.parentElement?.closest('details') ?? null
            )
              row.open = true;
            return control.focus();
          }
        }
        navigate({ kind: 'page', page: 'permissions' });
      },
    },
    mcp: {
      label: 'Review MCP server',
      run: () =>
        navigate({ kind: 'page', page: 'connections', section: 'servers' }),
    },
    refresh: { label: 'Recheck', run: recheck },
  };
  const target =
    tool.repair && Object.hasOwn(action, tool.repair) && action[tool.repair];
  return target ? (
    <button
      className="sk-link"
      type="button"
      aria-label={`${target.label} ${tool.name}`}
      onClick={target.run}
    >
      {target.label}
    </button>
  ) : null;
}
