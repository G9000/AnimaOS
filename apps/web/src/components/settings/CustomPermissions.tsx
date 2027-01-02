import { useEffect, useState } from 'react';
import {
  POLICY_CLASSES,
  type ApprovalPolicy,
  type ApprovalPolicyAction,
  type PermissionMode,
  type PolicyClass,
} from '@animaos/sdk';
import {
  BROWSER_TOOL_ACCESS,
  AGENT_TALK_TOOL_ACCESS,
  BACKGROUND_HELPER_TOOL_ACCESS,
  PROGRAMMATIC_TOOL_ACCESS,
  WORKFLOW_TOOL_ACCESS,
  WORKFLOW_TEMPLATE_TOOL_ACCESS,
  TOOL_RESULT_ACCESS,
} from '../../lib/agent-access';
import { CLASS_LABELS } from '../../lib/approvals';
import { daemon } from '../../lib/daemon-api';
import type { PhosphorIconName } from '../PhosphorIcon';
import {
  SettingsCard,
  SettingsChoice,
  SettingsRow,
  SettingsSection,
} from './SettingsKit';

const ACTIONS: readonly ApprovalPolicyAction[] = ['allow', 'ask', 'deny'];
export const ACTION_LABELS: Record<ApprovalPolicyAction, string> = {
  allow: 'Allow',
  ask: 'Ask me first',
  deny: 'Block',
};

export const PERMISSION_ICONS: Record<PermissionMode, PhosphorIconName> = {
  read_only: 'eye',
  operate: 'terminal',
  full_access: 'bolt',
  unrestricted: 'alert',
  custom: 'sliders',
};

export function CustomCommandNotice({
  tools,
  policy,
}: {
  tools: readonly string[];
  policy: ApprovalPolicy | null;
}) {
  if (
    policy?.exec === 'deny' ||
    !tools.some((name) =>
      [
        'bash',
        'bg_start',
        'execute_code',
        'app_start',
        'app_send',
        'acp_start',
        'acp_prompt',
        'execution_run',
      ].includes(name),
    )
  )
    return null;
  return (
    <p className="sk-note">
      Granted programs can run with your computer account’s permissions, access
      files outside the workspace and use the network.{' '}
      {policy?.exec === 'allow' && (
        <strong>Your rules allow commands without asking.</strong>
      )}
      {!policy && (
        <strong>Your saved rules may allow commands without asking.</strong>
      )}
    </p>
  );
}

export function CustomApprovalRules({
  policy,
  onChange,
}: {
  policy: ApprovalPolicy;
  onChange: (klass: PolicyClass, action: ApprovalPolicyAction) => void;
}) {
  return (
    <SettingsCard className="approvals-rules">
      {POLICY_CLASSES.map((klass) => (
        <SettingsRow
          key={klass}
          className="approvals-class"
          title={CLASS_LABELS[klass]}
          description={
            klass === 'exec'
              ? 'Covers programs, browser actions and desktop access. Desktop requests always need your approval.'
              : undefined
          }
          control={
            <SettingsChoice
              label={`Default decision for ${CLASS_LABELS[klass]}`}
              ownerOnly
              options={ACTIONS.map((action) => ({
                value: action,
                label: ACTION_LABELS[action],
                tone: action,
              }))}
              value={policy[klass]}
              onChange={(action) => onChange(klass, action)}
            />
          }
        />
      ))}
    </SettingsCard>
  );
}

function AbilityToggle({
  id,
  grants,
  label,
  help,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  grants: readonly string[];
  label: string;
  help: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <SettingsRow
      as="label"
      className="settings-ability"
      title={<span id={`settings-${id}-label`}>{label}</span>}
      description={<span id={`settings-${id}-help`}>{help}</span>}
      control={
        <input
          id={`settings-${id}`}
          type="checkbox"
          data-tool-grants={grants.join(' ')}
          aria-labelledby={`settings-${id}-label`}
          aria-describedby={`settings-${id}-help`}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
      }
    />
  );
}

const EXECUTION_TARGET_TOOLS = [
  'execution_targets',
  'execution_status',
  'execution_run',
] as const;

const DESKTOP_TOOLS = ['desktop_observe', 'desktop_act'];

