import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type {
  DaemonProvider,
  WorkspaceInspectFound,
} from '../../lib/daemon-api';

import { ResumeCard } from './ResumeCard';

const agent = (name: string) => ({
  name,
  tools: ['read_file'],
  readOnly: true,
  alreadyLocal: false,
  deniedActions: [],
  provider: 'moonshot',
  model: 'kimi-k2',
});
const PREVIEW: WorkspaceInspectFound = {
  found: true,
  reviewRevision: 'review',
  companyName: 'Northwind Research',
  mission: 'Continuous equity research',
  values: ['cite sources'],
  agents: [agent('Anima'), agent('Scout'), agent('Scribe')],
  providerAvailable: true,
};
const NOTE = 'I’ll use the saved setup.';

const moonshot: DaemonProvider = {
  id: 'moonshot',
  label: 'Moonshot',
  configured: true,
  requiresKey: true,
  apiKeyEnvs: [],
};

function setup(
  overrides: Partial<WorkspaceInspectFound> = {},
  providers = [moonshot],
) {
  render(
    <ResumeCard
      preview={{ ...PREVIEW, ...overrides }}
      providers={providers}
      providerLabel={(id) => (id === 'moonshot' ? 'Moonshot' : id)}
      note={NOTE}
      access="ask"
      onAccessChange={() => undefined}
    />,
  );
}

describe('ResumeCard', () => {
  it('explains why an all-local roster has no permissions to import', () => {
    setup({ agents: [{ ...agent('Ari'), alreadyLocal: true }] });
    expect(
      screen.getByText(/All these agents are already on this device/),
    ).toBeVisible();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('names the workspace and every agent with its model', () => {
    setup();
    expect(
      screen.getByRole('heading', { name: 'Northwind Research' }),
    ).toHaveFocus();
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual(
      ['Anima', 'Scout', 'Scribe'],
    );
    expect(screen.getAllByText('Moonshot · kimi-k2')).toHaveLength(3);
  });

  it('names the assistant and model of a workspace with one agent', () => {
    setup({ agents: [agent('Anima')] });
    expect(
      screen.getAllByRole('definition').map((item) => item.textContent),
    ).toEqual(['Anima', 'Moonshot · kimi-k2']);
  });

  it('warns instead of promising when the saved model is not connected', () => {
    setup({ providerAvailable: false }, [{ ...moonshot, configured: false }]);
    expect(screen.getByText(/resume offline/)).toBeVisible();
    expect(screen.getAllByText(/add your moonshot key/i)).toHaveLength(3);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('distinguishes a missing sign-in from a missing provider key', () => {
    setup(
      {
        agents: [{ ...agent('Scout'), provider: 'chatgpt' }],
        providerAvailable: false,
      },
      [{ ...moonshot, id: 'chatgpt', configured: false, requiresKey: false }],
    );
    expect(screen.getByText(/sign in to chatgpt/i)).toBeVisible();
    expect(screen.queryByText(/key/i)).toBeNull();
  });

  it('omits the warning when the provider is available', () => {
    setup();
    expect(screen.getByText(NOTE)).toBeVisible();
    expect(screen.queryByText(/offline/)).toBeNull();
  });
});
