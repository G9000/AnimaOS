import {
  act,
  fireEvent,
  getConfig,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { render, renderClosed, row } from '../test/render-open';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonHttpError } from '@animaos/sdk';

import { COMPANION_UNREACHABLE } from '../lib/approvals';
import { daemon } from '../lib/daemon-api';
import {
  DELETE_ENTITY_PROMPT,
  DELETE_FACT_PROMPT,
  DELETE_MEMORY_PROMPT,
  FACTS_EMPTY,
  FACT_EDIT_HINT,
  MEMORY_EMPTY,
  MEMORY_PAGE_LIMIT,
  MEMORY_GONE,
  MEMORY_SEARCH_EMPTY,
  REPLACED_LABEL,
} from '../lib/memory';
import {
  entityFixture,
  factFixture,
  memoryFixture,
  relationshipFixture,
} from '../test/memory';
import { MemoryPage } from './MemoryPage';

const ZWSP = String.fromCodePoint(0x200b);
const HIDDEN_MARKER = '⟨U+200B⟩';
// A tag character is one the daemon refuses; a zero-width space is not.
const TAG_A = String.fromCodePoint(0xe0041);
const TAG_MARKER = '⟨U+E0041⟩';
const HIDDEN_REFUSAL =
  'Memory text must not contain invisible tag or direction-override characters';

function renderPage(props: { online?: boolean } = {}) {
  return render(
    <MemoryPage
      agentId="agent-main"
      agentName="Nova"
      online={props.online ?? true}
      epoch={1}
    />,
  );
}

const part = (name: string) => screen.getByRole('region', { name });

const deleted = {
  id: 'm1',
  removedRelationships: 0,
  updatedRelationships: 0,
  updatedFacts: 0,
};

