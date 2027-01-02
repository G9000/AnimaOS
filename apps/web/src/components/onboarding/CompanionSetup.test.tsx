import {
  act,
  fireEvent,
  getConfig,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import {
  ChatGptClient,
  DaemonHttpError,
  type ChatGptModelsSnapshot,
} from '@animaos/sdk';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import {
  DEFAULT_APPROVAL_POLICY,
  type ProviderTestResult,
  type ModelCatalog,
} from '@animaos/sdk';
import {
  personalitySection,
  updatePersonalitySection,
} from '../../lib/personality-document';
import {
  daemon,
  MODEL_SUGGESTIONS,
  type DaemonProvider,
} from '../../lib/daemon-api';
import { CompanionSetup } from './CompanionSetup';

const providers: DaemonProvider[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    configured: true,
    requiresKey: true,
    apiKeyEnvs: ['OPENAI_API_KEY'],
  },
];
const servers = (running: boolean) => [
  {
    id: 'ollama',
    label: 'Ollama (local)',
    running,
    models: running ? ['qwen3:8b', 'gemma3:4b'] : [],
  },
  { id: 'vllm', label: 'vLLM (local)', running: false, models: [] },
];
const freshWorkspace = {
  configured: false,
  workspace: null,
  defaultRoot: '/data/workspace',
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});
let setAutonomy: MockInstance<typeof daemon.setAutonomy>;
let testProvider: MockInstance<typeof daemon.testProvider>;
let localProviders: MockInstance<typeof daemon.localProviders>;
beforeEach(() => {
  vi.spyOn(daemon.providerCatalog, 'list').mockResolvedValue({ providers: [] });
  vi.spyOn(daemon, 'inspectWorkspace').mockResolvedValue({ found: false });
  testProvider = vi
    .spyOn(daemon, 'testProvider')
    .mockResolvedValue({ ok: true, latencyMs: 5 });
  localProviders = vi
    .spyOn(daemon, 'localProviders')
    .mockResolvedValue({ servers: servers(true) });
  setAutonomy = vi
    .spyOn(daemon, 'setAutonomy')
    .mockImplementation(async (_id, patch) => ({
      mode: patch.mode ?? 'free',
      smartCheck: false,
      denyPatterns: [],
      policy: DEFAULT_APPROVAL_POLICY,
    }));
});

function renderSetup(
  overrides: Partial<Parameters<typeof CompanionSetup>[0]> = {},
) {
  return render(
    <CompanionSetup
      providers={providers}
      providersError={null}
      retryProviders={vi.fn()}
      onCreated={vi.fn()}
      {...overrides}
    />,
  );
}

const button = (name: string) => screen.getByRole('button', { name });

async function start(user: UserEvent) {
  await waitFor(() => expect(button('Set up Anima')).toBeEnabled());
  await user.click(button('Set up Anima'));
}

async function toModel(user: UserEvent) {
  await start(user);
  await user.click(button('Choose model'));
  expect(
    await screen.findByRole('heading', { name: 'Choose a model' }),
  ).toBeVisible();
}

const openPermissions = (user: UserEvent) =>
  user.click(screen.getByRole('button', { name: /^Permissions/ }));

async function openExisting(user: UserEvent) {
  await waitFor(() => expect(button('Open workspace')).toBeEnabled());
  await user.click(button('Open workspace'));
}

