import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import {
  DaemonHttpError,
  type ProviderTestReason,
  type WorkspaceImportAccess,
} from '@animaos/sdk';
import {
  daemon,
  type DaemonProvider,
  type DaemonSnapshot,
  type DaemonWorkspaceState,
  type WorkspaceInspectFound,
} from '../../lib/daemon-api';
import {
  DEFAULT_CUSTOM_POLICY,
  DEFAULT_PERMISSION_MODE,
  newCustomTools,
} from '../../lib/agent-access';
import { companionPersonality } from '../../lib/companion-personality';
import { useResetOnChange } from '../../hooks/useResetOnChange';
import { AnimaWordmark } from '../AnimaWordmark';
import { PhosphorIcon, type PhosphorIconName } from '../PhosphorIcon';
import { PreviousLocalResult } from '../PreviousLocalResult';
import { ModelFields } from './ModelFields';
import { Note } from './Note';
import { OnboardingScene, type SceneStep as Step } from './OnboardingScene';
import { PermissionsField, type Permissions } from './PermissionsField';
import { ResumeCard } from './ResumeCard';
import { WorkspaceFolderChange } from './WorkspaceFolderChange';
import { errorText, shortLabel, useModelChoice } from './useModelChoice';
import './companion-onboarding.css';

export interface CompanionSetupProps {
  embedded?: boolean;
  archivedAgents?: ReactNode;
  onWorkspaceEditingChange?(editing: boolean): void;
  onWorkspaceChanged?(): void | Promise<void>;
  providers: DaemonProvider[] | null;
  providersError: string | null;
  retryProviders(): void | Promise<void>;
  retryConnection?(): Promise<void>;
  onCreated(snapshot: DaemonSnapshot): void;
}

const FLOW = [
  { step: 'folder', label: 'Folder and permissions' },
  { step: 'model', label: 'Model' },
] as const;

const SOURCE_NOTES = {
  local: 'Uses your local server.',
  chatgpt: 'Uses your ChatGPT plan.',
  key: 'Uses your provider key.',
} as const;