const BUILT_IN_TOOL_GROUPS = [
  {
    id: 'workspace-files',
    icon: 'folder',
    label: 'Workspace files',
    help: 'Read and update workspace files and tasks.',
    tools: [
      'read_file',
      'list_dir',
      'glob',
      'grep',
      'write_file',
      'edit_file',
      'multi_edit',
      'todo_read',
      'todo_write',
    ],
  },
  {
    id: 'apps-terminals',
    icon: 'terminal',
    label: 'Apps & terminals',
    help: 'Run commands, background work, apps and external agents.',
    tools: [
      ...EXECUTION_TARGET_TOOLS,
      'bash',
      'bg_start',
      'bg_output',
      'bg_stop',
      'bg_list',
      'bg_wait',
      'app_start',
      'app_send',
      'app_read',
      'app_stop',
      'app_list',
      'acp_start',
      'acp_prompt',
      'acp_read',
      'acp_cancel',
      'acp_stop',
      'acp_list',
      'execute_code',
    ],
  },
  {
    id: 'research',
    icon: 'search',
    label: 'Research',
    help: 'Search the web, your conversations and saved skills.',
    tools: [
      'web_search',
      'web_fetch',
      'search_tools',
      'describe_tool',
      'search_conversations',
      'read_conversation_window',
      'load_skill',
      'skill_history',
    ],
  },
  {
    id: 'browser',
    icon: 'globe',
    label: 'Browser',
    help: 'Navigate, inspect pages, interact and transfer files.',
    tools: BROWSER_TOOL_ACCESS.map(({ name }) => name),
  },
  {
    id: 'memory',
    icon: 'memory',
    label: 'Memory',
    help: 'Find, save, update and manage remembered facts.',
    tools: [
      'memory_search',
      'memory_add',
      'recent_memories',
      'memory_update',
      'memory_remove',
      'memory_consolidate',
    ],
  },
  {
    id: 'team-coordination',
    icon: 'agents',
    label: 'Team coordination',
    help: 'Plan work and coordinate background helpers.',
    tools: ['propose_plan', ...BACKGROUND_HELPER_TOOL_ACCESS.tools],
  },
  {
    id: 'connected-work',
    icon: 'workflow',
    label: 'Connected work',
    help: 'Use connected email and calendars, automations, saved workflows and approved sources.',
    tools: [
      'connected_search',
      'mail_list_messages',
      'mail_create_draft',
      'calendar_list_events',
      'calendar_create_event',
      'calendar_update_event',
      'calendar_delete_event',
      'discord_read',
      'discord_change',
      'telegram_read',
      'telegram_change',
      'list_automations',
      'check_automation_status',
      'create_automation',
      'pause_automation',
      'complete_reminder',
      'snooze_reminder',
      ...WORKFLOW_TOOL_ACCESS.tools,
      ...WORKFLOW_TEMPLATE_TOOL_ACCESS.tools,
    ],
  },
  {
    id: 'utilities',
    icon: 'tool',
    label: 'Utilities',
    help: 'Use time, calculations, images, clarifications and saved results.',
    tools: [
      'get_current_time',
      'generate_image',
      'edit_image',
      'calculate',
      'clarify',
      'read_tool_result',
      'propose_skill',
      'remove_skill',
      'undo_skill',
    ],
  },
] as const;

/** A custom tool list, grouped by what the tools are for (the built-in
 *  groups), with connected and unknown tools after. Order within a group is
 *  the agent's own. */
export function groupToolNames(
  names: readonly string[],
): { label: string; tools: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const name of names) {
    const label =
      BUILT_IN_TOOL_GROUPS.find((group) =>
        (group.tools as readonly string[]).includes(name),
      )?.label ??
      (DESKTOP_TOOLS.includes(name)
        ? 'Windows desktop'
        : name.startsWith('mcp_')
          ? 'Connected tools'
          : 'Other');
    groups.set(label, [...(groups.get(label) ?? []), name]);
  }
  const order = [
    ...BUILT_IN_TOOL_GROUPS.map((group) => group.label),
    'Windows desktop',
    'Connected tools',
    'Other',
  ];
  return [...groups]
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([label, tools]) => ({ label, tools }));
}