describe('CompanionSetup', () => {
  const savedWorkspace = {
    configured: true,
    workspace: {
      rootPath: '/saved',
      companyName: 'Saved',
      mission: 'Keep me',
      values: ['Care'],
      hasAvatar: false,
    },
    defaultRoot: '/data/workspace',
  };

  it('names a new agent in the panel without repeating the welcome page', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(savedWorkspace);
    const bootstrap = vi.spyOn(daemon, 'bootstrapWorkspace');
    const create = vi
      .spyOn(daemon, 'createAgent')
      .mockResolvedValue({ agent: { state: { id: 'new' } } } as never);
    renderSetup({ embedded: true });
    const user = userEvent.setup();
    expect(
      screen.getByRole('heading', { name: 'Name your agent' }),
    ).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Set up Anima' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    const name = screen.getByRole('textbox', { name: 'Agent name' });
    expect(name).toHaveValue('');
    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Workspace folder' }),
      ).toHaveValue('/saved'),
    );
    expect(button('Choose model')).toBeDisabled();
    await user.type(name, 'Scout');
    await openPermissions(user);
    await user.click(screen.getByRole('radio', { name: /^Full access/ }));
    await user.click(button('Choose model'));
    await user.click(button('Back'));
    expect(screen.getByRole('textbox', { name: 'Agent name' })).toHaveValue(
      'Scout',
    );
    await user.click(button('Choose model'));
    await user.click(button('Create agent'));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(testProvider).toHaveBeenCalledOnce();
    expect(bootstrap).not.toHaveBeenCalled();
    const agent = create.mock.calls[0][0];
    expect(agent.name).toBe('Scout');
    expect(agent.system).toContain('You are Scout,');
    expect(agent.permissionMode).toBe('full_access');
    expect(agent).not.toHaveProperty('tools');
    expect(agent).not.toHaveProperty('permissionPolicy');
    expect(setAutonomy).not.toHaveBeenCalled();
  });

  it('changes the shared folder explicitly while preserving workspace metadata', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(savedWorkspace);
    const validate = vi.spyOn(daemon, 'validateWorkspace').mockResolvedValue({
      ...savedWorkspace,
      workspace: { ...savedWorkspace.workspace, rootPath: '/new' },
    });
    const save = vi.spyOn(daemon, 'putWorkspace').mockResolvedValue({
      ...savedWorkspace,
      workspace: { ...savedWorkspace.workspace, rootPath: '/new' },
    });
    const create = vi.spyOn(daemon, 'createAgent');
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Change folder'));
    const input = screen.getByRole('textbox', { name: 'New workspace folder' });
    await user.clear(input);
    await user.type(input, '/new');
    expect(button('Choose model')).toBeDisabled();
    expect(button('Back')).toBeDisabled();
    await user.click(button('Check folder'));
    expect(save).not.toHaveBeenCalled();
    vi.mocked(daemon.getWorkspace)
      .mockResolvedValueOnce(savedWorkspace)
      .mockResolvedValue({
        ...savedWorkspace,
        workspace: { ...savedWorkspace.workspace, rootPath: '/new' },
      });
    await user.click(button('Use this folder'));
    expect(
      await screen.findByRole('textbox', { name: 'Workspace folder' }),
    ).toHaveValue('/new');
    expect(save).toHaveBeenCalledExactlyOnceWith({
      rootPath: '/new',
      companyName: 'Saved',
      mission: 'Keep me',
      values: ['Care'],
    });
    expect(validate).toHaveBeenCalledOnce();
    expect(button('Choose model')).toBeEnabled();
    expect(create).not.toHaveBeenCalled();
  });

  it('cancels a folder change without saving or creating an agent', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(savedWorkspace);
    const save = vi.spyOn(daemon, 'putWorkspace');
    const lock = vi.fn();
    renderSetup({ onWorkspaceEditingChange: lock });
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Change folder'));
    expect(lock).toHaveBeenLastCalledWith(true);
    await user.click(button('Cancel folder change'));
    expect(
      screen.getByRole('textbox', { name: 'Workspace folder' }),
    ).toHaveValue('/saved');
    expect(save).not.toHaveBeenCalled();
    expect(button('Choose model')).toBeEnabled();
    expect(lock).toHaveBeenLastCalledWith(false);
  });

  it('requires a new check after editing a reviewed folder', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(savedWorkspace);
    vi.spyOn(daemon, 'validateWorkspace').mockResolvedValue(savedWorkspace);
    const save = vi.spyOn(daemon, 'putWorkspace');
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Change folder'));
    await user.click(button('Check folder'));
    expect(button('Use this folder')).toBeEnabled();
    await user.type(
      screen.getByRole('textbox', { name: 'New workspace folder' }),
      '/different',
    );
    expect(button('Check folder')).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: 'Use this folder' }),
    ).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it('does not overwrite a workspace switched elsewhere during review', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(savedWorkspace);
    vi.spyOn(daemon, 'validateWorkspace').mockResolvedValue(savedWorkspace);
    const save = vi.spyOn(daemon, 'putWorkspace');
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Change folder'));
    await user.click(button('Check folder'));
    vi.mocked(daemon.getWorkspace).mockResolvedValue({
      ...savedWorkspace,
      workspace: { ...savedWorkspace.workspace, rootPath: '/elsewhere' },
    });
    await user.click(button('Use this folder'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'workspace changed elsewhere',
    );
    expect(
      screen.getByRole('textbox', { name: 'Workspace folder' }),
    ).toHaveValue('/elsewhere');
    expect(save).not.toHaveBeenCalled();
  });

  it('reconciles an uncertain folder save without replaying it', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(savedWorkspace);
    vi.spyOn(daemon, 'validateWorkspace').mockResolvedValue({
      ...savedWorkspace,
      workspace: { ...savedWorkspace.workspace, rootPath: '/new' },
    });
    const save = vi
      .spyOn(daemon, 'putWorkspace')
      .mockRejectedValue(new Error('Connection lost'));
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Change folder'));
    const input = screen.getByRole('textbox', { name: 'New workspace folder' });
    await user.clear(input);
    await user.type(input, '/new');
    await user.click(button('Check folder'));
    await user.click(button('Use this folder'));
    expect(
      await screen.findByRole('button', { name: 'Check saved folder' }),
    ).toBeVisible();
    expect(button('Choose model')).toBeDisabled();
    await user.click(button('Check saved folder'));
    expect(button('Check saved folder')).toBeVisible();
    expect(button('Choose model')).toBeDisabled();
    expect(save).toHaveBeenCalledOnce();
    vi.mocked(daemon.getWorkspace).mockResolvedValue({
      ...savedWorkspace,
      workspace: { ...savedWorkspace.workspace, rootPath: '/canonical/new' },
    });
    // A newly created folder may be canonicalized by the actual save.
    vi.mocked(daemon.validateWorkspace).mockResolvedValue({
      ...savedWorkspace,
      workspace: { ...savedWorkspace.workspace, rootPath: '/canonical/new' },
    });
    await user.click(button('Check saved folder'));
    expect(
      await screen.findByRole('textbox', { name: 'Workspace folder' }),
    ).toHaveValue('/canonical/new');
    expect(save).toHaveBeenCalledOnce();
  });

  it('uses a chosen ordinary folder for a new companion', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.spyOn(daemon, 'pickWorkspaceFolder').mockResolvedValue({
      rootPath: '/my/existing/files',
    });
    const create = vi.spyOn(daemon, 'bootstrapWorkspace').mockResolvedValue({
      agent: { state: { id: 'main' } },
    } as never);
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Browse'));
    expect(
      screen.getByRole('textbox', { name: 'Workspace folder' }),
    ).toHaveValue('/my/existing/files');
    await user.click(button('Choose model'));
    await user.click(
      await screen.findByRole('button', { name: 'Create workspace' }),
    );
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(daemon.inspectWorkspace).toHaveBeenCalledWith('/my/existing/files');
    expect(create.mock.calls[0][0].workspace.rootPath).toBe(
      '/my/existing/files',
    );
  });

  it('previews a saved workspace and resumes its existing agent', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.mocked(daemon.inspectWorkspace).mockResolvedValue({
      found: true,
      reviewRevision: 'v1',
      companyName: 'My workspace',
      mission: 'Continue my work',
      agents: [
        {
          name: 'Ari',
          provider: 'openai',
          model: 'gpt-test',
          tools: ['read_file', 'bash'],
          readOnly: false,
          alreadyLocal: false,
          deniedActions: [],
        },
      ],
      providerAvailable: true,
    });
    const resume = vi.spyOn(daemon, 'resumeWorkspace').mockResolvedValue({
      agents: [{ state: { id: 'ari' } }],
    } as never);
    const bootstrap = vi.spyOn(daemon, 'bootstrapWorkspace');
    const created = vi.fn();
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await start(user);
    await user.type(
      screen.getByRole('textbox', { name: 'Workspace folder' }),
      '{Control>}a{/Control}/saved/workspace',
    );
    await user.click(button('Choose model'));
    expect(
      await screen.findByRole('heading', { name: 'My workspace' }),
    ).toHaveFocus();
    expect(
      screen.getByRole('heading', { name: 'Already set up' }),
    ).toBeVisible();
    expect(screen.getByText('OpenAI · gpt-test')).toBeVisible();
    expect(screen.getByText('Ari')).toBeVisible();
    expect(bootstrap).not.toHaveBeenCalled();
    await user.click(button('Resume workspace'));
    await waitFor(() =>
      expect(resume).toHaveBeenCalledWith('/saved/workspace', {
        access: 'ask',
        reviewRevision: 'v1',
      }),
    );
    expect(created).toHaveBeenCalledWith(
      expect.objectContaining({ state: { id: 'ari' } }),
    );
    expect(testProvider).not.toHaveBeenCalled();
  });

  it('explains each imported model separately without sending a test message', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const saved = {
      tools: [],
      readOnly: true,
      alreadyLocal: false,
      deniedActions: [],
    };
    vi.mocked(daemon.inspectWorkspace).mockResolvedValue({
      found: true,
      reviewRevision: 'v1',
      companyName: 'Studio',
      agents: [
        { ...saved, name: 'Chat', provider: 'chatgpt', model: 'gpt-test' },
        {
          ...saved,
          name: 'Local agent',
          provider: 'ollama',
          model: 'qwen3:8b',
        },
        { ...saved, name: 'Writer', provider: 'openai', model: 'gpt-test' },
        { ...saved, name: 'Reader', provider: 'moonshot', model: 'kimi-k2' },
        {
          ...saved,
          name: 'Kept',
          provider: 'openai',
          model: 'gpt-test',
          alreadyLocal: true,
        },
      ],
      providerAvailable: false,
    });
    localProviders.mockResolvedValue({ servers: servers(false) });
    renderSetup({
      providers: [
        { ...providers[0], configured: false },
        {
          id: 'chatgpt',
          configured: true,
          label: 'ChatGPT',
          requiresKey: false,
          apiKeyEnvs: [],
        },
        { ...providers[0], id: 'moonshot', label: 'Moonshot' },
      ],
    });
    const user = userEvent.setup();
    await openExisting(user);
    await user.click(button('Check folder'));
    expect(
      await screen.findByText(/Local agent.*start.*Ollama/i),
    ).toBeVisible();
    expect(screen.getByText(/Chat.*signed in to ChatGPT/i)).toBeVisible();
    expect(screen.getByText(/Writer.*add your OpenAI key/i)).toBeVisible();
    expect(screen.getByText(/Reader.*Moonshot key.*configured/i)).toBeVisible();
    expect(screen.queryByText(/Kept.*key/i)).toBeNull();
    expect(screen.getByText(/resume offline/i)).toBeVisible();
    expect(button('Resume workspace')).toBeEnabled();
    expect(testProvider).not.toHaveBeenCalled();
  });

  it('can inspect and resume a saved workspace before a provider is configured', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.mocked(daemon.inspectWorkspace).mockResolvedValue({
      found: true,
      reviewRevision: 'v1',
      companyName: 'Saved',
      agents: [
        {
          name: 'Ari',
          provider: 'openai',
          model: 'gpt-test',
          tools: ['read_file', 'bash'],
          readOnly: false,
          alreadyLocal: false,
          deniedActions: [],
        },
      ],
      providerAvailable: false,
    });
    const resume = vi.spyOn(daemon, 'resumeWorkspace').mockResolvedValue({
      agents: [{ state: { id: 'ari' } }],
    } as never);
    renderSetup({ providers: [] });
    const user = userEvent.setup();
    await openExisting(user);
    await user.click(button('Check folder'));
    expect(await screen.findByText('Saved')).toBeVisible();
    expect(screen.getByText(/resume offline/i)).toBeVisible();
    expect(screen.queryByText(/add the key/i)).toBeNull();
    await user.click(button('Resume workspace'));
    await waitFor(() =>
      expect(resume).toHaveBeenCalledWith('/data/workspace', {
        access: 'ask',
        reviewRevision: 'v1',
      }),
    );
  });

  it('opens the new agent when the skipped local name uses different casing', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const common = {
      provider: 'openai',
      model: 'gpt-test',
      tools: ['read_file'],
      readOnly: true,
      deniedActions: [],
    };
    vi.mocked(daemon.inspectWorkspace).mockResolvedValue({
      found: true,
      reviewRevision: 'mixed',
      companyName: 'Mixed team',
      providerAvailable: true,
      agents: [
        { ...common, name: 'ARI', alreadyLocal: true },
        { ...common, name: 'Scout', alreadyLocal: false },
      ],
    });
    const scout = { state: { id: 'new', name: 'Scout' } };
    vi.spyOn(daemon, 'resumeWorkspace').mockResolvedValue({
      agents: [{ state: { id: 'local', name: 'Ari' } }, scout],
      skipped: ['ARI'],
    } as never);
    const created = vi.fn();
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await openExisting(user);
    await user.click(button('Check folder'));
    expect(await screen.findByText(/ARI already exists/)).toBeVisible();
    await user.click(button('Resume workspace'));
    await waitFor(() => expect(created).toHaveBeenCalledExactlyOnceWith(scout));
  });

  it('reviews the exact tools and resets trust when a different folder is selected', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.mocked(daemon.inspectWorkspace).mockResolvedValue({
      found: true,
      reviewRevision: 'folder-1',
      companyName: 'Northwind',
      providerAvailable: true,
      agents: [
        {
          name: 'Ari',
          model: 'test',
          provider: 'openai',
          alreadyLocal: false,
          tools: ['bash', 'read_file'],
          deniedActions: ['delegate'],
          readOnly: false,
        },
      ],
    });
    const resume = vi.spyOn(daemon, 'resumeWorkspace').mockResolvedValue({
      agents: [{ state: { id: 'ari' } }],
      skipped: [],
    } as never);
    renderSetup();
    const user = userEvent.setup();
    await openExisting(user);
    await user.click(button('Check folder'));
    await user.click(await screen.findByText('Ari requests 2 tools'));
    expect(screen.getByText('bash, read_file')).toBeVisible();
    expect(screen.getByText(/Still blocked/)).toBeVisible();
    expect(screen.queryByRole('radio', { name: /Unrestricted/ })).toBeNull();
    await user.click(
      screen.getByRole('radio', { name: /^Allow automatically/ }),
    );
    await user.type(
      screen.getByRole('textbox', { name: 'Workspace folder' }),
      '/other',
    );
    await user.click(button('Check folder'));
    expect(
      await screen.findByRole('radio', { name: /^Ask before acting/ }),
    ).toBeChecked();
    await user.click(screen.getByRole('radio', { name: /^Read only/ }));
    await user.click(button('Resume workspace'));
    await waitFor(() =>
      expect(resume).toHaveBeenCalledWith('/data/workspace/other', {
        access: 'read_only',
        reviewRevision: 'folder-1',
      }),
    );
  });

  it('requires a new review after a folder change invalidates consent', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const preview = {
      found: true as const,
      reviewRevision: 'original',
      companyName: 'Northwind',
      providerAvailable: true,
      agents: [
        {
          name: 'Ari',
          model: 'test',
          provider: 'openai',
          alreadyLocal: false,
          tools: ['bash'],
          deniedActions: [],
          readOnly: false,
        },
      ],
    };
    vi.mocked(daemon.inspectWorkspace)
      .mockResolvedValueOnce(preview)
      .mockResolvedValue({ ...preview, reviewRevision: 'updated' });
    const resume = vi
      .spyOn(daemon, 'resumeWorkspace')
      .mockRejectedValueOnce(
        new DaemonHttpError(409, { error: 'Check the folder again.' }),
      )
      .mockResolvedValue({
        agents: [{ state: { name: 'Ari', id: 'ari' } }],
        skipped: [],
      } as never);
    renderSetup();
    const user = userEvent.setup();
    await openExisting(user);
    await user.click(button('Check folder'));
    await user.click(
      await screen.findByRole('radio', { name: /^Allow automatically/ }),
    );
    await user.click(button('Resume workspace'));
    expect(await screen.findByText('Check the folder again.')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Resume workspace' }),
    ).toBeNull();
    await user.click(button('Check folder'));
    expect(
      await screen.findByRole('radio', { name: /^Ask before acting/ }),
    ).toBeChecked();
    await user.click(button('Resume workspace'));
    await waitFor(() =>
      expect(resume).toHaveBeenLastCalledWith('/data/workspace', {
        access: 'ask',
        reviewRevision: 'updated',
      }),
    );
  });

  it('does not create a new companion from Enter while a saved workspace is previewed', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.mocked(daemon.inspectWorkspace).mockResolvedValue({
      found: true,
      reviewRevision: 'v1',
      companyName: 'Saved',
      agents: [
        {
          name: 'Ari',
          provider: 'openai',
          model: 'gpt-test',
          tools: ['read_file', 'bash'],
          readOnly: false,
          alreadyLocal: false,
          deniedActions: [],
        },
      ],
      providerAvailable: true,
    });
    const bootstrap = vi.spyOn(daemon, 'bootstrapWorkspace');
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Choose model'));
    expect(await screen.findByText('Saved')).toBeVisible();
    await user.click(screen.getByRole('textbox', { name: 'Workspace folder' }));
    await user.keyboard('{Enter}');
    expect(daemon.inspectWorkspace).toHaveBeenCalledOnce();
    expect(bootstrap).not.toHaveBeenCalled();
  });

  it('does not bootstrap when inspection fails', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.mocked(daemon.inspectWorkspace).mockRejectedValue(
      new Error('Invalid anima.yaml'),
    );
    const bootstrap = vi.spyOn(daemon, 'bootstrapWorkspace');
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Choose model'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invalid anima.yaml',
    );
    expect(
      screen.getByRole('heading', { name: 'Where should I work?' }),
    ).toBeVisible();
    expect(bootstrap).not.toHaveBeenCalled();
  });

  it('ignores a stale inspection after the folder changes', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    let resolveInspect!: (value: { found: false }) => void;
    vi.mocked(daemon.inspectWorkspace).mockReturnValue(
      new Promise((resolve) => {
        resolveInspect = resolve;
      }),
    );
    renderSetup();
    const user = userEvent.setup();
    await openExisting(user);
    const folder = screen.getByRole('textbox', { name: 'Workspace folder' });
    await user.click(button('Check folder'));
    await user.clear(folder);
    await user.type(folder, '/another/folder');
    resolveInspect({ found: false });
    await waitFor(() => expect(button('Check folder')).toBeEnabled());
    expect(
      screen.queryByText(/No Anima workspace here/),
    ).not.toBeInTheDocument();
  });

  it('keeps a typed folder when the picker returns an older selection', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    let resolvePicker!: (value: { rootPath: string }) => void;
    vi.spyOn(daemon, 'pickWorkspaceFolder').mockReturnValue(
      new Promise((resolve) => {
        resolvePicker = resolve;
      }),
    );
    renderSetup();
    const user = userEvent.setup();
    await openExisting(user);
    const folder = screen.getByRole('textbox', { name: 'Workspace folder' });
    await user.click(button('Browse'));
    await user.clear(folder);
    await user.type(folder, '/typed/folder');
    resolvePicker({ rootPath: '/old/picker/folder' });
    await waitFor(() => expect(button('Browse')).toBeEnabled());
    expect(folder).toHaveValue('/typed/folder');
  });

  it('m49_chatgpt_models_connected_subscription_requires_owner_model_choice', async () => {
    vi.spyOn(ChatGptClient.prototype, 'models').mockResolvedValue({
      state: 'unrequested',
      connectionRevision: 'connection-a',
      catalogRevision: null,
      fetchedAtMs: null,
      expiresAtMs: null,
      models: [],
      error: null,
    });
    vi.spyOn(ChatGptClient.prototype, 'status').mockResolvedValue({
      connected: true,
      accountId: 'synthetic-account',
      planType: 'synthetic-plan',
      login: null,
      error: null,
    });
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const create = vi.spyOn(daemon, 'bootstrapWorkspace');
    renderSetup({
      providers: [
        ...providers,
        {
          id: 'chatgpt',
          label: 'ChatGPT subscription',
          configured: true,
          requiresKey: false,
          apiKeyEnvs: [],
        },
      ],
    });
    const user = userEvent.setup();
    await toModel(user);
    expect(await screen.findByText('Connected · synthetic-plan')).toBeVisible();
    expect(
      screen.getByRole('radio', { name: /Use my ChatGPT plan/ }),
    ).toBeChecked();
    expect(
      screen.getByRole('combobox', { name: 'Model', exact: true }),
    ).toHaveValue('');
    expect(button('Create workspace')).toBeDisabled();
    expect(create).not.toHaveBeenCalled();
  });

  it('accepts an API key in the model step instead of an env hint', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const add = vi.spyOn(daemon, 'addProviderKey').mockResolvedValue({
      id: 'key_abc123def456',
      label: null,
      masked: 'sk-ant…wxyz',
      source: 'file',
      status: 'ready',
      restingUntilMs: null,
      lastError: null,
      uses: 0,
    });
    const retryProviders = vi.fn();
    renderSetup({
      retryProviders,
      providers: [
        {
          id: 'anthropic',
          label: 'Anthropic',
          configured: false,
          requiresKey: true,
          apiKeyEnvs: ['ANTHROPIC_API_KEY'],
        },
      ],
    });
    const user = userEvent.setup();
    await toModel(user);
    await user.click(screen.getByRole('radio', { name: /Use an API key/ }));
    expect(screen.queryByText(/ANTHROPIC_API_KEY/)).toBeNull();
    const field = screen.getByLabelText('API key for Anthropic');
    expect(field).toHaveAttribute('type', 'password');
    await user.type(field, 'sk-ant-secret-wxyz');
    await user.click(button('Add key'));
    expect(add).toHaveBeenCalledWith('anthropic', {
      key: 'sk-ant-secret-wxyz',
    });
    await waitFor(() => expect(retryProviders).toHaveBeenCalledOnce());
    await waitFor(() => expect(field).toHaveValue(''));
  });

  it('warns that keys added in setup last until the daemon restarts', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.spyOn(daemon, 'providerKeys').mockResolvedValue({
      providers: [
        { id: 'anthropic', strategy: 'fill_first', persisted: false, keys: [] },
      ],
    });
    renderSetup({
      providers: [
        {
          id: 'anthropic',
          label: 'Anthropic',
          configured: false,
          requiresKey: true,
          apiKeyEnvs: ['ANTHROPIC_API_KEY'],
        },
      ],
    });
    const user = userEvent.setup();
    await toModel(user);
    await user.click(screen.getByRole('radio', { name: /Use an API key/ }));
    expect(
      await screen.findByText(
        'Keys added here last until the daemon restarts. Set ANIMAOS_RS_PROVIDER_KEYS_FILE to keep them.',
      ),
    ).toBeVisible();
  });

  it('refreshes providers once when an already-connected ChatGPT account loads', async () => {
    vi.spyOn(ChatGptClient.prototype, 'status').mockResolvedValue({
      connected: true,
      accountId: 'synthetic-account',
      planType: 'synthetic-plan',
      login: null,
      error: null,
    });
    vi.spyOn(ChatGptClient.prototype, 'models').mockResolvedValue({
      state: 'unrequested',
      connectionRevision: 'connection-a',
      catalogRevision: null,
      fetchedAtMs: null,
      expiresAtMs: null,
      models: [],
      error: null,
    });
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const retryProviders = vi.fn(async () => undefined);
    renderSetup({
      retryProviders,
      providers: [
        {
          id: 'chatgpt',
          label: 'ChatGPT subscription',
          configured: true,
          requiresKey: false,
          apiKeyEnvs: [],
        },
      ],
    });
    const user = userEvent.setup();
    await toModel(user);
    expect(await screen.findByText('Connected · synthetic-plan')).toBeVisible();
    await waitFor(() => expect(retryProviders).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(retryProviders).toHaveBeenCalledOnce();
    expect(screen.getByText('Connected · synthetic-plan')).toBeVisible();
  });

  it('m49_chatgpt_models_companion_preserves_explicit_custom_choice_when_metadata_arrives', async () => {
    vi.spyOn(ChatGptClient.prototype, 'status').mockResolvedValue({
      connected: true,
      accountId: 'synthetic-account',
      planType: null,
      login: null,
      error: null,
    });
    vi.spyOn(ChatGptClient.prototype, 'models').mockResolvedValue({
      state: 'unrequested',
      connectionRevision: 'connection-a',
      catalogRevision: null,
      fetchedAtMs: null,
      expiresAtMs: null,
      models: [],
      error: null,
    });
    let complete!: (snapshot: ChatGptModelsSnapshot) => void;
    const refresh = vi
      .spyOn(ChatGptClient.prototype, 'refreshModels')
      .mockReturnValue(
        new Promise((resolve) => {
          complete = resolve;
        }),
      );
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
    const user = userEvent.setup();
    renderSetup({
      providers: [
        {
          id: 'chatgpt',
          label: 'ChatGPT subscription',
          configured: true,
          requiresKey: false,
          apiKeyEnvs: [],
        },
      ],
    });
    await toModel(user);
    await screen.findByText(/Model metadata has not been refreshed/);
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Model' }),
      '__custom__',
    );
    await user.type(
      screen.getByRole('textbox', { name: 'Custom model' }),
      'Owner.Exact/Model',
    );
    await user.click(button('Refresh models'));
    await act(async () =>
      complete({
        state: 'ready',
        connectionRevision: 'connection-a',
        catalogRevision: 'catalog-a',
        fetchedAtMs: Date.now(),
        expiresAtMs: Date.now() + 300_000,
        models: [{ id: 'synthetic-model-a' }],
        error: null,
      }),
    );
    await screen.findByText(/Received model metadata/);
    await user.click(
      screen.getByRole('radio', { name: /Use my ChatGPT plan/ }),
    );
    expect(screen.getByRole('textbox', { name: 'Custom model' })).toHaveValue(
      'Owner.Exact/Model',
    );
    await user.click(button('Create workspace'));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(testProvider).toHaveBeenCalledExactlyOnceWith(
      'chatgpt',
      'Owner.Exact/Model',
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: expect.objectContaining({
          name: 'Anima',
          provider: 'chatgpt',
          model: 'Owner.Exact/Model',
        }),
      }),
    );
    expect(refresh).toHaveBeenCalledOnce();
  });

  async function startWithRealProvider(configured: boolean) {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
    renderSetup({
      providers: [
        {
          id: 'deterministic',
          label: 'Deterministic (mock)',
          configured: true,
          requiresKey: false,
          apiKeyEnvs: [],
        },
        {
          id: 'ollama',
          label: 'Ollama',
          configured: true,
          requiresKey: false,
          apiKeyEnvs: [],
        },
        { ...providers[0], configured },
      ],
    });
    const user = userEvent.setup();
    await toModel(user);
    return { user, create };
  }

  it('uses the configured real provider instead of a mock default', async () => {
    const { user, create } = await startWithRealProvider(true);
    await user.click(button('Create workspace'));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0].agent.provider).toBe('openai');
  });

  it('never falls back to a mock when no real provider can be used', async () => {
    localProviders.mockResolvedValue({ servers: servers(false) });
    const { create } = await startWithRealProvider(false);
    await screen.findByText(/No model server is running/);
    expect(screen.queryByText(/Deterministic/)).toBeNull();
    expect(button('Create workspace')).toBeDisabled();
    expect(create).not.toHaveBeenCalled();
  });

  it('creates exactly one companion using the daemon workspace directory', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
    const created = vi.fn();
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await toModel(user);
    await user.click(button('Create workspace'));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0]).toMatchObject({
      workspace: {
        rootPath: '/data/workspace',
        companyName: 'Personal',
        values: [],
      },
      agent: { name: 'Anima', provider: 'openai' },
    });
    expect(create.mock.calls[0][0]).not.toHaveProperty('workers');
    expect(create.mock.calls[0][0].agent.system).toContain(
      'personal companion',
    );
    expect(create.mock.calls[0][0].agent.permissionMode).toBe('operate');
    expect(create.mock.calls[0][0].agent).not.toHaveProperty('tools');
    expect(create.mock.calls[0][0].agent).not.toHaveProperty(
      'permissionPolicy',
    );
    expect(setAutonomy).not.toHaveBeenCalled();
    expect(created).toHaveBeenCalledOnce();
  });

  it.each([
    ['read_only', /^Read only/],
    ['full_access', /^Full access/],
  ] as const)(
    'honors an explicit %s choice instead of Operate',
    async (profile, label) => {
      vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
      const create = vi
        .spyOn(daemon, 'bootstrapWorkspace')
        .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
      renderSetup();
      const user = userEvent.setup();
      await start(user);
      await openPermissions(user);
      await user.click(screen.getByRole('radio', { name: label }));
      await user.click(button('Choose model'));
      await user.click(
        await screen.findByRole('button', { name: 'Create workspace' }),
      );
      await waitFor(() => expect(create).toHaveBeenCalledOnce());
      expect(create.mock.calls[0][0].agent.permissionMode).toBe(profile);
      expect(create.mock.calls[0][0].agent).not.toHaveProperty('tools');
      expect(create.mock.calls[0][0].agent).not.toHaveProperty(
        'permissionPolicy',
      );
      expect(setAutonomy).not.toHaveBeenCalled();
    },
  );

  it('requires a separate local risk acknowledgement before creating an Unrestricted agent', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
    const bridge = createAgent({ allow: () => true });
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await openPermissions(user);
    await user.click(screen.getByRole('radio', { name: /^Unrestricted/ }));
    expect(button('Choose model')).toBeDisabled();
    const confirm = () =>
      screen.getByRole('checkbox', { name: /understand the risks/ });
    expect(confirm()).not.toBeChecked();
    expect(
      bridge
        .snapshot()
        .map((entry) => entry.label)
        .join(' '),
    ).not.toMatch(/understand the risks/);
    await user.click(confirm());
    expect(button('Choose model')).toBeEnabled();
    await user.click(screen.getByRole('radio', { name: /^Operate/ }));
    await user.click(screen.getByRole('radio', { name: /^Unrestricted/ }));
    expect(confirm()).not.toBeChecked();
    await user.click(confirm());
    await user.click(button('Choose model'));
    await user.click(
      await screen.findByRole('button', { name: 'Create workspace' }),
    );
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0].agent).toMatchObject({
      permissionMode: 'unrestricted',
      confirmUnrestricted: true,
    });
  });

  it('carries custom permissions and a balanced personality into the new companion', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await openPermissions(user);
    await user.click(screen.getByRole('radio', { name: /^Custom/ }));
    await user.click(screen.getByText('Specific permissions'));
    await user.click(
      screen.getByRole('checkbox', { name: 'Allow browser interaction' }),
    );
    const exec = screen.getByRole('radiogroup', {
      name: 'Default decision for Runs commands',
    });
    expect(
      within(exec).getByRole('radio', { name: 'Ask me first' }),
    ).toBeChecked();
    await user.click(within(exec).getByRole('radio', { name: 'Block' }));
    await user.click(button('Choose model'));
    await user.click(
      await screen.findByRole('button', { name: 'Create workspace' }),
    );
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    const agent = create.mock.calls[0][0].agent;
    expect(agent.system).not.toContain("The owner's name is");
    expect(agent.style).toBeFalsy();
    expect(personalitySection(agent.system, 'communication')).toContain(
      'Suggest a useful next step',
    );
    const quieter = updatePersonalitySection(
      agent.system,
      'communication',
      'Be quiet.',
    );
    expect(quieter).not.toContain('Suggest a useful next step');
    expect(quieter).toContain('## Default conversation behavior');
    expect(personalitySection(quieter, 'boundaries')).toContain('publishing');
    expect(agent.permissionMode).toBe('custom');
    expect(agent.permissionPolicy).toEqual({
      write: 'ask',
      exec: 'deny',
      network: 'allow',
      delegate: 'ask',
    });
    expect(setAutonomy).not.toHaveBeenCalled();
    expect(agent.tools).toEqual(
      expect.arrayContaining([
        'bash',
        'app_start',
        'app_send',
        'app_read',
        'app_stop',
        'acp_start',
        'acp_prompt',
        'acp_read',
        'acp_stop',
        'browser_navigate',
        'browser_observe',
        'browser_act',
      ]),
    );
    expect(agent.tools).not.toContain('browser_transfer');
    expect(agent.tools).not.toContain('execute_code');
  });

  it('drops custom grants and approvals if the owner returns to Operate', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await openPermissions(user);
    await user.click(screen.getByRole('radio', { name: /^Custom/ }));
    await user.click(screen.getByRole('switch', { name: 'Workspace files' }));
    await user.click(screen.getByRole('radio', { name: /^Operate/ }));
    await user.click(button('Choose model'));
    await user.click(
      await screen.findByRole('button', { name: 'Create workspace' }),
    );
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0].agent.permissionMode).toBe('operate');
    expect(create.mock.calls[0][0].agent).not.toHaveProperty('tools');
    expect(create.mock.calls[0][0].agent).not.toHaveProperty(
      'permissionPolicy',
    );
  });

  it('shows one permission selector and starts in Operate without a second write', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.spyOn(daemon, 'bootstrapWorkspace').mockResolvedValue({
      agent: { state: { id: 'main' } },
    } as never);
    const setPolicy = vi.spyOn(daemon, 'setApprovalPolicy');
    const onCreated = vi.fn();
    renderSetup({ onCreated });
    const user = userEvent.setup();
    await start(user);
    const row = screen.getByRole('button', { name: /^Permissions/ });
    expect(row).toHaveTextContent('Operate');
    expect(row).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(/^Edit files, run programs/)).toBeVisible();
    await user.click(row);
    const selections = within(
      screen.getByRole('radiogroup', { name: 'Permission mode' }),
    );
    expect(selections.getAllByRole('radio')).toHaveLength(5);
    expect(screen.queryByText(/Everything else on this computer/)).toBeNull();
    expect(
      selections.getByRole('radio', { name: /^Operate.*Recommended/ }),
    ).toBeChecked();
    expect(
      selections.getByRole('radio', { name: /^Full access/ }),
    ).not.toBeChecked();
    expect(
      screen.queryByRole('radio', {
        name: /Only for risky things|Before every change/,
      }),
    ).toBeNull();
    const warning = /Programs can read and change files outside this folder/;
    await user.click(selections.getByRole('radio', { name: /^Full access/ }));
    expect(screen.getByText(warning)).toBeVisible();
    await user.click(row);
    expect(screen.getByText(warning)).toBeVisible();
    await user.click(row);
    await user.click(screen.getByRole('radio', { name: /^Operate/ }));
    expect(screen.queryByText(warning)).toBeNull();
    await user.click(button('Choose model'));
    await user.click(
      await screen.findByRole('button', { name: 'Create workspace' }),
    );
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(setAutonomy).not.toHaveBeenCalled();
    expect(setPolicy).not.toHaveBeenCalled();
  });

  it('does not bootstrap over a workspace that failed to load', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockRejectedValue(
      new Error('Storage unavailable'),
    );
    const create = vi.spyOn(daemon, 'bootstrapWorkspace');
    renderSetup();
    expect(await screen.findByText('Storage unavailable')).toBeVisible();
    expect(button('Set up Anima')).toBeDisabled();
    expect(create).not.toHaveBeenCalled();
    expect(button('Retry workspace')).toBeVisible();
  });

  it('reuses configured storage without overwriting its mission or existing agents', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue({
      configured: true,
      workspace: {
        rootPath: '/saved',
        companyName: 'Saved',
        mission: 'Keep me',
        values: [],
        hasAvatar: false,
      },
      defaultRoot: '/data/workspace',
    });
    const bootstrap = vi.spyOn(daemon, 'bootstrapWorkspace');
    const create = vi
      .spyOn(daemon, 'createAgent')
      .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
    renderSetup();
    const user = userEvent.setup();
    await waitFor(() => expect(button('Set up Anima')).toBeEnabled());
    expect(
      screen.queryByRole('button', { name: 'Open workspace' }),
    ).not.toBeInTheDocument();
    await start(user);
    expect(
      screen.getByRole('textbox', { name: 'Workspace folder' }),
    ).toHaveAttribute('readonly');
    await user.click(button('Choose model'));
    await user.click(
      await screen.findByRole('button', { name: 'Create agent' }),
    );
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(bootstrap).not.toHaveBeenCalled();
    expect(daemon.inspectWorkspace).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0]).not.toHaveProperty('settings');
    expect(create.mock.calls[0][0].permissionMode).toBe('operate');
    expect(create.mock.calls[0][0]).not.toHaveProperty('tools');
    expect(setAutonomy).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0].system).toContain(
      'Workspace context: Keep me',
    );
  });

  it('blocks progress when a selected provider becomes unavailable', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const props = {
      providers,
      providersError: null,
      retryProviders: vi.fn(),
      onCreated: vi.fn(),
    };
    const view = render(<CompanionSetup {...props} />);
    const user = userEvent.setup();
    await toModel(user);
    expect(button('Create workspace')).toBeEnabled();
    view.rerender(
      <CompanionSetup
        {...props}
        providers={[{ ...providers[0], configured: false }]}
      />,
    );
    expect(button('Create workspace')).toBeDisabled();
    expect(screen.getByLabelText('API key for OpenAI')).toBeVisible();
  });
});

