import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import type { PermissionMode } from '@animaos/sdk';
import {
  daemon,
  MODEL_SUGGESTIONS,
  type DaemonProvider,
  type DaemonSnapshot,
  type DaemonWorkspaceState,
  type WorkspaceInspectFound,
} from '../../lib/daemon-api';
import {
  DEFAULT_CUSTOM_POLICY,
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODES,
  newCustomTools,
} from '../../lib/agent-access';
import {
  CustomApprovalRules,
  CustomCommandNotice,
  CustomToolGrants,
  PERMISSION_ICONS,
} from '../settings/CustomPermissions';
import { savePreferredVoice } from '../../lib/voice-preference';
import {
  companionPersonality,
  type PersonalityPreset as Personality,
} from '../../lib/companion-personality';
import { pixelOrb } from '../PixelArt';
import { ChatGptConnection } from '../ChatGptConnection';
import { ChatGptModelSelect } from '../ChatGptModelSelect';
import { AnimaWordmark, PhosphorIcon } from '../PhosphorIcon';
import { AddKeyForm } from '../models/AddKeyForm';
import { PreviousLocalResult } from '../PreviousLocalResult';
import { ResumeCard } from './ResumeCard';
import { MicCheck, VoiceCheck } from './VoiceCheck';
import { OnboardingScene, type SceneStep as Step } from './OnboardingScene';
import { MotherOnboarding } from './MotherOnboarding';
import { WorkspaceFolderChange } from './WorkspaceFolderChange';
import './companion-onboarding.css';
import { useResetOnChange } from '../../hooks/useResetOnChange';

export interface CompanionSetupProps {
  embedded?: boolean;
  onWorkspaceEditingChange?(editing: boolean): void;
  onWorkspaceChanged?(): void | Promise<void>;
  providers: DaemonProvider[] | null;
  providersError: string | null;
  retryProviders(): void | Promise<void>;
  retryConnection?(): Promise<void>;
  onCreated(snapshot: DaemonSnapshot): void;
}

type ModelSource = 'chatgpt' | 'key' | 'local';

const FLOW: readonly Step[] = ['model', 'you', 'access', 'voice'];

const MEMORY_SUMMARY = {
  local: 'Keep its personality and memory in AnimaOS.',
  mother:
    'Pair your workspace, then review additive memory in Profile. Current pairing starts in legacy mode.',
} as const;
const SOURCES: Record<
  ModelSource,
  { title: string; summary: string; icon: ReactNode }
> = {
  local: {
    title: 'Run it locally',
    summary: 'Use Ollama, vLLM, LM Studio or another compatible server.',
    icon: <PhosphorIcon name="computer" size={24} />,
  },
  chatgpt: {
    title: 'Use my ChatGPT plan',
    summary: 'Sign in with your existing ChatGPT account.',
    icon: <PhosphorIcon name="user" size={24} />,
  },
  key: {
    title: 'Paste an API key',
    summary: 'Your provider bills you directly for usage.',
    icon: <PhosphorIcon name="key" size={24} />,
  },
};
const SOURCE_GROUPS: readonly {
  label: string;
  sources: readonly ModelSource[];
}[] = [
  { label: 'On your computer', sources: ['local'] },
  { label: 'Cloud providers', sources: ['chatgpt', 'key'] },
];

const PERSONALITIES: Record<
  Personality,
  {
    label: string;
    summary: string;
    traits: readonly (readonly [string, string])[];
    reply: string;
  }
> = {
  quiet: {
    label: 'Quiet',
    summary: 'Waits for you. Short answers.',
    traits: [
      ['Starts things', 'Only when you ask'],
      ['Answers', 'A line or two'],
      ['Explains its thinking', 'Only if you ask'],
    ],
    reply:
      'Migration 0042 timed out. I’d check whether it finished before retrying.',
  },
  balanced: {
    label: 'Balanced',
    summary: 'Suggests next steps when useful.',
    traits: [
      ['Starts things', 'When it’s clearly useful'],
      ['Answers', 'Short, longer when needed'],
      ['Explains its thinking', 'When it matters'],
    ],
    reply:
      'Migration 0042 timed out again. The log ends before it confirms the change. I’d check the migration history first.',
  },
  driven: {
    label: 'Driven',
    summary: 'Takes the lead and explains its thinking.',
    traits: [
      ['Starts things', 'Takes the next step itself'],
      ['Answers', 'As long as it’s useful'],
      ['Explains its thinking', 'Always, briefly'],
    ],
    reply:
      'I checked the deployment log and migration history. Migration 0042 finished after the timeout, so I left it alone. The deployment still needs a health check.',
  },
};

function sourceOf(provider: DaemonProvider): ModelSource {
  if (provider.id === 'chatgpt') return 'chatgpt';
  return provider.requiresKey ? 'key' : 'local';
}

function defaultModel(provider: string): string {
  return provider === 'chatgpt'
    ? ''
    : (MODEL_SUGGESTIONS[provider]?.[0] ?? '__custom__');
}

