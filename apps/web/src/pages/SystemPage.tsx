import { useState } from 'react';
import { Button } from '@ui-sdk/react/button';

import { AnimaAppCard } from '../components/AnimaAppCard';
import { useWorkspaceCapabilities } from '../components/WorkspaceCapabilities';
import { MemorySearchStatus } from '../components/memory/MemorySearchStatus';
import { RevealedText } from '../components/memory/RevealedText';
import {
  SettingsCard,
  SettingsLine,
  SettingsMore,
  SettingsRow,
  SettingsSection,
} from '../components/settings/SettingsKit';
import { CostSection } from '../components/usage/CostSection';
import { tokenLabel } from '../lib/usage';
import { useStatus } from '../hooks/useStatus';
import { COMPANION_UNREACHABLE } from '../lib/approvals';
import { consoleSessionToken } from '../lib/console-session';
import { forgetConsoleBrowser } from '../lib/owner-fetch';
import { daemon, type DaemonWorkspaceState } from '../lib/daemon-api';
import { HEALTH_LOADING, healthCards, type HealthCard } from '../lib/status';
import type { AgentDetail } from '../lib/types';
import { LogsPage } from './LogsPage';

/** The `anima` commands the installed program really has. */
const COMMANDS: readonly { command: string; note: string }[] = [
  { command: 'anima', note: 'Open the app' },
  { command: 'anima status', note: 'Check whether anima is running' },
  { command: 'anima logs --follow', note: 'Watch the server log' },
  { command: 'anima update', note: 'Install the latest release' },
  { command: 'anima doctor', note: 'Look for problems and offer repairs' },
];

const STATE_LABEL: Record<HealthCard['state'], string> = {
  ok: 'OK',
  warn: 'Needs attention',
  bad: 'Problem',
};

function BrowserAccess() {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  if (!consoleSessionToken()) return null;
  return (
    <SettingsRow
      title="Browser access"
      description="Anima remembers this browser for 30 days and renews access while you use it. Forgetting it signs out all Anima tabs in this browser."
      control={
        <Button
          className="ui-button"
          data-agent-confirm="Forget this browser and sign out all its Anima tabs"
          disabled={state === 'busy'}
          onClick={() => {
            setState('busy');
            void forgetConsoleBrowser().catch(() => setState('failed'));
          }}
        >
          {state === 'busy' ? 'Signing out…' : 'Forget this browser'}
        </Button>
      }
    >
      {state === 'failed' && (
        <p role="alert">
          Could not sign out. Check that Anima is running and try again.
        </p>
      )}
    </SettingsRow>
  );
}

/** How the program itself is doing: whether everything works, what it costs,
 *  where it runs, and its log. */
