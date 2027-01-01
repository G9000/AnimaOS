import {
  fireEvent,
  act,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { render, renderClosed, row, toggleRow } from '../test/render-open';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ChatGptClient,
  type ApprovalPolicy,
  type ChatGptModelsSnapshot,
} from '@animaos/sdk';

import { toolNamesForProfile } from '../lib/agent-access';
import { lifecyclePreview } from '../test/view-harness';
import {
  daemon,
  type AgentUpdateInput,
  type DaemonProvider,
} from '../lib/daemon-api';
import type { AgentDetail } from '../lib/types';
import { SettingsPanel, type SettingsSection } from './SettingsPanel';

/** The custom tools Permissions shows as chips, in name order. */
const shownTools = () =>
  [...document.querySelectorAll('.access-tool-chip')]
    .map((chip) => chip.textContent ?? '')
    .sort();

// Preview transport/lifecycle are covered by AgentFilesPanel.test.tsx. Keep
// settings focus and save tests independent of an owner network request.
vi.mock('./AgentFilesPanel', () => ({
  AgentFilesPanel: ({ agentId }: { agentId: string }) => (
    <section aria-label="Agent files" data-agent-id={agentId} />
  ),
}));
// The active editor owns its read/save lifecycle, covered in PersonalityEditor.test.tsx.
vi.mock('./personality/PersonalityEditor', () => ({
  PersonalityEditor: ({
    agentId,
    disabled,
    compactProfile = false,
  }: {
    agentId: string;
    disabled: boolean;
    compactProfile?: boolean;
  }) => (
    <section
      aria-label={
        compactProfile ? 'Personality rows' : 'Active personality editor'
      }
      data-agent-id={agentId}
      data-disabled={String(disabled)}
    />
  ),
}));
vi.mock('./personality/PersonalitySettings', () => ({
  PersonalitySettings: () => null,
}));
// Its reads and runs are covered in TaskRegressionPanel.test.tsx.
const comparison = vi.hoisted(() => vi.fn());
vi.mock('./task-regressions/TaskRegressionPanel', () => ({
  TaskRegressionPanel: (props: { agentId: string }) => {
    comparison(props);
    return <section aria-label="Sample tasks" data-agent-id={props.agentId} />;
  },
}));
// WorkspaceContextPanel.test.tsx covers its grant-specific request lifecycle.
vi.mock('./personality/WorkspaceContextPanel', () => ({
  WorkspaceContextPanel: ({ agentId }: { agentId: string }) => (
    <section aria-label="Agent workspace context" data-agent-id={agentId} />
  ),
}));

it('renders the active personality editor instead of editing an inactive legacy prompt', () => {
  renderPanel(agent({ system: 'This can be shadowed by SOUL.md.' }), {
    sections: ['profile'],
  });
  expect(
    screen.getByRole('region', { name: 'Active personality editor' }),
  ).toHaveAttribute('data-agent-id', 'agent-main');
  expect(
    screen.getByRole('region', { name: 'Agent workspace context' }),
  ).toHaveAttribute('data-agent-id', 'agent-main');
  expect(screen.queryByLabelText('System prompt')).not.toBeInTheDocument();
  expect(
    screen.queryByRole('radio', { name: 'Direct & practical' }),
  ).not.toBeInTheDocument();
});

it('reads the sample tasks only once the owner opens them, and closes them for another agent', async () => {
  comparison.mockClear();
  const view = renderClosed(
    <SettingsPanel
      agent={agent()}
      providers={providers}
      saving={false}
      resetting={false}
      saveError={null}
      resetError={null}
      saveSettings={vi.fn(async () => true)}
      resetAgent={vi.fn()}
      sections={['model']}
    />,
  );
  expect(row('Try changes on sample tasks').open).toBe(false);
  expect(comparison).not.toHaveBeenCalled();
  toggleRow('Try changes on sample tasks');
  expect(
    await screen.findByRole('region', { name: 'Sample tasks' }),
  ).toHaveAttribute('data-agent-id', 'agent-main');
  view.rerender(
    <SettingsPanel
      agent={agent({ id: 'agent-next' })}
      providers={providers}
      saving={false}
      resetting={false}
      saveError={null}
      resetError={null}
      saveSettings={vi.fn(async () => true)}
      resetAgent={vi.fn()}
      sections={['model']}
    />,
  );
  expect(row('Try changes on sample tasks').open).toBe(false);
  expect(screen.queryByRole('region', { name: 'Sample tasks' })).toBeNull();
});

const providers: DaemonProvider[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    requiresKey: true,
    configured: true,
    apiKeyEnvs: ['OPENAI_API_KEY'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    requiresKey: true,
    configured: true,
    apiKeyEnvs: ['ANTHROPIC_API_KEY'],
  },
];

// The model page also lists API keys and the side-task model; keep these
// tests independent of those owner reads.
beforeEach(() => {
  vi.spyOn(daemon, 'agentLifecycle').mockResolvedValue(lifecyclePreview);
  vi.spyOn(daemon, 'capabilities').mockResolvedValue({
    schemaVersion: 1,
    tools: [],
    persistence: {
      controlPlane: 'json',
      memory: 'ephemeral',
      executionJournal: false,
    },
    extensions: [],
    limitations: [],
    programmaticTools: {
      status: 'configured',
      mode: 'one_shot',
      interpreterEnvironment: 'ANIMAOS_RS_TOOL_RPC_PYTHON_PATH',
    },
  });
  vi.spyOn(daemon, 'providerKeys').mockResolvedValue({ providers: [] });
  vi.spyOn(daemon, 'sideModel').mockResolvedValue(null);
  vi.spyOn(daemon, 'secondOpinion').mockResolvedValue({
    enabled: false,
    reviewer: { kind: 'same_model' },
  });
  vi.spyOn(daemon.providerCatalog, 'list').mockResolvedValue({ providers: [] });
  vi.spyOn(daemon, 'usageSummary').mockRejectedValue(
    new Error('No fixture usage'),
  );
});

it('grants programmatic chains separately while preserving current custom permissions', async () => {
  const current = agent({ toolNames: ['read_file', 'bash', 'legacy_custom'] });
  const saveSettings = vi.fn(async () => true);
  renderPanel(current, { sections: ['access'], saveSettings });
  const toggle = await screen.findByLabelText('Allow programmatic tool chains');
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() =>
    expect(saveSettings).toHaveBeenCalledWith({
      tools: [...current.toolNames, 'execute_code'],
    }),
  );
  expect(screen.getByText(/One-shot Python is configured/)).toBeVisible();
  expect(screen.queryByText(/ANIMAOS_RS_TOOL_RPC_PYTHON_PATH/)).toBeNull();
});
it('keeps tool chains unavailable without the existing shell grant', async () => {
  vi.mocked(daemon.capabilities).mockResolvedValue({
    schemaVersion: 1,
    tools: [],
    persistence: {
      controlPlane: 'json',
      memory: 'ephemeral',
      executionJournal: false,
    },
    extensions: [],
    limitations: [],
    programmaticTools: {
      status: 'unconfigured',
      mode: 'one_shot',
      interpreterEnvironment: 'ANIMAOS_RS_TOOL_RPC_PYTHON_PATH',
    },
  });
  renderPanel(agent({ toolNames: ['read_file'] }), {
    sections: ['access'],
  });
  expect(
    screen.getByLabelText('Allow programmatic tool chains'),
  ).toBeDisabled();
  await waitFor(() =>
    expect(screen.getByText(/Python is not configured/)).toBeVisible(),
  );
  expect(screen.getByText(/ANIMAOS_RS_TOOL_RPC_PYTHON_PATH/)).toBeVisible();
});
afterEach(() => vi.restoreAllMocks());

it('enables workspace file operations while preserving unrelated grants', async () => {
  const saveSettings = vi.fn(async () => true);
  renderPanel(agent({ toolNames: ['read_file', 'custom_permission'] }), {
    sections: ['access'],
    saveSettings,
  });
  fireEvent.click(
    await screen.findByRole('switch', { name: 'Workspace files' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() =>
    expect(saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.arrayContaining([
          'read_file',
          'custom_permission',
          'write_file',
          'edit_file',
        ]),
      }),
    ),
  );
});