describe('CompanionSetup form', () => {
  beforeEach(() => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
  });

  it('offers only setup and resume, with no prescribed task to try', async () => {
    renderSetup();
    const user = userEvent.setup();
    await waitFor(() => expect(button('Set up Anima')).toBeEnabled());
    expect(screen.getAllByRole('button')).toEqual([
      button('Set up Anima'),
      button('Open workspace'),
    ]);
    expect(button('Open workspace')).toHaveAccessibleDescription(
      'Review the folder and choose local permissions.',
    );
    await user.tab();
    expect(button('Set up Anima')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(
      screen.getByRole('heading', { name: 'Where should I work?' }),
    ).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Try a task' })).toBeNull();
    await user.click(button('Back'));
    expect(button('Set up Anima')).toBeEnabled();
  });

  it('exposes named SDK controls and lets an agent set the folder', async () => {
    const agent = createAgent();
    renderSetup();
    await waitFor(() => expect(button('Set up Anima')).toBeEnabled());
    const labels = () =>
      agent
        .snapshot()
        .filter(
          (entry) =>
            !entry.offPage &&
            entry.component !== 'more' &&
            entry.component !== 'closed',
        )
        .map((entry) => {
          expect(entry.label, entry.component + ' needs a name').toBeTruthy();
          return entry.label;
        });
    expect(labels()).toEqual(
      expect.arrayContaining(['Set up Anima', 'Open workspace']),
    );
    await act(async () => {
      const result = await agent.act({
        steps: [{ ref: 'Set up Anima', action: 'press' }],
      });
      expect(result.ok, result.error?.message).toBe(true);
    });
    expect(labels()).toEqual(
      expect.arrayContaining(['Workspace folder', 'Back', 'Choose model']),
    );
    const folderChange = await getConfig().asyncWrapper(() =>
      agent.act({
        steps: [
          {
            ref: 'Workspace folder',
            action: 'setValue',
            args: ['/workspace/jo'],
          },
        ],
      }),
    );
    expect(folderChange.ok, folderChange.error?.message).toBe(true);
    expect(
      screen.getByRole('textbox', { name: 'Workspace folder' }),
    ).toHaveValue('/workspace/jo');
    expect(daemon.inspectWorkspace).not.toHaveBeenCalled();
  });

  it('goes back from an existing workspace to the welcome step, not past it', async () => {
    renderSetup();
    const user = userEvent.setup();
    await openExisting(user);
    await user.click(button('Back'));
    expect(
      screen.getByRole('heading', { name: "I'm at your command" }),
    ).toBeVisible();
  });

  it('shows a step error above the footer, outside the scrolling body', async () => {
    vi.spyOn(daemon, 'inspectWorkspace').mockRejectedValue(
      new Error('Folder check failed'),
    );
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Choose model'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Folder check failed');
    expect(alert.closest('.onboarding__body')).toBeNull();
    expect(alert.closest('form')).not.toBeNull();
  });
});