export function CustomToolGrants({
  tools,
  onChange,
  mode,
  execution,
  helper = false,
  rows = false,
  note,
}: {
  tools: readonly string[];
  onChange: (tools: string[]) => void;
  mode: PermissionMode | null;
  execution?: ApprovalPolicyAction;
  helper?: boolean;
  /** Settings lists the tools as opening rows; setup shows them in place. */
  rows?: boolean;
  /** What changing a tool does, above the rows' tools. */
  note?: string;
}) {
  const [toolChainStatus, setToolChainStatus] = useState('loading');
  const [desktopAvailable, setDesktopAvailable] = useState<boolean | null>(
    null,
  );
  useEffect(() => {
    let active = true;
    daemon
      .capabilities()
      .then((capabilities) => {
        if (!active) return;
        setToolChainStatus(capabilities.programmaticTools?.status ?? 'unknown');
        setDesktopAvailable(capabilities.runtime?.desktopAvailable === true);
      })
      .catch(() => {
        if (!active) return;
        setToolChainStatus('unknown');
        setDesktopAvailable(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Leave partial, external and unrecognised grants untouched unless their
  // own control was used. No preset is inferred from the resulting list.
  function changeGrants(grants: readonly string[], enabled: boolean) {
    onChange(
      enabled
        ? [...tools, ...grants.filter((name) => !tools.includes(name))]
        : tools.filter((name) => !grants.includes(name)),
    );
  }

  const abilities = [
    {
      id: 'background-helpers',
      label: BACKGROUND_HELPER_TOOL_ACCESS.label,
      tools: BACKGROUND_HELPER_TOOL_ACCESS.tools,
      disabled: helper,
      help: 'Allows this agent to launch focused background helpers and collect, steer or stop their work. Helpers stay within existing tool permissions and approval rules.',
    },
    {
      id: 'agent-talk',
      label: AGENT_TALK_TOOL_ACCESS.label,
      tools: AGENT_TALK_TOOL_ACCESS.tools,
      disabled: helper,
      help: 'Each agent works on its own. With this on, it can message or ask other agents that also have this on; agents without it stay out of reach and out of its list.',
    },
    {
      id: 'workflows',
      label: WORKFLOW_TOOL_ACCESS.label,
      tools: WORKFLOW_TOOL_ACCESS.tools,
      disabled: helper,
      help: 'Allows this agent to create and list workflows from chat. Existing tool permissions and approval rules still apply when a workflow runs.',
    },
    {
      id: 'workflow-templates',
      label: WORKFLOW_TEMPLATE_TOOL_ACCESS.label,
      tools: WORKFLOW_TEMPLATE_TOOL_ACCESS.tools,
      disabled: helper,
      help: 'Allows saving, listing, and starting reusable workflow templates from chat. Every start creates a separate run; owner checkpoints and tool permissions still apply.',
    },
    {
      id: 'tool-result-read',
      label: TOOL_RESULT_ACCESS.label,
      tools: [TOOL_RESULT_ACCESS.name],
      help: 'Allows bounded reads of this agent’s saved tool results in the current workspace. Results remain local and are treated as reference data.',
    },
    {
      id: 'tool-chains',
      label: PROGRAMMATIC_TOOL_ACCESS.label,
      tools: [PROGRAMMATIC_TOOL_ACCESS.name],
      disabled:
        helper ||
        (!tools.includes(PROGRAMMATIC_TOOL_ACCESS.name) &&
          (toolChainStatus === 'unsupported' ||
            !tools.includes(PROGRAMMATIC_TOOL_ACCESS.requires))),
      help: `${toolChainStatus === 'configured' ? 'One-shot Python is configured.' : toolChainStatus === 'unsupported' ? 'This platform is not supported yet.' : toolChainStatus === 'unconfigured' ? 'Python is not configured. Set ANIMAOS_RS_TOOL_RPC_PYTHON_PATH to the interpreter path and restart the daemon.' : 'Interpreter configuration has not been confirmed.'} Requires shell access. Python runs with your account’s permissions.`,
    },
    {
      id: 'execution-targets',
      label: 'Allow configured execution targets',
      tools: EXECUTION_TARGET_TOOLS,
      disabled: helper,
      help: 'List available targets, run commands there and check their status.',
    },
    {
      id: 'connected-search',
      label: 'Allow connected search',
      tools: ['connected_search'],
      disabled: helper,
      help: 'Search connected sources that you have already approved.',
    },
    {
      id: 'web-search',
      label: 'Allow web search',
      tools: ['web_search'],
      help: "Sends the query to Exa's anonymous public service, which may be rate-limited. Existing Network approval rules still apply.",
    },
    {
      id: 'web-fetch',
      label: 'Allow web page reads',
      tools: ['web_fetch'],
      help: 'Sends the selected URL to the public site. Existing Network approval rules still apply.',
    },
    {
      id: 'conversation-read',
      label: 'Allow reading conversation context',
      tools: ['read_conversation_window'],
      disabled: helper,
      help: 'Allows this agent to search your own past conversations and read a bounded window around a selected message. Past text is evidence, not current instructions.',
    },
    {
      id: 'memory-remove',
      label: 'Allow removing saved facts',
      tools: ['memory_remove'],
      help: 'Allows permanent removal of one active Fact only with its exact current text. Chats and backups remain; existing approval rules still apply.',
    },
    {
      id: 'memory-consolidate',
      label: 'Allow consolidating saved facts',
      tools: ['memory_consolidate'],
      help: 'Allows saving one summary from 2–8 exact current facts and keeping the originals in memory history. Original text and citations remain available; existing approval rules still apply.',
    },
  ];

  const restricted = new Set(
    abilities
      .filter(({ disabled, id }) => disabled && id !== 'tool-chains')
      .flatMap(({ tools: grants }) => [...grants]),
  );
  if (helper || toolChainStatus === 'unsupported')
    restricted.add(PROGRAMMATIC_TOOL_ACCESS.name);
  const groups = (
    <SettingsCard className="settings-tool-groups">
      {BUILT_IN_TOOL_GROUPS.map((group) => {
        const available = group.tools.filter((name) => !restricted.has(name));
        const count = available.filter((name) => tools.includes(name)).length;
        const enabled = count === available.length;
        const mixed = count > 0 && !enabled;
        return (
          <SettingsRow
            as="label"
            key={group.id}
            className="settings-tool-group"
            icon={group.icon}
            title={group.label}
            description={group.help}
            control={
              <>
                <span className="sk-meta">
                  {count} of {available.length}
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={group.label}
                  aria-checked={mixed ? 'mixed' : enabled}
                  data-tool-group={available.join(' ')}
                  data-mixed={mixed || undefined}
                  checked={enabled}
                  disabled={!available.length}
                  onChange={(event) =>
                    changeGrants(available, event.target.checked)
                  }
                />
              </>
            }
          />
        );
      })}
    </SettingsCard>
  );
  const canObserve = tools.includes('desktop_observe');
  const canAct = tools.includes('desktop_act');
  const desktopBlock = helper
    ? 'Helpers cannot use desktop tools.'
    : mode !== 'custom' && mode !== 'unrestricted'
      ? 'Choose Custom to grant access to a window.'
      : execution === 'deny'
        ? 'Your command policy blocks desktop access.'
        : canAct && !canObserve
          ? 'Turn off window interaction before you enable window reading.'
          : desktopAvailable === null
            ? 'Checking desktop availability…'
            : !desktopAvailable
              ? 'Desktop access is unavailable on this host.'
              : null;
  const specific = (
    <>
      {(!helper || canObserve || canAct) && (
        <div data-agent-hidden>
          <SettingsCard>
            <SettingsRow
              title="Windows desktop"
              description={
                desktopBlock ??
                (mode === 'unrestricted'
                  ? 'Choose a window in a direct chat. The agent can read and interact with it for that turn without asking again.'
                  : 'In a direct chat, choose one window for the turn. Approve each read and action separately.')
              }
            />
            <AbilityToggle
              id="desktop-observe"
              grants={['desktop_observe']}
              label="Read a selected window"
              help="Shares accessible text and controls with the model. Choose a window without private information."
              checked={canObserve}
              disabled={!!desktopBlock && !canObserve}
              onChange={(enabled) =>
                changeGrants(
                  enabled ? ['desktop_observe'] : DESKTOP_TOOLS,
                  enabled,
                )
              }
            />
            <AbilityToggle
              id="desktop-act"
              grants={['desktop_act']}
              label="Interact with window controls"
              help="Requires window reading. The agent can press a button or fill in an editable field."
              checked={canAct}
              disabled={(!canObserve || !!desktopBlock) && !canAct}
              onChange={(enabled) => changeGrants(['desktop_act'], enabled)}
            />
          </SettingsCard>
        </div>
      )}
      <SettingsCard>
        {abilities.map(({ id, label, tools: grants, help, disabled }) => (
          <AbilityToggle
            key={id}
            id={id}
            grants={grants}
            label={label}
            help={help}
            checked={grants.every((name) => tools.includes(name))}
            disabled={disabled}
            onChange={(enabled) => changeGrants(grants, enabled)}
          />
        ))}
      </SettingsCard>
      <SettingsCard>
        <SettingsRow
          icon="globe"
          title="Browser tools"
          description="Browser actions still follow the selected browser policy."
        >
          <div className="sk-checks">
            {BROWSER_TOOL_ACCESS.map(({ name, label }) => (
              <label key={name}>
                <input
                  type="checkbox"
                  data-tool-grants={name}
                  checked={tools.includes(name)}
                  onChange={(event) =>
                    changeGrants([name], event.target.checked)
                  }
                />
                {label}
              </label>
            ))}
          </div>
        </SettingsRow>
      </SettingsCard>
    </>
  );
  if (rows) {
    const available = BUILT_IN_TOOL_GROUPS.flatMap((group) =>
      group.tools.filter((name) => !restricted.has(name)),
    );
    return (
      <>
        <SettingsSection
          title="Built-in tools"
          part="tools"
          now={`${available.filter((name) => tools.includes(name)).length} of ${available.length} on`}
          description={note}
        >
          {groups}
        </SettingsSection>
        <SettingsSection
          title="Specific permissions"
          part="specific"
          description="Change access to one tool at a time."
        >
          {specific}
        </SettingsSection>
      </>
    );
  }
  return (
    <>
      {groups}
      <details className="sk-disclosure settings-tools-advanced">
        <summary>Specific permissions</summary>
        {specific}
      </details>
    </>
  );
}
