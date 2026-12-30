import { useResetOnChange } from '../hooks/useResetOnChange';
import { useEffect, useRef, useState } from 'react';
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
  isMockProvider,
  type AgentUpdateInput,
  type DaemonProvider,
} from '../lib/daemon-api';
import { AlertIcon } from './icons';
import { PhosphorIcon, type PhosphorIconName } from './PhosphorIcon';
import { useProviderCatalog } from '../hooks/useProviderCatalog';
import {
  connectionLabel,
  initialModelId,
  prioritizeProviders,
  providerName,
} from '../lib/model-catalog';
import { CatalogModelSelect } from './models/CatalogModelSelect';
import { ProviderDetails } from './models/ProviderDetails';
import { ChatGptConnection } from './ChatGptConnection';
import { ChatGptModelSelect } from './ChatGptModelSelect';
import { AgentFilesPanel } from './AgentFilesPanel';
import { AgentAvatar } from './AgentAvatar';
import { pixelOrb } from './PixelArt';
import { AgentPicture } from './AgentPicture';
import { TaskRegressionPanel } from './task-regressions/TaskRegressionPanel';
import { PersonalityEditor } from './personality/PersonalityEditor';
import { WorkspaceContextPanel } from './personality/WorkspaceContextPanel';
import { FallbackModels } from './models/FallbackModels';
import {
  SettingsCard,
  SettingsLine,
  SettingsMore,
  SettingsRow,
  SettingsRows,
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
import { AddKeyForm } from './models/AddKeyForm';
import { ProviderKeys } from './models/ProviderKeys';
import { SideModel } from './models/SideModel';
import { OrbStyleDialog } from './OrbStyleDialog';
import { ErrorBanner, labelCls, primaryBtnCls } from './ui-bits';

/** The parts of the companion's own configuration. Each Settings page shows
 *  the ones it is about; one save covers whatever the page shows. */
export type SettingsPanelSection = 'profile' | 'model' | 'access';
type DangerAction = 'reset' | 'delete';
const ALL_SECTIONS: readonly SettingsPanelSection[] = [
  'profile',
  'model',
  'access',
];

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
  sections?: readonly SettingsPanelSection[];
}) {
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
  const [provider, setProvider] = useState(agent.provider);
  const [model, setModel] = useState(agent.model);
  const [customModel, setCustomModel] = useState('');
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
  const shows = (section: SettingsPanelSection) => sections.includes(section);
  const [modelOpen, setModelOpen] = useState(false);
  const [keyRevision, setKeyRevision] = useState(0);
  const catalog = useProviderCatalog(
    providers,
    shows('model') &&
      (modelOpen || sections.length === 1) &&
      !(provider === 'chatgpt' && modelScope.pending),
    agent.id,
  );
  const listed = prioritizeProviders(catalog.providers ?? []);
  const selected = listed.find((item) => item.id === provider);
  const providerChanged = async () => {
    if (refreshProviders) await refreshProviders();
    else await catalog.reload();
  };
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
      setName(agent.name);
      setBio(agent.bio ?? '');
      setShowInMainChat(agent.showInMainChat ?? true);
      setOwnerName(ownerNameFromSystem(agent.system));
      setProvider(agent.provider);
      setModel(agent.model);
      setCustomModel('');
      setPermissionMode(savedMode);
      setCustomTools(agent.toolNames);
      setDraftPolicy({});
    },
  );

  useEffect(() => {
    if (!savedFlash) return;
    const timer = setTimeout(() => setSavedFlash(false), 2000);
    return () => clearTimeout(timer);
  }, [savedFlash]);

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
  // Tool changes keep an agent without a mode as it is: choosing one is the
  // only thing that activates its other dormant commands.
  const editingTools = permissionMode === 'custom' || permissionMode === null;
  const permissionsDirty = isMainAgent
    ? permissionMode !== savedMode ||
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
      if (!isMainAgent || permissionMode === null) {
        patch.tools = customTools;
      } else {
        patch.permissionMode = permissionMode;
        if (permissionMode === 'custom') {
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
    <div className="settings-form" aria-busy={controlsDisabled}>
      {shows('profile') && (
        <div id="settings-agent">
          <SettingsRows label="Profile">
            <SettingsMore
              className="settings-profile"
              headingId="settings-profile-name"
              part="profile"
              title={agent.name}
              description={isMainAgent ? 'Main agent' : 'Helper agent'}
              icon={
                <AgentAvatar
                  id={agent.id}
                  name={agent.name}
                  size={36}
                  fallback={pixelOrb}
                />
              }
              cue="Edit profile"
              eager
            >
              <SettingsLine as="label" label="Name">
                <input
                  id="settings-name"
                  aria-label="Name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  disabled={controlsDisabled}
                  className="field"
                />
              </SettingsLine>
              <AgentPicture
                key={agent.id}
                agent={agent}
                disabled={controlsDisabled}
              />
              <SettingsLine label="Orb style">
                <button
                  type="button"
                  className="ui-button"
                  onClick={() => setOrbStyleOpen(true)}
                  disabled={controlsDisabled}
                >
                  Change
                </button>
              </SettingsLine>
            </SettingsMore>
            {isMainAgent ? (
              <SettingsMore
                title="Your name"
                part="owner"
                value={ownerName.trim() || 'Not set'}
                eager
              >
                <SettingsLine as="label" label={`What ${agent.name} calls you`}>
                  <input
                    id="settings-owner-name"
                    aria-label="Calls you"
                    value={ownerName}
                    maxLength={80}
                    autoComplete="given-name"
                    onChange={(event) => setOwnerName(event.target.value)}
                    disabled={controlsDisabled}
                    className="field"
                  />
                </SettingsLine>
              </SettingsMore>
            ) : (
              <SettingsMore
                title="What it is for"
                part="purpose"
                value={bio.trim() || 'Not set'}
                eager
              >
                <textarea
                  id="settings-agent-purpose"
                  aria-label="Purpose"
                  className="field"
                  rows={2}
                  maxLength={500}
                  value={bio}
                  placeholder="What this agent is for"
                  onChange={(event) => setBio(event.target.value)}
                  disabled={controlsDisabled}
                />
              </SettingsMore>
            )}
            <PersonalityEditor
              key={agent.id + '-personality'}
              agentId={agent.id}
              disabled={controlsDisabled}
              compactProfile
            />
            {!isMainAgent && (
              <SettingsRow
                as="label"
                title="Shows up in the main chat"
                description="Posts results to your main chat as well as its own"
                control={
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
                }
              />
            )}
          </SettingsRows>
          <SettingsSection title="Instructions">
            <SettingsRows>
              <SettingsMore
                title="Personal instructions"
                value="SOUL.md"
                part="personality"
              >
                <p className="sk-note">
                  What {agent.name} reads before every reply.
                </p>
                <PersonalityEditor
                  key={agent.id + '-soul'}
                  agentId={agent.id}
                  disabled={controlsDisabled}
                />
              </SettingsMore>
              <SettingsMore
                title="Project rules"
                value="AGENTS.md"
                part="rules"
              >
                <AgentFilesPanel agentId={agent.id} />
              </SettingsMore>
              <SettingsMore
                title="Shared context"
                value="M.O.T.H.E.R"
                part="context"
              >
                <WorkspaceContextPanel
                  agentId={agent.id}
                  disabled={controlsDisabled}
                />
              </SettingsMore>
            </SettingsRows>
          </SettingsSection>
          {dangerActions.length > 0 && (
            <SettingsMore
              title="Manage agent"
              className="settings-manage"
              value={resetting ? 'Working…' : undefined}
              onOpenChange={(open) => {
                if (!open) setConfirmDanger(null);
              }}
              part="delete"
              eager
            >
              {dangerActions.map((action) => (
                <SettingsLine
                  key={action.id}
                  label={
                    <span
                      id={action.id === 'reset' ? 'settings-reset' : undefined}
                    >
                      {action.title}
                    </span>
                  }
                  description={action.help}
                >
                  <button
                    type="button"
                    className="ui-button"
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
                </SettingsLine>
              ))}
              {confirming && (
                <div
                  className="sk-need settings-danger-confirm"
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
                  <div className="sk-actions">
                    <button
                      type="button"
                      className="ui-button is-primary"
                      disabled={resetting || saving}
                      onClick={() => {
                        setConfirmDanger(null);
                        setLastDanger(confirming.id);
                        confirming.run();
                      }}
                    >
                      {confirming.confirm}
                    </button>
                    <button
                      type="button"
                      className="ui-button"
                      onClick={() => setConfirmDanger(null)}
                      disabled={resetting}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </SettingsMore>
          )}
        </div>
      )}

      {shows('model') && (
        <SettingsSection title="Model" part="model">
          <SettingsRows>
            <SettingsMore
              title="Main model"
              part="primary"
              onOpenChange={setModelOpen}
              value={
                <span data-testid="main-model">
                  {[
                    resolvedModel || 'No model chosen',
                    providerName(provider, selected?.label),
                    connectionLabel(
                      provider,
                      selected?.catalog?.state,
                      selected?.configured,
                    ),
                  ].join(' · ')}
                </span>
              }
              eager
            >
              <div className="settings-model-change">
                <label className={labelCls} htmlFor="settings-provider">
                  Provider
                </label>
                <select
                  id="settings-provider"
                  aria-label="Provider"
                  value={provider}
                  disabled={controlsDisabled}
                  onChange={(event) => {
                    const next = event.target.value;
                    setProvider(next);
                    setCustomModel('');
                    const saved = listed.find(
                      (item) => item.id === next,
                    )?.catalog;
                    setModel(
                      next === agent.provider && (saved || next === 'chatgpt')
                        ? agent.model
                        : initialModelId(listed, next),
                    );
                  }}
                  className="field"
                >
                  {provider && !selected && (
                    <option value={provider}>{providerName(provider)}</option>
                  )}
                  {listed.map((item) => (
                    <option key={item.id} value={item.id}>
                      {providerName(item.id, item.label)} ·{' '}
                      {connectionLabel(
                        item.id,
                        item.catalog?.state,
                        item.configured,
                      )}
                    </option>
                  ))}
                </select>
              </div>
              {modelOpen &&
                selected &&
                ((selected.requiresKey &&
                  selected.catalog?.state === 'not_configured') ||
                  (selected.catalog?.state === 'auth' &&
                    !selected.requiresKey &&
                    provider !== 'chatgpt')) && (
                  <AddKeyForm
                    key={provider}
                    providers={[
                      {
                        id: provider,
                        label: providerName(provider, selected.label),
                      },
                    ]}
                    buttonLabel="Connect with key"
                    disabled={controlsDisabled}
                    warnIfNotPersisted
                    onAdded={async () => {
                      setKeyRevision((revision) => revision + 1);
                      await providerChanged();
                    }}
                  />
                )}
              {provider === 'chatgpt' ? (
                <>
                  <ChatGptConnection
                    key={agent.id}
                    onConnectionChange={providerChanged}
                    onModelScopeChange={(pending) =>
                      setModelScope((current) => ({
                        revision: current.revision + 1,
                        pending,
                      }))
                    }
                  />
                  <ChatGptModelSelect
                    id="settings-chatgpt-model"
                    scopeKey={JSON.stringify([agent.id, modelScope.revision])}
                    connectionPending={modelScope.pending}
                    model={model}
                    customModel={customModel}
                    onModelChange={setModel}
                    onCustomModelChange={setCustomModel}
                    onRefreshed={catalog.reload}
                    disabled={controlsDisabled}
                  />
                </>
              ) : (
                <CatalogModelSelect
                  catalog={catalog}
                  provider={provider}
                  model={model}
                  customModel={customModel}
                  onModelChange={(next) => {
                    if (
                      next === '__custom__' &&
                      !customModel &&
                      model === agent.model &&
                      provider === agent.provider
                    ) {
                      setCustomModel(model);
                    }
                    setModel(next);
                  }}
                  onCustomModelChange={setCustomModel}
                  disabled={controlsDisabled}
                />
              )}
              {modelOpen &&
                selected &&
                !isMockProvider(provider) &&
                !(provider === 'chatgpt' && modelScope.pending) && (
                  <ProviderDetails
                    key={agent.id}
                    provider={selected}
                    model={resolvedModel}
                    disabled={controlsDisabled || catalog.busy !== null}
                    accountRevision={modelScope.revision}
                    keyScope={providers}
                  />
                )}
            </SettingsMore>
            <FallbackModels
              key={'fallbacks:' + agent.id}
              primary={{ provider: agent.provider, model: agent.model }}
              fallbacks={agent.fallbacks ?? []}
              providers={listed}
              agentName={agent.name}
              disabled={controlsDisabled}
              save={(fallbacks) => saveSettings({ fallbacks })}
            />
            <SideModel providers={listed} disabled={controlsDisabled} />
            <DelegationSettings
              key={'delegation:' + agent.id}
              primary={{ provider: agent.provider, model: agent.model }}
              policy={agent.delegation}
              providers={listed}
              disabled={controlsDisabled}
              save={(delegation) => saveSettings({ settings: { delegation } })}
            />
            <ProviderKeys
              key={keyRevision}
              providers={providers}
              onChanged={providerChanged}
              disabled={controlsDisabled}
            />
            <SettingsMore
              // Another agent starts closed, without reading its setup.
              key={'tests:' + agent.id}
              title="Try changes on sample tasks"
              part="tests"
            >
              <p className="sk-note">
                Compare two models or instructions before you switch.
              </p>
              <TaskRegressionPanel
                agentId={agent.id}
                disabled={controlsDisabled}
                hasUnsavedChanges={dirty}
              />
            </SettingsMore>
          </SettingsRows>
        </SettingsSection>
      )}

      {shows('access') && (
        <SettingsSection title="Access" className="settings-access-section">
          {agent.toolNames.some((toolName) =>
            /^mcp_[0-9a-f]{32}_[0-9a-f]{16}$/.test(toolName),
          ) && (
            <p className="sk-note">
              External tools are managed in Connections. Choosing a preset
              replaces these tool grants when you save. Connections and reviews
              are kept.
            </p>
          )}
          <fieldset disabled={controlsDisabled} className="sk-fieldset">
            <SettingsRows>
              <SettingsSection
                title={isMainAgent ? 'Permission mode' : 'Access level'}
                part="access"
                now={
                  <span data-agent-hidden>
                    {isMainAgent
                      ? (PERMISSION_MODES.find(
                          (mode) => mode.value === permissionMode,
                        )?.label ?? 'Legacy settings')
                      : accessSelection && accessSelection !== 'custom'
                        ? ACCESS_PROFILE_COPY[accessSelection].label
                        : 'Custom'}
                  </span>
                }
                description={
                  isMainAgent
                    ? `Choose what ${agent.name} can do and when it asks. Blocked commands and system restrictions still apply.`
                    : `Which tools ${agent.name} has. It still follows your main agent’s approval rules.`
                }
              >
                {isMainAgent ? (
                  <>
                    {/* An agent can neither see nor set what it may do itself. */}
                    <div
                      role="radiogroup"
                      aria-label="Permission mode"
                      data-agent-hidden
                    >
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
                              {permissionMode === null &&
                                value === 'custom' && (
                                  <span className="sk-badge">
                                    Legacy settings
                                  </span>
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
                        Programs can read and change files outside the
                        workspace. Choose this only for an agent you trust.
                      </p>
                    )}
                    {editingTools && (
                      <>
                        {permissionMode === null ? (
                          <p className="sk-note">
                            This agent keeps its existing tools and approval
                            rules. Select Custom to review approvals and
                            activate granted programs.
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

                    {permissionMode !== null &&
                      permissionMode !== 'read_only' && (
                        <p className="sk-note">
                          <a className="sk-link" href="#/system/runs">
                            See where commands run
                          </a>
                        </p>
                      )}
                  </>
                ) : (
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
                )}
              </SettingsSection>
              {(!isMainAgent ||
                editingTools ||
                permissionMode === savedMode) && (
                <CustomToolGrants
                  tools={customTools}
                  mode={permissionMode}
                  execution={customPolicy?.exec}
                  onChange={(tools) => {
                    setCustomTools(tools);
                    if (isMainAgent && permissionMode !== null)
                      setPermissionMode('custom');
                  }}
                  helper={agent.workspaceRole === 'helper'}
                  rows
                  note={
                    isMainAgent && permissionMode === null
                      ? 'Tool changes keep this agent’s existing command restrictions. Choose a mode above to change them.'
                      : isMainAgent && permissionMode !== 'custom'
                        ? `Changing a tool switches ${agent.name} to Custom and keeps the current approval rules.`
                        : 'Turn built-in tools on or off. Existing approval rules still apply.'
                  }
                />
              )}
            </SettingsRows>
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