function agent(overrides: Partial<AgentDetail> = {}): AgentDetail {
  return {
    id: 'agent-main',
    name: 'Nova',
    provider: 'openai',
    model: 'gpt-4.1',
    toolNames: toolNamesForProfile('collaborate'),
    created_at_ms: 1,
    status: 'Idle',
    token_usage: {
      prompt_tokens: 1,
      completion_tokens: 2,
      total_tokens: 3,
    },
    system: 'Be precise',
    messages: [],
    ...overrides,
  };
}

function renderPanel(
  currentAgent: AgentDetail,
  overrides: Partial<{
    saving: boolean;
    resetting: boolean;
    saveError: string | null;
    resetError: string | null;
    saveSettings: (patch: AgentUpdateInput) => Promise<boolean>;
    resetAgent: () => void;
    sections: readonly SettingsPanelSection[];
    isMainAgent: boolean;
    approvalPolicy: ApprovalPolicy | null;
  }> = {},
) {
  const props = {
    agent: currentAgent,
    providers,
    saving: false,
    resetting: false,
    saveError: null,
    resetError: null,
    saveSettings: vi.fn(async () => true),
    resetAgent: vi.fn(),
    // Every part at once, so access and the built-in tool abilities that
    // live on the Tools page can be checked together.
    sections: ['profile', 'model', 'access'] as const,
    ...overrides,
  };

  const view = render(<SettingsPanel {...props} />);
  return { ...view, props };
}

describe('Windows desktop access', () => {
  const observe = () =>
    screen.getByRole('checkbox', { name: 'Read a selected window' });
  const actOnWindow = () =>
    screen.getByRole('checkbox', { name: 'Interact with window controls' });
  async function enableDesktop() {
    const inventory = await daemon.capabilities();
    vi.mocked(daemon.capabilities).mockResolvedValue({
      ...inventory,
      runtime: {
        instanceId: 'windows',
        observedAtMs: 1,
        daemonVersion: '1.0',
        desktopAvailable: true,
        pdfPages: { version: 1 },
        images: {
          ledgerVersion: 1,
          observationVersion: 1,
          configuration: { state: 'unknown', reason: 'test' },
        },
        limits: '',
      },
    });
  }

  it('keeps desktop actions separate from observing, browsing and running programs', async () => {
    await enableDesktop();
    const user = userEvent.setup();
    const saveSettings = vi.fn(async () => true);
    const toolNames = ['read_file', 'browser_act', 'app_start', 'legacy'];
    renderPanel(agent({ permissionMode: 'custom', toolNames }), {
      sections: ['access'],
      saveSettings,
    });
    await waitFor(() => expect(observe()).toBeEnabled());
    expect(observe()).not.toBeChecked();
    expect(actOnWindow()).toBeDisabled();
    expect(observe().closest('[data-agent-hidden]')).toBeTruthy();
    observe().focus();
    await user.keyboard('[Space]');
    expect(observe()).toBeChecked();
    expect(actOnWindow()).not.toBeChecked();
    actOnWindow().focus();
    await user.keyboard('[Space]');
    expect(actOnWindow()).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({
      permissionMode: 'custom',
      tools: [...toolNames, 'desktop_observe', 'desktop_act'],
    });
  });

  it('does not activate a dormant action grant when enabling window reading', async () => {
    await enableDesktop();
    const saveSettings = vi.fn(async () => true);
    renderPanel(
      agent({
        permissionMode: 'custom',
        toolNames: ['read_file', 'desktop_act'],
      }),
      { sections: ['access'], saveSettings },
    );
    await screen.findByText(/Turn off window interaction/);
    expect(observe()).toBeDisabled();
    expect(actOnWindow()).toBeEnabled();
    fireEvent.click(actOnWindow());
    await waitFor(() => expect(observe()).toBeEnabled());
    fireEvent.click(observe());
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({
      permissionMode: 'custom',
      tools: ['read_file', 'desktop_observe'],
    });
  });

  it('allows revocation on an older daemon and removes dependent actions', async () => {
    const saveSettings = vi.fn(async () => true);
    renderPanel(
      agent({
        permissionMode: 'custom',
        toolNames: ['browser_act', 'desktop_act', 'desktop_observe'],
      }),
      { sections: ['access'], saveSettings },
    );
    await screen.findByText(/Desktop access is unavailable/);
    fireEvent.click(observe());
    expect(observe()).toBeDisabled();
    expect(actOnWindow()).toBeDisabled();
    expect(actOnWindow()).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({
      permissionMode: 'custom',
      tools: ['browser_act'],
    });
  });

  it('does not offer desktop access to a helper or with a command block', async () => {
    await enableDesktop();
    const helper = renderPanel(agent({ workspaceRole: 'helper' }), {
      sections: ['access'],
    });
    expect(screen.queryByLabelText('Read a selected window')).toBeNull();
    helper.unmount();
    renderPanel(agent({ permissionMode: 'custom' }), {
      sections: ['access'],
      approvalPolicy: {
        write: 'ask',
        exec: 'deny',
        network: 'ask',
        delegate: 'ask',
      },
    });
    await screen.findByText(/Your command policy blocks desktop access/);
    expect(observe()).toBeDisabled();
    expect(actOnWindow()).toBeDisabled();
  });
});

describe('talking with other agents', () => {
  const talkTools = [
    'list_workspace_agents',
    'send_message',
    'broadcast_message',
    'delegate_to_agent',
  ];
  const talkToggle = () =>
    screen.getByRole('checkbox', { name: 'Allow talking with other agents' });

  it('is off for every access level and grants the whole peer set', async () => {
    const original = ['read_file', 'legacy_custom'];
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    renderPanel(agent({ toolNames: original }), {
      saveSettings,
      sections: ['access'],
    });
    expect(talkToggle()).not.toBeChecked();
    fireEvent.click(talkToggle());
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(saveSettings).toHaveBeenCalledWith({
        tools: [...original, ...talkTools],
      }),
    );
    for (const profile of ['observe', 'collaborate', 'operate'] as const) {
      for (const tool of talkTools)
        expect(toolNamesForProfile(profile)).not.toContain(tool);
    }
  });

  it('revokes the peer set and keeps unrelated grants', async () => {
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    renderPanel(agent({ toolNames: ['read_file', ...talkTools] }), {
      saveSettings,
      sections: ['access'],
    });
    expect(talkToggle()).toBeChecked();
    fireEvent.click(talkToggle());
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(saveSettings).toHaveBeenCalledWith({
        tools: ['read_file'],
      }),
    );
  });
});