beforeEach(() => {
  vi.spyOn(daemon, 'recentMemories').mockResolvedValue([]);
  vi.spyOn(daemon, 'searchMemories').mockResolvedValue([]);
  vi.spyOn(daemon, 'listFacts').mockResolvedValue([]);
  vi.spyOn(daemon, 'coreMemory').mockResolvedValue({
    user: { used: 0, limit: 1500, entries: [] },
    notes: { used: 0, limit: 2500, entries: [] },
  });
  vi.spyOn(daemon, 'listMemoryEntities').mockResolvedValue([]);
  vi.spyOn(daemon, 'listMemoryRelationships').mockResolvedValue([]);
  vi.spyOn(daemon, 'updateMemory').mockResolvedValue(memoryFixture('m1'));
  vi.spyOn(daemon, 'deleteMemory').mockResolvedValue(deleted);
  vi.spyOn(daemon, 'replaceFact').mockResolvedValue({
    fact: factFixture('f2'),
    superseded: factFixture('f1', { status: 'superseded' }),
  });
  vi.spyOn(daemon, 'deleteFact').mockResolvedValue({ id: 'f1' });
  vi.spyOn(daemon, 'deleteMemoryEntity').mockResolvedValue({
    kind: 'external',
    id: 'e1',
    removedRelationships: 0,
    removedFacts: 0,
  });
  vi.spyOn(daemon, 'traceMemory').mockResolvedValue({
    memory: memoryFixture('m1'),
    relationships: [],
    entities: [],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('MemoryPage: M78 context freshness', () => {
  function deferNextBatch(memories: ReturnType<typeof memoryFixture>[]) {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(daemon.recentMemories).mockImplementationOnce(() =>
      pending.then(() => memories),
    );
    vi.mocked(daemon.listFacts).mockImplementationOnce(() =>
      pending.then(() => []),
    );
    vi.mocked(daemon.listMemoryEntities).mockImplementationOnce(() =>
      pending.then(() => []),
    );
    vi.mocked(daemon.listMemoryRelationships).mockImplementationOnce(() =>
      pending.then(() => []),
    );
    return release;
  }

  function expectReadBatches(count: number) {
    for (const read of [
      daemon.recentMemories,
      daemon.listFacts,
      daemon.listMemoryEntities,
      daemon.listMemoryRelationships,
    ]) {
      expect(read).toHaveBeenCalledTimes(count);
    }
  }

  function expectNoEditableRows() {
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('form', { name: 'Edit memory' })).toBeNull();
  }

  it('m78 hides old editable rows until the fresh reconnect batch settles', async () => {
    vi.mocked(daemon.recentMemories).mockResolvedValueOnce([
      memoryFixture('before-reconnect', { content: 'Old editable memory' }),
    ]);
    const page = renderPage();
    expect(await screen.findByText('Old editable memory')).toBeVisible();
    expect(await screen.findByText('1 thing remembered')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    expectReadBatches(1);
    const releaseFresh = deferNextBatch([
      memoryFixture('after-reconnect', { content: 'Fresh reconnect memory' }),
    ]);
    try {
      page.rerender(
        <MemoryPage
          agentId="agent-main"
          agentName="Nova"
          online={false}
          epoch={1}
        />,
      );
      expect(screen.getByText(COMPANION_UNREACHABLE)).toBeVisible();
      expect(screen.queryByText('Old editable memory')).toBeNull();
      expectNoEditableRows();
      expectReadBatches(1);

      // The same agent and epoch must still have a new online context.
      page.rerender(
        <MemoryPage agentId="agent-main" agentName="Nova" online epoch={1} />,
      );
      expectReadBatches(2);
      expect(screen.queryByText('Old editable memory')).toBeNull();
      expectNoEditableRows();
      expect(screen.getByText('Loading memory…')).toBeVisible();

      releaseFresh();
      expect(await screen.findByText('Fresh reconnect memory')).toBeVisible();
      expect(await screen.findByText('1 thing remembered')).toBeVisible();
      expect(screen.queryByText('Old editable memory')).toBeNull();
      expect(screen.queryByText('Loading memory…')).toBeNull();
      expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
      expectReadBatches(2);
      expect(daemon.updateMemory).not.toHaveBeenCalled();
      expect(daemon.deleteMemory).not.toHaveBeenCalled();
    } finally {
      await act(async () => releaseFresh());
    }
  });

  it('m78 hides the previous agent rows while new reads wait and ignores its late refresh', async () => {
    vi.mocked(daemon.recentMemories).mockResolvedValueOnce([
      memoryFixture('old-agent-memory', { content: 'Previous agent memory' }),
    ]);
    const page = render(
      <MemoryPage agentId="agent-old" agentName="Nova" online epoch={1} />,
    );
    expect(await screen.findByText('Previous agent memory')).toBeVisible();
    expect(await screen.findByText('1 thing remembered')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
    const releaseOld = deferNextBatch([
      memoryFixture('late-old-memory', {
        content: 'Late previous agent memory',
      }),
    ]);
    const releaseNew = deferNextBatch([
      memoryFixture('new-agent-memory', { content: 'Current agent memory' }),
    ]);
    try {
      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expectReadBatches(2);
      expect(daemon.recentMemories).toHaveBeenLastCalledWith('agent-old', 200);
      page.rerender(
        <MemoryPage agentId="agent-new" agentName="Nova" online epoch={1} />,
      );
      expectReadBatches(3);
      expect(daemon.recentMemories).toHaveBeenLastCalledWith('agent-new', 200);
      expect(screen.queryByText('Previous agent memory')).toBeNull();
      expectNoEditableRows();
      expect(screen.getByText('Loading memory…')).toBeVisible();

      releaseNew();
      expect(await screen.findByText('Current agent memory')).toBeVisible();
      expect(await screen.findByText('1 thing remembered')).toBeVisible();
      await act(async () => releaseOld());
      expect(screen.getByText('Current agent memory')).toBeVisible();
      expect(screen.queryByText('Previous agent memory')).toBeNull();
      expect(screen.queryByText('Late previous agent memory')).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(1);
      expectReadBatches(3);
      expect(daemon.updateMemory).not.toHaveBeenCalled();
      expect(daemon.deleteMemory).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        releaseOld();
        releaseNew();
      });
    }
  });
});

describe('MemoryPage: memories', () => {
  it('shows everything on one page, each kind under its own title', async () => {
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { content: 'Likes tea' }),
    ]);
    vi.mocked(daemon.listFacts).mockResolvedValue([
      factFixture('f1', { value: 'Lisbon' }),
    ]);
    vi.mocked(daemon.listMemoryEntities).mockResolvedValue([
      entityFixture('e1', { name: 'Ada' }),
    ]);
    renderPage();
    expect(await screen.findByText('3 things remembered')).toBeVisible();
    expect(within(part('Saved facts')).getByText('Lisbon')).toBeVisible();
    expect(within(part('People and things')).getByText('Ada')).toBeVisible();
    expect(
      within(part('What Nova noticed')).getByText('Likes tea'),
    ).toBeVisible();
  });

  it('exposes named Memory controls and accepts a search', async () => {
    const agent = createAgent();
    renderPage();
    await screen.findByText(MEMORY_EMPTY);
    const controls = agent
      .snapshot()
      .filter(
        (entry) =>
          !entry.offPage &&
          entry.component !== 'more' &&
          entry.component !== 'closed',
      );
    const labels = controls.map((entry) => entry.label);
    for (const label of labels) expect(label).toBeTruthy();
    for (const name of [
      'Find a memory',
      'Find',
      'Refresh',
      'Show replaced facts',
      'Whose memories',
      'Save file',
    ]) {
      expect(labels).toContain(name);
    }
    const find = controls.find((entry) => entry.label === 'Find');
    const result = await getConfig().asyncWrapper(() =>
      agent.act({
        steps: [
          { ref: 'Refresh', action: 'press' },
          { ref: 'Find a memory', action: 'setValue', args: ['tea'] },
          { ref: find!.ref, action: 'press' },
        ],
      }),
    );
    expect(result.ok, result.error?.message).toBe(true);
    expect(daemon.searchMemories).toHaveBeenCalledWith(
      'tea',
      'agent-main',
      200,
    );
    expect(await screen.findByText(MEMORY_SEARCH_EMPTY)).toBeVisible();
  });

  it('counts everything it remembers, one thing as one', async () => {
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { content: 'Likes tea' }),
    ]);
    renderPage();
    expect(await screen.findByText('1 thing remembered')).toBeVisible();
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { content: 'Likes tea' }),
      memoryFixture('m2', { content: 'Needs bun' }),
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('2 things remembered')).toBeVisible();
  });

  it('offers both kinds of note without duplicating the empty state', async () => {
    renderClosed(
      <MemoryPage agentId="agent-main" agentName="Nova" online epoch={1} />,
    );
    expect(await screen.findByText(MEMORY_EMPTY)).toBeVisible();
    expect(screen.queryByText(FACTS_EMPTY)).toBeNull();
    expect(daemon.coreMemory).toHaveBeenCalledTimes(1);
    expect(
      within(part('In every chat')).getAllByText('Add a note'),
    ).toHaveLength(2);
    expect(row('About you').open).toBe(false);
    expect(row('Agent notes').open).toBe(false);
    expect(row('Keep a copy').open).toBe(false);
    expect(screen.queryByRole('region', { name: 'Saved facts' })).toBeNull();
    expect(
      screen.queryByRole('region', { name: 'People and things' }),
    ).toBeNull();
  });

  it('keeps always-on entries out of the Memories list', async () => {
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { content: 'Prefers metric', tags: ['core:user'] }),
      memoryFixture('m2', { content: 'Needs bun', tags: ['core:notes'] }),
      memoryFixture('m3', { content: 'Likes tea', tags: ['drink'] }),
    ]);
    renderPage();

    expect(await screen.findByText('Likes tea')).toBeVisible();
    expect(screen.queryByText('Prefers metric')).toBeNull();
    expect(screen.queryByText('Needs bun')).toBeNull();
    expect(screen.getByText('1 thing remembered')).toBeVisible();
  });

  it('marks a full page of memories as more', async () => {
    vi.mocked(daemon.recentMemories).mockResolvedValue(
      Array.from({ length: MEMORY_PAGE_LIMIT }, (_, index) =>
        memoryFixture(`m${index}`, { content: `Memory ${index}` }),
      ),
    );
    renderPage();
    expect(
      await screen.findByText(`${MEMORY_PAGE_LIMIT}+ things remembered`),
    ).toBeVisible();
  });

  it('lists memories with type, importance, tags, and date', async () => {
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', {
        type: 'reflection',
        content: 'Likes green tea',
        importance: 0.8,
        tags: ['drink', 'habit'],
      }),
    ]);
    renderPage();

    const item = (await screen.findByText('Likes green tea')).closest(
      'li',
    ) as HTMLElement;
    expect(within(item).getByText(/^Reflection/)).toBeVisible();
    expect(within(item).getByText('High importance')).toBeVisible();
    expect(within(item).getByText('drink')).toBeVisible();
    expect(within(item).getByText('habit')).toBeVisible();
    expect(item.querySelector('time')).not.toBeNull();
  });

  it('filters by type and sorts by importance', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('a', {
        content: 'Alpha',
        type: 'fact',
        importance: 0.2,
        createdAt: 3,
      }),
      memoryFixture('b', {
        content: 'Bravo',
        type: 'observation',
        importance: 0.9,
        createdAt: 1,
      }),
      memoryFixture('c', {
        content: 'Charlie',
        type: 'fact',
        importance: 0.6,
        createdAt: 2,
      }),
    ]);
    renderPage();
    await screen.findByText('Alpha');
    const order = () =>
      screen
        .getAllByRole('listitem')
        .map((item) => item.querySelector('.sk-row-title')?.textContent)
        .filter(Boolean);
    // Newest first by default.
    expect(order()).toEqual(['Alpha', 'Charlie', 'Bravo']);

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Sort memories' }),
      'importance',
    );
    expect(order()).toEqual(['Bravo', 'Charlie', 'Alpha']);

    const type = screen.getByRole('combobox', {
      name: 'Filter memories by type',
    });
    await user.selectOptions(type, 'fact');
    expect(type).toHaveValue('fact');
    expect(order()).toEqual(['Charlie', 'Alpha']);
  });

  it('searching shows matches and an empty search returns to the recent list', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { content: 'Recent one' }),
    ]);
    vi.mocked(daemon.searchMemories).mockImplementation(async (query) =>
      query === 'tea'
        ? [{ ...memoryFixture('m2', { content: 'Likes tea' }), score: 0.9 }]
        : [],
    );
    renderPage();
    await screen.findByText('Recent one');

    const box = screen.getByRole('searchbox', { name: 'Find a memory' });
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    await user.type(box, ' tea {Enter}');
    expect(await screen.findByText('Likes tea')).toBeVisible();
    expect(daemon.searchMemories).toHaveBeenCalledWith(
      'tea',
      'agent-main',
      200,
    );
    expect(screen.getByText('Showing what matches “tea”')).toBeVisible();

    await user.clear(box);
    await user.type(box, 'zzz');
    await user.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText(MEMORY_SEARCH_EMPTY)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(await screen.findByText('Recent one')).toBeVisible();
    expect(box).toHaveFocus();

    // Submitting nothing is the recent list too.
    await user.type(box, 'tea{Enter}');
    await screen.findByText('Likes tea');
    await user.clear(box);
    await user.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText('Recent one')).toBeVisible();
  });

  it('leaves the active type filter available when it hides the only match', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { type: 'fact' }),
      memoryFixture('m2', { type: 'observation' }),
    ]);
    vi.mocked(daemon.searchMemories).mockResolvedValue([
      {
        ...memoryFixture('m2', { type: 'observation', content: 'Evening tea' }),
        score: 1,
      },
    ]);
    renderPage();
    const type = await screen.findByRole('combobox', {
      name: 'Filter memories by type',
    });
    await user.selectOptions(type, 'fact');
    await user.type(screen.getByRole('searchbox'), 'tea{Enter}');
    await screen.findByText('No memories of this type.');
    expect(type).toBeVisible();
    await user.selectOptions(type, 'all');
    expect(screen.getByText('Evening tea')).toBeVisible();
  });

  it('offers most relevant first only while searching', async () => {
    const user = userEvent.setup();
    const two = [
      memoryFixture('m1', { content: 'Likes tea' }),
      memoryFixture('m2', { content: 'Tea at four' }),
    ];
    vi.mocked(daemon.recentMemories).mockResolvedValue(two);
    vi.mocked(daemon.searchMemories).mockResolvedValue(
      two.map((memory) => ({ ...memory, score: 0.9 })),
    );
    renderPage();
    await screen.findByText('Likes tea');
    const relevant = () =>
      screen.queryByRole('option', { name: 'Most relevant' });
    expect(relevant()).toBeNull();
    await user.type(
      screen.getByRole('searchbox', { name: 'Find a memory' }),
      'tea{Enter}',
    );
    await screen.findByText('Showing what matches “tea”');
    await waitFor(() => expect(relevant()).toBeInTheDocument());
  });

  it('searches facts and people on the page as well', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.listFacts).mockResolvedValue([
      factFixture('f1', { value: 'Lisbon' }),
      factFixture('f2', { value: 'Green tea' }),
    ]);
    vi.mocked(daemon.listMemoryEntities).mockResolvedValue([
      entityFixture('e1', { name: 'Ada', summary: 'Drinks tea' }),
      entityFixture('e2', { name: 'Bo' }),
    ]);
    renderPage();
    await user.type(
      await screen.findByRole('searchbox', { name: 'Find a memory' }),
      'tea{Enter}',
    );
    await waitFor(() => expect(screen.queryByText('Lisbon')).toBeNull());
    expect(screen.getByText('Green tea')).toBeVisible();
    expect(screen.getByText('Ada')).toBeVisible();
    expect(screen.queryByText('Bo')).toBeNull();
    expect(screen.queryByText(MEMORY_SEARCH_EMPTY)).toBeNull();
  });

  describe('editing and deleting', () => {
    beforeEach(() => {
      vi.mocked(daemon.recentMemories).mockResolvedValue([
        memoryFixture('m1', {
          content: 'Likes tea',
          importance: 0.5,
          tags: ['drink'],
        }),
      ]);
    });

    async function openEditor(user: ReturnType<typeof userEvent.setup>) {
      renderPage();
      await screen.findByText('Likes tea');
      await user.click(screen.getByRole('button', { name: 'Edit' }));
      return screen.getByRole('form', { name: 'Edit memory' });
    }

    it('editing saves only the changed fields and closes', async () => {
      const user = userEvent.setup();
      const form = await openEditor(user);
      const save = within(form).getByRole('button', { name: 'Save' });
      expect(save).toBeDisabled();

      const text = within(form).getByRole('textbox', { name: 'Memory text' });
      await user.clear(text);
      await user.type(text, '  Likes coffee  ');
      await user.click(save);
      await waitFor(() =>
        expect(daemon.updateMemory).toHaveBeenCalledWith('m1', {
          content: 'Likes coffee',
        }),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole('form', { name: 'Edit memory' }),
        ).not.toBeInTheDocument(),
      );

      await user.click(screen.getByRole('button', { name: 'Edit' }));
      const second = screen.getByRole('form', { name: 'Edit memory' });
      await user.clear(within(second).getByRole('textbox', { name: 'Tags' }));
      await user.click(within(second).getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(daemon.updateMemory).toHaveBeenLastCalledWith('m1', {
          tags: null,
        }),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole('form', { name: 'Edit memory' }),
        ).not.toBeInTheDocument(),
      );

      await user.click(screen.getByRole('button', { name: 'Edit' }));
      const third = screen.getByRole('form', { name: 'Edit memory' });
      fireEvent.change(
        within(third).getByRole('slider', { name: 'Importance' }),
        {
          target: { value: '0.8' },
        },
      );
      expect(within(third).getByText('0.80')).toBeVisible();
      await user.click(within(third).getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(daemon.updateMemory).toHaveBeenLastCalledWith('m1', {
          importance: 0.8,
        }),
      );
    });

    it('editing cannot save unchanged or oversized text', async () => {
      const user = userEvent.setup();
      const form = await openEditor(user);
      const text = within(form).getByRole('textbox', { name: 'Memory text' });
      fireEvent.change(text, { target: { value: 'a'.repeat(8001) } });
      expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(screen.getByRole('alert')).toHaveTextContent('8,001 / 8,000');

      fireEvent.change(text, { target: { value: 'Likes tea' } });
      expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('cancelling an edit discards it', async () => {
      const user = userEvent.setup();
      const form = await openEditor(user);
      await user.type(
        within(form).getByRole('textbox', { name: 'Memory text' }),
        ' more',
      );
      await user.click(within(form).getByRole('button', { name: 'Cancel' }));
      expect(daemon.updateMemory).not.toHaveBeenCalled();
      expect(screen.getByText('Likes tea')).toBeVisible();
      expect(
        screen.queryByRole('form', { name: 'Edit memory' }),
      ).not.toBeInTheDocument();
    });

    it('a failed save keeps the form open with the daemon’s message', async () => {
      const user = userEvent.setup();
      vi.mocked(daemon.updateMemory).mockRejectedValue(
        new DaemonHttpError(400, { error: HIDDEN_REFUSAL }),
      );
      const form = await openEditor(user);
      await user.type(
        within(form).getByRole('textbox', { name: 'Memory text' }),
        ' more',
      );
      await user.click(within(form).getByRole('button', { name: 'Save' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        HIDDEN_REFUSAL,
      );
      expect(screen.getByRole('form', { name: 'Edit memory' })).toBeVisible();
      expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    it('deleting asks first, Keep cancels, and confirming deletes', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Likes tea');

      await user.click(screen.getByRole('button', { name: 'Delete' }));
      expect(screen.getByText(DELETE_MEMORY_PROMPT)).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Keep' }));
      expect(screen.queryByText(DELETE_MEMORY_PROMPT)).not.toBeInTheDocument();
      expect(daemon.deleteMemory).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Delete' }));
      await user.keyboard('{Escape}');
      expect(screen.queryByText(DELETE_MEMORY_PROMPT)).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Delete' }));
      vi.mocked(daemon.recentMemories).mockResolvedValue([]);
      await user.click(screen.getByRole('button', { name: 'Delete memory' }));
      await waitFor(() =>
        expect(daemon.deleteMemory).toHaveBeenCalledWith('m1', 'Likes tea'),
      );
      expect(await screen.findByText(MEMORY_EMPTY)).toBeVisible();
      await waitFor(() =>
        expect(document.querySelector('.memory-count')).toHaveFocus(),
      );
    });

    it('deletes only the memory text that was reviewed before a background refresh', async () => {
      const user = userEvent.setup();
      const reviewed = memoryFixture('m1', { content: 'Reviewed wording' });
      const refreshed = memoryFixture('m1', { content: 'Changed wording' });
      vi.mocked(daemon.recentMemories)
        .mockResolvedValueOnce([reviewed])
        .mockResolvedValue([refreshed]);
      renderPage();

      await screen.findByText('Reviewed wording');
      await user.click(screen.getByRole('button', { name: 'Delete' }));
      expect(screen.getByText(DELETE_MEMORY_PROMPT)).toBeVisible();

      await user.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(await screen.findByText('Reviewed wording')).toBeVisible();
      expect(screen.queryByText('Changed wording')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Delete memory' }));
      await waitFor(() =>
        expect(daemon.deleteMemory).toHaveBeenCalledWith(
          'm1',
          'Reviewed wording',
        ),
      );
    });

    it('a stale deletion refreshes the row and requires a new confirmation', async () => {
      const user = userEvent.setup();
      const reviewed = memoryFixture('m1', { content: 'Reviewed wording' });
      const refreshed = memoryFixture('m1', { content: 'Changed wording' });
      vi.mocked(daemon.recentMemories)
        .mockResolvedValueOnce([reviewed])
        .mockResolvedValueOnce([refreshed])
        .mockResolvedValue([]);
      vi.mocked(daemon.deleteMemory)
        .mockRejectedValueOnce(
          new DaemonHttpError(409, {
            error: 'Memory text changed; review it again',
          }),
        )
        .mockResolvedValueOnce(deleted);
      renderPage();

      await screen.findByText('Reviewed wording');
      await user.click(screen.getByRole('button', { name: 'Delete' }));
      await user.click(screen.getByRole('button', { name: 'Delete memory' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Memory text changed; review it again',
      );
      expect(await screen.findByText('Changed wording')).toBeVisible();
      expect(
        screen.queryByRole('button', { name: 'Delete memory' }),
      ).not.toBeInTheDocument();
      expect(daemon.deleteMemory).toHaveBeenNthCalledWith(
        1,
        'm1',
        'Reviewed wording',
      );

      await user.click(screen.getByRole('button', { name: 'Delete' }));
      await user.click(screen.getByRole('button', { name: 'Delete memory' }));

      await waitFor(() =>
        expect(daemon.deleteMemory).toHaveBeenNthCalledWith(
          2,
          'm1',
          'Changed wording',
        ),
      );
    });

    it('does not send a second deletion while confirmation is in flight', async () => {
      const user = userEvent.setup();
      let finishDelete!: (result: typeof deleted) => void;
      vi.mocked(daemon.deleteMemory).mockImplementation(
        () => new Promise((resolve) => (finishDelete = resolve)),
      );
      renderPage();

      await screen.findByText('Likes tea');
      await user.click(screen.getByRole('button', { name: 'Delete' }));
      const confirm = screen.getByRole('button', { name: 'Delete memory' });
      await user.click(confirm);
      await user.click(confirm);

      expect(daemon.deleteMemory).toHaveBeenCalledTimes(1);
      expect(daemon.deleteMemory).toHaveBeenCalledWith('m1', 'Likes tea');

      finishDelete(deleted);
      await waitFor(() =>
        expect(document.querySelector('.memory-count')).toHaveFocus(),
      );
    });

    it('a 404 on delete says the memory is gone', async () => {
      const user = userEvent.setup();
      vi.mocked(daemon.deleteMemory).mockRejectedValue(
        new DaemonHttpError(404, { error: 'memory not found' }),
      );
      renderPage();
      await screen.findByText('Likes tea');
      await user.click(screen.getByRole('button', { name: 'Delete' }));
      vi.mocked(daemon.recentMemories).mockResolvedValue([]);
      await user.click(screen.getByRole('button', { name: 'Delete memory' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(MEMORY_GONE);
    });
  });

  it('shows hidden characters as markers', async () => {
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', {
        content: `Likes${ZWSP}tea`,
        tags: [`dr${ZWSP}ink`],
      }),
    ]);
    vi.mocked(daemon.listFacts).mockResolvedValue([
      factFixture('f1', { value: `Short${ZWSP}answers` }),
    ]);
    vi.mocked(daemon.listMemoryEntities).mockResolvedValue([
      entityFixture('e1', { name: `Ana${ZWSP}` }),
    ]);
    vi.mocked(daemon.listMemoryRelationships).mockResolvedValue([
      relationshipFixture('r1', { summary: `Friends${ZWSP}` }),
    ]);
    renderPage();

    const item = (await screen.findByText(`Likes${HIDDEN_MARKER}tea`)).closest(
      'li',
    ) as HTMLElement;
    expect(within(item).getByText(`dr${HIDDEN_MARKER}ink`)).toBeVisible();
    expect(
      within(item).getAllByText('This text contains 1 invisible character'),
    ).toHaveLength(2);

    expect(
      await screen.findByText(`Short${HIDDEN_MARKER}answers`),
    ).toBeVisible();
    expect(await screen.findByText(`Ana${HIDDEN_MARKER}`)).toBeVisible();
    expect(screen.getByText(`Friends${HIDDEN_MARKER}`)).toBeVisible();
    expect(
      screen.getAllByText('This text contains 1 invisible character'),
    ).toHaveLength(5);
  });

  it('the editor can remove invisible characters', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { content: `Likes${TAG_A}tea` }),
    ]);
    renderPage();
    await screen.findByText(`Likes${TAG_MARKER}tea`);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit memory' });
    expect(
      within(form).getByText('This text contains 1 invisible character'),
    ).toBeVisible();

    await user.click(
      within(form).getByRole('button', { name: 'Remove invisible characters' }),
    );
    expect(
      within(form).queryByText('This text contains 1 invisible character'),
    ).not.toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(daemon.updateMemory).toHaveBeenCalledWith('m1', {
        content: 'Likestea',
      }),
    );
  });

  it('the editor keeps zero-width spaces, which the daemon accepts', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { content: `Likes${ZWSP}tea` }),
    ]);
    renderPage();
    await screen.findByText(`Likes${HIDDEN_MARKER}tea`);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit memory' });
    expect(
      within(form).getByText('This text contains 1 invisible character'),
    ).toBeVisible();
    expect(
      within(form).queryByRole('button', {
        name: 'Remove invisible characters',
      }),
    ).not.toBeInTheDocument();
  });

  it('a memory already over 8,000 characters can still have its tags edited', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { content: 'a'.repeat(8_001), tags: ['old'] }),
    ]);
    renderPage();
    await screen.findByText('a'.repeat(8_001));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit memory' });
    expect(within(form).queryByRole('alert')).not.toBeInTheDocument();

    const tags = within(form).getByRole('textbox', { name: 'Tags' });
    await user.clear(tags);
    await user.type(tags, 'new');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(daemon.updateMemory).toHaveBeenCalledWith('m1', {
        tags: ['new'],
      }),
    );
  });

  it('a changed memory over 8,000 characters is still refused', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { content: 'a'.repeat(8_001) }),
    ]);
    renderPage();
    await screen.findByText('a'.repeat(8_001));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit memory' });
    fireEvent.change(
      within(form).getByRole('textbox', { name: 'Memory text' }),
      {
        target: { value: 'b'.repeat(8_001) },
      },
    );
    expect(within(form).getByRole('alert')).toHaveTextContent('8,001 / 8,000');
    expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('renders model text as text, never markup', async () => {
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { content: '<img src=x onerror=alert(1)>' }),
    ]);
    const { container } = renderPage();
    expect(
      await screen.findByText('<img src=x onerror=alert(1)>'),
    ).toBeVisible();
    expect(container.querySelector('img')).toBeNull();
  });

  describe('where it was used', () => {
    beforeEach(() => {
      vi.mocked(daemon.recentMemories).mockResolvedValue([
        memoryFixture('m1', { content: 'Likes tea' }),
      ]);
    });

    it('shows relationships and the facts that cite the memory', async () => {
      const user = userEvent.setup();
      vi.mocked(daemon.listFacts).mockResolvedValue([
        factFixture('f1', {
          predicate: 'favorite_drink',
          value: 'Green tea',
          evidenceMemoryIds: ['m1'],
        }),
        factFixture('f2', { value: 'Unrelated', evidenceMemoryIds: ['other'] }),
      ]);
      vi.mocked(daemon.traceMemory).mockResolvedValue({
        memory: memoryFixture('m1'),
        relationships: [
          relationshipFixture('r1', {
            relationshipType: 'enjoys',
            summary: 'Drinks it daily',
            sourceAgentName: 'You',
            targetAgentName: 'Tea',
          }),
        ],
        entities: [],
      });
      renderPage();
      await screen.findByText('Likes tea');

      const toggle = screen.getByRole('button', { name: 'Where it was used' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await user.click(toggle);
      expect(daemon.traceMemory).toHaveBeenCalledWith('m1');
      expect(toggle).toHaveAttribute('aria-expanded', 'true');

      const relationships = await screen.findByRole('region', {
        name: 'Relationships',
      });
      expect(relationships).toHaveTextContent(
        'enjoys: You → Tea · Drinks it daily',
      );
      expect(screen.getByRole('region', { name: 'Facts' })).toHaveTextContent(
        'favorite drink: Green tea',
      );
      expect(
        screen.getByRole('region', { name: 'Facts' }),
      ).not.toHaveTextContent('Unrelated');

      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(
        screen.queryByRole('region', { name: 'Relationships' }),
      ).not.toBeInTheDocument();
    });

    it('closing the trail while it loads keeps it closed', async () => {
      const user = userEvent.setup();
      let release: (
        value: Awaited<ReturnType<typeof daemon.traceMemory>>,
      ) => void = () => undefined;
      vi.mocked(daemon.traceMemory).mockImplementation(
        () => new Promise((resolve) => (release = resolve)),
      );
      renderPage();
      await screen.findByText('Likes tea');
      const toggle = screen.getByRole('button', { name: 'Where it was used' });
      await user.click(toggle);
      expect(await screen.findByText('Loading…')).toBeVisible();

      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await act(async () => {
        release({
          memory: memoryFixture('m1'),
          relationships: [],
          entities: [],
        });
      });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(
        screen.queryByText('Nothing else cites this memory.'),
      ).not.toBeInTheDocument();
    });

    it('an uncited memory says so', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Likes tea');
      await user.click(
        screen.getByRole('button', { name: 'Where it was used' }),
      );
      expect(
        await screen.findByText('Nothing else cites this memory.'),
      ).toBeVisible();
    });

    it('a failed trail says it could not load', async () => {
      const user = userEvent.setup();
      vi.mocked(daemon.traceMemory).mockRejectedValue(
        new DaemonHttpError(503, { error: 'Memory is busy' }),
      );
      renderPage();
      await screen.findByText('Likes tea');
      await user.click(
        screen.getByRole('button', { name: 'Where it was used' }),
      );
      expect(await screen.findByText('Couldn’t load the trail.')).toBeVisible();
    });
  });
});

