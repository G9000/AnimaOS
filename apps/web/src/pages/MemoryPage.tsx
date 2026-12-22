import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { SectionTabs } from '../components/SectionTabs';
import type { CoreMemory, MemoryType } from '@animaos/sdk';

import { PhosphorIcon } from '../components/PhosphorIcon';
import { EntityList, entityKey } from '../components/memory/EntityList';
import { ExportMenu } from '../components/memory/ExportMenu';
import { FactList } from '../components/memory/FactList';
import { MemoryList } from '../components/memory/MemoryList';
import { CoreMemoryPanel } from '../components/memory/CoreMemoryPanel';
import { useMemory } from '../hooks/useMemory';
import { useLatest } from '../hooks/useLatest';
import { useResetOnChange } from '../hooks/useResetOnChange';
import { daemon } from '../lib/daemon-api';
import { COMPANION_UNREACHABLE } from '../lib/approvals';
import {
  ENTITIES_EMPTY,
  FACTS_EMPTY,
  FACTS_EMPTY_BESIDE_CORE,
  MEMORY_EMPTY,
  MEMORY_PAGE_LIMIT,
  MEMORY_SEARCH_EMPTY,
  MEMORY_SORT_LABELS,
  MEMORY_TYPES,
  MEMORY_TYPE_LABELS,
  coreBlockLabel,
  filterByType,
  groupFacts,
  sortMemories,
  type MemorySort,
} from '../lib/memory';

export interface MemoryPageProps {
  /** The companion. */
  agentId: string;
  online: boolean;
  /** `LiveState.epoch`: a snapshot or resync reads again. */
  epoch: number;
}

const TYPE_OPTIONS = ['all', ...MEMORY_TYPES] as const;
const TABS = [
  { id: 'memories', label: 'Memories', icon: 'memory' },
  { id: 'about', label: 'About you', icon: 'user' },
  { id: 'notes', label: 'Agent notes', icon: 'doc' },
  { id: 'people', label: 'People & things', icon: 'agents' },
] as const;
type TabId = (typeof TABS)[number]['id'];

const TAB_STORAGE_KEY = 'anima.memory.tab';
const LOADING_TEXT = 'Loading memory…';
const NO_TYPE_MATCH = 'No memories of this type.';

function readTab(): TabId {
  try {
    const stored = sessionStorage.getItem(TAB_STORAGE_KEY);
    if (TABS.some((tab) => tab.id === stored)) return stored as TabId;
  } catch {
    // Storage can be blocked; the page works without it.
  }
  return 'memories';
}

function rememberTab(tab: TabId) {
  try {
    sessionStorage.setItem(TAB_STORAGE_KEY, tab);
  } catch {
    // Not remembered; nothing else depends on it.
  }
}

/** Spec §15.4: what the companion remembers, with edit and delete. Model
 *  text renders only through `RevealedText`. */