describe('workflow chat permissions', () => {
  const workflowTools = ['create_workflow', 'list_workflows'];
  const workflowToggle = () =>
    screen.getByRole('checkbox', { name: 'Allow workflows in chat' });

  it('defaults off and grants exactly the workflow pair while preserving custom permissions', async () => {
    const original = ['read_file', 'legacy_custom', 'web_search'];
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    renderPanel(agent({ toolNames: original }), {
      saveSettings,
      sections: ['access'],
    });
    expect(workflowToggle()).not.toBeChecked();
    fireEvent.click(workflowToggle());
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(saveSettings).toHaveBeenCalledWith({
        tools: [...original, ...workflowTools],
      }),
    );
    for (const profile of ['observe', 'collaborate', 'operate'] as const) {
      expect(toolNamesForProfile(profile)).not.toContain('create_workflow');
      expect(toolNamesForProfile(profile)).not.toContain('list_workflows');
    }
  });

  it('revokes both workflow grants and preserves unrelated grants', async () => {
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    renderPanel(
      agent({ toolNames: ['legacy_custom', ...workflowTools, 'read_file'] }),
      {
        saveSettings,
        sections: ['access'],
      },
    );
    expect(workflowToggle()).toBeChecked();
    fireEvent.click(workflowToggle());
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(saveSettings).toHaveBeenCalledWith({
        tools: ['legacy_custom', 'read_file'],
      }),
    );
  });

  it.each([false, true])(
    'keeps an explicitly enabled workflow draft when returning to Custom (stored: %s)',
    async (stored) => {
      const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
      renderPanel(
        agent({
          toolNames: [
            ...toolNamesForProfile('collaborate'),
            ...(stored ? workflowTools : []),
          ],
        }),
        {
          saveSettings,
          sections: ['access'],
        },
      );
      expect(
        screen.getByRole('radio', { name: /^Custom.*Legacy/ }),
      ).not.toBeChecked();
      if (!stored) fireEvent.click(workflowToggle());
      fireEvent.click(screen.getByRole('radio', { name: /^Read only/ }));
      fireEvent.click(screen.getByRole('radio', { name: /^Custom/ }));
      expect(workflowToggle()).toBeChecked();
      fireEvent.click(screen.getByLabelText('Allow removing saved facts'));
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() =>
        expect(saveSettings).toHaveBeenCalledWith({
          permissionMode: 'custom',
          tools: [
            ...toolNamesForProfile('collaborate'),
            ...workflowTools,
            'memory_remove',
          ],
        }),
      );
    },
  );

  it.each(workflowTools)(
    'preserves a partial %s grant on unrelated saves without completing the pair',
    async (partial) => {
      const original = [
        ...toolNamesForProfile('collaborate'),
        partial,
        'legacy_custom',
      ];
      const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
      renderPanel(agent({ toolNames: original }), { saveSettings });
      expect(workflowToggle()).not.toBeChecked();
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Workflow Nova' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() =>
        expect(saveSettings).toHaveBeenLastCalledWith({
          name: 'Workflow Nova',
        }),
      );
      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Allow removing saved facts' }),
      );
      fireEvent.click(
        screen.getByRole('button', { name: /^(Save changes|Saved)$/ }),
      );
      await waitFor(() =>
        expect(saveSettings).toHaveBeenLastCalledWith({
          name: 'Workflow Nova',
          tools: [...original, 'memory_remove'],
        }),
      );
    },
  );

  it.each(workflowTools)(
    'keeps a partial %s until a named mode is deliberately saved',
    async (partial) => {
      const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
      renderPanel(
        agent({ toolNames: [...toolNamesForProfile('collaborate'), partial] }),
        { saveSettings, sections: ['access'] },
      );
      expect(workflowToggle()).not.toBeChecked();
      fireEvent.click(screen.getByRole('radio', { name: /^Read only/ }));
      expect(screen.queryByLabelText('Allow workflows in chat')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() =>
        expect(saveSettings).toHaveBeenCalledWith({
          permissionMode: 'read_only',
        }),
      );
    },
  );

  it.each(workflowTools)(
    'completes a partial %s grant only after opting in',
    async (partial) => {
      const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
      renderPanel(agent({ toolNames: ['legacy_custom', partial] }), {
        saveSettings,
        sections: ['access'],
      });
      expect(workflowToggle()).not.toBeChecked();
      fireEvent.click(workflowToggle());
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() =>
        expect(saveSettings).toHaveBeenCalledWith({
          tools: [
            'legacy_custom',
            partial,
            ...workflowTools.filter((tool) => tool !== partial),
          ],
        }),
      );
    },
  );

  it('can revoke a partial grant by toggling on and back off', async () => {
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    renderPanel(agent({ toolNames: ['legacy_custom', 'create_workflow'] }), {
      saveSettings,
      sections: ['access'],
    });
    fireEvent.click(workflowToggle());
    fireEvent.click(workflowToggle());
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(saveSettings).toHaveBeenCalledWith({
        tools: ['legacy_custom'],
      }),
    );
  });

  it('disables workflow permissions for helpers', () => {
    renderPanel(agent({ workspaceRole: 'helper' }), {
      sections: ['access'],
    });
    expect(workflowToggle()).toBeDisabled();
  });

  it('reseeds workflow drafts on stored tool changes and agent changes', () => {
    const original = agent({ toolNames: ['read_file'] });
    const view = renderPanel(original, { sections: ['access'] });
    fireEvent.click(workflowToggle());
    view.rerender(
      <SettingsPanel
        {...view.props}
        agent={{ ...original, toolNames: ['read_file', 'create_workflow'] }}
      />,
    );
    expect(workflowToggle()).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'No changes' })).toBeDisabled();
    view.rerender(
      <SettingsPanel
        {...view.props}
        agent={agent({
          id: 'another-agent',
          toolNames: [...toolNamesForProfile('observe'), ...workflowTools],
        })}
      />,
    );
    expect(workflowToggle()).toBeChecked();
    expect(
      screen.getByRole('radio', { name: /^Custom.*Legacy/ }),
    ).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'No changes' })).toBeDisabled();
  });
});

describe('model resilience settings', () => {
  it('saves fallback models through the agent update, and shows keys and the side-task model', async () => {
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    renderPanel(
      agent({
        fallbacks: [{ provider: 'anthropic', model: 'claude-haiku-4-5' }],
      }),
      { saveSettings, sections: ['model'] },
    );
    expect(row('API keys')).toBeVisible();
    expect(row('Side-task model')).toBeVisible();
    expect(screen.getByLabelText('Fallback 1 model')).toHaveValue(
      'claude-haiku-4-5',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove fallback 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save fallbacks' }));
    await waitFor(() =>
      expect(saveSettings).toHaveBeenCalledWith({ fallbacks: [] }),
    );
  });
  it('drops an unsaved fallback draft when another agent is shown', async () => {
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    const { rerender, props } = renderPanel(agent({ id: 'agent-a' }), {
      saveSettings,
      sections: ['model'],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add fallback' }));
    expect(screen.getByLabelText('Fallback 1 model')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Save fallbacks' }),
    ).toBeEnabled();

    rerender(
      <SettingsPanel
        {...props}
        sections={['model']}
        agent={agent({ id: 'agent-b', name: 'Bo' })}
      />,
    );
    expect(screen.queryByLabelText('Fallback 1 model')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Save fallbacks' }),
    ).toBeDisabled();
    expect(saveSettings).not.toHaveBeenCalled();
  });
});

describe('m83 independent owner web permissions', () => {
  it('recommends Operate without assigning it to a legacy agent', () => {
    renderPanel(agent({ toolNames: toolNamesForProfile('operate') }));
    expect(
      screen.getByRole('radio', { name: /^Custom.*Legacy/ }),
    ).not.toBeChecked();
    expect(
      screen.getByRole('radio', { name: /^Operate.*Recommended/ }),
    ).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'No changes' })).toBeDisabled();
  });

  it('sends a named mode alone even with a pending Custom edit', async () => {
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    renderPanel(agent({ toolNames: ['read_file'] }), { saveSettings });
    fireEvent.click(screen.getByLabelText('Allow web search'));
    fireEvent.click(screen.getByRole('radio', { name: /^Full access/ }));
    expect(
      screen.getByText(/your (operating system|computer) account.*network/i),
    ).toBeVisible();
    expect(
      screen.getByText(/all available tools on connected MCP servers/i),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({
      permissionMode: 'full_access',
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['Allow web search', 'web_search', 'Allow web page reads'],
    ['Allow web page reads', 'web_fetch', 'Allow web search'],
  ])(
    'saves only the explicitly selected %s grant without probing the network',
    async (label, tool, otherLabel) => {
      const network = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('No network in owner settings'));
      const original = ['read_file', 'custom_permission', 'custom_search'];
      const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
      renderPanel(agent({ toolNames: original }), { saveSettings });
      const selected = screen.getByRole('checkbox', { name: label });
      expect(selected).not.toBeChecked();
      expect(
        screen.getByRole('checkbox', { name: otherLabel }),
      ).not.toBeChecked();
      fireEvent.click(selected);
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() =>
        expect(saveSettings).toHaveBeenCalledWith({
          tools: [...original, tool],
        }),
      );
      expect(network).not.toHaveBeenCalled();
      expect(
        screen.getByRole('checkbox', { name: otherLabel }),
      ).not.toBeChecked();
      expect(screen.getByText(/anonymous public service/i)).toBeVisible();
      expect(screen.getByText(/rate.limit/i)).toBeVisible();
    },
  );

  it('recognizes stored optional grants without widening profiles and preserves custom grants on unrelated saves', async () => {
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    const original = [
      ...toolNamesForProfile('collaborate'),
      'web_search',
      'web_fetch',
    ];
    const view = renderPanel(agent({ toolNames: original }), { saveSettings });
    expect(
      screen.getByRole('radio', { name: /^Custom.*Legacy/ }),
    ).not.toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'Allow web search' }),
    ).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'Allow web page reads' }),
    ).toBeChecked();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Nova with search' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(saveSettings).toHaveBeenCalledWith({ name: 'Nova with search' }),
    );
    expect(saveSettings.mock.calls[0][0]).not.toHaveProperty('tools');
    view.rerender(
      <SettingsPanel
        {...view.props}
        agent={agent({ toolNames: ['custom_permission', 'web_search'] })}
      />,
    );
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Allow web page reads' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: /^(Save changes|Saved)$/ }),
    );
    await waitFor(() =>
      expect(saveSettings).toHaveBeenLastCalledWith({
        tools: ['custom_permission', 'web_search', 'web_fetch'],
      }),
    );
    for (const profile of ['observe', 'collaborate'] as const) {
      expect(toolNamesForProfile(profile)).not.toContain('web_search');
    }
    expect(toolNamesForProfile('operate')).toContain('web_search');
    for (const profile of ['observe', 'collaborate', 'operate'] as const) {
      expect(toolNamesForProfile(profile)).not.toContain('web_fetch');
    }
  });

  it('replaces web grants through a named mode and resets drafts on agent changes', async () => {
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    const view = renderPanel(
      agent({ toolNames: ['custom_permission', 'web_search', 'web_fetch'] }),
      { saveSettings },
    );
    fireEvent.click(screen.getByRole('radio', { name: /^Read only/ }));
    expect(screen.queryByLabelText('Allow web search')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(saveSettings).toHaveBeenCalledWith({
        permissionMode: 'read_only',
      }),
    );
    view.rerender(
      <SettingsPanel
        {...view.props}
        agent={agent({ id: 'next-agent', toolNames: ['web_fetch'] })}
      />,
    );
    expect(
      screen.getByRole('checkbox', { name: 'Allow web search' }),
    ).not.toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'Allow web page reads' }),
    ).toBeChecked();
    expect(
      screen.getByRole('button', { name: /^(No changes|Saved)$/ }),
    ).toBeDisabled();
  });

  it('retains failed grant drafts and locks the web controls during save and reset', async () => {
    const view = renderPanel(agent(), {
      saveSettings: vi.fn(async () => false),
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Allow web search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    view.rerender(
      <SettingsPanel {...view.props} saveError="Grant save failed" />,
    );
    expect(
      screen.getByRole('checkbox', { name: 'Allow web search' }),
    ).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'Allow web page reads' }),
    ).not.toBeChecked();
    expect(view.props.agent.toolNames).not.toContain('web_search');
    for (const busy of [{ saving: true }, { resetting: true }]) {
      view.rerender(<SettingsPanel {...view.props} {...busy} />);
      expect(
        screen.getByRole('checkbox', { name: 'Allow web search' }),
      ).toBeDisabled();
      expect(
        screen.getByRole('checkbox', { name: 'Allow web page reads' }),
      ).toBeDisabled();
    }
  });
});