describe('MemoryPage: About you', () => {
  it('opens the selected core entry even when its wording differs from the search', async () => {
    vi.mocked(daemon.coreMemory).mockResolvedValue({
      user: {
        used: 14,
        limit: 1500,
        entries: [{ id: 'u1', content: 'Prefers metric', flagged: [] }],
      },
      notes: { used: 0, limit: 2500, entries: [] },
    });
    renderClosed(
      <MemoryPage
        agentId="agent-main"
        agentName="Nova"
        online
        epoch={1}
        target={{ id: 'u1', query: 'measurements' }}
      />,
    );
    const title = await screen.findByText('Prefers metric');
    await waitFor(() => expect(title.closest('summary')).toHaveFocus());
    expect(row('About you').open).toBe(true);
    expect(title).toBeVisible();
    expect(screen.queryByText(MEMORY_SEARCH_EMPTY)).toBeNull();
    expect(daemon.recentMemories).not.toHaveBeenCalled();
    expect(daemon.searchMemories).toHaveBeenCalledWith(
      'measurements',
      'agent-main',
      200,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });

  it('keeps notes about you separate from the agent’s own notes', async () => {
    const entry = (id: string, content: string) => ({
      used: content.length,
      limit: 1500,
      entries: [{ id, content, flagged: [] }],
    });
    vi.mocked(daemon.coreMemory).mockResolvedValue({
      user: entry('u1', 'Prefers metric'),
      notes: entry('n1', 'Needs bun'),
    });
    renderPage();
    await screen.findByText('Prefers metric');
    expect(within(part('About you')).getByText('Prefers metric')).toBeVisible();
    expect(within(part('Agent notes')).getByText('Needs bun')).toBeVisible();
    expect(within(part('About you')).queryByText('Needs bun')).toBeNull();
    expect(daemon.coreMemory).toHaveBeenCalledWith('agent-main', {
      signal: expect.any(AbortSignal),
    });
  });

  it('Refresh reads the always-on blocks again', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(MEMORY_EMPTY);
    const before = vi.mocked(daemon.coreMemory).mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(daemon.coreMemory).toHaveBeenCalledTimes(before + 1),
    );
  });

  it('recovers a failed note read without reporting an empty memory', async () => {
    vi.mocked(daemon.coreMemory).mockRejectedValueOnce(
      new DaemonHttpError(503, { error: 'Notes are unavailable' }),
    );
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Notes are unavailable',
    );
    expect(screen.queryByText(MEMORY_EMPTY)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText(MEMORY_EMPTY)).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  async function openAbout() {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('region', { name: 'About you' });
    return user;
  }

  it('opens a note editor directly for the empty About you row', async () => {
    await openAbout();
    expect(
      within(part('About you')).getByRole('textbox', {
        name: 'Add to About you',
      }),
    ).toBeVisible();
  });

  it('counts the always-on entries and drops the empty claim', async () => {
    vi.mocked(daemon.coreMemory).mockResolvedValue({
      user: {
        used: 14,
        limit: 1500,
        entries: [{ id: 'c1', content: 'Prefers metric', flagged: [] }],
      },
      notes: { used: 0, limit: 2500, entries: [] },
    });
    await openAbout();
    expect(await screen.findByText('1 thing remembered')).toBeVisible();
    expect(within(part('About you')).getByText('1 note')).toBeVisible();
    expect(screen.queryByText(FACTS_EMPTY)).toBeNull();
  });

  it('puts preferences first and edits a fact by replacing it', async () => {
    vi.mocked(daemon.listFacts).mockResolvedValue([
      factFixture('f1', {
        predicate: 'communication_preference',
        value: 'Prefers short answers',
      }),
      factFixture('f2', { predicate: 'lives_in', value: 'Lisbon' }),
    ]);
    const user = await openAbout();

    await screen.findByText('Lisbon');
    const about = within(part('Saved facts')).getAllByRole('listitem');
    // Preferences come first.
    expect(about[0]).toHaveTextContent('Prefers short answers');
    expect(about[0]).toHaveTextContent('communication preference');
    const told = about[1];
    expect(within(told).getByText('Lisbon')).toBeVisible();

    await user.click(within(told).getByRole('button', { name: 'Edit' }));
    expect(screen.getByText(FACT_EDIT_HINT)).toBeVisible();
    const form = screen.getByRole('form', { name: 'Edit fact' });
    const save = within(form).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    const text = within(form).getByRole('textbox', { name: 'Fact' });
    await user.clear(text);
    expect(save).toBeDisabled();
    await user.type(text, '  Porto ');
    await user.click(save);
    await waitFor(() =>
      expect(daemon.replaceFact).toHaveBeenCalledWith('f2', 'Porto'),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('form', { name: 'Edit fact' }),
      ).not.toBeInTheDocument(),
    );
  });

  it('refuses a fact over 500 characters', async () => {
    vi.mocked(daemon.listFacts).mockResolvedValue([factFixture('f1')]);
    const user = await openAbout();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit fact' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Fact' }), {
      target: { value: 'a'.repeat(501) },
    });
    expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('501 / 500');
  });

  it('the fact editor can remove invisible characters', async () => {
    vi.mocked(daemon.listFacts).mockResolvedValue([
      factFixture('f1', { value: `Short${TAG_A}answers` }),
    ]);
    const user = await openAbout();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit fact' });
    expect(
      within(form).getByText('This text contains 1 invisible character'),
    ).toBeVisible();

    await user.click(
      within(form).getByRole('button', { name: 'Remove invisible characters' }),
    );
    expect(
      within(form).queryByText('This text contains 1 invisible character'),
    ).not.toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(daemon.replaceFact).toHaveBeenCalledWith('f1', 'Shortanswers'),
    );
  });

  it('forgetting a fact asks first', async () => {
    vi.mocked(daemon.listFacts).mockResolvedValue([factFixture('f1')]);
    const user = await openAbout();
    await user.click(await screen.findByRole('button', { name: 'Forget' }));
    expect(screen.getByText(DELETE_FACT_PROMPT)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Keep' }));
    expect(daemon.deleteFact).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Forget' }));
    vi.mocked(daemon.listFacts).mockResolvedValue([]);
    // The confirm row's Forget is the button next to Keep.
    const confirm = screen.getByRole('group', { name: 'Confirm' });
    await user.click(within(confirm).getByRole('button', { name: 'Forget' }));
    await waitFor(() => expect(daemon.deleteFact).toHaveBeenCalledWith('f1'));
    expect(await screen.findByText(MEMORY_EMPTY)).toBeVisible();
  });

  it('replaced facts are labelled and read-only after “Show replaced”', async () => {
    vi.mocked(daemon.listFacts).mockImplementation(async (options) =>
      options.includeInactive
        ? [
            factFixture('f2'),
            factFixture('f1', { status: 'superseded', value: 'Old value' }),
          ]
        : [factFixture('f2')],
    );
    const user = await openAbout();
    await screen.findByText('Prefers short answers');
    expect(part('Saved facts')).not.toHaveTextContent(`· ${REPLACED_LABEL}`);

    await user.click(
      screen.getByRole('switch', { name: 'Show replaced facts' }),
    );
    const old = (await screen.findByText('Old value')).closest(
      'li',
    ) as HTMLElement;
    expect(daemon.listFacts).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeInactive: true }),
    );
    expect(old).toHaveTextContent(REPLACED_LABEL);
    expect(within(old).queryByRole('button')).not.toBeInTheDocument();
  });

  it('a fact with an object and no value cannot be edited', async () => {
    vi.mocked(daemon.listFacts).mockResolvedValue([
      factFixture('f1', {
        predicate: 'works_with',
        value: null,
        objectKind: 'external',
        objectId: 'e1',
        objectName: 'Ada',
      }),
    ]);
    await openAbout();
    expect(await screen.findByText('Ada')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Edit' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Forget' })).toBeVisible();
  });
});