export function CompanionSetup({
  embedded = false,
  archivedAgents,
  onWorkspaceEditingChange,
  onWorkspaceChanged,
  providers,
  providersError,
  retryProviders,
  retryConnection,
  onCreated,
}: CompanionSetupProps) {
  const [step, setStep] = useState<Step>(embedded ? 'folder' : 'welcome');
  // The first agent is Anima. One added later needs a name of its own.
  const [name, setName] = useState(embedded ? '' : 'Anima');
  const [permissions, setPermissions] = useState<Permissions>(() => ({
    mode: DEFAULT_PERMISSION_MODE,
    tools: newCustomTools(),
    policy: DEFAULT_CUSTOM_POLICY,
  }));
  const [workspace, setWorkspace] = useState<DaemonWorkspaceState | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [rootPath, setRootPath] = useState('');
  const rootPathRef = useRef('');
  const [changingWorkspace, setChangingWorkspace] = useState(false);
  const [preview, setPreview] = useState<{
    rootPath: string;
    workspace: WorkspaceInspectFound;
  } | null>(null);
  /** The saved workspace appeared while this one was being created. */
  const [appeared, setAppeared] = useState(false);
  const [importAccess, setImportAccess] =
    useState<WorkspaceImportAccess>('ask');
  const [folderEmpty, setFolderEmpty] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [resuming, setResuming] = useState(false);
  const folderRequest = useRef(0);
  const choice = useModelChoice(providers, step === 'model');
  const [phase, setPhase] = useState<'idle' | 'testing' | 'creating'>('idle');
  const [replied, setReplied] = useState<string | null>(null);
  const [testFailure, setTestFailure] = useState<{
    identity: string;
    message: string;
    reason?: ProviderTestReason;
  } | null>(null);
  const attempt = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const mounted = useRef(false);
  const submitting = useRef(false);
  const created = useRef(false);
  const retryingRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const wasTesting = useRef(false);

  useEffect(
    () => () => onWorkspaceEditingChange?.(false),
    [onWorkspaceEditingChange],
  );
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
  // The pressed button is disabled during a test, so focus moves to Cancel and
  // comes back. Declared before the heading effect: a new step's heading wins.
  useEffect(() => {
    if (phase === 'testing') cancelRef.current?.focus();
    else if (phase === 'idle' && wasTesting.current)
      primaryRef.current?.focus();
    wasTesting.current = phase !== 'idle';
  }, [phase]);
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
  const changeRootPath = (path: string) => {
    folderRequest.current += 1;
    setInspecting(false);
    rootPathRef.current = path;
    setRootPath(path);
    setPermissions((current) =>
      current.confirmUnrestricted
        ? { ...current, confirmUnrestricted: false }
        : current,
    );
    setPreview(null);
    setAppeared(false);
    setFolderEmpty(false);
    setError(null);
  };
  const inspectFolder = async (path: string) => {
    const request = ++folderRequest.current;
    setInspecting(true);
    setFolderEmpty(false);
    setError(null);
    try {
      const result = await daemon.inspectWorkspace(path);
      if (
        !mounted.current ||
        request !== folderRequest.current ||
        rootPathRef.current.trim() !== path
      )
        return null;
      if (result.found) {
        setImportAccess('ask');
        setPreview({ rootPath: path, workspace: result });
      } else setFolderEmpty(true);
      return result;
    } catch (caught) {
      if (mounted.current && request === folderRequest.current)
        setError(errorText(caught));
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
      const result = await daemon.resumeWorkspace(preview.rootPath, {
        access: importAccess,
        reviewRevision: preview.workspace.reviewRevision,
      });
      const skipped = new Set(
        result.skipped?.map((name) => name.trim().toLowerCase()),
      );
      const firstNew = result.agents.find(
        ({ state }) =>
          !skipped.size || !skipped.has(state.name.trim().toLowerCase()),
      );
      if (!firstNew) {
        throw new Error(
          'No new agent was returned. Check the local agent list.',
        );
      }
      if (mounted.current) onCreated(firstNew);
    } catch (caught) {
      if (!mounted.current) return;
      if (caught instanceof DaemonHttpError && caught.status === 409) {
        setPreview(null);
        setImportAccess('ask');
        setStep('existing');
      }
      setError(errorText(caught));
    } finally {
      if (mounted.current) setResuming(false);
    }
  };

  const configured = !!workspace?.configured;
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
  const folderReady =
    workspaceReady &&
    !!name.trim() &&
    !!rootPath.trim() &&
    (permissions.mode !== 'unrestricted' ||
      !!permissions.confirmUnrestricted) &&
    !browsing &&
    !inspecting &&
    !changingWorkspace;
  const modelReady = catalogState === 'ready' && choice.ready;
  const ready = !retryConnection && folderReady && modelReady;
  const busy = phase !== 'idle' || resuming;
  const failure =
    testFailure?.identity === choice.identity ? testFailure : null;

  // The message takes room from the form, so a short window could hide the
  // model it is about.
  useEffect(() => {
    if (testFailure)
      document
        .getElementById('onboarding-model')
        ?.scrollIntoView?.({ block: 'nearest' });
  }, [testFailure]);

  const goTo = (next: Step) => {
    setError(null);
    setStep(next);
  };
  const cancelTest = () => {
    // The daemon may still finish the request; its answer is ignored.
    attempt.current += 1;
    submitting.current = false;
    setPhase('idle');
  };
  const submit = async () => {
    if (!ready || preview || submitting.current || created.current) return;
    submitting.current = true;
    const id = ++attempt.current;
    const stopped = () => !mounted.current || id !== attempt.current;
    const { source, provider, model, identity } = choice;
    const selectedRoot = rootPath.trim();
    if (source === 'local') choice.setLocalModel({ provider, model });
    setError(null);
    setTestFailure(null);
    try {
      if (replied !== identity) {
        setPhase('testing');
        const result = await daemon
          .testProvider(provider, model)
          .catch((caught) => ({
            ok: false as const,
            reason: undefined,
            message: `I couldn’t test this model. ${errorText(caught)}`,
          }));
        if (stopped()) return;
        if (!result.ok) {
          const { message, reason } = result;
          setTestFailure({ identity, message, reason });
          return;
        }
        setReplied(identity);
      }
      setPhase('creating');
      if (!configured) {
        const inspected = await inspectFolder(selectedRoot);
        if (stopped()) return;
        if (inspected?.found) {
          setAppeared(true);
          setStep('folder');
        }
        if (!inspected || inspected.found) return;
      }
      const config = {
        name: name.trim(),
        provider,
        model,
        system: companionPersonality({
          name,
          mission: workspace?.workspace?.mission,
        }),
        permissionMode: permissions.mode,
        ...(permissions.mode === 'unrestricted' && {
          confirmUnrestricted: true,
        }),
        ...(permissions.mode === 'custom' && {
          tools: permissions.tools,
          permissionPolicy: permissions.policy,
        }),
      };
      const result = configured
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
      created.current = true;
      if (mounted.current) onCreated(result.agent);
    } catch (caught) {
      if (!stopped())
        setError(
          `I couldn’t create this ${configured ? 'agent' : 'workspace'}. ${errorText(caught)}`,
        );
    } finally {
      if (!stopped()) {
        submitting.current = false;
        setPhase('idle');
      }
    }
  };
  const next = async () => {
    if (preview) return;
    if (step === 'welcome' && workspaceReady) goTo('folder');
    else if (step === 'folder' && folderReady) {
      if (configured) {
        goTo('model');
        return;
      }
      const inspected = await inspectFolder(rootPath.trim());
      if (inspected && !inspected.found) goTo('model');
    } else if (step === 'existing' && rootPath.trim() && !inspecting)
      await inspectFolder(rootPath.trim());
    else if (step === 'model') await submit();
  };

  const providerLabel = (id: string) =>
    shortLabel(providers?.find((item) => item.id === id)?.label ?? id);
  const heading = (title: string, description?: string) => (
    <div className="onboarding__heading">
      <h1 id="onboarding-step-heading" ref={headingRef} tabIndex={-1}>
        {title}
      </h1>
      {description && <p>{description}</p>}
    </div>
  );
  const workspaceProblem = workspaceError && (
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
  );
  const folderField = (
    <div className="onboarding__section">
      <label htmlFor="companion-folder" className="onboarding__label">
        Workspace folder
      </label>
      <div className="onboarding__line">
        <span className="onboarding__field">
          <PhosphorIcon name="folder" size={24} />
          <Input
            id="companion-folder"
            className="onboarding__input onboarding__input--mono"
            value={rootPath}
            readOnly={configured}
            disabled={busy}
            onValueChange={changeRootPath}
            spellCheck={false}
          />
        </span>
        {!configured && (
          <button
            type="button"
            onClick={() => void browseFolder()}
            disabled={browsing || inspecting || busy}
            className="onboarding__link onboarding__link--action"
          >
            {browsing ? 'Choosing…' : 'Browse'}
          </button>
        )}
        {!configured && step === 'existing' && !preview && (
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
      {configured && (
        <>
          <p className="onboarding__hint">
            All agents on this server share this folder.
          </p>
          <WorkspaceFolderChange
            workspace={workspace!}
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
        </>
      )}
    </div>
  );

  // Keyed so React never turns a Back button into the submit button in place:
  // a click on Back would then also submit the step it lands on.
  const primary = (
    label: string,
    enabled: boolean,
    {
      icon = 'right' as PhosphorIconName,
      onPress = undefined as (() => void) | undefined,
    } = {},
  ) => (
    <Button
      key={onPress ? label : 'primary'}
      ref={primaryRef}
      type={onPress ? 'button' : 'submit'}
      disabled={!enabled || busy}
      onClick={onPress}
      className="onboarding__button onboarding__button--primary"
    >
      {label}
      <PhosphorIcon name={icon} />
    </Button>
  );
  const back = (target: Step) => (
    <Button
      key="back"
      type="button"
      className="onboarding__link"
      disabled={busy || changingWorkspace}
      onClick={() => goTo(target)}
    >
      <PhosphorIcon name="left" />
      Back
    </Button>
  );
  const resumeButton = primary(
    resuming ? 'Opening…' : 'Resume workspace',
    !!preview?.workspace.agents.some((agent) => !agent.alreadyLocal),
    { onPress: () => void resume() },
  );

  let body: ReactNode;
  let footer: ReactNode;
  if (step === 'welcome') {
    body = (
      <>
        <div className="onboarding__heading onboarding__heading--hero">
          <AnimaWordmark className="onboarding__wordmark" />
          <h1 id="onboarding-step-heading" ref={headingRef} tabIndex={-1}>
            I'm at your command
          </h1>
        </div>
        {archivedAgents}
        <PreviousLocalResult />
        {workspaceProblem}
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
              {configured
                ? 'Add an agent to this workspace.'
                : 'Pick a folder and model.'}
            </small>
          </span>
          <PhosphorIcon name="right" />
        </Button>
        {!configured && (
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
              <small id="open-hint">
                Review the folder and choose local permissions.
              </small>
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
          'Open a workspace',
          preview
            ? undefined
            : 'Choose the folder you used with Anima. I’ll check for a saved workspace.',
        )}
        {folderField}
        {preview ? (
          <ResumeCard
            preview={preview.workspace}
            providers={providers}
            providerLabel={providerLabel}
            access={importAccess}
            onAccessChange={setImportAccess}
            note="I’ll open the saved setup and show any chats on this device."
          />
        ) : (
          <div role="status">
            {folderEmpty && (
              <Note icon="folder">
                No Anima workspace here. Choose another folder or set up a new
                one here.
              </Note>
            )}
          </div>
        )}
      </>
    );
    footer = (
      <>
        {back('welcome')}
        {preview
          ? resumeButton
          : folderEmpty &&
            primary('Set up here', true, { onPress: () => goTo('folder') })}
      </>
    );
  } else if (step === 'folder') {
    body = (
      <>
        {preview
          ? appeared
            ? heading(
                'This folder changed',
                'A workspace appeared here during setup. Nothing was overwritten.',
              )
            : heading(
                'Already set up',
                'Resume this workspace or choose a different folder.',
              )
          : heading(embedded ? 'Name your agent' : 'Where should I work?')}
        {workspaceProblem}
        {embedded && !preview && (
          <div className="onboarding__section">
            <label htmlFor="companion-name" className="onboarding__label">
              Agent name
            </label>
            <Input
              id="companion-name"
              className="onboarding__input"
              value={name}
              maxLength={80}
              onValueChange={setName}
              autoComplete="off"
              required
            />
          </div>
        )}
        {folderField}
        {preview ? (
          <ResumeCard
            preview={preview.workspace}
            providers={providers}
            providerLabel={providerLabel}
            access={importAccess}
            onAccessChange={setImportAccess}
            note="I’ll use the saved setup. No new workspace will be created."
          />
        ) : (
          <PermissionsField value={permissions} onChange={setPermissions} />
        )}
      </>
    );
    footer = (
      <>
        {!embedded && back('welcome')}
        {preview
          ? resumeButton
          : primary(inspecting ? 'Checking…' : 'Choose model', folderReady)}
      </>
    );
  } else {
    body = (
      <>
        <div className="onboarding__heading">
          <h1 id="onboarding-step-heading" ref={headingRef} tabIndex={-1}>
            Choose a model
          </h1>
          <div className="onboarding__destination">
            <PhosphorIcon name="folder" />
            {rootPath}
          </div>
        </div>
        {catalogState === 'loading' ||
        (catalogState === 'retrying' && !providers?.length) ? (
          <p role="status" className="onboarding__status" data-tone="pending">
            Loading model providers…
          </p>
        ) : catalogState === 'error' || catalogState === 'empty' ? (
          <div className="onboarding__section">
            <p role="alert" className="onboarding__alert">
              {catalogState === 'error'
                ? providersError
                : 'No model providers are available yet.'}
            </p>
            <button
              type="button"
              className="onboarding__button"
              onClick={() => void refreshProviders()}
            >
              Retry providers
            </button>
          </div>
        ) : (
          // Stays mounted while the catalog refreshes: remounting the ChatGPT
          // connection would refresh it again.
          <ModelFields
            choice={choice}
            replied={replied === choice.identity}
            keyRejected={choice.source === 'key' && failure?.reason === 'auth'}
            onProvidersChanged={refreshProviders}
          />
        )}
      </>
    );
    footer = (
      <>
        {phase === 'testing' ? (
          <Button
            key="cancel"
            ref={cancelRef}
            type="button"
            className="onboarding__link"
            onClick={cancelTest}
          >
            Cancel
          </Button>
        ) : (
          back('folder')
        )}
        {primary(
          phase === 'testing'
            ? 'Checking…'
            : phase === 'creating'
              ? 'Creating…'
              : failure || error
                ? 'Try again'
                : configured
                  ? 'Create agent'
                  : 'Create workspace',
          ready,
          { icon: failure || error ? 'again' : 'right' },
        )}
      </>
    );
  }

  const flowIndex = preview ? -1 : FLOW.findIndex((item) => item.step === step);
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
                <ol
                  className="onboarding__progress"
                  aria-label="Setup progress"
                >
                  {FLOW.map((item, index) => (
                    <li
                      key={item.step}
                      data-state={
                        index < flowIndex
                          ? 'complete'
                          : index === flowIndex
                            ? 'current'
                            : 'upcoming'
                      }
                      aria-current={index === flowIndex ? 'step' : undefined}
                    >
                      <span className="sr-only">{item.label}</span>
                    </li>
                  ))}
                </ol>
                <p className="onboarding__step">
                  Step {flowIndex + 1} of {FLOW.length}
                </p>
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
            <fieldset disabled={phase !== 'idle'} className="onboarding__body">
              {body}
            </fieldset>
            {/* Outside the scrolling body, right under the choice it is about,
                so it is always in view. */}
            <div className="onboarding__slot">
              <p
                role="status"
                className={
                  phase === 'testing' ? 'onboarding__checking' : 'sr-only'
                }
              >
                {phase === 'testing' ? (
                  <>
                    <i aria-hidden="true" />
                    <span>
                      Asking {choice.model} to reply…
                      {choice.source === 'local' &&
                        ' A local model can take a minute to start.'}
                    </span>
                  </>
                ) : phase === 'creating' ? (
                  'Creating…'
                ) : null}
              </p>
              {(error || (step === 'model' && failure)) && (
                <Note tone="error">{error ?? failure?.message}</Note>
              )}
            </div>
            <div className="onboarding__footer">{footer}</div>
          </form>
        </section>
      </div>
      {!embedded && (
        <OnboardingScene
          step={step === 'folder' && preview ? 'existing' : step}
          modelLabel={choice.model}
          sourceLabel={choice.providerLabel}
          sourceNote={choice.source ? SOURCE_NOTES[choice.source] : ''}
          rootPath={rootPath}
        />
      )}
    </main>
  );
}
