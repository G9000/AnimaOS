import {
  act,
  fireEvent,
  getConfig,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { createAgent } from '@ui-sdk/react/agent';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownMessage } from './MarkdownMessage';
import { DEFAULT_REPLY_PREFERENCES, ReplyDisplay } from '../lib/reply-preferences';
import { WorkspaceArtifactLayout } from './artifacts/WorkspaceArtifactPreview';
import { ChatExportScope } from './sessions/ChatExportDownload';
import { daemon } from '../lib/daemon-api';
import { ProjectKnowledgeScope } from './projects/ProjectKnowledgeLink';

/** Counts Markdown parses; the real renderer still renders. */
const parses = vi.hoisted(() => vi.fn());
const documentOwnerScope = { agentId: 'a', sessionId: 'current' };
const pageOwnerScope = { agentId: 'a', sessionId: 'chat' };
const sourceOnly = { ...DEFAULT_REPLY_PREFERENCES, math: false, diagrams: false };
const diagramOnly = { ...sourceOnly, diagrams: true };
const numberedCode = { ...DEFAULT_REPLY_PREFERENCES, lineNumbers: true };
vi.mock('react-markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-markdown')>();
  const Parsed = (props: Parameters<typeof actual.default>[0]) => {
    parses(props.children);
    return <actual.default {...props} />;
  };
  return { ...actual, default: Parsed };
});

