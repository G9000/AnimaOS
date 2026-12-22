import { useResetOnChange } from '../hooks/useResetOnChange';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  POLICY_CLASSES,
  type ApprovalPolicy,
  type PermissionMode,
} from '@animaos/sdk';
import {
  AGENT_TALK_TOOL_ACCESS,
  BACKGROUND_HELPER_TOOL_ACCESS,
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODES,
  isBrowserTool,
  WORKFLOW_TOOL_ACCESS,
  WORKFLOW_TEMPLATE_TOOL_ACCESS,
  TOOL_RESULT_ACCESS,
  deriveAccessProfile,
  toolNamesForProfile,
  type AccessProfile,
} from '../lib/agent-access';
import { ownerNameFromSystem, systemWithOwnerName } from '../lib/owner-name';
import type { AgentDetail } from '../lib/types';
import {
  MODEL_SUGGESTIONS,
  type AgentUpdateInput,
  type DaemonProvider,
} from '../lib/daemon-api';
import { AlertIcon } from './icons';
import { PhosphorIcon, type PhosphorIconName } from './PhosphorIcon';
import { ProfileVoice } from './ProfileVoice';
import { ChatGptConnection } from './ChatGptConnection';
import { ChatGptModelSelect } from './ChatGptModelSelect';
import { AgentProfileDetails } from './AgentProfileDetails';
import { TaskRegressionPanel } from './task-regressions/TaskRegressionPanel';
import { PersonalityEditor } from './personality/PersonalityEditor';
import { WorkspaceContextPanel } from './personality/WorkspaceContextPanel';
import { FallbackModels } from './models/FallbackModels';
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from './settings/SettingsKit';
import {
  CustomApprovalRules,
  CustomCommandNotice,
  CustomToolGrants,
  PERMISSION_ICONS,
  groupToolNames,
} from './settings/CustomPermissions';
import { DelegationSettings } from './models/DelegationSettings';
import { ProviderKeys } from './models/ProviderKeys';
import { SideModel } from './models/SideModel';
import { OrbStyleDialog } from './OrbStyleDialog';
import { ErrorBanner, labelCls, primaryBtnCls } from './ui-bits';

/** The parts of the companion's own configuration. Each Settings page shows
 *  the ones it is about; one save covers whatever the page shows. */
export type SettingsSection = 'profile' | 'model' | 'access' | 'builtins';
type DangerAction = 'reset' | 'delete';
const ALL_SECTIONS: readonly SettingsSection[] = ['profile', 'model', 'access'];

const ACCESS_ORDER: readonly AccessProfile[] = [
  'observe',
  'collaborate',
  'operate',
];

const ACCESS_PROFILE_COPY: Record<
  AccessProfile,
  {
    icon: PhosphorIconName;
    label: string;
    summary: string;
    helperKicker?: string;
  }
> = {
  observe: {
    icon: 'eye',
    label: 'Look only',
    summary: 'Reads files and todos. Changes nothing.',
  },
  collaborate: {
    icon: 'pencil',
    label: 'Edit files',
    summary: 'Reads and edits files. Never runs commands.',
    helperKicker: 'Recommended',
  },
  operate: {
    icon: 'terminal',
    label: 'Run commands',
    summary: 'Edits files, runs commands, uses apps and searches the web.',
    helperKicker: 'Rules still apply',
  },
};

const RETAINED_HELPER_GRANTS = new Set<string>([
  ...WORKFLOW_TOOL_ACCESS.tools,
  ...BACKGROUND_HELPER_TOOL_ACCESS.tools,
  ...AGENT_TALK_TOOL_ACCESS.tools,
  ...WORKFLOW_TEMPLATE_TOOL_ACCESS.tools,
  TOOL_RESULT_ACCESS.name,
]);

function helperProfile(tools: readonly string[]) {
  return deriveAccessProfile([
    ...tools.filter(
      (tool) =>
        tool !== 'memory_remove' &&
        tool !== 'memory_consolidate' &&
        !isBrowserTool(tool) &&
        tool !== 'read_conversation_window' &&
        (tool !== 'web_search' ||
          (tools.includes('search_tools') &&
            tools.includes('describe_tool'))) &&
        tool !== 'web_fetch' &&
        !RETAINED_HELPER_GRANTS.has(tool) &&
        tool !== 'execute_code',
    ),
    'read_conversation_window',
  ]);
}

