import { DaemonHttpError, type FirstTask, type FirstTaskInput, type FirstTaskResult } from '@animaos/sdk';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useModalDialog } from '../../hooks/useModalDialog';
import { daemon } from '../../lib/daemon-api';
import { revealInvisible } from '../../lib/skills';
import { Composer } from '../ChatScreen';
import { ArrowRightIcon, CalendarClockIcon, CheckIcon, ListChecksIcon, ShieldCheckIcon } from '../icons';
import {
  formats, keepResult, previousResult, readSelection, selectionError, taskPrompts, validResult,
} from './first-task';
import './first-task.css';

const tasks = {
  quotes: {
    title: 'Compare two quotes',
    description: 'See which supplier costs less after tax and delivery.',
    icon: ListChecksIcon,
    sample: 'Compare offers from Quartz Print and Cedar Press for 80 programs.',
    own: 'Choose two quotes for the same order. Include quantity, currency, unit price, tax and delivery.',
    hint: 'For a specific order, add “for 80 programs” to the request.',
  },
  meeting: {
    title: 'Prepare a meeting brief',
    description: 'Find decisions, who will do what, and questions to resolve.',
    icon: CalendarClockIcon,
    sample: 'Turn fictional launch notes into a brief with decisions and next steps.',
    own: 'Choose one to three notes files. Label decisions, actions and open questions so Anima can identify them.',
    hint: 'For a title, add a topic such as “for Monday’s launch” to the request.',
  },
};

export function FirstTaskLauncher({ location }: { location: 'welcome' | 'model' | 'chat' }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="first-task-entry" data-location={location}>
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Try a task <ArrowRightIcon size={15} />
      </button>
      {location !== 'chat' && (
        <span>{location === 'welcome' ? 'Compare quotes or prepare a brief. No setup needed.' :
          'You can try an example without a model.'}</span>
      )}
      {open && createPortal(
        <FirstTaskGuide onClose={() => setOpen(false)} fromChat={location === 'chat'} />,
        document.body,
      )}
    </div>
  );
}

