import { useEffect, useId, useRef, useState } from 'react';
import {
  DaemonHttpError,
  type AgentPersonality,
  type SaveAgentPersonality,
} from '@animaos/sdk';
import { daemon } from '../../lib/daemon-api';
import {
  COMPANION_PRESETS as PRESETS,
  type PersonalityPreset,
} from '../../lib/companion-personality';
import {
  personalitySection,
  updatePersonalitySection,
} from '../../lib/personality-document';
import './personality.css';
import { useResetOnChange } from '../../hooks/useResetOnChange';
import { useLatest } from '../../hooks/useLatest';
import { SettingsChoice, SettingsMore } from '../settings/SettingsKit';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

type Loader = (
  id: string,
  options: { signal?: AbortSignal },
) => Promise<AgentPersonality>;
type Saver = (
  id: string,
  input: SaveAgentPersonality,
) => Promise<AgentPersonality>;
const PRESET_NOTES: Record<PersonalityPreset, string> = {
  quiet: 'Short answers. Waits for you to ask.',
  balanced: 'Suggests a next step when it helps.',
  driven: 'Takes the lead and says why.',
};
const SOURCE_LABELS = {
  agent_config: 'Saved agent personality',
  workspace_soul: 'Workspace personality',
  profile_soul: 'Agent personality file',
};