function helperToolsForProfile(
  profile: AccessProfile,
  tools: readonly string[],
) {
  return [
    ...toolNamesForProfile(profile).filter(
      (tool) => tool !== 'read_conversation_window' || tools.includes(tool),
    ),
    ...tools.filter((tool) => RETAINED_HELPER_GRANTS.has(tool)),
  ];
}

/**
 * The companion's own settings, shown inside the Settings window. Saves
 * through PATCH /api/agents/:id: the conversation is kept and changes apply
 * on the next run.
 */
export function SettingsPanel({
  agent,
  providers,
  saving,
  resetting,
  saveError,
  resetError,
  saveSettings,
  resetAgent,
  deleteAgent = () => undefined,
  isMainAgent = agent.workspaceRole !== 'helper',
  refreshProviders,
  sections = ALL_SECTIONS,
  agents = [agent],
  approvalPolicy = null,
}: {
  agent: AgentDetail;
  agents?: readonly AgentDetail[];
  approvalPolicy?: ApprovalPolicy | null;
  providers: DaemonProvider[] | null;
  saving: boolean;
  resetting: boolean;
  saveError: string | null;
  resetError: string | null;
  saveSettings: (patch: AgentUpdateInput) => Promise<boolean>;
  resetAgent: () => void;
  deleteAgent?: () => void;
  isMainAgent?: boolean;
  refreshProviders?: () => void | Promise<void>;
  sections?: readonly SettingsSection[];
}) {
  const seedModel = useMemo(() => {
    if (agent.provider === 'chatgpt') return agent.model;
    const options = MODEL_SUGGESTIONS[agent.provider] ?? [];
    return options.includes(agent.model) ? agent.model : '__custom__';
  }, [agent.provider, agent.model]);
  const agentToolsKey = JSON.stringify([...agent.toolNames].sort());
  // A legacy agent's tool names never imply consent to a named mode.
  const savedMode = agent.permissionMode ?? null;

  const [name, setName] = useState(agent.name);
  const [bio, setBio] = useState(agent.bio ?? '');
  const [showInMainChat, setShowInMainChat] = useState(
    agent.showInMainChat ?? true,
  );
  const [ownerName, setOwnerName] = useState(() =>
    ownerNameFromSystem(agent.system),
  );
  const [ownerNameEditing, setOwnerNameEditing] = useState(false);
  const [personalityEditing, setPersonalityEditing] = useState(false);
  const [provider, setProvider] = useState(agent.provider);
  const [model, setModel] = useState(seedModel);
  const [customModel, setCustomModel] = useState(
    seedModel === '__custom__' ? agent.model : '',
  );
  const [modelScope, setModelScope] = useState({ revision: 0, pending: false });
  const [permissionMode, setPermissionMode] = useState<PermissionMode | null>(
    savedMode,
  );
  const [draftPolicy, setDraftPolicy] = useState<Partial<ApprovalPolicy>>({});
  const [customTools, setCustomTools] = useState(agent.toolNames);
  const accessSelection = isMainAgent ? null : helperProfile(customTools);
  const [savedFlash, setSavedFlash] = useState(false);
  const [orbStyleOpen, setOrbStyleOpen] = useState(false);
  // Which destructive action waits for confirmation, and which one ran last
  // (it shows Working… while the shell finishes it).
  const [confirmDanger, setConfirmDanger] = useState<DangerAction | null>(null);
  const [lastDanger, setLastDanger] = useState<DangerAction | null>(null);
  const saveErrorRef = useRef<HTMLDivElement>(null);
  const resetErrorRef = useRef<HTMLDivElement>(null);
  const controlsDisabled = saving || resetting;
  const mainAgent =
    agents.find((candidate) => candidate.workspaceRole !== 'helper') ?? agent;
  const helperMatchesMainModel =
    !isMainAgent &&
    agent.provider === mainAgent.provider &&
    agent.model === mainAgent.model;
  const shows = (section: SettingsSection) => sections.includes(section);
  // Re-seed after an accepted agent update or a main-agent transition. Tool
  // order alone is not a config change and must not clobber an in-progress draft.
  useResetOnChange(
    [
      agent.id,
      agent.name,
      agent.bio,
      agent.showInMainChat,
      agent.system,
      agent.provider,
      agent.model,
      agentToolsKey,
      agent.permissionMode,
    ],
    () => {
      const options = MODEL_SUGGESTIONS[agent.provider] ?? [];
      const seeded =
        agent.provider === 'chatgpt' || options.includes(agent.model)
          ? agent.model
          : '__custom__';
      setName(agent.name);
      setBio(agent.bio ?? '');
      setShowInMainChat(agent.showInMainChat ?? true);
      setOwnerName(ownerNameFromSystem(agent.system));
      setOwnerNameEditing(false);
      setProvider(agent.provider);
      setModel(seeded);
      setCustomModel(seeded === '__custom__' ? agent.model : '');
      setPermissionMode(savedMode);
      setCustomTools(agent.toolNames);
      setDraftPolicy({});
    },
  );

  useEffect(() => {
    if (saveError) {
      saveErrorRef.current?.focus();
    }
  }, [saveError]);

  useEffect(() => {
    if (resetError) {
      resetErrorRef.current?.focus();
    }
  }, [resetError]);

  const resolvedModel = model === '__custom__' ? customModel.trim() : model;
  const toolsDirty = JSON.stringify([...customTools].sort()) !== agentToolsKey;
  // Apply edited classes over the latest read so a refresh cannot revert
  // another class (for example, a network denial set from a different client).
  const customPolicy = approvalPolicy && { ...approvalPolicy, ...draftPolicy };
  const policyDirty =
    approvalPolicy &&
    customPolicy &&
    POLICY_CLASSES.some(
      (klass) => customPolicy[klass] !== approvalPolicy[klass],
    );
  // Changing an old grant alone must never activate other dormant commands.
  const chosenMode =
    !shows('access') && savedMode && toolsDirty ? 'custom' : permissionMode;
  const editingTools = chosenMode === 'custom' || chosenMode === null;
  const permissionsDirty = isMainAgent
    ? chosenMode !== savedMode ||
      (editingTools && (toolsDirty || !!policyDirty))
    : toolsDirty;
  const dirty =
    name.trim() !== agent.name ||
    (!isMainAgent && bio.trim() !== (agent.bio ?? '')) ||
    (!isMainAgent && showInMainChat !== (agent.showInMainChat ?? true)) ||
    (isMainAgent && ownerName.trim() !== ownerNameFromSystem(agent.system)) ||
    provider !== agent.provider ||
    resolvedModel !== agent.model ||
    permissionsDirty;

  const save = async () => {
    const patch: AgentUpdateInput = {};
    if (name.trim() && name.trim() !== agent.name) patch.name = name.trim();
    if (!isMainAgent && bio.trim() !== (agent.bio ?? ''))
      patch.bio = bio.trim();
    if (!isMainAgent && showInMainChat !== (agent.showInMainChat ?? true))
      patch.showInMainChat = showInMainChat;
    if (isMainAgent && ownerName.trim() !== ownerNameFromSystem(agent.system)) {
      patch.system = systemWithOwnerName(agent.system, ownerName.trim());
    }
    if (provider !== agent.provider) patch.provider = provider;
    if (resolvedModel && resolvedModel !== agent.model)
      patch.model = resolvedModel;
    if (permissionsDirty) {
      if (!isMainAgent || chosenMode === null) {
        patch.tools = customTools;
      } else {
        patch.permissionMode = chosenMode;
        if (chosenMode === 'custom') {
          patch.tools = customTools;
          if (policyDirty && customPolicy)
            patch.permissionPolicy = customPolicy;
        }
      }
    }
    if (Object.keys(patch).length === 0) return;
    if (await saveSettings(patch)) {
      setDraftPolicy({});
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 2000);
    }
  };

  // A main agent can be reset (it keeps its chats and files) or deleted; a
  // helper can only be deleted.
  const dangerActions: readonly {
    id: DangerAction;
    icon: 'again' | 'trash';
    title: string;
    help: string;
    open: string;
    confirmTitle: string;
    confirmCopy: string;
    confirm: string;
    run: () => void;
  }[] = [
    ...(isMainAgent
      ? [
          {
            id: 'reset' as const,
            icon: 'again' as const,
            title: `Reset ${agent.name}`,
            help: 'Clears personality and memory. Files stay.',
            open: 'Reset…',
            confirmTitle: `Reset ${agent.name}?`,
            confirmCopy:
              'This clears its personality and agent memory, then restores the Balanced personality. Its files and chats stay.',
            confirm: 'Reset',
            run: resetAgent,
          },
        ]
      : []),
    // The steward belongs to the workspace and cannot be deleted.
    ...(agent.isSteward
      ? []
      : [
          {
            id: 'delete' as const,
            icon: 'trash' as const,
            title: `Delete ${agent.name}`,
            help: `Removes ${agent.name}, its chats and memories. Other agents stay.`,
            open: 'Delete…',
            confirmTitle: `Delete ${agent.name}?`,
            confirmCopy:
              'This permanently removes the agent and its conversations. This cannot be undone.',
            confirm: 'Delete agent',
            run: deleteAgent,
          },
        ]),
  ];
  const confirming =
    dangerActions.find((action) => action.id === confirmDanger) ?? null;

  return (
    <div
      className={`settings-form${shows('profile') ? ' settings-profile' : ''}${shows('model') ? ' settings-model-page' : ''}`}
      aria-busy={controlsDisabled}
    >
      {shows('profile') &&
        (personalityEditing ? (
          <div className="settings-profile-editor-view">
            <PersonalityEditor
              key={agent.id + '-soul'}
              agentId={agent.id}
              disabled={controlsDisabled}
              initialScreen="editor"
              onBackToProfile={() => setPersonalityEditing(false)}
            />
          </div>
        ) : (
          <>
            <section
              className="settings-group"
              aria-labelledby="settings-identity"
            >
              <h3 id="settings-identity" className="settings-group-title">
                Identity
              </h3>
              <div className="settings-list">
                <AgentProfileDetails
                  key={agent.id}
                  agent={agent}
                  disabled={controlsDisabled}
                  editing={ownerNameEditing}
                >
                  <div className="profile-identity-row">
                    {ownerNameEditing ? (
                      <div className="profile-identity-edit-fields">
                        <div>
                          <label className={labelCls} htmlFor="settings-name">
                            Name
                          </label>
                          <input
                            id="settings-name"
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            disabled={controlsDisabled}
                            className="field"
                          />
                        </div>
                        {isMainAgent ? (
                          <div>
                            <label
                              className={labelCls}
                              htmlFor="settings-owner-name"
                            >
                              Calls you
                            </label>
                            <input
                              id="settings-owner-name"
                              value={ownerName}
                              maxLength={80}
                              autoComplete="given-name"
                              onChange={(event) =>
                                setOwnerName(event.target.value)
                              }
                              disabled={controlsDisabled}
                              className="field"
                            />
                          </div>
                        ) : (
                          <div>
                            <label
                              className={labelCls}
                              htmlFor="settings-agent-purpose"
                            >
                              Purpose
                            </label>
                            <textarea
                              id="settings-agent-purpose"
                              className="field"
                              rows={2}
                              maxLength={500}
                              value={bio}
                              placeholder="What this agent is for"
                              onChange={(event) => setBio(event.target.value)}
                              disabled={controlsDisabled}
                            />
                          </div>
                        )}
                        <button
                          type="button"
                          className="profile-orb-style-action"
                          onClick={() => setOrbStyleOpen(true)}
                          disabled={controlsDisabled}
                        >
                          Orb style
                        </button>
                      </div>
                    ) : (
                      <div className="profile-identity-summary">
                        <strong>{name || agent.name}</strong>
                        <small>
                          {isMainAgent
                            ? ownerName
                              ? 'Calls you ' + ownerName
                              : "Doesn't know your name yet"
                            : bio || 'Helper agent'}
                        </small>
                      </div>
                    )}
                    <button
                      type="button"
                      className="settings-item-action"
                      aria-expanded={ownerNameEditing}
                      disabled={controlsDisabled}
                      onClick={() => setOwnerNameEditing((editing) => !editing)}
                    >
                      {ownerNameEditing
                        ? 'Done'
                        : isMainAgent
                          ? 'Change'
                          : 'Rename'}
                    </button>
                  </div>
                </AgentProfileDetails>
                <PersonalityEditor
                  key={agent.id + '-personality'}
                  agentId={agent.id}
                  disabled={controlsDisabled}
                  compactProfile
                />
              </div>
            </section>
            {!shows('model') && (
              <section
                className="settings-group"
                aria-labelledby="profile-model-title"
              >
                <h3 id="profile-model-title" className="settings-group-title">
                  {isMainAgent ? 'Model and voice' : 'Model and access'}
                </h3>
                <div className="settings-list">
                  <div className="settings-item">
                    <span
                      className="settings-item-icon profile-model-icon"
                      aria-hidden="true"
                    >
                      <PhosphorIcon name="chip" size={16} />
                    </span>
                    <div className="settings-item-text">
                      <strong>
                        {helperMatchesMainModel
                          ? `Same as ${mainAgent.name}`
                          : agent.model || 'No model chosen'}
                      </strong>
                      <small>
                        {!isMainAgent && (
                          <>
                            {agent.model || 'No model chosen'}
                            {' · '}
                          </>
                        )}
                        {helperMatchesMainModel
                          ? `matches ${mainAgent.name}'s current model`
                          : agent.provider === 'chatgpt'
                            ? 'ChatGPT plan'
                            : (providers?.find(
                                (item) => item.id === agent.provider,
                              )?.label ?? agent.provider)}
                      </small>
                    </div>
                    <a
                      className="settings-item-action profile-model-action"
                      href="#/model"
                      aria-disabled={controlsDisabled || dirty || undefined}
                      title={
                        dirty
                          ? 'Save changes before switching models.'
                          : undefined
                      }
                      onClick={(event) => {
                        if (controlsDisabled || dirty) event.preventDefault();
                      }}
                    >
                      <span className="profile-row-open">Change</span>
                    </a>
                  </div>
                  <ProfileVoice
                    agentName={agent.name}
                    inheritedFrom={!isMainAgent ? mainAgent.name : undefined}
                  />
                </div>
              </section>
            )}
            {!isMainAgent && (
              <>
                <section
                  className="settings-group settings-helper-capabilities"
                  aria-labelledby="settings-helper-capabilities-title"
                >
                  <h3
                    id="settings-helper-capabilities-title"
                    className="settings-group-title"
                  >
                    What it can do
                  </h3>
                  <p className="settings-group-help">
                    Choose the helper’s default access. Its permission rules
                    still apply.
                  </p>
                  <fieldset
                    disabled={controlsDisabled}
                    className="settings-fieldset"
                  >
                    <SettingsCard className="settings-access-options">
                      {ACCESS_ORDER.map((profileName) => {
                        const profile = ACCESS_PROFILE_COPY[profileName];
                        const inputId = `settings-helper-access-${profileName}`;
                        return (
                          <label
                            key={profileName}
                            htmlFor={inputId}
                            className={`sk-row sk-choice settings-access-option${accessSelection === profileName ? ' is-selected' : ''}`}
                          >
                            <div className="sk-row-main">
                              <span className="sk-row-text">
                                <PhosphorIcon name={profile.icon} size={16} />
                                <span className="sk-row-title">
                                  {profile.label}
                                </span>
                                <span className="sk-row-desc">
                                  {profile.summary}
                                </span>
                              </span>
                              {profile.helperKicker && (
                                <span
                                  className={`sk-badge${profileName === 'collaborate' ? ' is-accent' : ''}`}
                                >
                                  {profile.helperKicker}
                                </span>
                              )}
                              <input
                                id={inputId}
                                type="radio"
                                name="settings-helper-access"
                                value={profileName}
                                checked={accessSelection === profileName}
                                onChange={() =>
                                  setCustomTools(
                                    helperToolsForProfile(
                                      profileName,
                                      customTools,
                                    ),
                                  )
                                }
                              />
                            </div>
                          </label>
                        );
                      })}
                    </SettingsCard>
                  </fieldset>
                </section>
                <label className="settings-item settings-helper-main-chat">
                  <span className="settings-item-icon" aria-hidden="true">
                    <PhosphorIcon name="chat" />
                  </span>
                  <span className="settings-item-text">
                    <strong>Shows up in the main chat</strong>
                    <small>
                      Posts results to your main chat as well as its own
                    </small>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="Shows up in the main chat"
                    checked={showInMainChat}
                    disabled={controlsDisabled}
                    onChange={(event) =>
                      setShowInMainChat(event.target.checked)
                    }
                  />
                </label>
              </>
            )}
            <section
              className="settings-group"
              aria-labelledby="settings-context-title"
            >
              <h3 id="settings-context-title" className="settings-group-title">
                Context and testing
              </h3>
              <div className="settings-list">
                <WorkspaceContextPanel
                  agentId={agent.id}
                  disabled={controlsDisabled}
                />
                <button
                  type="button"
                  className="settings-item profile-soul-open"
                  onClick={() => setPersonalityEditing(true)}
                >
                  <span className="settings-item-icon" aria-hidden="true">
                    <PhosphorIcon name="doc" size={16} />
                  </span>
                  <span className="settings-item-text">
                    <strong>SOUL.md</strong>
                    <small>
                      The personality file {agent.name} reads before every reply
                    </small>
                  </span>
                  <span className="settings-item-action profile-row-open">
                    Edit
                  </span>
                </button>
                <TaskRegressionPanel
                  agentId={agent.id}
                  disabled={controlsDisabled}
                  hasUnsavedChanges={dirty}
                />
              </div>
            </section>
            <section
              className="settings-group"
              aria-labelledby="settings-advanced-title"
            >
              <h3 id="settings-advanced-title" className="settings-group-title">
                Danger zone
              </h3>
              <div className="settings-list">
                {dangerActions.map((action) => (
                  <section
                    key={action.id}
                    className="settings-item settings-danger"
                    aria-labelledby={`settings-${action.id}`}
                  >
                    <span
                      className="settings-item-icon profile-reset-icon"
                      aria-hidden="true"
                    >
                      <PhosphorIcon name={action.icon} size={16} />
                    </span>
                    <div className="settings-item-text">
                      <h3 id={`settings-${action.id}`}>{action.title}</h3>
                      <p>{action.help}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setConfirmDanger(action.id)}
                      aria-describedby={
                        resetError ? 'settings-reset-error' : undefined
                      }
                      disabled={resetting || saving}
                    >
                      {resetting &&
                      (lastDanger ?? dangerActions[0].id) === action.id
                        ? 'Working…'
                        : action.open}
                    </button>
                  </section>
                ))}
                {confirming && (
                  <div
                    className="settings-danger-confirm"
                    role="alertdialog"
                    aria-labelledby="settings-danger-confirm-title"
                    aria-describedby="settings-danger-confirm-copy"
                  >
                    <div>
                      <strong id="settings-danger-confirm-title">
                        {confirming.confirmTitle}
                      </strong>
                      <p id="settings-danger-confirm-copy">
                        {confirming.confirmCopy}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setConfirmDanger(null)}
                      disabled={resetting}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={resetting || saving}
                      onClick={() => {
                        setConfirmDanger(null);
                        setLastDanger(confirming.id);
                        confirming.run();
                      }}
                    >
                      {confirming.confirm}
                    </button>
                  </div>
                )}
              </div>
            </section>
          </>
        ))}

      {shows('model') && (
        // Two columns on wide screens: what it thinks with on the left,
        // helpers and keys on the right.
        <div className="settings-model-columns">
          <div className="settings-model-column">
            <SettingsSection
              id="settings-model"
              title="Main model"
              description="Used for every reply unless a task asks for something stronger."
            >
              <div className="sk-card settings-model-block">
                <div
                  className="settings-model-summary"
                  data-testid="main-model"
                >
                  <span className="settings-model-mark" aria-hidden="true">
                    <PhosphorIcon name="chip" size={16} />
                  </span>
                  <div className="settings-model-text">
                    <strong>
                      {(model === '__custom__' ? customModel : model).trim() ||
                        agent.model ||
                        'No model chosen'}
                    </strong>
                    <span>
                      {provider === 'chatgpt'
                        ? 'ChatGPT plan'
                        : (providers?.find((p) => p.id === provider)?.label ??
                          provider)}
                      {providers
                        ? providers.find((p) => p.id === provider)?.configured
                          ? ' · ready'
                          : ' · not connected'
                        : ''}
                    </span>
                  </div>
                </div>
                <details className="settings-model-more">
                  <summary>Change</summary>
                  <div className="settings-model-change">
                    <label className={labelCls} htmlFor="settings-provider">
                      Provider
                    </label>
                    <select
                      id="settings-provider"
                      aria-label="Provider"
                      value={provider}
                      disabled={controlsDisabled}
                      onChange={(e) => {
                        const next = e.target.value;
                        setProvider(next);
                        const options = MODEL_SUGGESTIONS[next] ?? [];
                        setModel(
                          next === 'chatgpt'
                            ? ''
                            : (options[0] ?? '__custom__'),
                        );
                      }}
                      className="field"
                    >
                      {/* Keep the current provider selectable even if the daemon
              catalog is still loading or lacks it. */}
                      {(providers ?? [])
                        .map((p) => p.id)
                        .concat(
                          providers?.some((p) => p.id === agent.provider) ||
                            !agent.provider
                            ? []
                            : [agent.provider],
                        )
                        .filter((id, i, all) => all.indexOf(id) === i)
                        .map((id) => (
                          <option key={id} value={id}>
                            {id === 'chatgpt'
                              ? 'ChatGPT plan'
                              : (providers?.find((p) => p.id === id)?.label ??
                                id)}
                          </option>
                        ))}
                    </select>
                    {providers && provider !== 'chatgpt' && (
                      <p className="settings-field-note">
                        {providers.find((p) => p.id === provider)?.configured
                          ? 'Key configured on the server.'
                          : 'No key configured for this provider on the server.'}
                      </p>
                    )}
                  </div>
                  {provider === 'chatgpt' ? (
                    <ChatGptModelSelect
                      id="settings-chatgpt-model"
                      scopeKey={JSON.stringify([agent.id, modelScope.revision])}
                      connectionPending={modelScope.pending}
                      model={model}
                      customModel={customModel}
                      onModelChange={setModel}
                      onCustomModelChange={setCustomModel}
                      disabled={controlsDisabled}
                    />
                  ) : (
                    <>
                      <div>
                        <label className={labelCls} htmlFor="settings-model-id">
                          Model
                        </label>
                        <select
                          id="settings-model-id"
                          aria-label="Model"
                          value={model}
                          onChange={(e) => setModel(e.target.value)}
                          disabled={controlsDisabled}
                          className="field"
                        >
                          {(MODEL_SUGGESTIONS[provider] ?? []).map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                          <option value="__custom__">custom…</option>
                        </select>
                      </div>
                      {model === '__custom__' && (
                        <input
                          aria-label="Custom model"
                          value={customModel}
                          onChange={(e) => setCustomModel(e.target.value)}
                          disabled={controlsDisabled}
                          placeholder="model id, e.g. llama3.1"
                          className="field animate-fade-in"
                        />
                      )}
                    </>
                  )}
                  {provider === 'chatgpt' && (
                    <ChatGptConnection
                      key={agent.id}
                      onConnectionChange={refreshProviders}
                      onModelScopeChange={(pending) =>
                        setModelScope((current) => ({
                          revision: current.revision + 1,
                          pending,
                        }))
                      }
                    />
                  )}
                </details>
              </div>
            </SettingsSection>
            <FallbackModels
              key={'fallbacks:' + agent.id}
              primary={{ provider: agent.provider, model: agent.model }}
              fallbacks={agent.fallbacks ?? []}
              providers={providers}
              agentName={agent.name}
              disabled={controlsDisabled}
              save={(fallbacks) => saveSettings({ fallbacks })}
            />
            <SideModel providers={providers} disabled={controlsDisabled} />
          </div>
          <div className="settings-model-column">
            <DelegationSettings
              key={'delegation:' + agent.id}
              primary={{ provider: agent.provider, model: agent.model }}
              policy={agent.delegation}
              providers={providers}
              disabled={controlsDisabled}
              save={(delegation) => saveSettings({ settings: { delegation } })}
            />
            <ProviderKeys
              providers={providers}
              onChanged={refreshProviders}
              disabled={controlsDisabled}
            />
          </div>
        </div>
      )}

      {((shows('access') && isMainAgent) || shows('builtins')) && (
        <SettingsSection
          id="settings-access"
          className="settings-access-section"
          title={
            shows('access') && isMainAgent
              ? 'Permission mode'
              : 'Built-in tools'
          }
          description={
            shows('access') && isMainAgent
              ? `Choose what ${agent.name} can do and when it asks. Blocked commands and system restrictions still apply.`
              : isMainAgent && savedMode === null
                ? 'Tool changes keep this agent’s existing command restrictions. Choose a mode in Permissions to change them.'
                : isMainAgent && savedMode !== 'custom'
                  ? `Saving tool changes switches ${agent.name} to Custom and keeps the current approval rules.`
                  : 'Turn built-in tools on or off. Existing approval rules still apply.'
          }
        >
          {shows('access') &&
            agent.toolNames.some((toolName) =>
              /^mcp_[0-9a-f]{32}_[0-9a-f]{16}$/.test(toolName),
            ) && (
              <p className="sk-note">
                External tools are managed in Connectors. Choosing a preset
                replaces these tool grants when you save. Connections and
                reviews are kept.
              </p>
            )}
          <fieldset disabled={controlsDisabled} className="sk-fieldset">
            {shows('access') && isMainAgent && (
              <>
                <div role="radiogroup" aria-label="Permission mode">
                  <SettingsCard className="settings-access-options">
                    {PERMISSION_MODES.map(({ value, label, summary }) => (
                      <label
                        key={value}
                        className={`sk-row sk-choice settings-access-option${permissionMode === value ? ' is-selected' : ''}`}
                      >
                        <div className="sk-row-main">
                          <span className="sk-row-text">
                            <PhosphorIcon
                              name={PERMISSION_ICONS[value]}
                              size={16}
                            />
                            <span className="sk-row-title">{label}</span>
                            <span className="sk-row-desc">{summary}</span>
                          </span>
                          {value === DEFAULT_PERMISSION_MODE && (
                            <span className="sk-badge is-accent">
                              Recommended
                            </span>
                          )}
                          {permissionMode === null && value === 'custom' && (
                            <span className="sk-badge">Legacy settings</span>
                          )}
                          <input
                            type="radio"
                            name="settings-access"
                            value={value}
                            checked={permissionMode === value}
                            onChange={() => setPermissionMode(value)}
                          />
                        </div>
                      </label>
                    ))}
                  </SettingsCard>
                </div>
                {permissionMode === 'full_access' && (
                  <p className="sk-note">
                    Programs can read and change files outside the workspace.
                    Choose this only for an agent you trust.
                  </p>
                )}
                {editingTools && (
                  <>
                    {permissionMode === null ? (
                      <p className="sk-note">
                        This agent keeps its existing tools and approval rules.
                        Select Custom to review approvals and activate granted
                        programs.
                      </p>
                    ) : (
                      <CustomCommandNotice
                        tools={customTools}
                        policy={customPolicy}
                      />
                    )}
                    <SettingsCard>
                      <SettingsRow
                        className="settings-custom-access"
                        icon="sliders"
                        title={`${customTools.length} tools configured`}
                      >
                        <details className="sk-disclosure">
                          <summary>Show the tools</summary>
                          {customTools.length === 0 ? (
                            <p className="sk-note">No tools configured</p>
                          ) : (
                            <div className="access-tool-groups">
                              {groupToolNames(customTools).map((group) => (
                                <div
                                  key={group.label}
                                  className="access-tool-group"
                                >
                                  <span className="access-tool-group-label">
                                    {group.label}
                                  </span>
                                  <ul
                                    className="access-tool-chips"
                                    aria-label={group.label}
                                  >
                                    {group.tools.map((toolName, index) => (
                                      <li
                                        key={`${toolName}-${index}`}
                                        className="access-tool-chip"
                                      >
                                        {toolName}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              ))}
                            </div>
                          )}
                        </details>
                      </SettingsRow>
                    </SettingsCard>
                    {permissionMode === 'custom' &&
                      (customPolicy && approvalPolicy ? (
                        <CustomApprovalRules
                          policy={customPolicy}
                          onChange={(klass, action) =>
                            setDraftPolicy((current) => {
                              const next = { ...current };
                              if (action === approvalPolicy[klass])
                                delete next[klass];
                              else next[klass] = action;
                              return next;
                            })
                          }
                        />
                      ) : (
                        <p className="sk-note">
                          The current approval rules will be kept.
                        </p>
                      ))}
                  </>
                )}
              </>
            )}
            {(!shows('access') || !isMainAgent || editingTools) && (
              <CustomToolGrants
                tools={customTools}
                onChange={setCustomTools}
                helper={agent.workspaceRole === 'helper'}
              />
            )}
          </fieldset>
        </SettingsSection>
      )}

      <div className={`settings-save${dirty && !saving ? ' is-dirty' : ''}`}>
        {saveError ? (
          <div
            id="settings-save-error"
            ref={saveErrorRef}
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            tabIndex={-1}
          >
            <ErrorBanner message={saveError} icon={<AlertIcon size={14} />} />
          </div>
        ) : null}
        {resetError ? (
          <div
            id="settings-reset-error"
            ref={resetErrorRef}
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            tabIndex={-1}
          >
            <ErrorBanner message={resetError} icon={<AlertIcon size={14} />} />
          </div>
        ) : null}
        {resetting ? (
          <p
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="sr-only"
          >
            Resetting agent…
          </p>
        ) : null}
        <button
          onClick={save}
          aria-describedby={saveError ? 'settings-save-error' : undefined}
          disabled={
            saving || resetting || !dirty || !resolvedModel || !name.trim()
          }
          className={`${primaryBtnCls} settings-save-button`}
          // Nothing to save: the model page leaves the button out.
          data-idle={(!saving && !savedFlash && !dirty) || undefined}
        >
          {savedFlash && !saving && <PhosphorIcon name="check" />}
          {saving
            ? 'Saving…'
            : savedFlash
              ? 'Saved'
              : dirty
                ? 'Save changes'
                : 'No changes'}
        </button>
      </div>
      {orbStyleOpen && (
        <OrbStyleDialog
          agent={agent}
          agents={agents}
          onClose={() => setOrbStyleOpen(false)}
        />
      )}
    </div>
  );
}