function TaskEvidence({ result }: { result: FirstTaskResult }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <section aria-label="Task result" className="first-task-result">
      <div className="first-task-report">
        <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['a', 'img']} unwrapDisallowed>
          {revealInvisible(result.markdown).text}
        </Markdown>
      </div>
      {result.reply && (
        <>
          <h3>Unsent reply</h3>
          <p>{revealInvisible(result.reply).text}</p>
        </>
      )}
      <h3>Open questions</h3>
      {result.questions.length ? (
        <ul>{result.questions.map((question) => <li key={question}>{revealInvisible(question).text}</li>)}</ul>
      ) : <p>No open questions were identified.</p>}
      <h3>Evidence</h3>
      <p>Check the cited text as it appeared when you ran the task.</p>
      {result.sources.map((source) => {
        const shown = expanded === source.name;
        return (
          <div className="first-task-source" key={source.name}>
            <button type="button" aria-expanded={shown}
              onClick={() => setExpanded(shown ? null : source.name)}>
              {shown ? 'Hide' : 'Show'} source {revealInvisible(source.name).text}
            </button>
            {shown && (
              <>
                <pre>{revealInvisible(source.text).text}</pre>
                <small>File version · SHA-256</small>
                <code>{source.version}</code>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}

function FirstTaskGuide({ onClose, fromChat }: { onClose: () => void; fromChat: boolean }) {
  const dialog = useModalDialog();
  const [result, setResult] = useState(previousResult);
  const [task, setTask] = useState<FirstTask | null>(result?.task ?? null);
  const [example, setExample] = useState(result?.example ?? true);
  const [files, setFiles] = useState<File[]>([]);
  const [prompt, setPrompt] = useState(task ? taskPrompts[task] : '');
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [progress, setProgress] = useState('');
  const running = !!progress;
  const active = useRef<AbortController | null>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const taskInfo = task && tasks[task];
  const invalid = task && !example ? selectionError(task, files) : null;

  useEffect(() => () => active.current?.abort(), []);
  useLayoutEffect(() => {
    if (result) openButton.current?.focus();
    else if (task) {
      dialog.current?.querySelector<HTMLElement>(example ? 'textarea' : 'input[type="file"]')?.focus();
    } else dialog.current?.querySelector<HTMLElement>('.first-task-option')?.focus();
  }, [dialog, task, example, result]);

  function choose(next: FirstTask | null, sample = true) {
    if (active.current) return;
    setTask(next);
    setPrompt(next ? taskPrompts[next] : '');
    setExample(sample);
    setFiles([]);
    setError('');
    setNotice('');
    setOpened(false);
    setResult(null);
    keepResult(null);
  }

  function stop() {
    active.current?.abort();
    active.current = null;
    setProgress('');
    setNotice('Stopped. Your request is still here.');
  }

  async function start() {
    if (!task || active.current || invalid || !prompt.trim() || result) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setNotice('');
    setError('');
    setProgress(example ? 'Checking the local example…' : 'Reading your selected files…');
    try {
      const input: FirstTaskInput = {
        task, prompt: prompt.trim(), example,
        files: example ? [] : await Promise.all(files.map((file) => readSelection(file, signal))),
      };
      if (signal.aborted) return;
      if (!example) setProgress('Checking the selected evidence…');
      const response = await daemon.firstTask(input, signal);
      if (signal.aborted) return;
      if (!validResult(response, input)) {
        setError('The result did not match your selection. Check the files and try again.');
        return;
      }
      setResult(response);
      setFiles([]);
      if (!keepResult(response)) setNotice('Tab storage is unavailable. Review the result before leaving.');
    } catch (cause) {
      if (signal.aborted) return;
      setError(cause instanceof DaemonHttpError && [400, 413, 503].includes(cause.status)
        ? cause.message : 'Could not finish this task. Check your files and connection, then try again.');
    } finally {
      if (active.current === controller) {
        active.current = null;
        setProgress('');
      }
    }
  }

  return (
    <dialog ref={dialog} className="first-task-dialog" aria-label="Local task guide"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <section aria-label="First task" className="first-task">
        <header>
          <span className="first-task-label"><ShieldCheckIcon size={16} />
            {task ? (example ? 'Local example' : 'Your files') : 'First task'}
          </span>
          <h2>{taskInfo?.title ?? 'What would you like to try?'}</h2>
          {!task && <p>Use a local example or your own files. You can set up a model later for ordinary chat.</p>}
        </header>

        {!task || !taskInfo ? (
          <div className="first-task-options">
            {(['quotes', 'meeting'] as const).map((name) => {
              const item = tasks[name];
              return (
                <button key={name} type="button" aria-label={item.title}
                  className="first-task-option" onClick={() => choose(name)}>
                  <item.icon size={22} />
                  <span><strong>{item.title}</strong><small>{item.description}</small></span>
                  <ArrowRightIcon size={16} />
                </button>
              );
            })}
          </div>
        ) : result ? (
          <>
            <div className="first-task-ready">
              <div>
                <strong role="status">{result.checked ? 'Result ready' : 'More evidence needed'}</strong>
                <p>{result.checked ? 'Review the source details and open questions.' :
                  'Open the result to see what is missing before relying on it.'}</p>
              </div>
              <button type="button" ref={openButton} className="first-task-primary"
                aria-expanded={opened} onClick={() => setOpened(!opened)}>
                {opened ? 'Close result' : 'Open result'}
              </button>
            </div>
            {notice && <p role="status">{notice}</p>}
            {opened && <TaskEvidence result={result} />}
            <div className="first-task-again">
              <button type="button" onClick={() => choose(task, false)}>
                {example ? 'Use my files' : 'Choose new files'}
              </button>
              <button type="button" onClick={() => { keepResult(null); onClose(); }}>Clear result</button>
            </div>
          </>
        ) : (
          <>
            <div className="first-task-inputs">
              <p>{example ? taskInfo.sample : taskInfo.own}</p>
              {!example && (
                <>
                  <input type="file" aria-label="Choose files" accept={formats} multiple
                    disabled={running} onChange={(event) => {
                      setFiles(Array.from(event.target.files ?? []));
                      setNotice('');
                      setError('');
                    }} />
                  <small>TXT, MD or CSV up to 32 KiB each. Windows daemons also accept PDF, DOCX or XLSX up to 2 MiB each.</small>
                  {files.length > 0 && <ul>{files.map((file) => (
                    <li key={file.name + file.lastModified + file.size}>{revealInvisible(file.name).text}</li>
                  ))}</ul>}
                  {files.length > 0 && invalid && <p role="alert">{invalid}</p>}
                </>
              )}
              <button type="button" disabled={running} onClick={() => choose(task, !example)}>
                {example ? 'Use my files' : 'Use local example'}
              </button>
            </div>
            <div className="first-task-request">
              <p>{taskInfo.hint}</p>
              <Composer agentName="Anima" label="Task request" ephemeral draft={prompt}
                setDraft={(text) => { setPrompt(text); setError(''); setNotice(''); }}
                disabled={running} sending={running || !!invalid}
                onSend={() => void start()} runActive={running} onStop={stop}
                error={error || null} onDismissError={() => setError('')} />
              {(progress || notice) && <p role="status">{progress || notice}</p>}
            </div>
          </>
        )}

        {task && (
          <div className="first-task-privacy">
            <CheckIcon size={15} />
            <span>{example ? 'Fictional data only.' : 'Only selected files go to this Anima instance.'}
              {' '}No model or account is used. This tab keeps your result and evidence until cleared or replaced.</span>
          </div>
        )}
        <footer>
          {task && <button type="button" disabled={running} onClick={() => choose(null)}>Choose another task</button>}
          <button type="button" onClick={onClose}>{task ? (fromChat ? 'Back to chat' : 'Back to setup') : 'Skip guide'}</button>
        </footer>
      </section>
    </dialog>
  );
}