describe('MarkdownMessage', () => {
  it('opens an attachment page citation through authenticated preview instead of a raw anchor', async () => {
    const load = vi.spyOn(daemon, 'previewAttachmentPage').mockResolvedValue(new Blob(['page'], { type: 'image/png' }));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:markdown-page');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    render(<ChatExportScope.Provider value={pageOwnerScope}>
      <MarkdownMessage>{'[Page 2](/api/agents/a/attachments/att_one/pages/2)'}</MarkdownMessage>
    </ChatExportScope.Provider>);
    expect(load).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: 'Page 2' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));
    await screen.findByRole('img', { name: 'Original PDF page 2' });
    expect(load).toHaveBeenCalledWith('a', 'att_one', 2, { signal: expect.any(AbortSignal) });
  });

  it.each([
    'https://elsewhere.example/api/agents/a/attachments/att_one/pages/2',
    '/api/agents/other/attachments/att_one/pages/2',
    '/api/agents/a/attachments/att_one/pages/2?source=/private/file',
  ])('keeps foreign, cross-agent or malformed attachment page references inert: %s', (href) => {
    const load = vi.spyOn(daemon, 'previewAttachmentPage');
    render(<ChatExportScope.Provider value={pageOwnerScope}>
      <MarkdownMessage>{`[Source page](${href})`}</MarkdownMessage>
    </ChatExportScope.Provider>);
    expect(screen.queryByRole('link', { name: 'Source page' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Source page' })).not.toBeInTheDocument();
    expect(load).not.toHaveBeenCalled();
  });

  it('opens a knowledge citation through the authoritative in-app callback only after a click', () => {
    const open = vi.fn();
    render(<ProjectKnowledgeScope.Provider value={{ agentId: 'a', projectId: 'project_one', onOpen: open }}>
      <MarkdownMessage>{'[Annual plan](/api/projects/project_one/knowledge/citations/citation_one?asAgentId=a)'}</MarkdownMessage>
    </ProjectKnowledgeScope.Provider>);
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Annual plan' }));
    expect(open).toHaveBeenCalledWith('citation_one');
    expect(screen.queryByRole('link', { name: 'Annual plan' })).not.toBeInTheDocument();
  });

  it.each([
    '/api/projects/other/knowledge/citations/citation_one?asAgentId=a',
    '/api/projects/project_one/knowledge/citations/citation_one?asAgentId=b',
    '/api/projects/project_one/knowledge/citations/citation_one?asAgentId=a&asAgentId=b',
    '/api/projects/project_one/knowledge/citations/%2E%2E?asAgentId=a',
    'https://elsewhere.example/api/projects/project_one/knowledge/citations/citation_one?asAgentId=a',
  ])('keeps an unauthorized or malformed citation inert: %s', (url) => {
    const open = vi.fn();
    render(<ProjectKnowledgeScope.Provider value={{ agentId: 'a', projectId: 'project_one', onOpen: open }}>
      <MarkdownMessage>{`[Source passage](${url})`}</MarkdownMessage>
    </ProjectKnowledgeScope.Provider>);
    expect(screen.queryByRole('button', { name: 'Source passage' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Source passage' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Source passage')); expect(open).not.toHaveBeenCalled();
  });
  it('turns an inline HTML artifact path into an openable file reference', () => {
    render(
      <WorkspaceArtifactLayout
        agentId="a"
        sessionId="current"
        clearGeneration={0}
      >
        <MarkdownMessage>
          {'Created at `artifacts/credit-card-bill-check.html`.'}
        </MarkdownMessage>
      </WorkspaceArtifactLayout>,
    );
    expect(
      screen.getByRole('button', {
        name: 'Open artifacts/credit-card-bill-check.html',
      }),
    ).toBeVisible();
  });

  it('downloads a finished file through the owner transport only after a click', async () => {
    const download = vi
      .spyOn(daemon, 'downloadWorkspaceFile')
      .mockResolvedValue(
        new Blob(['document'], { type: 'application/octet-stream' }),
      );
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    const revoke = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:finished-chat-file');
    render(
      <ChatExportScope.Provider value={documentOwnerScope}>
        <MarkdownMessage>
          {
            '[Download report](/api/workspace/file/download?path=reports%2Fannual%20plan.pdf)'
          }
        </MarkdownMessage>
      </ChatExportScope.Provider>,
    );
    expect(download).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Download report' }));
    await act(async () => {});
    expect(download).toHaveBeenCalledWith(
      'reports/annual plan.pdf',
      expect.any(AbortSignal),
    );
    expect(click.mock.instances[0]).toHaveProperty(
      'download',
      'annual plan.pdf',
    );
    await waitFor(() =>
      expect(revoke).toHaveBeenCalledWith('blob:finished-chat-file'),
    );
  });

  it('leaves a finished-file link inert outside an owner conversation', () => {
    const download = vi.spyOn(daemon, 'downloadWorkspaceFile');
    render(
      <MarkdownMessage>
        {
          '[Download report](/api/workspace/file/download?path=reports%2Fannual.pdf)'
        }
      </MarkdownMessage>,
    );
    expect(
      screen.queryByRole('button', { name: 'Download report' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Download report' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Download report'));
    expect(download).not.toHaveBeenCalled();
  });

  it('aborts a finished-file download and ignores its bytes after the conversation closes', async () => {
    let finish!: (blob: Blob) => void;
    const download = vi
      .spyOn(daemon, 'downloadWorkspaceFile')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    const create = vi.spyOn(URL, 'createObjectURL');
    const view = render(
      <ChatExportScope.Provider value={documentOwnerScope}>
        <MarkdownMessage>
          {
            '[Download report](/api/workspace/file/download?path=reports%2Fannual.pdf)'
          }
        </MarkdownMessage>
      </ChatExportScope.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Download report' }));
    const signal = download.mock.calls[0][1]!;
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      finish(new Blob(['late file']));
    });
    expect(create).not.toHaveBeenCalled();
  });
  it('keeps a forged export link to another conversation inert', () => {
    const read = vi.spyOn(daemon, 'exportSession');
    render(
      <ChatExportScope.Provider value={{ agentId: 'a', sessionId: 'current' }}>
        <MarkdownMessage>
          {'[Download this chat](/api/agents/a/sessions/other/export)'}
        </MarkdownMessage>
      </ChatExportScope.Provider>,
    );
    expect(
      screen.queryByRole('button', { name: 'Download this chat' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Download this chat' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Download this chat'));
    expect(read).not.toHaveBeenCalled();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('skips the parser for plain chat and resumes when syntax arrives', () => {
    parses.mockClear();
    const view = render(<MarkdownMessage streaming>Hello</MarkdownMessage>);
    view.rerender(<MarkdownMessage streaming>Hello, 世界!</MarkdownMessage>);
    expect(screen.getByText('Hello, 世界!').tagName).toBe('P');
    expect(parses).not.toHaveBeenCalled();

    view.rerender(<MarkdownMessage streaming>Hello, **世界**!</MarkdownMessage>);
    expect(screen.getByText('世界').tagName).toBe('STRONG');
    view.rerender(<MarkdownMessage>See www.example.org</MarkdownMessage>);
    expect(screen.getByRole('link')).toHaveTextContent('www.example.org');
    view.rerender(<MarkdownMessage>1. First</MarkdownMessage>);
    expect(screen.getByRole('listitem')).toHaveTextContent('First');
  });

  it('parses the same text once however often its parent renders', () => {
    function Parent() {
      const [renders, setRenders] = useState(0);
      const [text, setText] = useState('**steady**');
      return (
        <>
          <button type="button" onClick={() => setRenders(renders + 1)}>
            Render {renders}
          </button>
          <button type="button" onClick={() => setText('**changed**')}>
            Change
          </button>
          <MarkdownMessage>{text}</MarkdownMessage>
        </>
      );
    }
    parses.mockClear();
    render(<Parent />);
    expect(parses).toHaveBeenCalledTimes(1);

    for (let index = 0; index < 3; index += 1)
      fireEvent.click(screen.getByRole('button', { name: /^Render/ }));
    expect(parses).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(parses).toHaveBeenCalledTimes(2);
    expect(screen.getByText('changed').tagName).toBe('STRONG');
  });

  it('only parses the changing end of a streamed reply', () => {
    const start = '## Results\n\n- [x] Ready\n\n```ts\nconst n = 1;\n```\n\n';
    const view = render(
      <MarkdownMessage streaming>{start + 'The total is\n'}</MarkdownMessage>,
    );
    const checkbox = screen.getByRole('checkbox');
    const copy = screen.getByRole('button', { name: 'Copy' });
    parses.mockClear();
    for (const ending of ['4', '42', '42.']) {
      view.rerender(
        <MarkdownMessage streaming>
          {start + 'The total is\n' + ending}
        </MarkdownMessage>,
      );
    }
    expect(parses.mock.calls.flat()).toEqual([
      'The total is\n4',
      'The total is\n42',
      'The total is\n42.',
    ]);
    expect(screen.getByRole('checkbox')).toBe(checkbox);
    expect(screen.getByRole('button', { name: 'Copy' })).toBe(copy);
    view.rerender(<MarkdownMessage streaming>Replacement</MarkdownMessage>);
    expect(screen.getByTestId('markdown-message')).toHaveTextContent(
      /^Replacement$/,
    );
  });

  it('keeps a loose list, a fence with blank lines and late references intact', async () => {
    const start =
      '1. first\n\n2. second\n\n```ts\nconst x = 1;\n\nconst y = 2;';
    const view = render(<MarkdownMessage streaming>{start}</MarkdownMessage>);
    expect(screen.getByRole('list').children).toHaveLength(2);
    expect(view.container.querySelector('pre')).toHaveTextContent(
      'const y = 2;',
    );
    expect(view.container.querySelector('.token.keyword')).toBeNull();
    const linked =
      start + '\n```\n\nSee [guide][docs].\n\nMore details here.\n\n';
    view.rerender(<MarkdownMessage streaming>{linked}</MarkdownMessage>);
    await waitFor(() => expect(view.container.querySelector('.token.keyword')).toBeVisible());
    view.rerender(
      <MarkdownMessage streaming>
        {linked + '[docs]: https://example.org'}
      </MarkdownMessage>,
    );
    expect(screen.getByRole('link', { name: 'guide' })).toHaveAttribute(
      'href',
      'https://example.org',
    );
  });

  it('typesets inline, display and fenced math with an accessible MathML copy', async () => {
    const view = render(
      <MarkdownMessage>
        {[
          'A $c^2$ side and \\(a^2 + b^2\\) together.',
          '$$\\sum_{i=1}^n i$$',
          '$$\n\\frac{1}{2}\n$$',
          '\\[\nx = \\sqrt{y}\n\\]',
          '```math\n\\pi r^2\n```',
        ].join('\n\n')}
      </MarkdownMessage>,
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll('.katex math')).toHaveLength(6),
    );
    expect(view.container.querySelectorAll('.katex-display')).toHaveLength(4);
    expect(view.container.querySelector('math mfrac')).not.toBeNull();
    expect(view.container.querySelector('math msqrt')).not.toBeNull();
  });

  it('keeps prices and literal math examples intact next to actual equations', async () => {
    const view = render(
      <MarkdownMessage>
        {
          'From $5 to $10, then $25 for $2x+1$. Escaped \\$9.\n\n`$x$` and `\\(y\\)`.\n\n```text\n\\[literal\\] $5 and $10\n```'
        }
      </MarkdownMessage>,
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll('math')).toHaveLength(1),
    );
    expect(view.container.querySelector('annotation')).toHaveTextContent(
      '2x+1',
    );
    expect(view.container).toHaveTextContent('From $5 to $10, then $25 for');
    expect(view.container).toHaveTextContent('Escaped $9.');
    expect(screen.getByText('$x$').tagName).toBe('CODE');
    expect(screen.getByText('\\(y\\)').tagName).toBe('CODE');
    expect(view.container.querySelector('pre')).toHaveTextContent(
      '\\[literal\\] $5 and $10',
    );
  });

  it('preserves autolinks and Markdown destinations containing dollar signs', () => {
    render(
      <MarkdownMessage>
        {[
          'Visit https://example.org/$10',
          '<https://example.org/$500>',
          '[Plan $20](https://example.org/$20)',
          'Pay $5 at https://example.org/users/$KEY',
        ].join('\n\n')}
      </MarkdownMessage>,
    );
    expect(
      screen.getAllByRole('link').map((link) => link.getAttribute('href')),
    ).toEqual([
      'https://example.org/$10',
      'https://example.org/$500',
      'https://example.org/$20',
      'https://example.org/users/$KEY',
    ]);
  });

  it('keeps shell variables and spaced currency separate from real math', async () => {
    const view = render(
      <MarkdownMessage>
        {'Compare $HOME and $PATH. Budget $ 5 to $ 10. Use $X^2$ or $2x$.'}
      </MarkdownMessage>,
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll('math')).toHaveLength(2),
    );
    expect(view.container).toHaveTextContent(
      'Compare $HOME and $PATH. Budget $ 5 to $ 10.',
    );
    expect(view.container.querySelector('msup')).not.toBeNull();
  });

  it('preserves TeX operators and multiline environments between slash delimiters', async () => {
    const view = render(
      <MarkdownMessage>
        {[
          'Evaluate \\(a*b*c\\).',
          '\\[\\begin{aligned}a &= b \\\\\nc &= d\\end{aligned}\\]',
          'The rest is **Markdown**.',
        ].join('\n\n')}
      </MarkdownMessage>,
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll('math')).toHaveLength(2),
    );
    expect(view.container.querySelector('annotation')).toHaveTextContent(
      'a*b*c',
    );
    expect(view.container.querySelectorAll('mtr')).toHaveLength(2);
    expect(screen.getByText('Markdown').tagName).toBe('STRONG');
  });

  it('keeps incomplete, invalid and untrusted math readable and inert', async () => {
    const view = render(
      <MarkdownMessage streaming>{'$$\n\\frac{1}{2}'}</MarkdownMessage>,
    );
    expect(screen.getByTestId('markdown-message')).toHaveTextContent('$$');
    expect(view.container.querySelector('math')).toBeNull();
    view.rerender(
      <MarkdownMessage>
        {
          'From $5 to $10.\n\n$\\notARealCommand{x}$ and $\\href{https://example.org}{link}$ and $A = \\includegraphics{https://example.org/a.png}$ and $x^2$'
        }
      </MarkdownMessage>,
    );
    await waitFor(() =>
      expect(view.container.querySelector('msup')).not.toBeNull(),
    );
    expect(view.container).toHaveTextContent('$\\notARealCommand{x}$');
    expect(view.container).toHaveTextContent(
      '$\\href{https://example.org}{link}$',
    );
    expect(view.container).toHaveTextContent(
      '$A = \\includegraphics{https://example.org/a.png}$',
    );
    expect(view.container.querySelector('img, a, script')).toBeNull();
  });

  it('waits for a complete diagram and keeps its source available to keyboard and SDK users', async () => {
    const worker = Object.assign(new EventTarget(), {
      postMessage: vi.fn(),
      terminate: vi.fn(),
    });
    vi.stubGlobal(
      'Worker',
      vi.fn(function () {
        return worker;
      }),
    );
    const graph = 'graph TD; A-->B;\n';
    const open = '```mermaid\n' + graph;
    const view = render(<MarkdownMessage streaming>{open}</MarkdownMessage>);
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(screen.getByText(graph.trim())).toBeVisible();
    view.rerender(<MarkdownMessage streaming>{open + '```'}</MarkdownMessage>);
    expect(worker.postMessage).toHaveBeenCalledWith(graph, []);
    act(() => {
      worker.dispatchEvent(
        new MessageEvent('message', {
          data: { url: 'data:image/svg+xml,test', width: 160, height: 80 },
        }),
      );
    });
    const image = screen.getByRole('img', { name: 'Mermaid diagram' });
    expect(image).toHaveAttribute('src', 'data:image/svg+xml,test');
    expect(worker.terminate).toHaveBeenCalledOnce();
    view.rerender(
      <MarkdownMessage streaming>
        {open + '```\n\nMore text\n'}
      </MarkdownMessage>,
    );
    expect(screen.getByRole('img')).toBe(image);
    expect(worker.postMessage).toHaveBeenCalledOnce();
    const agent = createAgent();
    expect(agent.snapshot().map(({ label }) => label)).toContain('Show source');
    const result = await getConfig().asyncWrapper(() =>
      agent.act({ steps: [{ ref: 'Show source', action: 'press' }] }),
    );
    expect(result.ok, result.error?.message).toBe(true);
    expect(screen.getByText(graph.trim())).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show diagram' }));
    expect(screen.getByRole('img')).toBeVisible();
    expect(worker.postMessage).toHaveBeenCalledOnce();
  });

  it('cancels stale diagrams, bounds work and falls back to copyable source', () => {
    vi.useFakeTimers();
    const workers: {
      postMessage: ReturnType<typeof vi.fn>;
      terminate: ReturnType<typeof vi.fn>;
    }[] = [];
    vi.stubGlobal(
      'Worker',
      class extends EventTarget {
        postMessage = vi.fn();
        terminate = vi.fn();
        constructor() {
          super();
          workers.push(this);
        }
      },
    );
    const first = '```mermaid\ngraph TD; A-->B;\n```';
    const next = '```mermaid\ngraph LR; A-->C;\n```';
    const view = render(
      <MarkdownMessage>{first + '\n\n' + next}</MarkdownMessage>,
    );
    expect(workers).toHaveLength(1);
    act(() => vi.advanceTimersByTime(5_000));
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(workers[1].postMessage).toHaveBeenCalledWith('graph LR; A-->C;\n', []);
    expect(screen.getByText('Diagram unavailable')).toBeVisible();
    expect(screen.getByText('graph TD; A-->B;')).toBeVisible();
    view.rerender(
      <MarkdownMessage>
        {'```mermaid\n' + 'x'.repeat(20_000) + '\n```'}
      </MarkdownMessage>,
    );
    expect(workers[1].terminate).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible();
    // Flush the UI SDK’s immediate focus check, leaving delayed cleanup timers visible.
    act(() => vi.advanceTimersByTime(0));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('can show and copy the exact source of a typeset math fence', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const view = render(
      <MarkdownMessage>{'```latex\nx^2\n```'}</MarkdownMessage>,
    );
    await waitFor(() =>
      expect(view.container.querySelector('math msup')).not.toBeNull(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show source' }));
    expect(view.container.querySelector('pre')).toHaveTextContent('x^2');
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible();
    expect(writeText).toHaveBeenCalledWith('x^2\n');
  });

  it('keeps previews off until requested and cancels a pending diagram when the defaults change', async () => {
    const worker = Object.assign(new EventTarget(), { postMessage: vi.fn(), terminate: vi.fn() });
    const createWorker = vi.fn(function () { return worker; });
    vi.stubGlobal('Worker', createWorker);
    const message = [
      'The area is $r^2$.',
      '$$\nx^2\n$$',
      '```tex\nx^2 + y^2\n```',
      '```mermaid\nflowchart LR\nA-->B\n```',
    ].join('\n\n');
    const display = (diagrams: boolean) => {
      return (
        <ReplyDisplay.Provider value={diagrams ? diagramOnly : sourceOnly}>
          <MarkdownMessage>{message}</MarkdownMessage>
        </ReplyDisplay.Provider>
      );
    };
    const view = render(display(false));
    expect(createWorker).not.toHaveBeenCalled();
    expect(view.container.querySelector('.katex')).toBeNull();
    expect(screen.getByText('r^2')).toBeVisible();
    expect(screen.getByText('x^2')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show formula' }));
    await waitFor(() => expect(view.container.querySelectorAll('.katex')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Show diagram' }));
    expect(worker.postMessage).toHaveBeenCalledWith('flowchart LR\nA-->B\n', []);
    view.rerender(display(true));
    view.rerender(display(false));
    expect(worker.terminate).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Show diagram' })).toBeVisible();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('wraps and numbers code without copying visual breaks or line numbers', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const code = 'const name = "example";\n\n  finish();\n';
    const view = render(
      <ReplyDisplay.Provider value={numberedCode}>
        <MarkdownMessage>{'```ts\n' + code + '```'}</MarkdownMessage>
      </ReplyDisplay.Provider>
    );
    await waitFor(() => expect(view.container.querySelector('.token.keyword')).toBeVisible());
    expect(view.container.querySelectorAll('.chat-code-line')).toHaveLength(3);
    const wrap = screen.getByRole('button', { name: 'Wrap code' });
    expect(wrap).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(wrap);
    expect(wrap).toHaveAttribute('aria-pressed', 'true');
    expect(view.container.querySelector('[data-markdown-overflow="code"]')).toHaveAttribute('data-wrap');
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(code);
    await screen.findByRole('button', { name: 'Copied' });
  });

  it('renders safe GitHub-flavored Markdown semantics', () => {
    render(
      <MarkdownMessage>
        {
          '# Heading\n\n**bold** and ~~removed~~\n\n- one\n- [x] done\n\n1. first\n2. second\n\n> quoted\n\n| Name | Value |\n| --- | --- |\n| alpha | beta |'
        }
      </MarkdownMessage>,
    );

    expect(screen.getByTestId('markdown-message')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Heading' })).toBeVisible();
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    expect(screen.getByText('removed').tagName).toBe('DEL');
    expect(screen.getAllByRole('list')).toHaveLength(2);
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByRole('blockquote')).toHaveTextContent('quoted');
    expect(screen.getByRole('table')).toHaveTextContent('alpha');
  });

  it('keeps raw HTML inert and unsafe link protocols non-executable', () => {
    render(
      <MarkdownMessage>
        {
          '<script data-testid="raw-script">alert(1)</script>\n\n[unsafe](javascript:alert(1))'
        }
      </MarkdownMessage>,
    );

    expect(screen.getByText(/alert\(1\)/)).toBeVisible();
    expect(screen.queryByTestId('raw-script')).not.toBeInTheDocument();
    const unsafe = screen.getByText('unsafe');
    expect(unsafe).not.toHaveAttribute('href', 'javascript:alert(1)');
  });

  it('opens absolute web links safely and retains relative links in the current tab', () => {
    render(
      <MarkdownMessage>
        {'[docs](https://example.com/docs) [settings](/settings)'}
      </MarkdownMessage>,
    );

    expect(screen.getByRole('link', { name: 'docs' })).toHaveAttribute(
      'target',
      '_blank',
    );
    expect(screen.getByRole('link', { name: 'docs' })).toHaveAttribute(
      'rel',
      'noopener noreferrer',
    );
    expect(screen.getByRole('link', { name: 'settings' })).toHaveAttribute(
      'href',
      '/settings',
    );
    expect(screen.getByRole('link', { name: 'settings' })).not.toHaveAttribute(
      'target',
    );
  });

  it('contains wide tables and wraps long inline code', () => {
    render(
      <MarkdownMessage>
        {
          '`a-very-long-inline-code-value`\n\n| A | B |\n| --- | --- |\n| 1 | 2 |'
        }
      </MarkdownMessage>,
    );

    const tableWrapper = screen.getByRole('table').parentElement;
    expect(tableWrapper).toHaveAttribute('data-markdown-overflow', 'table');
    expect(tableWrapper).toHaveClass('max-w-full', 'overflow-x-auto');
    // Long values still wrap, but at a break opportunity first: break-all
    // split ordinary words ("Sto/p") mid-word.
    expect(screen.getByText('a-very-long-inline-code-value')).toHaveClass(
      '[overflow-wrap:anywhere]',
    );
  });

  it('renders Markdown images as inert accessible placeholders', () => {
    render(
      <MarkdownMessage>
        {'![tracking pixel](https://example.com/pixel.gif)'}
      </MarkdownMessage>,
    );

    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText('[Image: tracking pixel]')).toBeVisible();
  });

  it('uses a neutral placeholder when a Markdown image has no alt text', () => {
    render(
      <MarkdownMessage>{'![](https://example.com/pixel.gif)'}</MarkdownMessage>,
    );

    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText('[Image]')).toBeVisible();
  });

  it('preserves ordered-list starts, link titles, and table alignment', () => {
    render(
      <MarkdownMessage>
        {
          '3. third\n4. fourth\n\n[reference](https://example.com "Reference title")\n\n| Left | Center | Right |\n| :--- | :----: | ----: |\n| a | b | c |'
        }
      </MarkdownMessage>,
    );

    expect(screen.getByRole('list')).toHaveAttribute('start', '3');
    expect(screen.getByRole('link', { name: 'reference' })).toHaveAttribute(
      'title',
      'Reference title',
    );
    const centerHeader = screen.getByRole('columnheader', { name: 'Center' });
    const rightCell = screen.getByRole('cell', { name: 'c' });
    expect(centerHeader).toHaveStyle({ textAlign: 'center' });
    expect(rightCell).toHaveStyle({
      textAlign: 'right',
    });
    expect(centerHeader).not.toHaveAttribute('align');
    expect(rightCell).not.toHaveAttribute('align');
  });

  it('keeps inline code free of a copy control', () => {
    render(<MarkdownMessage>{'Use `inlineValue` here.'}</MarkdownMessage>);

    expect(screen.getByText('inlineValue')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /copy/i }),
    ).not.toBeInTheDocument();
  });

  it('preserves GFM task-list classes without generic list bullets', () => {
    render(
      <MarkdownMessage>{'- [ ] pending\n- [x] complete'}</MarkdownMessage>,
    );

    expect(screen.getByRole('list')).toHaveClass('contains-task-list');
    expect(screen.getByRole('list')).not.toHaveClass('list-disc');
    expect(screen.getAllByRole('listitem')[0]).toHaveClass('task-list-item');
  });

  it('labels fenced TypeScript and copies its exact source', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    render(
      <MarkdownMessage>
        {'```typescript\nconst answer = 42;\n```'}
      </MarkdownMessage>,
    );

    expect(screen.getByText('typescript')).toBeVisible();
    const copy = screen.getByRole('button', { name: 'Copy' });
    fireEvent.click(copy);

    expect(writeText).toHaveBeenCalledWith('const answer = 42;\n');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Copied');
    expect(
      screen.getByTestId('markdown-message').querySelectorAll('pre'),
    ).toHaveLength(1);
    const codeWrapper = screen
      .getByTestId('markdown-message')
      .querySelector('[data-markdown-overflow="code"]');
    expect(codeWrapper).toBeVisible();
    expect(codeWrapper).toHaveClass('max-w-full', 'overflow-x-auto');
  });

  it('contains a long fence-language label without shrinking Copy', () => {
    const language = 'very-long-custom-language-token-for-narrow-chat-bubbles';
    render(
      <MarkdownMessage>{`\`\`\`${language}\nconst value = 1;\n\`\`\``}</MarkdownMessage>,
    );

    expect(screen.getByText(language)).toHaveClass('min-w-0', 'truncate');
    expect(screen.getByRole('button', { name: 'Copy' })).toHaveClass(
      'shrink-0',
    );
  });

  it('applies Prism token classes for supported fenced TypeScript', async () => {
    render(
      <MarkdownMessage>
        {'```typescript\nconst answer = 42;\n```'}
      </MarkdownMessage>,
    );

    expect(await screen.findByText('const')).toHaveClass('token', 'keyword');
  });

  it('restores Copy after two seconds', async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => undefined) },
    });
    render(
      <MarkdownMessage>{'```ts\nconst answer = 42;\n```'}</MarkdownMessage>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Copied' })).toBeVisible();
    act(() => vi.advanceTimersByTime(2_000));
    expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible();
  });

  it('shows a failure label when Clipboard is unavailable or rejects', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });
    const { unmount } = render(
      <MarkdownMessage>{'```text\nhello\n```'}</MarkdownMessage>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(
      await screen.findByRole('button', { name: 'Copy failed' }),
    ).toBeVisible();
    unmount();

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async () => Promise.reject(new Error('denied'))),
      },
    });
    render(<MarkdownMessage>{'```text\nhello\n```'}</MarkdownMessage>);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(
      await screen.findByRole('button', { name: 'Copy failed' }),
    ).toBeVisible();
  });

  it('does not schedule clipboard feedback after unmounting during a pending copy', async () => {
    vi.useFakeTimers();
    let resolveWrite: (() => void) | undefined;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              resolveWrite = resolve;
            }),
        ),
      },
    });
    const { unmount } = render(
      <MarkdownMessage>{'```text\nhello\n```'}</MarkdownMessage>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    unmount();
    resolveWrite?.();
    await act(async () => {
      await Promise.resolve();
    });

    act(() => vi.advanceTimersByTime(0));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('invalidates a pending copy when fenced source changes', async () => {
    vi.useFakeTimers();
    let resolveWrite: (() => void) | undefined;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              resolveWrite = resolve;
            }),
        ),
      },
    });
    const { rerender } = render(
      <MarkdownMessage>{'```text\nold source\n```'}</MarkdownMessage>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    rerender(
      <MarkdownMessage>{'```typescript\nnew source\n```'}</MarkdownMessage>,
    );
    resolveWrite?.();
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('typescript')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible();
    act(() => vi.advanceTimersByTime(0));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('falls back to original source for an unknown fenced language', () => {
    render(
      <MarkdownMessage>
        {'```not-a-real-language\nkeep <this> source\n```'}
      </MarkdownMessage>,
    );

    expect(screen.getByText('not-a-real-language')).toBeVisible();
    expect(screen.getByText('keep <this> source')).toBeVisible();
  });
});
