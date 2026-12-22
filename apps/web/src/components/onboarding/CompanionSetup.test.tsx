import {
  act,
  getConfig,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { ChatGptClient, type ChatGptModelsSnapshot } from '@animaos/sdk';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { DEFAULT_APPROVAL_POLICY } from '@animaos/sdk';
import {
  personalitySection,
  updatePersonalitySection,
} from '../../lib/personality-document';
import {
  communityBundlesOwnerApi,
  daemon,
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
beforeEach(() => {
  vi.spyOn(daemon, 'inspectWorkspace').mockResolvedValue({ found: false });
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

async function toAccess(user: UserEvent) {
  await start(user);
  await user.click(button('Continue'));
  await user.click(button('Continue'));
  expect(
    screen.getByRole('heading', { name: 'Where anima works' }),
  ).toBeVisible();
}

async function toVoice(user: UserEvent) {
  await toAccess(user);
  await user.click(button('Continue'));
  expect(
    await screen.findByRole('heading', { name: 'Give it a voice.' }),
  ).toBeVisible();
}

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

  it('starts a new agent in the panel without repeating the welcome page', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(savedWorkspace);
    renderSetup({ embedded: true });
    expect(
      screen.queryByRole('button', { name: 'Set up Anima' }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(button('Continue')).toBeEnabled());
    expect(
      screen.queryByRole('button', { name: 'Back' }),
    ).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(button('Continue'));
    await user.click(button('Continue'));
    expect(
      screen.getByRole('radio', { name: /Before every change/ }),
    ).toBeVisible();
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
    await toAccess(user);
    await user.click(button('Change folder'));
    const input = screen.getByRole('textbox', { name: 'New home folder' });
    await user.clear(input);
    await user.type(input, '/new');
    expect(button('Continue')).toBeDisabled();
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
      await screen.findByRole('textbox', { name: 'Home folder' }),
    ).toHaveValue('/new');
    expect(save).toHaveBeenCalledExactlyOnceWith({
      rootPath: '/new',
      companyName: 'Saved',
      mission: 'Keep me',
      values: ['Care'],
    });
    expect(validate).toHaveBeenCalledOnce();
    expect(button('Continue')).toBeEnabled();
    expect(create).not.toHaveBeenCalled();
  });

  it('cancels a folder change without saving or creating an agent', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(savedWorkspace);
    const save = vi.spyOn(daemon, 'putWorkspace');
    const lock = vi.fn();
    renderSetup({ onWorkspaceEditingChange: lock });
    const user = userEvent.setup();
    await toAccess(user);
    await user.click(button('Change folder'));
    expect(lock).toHaveBeenLastCalledWith(true);
    await user.click(button('Cancel folder change'));
    expect(screen.getByRole('textbox', { name: 'Home folder' })).toHaveValue(
      '/saved',
    );
    expect(save).not.toHaveBeenCalled();
    expect(button('Continue')).toBeEnabled();
    expect(lock).toHaveBeenLastCalledWith(false);
  });

  it('requires a new check after editing a reviewed folder', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(savedWorkspace);
    vi.spyOn(daemon, 'validateWorkspace').mockResolvedValue(savedWorkspace);
    const save = vi.spyOn(daemon, 'putWorkspace');
    renderSetup();
    const user = userEvent.setup();
    await toAccess(user);
    await user.click(button('Change folder'));
    await user.click(button('Check folder'));
    expect(button('Use this folder')).toBeEnabled();
    await user.type(
      screen.getByRole('textbox', { name: 'New home folder' }),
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
    await toAccess(user);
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
    expect(screen.getByRole('textbox', { name: 'Home folder' })).toHaveValue(
      '/elsewhere',
    );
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
    await toAccess(user);
    await user.click(button('Change folder'));
    const input = screen.getByRole('textbox', { name: 'New home folder' });
    await user.clear(input);
    await user.type(input, '/new');
    await user.click(button('Check folder'));
    await user.click(button('Use this folder'));
    expect(
      await screen.findByRole('button', { name: 'Check saved folder' }),
    ).toBeVisible();
    expect(button('Continue')).toBeDisabled();
    await user.click(button('Check saved folder'));
    expect(button('Check saved folder')).toBeVisible();
    expect(button('Continue')).toBeDisabled();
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
      await screen.findByRole('textbox', { name: 'Home folder' }),
    ).toHaveValue('/canonical/new');
    expect(save).toHaveBeenCalledOnce();
  });

  it('creates once and verifies optional M.O.T.H.E.R pairing before completing', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const agent = { state: { id: 'new-companion', name: 'Anima' } };
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent } as never);
    const load = vi.spyOn(daemon, 'workspaceContext').mockResolvedValue({
      revision: 'r1',
      status: 'independent',
      binding: null,
      connections: [],
    });
    const completed = vi.fn();
    renderSetup({ onCreated: completed });
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Continue'));
    await user.click(screen.getByRole('radio', { name: /M\.O\.T\.H\.E\.R/ }));
    await user.click(button('Continue'));
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    expect(
      await screen.findByRole('heading', { name: 'Connect M.O.T.H.E.R' }),
    ).toBeVisible();
    expect(
      screen.getByRole('form', { name: 'Connect M.O.T.H.E.R' }),
    ).toBeVisible();
    expect(await screen.findByText('Not paired yet')).toBeVisible();
    expect(create).toHaveBeenCalledOnce();
    expect(completed).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0].agent.system).toContain(
      'Suggest a useful next step',
    );
    expect(create.mock.calls[0][0].agent.system).not.toContain(
      'You are M.O.T.H.E.R',
    );
    load.mockResolvedValue({
      revision: 'r2',
      status: 'configured',
      binding: {
        connectionId: 'mother',
        tool: 'mother_get_context',
        mode: 'companion',
        workspaceId: 'w',
        generation: 'g',
        subject: 'new-companion',
      },
      connections: [
        {
          id: 'mother',
          label: 'M.O.T.H.E.R',
          state: 'ready',
          tool: 'mother_get_context',
        },
      ],
    });
    await user.click(button('Check connection'));
    expect(await screen.findByText('Saved connection ready')).toBeVisible();
    await user.click(button('Continue'));
    expect(completed).toHaveBeenCalledExactlyOnceWith(agent);
    expect(create).toHaveBeenCalledOnce();
  });

  it('can finish optional pairing later without changing another agent or pretending a connection exists', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const agent = { state: { id: 'new-companion', name: 'Anima' } };
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent } as never);
    vi.spyOn(daemon, 'workspaceContext').mockResolvedValue({
      revision: 'r1',
      status: 'independent',
      binding: null,
      connections: [],
    });
    const save = vi.spyOn(daemon, 'saveWorkspaceContext');
    const completed = vi.fn();
    renderSetup({ onCreated: completed });
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Continue'));
    await user.click(screen.getByRole('radio', { name: /M\.O\.T\.H\.E\.R/ }));
    await user.click(button('Continue'));
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    expect(await screen.findByText('Not paired yet')).toBeVisible();
    expect(
      screen.getByText(
        /Until paired, this companion uses its local personality and memory/,
      ),
    ).toBeVisible();
    await user.click(button('Finish pairing later'));
    expect(completed).toHaveBeenCalledExactlyOnceWith(agent);
    expect(create).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps the M.O.T.H.E.R pairing step after a coder know-how warning', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const agent = { state: { id: 'coder', name: 'Coder' } };
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent } as never);
    vi.spyOn(daemon, 'codingApps').mockRejectedValue(new Error('Unavailable'));
    vi.spyOn(daemon, 'workspaceContext').mockResolvedValue({
      revision: 'r1',
      status: 'independent',
      binding: null,
      connections: [],
    });
    const completed = vi.fn();
    renderSetup({ onCreated: completed });
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Continue'));
    await user.click(button('Coder'));
    await user.click(screen.getByRole('radio', { name: /M\.O\.T\.H\.E\.R/ }));
    await user.click(button('Continue'));
    await screen.findByText(
      /couldn’t check the coding apps|could not check|couldn't check/i,
    );
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    expect(
      await screen.findByRole('heading', { name: 'Almost there' }),
    ).toBeVisible();
    await user.click(button('Continue'));
    expect(
      await screen.findByRole('heading', { name: 'Connect M.O.T.H.E.R' }),
    ).toBeVisible();
    expect(completed).not.toHaveBeenCalled();
    await user.click(button('Finish pairing later'));
    expect(completed).toHaveBeenCalledExactlyOnceWith(agent);
    expect(create).toHaveBeenCalledOnce();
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
    await toAccess(user);
    await user.click(button('Browse'));
    expect(screen.getByRole('textbox', { name: 'Home folder' })).toHaveValue(
      '/my/existing/files',
    );
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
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
      companyName: 'My workspace',
      mission: 'Continue my work',
      agents: [{ name: 'Ari', provider: 'openai', model: 'gpt-test' }],
      providerAvailable: true,
    });
    const resume = vi.spyOn(daemon, 'resumeWorkspace').mockResolvedValue({
      agents: [{ state: { id: 'ari' } }],
    } as never);
    const bootstrap = vi.spyOn(daemon, 'bootstrapWorkspace');
    const created = vi.fn();
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await toAccess(user);
    await user.type(
      screen.getByRole('textbox', { name: 'Home folder' }),
      '{Control>}a{/Control}/saved/workspace',
    );
    await user.click(button('Continue'));
    expect(await screen.findByText('Continue my work')).toBeVisible();
    expect(screen.getByText('Ari')).toBeVisible();
    expect(bootstrap).not.toHaveBeenCalled();
    await user.click(button('Resume workspace'));
    await waitFor(() =>
      expect(resume).toHaveBeenCalledWith('/saved/workspace'),
    );
    expect(created).toHaveBeenCalledWith(
      expect.objectContaining({ state: { id: 'ari' } }),
    );
  });

  it('can inspect and resume a saved workspace before a provider is configured', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.mocked(daemon.inspectWorkspace).mockResolvedValue({
      found: true,
      companyName: 'Saved',
      agents: [{ name: 'Ari', provider: 'openai', model: 'gpt-test' }],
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
    expect(
      screen.getByText(/resume offline until you add the key/),
    ).toBeVisible();
    await user.click(button('Resume workspace'));
    await waitFor(() => expect(resume).toHaveBeenCalledWith('/data/workspace'));
  });

  it('does not create a new companion from Enter while a saved workspace is previewed', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.mocked(daemon.inspectWorkspace).mockResolvedValue({
      found: true,
      companyName: 'Saved',
      agents: [{ name: 'Ari', provider: 'openai', model: 'gpt-test' }],
      providerAvailable: true,
    });
    const bootstrap = vi.spyOn(daemon, 'bootstrapWorkspace');
    renderSetup();
    const user = userEvent.setup();
    await toAccess(user);
    await user.click(button('Continue'));
    expect(await screen.findByText('Saved')).toBeVisible();
    await user.click(screen.getByRole('textbox', { name: 'Home folder' }));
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
    await toAccess(user);
    await user.click(button('Continue'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invalid anima.yaml',
    );
    expect(
      screen.getByRole('heading', { name: 'Where anima works' }),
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
    const folder = screen.getByRole('textbox', { name: 'Home folder' });
    await user.click(button('Check folder'));
    await user.clear(folder);
    await user.type(folder, '/another/folder');
    resolveInspect({ found: false });
    await waitFor(() => expect(button('Check folder')).toBeEnabled());
    expect(
      screen.queryByText(/No saved Anima workspace found here/),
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
    const folder = screen.getByRole('textbox', { name: 'Home folder' });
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
    await start(user);
    expect(await screen.findByText('Connected · synthetic-plan')).toBeVisible();
    expect(
      screen.getByRole('radio', { name: /Use my ChatGPT plan/ }),
    ).toBeChecked();
    expect(
      screen.getByRole('combobox', { name: 'Model', exact: true }),
    ).toHaveValue('');
    expect(button('Continue')).toBeDisabled();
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
    await start(user);
    await user.click(screen.getByRole('radio', { name: /Paste an API key/ }));
    expect(screen.queryByText(/ANTHROPIC_API_KEY/)).toBeNull();
    const field = screen.getByLabelText('API key for Anthropic');
    expect(field).toHaveAttribute('type', 'password');
    await user.type(field, 'sk-ant-secret-wxyz');
    await user.click(button('Add API key'));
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
    await start(user);
    await user.click(screen.getByRole('radio', { name: /Paste an API key/ }));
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
    await start(user);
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
    await start(user);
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
    await user.click(button('Continue'));
    const agentName = screen.getByRole('textbox', { name: 'Agent name' });
    await user.clear(agentName);
    await user.type(agentName, 'Kept name');
    await user.click(button('Continue'));
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: expect.objectContaining({
          name: 'Kept name',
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
    await start(user);
    return { user, create };
  }

  it('uses the configured real provider instead of a mock default', async () => {
    const { user, create } = await startWithRealProvider(true);
    await toVoiceFromModel(user);
    await user.click(button('Finish'));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0].agent.provider).toBe('openai');
  });

  it('refuses to create with a mock default when no real provider is configured', async () => {
    const { create } = await startWithRealProvider(false);
    expect(button('Continue')).toBeDisabled();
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
    await toVoice(user);
    expect(screen.queryByText('Team')).not.toBeInTheDocument();
    await user.click(button('Finish'));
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
    expect(create.mock.calls[0][0].agent.tools).toEqual(
      expect.arrayContaining(['browser_navigate', 'browser_observe']),
    );
    expect(create.mock.calls[0][0].agent.tools).not.toContain('browser_act');
    expect(created).toHaveBeenCalledOnce();
  });

  it('carries introductions and permissions into the new companion', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Continue'));
    await user.type(screen.getByRole('textbox', { name: 'Your name' }), 'Sam');
    await user.click(screen.getByRole('radio', { name: /Driven/ }));
    expect(
      screen.getByText(/Good (morning|afternoon|evening), Sam\./),
    ).toBeInTheDocument();
    await user.click(button('Continue'));
    await user.click(screen.getByRole('radio', { name: /Run commands/ }));
    await user.click(button('Customize'));
    await user.click(screen.getByRole('radio', { name: /Click and type/ }));
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    const agent = create.mock.calls[0][0].agent;
    expect(agent.system).toContain("The owner's name is Sam.");
    expect(agent.system).toContain('Take the lead');
    expect(agent.style).toBeFalsy();
    expect(personalitySection(agent.system, 'communication')).toContain(
      'Take the lead',
    );
    const quieter = updatePersonalitySection(
      agent.system,
      'communication',
      'Be quiet.',
    );
    expect(quieter).not.toContain('Take the lead');
    expect(quieter).toContain("The owner's name is Sam.");
    expect(quieter).toContain('## Default conversation behavior');
    expect(personalitySection(quieter, 'boundaries')).toContain('publishing');
    expect(agent.tools).toEqual(
      expect.arrayContaining([
        'bash',
        'browser_navigate',
        'browser_observe',
        'browser_act',
      ]),
    );
    expect(agent.tools).not.toContain('browser_transfer');
  });

  it('keeps the web off when the browser is set to Off', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Continue'));
    await user.click(button('Continue'));
    await user.click(button('Customize'));
    await user.click(screen.getByRole('radio', { name: /^Off/ }));
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0].agent.tools).not.toContain(
      'browser_navigate',
    );
  });

  it('starts Free, saves it after creating, and Operate no longer changes the class policy', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.spyOn(daemon, 'bootstrapWorkspace').mockResolvedValue({
      agent: { state: { id: 'main' } },
    } as never);
    const setPolicy = vi.spyOn(daemon, 'setApprovalPolicy');
    const onCreated = vi.fn();
    renderSetup({ onCreated });
    const user = userEvent.setup();
    await toAccess(user);
    expect(
      screen.getByRole('radio', { name: /^Only for risky things/ }),
    ).toBeChecked();
    expect(
      screen.getByRole('radio', { name: /^Before every change/ }),
    ).not.toBeChecked();
    await user.click(screen.getByRole('radio', { name: /Run commands/ }));
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(setAutonomy).toHaveBeenCalledWith('main', { mode: 'free' });
    expect(setPolicy).not.toHaveBeenCalled();
  });

  it('saves Strict when chosen, and a failed save never blocks the new companion', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.spyOn(daemon, 'bootstrapWorkspace').mockResolvedValue({
      agent: { state: { id: 'main' } },
    } as never);
    setAutonomy.mockRejectedValue(new Error('daemon down'));
    const onCreated = vi.fn();
    renderSetup({ onCreated });
    const user = userEvent.setup();
    await toAccess(user);
    await user.click(
      screen.getByRole('radio', { name: /^Before every change/ }),
    );
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(setAutonomy).toHaveBeenCalledWith('main', { mode: 'strict' });
  });

  it('starts from Coder: Operate, the coding apps found, and their know-how without blocking creation', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const create = vi.spyOn(daemon, 'bootstrapWorkspace').mockResolvedValue({
      agent: { state: { id: 'coder', name: 'Coder' } },
    } as never);
    const setPolicy = vi.spyOn(daemon, 'setApprovalPolicy');
    vi.spyOn(daemon, 'codingApps').mockResolvedValue({
      apps: [
        {
          id: 'claude-code',
          name: 'Claude Code',
          found: true,
          version: '2.1.286',
          problem: null,
          bundleId: 'anima.coding.claude-code',
          manifestText: 'claude-manifest',
        },
        {
          id: 'codex',
          name: 'Codex',
          found: true,
          version: null,
          problem: "installed but won't start",
          bundleId: 'anima.coding.codex',
          manifestText: 'codex-manifest',
        },
        {
          id: 'opencode',
          name: 'OpenCode',
          found: false,
          version: null,
          problem: null,
          bundleId: 'anima.coding.opencode',
          manifestText: 'opencode-manifest',
        },
      ],
      handoff: {
        bundleId: 'anima.coding.delegate',
        manifestText: 'handoff-manifest',
      },
    });
    const review = vi
      .spyOn(communityBundlesOwnerApi, 'review')
      .mockImplementation(async (_agentId, input) => {
        if (input.manifestText === 'handoff-manifest')
          throw new Error('bad manifest');
        return {
          id: `review-${input.manifestText}`,
          reviewDigest: 'digest',
        } as never;
      });
    const install = vi
      .spyOn(communityBundlesOwnerApi, 'install')
      .mockResolvedValue({} as never);
    const onCreated = vi.fn();
    renderSetup({ onCreated });
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Continue'));
    await user.click(button('Coder'));
    expect(screen.getByRole('textbox', { name: 'Agent name' })).toHaveValue(
      'Coder',
    );
    expect(screen.getByRole('textbox', { name: "What it's for" })).toHaveValue(
      'Hands coding work to the coding apps on this computer, then reads the changes and runs the checks itself.',
    );
    await user.click(button('Continue'));
    expect(screen.getByRole('radio', { name: /Run commands/ })).toBeChecked();
    expect(
      screen.getByRole('radio', { name: /^Only for risky things/ }),
    ).toBeChecked();
    const chips = await screen.findByRole('list', {
      name: 'Coding apps on this computer',
    });
    expect(chips).toHaveTextContent('Claude CodeFound · 2.1.286');
    expect(chips).toHaveTextContent('CodexNeeds reinstall');
    expect(chips).toHaveTextContent('OpenCodeNot found');
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      "know-how for handing off work didn't install",
    );
    const agent = create.mock.calls[0][0].agent;
    expect(agent.name).toBe('Coder');
    expect(agent.tools).toEqual(
      expect.arrayContaining(['app_start', 'acp_start']),
    );
    expect(agent.system).toContain('Hands coding work to the coding apps');
    expect(setAutonomy).toHaveBeenCalledWith('coder', { mode: 'free' });
    expect(setPolicy).not.toHaveBeenCalled();
    // Codex is found but broken, so it gets no know-how.
    expect(review.mock.calls.map(([, input]) => input.manifestText)).toEqual([
      'claude-manifest',
      'handoff-manifest',
    ]);
    expect(install).toHaveBeenCalledWith('coder', {
      reviewId: 'review-claude-manifest',
      reviewDigest: 'digest',
    });
    expect(install).toHaveBeenCalledTimes(1);
    expect(onCreated).not.toHaveBeenCalled();
    await user.click(button('Continue'));
    expect(onCreated).toHaveBeenCalledOnce();
  });

  it('uploads a chosen avatar after the companion is created', async () => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    vi.spyOn(daemon, 'bootstrapWorkspace').mockResolvedValue({
      agent: { state: { id: 'main' } },
    } as never);
    const upload = vi.spyOn(daemon, 'setAgentAvatar').mockResolvedValue();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:avatar'),
      revokeObjectURL: vi.fn(),
    });
    const created = vi.fn();
    renderSetup({ onCreated: created });
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Continue'));
    const file = new File(['png'], 'me.png', { type: 'image/png' });
    await user.upload(screen.getByLabelText('Upload an image'), file);
    expect(screen.getByText(/me\.png/)).toBeVisible();
    await user.click(button('Continue'));
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(created).toHaveBeenCalledOnce());
    expect(upload).toHaveBeenCalledWith('main', file);
  });

  it.each([
    ['Finish', 'voice-ember'],
    ["Skip, I'll type", null],
  ])('keeps the chosen voice only on %s', async (action, stored) => {
    const voice = { voiceURI: 'voice-ember', name: 'Ember', lang: 'en-US' };
    vi.stubGlobal('speechSynthesis', {
      getVoices: () => [voice],
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      cancel: vi.fn(),
      speak: vi.fn(),
    });
    vi.stubGlobal('SpeechSynthesisUtterance', vi.fn());
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
    const create = vi
      .spyOn(daemon, 'bootstrapWorkspace')
      .mockResolvedValue({ agent: { state: { id: 'main' } } } as never);
    renderSetup();
    const user = userEvent.setup();
    await toVoice(user);
    await user.click(screen.getByRole('radio', { name: /Ember/ }));
    await user.click(button(action));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(localStorage.getItem('anima.readAloudVoice')).toBe(stored);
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
    await toAccess(user);
    expect(
      screen.getByRole('textbox', { name: 'Home folder' }),
    ).toHaveAttribute('readonly');
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(bootstrap).not.toHaveBeenCalled();
    expect(daemon.inspectWorkspace).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0]).not.toHaveProperty('settings');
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
    await start(user);
    expect(button('Continue')).toBeEnabled();
    view.rerender(
      <CompanionSetup
        {...props}
        providers={[{ ...providers[0], configured: false }]}
      />,
    );
    expect(button('Continue')).toBeDisabled();
    expect(screen.getByText(/OpenAI is unavailable right now/)).toBeVisible();
  });
});