function providerGuidance(provider: DaemonProvider): string {
  if (provider.configured) return 'Ready';
  if (!provider.requiresKey) return 'Not running on the server';
  return 'Add an API key below to use it';
}

function greeting(owner: string, personality: Personality): string {
  const hour = new Date().getHours();
  const part = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
  const hello = `Good ${part}${owner ? `, ${owner}` : ''}.`;
  if (personality === 'quiet') return `${hello} I'm here when you need me.`;
  if (personality === 'driven')
    return `${hello} I have a few ideas for today. Want to hear them?`;
  return `${hello} Want to pick up where you left off, or start something new?`;
}

function errorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** The chosen option can show its details directly beneath the label. */
function Option({
  name,
  checked,
  disabled,
  onChange,
  title,
  summary,
  icon,
  detail,
}: {
  name: string;
  checked: boolean;
  disabled?: boolean;
  onChange(): void;
  title: ReactNode;
  summary?: string;
  icon?: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <div className="onboarding__choice" data-checked={checked || undefined}>
      <label className="onboarding__option">
        <input
          type="radio"
          name={name}
          checked={checked}
          disabled={disabled}
          onChange={onChange}
        />
        {icon ? (
          <span className="onboarding__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <span className="onboarding__option-text">
          <span className="onboarding__option-title">{title}</span>
          {summary ? (
            <span className="onboarding__option-desc">{summary}</span>
          ) : null}
        </span>
        <PhosphorIcon name="check" className="onboarding__mark" />
      </label>
      {detail ? <div className="onboarding__detail">{detail}</div> : null}
    </div>
  );
}

export function CompanionSetup({
  embedded = false,
  onWorkspaceEditingChange,
  onWorkspaceChanged,
  providers,
  providersError,
  retryProviders,
  retryConnection,
  onCreated,
}: CompanionSetupProps) {
  const [step, setStep] = useState<Step>(embedded ? 'model' : 'welcome');
  const [name, setName] = useState('Anima');
  const [ownerName, setOwnerName] = useState('');
  const [personality, setPersonality] = useState<Personality>('balanced');
  const [memoryProvider, setMemoryProvider] = useState<'local' | 'mother'>(
    'local',
  );
  const [motherAgent, setMotherAgent] = useState<DaemonSnapshot | null>(null);
  const createdAgent = useRef<DaemonSnapshot | null>(null);
  const [avatar, setAvatar] = useState<{ file: File; url: string } | null>(
    null,
  );
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [source, setSource] = useState<ModelSource | null>(null);
  const [sourceChosen, setSourceChosen] = useState(false);
  const [modelScope, setModelScope] = useState({ revision: 0, pending: false });
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    DEFAULT_PERMISSION_MODE,
  );
  const [customTools, setCustomTools] = useState(newCustomTools);
  const [customPolicy, setCustomPolicy] = useState(DEFAULT_CUSTOM_POLICY);
  // Personality opens to show how it answers once the owner picks one.
  const [personalityOpen, setPersonalityOpen] = useState(false);
  const [voiceURI, setVoiceURI] = useState<string | null>(null);
  const [speakingVoice, setSpeakingVoice] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<DaemonWorkspaceState | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [rootPath, setRootPath] = useState('');
  const [changingWorkspace, setChangingWorkspace] = useState(false);
  useEffect(
    () => () => onWorkspaceEditingChange?.(false),
    [onWorkspaceEditingChange],
  );
  const rootPathRef = useRef('');
  const [preview, setPreview] = useState<{
    rootPath: string;
    workspace: WorkspaceInspectFound;
  } | null>(null);
  const [folderNote, setFolderNote] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [resuming, setResuming] = useState(false);
  const folderRequest = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const mounted = useRef(false);
  const submitting = useRef(false);
  const retryingRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const modelSelectRef = useRef<HTMLSelectElement>(null);
  const customModelInputRef = useRef<HTMLInputElement>(null);

  useResetOnChange([loadAttempt], () => setWorkspaceError(null));

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    void daemon
      .getWorkspace()
      .then((state) => {
        if (!current) return;
        setWorkspace(state);
        const path = state.workspace?.rootPath ?? state.defaultRoot;
        rootPathRef.current = path;
        setRootPath(path);
      })
      .catch((caught) => {
        if (current) setWorkspaceError(errorText(caught));
      });
    return () => {
      current = false;
    };
  }, [loadAttempt]);
  useResetOnChange([providers, provider, sourceChosen, source], () => {
    if (provider || sourceChosen) return;
    // Keyless local providers are advertised even when no local server is running.
    // Keep those (and the test adapter) explicit choices instead of cloud defaults.
    const available =
      providers?.find((item) => item.id === 'chatgpt' && item.configured) ??
      providers?.find(
        (item) =>
          item.configured && item.requiresKey && item.id !== 'deterministic',
      );
    if (available) {
      setProvider(available.id);
      setModel(defaultModel(available.id));
      setSource(sourceOf(available));
    } else if (!source && providers?.some((item) => item.id === 'chatgpt')) {
      setSource('chatgpt');
    }
  });
  useResetOnChange([providers, source, provider], () => {
    // Connecting ChatGPT while its option is open selects the subscription.
    const chatGpt = providers?.find((item) => item.id === 'chatgpt');
    if (source === 'chatgpt' && chatGpt?.configured && provider !== 'chatgpt') {
      setProvider('chatgpt');
      setModel('');
      setCustomModel('');
    }
  });
  useEffect(
    () => () => {
      if (avatar) URL.revokeObjectURL(avatar.url);
    },
    [avatar],
  );
  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);
  const refreshProviders = async () => {
    if (retryingRef.current) return;
    retryingRef.current = true;
    setRetrying(true);
    setError(null);
    try {
      await retryProviders();
    } catch (caught) {
      if (mounted.current) setError(errorText(caught));
    } finally {
      retryingRef.current = false;
      if (mounted.current) setRetrying(false);
    }
  };
  const changeProvider = (value: string) => {
    if (value === provider) return;
    setProvider(value);
    setModel(value ? defaultModel(value) : '');
    setCustomModel('');
  };
  const chooseSource = (value: ModelSource) => {
    setSourceChosen(true);
    setSource(value);
    if (
      provider &&
      providers?.some(
        (item) => item.id === provider && sourceOf(item) === value,
      )
    )
      return;
    const first = (providers ?? [])
      .filter((item) => sourceOf(item) === value && item.configured)
      .sort(
        (left, right) =>
          Number(left.id === 'deterministic') -
          Number(right.id === 'deterministic'),
      )[0];
    changeProvider(first?.id ?? '');
  };
  const resolvedModel = (model === '__custom__' ? customModel : model).trim();
  const changeRootPath = (path: string) => {
    folderRequest.current += 1;
    setInspecting(false);
    rootPathRef.current = path;
    setRootPath(path);
    setPreview(null);
    setFolderNote(null);
    setError(null);
  };
  const inspectFolder = async (path: string) => {
    const request = ++folderRequest.current;
    setInspecting(true);
    setFolderNote(null);
    try {
      const result = await daemon.inspectWorkspace(path);
      if (
        !mounted.current ||
        request !== folderRequest.current ||
        rootPathRef.current.trim() !== path
      )
        return null;
      if (result.found) {
        setPreview({ rootPath: path, workspace: result });
      } else {
        setFolderNote(
          'No saved Anima workspace found here. This folder can be used for a new companion.',
        );
      }
      return result;
    } catch (caught) {
      if (mounted.current && request === folderRequest.current) {
        setError(errorText(caught));
      }
      return null;
    } finally {
      if (mounted.current && request === folderRequest.current)
        setInspecting(false);
    }
  };
  const browseFolder = async () => {
    if (browsing || inspecting) return;
    const request = folderRequest.current;
    setBrowsing(true);
    setError(null);
    try {
      const { rootPath: selected } = await daemon.pickWorkspaceFolder();
      if (mounted.current && request === folderRequest.current && selected) {
        changeRootPath(selected);
        await inspectFolder(selected.trim());
      }
    } catch (caught) {
      if (mounted.current) setError(errorText(caught));
    } finally {
      if (mounted.current) setBrowsing(false);
    }
  };
  const resume = async () => {
    if (!preview || resuming) return;
    setResuming(true);
    setError(null);
    try {
      const result = await daemon.resumeWorkspace(preview.rootPath);
      if (mounted.current) onCreated(result.agents[0]!);
    } catch (caught) {
      if (mounted.current) setError(errorText(caught));
    } finally {
      if (mounted.current) setResuming(false);
    }
  };

  const catalogState = retrying
    ? 'retrying'
    : providersError
      ? 'error'
      : providers === null
        ? 'loading'
        : providers.length
          ? 'ready'
          : 'empty';
  const workspaceReady = !!workspace && !workspaceError;
  const modelReady =
    catalogState === 'ready' &&
    !!providers?.some((item) => item.id === provider && item.configured) &&
    !!resolvedModel;
  const youReady = !!name.trim();
  const accessReady =
    workspaceReady &&
    !!rootPath.trim() &&
    !browsing &&
    !inspecting &&
    !changingWorkspace;
  const ready =
    !retryConnection && workspaceReady && modelReady && youReady && accessReady;

  const goTo = (next: Step) => {
    setError(null);
    setStep(next);
  };
  const submit = async (keepVoice: boolean) => {
    if (!ready || preview || submitting.current || createdAgent.current) return;
    submitting.current = true;
    setCreating(true);
    setError(null);
    const selectedRoot = rootPath.trim();
    const system = companionPersonality({
      name,
      ownerName,
      personality,
      mission: workspace?.workspace?.mission,
    });
    try {
      if (!workspace?.configured) {
        const inspected = await inspectFolder(selectedRoot);
        if (
          !inspected ||
          inspected.found ||
          rootPathRef.current.trim() !== selectedRoot
        ) {
          if (inspected?.found && mounted.current) setStep('access');
          return;
        }
      }
      const config = {
        name: name.trim(),
        provider,
        model: resolvedModel,
        system,
        permissionMode,
        ...(permissionMode === 'custom' && {
          tools: customTools,
          permissionPolicy: customPolicy,
        }),
      };
      const result = workspace?.configured
        ? await daemon.createAgent(config)
        : await daemon.bootstrapWorkspace({
            workspace: {
              rootPath: selectedRoot,
              companyName: 'Personal',
              mission:
                'A dependable personal companion for everyday life and work.',
              values: [],
            },
            agent: {
              ...config,
              bio: 'Your personal companion for everyday life and work.',
              adjectives: ['warm', 'dependable', 'honest'],
            },
          });
      const agentId = result.agent?.state?.id;
      createdAgent.current = result.agent;
      if (avatar && agentId) {
        // The companion exists either way; a failed upload keeps the default orb.
        await daemon
          .setAgentAvatar(agentId, avatar.file)
          .catch(() => undefined);
      }
      if (keepVoice) savePreferredVoice(voiceURI);
      if (!mounted.current) return;
      if (memoryProvider === 'mother') setMotherAgent(result.agent);
      else onCreated(result.agent);
    } catch (caught) {
      if (mounted.current) setError(errorText(caught));
    } finally {
      submitting.current = false;
      if (mounted.current) setCreating(false);
    }
  };
  const next = async () => {
    if (preview || motherAgent) return;
    if (step === 'welcome' && workspaceReady) goTo('model');
    else if (step === 'model' && modelReady) goTo('you');
    else if (step === 'you' && youReady) goTo('access');
    else if (step === 'access' && accessReady) {
      if (workspace?.configured) {
        goTo('voice');
        return;
      }
      const selectedRoot = rootPath.trim();
      const inspected = await inspectFolder(selectedRoot);
      if (
        mounted.current &&
        inspected &&
        !inspected.found &&
        rootPathRef.current.trim() === selectedRoot
      )
        goTo('voice');
    } else if (step === 'existing' && rootPath.trim() && !inspecting)
      await inspectFolder(rootPath.trim());
    else if (step === 'voice') await submit(true);
  };

  const flowIndex = motherAgent ? -1 : FLOW.indexOf(step);
  const busy = creating || resuming;
  const chatGpt = providers?.find((item) => item.id === 'chatgpt');
  const selectedProvider = providers?.find((item) => item.id === provider);
  const sources = new Set(
    (['chatgpt', 'key', 'local'] as const).filter((value) =>
      providers?.some((item) => sourceOf(item) === value),
    ),
  );
  const sourceProviders = (providers ?? [])
    .filter(
      (item) => source && item.id !== 'chatgpt' && sourceOf(item) === source,
    )
    .sort((left, right) => Number(right.configured) - Number(left.configured));
  // Providers that only need a key from the owner.
  const keyProviders = sourceProviders.filter(
    (item) => item.requiresKey && !item.configured,
  );

  const heading = (title: string, description: string) => (
    <div className="onboarding__heading">
      <h1 id="onboarding-step-heading" ref={headingRef} tabIndex={-1}>
        {title}
      </h1>
      <p>{description}</p>
    </div>
  );
  const folderField = (allowCheck: boolean) => (
    <div className="onboarding__section">
      <label htmlFor="companion-folder" className="onboarding__label">
        Home folder
      </label>
      <div className="onboarding__line">
        <span className="onboarding__field">
          <PhosphorIcon name="folder" size={24} />
          <Input
            ref={folderRef}
            id="companion-folder"
            className="onboarding__input onboarding__input--mono"
            value={rootPath}
            readOnly={workspace?.configured}
            disabled={busy}
            onValueChange={changeRootPath}
            spellCheck={false}
          />
        </span>
        {!workspace?.configured && (
          <button
            type="button"
            onClick={() => void browseFolder()}
            disabled={browsing || inspecting || busy}
            className="onboarding__link onboarding__link--action"
          >
            {browsing ? 'Choosing…' : 'Browse'}
          </button>
        )}
        {!workspace?.configured && allowCheck && (
          <button
            type="button"
            onClick={() => void inspectFolder(rootPath.trim())}
            disabled={!rootPath.trim() || inspecting || browsing || busy}
            className="onboarding__link onboarding__link--action"
          >
            {inspecting ? 'Checking…' : 'Check folder'}
          </button>
        )}
      </div>
      <p className="onboarding__hint">
        {workspace?.configured
          ? 'The shared home folder for agents on this server.'
          : 'A folder on the machine running anima. Existing files are kept.'}
      </p>
      {workspace?.configured && (
        <WorkspaceFolderChange
          workspace={workspace}
          disabled={busy}
          onEditingChange={(editing) => {
            setChangingWorkspace(editing);
            onWorkspaceEditingChange?.(editing);
          }}
          onChanged={(state) => {
            setWorkspace(state);
            changeRootPath(state.workspace?.rootPath ?? state.defaultRoot);
            void onWorkspaceChanged?.();
          }}
        />
      )}
      {folderNote && !preview && (
        <p role="status" className="onboarding__hint">
          {folderNote}
        </p>
      )}
    </div>
  );
  const resumeCard = preview ? (
    <ResumeCard
      preview={preview.workspace}
      rootPath={preview.rootPath}
      resuming={resuming}
      resumeError={error}
      onResume={() => void resume()}
      onSetupFresh={() => {
        setPreview(null);
        setFolderNote('Choose another folder to create a new companion.');
        folderRef.current?.focus();
      }}
      onSetupFreshLabel="Choose another folder"
    />
  ) : null;

  let body: ReactNode;
  let footer: ReactNode;
  // Keyed so React never turns a Back button into the submit button in place:
  // a click on Back would then also submit the step it lands on.
  const primary = (label: string, enabled: boolean) => (
    <Button
      key="primary"
      type="submit"
      disabled={!enabled || busy}
      className="onboarding__button onboarding__button--primary"
    >
      {label}
      <PhosphorIcon name="right" />
    </Button>
  );
  const back = (target: Step, label = 'Back') => (
    <Button
      key="back"
      type="button"
      className="onboarding__link"
      disabled={busy || changingWorkspace}
      onClick={() => goTo(target)}
    >
      <PhosphorIcon name="left" />
      {label}
    </Button>
  );

  /** What opens under the chosen way of reaching a model. */
  const sourceDetail = (value: ModelSource): ReactNode => {
    if (value === 'chatgpt') {
      return chatGpt ? (
        <div className="onboarding__section">
          <ChatGptConnection
            compact
            onConnectionChange={refreshProviders}
            onModelScopeChange={(pending) =>
              setModelScope((current) => ({
                revision: current.revision + 1,
                pending,
              }))
            }
          />
          {provider === 'chatgpt' && (
            <ChatGptModelSelect
              id="onboarding-model"
              scopeKey={`onboarding:${modelScope.revision}`}
              connectionPending={modelScope.pending}
              model={model}
              customModel={customModel}
              onModelChange={setModel}
              onCustomModelChange={setCustomModel}
              modelSelectRef={modelSelectRef}
              customModelInputRef={customModelInputRef}
            />
          )}
        </div>
      ) : null;
    }
    return (
      <>
        <div className="onboarding__section">
          <span id="onboarding-provider-label" className="onboarding__mono">
            Provider
          </span>
          <div
            role="radiogroup"
            aria-labelledby="onboarding-provider-label"
            className="onboarding__options onboarding__options--inner"
          >
            {sourceProviders.map((item) => (
              <Option
                key={item.id}
                name="onboarding-provider"
                checked={provider === item.id}
                disabled={!item.configured}
                onChange={() => changeProvider(item.id)}
                title={item.label}
                summary={providerGuidance(item)}
              />
            ))}
          </div>
          {value === 'key' && keyProviders.length > 0 && (
            <>
              <span className="onboarding__mono">
                <PhosphorIcon name="key-small" /> Add API key
              </span>
              <AddKeyForm
                providers={keyProviders}
                buttonLabel="Add API key"
                variant="onboarding"
                warnIfNotPersisted
                onAdded={refreshProviders}
              />
            </>
          )}
        </div>
        {provider && (
          <div className="onboarding__section">
            <label htmlFor="onboarding-model" className="onboarding__mono">
              Model
            </label>
            <select
              ref={modelSelectRef}
              id="onboarding-model"
              className="onboarding__input"
              value={model}
              onChange={(event) => setModel(event.target.value)}
            >
              <option value="" disabled>
                Choose a model
              </option>
              {(MODEL_SUGGESTIONS[provider] ?? []).map((suggestion) => (
                <option key={suggestion} value={suggestion}>
                  {suggestion}
                </option>
              ))}
              <option value="__custom__">Custom model</option>
            </select>
            {model === '__custom__' && (
              <>
                <label
                  htmlFor="onboarding-custom-model"
                  className="onboarding__mono"
                >
                  Custom model
                </label>
                <Input
                  ref={customModelInputRef}
                  id="onboarding-custom-model"
                  className="onboarding__input onboarding__input--mono"
                  value={customModel}
                  onValueChange={setCustomModel}
                  placeholder="Provider model identifier"
                />
              </>
            )}
          </div>
        )}
      </>
    );
  };

  if (motherAgent?.state?.id) {
    body = (
      <MotherOnboarding
        agentId={motherAgent.state.id}
        name={motherAgent.state.name || name.trim()}
        onDone={() => onCreated(motherAgent)}
      />
    );
    footer = null;
  } else if (step === 'welcome') {
    body = (
      <>
        <div className="onboarding__heading onboarding__heading--hero">
          <AnimaWordmark className="onboarding__wordmark" />
          <h1 id="onboarding-step-heading" ref={headingRef} tabIndex={-1}>
            I'm at your command
          </h1>
        </div>
        <PreviousLocalResult />
        {workspaceError && (
          <div role="alert" className="onboarding__section">
            <p className="onboarding__alert">{workspaceError}</p>
            <button
              type="button"
              className="onboarding__link"
              onClick={() => setLoadAttempt((value) => value + 1)}
            >
              Retry workspace
            </button>
          </div>
        )}
      </>
    );
    footer = (
      <>
        <Button
          key="setup"
          type="submit"
          className="onboarding__path"
          disabled={!workspaceReady}
          aria-labelledby="setup-title"
          aria-describedby="setup-hint"
        >
          <PhosphorIcon name="spark" size={24} />
          <span>
            <strong id="setup-title">Set up Anima</strong>
            <small id="setup-hint">
              {workspace?.configured
                ? 'Add an agent to this workspace.'
                : 'Pick a folder and model.'}
            </small>
          </span>
          <PhosphorIcon name="right" />
        </Button>
        {!workspace?.configured && (
          <Button
            key="open"
            type="button"
            className="onboarding__path"
            disabled={!workspaceReady}
            aria-labelledby="open-title"
            aria-describedby="open-hint"
            onClick={() => goTo('existing')}
          >
            <PhosphorIcon name="folder" size={24} />
            <span>
              <strong id="open-title">Open workspace</strong>
              <small id="open-hint">Use your saved settings.</small>
            </span>
            <PhosphorIcon name="right" />
          </Button>
        )}
        {!workspace && !workspaceError && (
          <p role="status" className="onboarding__status" data-tone="pending">
            Loading your workspace…
          </p>
        )}
      </>
    );
  } else if (step === 'existing') {
    body = (
      <>
        {heading(
          'Open an existing workspace',
          'Choose the folder you set up before. Checking it won’t change any files.',
        )}
        {folderField(true)}
        {resumeCard}
      </>
    );
    footer = (
      <>
        {back('welcome')}
        <span />
      </>
    );
  } else if (step === 'model') {
    body = (
      <>
        {heading(
          'Choose a model',
          'Pick what powers your agent’s replies. You can change this in Settings.',
        )}
        {catalogState === 'loading' ||
        (catalogState === 'retrying' && !providers?.length) ? (
          <p role="status" className="onboarding__status" data-tone="pending">
            {catalogState === 'loading'
              ? 'Loading provider catalog…'
              : 'Retrying provider catalog…'}
          </p>
        ) : catalogState === 'error' || catalogState === 'empty' ? (
          <div className="onboarding__section">
            <p role="alert" className="onboarding__alert">
              {catalogState === 'error'
                ? providersError
                : 'No model providers are available yet. Add a provider key on the server, then retry.'}
            </p>
            <button
              type="button"
              className="onboarding__button onboarding__button--secondary"
              onClick={() => void refreshProviders()}
            >
              Retry providers
            </button>
          </div>
        ) : (
          <>
            {/* Keep the choices (and the ChatGPT connection) mounted while the
                catalog refreshes; remounting the connection would refresh again. */}
            {catalogState === 'retrying' && (
              <p
                role="status"
                className="onboarding__status"
                data-tone="pending"
              >
                Refreshing providers…
              </p>
            )}
            <div
              role="radiogroup"
              aria-label="Model source"
              className="onboarding__options"
            >
              {SOURCE_GROUPS.map((group) => {
                const available = group.sources.filter((value) =>
                  sources.has(value),
                );
                if (!available.length) return null;
                return (
                  <div key={group.label} className="onboarding__group">
                    <span className="onboarding__group-label">
                      {group.label}
                    </span>
                    {available.map((value) => (
                      <Option
                        key={value}
                        name="onboarding-model-source"
                        checked={source === value}
                        onChange={() => chooseSource(value)}
                        title={SOURCES[value].title}
                        summary={SOURCES[value].summary}
                        icon={SOURCES[value].icon}
                        detail={source === value ? sourceDetail(value) : null}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
            {provider && selectedProvider && !selectedProvider.configured && (
              <p role="status" className="onboarding__notice">
                {selectedProvider.label} is unavailable right now. Reconnect it,
                or choose another option to continue.
              </p>
            )}
          </>
        )}
      </>
    );
    footer = (
      <>
        {!embedded && back('welcome')}
        {primary('Continue', modelReady)}
      </>
    );
  } else if (step === 'you') {
    body = (
      <>
        {heading(
          'Introductions',
          'Defaults are fine. You can change all of this later.',
        )}
        <div className="onboarding__section">
          <label htmlFor="companion-owner" className="onboarding__label">
            Your name
          </label>
          <Input
            id="companion-owner"
            className="onboarding__input onboarding__input--name"
            value={ownerName}
            maxLength={80}
            autoComplete="given-name"
            placeholder="What anima should call you"
            onValueChange={setOwnerName}
          />
        </div>
        <div className="onboarding__section">
          <div className="onboarding__label-row">
            <span className="onboarding__label">Your agent</span>
          </div>
          <div className="onboarding__row onboarding__row--agent">
            <span className="onboarding__avatar">
              {avatar ? <img src={avatar.url} alt="" /> : pixelOrb}
            </span>
            <div className="onboarding__line">
              <Input
                id="companion-name"
                aria-label="Agent name"
                className="onboarding__input"
                value={name}
                maxLength={80}
                onValueChange={setName}
                required
              />
              <label className="onboarding__link onboarding__link--action">
                {avatar ? 'Change image' : 'Upload an image'}
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (!file) return;
                    setAvatar({ file, url: URL.createObjectURL(file) });
                  }}
                />
              </label>
              {avatar && (
                <button
                  type="button"
                  className="onboarding__link onboarding__link--action"
                  onClick={() => setAvatar(null)}
                >
                  Use the orb
                </button>
              )}
            </div>
          </div>
          {avatar && (
            <p className="onboarding__hint onboarding__hint--avatar">
              {avatar.file.name}
            </p>
          )}
        </div>
        <div className="onboarding__section">
          <span id="onboarding-personality-label" className="onboarding__label">
            {memoryProvider === 'mother'
              ? 'Offline personality'
              : 'Personality'}
          </span>
          <SegmentedControl
            aria-labelledby="onboarding-personality-label"
            className="onboarding__tabs"
            value={personality}
            onValueChange={(value) => {
              if (
                value === 'quiet' ||
                value === 'balanced' ||
                value === 'driven'
              ) {
                setPersonality(value);
                setPersonalityOpen(true);
              }
            }}
          >
            {(Object.keys(PERSONALITIES) as Personality[]).map((value) => (
              <SegmentedControlItem
                key={value}
                value={value}
                aria-description={PERSONALITIES[value].summary}
              >
                {PERSONALITIES[value].label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          <p className="onboarding__summary">
            {PERSONALITIES[personality].summary}
          </p>
          {personalityOpen && (
            <div className="onboarding__detail onboarding__detail--flush">
              <dl className="ob-traits">
                {PERSONALITIES[personality].traits.map(([label, text]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{text}</dd>
                  </div>
                ))}
              </dl>
              <span className="onboarding__mono">Sample · you say</span>
              <p className="ob-bubble">The deploy failed again.</p>
              <span className="onboarding__mono">It answers</span>
              <p className="ob-bubble ob-bubble--reply">
                {PERSONALITIES[personality].reply}
              </p>
              {personality === 'driven' && (
                <p className="onboarding__hint">
                  Your permissions apply to every personality.
                </p>
              )}
            </div>
          )}
        </div>
        <div className="onboarding__section">
          <span id="onboarding-memory-label" className="onboarding__label">
            Memory and context
          </span>
          <SegmentedControl
            aria-labelledby="onboarding-memory-label"
            className="onboarding__tabs"
            value={memoryProvider}
            onValueChange={(value) => {
              if (value === 'local' || value === 'mother')
                setMemoryProvider(value);
            }}
          >
            <SegmentedControlItem
              value="local"
              aria-description={MEMORY_SUMMARY.local}
            >
              This companion
            </SegmentedControlItem>
            <SegmentedControlItem
              value="mother"
              aria-description={MEMORY_SUMMARY.mother}
            >
              M.O.T.H.E.R
            </SegmentedControlItem>
          </SegmentedControl>
          <p className="onboarding__summary">
            {MEMORY_SUMMARY[memoryProvider]}
          </p>
          {memoryProvider === 'mother' && (
            <p className="onboarding__hint">
              After creating this companion, we’ll guide you through pairing it
              in M.O.T.H.E.R. Choose its offline personality above; other agents
              keep their own memory.
            </p>
          )}
        </div>
      </>
    );
    footer = (
      <>
        {back('model')}
        {primary('Continue', youReady)}
      </>
    );
  } else if (step === 'access') {
    body = (
      <>
        {heading(
          'Where anima works',
          'Choose a home folder and permissions for this agent.',
        )}
        {folderField(false)}
        {resumeCard ?? (
          <>
            <div className="onboarding__section">
              <span id="onboarding-access-label" className="onboarding__label">
                Permission mode
              </span>
              <div
                role="radiogroup"
                aria-labelledby="onboarding-access-label"
                className="onboarding__options"
              >
                {PERMISSION_MODES.map(({ value, label, summary }) => (
                  <Option
                    key={value}
                    name="onboarding-access"
                    checked={permissionMode === value}
                    onChange={() => setPermissionMode(value)}
                    title={
                      <>
                        {label}
                        {value === DEFAULT_PERMISSION_MODE && (
                          <span className="onboarding__tag">Recommended</span>
                        )}
                      </>
                    }
                    summary={summary}
                    icon={<PhosphorIcon name={PERMISSION_ICONS[value]} />}
                  />
                ))}
              </div>
            </div>
            {permissionMode === 'full_access' && (
              <p className="onboarding__notice">
                Programs can read and change files outside the home folder.
                Choose this only for an agent you trust.
              </p>
            )}
            {permissionMode === 'custom' && (
              <div className="onboarding__section">
                <CustomCommandNotice
                  tools={customTools}
                  policy={customPolicy}
                />
                <span className="onboarding__label">When to ask</span>
                <CustomApprovalRules
                  policy={customPolicy}
                  onChange={(klass, action) =>
                    setCustomPolicy((current) => ({
                      ...current,
                      [klass]: action,
                    }))
                  }
                />
                <span className="onboarding__label">Tools</span>
                <CustomToolGrants
                  tools={customTools}
                  onChange={setCustomTools}
                />
              </div>
            )}
          </>
        )}
      </>
    );
    footer = (
      <>
        {back('you')}
        {primary(
          inspecting ? 'Checking…' : 'Continue',
          accessReady && !preview,
        )}
      </>
    );
  } else {
    body = (
      <>
        {heading('Give it a voice.', "Or don't. Typing works just as well.")}
        <VoiceCheck
          voiceURI={voiceURI}
          onVoiceChange={setVoiceURI}
          sample={`Hi${ownerName.trim() ? ` ${ownerName.trim()}` : ''}. This is how I'll sound.`}
          onSpeakingChange={setSpeakingVoice}
        />
        <MicCheck />
      </>
    );
    footer = (
      <>
        <button
          type="button"
          className="onboarding__link"
          disabled={!ready || busy}
          onClick={() => void submit(false)}
        >
          Skip, I'll type
        </button>
        {primary(creating ? 'Setting things up…' : 'Finish', ready)}
      </>
    );
  }

  return (
    <main
      className={`onboarding ${embedded ? 'onboarding--embedded' : 'ph-dark'}`}
      data-step={step}
    >
      {!embedded && step !== 'welcome' && (
        <AnimaWordmark className="onboarding__wordmark" />
      )}
      <div className="onboarding__dock">
        <section className="onboarding__panel">
          <header>
            {retryConnection && (
              <div className="onboarding__section">
                <p role="alert" className="onboarding__alert">
                  Anima is offline. Start it to continue setup. Your choices are
                  still here.
                </p>
                <button
                  type="button"
                  className="onboarding__link"
                  onClick={() => void retryConnection()}
                >
                  Retry connection
                </button>
              </div>
            )}
            {flowIndex >= 0 && (
              <>
                <p className="onboarding__step">
                  Step {flowIndex + 1} of {FLOW.length}
                </p>
                <ol
                  className="onboarding__progress"
                  aria-label="Setup progress"
                >
                  {FLOW.map((item, index) => (
                    <li
                      key={item}
                      data-state={
                        index < flowIndex
                          ? 'complete'
                          : index === flowIndex
                            ? 'current'
                            : 'upcoming'
                      }
                      aria-current={index === flowIndex ? 'step' : undefined}
                    >
                      <span className="sr-only">{item}</span>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </header>
          <form
            className="onboarding__form"
            aria-labelledby="onboarding-step-heading"
            onSubmit={(event) => {
              event.preventDefault();
              void next();
            }}
          >
            <fieldset disabled={creating} className="onboarding__body">
              {body}
            </fieldset>
            {/* Outside the scrolling body, so it is never under the footer. */}
            {error && !preview && (
              <p
                role="alert"
                className="onboarding__alert onboarding__alert--slot"
              >
                {error}
              </p>
            )}
            <div className="onboarding__footer">{footer}</div>
          </form>
        </section>
      </div>
      {!embedded && (
        <OnboardingScene
          step={motherAgent ? 'memory' : step}
          modelLabel={resolvedModel}
          sourceLabel={selectedProvider?.label ?? ''}
          rootPath={rootPath}
        >
          {step === 'you' && (
            <div className="ob-preview">
              <span className="onboarding__kicker">Preview</span>
              <div className="ob-preview__message">
                <span className="onboarding__avatar">
                  {avatar ? <img src={avatar.url} alt="" /> : pixelOrb}
                </span>
                <div>
                  <strong>{name.trim() || 'Anima'}</strong>
                  <p>{greeting(ownerName.trim(), personality)}</p>
                </div>
              </div>
            </div>
          )}
          {step === 'voice' && speakingVoice && (
            <div className="ob-playing">
              <div className="ob-playing__row">
                <span>Speaking · {speakingVoice}</span>
              </div>
              <span className="ob-wave" aria-hidden="true">
                {Array.from({ length: 70 }, (_, index) => (
                  <i
                    key={index}
                    style={
                      {
                        '--i': index,
                        '--h': 4 + ((index * 37) % 17),
                      } as CSSProperties
                    }
                  />
                ))}
              </span>
              <p>
                “Hi{ownerName.trim() ? ` ${ownerName.trim()}` : ''}. This is how
                I'll sound.”
              </p>
            </div>
          )}
        </OnboardingScene>
      )}
    </main>
  );
}