export function SystemPage({
  agent,
  agents,
  workspace,
  online,
  epoch,
}: {
  agent: AgentDetail;
  agents: readonly AgentDetail[];
  workspace: DaemonWorkspaceState | null;
  online: boolean;
  /** `LiveState.epoch`: bumped by every snapshot and resync. */
  epoch: number;
}) {
  const configured = workspace?.configured ? workspace.workspace : null;
  const { inventory } = useWorkspaceCapabilities(online, epoch);
  const reported = inventory?.executionTargets;
  const targets =
    Array.isArray(reported) &&
    reported.every(
      (target) =>
        typeof target?.id === 'string' &&
        target.id.length > 0 &&
        typeof target.label === 'string' &&
        ['local', 'docker', 'ssh'].includes(target.backend),
    ) &&
    new Set(reported.map((target) => target.id)).size === reported.length
      ? reported
      : undefined;
  return (
    <div className="system-page">
      <Health online={online} epoch={epoch} />
      <SettingsSection title="Where it runs" part="runs">
        <SettingsCard>
          <SettingsMore
            eager
            title={`${agent.name} lives on`}
            value="Anima host"
          >
            <p>
              Your workspace, memory and skills live on the computer running
              Anima. You can open this console on a different device.
            </p>
            {online && inventory?.runtime?.instanceId && (
              <SettingsLine label="Host instance">
                <code>{inventory.runtime.instanceId}</code>
              </SettingsLine>
            )}
            <SettingsLine label="Made">
              <span>
                {new Date(agent.created_at_ms).toLocaleString([], {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </span>
            </SettingsLine>
            <SettingsLine label="Tokens used so far">
              <span>
                {tokenLabel(
                  agent.token_usage.total_tokens,
                  agent.token_usage.usage_status,
                  'cell',
                )}
              </span>
            </SettingsLine>
          </SettingsMore>
          <SettingsMore
            eager
            title="Commands run"
            value={configured?.rootPath ?? 'Workspace folder unknown'}
          >
            <p>
              By default, commands start in the workspace on the Anima host.
              Review access under <a href="#/permissions">Permissions</a>.
            </p>
            {targets === undefined && (
              <p>Command targets could not be confirmed.</p>
            )}
            {targets && targets.length > 0 && (
              <>
                <p>
                  A command can name a configured target. Check its ID before
                  approving.
                </p>
                {targets.map(({ id, label, backend }) => (
                  <SettingsLine key={id} label={label}>
                    <span>
                      {id} ·{' '}
                      {backend === 'local'
                        ? 'Local'
                        : backend === 'docker'
                          ? 'Docker'
                          : backend.toUpperCase()}
                    </span>
                  </SettingsLine>
                ))}
              </>
            )}
            {configured?.mission && (
              <SettingsLine
                label="What this workspace is for"
                description={configured.mission}
              />
            )}
          </SettingsMore>
          <AnimaAppCard />
          <BrowserAccess />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Diagnostics">
        <SettingsCard>
          <SettingsMore
            title="From a terminal"
            part="terminal"
            value={<code>anima</code>}
          >
            {COMMANDS.map(({ command, note }) => (
              <SettingsLine key={command} label={<code>{command}</code>}>
                <span>{note}</span>
              </SettingsLine>
            ))}
          </SettingsMore>
          <SettingsMore title="Memory search" part="memory-search">
            <MemorySearchStatus
              agentId={agent.id}
              online={online}
              epoch={epoch}
            />
          </SettingsMore>
          <SettingsMore part="log" title="Activity log">
            <LogsPage online={online} />
          </SettingsMore>
        </SettingsCard>
      </SettingsSection>
      <CostSection agents={agents} online={online} epoch={epoch} />
    </div>
  );
}

function Health({ online, epoch }: { online: boolean; epoch: number }) {
  const view = useStatus({ enabled: online, epoch });
  const [notice, setNotice] = useState('');
  const cards = view.status ? healthCards(view.status) : [];
  // What waits for an answer is not something broken.
  const wrong = cards.filter(
    (card) => card.state !== 'ok' && card.id !== 'approvals',
  );
  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(done);
    } catch {
      setNotice('Copying is blocked in this browser.');
    }
  };
  const copyReport = async () => {
    // The report is still useful without the log.
    const recentLogs = await daemon
      .logs({ level: 'info', limit: 20 })
      .then((result) => result.lines.slice(-6))
      .catch(() => []);
    await copy(
      JSON.stringify({ status: view.status, recentLogs }, null, 2),
      'Report copied.',
    );
  };

  return (
    <SettingsSection
      title="Health"
      part="health"
      action={
        view.error ? (
          <button
            type="button"
            className="ui-button is-quiet"
            onClick={view.refresh}
          >
            Try again
          </button>
        ) : undefined
      }
    >
      <SettingsCard>
        {!online ? (
          <SettingsRow
            title="Not connected"
            description={<span role="status">{COMPANION_UNREACHABLE}</span>}
          />
        ) : view.error ? (
          <SettingsRow
            title="Its health could not be read"
            description={<span role="alert">{view.error}</span>}
          />
        ) : !view.status ? (
          <SettingsRow title={<span role="status">{HEALTH_LOADING}</span>} />
        ) : (
          <>
            {wrong.map((card) => (
              <SettingsRow
                key={card.id}
                title={card.title}
                description={
                  <span className="settings-late">
                    <RevealedText text={card.summary} />
                  </span>
                }
                control={
                  card.link ? (
                    <a className="ui-button" href={card.link.hash}>
                      {card.link.label}
                    </a>
                  ) : undefined
                }
              />
            ))}
            <SettingsMore
              eager
              title="What was checked"
              value={
                wrong.length === 0 ? 'Everything works' : 'Needs attention'
              }
            >
              <p className="sk-note">Version {view.status.version}</p>
              {cards.map((card) => (
                <SettingsLine
                  key={card.id}
                  label={card.title}
                  description={
                    <>
                      <RevealedText text={card.summary} />
                      {card.details.map((detail, index) => (
                        <span key={`${index}:${detail}`}>
                          {' · '}
                          <RevealedText text={detail} />
                        </span>
                      ))}
                    </>
                  }
                >
                  <span data-state={card.state}>{STATE_LABEL[card.state]}</span>
                </SettingsLine>
              ))}
              <div className="sk-actions">
                <button
                  type="button"
                  className="ui-button"
                  onClick={() => void copyReport()}
                >
                  Copy report
                </button>
                <button
                  type="button"
                  className="ui-button"
                  onClick={() =>
                    void copy(
                      'anima doctor',
                      'Copied. Run it in your terminal.',
                    )
                  }
                >
                  Copy doctor command
                </button>
                {notice && <span role="status">{notice}</span>}
              </div>
            </SettingsMore>
          </>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