async function toVoiceFromModel(user: UserEvent) {
  await user.click(button('Continue'));
  await user.click(button('Continue'));
  await user.click(button('Continue'));
  await screen.findByRole('heading', { name: 'Give it a voice.' });
}

describe('CompanionSetup form', () => {
  beforeEach(() => {
    vi.spyOn(daemon, 'getWorkspace').mockResolvedValue(freshWorkspace);
  });

  it('offers only setup and resume at first and keeps the trial on the model step', async () => {
    renderSetup();
    const user = userEvent.setup();
    await waitFor(() => expect(button('Set up Anima')).toBeEnabled());
    expect(screen.getAllByRole('button')).toEqual([
      button('Set up Anima'),
      button('Open workspace'),
    ]);
    expect(button('Open workspace')).toHaveAccessibleDescription(
      'Use your saved settings.',
    );
    await user.tab();
    expect(button('Set up Anima')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(
      screen.getByRole('heading', { name: 'Choose a model' }),
    ).toHaveFocus();
    expect(button('Try a task')).toBeEnabled();
    await user.click(button('Back'));
    expect(screen.queryByRole('button', { name: 'Try a task' })).toBeNull();
  });

  it('exposes named SDK controls and lets the owner change introductions by keyboard', async () => {
    const agent = createAgent();
    renderSetup();
    const user = userEvent.setup();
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
    await user.click(button('Continue'));
    expect(labels()).toEqual(
      expect.arrayContaining([
        'Personality',
        'Memory and context',
        'Your name',
        'Agent name',
      ]),
    );
    const controls = agent.snapshot();
    const choices = [
      ['Personality', 'Quiet'],
      ['Memory and context', 'M.O.T.H.E.R'],
    ].map(([ref, label]) => {
      const item = controls
        .find((entry) => entry.label === ref)
        ?.items?.find((option) => option.label === label);
      expect(item, label).toBeDefined();
      return { ref, action: 'setValue', args: [item!.value] };
    });
    const result = await getConfig().asyncWrapper(() =>
      agent.act({
        steps: [
          { ref: 'Your name', action: 'setValue', args: ['Jo'] },
          ...choices,
        ],
      }),
    );
    expect(result.ok, result.error?.message).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Your name' })).toHaveValue(
      'Jo',
    );
    const quiet = screen.getByRole('radio', { name: 'Quiet' });
    expect(quiet).toBeChecked();
    expect(screen.getByRole('radio', { name: 'M.O.T.H.E.R' })).toBeChecked();
    quiet.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Balanced' })).toBeChecked();
    expect(
      screen.getByRole('heading', { name: 'Introductions' }),
    ).toBeVisible();
    await user.click(button('Continue'));
    expect(labels()).toEqual(
      expect.arrayContaining(['Home folder', 'Back', 'Continue']),
    );
    const folderChange = await getConfig().asyncWrapper(() =>
      agent.act({
        steps: [
          { ref: 'Home folder', action: 'setValue', args: ['/workspace/jo'] },
        ],
      }),
    );
    expect(folderChange.ok, folderChange.error?.message).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Home folder' })).toHaveValue(
      '/workspace/jo',
    );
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
    await toAccess(user);
    await user.click(button('Continue'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Folder check failed');
    expect(alert.closest('.onboarding__body')).toBeNull();
    expect(alert.closest('form')).not.toBeNull();
  });

  it('says what the chosen personality means under the row of choices', async () => {
    renderSetup();
    const user = userEvent.setup();
    await start(user);
    await user.click(button('Continue'));
    expect(
      screen.getByText('Suggests next steps when useful.', {
        selector: '.onboarding__summary',
      }),
    ).toBeVisible();
    await user.click(screen.getByRole('radio', { name: /Driven/ }));
    expect(
      screen.getByText('Takes the lead and explains its thinking.', {
        selector: '.onboarding__summary',
      }),
    ).toBeVisible();
  });
});
