import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { WorkspaceInspectFound } from '../../lib/daemon-api';

import { ResumeCard } from './ResumeCard';

const agent = (name: string) => ({
  name,
  provider: 'moonshot',
  model: 'kimi-k2',
});
const PREVIEW: WorkspaceInspectFound = {
  found: true,
  companyName: 'Northwind Research',
  mission: 'Continuous equity research',
  values: ['cite sources'],
  agents: [agent('Anima'), agent('Scout'), agent('Scribe')],
  providerAvailable: true,
};
const NOTE = 'I’ll use the saved setup.';

function setup(overrides: Partial<WorkspaceInspectFound> = {}) {
  render(
    <ResumeCard
      preview={{ ...PREVIEW, ...overrides }}
      providerLabel={(id) => (id === 'moonshot' ? 'Moonshot' : id)}
      note={NOTE}
    />,
  );
}

describe('ResumeCard', () => {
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
    setup({ providerAvailable: false });
    expect(screen.getByText(/resume offline/)).toBeVisible();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('omits the warning when the provider is available', () => {
    setup();
    expect(screen.getByText(NOTE)).toBeVisible();
    expect(screen.queryByText(/offline/)).toBeNull();
  });
});