describe('MemoryPage: People & things', () => {
  async function openPeople() {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('region', { name: 'People and things' });
    return user;
  }

  it('lists entities and relationships and removes an entity after asking', async () => {
    vi.mocked(daemon.listMemoryEntities).mockResolvedValue([
      entityFixture('e1', {
        name: 'Ada',
        aliases: ['Countess'],
        summary: 'A friend',
      }),
      entityFixture('owner', { kind: 'user', name: 'You' }),
    ]);
    vi.mocked(daemon.listMemoryRelationships).mockResolvedValue([
      relationshipFixture('r1', {
        sourceAgentName: 'You',
        targetAgentName: 'Ada',
        relationshipType: 'knows',
        summary: 'Met in 2020',
      }),
    ]);
    const user = await openPeople();

    const list = await screen.findByRole('list', { name: 'People and things' });
    const ada = within(list).getByText('Ada').closest('li') as HTMLElement;
    expect(within(ada).getByText('Countess')).toBeVisible();
    expect(within(ada).getByText('A friend')).toBeVisible();
    const connections = screen.getByRole('list', { name: 'Connections' });
    expect(connections).toHaveTextContent('You → Ada · knows');
    expect(within(connections).getByText('Met in 2020')).toBeVisible();
    // Deleting the user entity is soft, and the page says so.
    expect(
      screen.getByText(
        'Your companion adds this again when it learns about you.',
      ),
    ).toBeVisible();

    await user.click(within(ada).getByRole('button', { name: 'Forget' }));
    expect(screen.getByText(DELETE_ENTITY_PROMPT)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Keep' }));
    expect(daemon.deleteMemoryEntity).not.toHaveBeenCalled();

    await user.click(within(ada).getByRole('button', { name: 'Forget' }));
    await user.click(
      within(screen.getByRole('group', { name: 'Confirm' })).getByRole(
        'button',
        { name: 'Forget' },
      ),
    );
    await waitFor(() =>
      expect(daemon.deleteMemoryEntity).toHaveBeenCalledWith('external', 'e1'),
    );
  });

  it('an entity that still has memories shows the daemon’s refusal', async () => {
    const refusal = 'This entity still has memories; delete them first';
    vi.mocked(daemon.listMemoryEntities).mockResolvedValue([
      entityFixture('e1', { kind: 'agent', name: 'Helper' }),
    ]);
    vi.mocked(daemon.deleteMemoryEntity).mockRejectedValue(
      new DaemonHttpError(409, { error: refusal }),
    );
    const user = await openPeople();

    await user.click(await screen.findByRole('button', { name: 'Forget' }));
    await user.click(
      within(screen.getByRole('group', { name: 'Confirm' })).getByRole(
        'button',
        { name: 'Forget' },
      ),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(refusal);
    // The message sits beside the entity, not in a second alert.
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(alert.closest('li')).toHaveTextContent('Helper');
  });
});

describe('MemoryPage: page', () => {
  it('keeps a copy of the memories for this agent or all agents', async () => {
    renderPage();
    await screen.findByText(MEMORY_EMPTY);
    const copy = within(part('Manage memories'));
    expect(copy.getByRole('radio', { name: 'This agent' })).toBeChecked();
    expect(copy.getByRole('radio', { name: 'All agents' })).toBeVisible();
    expect(copy.getByRole('button', { name: 'Save file' })).toBeEnabled();
  });

  it('leaves the daemon-wide index check to Diagnostics', async () => {
    renderPage();
    await screen.findByText(MEMORY_EMPTY);
    expect(
      screen.queryByRole('button', { name: 'Check memory search status' }),
    ).toBeNull();
  });

  it('offline shows the unreachable text and no lists', () => {
    renderPage({ online: false });
    expect(screen.getByText(COMPANION_UNREACHABLE)).toBeVisible();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(daemon.recentMemories).not.toHaveBeenCalled();
  });

  it('a read error shows an alert with Refresh', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.recentMemories).mockRejectedValueOnce(
      new DaemonHttpError(503, { error: 'Memory is busy' }),
    );
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Memory is busy',
    );
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(daemon.recentMemories).toHaveBeenCalledTimes(2);
  });

  it('a failed delete shows an alert that Refresh clears', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.recentMemories).mockResolvedValue([
      memoryFixture('m1', { content: 'Likes tea' }),
    ]);
    vi.mocked(daemon.deleteMemory).mockRejectedValue(
      new DaemonHttpError(503, { error: 'Memory is busy' }),
    );
    renderPage();
    await screen.findByText('Likes tea');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(
      within(screen.getByRole('group', { name: 'Confirm' })).getByRole(
        'button',
        { name: 'Delete memory' },
      ),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Memory is busy',
    );

    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