describe('M49 Settings subscription models', () => {
  function metadata(
    overrides: Partial<ChatGptModelsSnapshot> = {},
  ): ChatGptModelsSnapshot {
    return {
      state: 'ready',
      connectionRevision: 'connection-a',
      catalogRevision: 'catalog-a',
      fetchedAtMs: Date.now(),
      expiresAtMs: Date.now() + 300_000,
      models: [{ id: 'synthetic-model-a' }],
      error: null,
      ...overrides,
    };
  }
  beforeEach(() => {
    vi.spyOn(ChatGptClient.prototype, 'status').mockResolvedValue({
      connected: true,
      accountId: 'synthetic-account',
      planType: null,
      login: null,
      error: null,
    });
    vi.spyOn(ChatGptClient.prototype, 'models').mockResolvedValue(metadata());
    vi.spyOn(ChatGptClient.prototype, 'refreshModels').mockResolvedValue(
      metadata(),
    );
  });
  afterEach(() => vi.restoreAllMocks());

  it('m49_chatgpt_models_settings_keeps_saved_model_dirty_fields_and_grants_during_refresh', async () => {
    const external = `mcp_${'1'.repeat(32)}_${'a'.repeat(16)}`;
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    const user = userEvent.setup();
    renderPanel(
      agent({
        provider: 'chatgpt',
        model: 'Saved.Exact/Model',
        toolNames: ['read_file', external, 'browser_observe'],
      }),
      { saveSettings },
    );
    await screen.findByText(/Received model metadata/);
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue(
      'Saved.Exact/Model',
    );
    expect(screen.getByRole('button', { name: 'No changes' })).toBeDisabled();
    let complete!: (value: ChatGptModelsSnapshot) => void;
    vi.mocked(ChatGptClient.prototype.refreshModels).mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Refresh models' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Unsaved name' },
    });
    await act(async () =>
      complete(metadata({ models: [{ id: 'different-model' }] })),
    );
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(
      'Unsaved name',
    );
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue(
      'Saved.Exact/Model',
    );
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({
      name: 'Unsaved name',
    });
    expect(saveSettings.mock.calls[0][0]).not.toHaveProperty('tools');
    expect(saveSettings.mock.calls[0][0]).not.toHaveProperty('model');
  });

  it('m49_chatgpt_models_settings_clears_only_new_subscription_default_and_retains_api_defaults', async () => {
    const user = userEvent.setup();
    const view = renderPanel(agent());
    view.rerender(
      <SettingsPanel
        {...view.props}
        providers={[
          ...providers,
          {
            id: 'chatgpt',
            label: 'ChatGPT subscription',
            configured: true,
            requiresKey: false,
            apiKeyEnvs: [],
          },
        ]}
      />,
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Provider' }),
      'chatgpt',
    );
    await screen.findByText(/Received model metadata/);
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Model' }),
      '__custom__',
    );
    await user.type(
      screen.getByRole('textbox', { name: 'Custom model' }),
      'Owner.Custom/Exact',
    );
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(view.props.saveSettings).toHaveBeenCalledWith({
      provider: 'chatgpt',
      model: 'Owner.Custom/Exact',
    });
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Provider' }),
      'openai',
    );
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue(
      'gpt-4o',
    );
    expect(ChatGptClient.prototype.refreshModels).not.toHaveBeenCalled();
  });

  it('m49_chatgpt_models_settings_auth_and_owner_changes_fence_late_refresh_without_losing_custom_draft', async () => {
    const user = userEvent.setup();
    const view = renderPanel(
      agent({ provider: 'chatgpt', model: 'Saved.Exact' }),
    );
    await screen.findByText(/Received model metadata/);
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Model' }),
      '__custom__',
    );
    await user.type(
      screen.getByRole('textbox', { name: 'Custom model' }),
      'Unsaved.Custom',
    );
    let complete!: (value: ChatGptModelsSnapshot) => void;
    vi.mocked(ChatGptClient.prototype.refreshModels).mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Refresh models' }));
    vi.mocked(ChatGptClient.prototype.models).mockResolvedValue(
      metadata({
        state: 'disconnected',
        models: [],
        connectionRevision: null,
        catalogRevision: null,
      }),
    );
    vi.spyOn(ChatGptClient.prototype, 'disconnect').mockResolvedValue({
      connected: false,
      accountId: null,
      planType: null,
      login: null,
      error: null,
    });
    await user.click(
      screen.getByRole('button', { name: 'Disconnect ChatGPT' }),
    );
    await screen.findByText(/Connect ChatGPT to refresh model metadata/);
    expect(screen.getByRole('textbox', { name: 'Custom model' })).toHaveValue(
      'Unsaved.Custom',
    );
    view.rerender(
      <SettingsPanel
        {...view.props}
        agent={agent({
          id: 'agent-b',
          name: 'Other owner',
          provider: 'chatgpt',
          model: 'Other.Exact',
        })}
      />,
    );
    await act(async () =>
      complete(metadata({ models: [{ id: 'old-account-model' }] })),
    );
    // Switching agents shows the new identity.
    expect(
      await screen.findByRole('heading', { name: 'Other owner' }),
    ).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(
      'Other owner',
    );
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue(
      'Other.Exact',
    );
    expect(
      screen.queryByRole('option', { name: 'old-account-model' }),
    ).not.toBeInTheDocument();
    expect(ChatGptClient.prototype.refreshModels).toHaveBeenCalledOnce();
    expect(view.props.saveSettings).not.toHaveBeenCalled();
  });
});

