import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AgentPersonality, PersonalityGrowth } from '@animaos/sdk';
import { describe, expect, it, vi } from 'vitest';
import { companionPersonality } from '../../lib/companion-personality';
import { OWN_WORDS_PROMPT, VOICES, voiceOf } from '../../lib/voices';
import { render } from '../../test/render-open';
import { PersonalitySettings } from './PersonalitySettings';

const original = companionPersonality({
  name: 'Nova',
  ownerName: 'Sam',
  personality: 'quiet',
});

function setup({
  content = original,
  growth = {},
}: { content?: string; growth?: Partial<PersonalityGrowth> } = {}) {
  const server = {
    saved: {
      source: 'agent_config',
      path: null,
      content,
      revision: 'r1',
      maxChars: 16_000,
    } as unknown as AgentPersonality,
    growth: {
      available: true,
      evolving: true,
      maxChars: 600,
      traits: [
        {
          id: 'a',
          text: 'Mondays need a soft start.',
          sinceMs: 1_796_000_000_000,
        },
        {
          id: 'b',
          text: 'Bad plans get a fish name.',
          sinceMs: 1_796_000_000_000,
        },
      ],
      ...growth,
    } as PersonalityGrowth,
  };
  const client = {
    agentPersonality: vi.fn(async () => server.saved),
    saveAgentPersonality: vi.fn(
      async (_: string, input: { content: string; revision: string }) => {
        expect(input.revision).toBe(server.saved.revision);
        server.saved = {
          ...server.saved,
          content: input.content,
          revision: `${input.revision}+`,
        };
        return server.saved;
      },
    ),
    previewPersonality: vi.fn(async () => ({ text: 'Breathe. Column F.' })),
    personalityGrowth: vi.fn(async () => server.growth),
    savePersonalityGrowth: vi.fn(async (_: string, evolving: boolean) => {
      server.growth = { ...server.growth, evolving };
      return server.growth;
    }),
    removePersonalityTrait: vi.fn(async (_: string, id: string) => {
      server.growth = {
        ...server.growth,
        traits: server.growth.traits.filter((trait) => trait.id !== id),
      };
      return server.growth;
    }),
    clearPersonalityTraits: vi.fn(async () => {
      server.growth = { ...server.growth, traits: [] };
      return server.growth;
    }),
  };
  render(
    <PersonalitySettings agentId="one" agentName="Nova" client={client} />,
  );
  return { client, server, user: userEvent.setup() };
}

const button = (name: string) => screen.getByRole('button', { name });

describe('PersonalitySettings', () => {
  it('shows the current choice, saves another voice and puts the old one back', async () => {
    const { client, server, user } = setup();
    expect(await screen.findByRole('radio', { name: 'Helpful' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Grow with you' })).toBeChecked();
    expect(button('Save')).toBeDisabled();

    await user.click(screen.getByRole('radio', { name: 'Playful' }));
    expect(screen.getByText(/doing two jobs/)).toBeVisible();
    expect(client.saveAgentPersonality).not.toHaveBeenCalled();
    await user.click(button('Save'));
    expect(
      await screen.findByText(/starts with your next message/),
    ).toBeVisible();
    expect(voiceOf(server.saved.content)).toBe('playful');
    expect(server.saved.content).toContain("The owner's name is Sam.");
    expect(client.savePersonalityGrowth).not.toHaveBeenCalled();

    await user.click(button('Undo'));
    await waitFor(() => expect(server.saved.content).toBe(original));
    expect(screen.getByRole('radio', { name: 'Helpful' })).toBeChecked();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('lets the owner write, try and save their own words', async () => {
    const { client, server, user } = setup();
    await user.click(
      await screen.findByRole('radio', { name: 'In your own words' }),
    );
    expect(button('Save')).toBeDisabled();
    await user.click(button('Copy a prompt'));
    expect(await navigator.clipboard.readText()).toBe(OWN_WORDS_PROMPT);

    await user.type(
      screen.getByLabelText('Who should I be?'),
      'Calm, a bit dry.',
    );
    await user.click(button('Try it'));
    expect(await screen.findByText('Breathe. Column F.')).toBeVisible();
    expect(client.saveAgentPersonality).not.toHaveBeenCalled();
    await user.click(button('Save'));
    await screen.findByText(/starts with your next message/);
    expect(server.saved.content).toContain('Calm, a bit dry.');
    expect(server.saved.content).not.toContain(VOICES[0].text);
    expect(screen.getByLabelText('Who should I be?')).toHaveValue(
      'Calm, a bit dry.',
    );
  });

  it('sets what it picked up aside when it stays as it is, and can remove it', async () => {
    const { client, user } = setup();
    const traits = within(await screen.findByRole('list'));
    await user.click(traits.getByRole('button', { name: /Mondays/ }));
    await waitFor(() => expect(screen.queryByText(/Mondays/)).toBeNull());
    expect(client.removePersonalityTrait).toHaveBeenCalledWith('one', 'a');

    await user.click(screen.getByRole('radio', { name: 'Stay as I am' }));
    expect(screen.queryByText(/fish name/)).toBeNull();
    expect(screen.getByText(/Set aside/)).toBeVisible();
    await user.click(button('Save'));
    await screen.findByText(/starts with your next message/);
    expect(client.savePersonalityGrowth).toHaveBeenCalledWith('one', false);
    expect(client.saveAgentPersonality).not.toHaveBeenCalled();

    await user.click(button('Clear it'));
    await waitFor(() => expect(screen.queryByText(/Set aside/)).toBeNull());
  });

  it('asks again before replacing a personality changed somewhere else', async () => {
    const { client, server, user } = setup();
    await user.click(
      await screen.findByRole('radio', { name: 'Straight talker' }),
    );
    server.saved = {
      ...server.saved,
      content: original.replace('Be warm', 'Be very warm'),
      revision: 'r2',
    };
    await user.click(button('Save'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'somewhere else',
    );
    expect(client.saveAgentPersonality).not.toHaveBeenCalled();
    await user.click(button('Save'));
    await waitFor(() => expect(voiceOf(server.saved.content)).toBe('straight'));
  });

  it('offers no growth when M.O.T.H.E.R supplies the personality', async () => {
    setup({ growth: { available: false, evolving: false, traits: [] } });
    expect(await screen.findByText(/M.O.T.H.E.R supplies/)).toBeVisible();
    expect(screen.queryByRole('radio', { name: 'Grow with you' })).toBeNull();
  });
});