export function MemoryPage({ agentId, online, epoch }: MemoryPageProps) {
  const view = useMemory({ agentId, epoch, enabled: online });
  const [tab, setTab] = useState<TabId>(readTab);
  const [searchText, setSearchText] = useState('');
  const [typeFilter, setTypeFilter] = useState<MemoryType | 'all'>('all');
  const [pickedSort, setPickedSort] = useState<MemorySort | null>(null);
  const [removingEntity, setRemovingEntity] = useState<string | null>(null);
  // Entries in the two always-on blocks, for their tabs' counts; the panel
  // keeps them current after edits. Refresh reads the blocks again too.
  const [coreEntries, setCoreEntries] = useState({ user: 0, notes: 0 });
  const [coreReload, setCoreReload] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useResetOnChange([agentId, epoch], () =>
    setCoreEntries({ user: 0, notes: 0 }),
  );
  const countCore = (memory: CoreMemory) =>
    setCoreEntries({
      user: memory.user.entries.length,
      notes: memory.notes.entries.length,
    });
  const latestCountCore = useLatest(countCore);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    daemon.coreMemory(agentId, { signal: controller.signal }).then(
      (memory) => {
        if (!controller.signal.aborted) latestCountCore.current(memory);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [agentId, epoch, online, coreReload, latestCountCore]);
  const refresh = () => {
    view.refresh();
    setCoreReload((value) => value + 1);
  };

  const searching = view.query !== '';
  const sort: MemorySort = searching
    ? (pickedSort ?? 'relevance')
    : pickedSort && pickedSort !== 'relevance'
      ? pickedSort
      : 'newest';
  const focusHeading = () => headingRef.current?.focus();

  const selectTab = (next: TabId) => {
    setTab(next);
    rememberTab(next);
  };
  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    view.search(searchText.trim());
  };

  // A refused removal belongs to its entity: it shows beside it on the People
  // tab and nowhere else, so it does not follow the owner to the other tabs.
  const entityRefused =
    removingEntity !== null &&
    view.error !== null &&
    view.entities.some((entity) => entityKey(entity) === removingEntity);
  const entityError =
    tab === 'people' && entityRefused && removingEntity && view.error
      ? { key: removingEntity, message: view.error }
      : null;
  const headerError = entityRefused ? null : view.error;

  if (!online) {
    return (
      <div className="memory-page">
        <p className="memory-empty" role="status">
          {COMPANION_UNREACHABLE}
        </p>
      </div>
    );
  }

  // Always-on entries have their own tabs; the list holds everything else.
  const ordinary = view.memories.filter(
    (memory) => coreBlockLabel(memory.tags) === null,
  );
  const memoriesCount = `${ordinary.length}${
    view.memories.length >= MEMORY_PAGE_LIMIT ? '+' : ''
  }`;
  const shown = sortMemories(filterByType(ordinary, typeFilter), sort);
  const groups = groupFacts(view.facts);

  const panel = !view.loaded ? (
    <p className="memory-empty" role="status">
      {LOADING_TEXT}
    </p>
  ) : tab === 'memories' ? (
    <>
      <div className="memory-toolbar">
        <form className="memory-search" role="search" onSubmit={submitSearch}>
          <Button type="submit" aria-label="Search" title="Search">
            <PhosphorIcon name="search" />
          </Button>
          <Input
            ref={searchRef}
            type="search"
            aria-label="Search memories"
            placeholder="Search memories"
            value={searchText}
            onValueChange={setSearchText}
          />
          {(searching || searchText !== '') && (
            <Button
              type="button"
              aria-label="Clear"
              title="Clear search"
              onClick={() => {
                setSearchText('');
                if (searching) view.search('');
                searchRef.current?.focus();
              }}
            >
              <PhosphorIcon name="close" />
            </Button>
          )}
        </form>
        <select
          className="memory-type-select"
          aria-label="Filter memories by type"
          value={typeFilter}
          onChange={(event) =>
            setTypeFilter(event.target.value as typeof typeFilter)
          }
        >
          {TYPE_OPTIONS.map((type) => (
            <option key={type} value={type}>
              {type === 'all' ? 'All types' : MEMORY_TYPE_LABELS[type]}
            </option>
          ))}
        </select>
        <select
          aria-label="Sort memories"
          value={sort}
          onChange={(event) => setPickedSort(event.target.value as MemorySort)}
        >
          {(searching
            ? (['relevance', 'newest', 'oldest', 'importance'] as const)
            : (['newest', 'oldest', 'importance'] as const)
          ).map((option) => (
            <option key={option} value={option}>
              {MEMORY_SORT_LABELS[option]}
            </option>
          ))}
        </select>
      </div>
      {ordinary.length === 0 ? (
        <p className="memory-empty">
          {searching ? MEMORY_SEARCH_EMPTY : MEMORY_EMPTY}
        </p>
      ) : shown.length === 0 ? (
        <p className="memory-empty">{NO_TYPE_MATCH}</p>
      ) : (
        <MemoryList
          memories={shown}
          facts={view.facts}
          onEdit={view.edit}
          onDelete={view.remove}
          onTrace={view.trace}
          onDone={focusHeading}
        />
      )}
    </>
  ) : tab === 'about' ? (
    <>
      <CoreMemoryPanel
        agentId={agentId}
        epoch={epoch}
        reload={coreReload}
        blocks={['user']}
        onChange={countCore}
      />
      <div className="memory-facts-head">
        <h4>Other things it knows</h4>
        <label className="memory-meta">
          <input
            type="checkbox"
            checked={view.includeReplaced}
            onChange={(event) => view.setIncludeReplaced(event.target.checked)}
          />{' '}
          Show replaced facts
        </label>
      </div>
      {view.facts.length === 0 ? (
        <p className="memory-empty">
          {coreEntries.user > 0 ? FACTS_EMPTY_BESIDE_CORE : FACTS_EMPTY}
        </p>
      ) : (
        <>
          {groups.preferences.length > 0 && (
            <section className="memory-group" aria-label="Preferences">
              <h4>Preferences</h4>
              <FactList
                facts={groups.preferences}
                onReplace={view.replaceFact}
                onForget={view.removeFact}
                onDone={focusHeading}
              />
            </section>
          )}
          {groups.about.length > 0 && (
            <section
              className="memory-group"
              aria-label="Things you’ve told me"
            >
              <h4>Things you’ve told me</h4>
              <FactList
                facts={groups.about}
                onReplace={view.replaceFact}
                onForget={view.removeFact}
                onDone={focusHeading}
              />
            </section>
          )}
        </>
      )}
    </>
  ) : tab === 'notes' ? (
    <CoreMemoryPanel
      agentId={agentId}
      epoch={epoch}
      reload={coreReload}
      blocks={['notes']}
      onChange={countCore}
    />
  ) : view.entities.length === 0 && view.relationships.length === 0 ? (
    <p className="memory-empty">{ENTITIES_EMPTY}</p>
  ) : (
    <EntityList
      entities={view.entities}
      relationships={view.relationships}
      onRemove={view.removeEntity}
      onRemoving={(entity) => setRemovingEntity(entityKey(entity))}
      error={entityError}
      onDone={focusHeading}
    />
  );

  const counts = {
    memories: memoriesCount,
    about: view.facts.length + coreEntries.user,
    notes: coreEntries.notes,
    people: view.entities.length,
  };
  return (
    <div className="memory-page">
      <h2 className="sr-only">What your companion remembers</h2>
      <SectionTabs
        label="Memory"
        items={TABS.map(({ id, label, icon }) => ({
          id,
          label: (
            <>
              <PhosphorIcon name={icon} size={16} />
              {label}
              {view.loaded && <span className="memory-tab-count" aria-hidden>{counts[id]}</span>}
            </>
          ),
        }))}
        value={tab}
        onChange={selectTab}
        activation="automatic"
        actions={
          <div className="memory-header">
            <Button className="memory-action" onClick={refresh} title="Refresh">
              <PhosphorIcon name="again" />
              <span>Refresh</span>
            </Button>
            <ExportMenu agentId={agentId} />
          </div>
        }
      >
        {headerError && <p className="memory-error" role="alert">{headerError}</p>}
        <h3 className="sr-only" ref={headingRef} tabIndex={-1}>
          {TABS.find(({ id }) => id === tab)?.label}
        </h3>
        {panel}
      </SectionTabs>
    </div>
  );
}
