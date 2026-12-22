import { PhosphorIcon, type PhosphorIconName } from '../components/PhosphorIcon';
import type { DaemonWorkspaceState } from '../lib/daemon-api';
import type { AgentDetail } from '../lib/types';
import { formatTokens } from '../components/ui-bits';

interface RuntimeOption {
  id: string;
  title: string;
  detail: string;
  icon: PhosphorIconName;
  current?: boolean;
}

/** Where the companion runs today and where it can run later. Only the
 *  current option works; the others say so instead of pretending. */
const HOME_OPTIONS: readonly RuntimeOption[] = [
  {
    id: 'local',
    title: 'This computer',
    detail:
      'Your workspace, memory and skills live here. Telegram and Discord can reply while this computer is awake.',
    icon: 'computer',
    current: true,
  },
  {
    id: 'server',
    title: 'A server you own',
    detail: 'Keep chats and check-ins running while this computer sleeps.',
    icon: 'drive',
  },
];

const COMMAND_OPTIONS: readonly RuntimeOption[] = [
  {
    id: 'workspace',
    title: 'In the workspace folder',
    detail:
      'Commands and file edits use the access you set in Permissions.',
    icon: 'folder',
    current: true,
  },
  {
    id: 'sandbox',
    title: 'In an isolated sandbox',
    detail: 'Run commands in a disposable container.',
    icon: 'secure',
  },
  {
    id: 'remote',
    title: 'On another machine over SSH',
    detail: 'Run commands on a build box or server you choose.',
    icon: 'globe',
  },
];

/** The `anima` commands the installed program really has. */
const COMMANDS: readonly { command: string; note: string }[] = [
  { command: 'anima', note: 'Open the app' },
  { command: 'anima status', note: 'Check whether anima is running' },
  { command: 'anima logs --follow', note: 'Watch the server log' },
  { command: 'anima update', note: 'Install the latest release' },
];

function OptionList({
  label,
  options,
  running,
}: {
  label: string;
  options: readonly RuntimeOption[];
  running?: boolean;
}) {
  return (
    <ul className="runtime-options" aria-label={label}>
      {options.map((option) => {
        return (
          <li
            key={option.id}
            className={`runtime-option${option.current ? ' is-current' : ''}`}
            aria-current={option.current ? 'true' : undefined}
          >
            <PhosphorIcon name={option.icon} size={16} />
            <div className="runtime-option-text">
              <strong>{option.title}</strong>
              <p>{option.detail}</p>
            </div>
            <span className="runtime-option-state">
              {option.current ? 'Current' : 'Not available yet'}
              {option.current && running !== undefined && (
                <span className="runtime-option-running" data-running={running}>
                  {running ? 'Running' : 'Not reachable'}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="runtime-fact">
      <dt>{label}</dt>
      <dd title={value}>{value}</dd>
    </div>
  );
}

export function RuntimePage({
  agent,
  workspace,
  online,
}: {
  agent: AgentDetail;
  workspace: DaemonWorkspaceState | null;
  online: boolean;
}) {
  const configured =
    workspace?.configured && workspace.workspace !== null
      ? workspace.workspace
      : null;
  return (
    <div className="runtime-page">
      <section className="runtime-section" aria-labelledby="runtime-home">
        <h2 id="runtime-home">Where {agent.name} lives</h2>
        <p className="runtime-help">
          Every surface reaches the same companion: this app, Telegram, and
          Discord all talk to one place.
        </p>
        <OptionList
          label={`Where ${agent.name} lives`}
          options={HOME_OPTIONS}
          running={online}
        />
      </section>

      <section className="runtime-section" aria-labelledby="runtime-commands">
        <h2 id="runtime-commands">Where commands run</h2>
        <p className="runtime-help">
          Shell commands and code from {agent.name} and its helpers run here.
        </p>
        <OptionList label="Where commands run" options={COMMAND_OPTIONS} />
      </section>

      <section className="runtime-section" aria-labelledby="runtime-cli">
        <h2 id="runtime-cli">
          <PhosphorIcon name="terminal" /> Command line
        </h2>
        <ul className="runtime-cli">
          {COMMANDS.map(({ command, note }) => (
            <li key={command}>
              <code>{command}</code>
              <span>{note}</span>
            </li>
          ))}
        </ul>
      </section>

      {configured && (
        <section
          className="runtime-section"
          aria-labelledby="runtime-workspace"
        >
          <h2 id="runtime-workspace">
            <PhosphorIcon name="folder" size={16} /> Workspace
          </h2>
          <dl className="runtime-facts">
            <Fact label="Company" value={configured.companyName} />
            <Fact label="Mission" value={configured.mission} />
            <Fact label="Folder" value={configured.rootPath} />
          </dl>
        </section>
      )}

      <section className="runtime-section" aria-labelledby="runtime-status">
        <h2 id="runtime-status">
          <PhosphorIcon name="pulse" /> Status
        </h2>
        <dl className="runtime-facts">
          <Fact label="Server" value={online ? 'Connected' : 'Offline'} />
          <Fact
            label="Companion"
            value={
              agent.status.charAt(0).toUpperCase() +
              agent.status.slice(1).toLowerCase()
            }
          />
          <Fact
            label="Created"
            value={new Date(agent.created_at_ms).toLocaleString([], {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          />
          <Fact
            label="Tokens used"
            value={formatTokens(agent.token_usage.total_tokens)}
          />
        </dl>
      </section>
    </div>
  );
}
