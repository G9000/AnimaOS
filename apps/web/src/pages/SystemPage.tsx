import { useState } from 'react';

import { AnimaAppCard } from '../components/AnimaAppCard';
import { MemorySearchStatus } from '../components/memory/MemorySearchStatus';
import { RevealedText } from '../components/memory/RevealedText';
import {
  SettingsCard,
  SettingsLine,
  SettingsMore,
  SettingsRow,
  SettingsRows,
  SettingsSection,
} from '../components/settings/SettingsKit';
import { CostSection } from '../components/usage/CostSection';
import { tokenLabel } from '../lib/usage';
import { useStatus } from '../hooks/useStatus';
import { COMPANION_UNREACHABLE } from '../lib/approvals';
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
  return (
    <div className="system-page">
      <Health online={online} epoch={epoch} />
      <CostSection agents={agents} online={online} epoch={epoch} />
      <SettingsSection title="Where it runs" part="runs">
        <SettingsCard>
          <SettingsMore
            eager
            title={`${agent.name} lives on`}
            description="This computer"
          >
            <p>
              Your workspace, memory and skills live here. Telegram and Discord
              can reply while this computer is awake. Running on a server of
              your own is not available yet.
            </p>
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
            description={configured?.rootPath ?? 'In your workspace folder'}
          >
            <p>
              Commands and file changes from {agent.name} and its helpers run in
              your workspace folder, with the access you set under{' '}
              <a href="#/permissions">Permissions</a>. Running them in a sandbox
              or on another machine is not available yet.
            </p>
            {configured?.mission && (
              <SettingsLine
                label="What this workspace is for"
                description={configured.mission}
              />
            )}
          </SettingsMore>
          <AnimaAppCard />
          <SettingsMore
            title="From a terminal"
            description="The anima command does the same things"
          >
            {COMMANDS.map(({ command, note }) => (
              <SettingsLine key={command} label={<code>{command}</code>}>
                <span>{note}</span>
              </SettingsLine>
            ))}
          </SettingsMore>
        </SettingsCard>
        <SettingsRows>
          <MemorySearchStatus
            agentId={agent.id}
            online={online}
            epoch={epoch}
          />
        </SettingsRows>
      </SettingsSection>
      <SettingsSection title="Log">
        <SettingsCard>
          <SettingsMore
            part="log"
            title="What happened under the hood"
            description="Every step the program takes, as it happens"
          >
            <LogsPage online={online} />
          </SettingsMore>
        </SettingsCard>
      </SettingsSection>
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
            {wrong.length === 0 ? (
              <SettingsRow title="Everything works" />
            ) : (
              wrong.map((card) => (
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
              ))
            )}
            <SettingsMore
              eager
              title="What was checked"
              description={`Version ${view.status.version}`}
            >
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