describe('SettingsPanel access', () => {
  it('M41_opt_in_adds_only_conversation_window_read_and_preserves_custom_grants', async () => {
    const user = userEvent.setup();
    const currentTools = [
      'read_file',
      'search_conversations',
      'memory_remove',
      'legacy_workspace_tool',
      'connected_search',
    ];
    const saveSettings = vi.fn(async () => true);
    renderPanel(agent({ toolNames: currentTools }), {
      saveSettings,
      sections: ['access'],
    });
    await user.click(screen.getByText('Specific permissions'));

    const allowHistoryRead = screen.getByRole('checkbox', {
      name: 'Allow reading conversation context',
    });
    expect(allowHistoryRead).not.toBeChecked();
    await user.click(allowHistoryRead);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(saveSettings).toHaveBeenCalledWith({
      tools: [...currentTools, 'read_conversation_window'],
    });
  });

  it('M41_opt_out_removes_only_conversation_window_read_from_mixed_grants', async () => {
    const user = userEvent.setup();
    const currentTools = [
      'read_file',
      'search_conversations',
      'read_conversation_window',
      'memory_remove',
      'legacy_workspace_tool',
    ];
    const saveSettings = vi.fn(async () => true);
    renderPanel(agent({ toolNames: currentTools }), {
      saveSettings,
      sections: ['access'],
    });
    await user.click(screen.getByText('Specific permissions'));

    const allowHistoryRead = screen.getByRole('checkbox', {
      name: 'Allow reading conversation context',
    });
    expect(allowHistoryRead).toBeChecked();
    await user.click(allowHistoryRead);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(saveSettings).toHaveBeenCalledWith({
      tools: currentTools.filter((tool) => tool !== 'read_conversation_window'),
    });
  });

  describe('helper recall grants', () => {
    it.each([
      { stored: true, draft: true },
      { stored: true, draft: false },
      { stored: false, draft: false },
      { stored: false, draft: true },
    ])(
      'preserves recall reading from stored $stored to draft $draft',
      async ({ stored, draft }) => {
        const user = userEvent.setup();
        const saveSettings = vi.fn(async () => true);
        renderPanel(
          agent({
            toolNames: toolNamesForProfile('observe').filter(
              (tool) => tool !== 'read_conversation_window' || stored,
            ),
          }),
          {
            saveSettings,
            isMainAgent: false,
            sections: ['access'],
          },
        );
        await user.click(screen.getByText('Specific permissions'));
        const allowHistoryRead = screen.getByRole('checkbox', {
          name: 'Allow reading conversation context',
        });
        expect(allowHistoryRead).toHaveProperty('checked', stored);
        if (stored !== draft) await user.click(allowHistoryRead);

        for (const profileLabel of [
          /^Edit files/,
          /^Run commands/,
          /^Look only/,
        ]) {
          await user.click(screen.getByRole('radio', { name: profileLabel }));
          expect(allowHistoryRead).toHaveProperty('checked', draft);
        }
        await user.click(screen.getByRole('radio', { name: /^Edit files/ }));
        await user.click(screen.getByRole('button', { name: 'Save changes' }));
        expect(saveSettings).toHaveBeenCalledWith({
          tools: toolNamesForProfile('collaborate').filter(
            (tool) => tool !== 'read_conversation_window' || draft,
          ),
        });
      },
    );
  });

  it('recall reading remains disabled for generated helpers through profile changes', async () => {
    const user = userEvent.setup();
    const saveSettings = vi.fn(async () => true);
    renderPanel(agent({ workspaceRole: 'helper', toolNames: ['read_file'] }), {
      sections: ['access'],
      saveSettings,
    });
    await user.click(screen.getByText('Specific permissions'));
    const allowHistoryRead = screen.getByRole('checkbox', {
      name: 'Allow reading conversation context',
    });
    expect(allowHistoryRead).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: /^Edit files/ }));
    expect(allowHistoryRead).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({
      tools: toolNamesForProfile('collaborate').filter(
        (tool) => tool !== 'read_conversation_window',
      ),
    });
  });

  it('M41_failed_save_keeps_conversation_read_draft_without_changing_the_agent', async () => {
    const user = userEvent.setup();
    const currentAgent = agent({
      toolNames: ['read_file', 'legacy_workspace_tool'],
    });
    const saveSettings = vi.fn(async () => false);
    const view = renderPanel(currentAgent, {
      saveSettings,
      sections: ['access'],
    });
    await user.click(screen.getByText('Specific permissions'));
    const allowHistoryRead = screen.getByRole('checkbox', {
      name: 'Allow reading conversation context',
    });

    await user.click(allowHistoryRead);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    view.rerender(
      <SettingsPanel {...view.props} saveError="Unsupported tool" />,
    );

    expect(saveSettings).toHaveBeenCalledWith({
      tools: [...currentAgent.toolNames, 'read_conversation_window'],
    });
    expect(allowHistoryRead).toBeChecked();
    expect(currentAgent.toolNames).not.toContain('read_conversation_window');
    expect(screen.getByRole('alert')).toHaveTextContent('Unsupported tool');
  });

  it('M41_helper_cannot_enable_conversation_history_read', () => {
    renderPanel(
      agent({
        workspaceRole: 'helper',
        toolNames: ['read_file'],
      }),
      { sections: ['access'] },
    );
    fireEvent.click(screen.getByText('Specific permissions'));
    const allowHistoryRead = screen.getByRole('checkbox', {
      name: 'Allow reading conversation context',
    });
    expect(allowHistoryRead).not.toBeChecked();
    expect(allowHistoryRead).toBeDisabled();
  });

  it('M34_opt_in_adds_only_memory_consolidate_and_preserves_existing_custom_grants', async () => {
    const user = userEvent.setup();
    const currentTools = [
      'read_file',
      'memory_remove',
      'legacy_workspace_tool',
      'connected_search',
      'list_dir',
      'web_fetch',
    ];
    const saveSettings = vi.fn(async () => true);
    renderPanel(agent({ toolNames: currentTools }), { saveSettings });

    const consolidateFacts = screen.getByRole('checkbox', {
      name: 'Allow consolidating saved facts',
    });
    expect(consolidateFacts).not.toBeChecked();
    await user.click(consolidateFacts);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(saveSettings).toHaveBeenCalledWith({
      tools: [...currentTools, 'memory_consolidate'],
    });
  });

  it('M46_browser_grants_are_separate_and_preserve_neighbors_and_partial_browser_access', async () => {
    const user = userEvent.setup();
    const currentTools = [
      'read_file',
      'legacy_workspace_tool',
      'browser_observe',
    ];
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    renderPanel(agent({ toolNames: currentTools }), { saveSettings });
    expect(
      screen.getByRole('checkbox', { name: 'Allow browser observation' }),
    ).toBeChecked();
    const navigate = screen.getByRole('checkbox', {
      name: 'Allow browser navigation',
    });
    expect(navigate).not.toBeChecked();
    await user.click(navigate);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    const tools = saveSettings.mock.calls[0][0].tools ?? [];
    expect([...tools].sort()).toEqual(
      [...currentTools, 'browser_navigate'].sort(),
    );
    expect(tools).not.toContain('browser_act');
    expect(tools).not.toContain('browser_transfer');
  });

  it('M34_opt_out_removes_only_memory_consolidate_from_a_mixed_grant_set', async () => {
    const user = userEvent.setup();
    const currentTools = [
      'read_file',
      'memory_remove',
      'memory_consolidate',
      'legacy_workspace_tool',
      'list_dir',
    ];
    const saveSettings = vi.fn(async () => true);
    renderPanel(agent({ toolNames: currentTools }), { saveSettings });

    const consolidateFacts = screen.getByRole('checkbox', {
      name: 'Allow consolidating saved facts',
    });
    expect(consolidateFacts).toBeChecked();
    await user.click(consolidateFacts);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(saveSettings).toHaveBeenCalledWith({
      tools: currentTools.filter((tool) => tool !== 'memory_consolidate'),
    });
  });

  it('keeps legacy commands restricted when editing only an unrelated grant', () => {
    const current = agent({ toolNames: ['bash', 'read_file'] });
    const saveSettings = vi.fn(async () => true);
    renderPanel(current, { sections: ['access'], saveSettings });
    expect(
      screen.getByRole('radio', { name: /^Custom.*Legacy/ }),
    ).not.toBeChecked();
    fireEvent.click(screen.getByLabelText('Allow removing saved facts'));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({
      tools: ['bash', 'read_file', 'memory_remove'],
    });
  });

  it('needs an explicit choice to activate legacy command grants, and explains existing automatic approvals', () => {
    const current = agent({ toolNames: ['bash', 'read_file'] });
    const approvalPolicy = {
      write: 'ask',
      exec: 'allow',
      network: 'deny',
      delegate: 'ask',
    } as const;
    const saveSettings = vi.fn(async () => true);
    renderPanel(current, {
      sections: ['access'],
      approvalPolicy,
      saveSettings,
    });
    expect(
      screen.queryByRole('radiogroup', {
        name: 'Default decision for Runs commands',
      }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'No changes' })).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: /^Custom/ }));
    expect(
      screen.getByText(/granted programs can run with your computer account/i),
    ).toBeVisible();
    expect(
      screen.getByText(/your rules allow commands without asking/i),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({
      permissionMode: 'custom',
      tools: current.toolNames,
    });
  });

  it('updates only changed class decisions when a newer saved policy arrives', () => {
    const current = agent({
      permissionMode: 'custom',
      toolNames: ['read_file', 'unknown_custom', 'browser_observe'],
    });
    const approvalPolicy = {
      write: 'allow',
      exec: 'ask',
      network: 'allow',
      delegate: 'ask',
    } as const;
    const saveSettings = vi.fn(async () => true);
    const view = renderPanel(current, {
      sections: ['access'],
      approvalPolicy,
      saveSettings,
    });
    const exec = screen.getByRole('radiogroup', {
      name: 'Default decision for Runs commands',
    });
    fireEvent.click(within(exec).getByRole('radio', { name: 'Block' }));
    const updated = { ...approvalPolicy, network: 'deny' } as const;
    view.rerender(<SettingsPanel {...view.props} approvalPolicy={updated} />);
    const delegation = screen.getByRole('radiogroup', {
      name: 'Default decision for Asks other agents',
    });
    fireEvent.click(within(delegation).getByRole('radio', { name: 'Block' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({
      permissionMode: 'custom',
      tools: current.toolNames,
      permissionPolicy: { ...updated, exec: 'deny', delegate: 'deny' },
    });
  });

  it('avoids granting restricted helper tools via a whole tool group', () => {
    const current = agent({ workspaceRole: 'helper', toolNames: [] });
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    renderPanel(current, { sections: ['access'], saveSettings });
    expect(screen.queryByRole('radio', { name: /^Full access/ })).toBeNull();
    for (const name of [
      'Team coordination',
      'Connected work',
      'Apps & terminals',
      'Research',
    ]) {
      fireEvent.click(screen.getByRole('switch', { name }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const patch = saveSettings.mock.calls[0][0];
    expect(patch).not.toHaveProperty('permissionMode');
    for (const tool of [
      'read_conversation_window',
      'spawn_helper_async',
      'create_workflow',
      'execute_code',
      'execution_run',
      'delegate_to_agent',
      'connected_search',
    ]) {
      expect(patch.tools).not.toContain(tool);
    }
  });

  it('preserves the exact tool list and class decisions when Custom is saved', async () => {
    const current = agent({
      permissionMode: 'operate',
      toolNames: ['read_file', 'bash', 'browser_observe'],
    });
    const approvalPolicy = {
      write: 'allow',
      exec: 'ask',
      network: 'deny',
      delegate: 'ask',
    } as const;
    const saveSettings = vi.fn(async () => true);
    renderPanel(current, {
      sections: ['access'],
      approvalPolicy,
      saveSettings,
    });
    fireEvent.click(screen.getByRole('radio', { name: /^Custom/ }));
    const exec = screen.getByRole('radiogroup', {
      name: 'Default decision for Runs commands',
    });
    expect(
      within(exec).getByRole('radio', { name: 'Ask me first' }),
    ).toBeChecked();
    fireEvent.click(within(exec).getByRole('radio', { name: 'Block' }));
    fireEvent.click(screen.getByText('Specific permissions'));
    fireEvent.click(screen.getByLabelText('Allow consolidating saved facts'));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({
      permissionMode: 'custom',
      tools: [...current.toolNames, 'memory_consolidate'],
      permissionPolicy: { ...approvalPolicy, exec: 'deny' },
    });
  });

  it('keeps the saved class policy when only the tool list changes', () => {
    const current = agent({
      permissionMode: 'read_only',
      toolNames: ['read_file', 'browser_observe'],
    });
    const saveSettings = vi.fn(async () => true);
    renderPanel(current, { sections: ['access'], saveSettings });
    expect(screen.getByText(/switches .* to Custom/i)).toBeVisible();
    fireEvent.click(screen.getByLabelText('Allow web search'));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({
      permissionMode: 'custom',
      tools: [...current.toolNames, 'web_search'],
    });
  });

  it('M34_failed_save_keeps_the_consolidation_draft_without_changing_the_agent_grant', async () => {
    const user = userEvent.setup();
    const currentAgent = agent({
      toolNames: ['read_file', 'legacy_workspace_tool'],
    });
    const saveSettings = vi.fn(async () => false);
    const view = renderPanel(currentAgent, { saveSettings });

    const consolidateFacts = screen.getByRole('checkbox', {
      name: 'Allow consolidating saved facts',
    });
    await user.click(consolidateFacts);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    view.rerender(
      <SettingsPanel {...view.props} saveError="Unsupported tool" />,
    );

    expect(saveSettings).toHaveBeenCalledWith({
      tools: [...currentAgent.toolNames, 'memory_consolidate'],
    });
    expect(consolidateFacts).toBeChecked();
    expect(currentAgent.toolNames).not.toContain('memory_consolidate');
    expect(screen.getByRole('alert')).toHaveTextContent('Unsupported tool');
  });

  it('memory_removal explicitly adds only the opt-in to a custom tool set', async () => {
    const user = userEvent.setup();
    const currentTools = [
      'read_file',
      'legacy_workspace_tool',
      'connected_search',
      'list_dir',
      'web_fetch',
    ];
    const saveSettings = vi.fn(async () => true);
    renderPanel(agent({ toolNames: currentTools }), { saveSettings });

    const removeFacts = screen.getByRole('checkbox', {
      name: 'Allow removing saved facts',
    });
    expect(removeFacts).not.toBeChecked();
    await user.click(removeFacts);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(saveSettings).toHaveBeenCalledWith({
      tools: [...currentTools, 'memory_remove'],
    });
  });

  it('memory_removal opt-out preserves every other configured tool', async () => {
    const user = userEvent.setup();
    const currentTools = [
      'read_file',
      'memory_remove',
      'legacy_workspace_tool',
      'connected_search',
      'list_dir',
      'web_fetch',
    ];
    const saveSettings = vi.fn(async () => true);
    renderPanel(agent({ toolNames: currentTools }), { saveSettings });

    const removeFacts = screen.getByRole('checkbox', {
      name: 'Allow removing saved facts',
    });
    expect(removeFacts).toBeChecked();
    await user.click(removeFacts);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(saveSettings).toHaveBeenCalledWith({
      tools: currentTools.filter((tool) => tool !== 'memory_remove'),
    });
  });

  it('discards the unsaved Custom draft on returning to the saved mode', async () => {
    const user = userEvent.setup();
    const saveSettings = vi.fn(async () => true);
    renderPanel(
      agent({
        permissionMode: 'operate',
        toolNames: ['read_file', 'legacy_workspace_tool'],
      }),
      { saveSettings },
    );

    await user.click(screen.getByRole('radio', { name: /^Custom/ }));
    await user.click(screen.getByLabelText('Allow removing saved facts'));
    await user.click(screen.getByRole('radio', { name: /^Operate/ }));
    expect(screen.getByRole('button', { name: 'No changes' })).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Changed' },
    });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({ name: 'Changed' });
  });

  it('memory_removal keeps an unsaved opt-in draft after a failed save', async () => {
    const user = userEvent.setup();
    const currentAgent = agent({
      toolNames: ['read_file', 'legacy_workspace_tool'],
    });
    const saveSettings = vi.fn(async () => false);
    const view = renderPanel(currentAgent, { saveSettings });

    const removeFacts = screen.getByRole('checkbox', {
      name: 'Allow removing saved facts',
    });
    await user.click(removeFacts);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    view.rerender(
      <SettingsPanel {...view.props} saveError="Unsupported tool" />,
    );

    expect(saveSettings).toHaveBeenCalledWith({
      tools: [...currentAgent.toolNames, 'memory_remove'],
    });
    expect(removeFacts).toBeChecked();
    expect(currentAgent.toolNames).not.toContain('memory_remove');
    expect(screen.getByRole('alert')).toHaveTextContent('Unsupported tool');
  });

  it('memory_removal selection reseeds from an accepted tool configuration change', async () => {
    const user = userEvent.setup();
    const currentAgent = agent({
      toolNames: ['read_file', 'memory_remove'],
    });
    const view = renderPanel(currentAgent);
    const removeFacts = screen.getByRole('checkbox', {
      name: 'Allow removing saved facts',
    });
    expect(removeFacts).toBeChecked();
    await user.click(removeFacts);

    view.rerender(
      <SettingsPanel
        {...view.props}
        agent={{ ...currentAgent, toolNames: ['read_file'] }}
      />,
    );

    expect(removeFacts).not.toBeChecked();

    view.rerender(
      <SettingsPanel
        {...view.props}
        agent={{
          ...currentAgent,
          id: 'agent-next',
          toolNames: ['read_file', 'memory_remove'],
        }}
      />,
    );

    expect(removeFacts).toBeChecked();
  });

  it('shows only the sections its page is about', () => {
    const view = renderPanel(agent(), { sections: ['access'] });
    expect(screen.getByRole('radio', { name: /^Custom/ })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Provider' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();

    view.rerender(<SettingsPanel {...view.props} sections={['model']} />);
    expect(screen.getByTestId('main-model')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Provider' })).toBeVisible();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();

    view.rerender(<SettingsPanel {...view.props} sections={['profile']} />);
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeVisible();
    expect(
      screen.getByRole('region', { name: 'Active personality editor' }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reset…' })).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Provider' })).toBeNull();
  });

  it.each([
    ['read_only', /^Read only/],
    ['operate', /^Operate/],
    ['full_access', /^Full access/],
    ['unrestricted', /^Unrestricted/],
    ['custom', /^Custom/],
  ] as const)(
    'shows the stored %s mode even when the tool list differs',
    (permissionMode, label) => {
      renderPanel(agent({ permissionMode, toolNames: ['read_file'] }), {
        sections: ['access'],
      });
      const group = within(
        screen.getByRole('radiogroup', { name: 'Permission mode' }),
      );
      expect(group.getAllByRole('radio')).toHaveLength(5);
      expect(group.getByRole('radio', { name: label })).toBeChecked();
      expect(screen.getByRole('button', { name: 'No changes' })).toBeDisabled();
    },
  );

  it('confirms Unrestricted only for this agent and discards consent after changing modes', async () => {
    const user = userEvent.setup();
    const saveSettings = vi.fn(async () => true);
    const bridge = createAgent({ allow: () => true });
    renderPanel(agent({ permissionMode: 'operate' }), {
      sections: ['access'],
      saveSettings,
    });
    const select = (name: RegExp) =>
      user.click(screen.getByRole('radio', { name }));
    const confirm = () =>
      screen.getByRole('checkbox', { name: /understand the risks/ });
    const save = () => screen.getByRole('button', { name: 'Save changes' });
    await select(/^Unrestricted/);
    expect(save()).toBeDisabled();
    expect(
      bridge
        .snapshot()
        .map((entry) => entry.label)
        .join(' '),
    ).not.toMatch(/understand the risks/);
    await user.click(confirm());
    expect(save()).toBeEnabled();
    await select(/^Read only/);
    await select(/^Unrestricted/);
    expect(confirm()).not.toBeChecked();
    await user.click(confirm());
    await user.click(save());
    expect(saveSettings).toHaveBeenCalledWith({
      permissionMode: 'unrestricted',
      confirmUnrestricted: true,
    });
  });

  it('lets an owner leave Unrestricted without another warning', () => {
    const saveSettings = vi.fn(async () => true);
    renderPanel(agent({ permissionMode: 'unrestricted' }), {
      sections: ['access'],
      saveSettings,
    });
    expect(screen.getByText('Unrestricted is on')).toBeVisible();
    fireEvent.click(screen.getByRole('radio', { name: /^Operate/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(saveSettings).toHaveBeenCalledWith({ permissionMode: 'operate' });
  });

  it('reseeds the selected mode when the server changes only the mode', () => {
    const current = agent({ permissionMode: 'read_only' });
    const view = renderPanel(current, { sections: ['access'] });
    fireEvent.click(screen.getByRole('radio', { name: /^Full access/ }));
    view.rerender(
      <SettingsPanel
        {...view.props}
        agent={{ ...current, permissionMode: 'operate' }}
      />,
    );
    expect(screen.getByRole('radio', { name: /^Operate/ })).toBeChecked();
    expect(screen.getByRole('button', { name: 'No changes' })).toBeDisabled();
  });

  it('keeps an unmatched, duplicate, legacy tool set as explicit Custom access when saving other fields', async () => {
    const user = userEvent.setup();
    const customTools = [
      'read_file',
      'legacy_workspace_tool',
      'read_file',
      'memory_remove',
      'memory_consolidate',
    ];
    const saveSettings = vi.fn(async () => true);
    renderPanel(agent({ toolNames: customTools }), { saveSettings });

    expect(
      screen.getByText(/existing tools and approval rules/i),
    ).toBeVisible();
    expect(screen.getByText('5 tools configured')).toBeVisible();
    // The tools themselves stay folded until asked for.
    fireEvent.click(screen.getByText('Show the tools'));
    expect(shownTools()).toEqual([...customTools].sort());
    expect(
      screen.getByRole('checkbox', { name: 'Allow removing saved facts' }),
    ).toBeChecked();
    expect(
      screen.getByRole('checkbox', {
        name: 'Allow consolidating saved facts',
      }),
    ).toBeChecked();
    expect(
      screen.getByRole('radio', { name: /^Custom.*Legacy/ }),
    ).not.toBeChecked();

    const name = screen.getByDisplayValue('Nova');
    await user.clear(name);
    await user.type(name, 'Nova Prime');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(saveSettings).toHaveBeenCalledWith({ name: 'Nova Prime' });
    expect(saveSettings.mock.calls[0]?.[0]).not.toHaveProperty('tools');
  });

  it('submits one PATCH for simultaneous identity, model and permission edits', async () => {
    const user = userEvent.setup();
    const saveSettings = vi.fn(async () => true);
    renderPanel(agent({ toolNames: ['read_file', 'legacy_workspace_tool'] }), {
      saveSettings,
    });

    await user.click(screen.getByRole('radio', { name: /^Operate/ }));
    const name = screen.getByDisplayValue('Nova');
    await user.clear(name);
    await user.type(name, 'Nova Prime');
    const provider = screen.getByRole('combobox', { name: 'Provider' });
    const model = screen.getByRole('combobox', { name: 'Model' });
    await user.selectOptions(provider, 'anthropic');
    await user.selectOptions(model, '__custom__');
    await user.type(
      screen.getByPlaceholderText('model id, e.g. llama3.1'),
      'anthropic/custom-model',
    );
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(saveSettings).toHaveBeenCalledWith({
      name: 'Nova Prime',
      provider: 'anthropic',
      model: 'anthropic/custom-model',
      permissionMode: 'operate',
    });
  });

  it('keeps what an agent may do out of its own reach', () => {
    const reach = createAgent({ allow: () => true });
    renderPanel(agent({ permissionMode: 'custom' }), {
      sections: ['access'],
      approvalPolicy: {
        write: 'ask',
        exec: 'ask',
        network: 'ask',
        delegate: 'ask',
      },
    });
    expect(screen.getByRole('radio', { name: /^Full access/ })).toBeVisible();
    expect(
      screen.getAllByRole('radiogroup', { name: /^Default decision/ }),
    ).not.toHaveLength(0);
    const labels = reach.snapshot().map((entry) => entry.label);
    expect(
      labels.filter((label) =>
        /Full access|Operate|Read only|Allow$|Ask me first|Block$/.test(label),
      ),
    ).toEqual([]);
  });

  it('saves Operate without a second authorization step or a tool list', async () => {
    const user = userEvent.setup();
    const saveSettings = vi.fn(async () => true);
    const network = vi.spyOn(globalThis, 'fetch');
    renderPanel(agent(), { saveSettings, sections: ['access'] });
    await user.click(screen.getByRole('radio', { name: /^Operate/ }));
    expect(screen.queryByText(/Commands require host execution/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(saveSettings).toHaveBeenCalledWith({
        permissionMode: 'operate',
      }),
    );
    expect(network).not.toHaveBeenCalled();
    expect(daemon.providerCatalog.list).not.toHaveBeenCalled();
    expect(daemon.usageSummary).not.toHaveBeenCalled();
  });

  it('retains the draft and focuses an announced save error', async () => {
    const user = userEvent.setup();
    const currentAgent = agent({
      toolNames: ['read_file', 'legacy_workspace_tool'],
    });
    const saveSettings = vi.fn(async () => false);
    const view = renderPanel(currentAgent, { saveSettings });

    const name = screen.getByDisplayValue('Nova');
    await user.clear(name);
    await user.type(name, 'Unsaved Nova');
    await user.click(screen.getByRole('radio', { name: /^Read only/ }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    view.rerender(<SettingsPanel {...view.props} saveError="PATCH failed" />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('PATCH failed');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(alert).toHaveAttribute('id', 'settings-save-error');
    expect(alert).toHaveFocus();
    expect(
      screen.getByRole('button', { name: 'Save changes' }),
    ).toHaveAttribute('aria-describedby', 'settings-save-error');
    expect(screen.getByDisplayValue('Unsaved Nova')).toBeVisible();
    expect(screen.getByRole('radio', { name: /^Read only/ })).toBeChecked();
  });

  it('focuses and associates reset failures only with Reset', () => {
    const view = renderPanel(agent());

    view.rerender(<SettingsPanel {...view.props} resetError="DELETE failed" />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('DELETE failed');
    expect(alert).toHaveAttribute('id', 'settings-reset-error');
    expect(alert).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Reset…' })).toHaveAttribute(
      'aria-describedby',
      'settings-reset-error',
    );
    expect(
      screen.getByRole('button', { name: 'No changes' }),
    ).not.toHaveAttribute('aria-describedby');
  });

  it('does not clobber an unsaved draft when a known tool set is reordered', async () => {
    const user = userEvent.setup();
    const currentAgent = agent({
      toolNames: [
        ...toolNamesForProfile('collaborate'),
        'memory_remove',
        'memory_consolidate',
      ],
    });
    const view = renderPanel(currentAgent);

    const name = screen.getByDisplayValue('Nova');
    await user.clear(name);
    await user.type(name, 'Unsaved Nova');
    view.rerender(
      <SettingsPanel
        {...view.props}
        agent={{
          ...currentAgent,
          toolNames: currentAgent.toolNames.toReversed(),
        }}
      />,
    );

    expect(screen.getByDisplayValue('Unsaved Nova')).toBeVisible();
    expect(
      screen.getByRole('radio', { name: /^Custom.*Legacy/ }),
    ).not.toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'Allow removing saved facts' }),
    ).toBeChecked();
    expect(
      screen.getByRole('checkbox', {
        name: 'Allow consolidating saved facts',
      }),
    ).toBeChecked();
  });

  it('locks every editable control and reset while saving or resetting', () => {
    const currentAgent = agent({ name: 'Nova draft' });
    const view = renderPanel(currentAgent, { saving: true });

    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reset…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Change' })).toBeDisabled();
    for (const control of [
      ...screen.queryAllByRole('textbox'),
      ...screen.getAllByRole('combobox'),
      ...screen.getAllByRole('radio'),
      ...screen.getAllByRole('checkbox'),
    ]) {
      expect(control).toBeDisabled();
    }

    view.rerender(<SettingsPanel {...view.props} saving={false} resetting />);

    expect(screen.getByRole('button', { name: 'No changes' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Working…' })).toBeDisabled();
    for (const control of [
      ...screen.queryAllByRole('textbox'),
      ...screen.getAllByRole('combobox'),
      ...screen.getAllByRole('radio'),
      ...screen.getAllByRole('checkbox'),
    ]) {
      expect(control).toBeDisabled();
    }
    expect(screen.getByText('Resetting agent…', { exact: true })).toBeVisible();
  });
});

it('M43 keeps native, dormant external and custom permissions during unrelated saves and optional toggles', async () => {
  const external = `mcp_${'1'.repeat(32)}_${'a'.repeat(16)}`;
  const original = ['read_file', external, 'unknown_custom'];
  const saveSettings = vi.fn(async () => true);
  renderPanel(agent({ toolNames: original }), { saveSettings });
  expect(
    screen.getByText(/Choosing a preset replaces these tool grants/),
  ).toBeVisible();
  const name = screen.getByDisplayValue('Nova');
  await userEvent.clear(name);
  await userEvent.type(name, 'Nova Two');
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(saveSettings).toHaveBeenLastCalledWith({ name: 'Nova Two' });
  await userEvent.click(
    screen.getByRole('checkbox', { name: 'Allow removing saved facts' }),
  );
  await userEvent.click(
    screen.getByRole('button', { name: /^(Save changes|Saved)$/ }),
  );
  expect(saveSettings).toHaveBeenLastCalledWith({
    name: 'Nova Two',
    tools: [...original, 'memory_remove'],
  });
});

it('M43 deliberate standard access selection replaces external grants without reinstalling them', async () => {
  const external = `mcp_${'1'.repeat(32)}_${'a'.repeat(16)}`;
  const saveSettings = vi.fn(async () => true);
  renderPanel(agent({ toolNames: ['read_file', external, 'unknown_custom'] }), {
    saveSettings,
  });
  await userEvent.click(screen.getByRole('radio', { name: /Read only/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(saveSettings).toHaveBeenCalledWith({
    permissionMode: 'read_only',
  });
});

it('keys the active personality editor to the selected agent and disables it during reset', () => {
  const view = renderPanel(agent(), { sections: ['profile'] });
  view.rerender(
    <SettingsPanel
      {...view.props}
      agent={agent({ id: 'agent-next' })}
      resetting
    />,
  );
  const editor = screen.getByRole('region', {
    name: 'Active personality editor',
  });
  expect(editor).toHaveAttribute('data-agent-id', 'agent-next');
  expect(editor).toHaveAttribute('data-disabled', 'true');
});

it('keeps avatar and name controls beside the active personality editor', async () => {
  const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
  renderPanel(agent({ system: 'Keep my project instructions.' }), {
    sections: ['profile'],
    saveSettings,
  });
  expect(screen.getByLabelText('Agent picture file')).toBeInTheDocument();
  expect(
    screen.getByRole('region', { name: 'Active personality editor' }),
  ).toBeVisible();
  fireEvent.change(screen.getByLabelText('Name'), {
    target: { value: 'Alice' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() =>
    expect(saveSettings).toHaveBeenCalledWith({ name: 'Alice' }),
  );
});

describe('reusable work permissions', () => {
  const templates = [
    'save_workflow_template',
    'list_workflow_templates',
    'run_workflow_template',
  ];
  it.each([
    ['Allow workflow templates in chat', templates],
    ['Allow saved tool result reads', ['read_tool_result']],
  ] as const)(
    'grants and revokes %s without widening existing workflows',
    async (label, tools) => {
      const original = [
        'read_file',
        'create_workflow',
        'list_workflows',
        'legacy_custom',
      ];
      const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
      const view = renderPanel(agent({ toolNames: original }), {
        sections: ['access'],
        saveSettings,
      });
      const toggle = screen.getByRole('checkbox', { name: label });
      expect(toggle).not.toBeChecked();
      fireEvent.click(toggle);
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() =>
        expect(saveSettings).toHaveBeenLastCalledWith({
          tools: [...original, ...tools],
        }),
      );
      view.unmount();
      renderPanel(agent({ toolNames: [...original, ...tools] }), {
        sections: ['access'],
        saveSettings,
      });
      fireEvent.click(screen.getByRole('checkbox', { name: label }));
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() =>
        expect(saveSettings).toHaveBeenLastCalledWith({
          tools: original,
        }),
      );
      for (const profile of ['observe', 'collaborate', 'operate'] as const)
        for (const tool of tools)
          expect(toolNamesForProfile(profile)).not.toContain(tool);
    },
  );
  it('preserves partial template grants and saved-result access on unrelated tool changes', async () => {
    const saveSettings = vi.fn(async (_patch: AgentUpdateInput) => true);
    renderPanel(
      agent({
        toolNames: [
          ...toolNamesForProfile('collaborate'),
          'list_workflow_templates',
          'read_tool_result',
        ],
      }),
      { sections: ['access'], saveSettings },
    );
    expect(
      screen.getByRole('checkbox', {
        name: 'Allow workflow templates in chat',
      }),
    ).not.toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'Allow saved tool result reads' }),
    ).toBeChecked();
    fireEvent.click(screen.getByLabelText('Allow web search'));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(saveSettings).toHaveBeenCalledWith({
        tools: [
          ...toolNamesForProfile('collaborate'),
          'list_workflow_templates',
          'read_tool_result',
          'web_search',
        ],
      }),
    );
  });
});

describe('the workspace steward', () => {
  it('offers no delete action for the steward, but does for other agents', () => {
    const { unmount } = renderPanel(agent(), { sections: ['profile'] });
    expect(screen.getByText('Delete Nova')).toBeVisible();
    unmount();
    renderPanel(agent({ name: 'Steward', isSteward: true }), {
      sections: ['profile'],
    });
    expect(screen.queryByText('Delete Steward')).toBeNull();
  });
});