describe('CompanionSetup first reply', () => {
  const [firstModel, secondModel] = MODEL_SUGGESTIONS['openai'];
  let bootstrap: MockInstance<typeof daemon.bootstrapWorkspace>;
  const created = vi.fn();
  beforeEach(() => {
    created.mockReset();
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    bootstrap = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
  });
  const modelField = () => screen.getByRole('combobox', { name: 'Model' });
  /** A test that answers only when told to. */
  function heldTest() {
    let answer!: (result: ProviderTestResult) => void;
    testProvider.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    return (result: ProviderTestResult) => act(async () => answer(result));
  }

  it('waits for a custom endpoint and never tests the temporary OpenAI suggestion', async () => {
    let resolveList!: (view: ModelCatalog) => void;
    vi.mocked(daemon.providerCatalog.list).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await toModel(user);
    expect(button('Create workspace')).toBeDisabled();
    fireEvent.submit(modelField().closest('form')!);
    expect(testProvider).not.toHaveBeenCalled();
    const row = {
      id: 'openai',
      state: 'configured' as const,
      suggestions: [],
      models: [],
      checkedAtMs: null,
      expiresAtMs: null,
      retryAtMs: null,
      limits: [],
    };
    await act(async () => resolveList({ providers: [row] }));
    expect(button('Create workspace')).toBeDisabled();
    expect(screen.queryByRole('option', { name: firstModel })).toBeNull();
    expect(screen.getByText(/enter a model ID or refresh/i)).toBeVisible();
    await user.type(screen.getByLabelText('Custom model'), 'tenant/Private');
    await user.click(button('Create workspace'));
    await waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(testProvider).toHaveBeenCalledExactlyOnceWith(
      'openai',
      'tenant/Private',
    );
  });

  it('keeps the familiar default when available and requires a choice between unfamiliar IDs', async () => {
    const candidate = (id: string) => ({
      id,
      contextWindowTokens: null,
      reasoningEfforts: [],
    });
    const row = {
      id: 'openai',
      state: 'configured' as const,
      suggestions: [candidate('new-premium'), candidate(firstModel)],
      models: [],
      checkedAtMs: null,
      expiresAtMs: null,
      retryAtMs: null,
      limits: [],
    };
    vi.mocked(daemon.providerCatalog.list).mockResolvedValueOnce({
      providers: [row],
    });
    vi.spyOn(daemon.providerCatalog, 'refresh').mockResolvedValueOnce({
      ...row,
      state: 'ready',
      suggestions: [],
      models: [candidate('tenant/two'), candidate('tenant/one')],
    });
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await toModel(user);
    expect(modelField()).toHaveValue(firstModel);
    await user.click(button('Refresh models'));
    expect(modelField()).toHaveValue('');
    expect(button('Create workspace')).toBeDisabled();
    expect(testProvider).not.toHaveBeenCalled();
    await user.selectOptions(modelField(), 'tenant/one');
    await user.click(button('Create workspace'));
    await waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(testProvider).toHaveBeenCalledExactlyOnceWith(
      'openai',
      'tenant/one',
    );
  });

  it('creates the workspace once, only after the model replies', async () => {
    const answer = heldTest();
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await toModel(user);
    expect(screen.queryByText(/Ready|Works|Replied/)).toBeNull();
    await user.click(button('Create workspace'));
    expect(
      screen.getByText(`Asking ${firstModel} to reply…`).closest('p'),
    ).toHaveAttribute('role', 'status');
    expect(button('Checking…')).toBeDisabled();
    expect(button('Cancel')).toHaveFocus();
    expect(modelField()).toBeDisabled();
    expect(bootstrap).not.toHaveBeenCalled();
    const form = modelField().closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await answer({ ok: true, latencyMs: 9 });
    await waitFor(() => expect(created).toHaveBeenCalledOnce());
    fireEvent.submit(form);
    expect(testProvider).toHaveBeenCalledExactlyOnceWith('openai', firstModel);
    expect(bootstrap).toHaveBeenCalledOnce();
  });

  it.each([
    ['auth', 'OpenAI did not accept this key.'],
    ['unreachable', 'I could not reach OpenAI.'],
    ['model', 'OpenAI does not offer this model.'],
    ['quota', 'OpenAI says this account is out of credit.'],
    ['timeout', 'OpenAI took too long to reply.'],
    ['other', 'OpenAI returned an error.'],
  ] as const)(
    'keeps every choice and creates nothing after a failed test (%s)',
    async (reason, message) => {
      testProvider.mockResolvedValueOnce({
        ok: false,
        latencyMs: 9,
        reason,
        message,
      });
      renderSetup({ onCreated: created });
      const user = userEvent.setup();
      await start(user);
      const folder = screen.getByRole('textbox', { name: 'Workspace folder' });
      await user.clear(folder);
      await user.type(folder, '/my/files');
      await user.click(button('Choose model'));
      await screen.findByRole('heading', { name: 'Choose a model' });
      await user.selectOptions(modelField(), secondModel);
      await user.click(button('Create workspace'));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(message);
      expect(modelField()).toHaveValue(secondModel);
      expect(screen.getByText('/my/files')).toBeVisible();
      expect(screen.queryByText('Replied')).toBeNull();
      expect(button('Try again')).toHaveFocus();
      expect(daemon.inspectWorkspace).toHaveBeenCalledOnce();
      expect(bootstrap).not.toHaveBeenCalled();
      expect(!!screen.queryByLabelText('API key for OpenAI')).toBe(
        reason === 'auth',
      );

      await user.click(button('Try again'));
      await waitFor(() => expect(created).toHaveBeenCalledOnce());
      expect(testProvider).toHaveBeenCalledTimes(2);
      expect(bootstrap.mock.calls[0][0]).toMatchObject({
        workspace: { rootPath: '/my/files' },
        agent: { model: secondModel },
      });
    },
  );

  it('does not take a failed request for a reply', async () => {
    testProvider.mockRejectedValue(new Error('Connection lost'));
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await toModel(user);
    await user.click(button('Create workspace'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'I couldn’t test this model. Connection lost',
    );
    expect(button('Try again')).toBeEnabled();
    expect(bootstrap).not.toHaveBeenCalled();
  });

  it('ignores a reply that arrives after Cancel', async () => {
    const answer = heldTest();
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await toModel(user);
    await user.selectOptions(modelField(), secondModel);
    await user.click(button('Create workspace'));
    await user.click(button('Cancel'));
    expect(button('Create workspace')).toHaveFocus();
    expect(modelField()).toBeEnabled();
    await answer({ ok: true, latencyMs: 9 });
    expect(modelField()).toHaveValue(secondModel);
    expect(screen.queryByText('Replied')).toBeNull();
    expect(bootstrap).not.toHaveBeenCalled();
    expect(created).not.toHaveBeenCalled();
  });

  it('creates nothing when setup closes during a test', async () => {
    const answer = heldTest();
    const view = renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await toModel(user);
    await user.click(button('Create workspace'));
    view.unmount();
    await answer({ ok: true, latencyMs: 9 });
    expect(bootstrap).not.toHaveBeenCalled();
    expect(created).not.toHaveBeenCalled();
  });

  it('tests again only when the choice changed', async () => {
    bootstrap.mockRejectedValue(new Error('Disk full'));
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await toModel(user);
    await user.click(button('Create workspace'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'I couldn’t create this workspace. Disk full',
    );
    expect(screen.getByText('Replied')).toBeVisible();
    await user.click(button('Try again'));
    await waitFor(() => expect(bootstrap).toHaveBeenCalledTimes(2));
    expect(testProvider).toHaveBeenCalledOnce();

    await user.selectOptions(modelField(), secondModel);
    expect(screen.queryByText('Replied')).toBeNull();
    bootstrap.mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
    await user.click(button('Try again'));
    await waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(testProvider).toHaveBeenCalledTimes(2);
    expect(testProvider).toHaveBeenLastCalledWith('openai', secondModel);
  });

  it('tests again with a new key after the first one is refused', async () => {
    testProvider.mockResolvedValueOnce({
      ok: false,
      latencyMs: 9,
      reason: 'auth',
      message: 'OpenAI did not accept this key.',
    });
    const add = vi
      .spyOn(daemon, 'addProviderKey')
      .mockResolvedValue({} as never);
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await toModel(user);
    await user.click(button('Create workspace'));
    expect(await screen.findByText('Use a different key')).toBeVisible();
    await user.type(screen.getByLabelText('API key for OpenAI'), 'sk-new');
    await user.click(button('Add key'));
    expect(add).toHaveBeenCalledExactlyOnceWith('openai', { key: 'sk-new' });
    await waitFor(() =>
      expect(screen.queryByLabelText('API key for OpenAI')).toBeNull(),
    );
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(button('Create workspace'));
    await waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(testProvider).toHaveBeenCalledTimes(2);
  });

  it('connects protected vLLM and selects only the model returned after adding the key', async () => {
    localProviders
      .mockResolvedValueOnce({
        servers: [{ ...servers(false)[1], needsKey: true }],
      })
      .mockResolvedValue({
        servers: [
          { ...servers(false)[1], running: true, models: ['served/alias'] },
        ],
      });
    const add = vi
      .spyOn(daemon, 'addProviderKey')
      .mockResolvedValue({} as never);
    vi.spyOn(daemon, 'providerKeys').mockResolvedValue({ providers: [] });
    renderSetup({
      providers: [{ ...providers[0], configured: false }],
      onCreated: created,
    });
    const user = userEvent.setup();
    await toModel(user);
    expect(await screen.findByText('Key required')).toBeVisible();
    expect(screen.queryByText(/No model server is running/)).toBeNull();
    expect(button('Create workspace')).toBeDisabled();
    await user.type(screen.getByLabelText('API key for vLLM'), 'local-key');
    await user.click(button('Connect vLLM'));
    await screen.findByText('Running');
    expect(add).toHaveBeenCalledExactlyOnceWith('vllm', { key: 'local-key' });
    expect(modelField()).toHaveDisplayValue('vLLM · served/alias');
    expect(testProvider).not.toHaveBeenCalled();
    await user.click(button('Create workspace'));
    await waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(testProvider).toHaveBeenCalledExactlyOnceWith(
      'vllm',
      'served/alias',
    );
  });

  it('never calls a stopped local server ready', async () => {
    localProviders.mockResolvedValue({ servers: servers(false) });
    renderSetup({ providers: [{ ...providers[0], configured: false }] });
    const user = userEvent.setup();
    await toModel(user);
    expect(await screen.findAllByText('Not running')).toHaveLength(2);
    expect(screen.getByText(/No model server is running/)).toBeVisible();
    expect(screen.queryByText(/^(Running|Ready|Replied)/)).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Model' })).toBeNull();
    expect(button('Create workspace')).toBeDisabled();

    localProviders.mockResolvedValue({ servers: servers(true) });
    await user.click(button('Check again'));
    expect(await screen.findByText('Running')).toBeVisible();
    expect(button('Create workspace')).toBeEnabled();
    expect(testProvider).not.toHaveBeenCalled();
  });

  it('uses a chosen local model and keeps the choice when its server stops', async () => {
    renderSetup({
      onCreated: created,
      providers: [{ ...providers[0], configured: false }],
    });
    const user = userEvent.setup();
    await toModel(user);
    await screen.findByText('Running');
    await user.selectOptions(modelField(), 'Ollama · gemma3:4b');
    localProviders.mockResolvedValue({ servers: servers(false) });
    await user.click(button('Check again'));
    expect(
      await screen.findByText('Ollama · gemma3:4b · Unavailable'),
    ).toBeInTheDocument();
    expect(button('Create workspace')).toBeDisabled();
    localProviders.mockResolvedValue({ servers: servers(true) });
    await user.click(button('Check again'));
    await waitFor(() => expect(button('Create workspace')).toBeEnabled());
    const answer = heldTest();
    await user.click(button('Create workspace'));
    expect(
      screen.getByText(/A local model can take a minute to start/),
    ).toBeVisible();
    await answer({ ok: true, latencyMs: 9 });
    await waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(testProvider).toHaveBeenCalledExactlyOnceWith('ollama', 'gemma3:4b');
    expect(bootstrap.mock.calls[0][0].agent).toMatchObject({
      provider: 'ollama',
      model: 'gemma3:4b',
    });
  });

  it('says so when it cannot look for local models', async () => {
    localProviders.mockRejectedValue(new Error('Connection lost'));
    renderSetup({ providers: [{ ...providers[0], configured: false }] });
    const user = userEvent.setup();
    await toModel(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'I couldn’t look for local models. Connection lost',
    );
    localProviders.mockResolvedValue({ servers: servers(true) });
    await user.click(button('Check again'));
    expect(await screen.findByText('Running')).toBeVisible();
  });

  it('does not overwrite a workspace that appears while the model is tested', async () => {
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await toModel(user);
    vi.mocked(daemon.inspectWorkspace).mockResolvedValue({
      found: true,
      reviewRevision: 'v1',
      companyName: 'Appeared',
      agents: [
        {
          name: 'Ari',
          provider: 'openai',
          model: 'gpt-test',
          tools: ['read_file', 'bash'],
          readOnly: false,
          alreadyLocal: false,
          deniedActions: [],
        },
      ],
      providerAvailable: true,
    });
    await user.click(button('Create workspace'));
    expect(
      await screen.findByRole('heading', { name: 'This folder changed' }),
    ).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Appeared' })).toBeVisible();
    expect(button('Resume workspace')).toBeEnabled();
    expect(bootstrap).not.toHaveBeenCalled();
    // Another folder goes back to setup and does not need a second test.
    vi.mocked(daemon.inspectWorkspace).mockResolvedValue({ found: false });
    await user.type(
      screen.getByRole('textbox', { name: 'Workspace folder' }),
      '/new',
    );
    await user.click(button('Choose model'));
    await user.click(
      await screen.findByRole('button', { name: 'Create workspace' }),
    );
    await waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(testProvider).toHaveBeenCalledOnce();
    expect(bootstrap.mock.calls[0][0].workspace.rootPath).toBe(
      '/data/workspace/new',
    );
  });

  it('keeps the choices behind the offline message', async () => {
    const props = {
      providers,
      providersError: null,
      retryProviders: vi.fn(),
      onCreated: created,
    };
    const view = render(<CompanionSetup {...props} />);
    const user = userEvent.setup();
    await toModel(user);
    await user.selectOptions(modelField(), secondModel);
    const retryConnection = vi.fn(async () => undefined);
    view.rerender(
      <CompanionSetup {...props} retryConnection={retryConnection} />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Anima is offline');
    expect(modelField()).toHaveValue(secondModel);
    expect(button('Create workspace')).toBeDisabled();
    await user.click(button('Retry connection'));
    expect(retryConnection).toHaveBeenCalledOnce();
    view.rerender(<CompanionSetup {...props} />);
    expect(modelField()).toHaveValue(secondModel);
    expect(button('Create workspace')).toBeEnabled();
  });
});