export function PersonalityEditor({
  agentId,
  disabled = false,
  compactProfile = false,
  loadPersonality = daemon.agentPersonality,
  savePersonality = daemon.saveAgentPersonality,
}: {
  agentId: string;
  disabled?: boolean;
  /** One row with the three styles, instead of the whole document. */
  compactProfile?: boolean;
  loadPersonality?: Loader;
  savePersonality?: Saver;
}) {
  const id = useId();
  const [saved, setSaved] = useState<AgentPersonality | null>(null);
  const [draft, setDraft] = useState('');
  const [versions, setVersions] = useState<AgentPersonality[]>([]);
  const lineNumbers = useRef<HTMLPreElement>(null);
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const [testing, setTesting] = useState(false);
  const [testPrompt, setTestPrompt] = useState('');
  const [previewResult, setPreviewResult] = useState<{
    content: string;
    prompt: string;
    text: string;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const generation = useRef({ value: 0 });
  const dirtyRef = useLatest(saved !== null && draft !== saved.content);
  const savePending = useRef(false);
  const announcing = useRef(false);

  useResetOnChange([agentId, attempt, loadPersonality], () => {
    setLoading(true);
    setSaved(null);
    setDraft('');
    setSaving(false);
    setConflict(false);
    setError(null);
    setNotice(null);
    setVersions([]);
    setTestPrompt('');
    setPreviewResult(null);
    setPreviewLoading(false);
    setPreviewError(null);
  });
  useEffect(() => {
    const changed = (event: Event) => {
      if (
        (event as CustomEvent<string>).detail !== agentId ||
        announcing.current
      )
        return;
      if (dirtyRef.current && !compactProfile) setConflict(true);
      else setAttempt((value) => value + 1);
    };
    window.addEventListener('anima:personality-changed', changed);
    return () =>
      window.removeEventListener('anima:personality-changed', changed);
  }, [agentId, compactProfile, dirtyRef]);
  useEffect(() => {
    const counter = generation.current;
    const current = ++counter.value;
    const controller = new AbortController();
    savePending.current = false;
    void loadPersonality(agentId, { signal: controller.signal }).then(
      (result) => {
        if (counter.value !== current) return;
        setSaved(result);
        setDraft(result.content);
        setLoading(false);
      },
      (caught) => {
        if (counter.value !== current) return;
        setError(
          caught instanceof Error
            ? caught.message
            : 'Could not load personality.',
        );
        setLoading(false);
      },
    );
    return () => {
      ++counter.value;
      controller.abort();
    };
  }, [agentId, attempt, loadPersonality]);

  const used = [...draft].length;
  const dirty = saved !== null && draft !== saved.content;
  const valid = draft.trim().length > 0 && used <= (saved?.maxChars ?? 0);
  const busy = disabled || loading || saving;
  const save = async (content = draft) => {
    if (
      !saved ||
      content === saved.content ||
      !content.trim() ||
      [...content].length > saved.maxChars ||
      busy ||
      conflict ||
      savePending.current
    )
      return;
    const counter = generation.current;
    const current = counter.value;
    savePending.current = true;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result = await savePersonality(agentId, {
        content,
        revision: saved.revision,
      });
      if (counter.value !== current) return;
      setSaved(result);
      setVersions((current) => [saved, ...current].slice(0, 8));
      setDraft(result.content);
      setNotice(
        compactProfile
          ? 'Changed. It starts with your next message.'
          : 'Personality saved. New turns will use these instructions.',
      );
      // The style row and the document show the same personality.
      announcing.current = true;
      window.dispatchEvent(
        new CustomEvent('anima:personality-changed', { detail: agentId }),
      );
      announcing.current = false;
    } catch (caught) {
      if (counter.value !== current) return;
      setConflict(caught instanceof DaemonHttpError && caught.status === 409);
      setError(
        caught instanceof Error
          ? caught.message
          : 'Could not save personality.',
      );
    } finally {
      if (counter.value === current) {
        savePending.current = false;
        setSaving(false);
      }
    }
  };

  const presetOf = (content: string) =>
    (Object.keys(PRESETS) as PersonalityPreset[]).find(
      (preset) =>
        personalitySection(content, 'communication').trim() === PRESETS[preset],
    ) ?? null;
  const currentPreset = presetOf(draft);
  const savedPreset = saved ? presetOf(saved.content) : null;
  const choosePreset = (preset: PersonalityPreset) => {
    const next = updatePersonalitySection(
      draft,
      'communication',
      PRESETS[preset],
    );
    setDraft(next);
    setNotice(null);
    return next;
  };
  const tryPersonality = async () => {
    const content = draft;
    const prompt = testPrompt.trim();
    if (!prompt || previewLoading || busy) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const result = await daemon.previewPersonality(agentId, {
        content,
        prompt,
      });
      setPreviewResult({ content, prompt, text: result.text });
    } catch (caught) {
      setPreviewError(
        caught instanceof Error
          ? caught.message
          : 'Could not preview this personality.',
      );
    } finally {
      setPreviewLoading(false);
    }
  };

  if (compactProfile) {
    const options = (Object.keys(PRESETS) as PersonalityPreset[]).map(
      (value) => ({
        value,
        label: value[0].toUpperCase() + value.slice(1),
      }),
    );
    const style =
      options.find((option) => option.value === currentPreset)?.label ??
      'Custom';
    return (
      <SettingsMore
        className="personality-choice"
        title="How much it takes the lead"
        part="lead"
        value={
          loading
            ? 'Loading…'
            : error
              ? 'Check settings'
              : dirty
                ? `${style} · Unsaved`
                : style
        }
        eager
      >
        {error && <p role="alert">{error}</p>}
        {!loading && !saved && (
          <button
            type="button"
            className="ui-button"
            disabled={disabled}
            onClick={() => setAttempt((value) => value + 1)}
          >
            Retry
          </button>
        )}
        {saved && (
          <>
            <p className="sk-note">
              {savedPreset === null
                ? 'Saving a style replaces the communication section of your personal instructions.'
                : PRESET_NOTES[savedPreset]}
            </p>
            <div className="sk-actions">
              <SettingsChoice
                label="Personality"
                options={options}
                value={currentPreset}
                disabled={busy}
                onChange={(preset) => {
                  const next = choosePreset(preset);
                  if (savedPreset !== null) void save(next);
                }}
              />
              {dirty && (
                <button
                  type="button"
                  className="ui-button is-primary"
                  disabled={busy || !valid || conflict}
                  onClick={() => void save()}
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
              )}
            </div>
            {notice && <p role="status">{notice}</p>}
          </>
        )}
      </SettingsMore>
    );
  }

  const lineCount = draft.split('\n').length;
  return (
    <section
      className="soul-editor"
      aria-labelledby={`${id}-title`}
      aria-busy={loading || saving}
    >
      <div className="soul-toolbar">
        <h3 id={`${id}-title`} className="soul-title">
          {saved?.path ?? 'SOUL.md'}
        </h3>
        {saved && (
          <span className="soul-state">
            {dirty ? 'Unsaved changes' : SOURCE_LABELS[saved.source]}
          </span>
        )}
        {saved && (
          <div className="soul-toolbar-actions">
            <div className="sk-segmented" role="group" aria-label="View">
              <button
                type="button"
                aria-pressed={mode === 'write'}
                onClick={() => setMode('write')}
              >
                Write
              </button>
              <button
                type="button"
                aria-pressed={mode === 'preview'}
                onClick={() => setMode('preview')}
              >
                Preview
              </button>
            </div>
            <button
              type="button"
              className="ui-button"
              aria-expanded={testing}
              onClick={() => setTesting((value) => !value)}
            >
              Test it
            </button>
            <button
              type="button"
              className="ui-button is-primary"
              disabled={busy || !dirty || !valid || conflict}
              onClick={() => void save()}
            >
              {saving ? 'Saving personality…' : 'Save personality'}
            </button>
          </div>
        )}
      </div>
      <p className="soul-help">
        What this agent reads before every reply. Changes apply from the next
        message; a reply already in progress keeps its current personality.
        {saved?.source === 'workspace_soul' &&
          ' This personality is shared by agents using this workspace file.'}
      </p>
      {loading && <p role="status">Loading personality…</p>}
      {error && (
        <p role="alert" className="personality-error">
          {error}
        </p>
      )}
      {!loading && !saved && (
        <button
          type="button"
          className="ui-button"
          disabled={disabled}
          onClick={() => setAttempt((value) => value + 1)}
        >
          Retry loading personality
        </button>
      )}
      {saved && (
        <>
          {conflict && (
            <div className="personality-conflict">
              <p>
                Your draft is still here. Reloading replaces it with the latest
                saved personality.
              </p>
              <button
                type="button"
                className="ui-button"
                disabled={busy}
                onClick={() => setAttempt((value) => value + 1)}
              >
                Reload saved personality
              </button>
            </div>
          )}
          {notice && (
            <p role="status" className="personality-notice">
              {notice}
            </p>
          )}
          <div className="soul-body">
            {mode === 'write' ? (
              <label className="personality-document">
                <span className="sr-only">Personality document</span>
                <span className="personality-markdown-editor">
                  <pre ref={lineNumbers} aria-hidden="true">
                    {Array.from(
                      { length: lineCount },
                      (_, index) => index + 1,
                    ).join('\n')}
                  </pre>
                  <textarea
                    className="field"
                    aria-label="Personality document"
                    rows={22}
                    value={draft}
                    disabled={busy}
                    onScroll={(event) => {
                      if (lineNumbers.current)
                        lineNumbers.current.scrollTop =
                          event.currentTarget.scrollTop;
                    }}
                    onChange={(event) => {
                      setDraft(event.target.value);
                      setNotice(null);
                    }}
                    spellCheck={false}
                  />
                </span>
              </label>
            ) : (
              <article
                aria-label="Personality preview"
                className="soul-preview chat-md"
              >
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {draft}
                </ReactMarkdown>
              </article>
            )}
            {testing && (
              <aside className="soul-test" aria-labelledby={`${id}-try-it`}>
                <h4 id={`${id}-try-it`}>Test it</h4>
                <p>Uses this draft, saved or not. Only the reply is shown.</p>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void tryPersonality();
                  }}
                >
                  <label className="sr-only" htmlFor={`${id}-try-prompt`}>
                    Ask something to test this personality
                  </label>
                  <textarea
                    id={`${id}-try-prompt`}
                    className="field"
                    rows={3}
                    maxLength={2000}
                    placeholder="Ask something to test…"
                    value={testPrompt}
                    onChange={(event) => setTestPrompt(event.target.value)}
                    disabled={busy || previewLoading}
                  />
                  <button
                    type="submit"
                    className="ui-button"
                    disabled={busy || previewLoading || !testPrompt.trim()}
                  >
                    {previewLoading ? 'Trying…' : 'Try it'}
                  </button>
                </form>
                {previewError && (
                  <p role="alert" className="personality-error">
                    {previewError}
                  </p>
                )}
                {previewResult?.content === draft &&
                  previewResult.prompt === testPrompt.trim() && (
                    <div
                      className="soul-test-result chat-md"
                      aria-live="polite"
                    >
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {previewResult.text}
                      </ReactMarkdown>
                    </div>
                  )}
              </aside>
            )}
          </div>
          <div className="soul-footer">
            <span
              className={
                used > saved.maxChars ? 'personality-error' : undefined
              }
            >
              Markdown · {lineCount} lines · {used.toLocaleString()} /{' '}
              {saved.maxChars.toLocaleString()} characters
            </span>
            <span className="soul-footer-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => choosePreset('balanced')}
              >
                Reset to Balanced
              </button>
              <label className="personality-import">
                Import file
                <input
                  type="file"
                  accept=".md,.markdown,.txt,text/markdown,text/plain"
                  className="sr-only"
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (!file) return;
                    void file
                      .text()
                      .then((content) => {
                        setDraft(content);
                        setNotice(null);
                      })
                      .catch(() => setError('Could not read that file.'));
                  }}
                />
              </label>
              <details className="soul-versions">
                <summary>Versions</summary>
                <div className="soul-versions-menu">
                  <button
                    type="button"
                    disabled={!dirty}
                    onClick={() => setDraft(saved.content)}
                  >
                    <strong>Saved version</strong>
                    <small>Current source</small>
                  </button>
                  {versions.map((version, index) => (
                    <button
                      key={`${version.revision}:${index}`}
                      type="button"
                      onClick={() => {
                        setDraft(version.content);
                        setNotice(null);
                      }}
                    >
                      <strong>Edited by you</strong>
                      <small>Saved earlier in this session</small>
                    </button>
                  ))}
                </div>
              </details>
            </span>
          </div>
        </>
      )}
    </section>
  );
}
