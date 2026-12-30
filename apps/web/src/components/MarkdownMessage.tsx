import { useResetOnChange } from '../hooks/useResetOnChange';
import {
  Component,
  lazy,
  Suspense,
  createContext,
  memo,
  useContext,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '@ui-sdk/react/button';
import { Toggle } from '@ui-sdk/react/toggle';
import { ReplyDisplay } from '../lib/reply-preferences';
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
} from 'react-markdown';
import {
  isOpenFence,
  markdownPlugins,
  normalizeMath,
  splitStream,
} from '../lib/streaming-markdown';
import { DiagramCache, requestDiagram, type Diagram } from './markdown/diagram';
import {
  ArtifactLinkBoundary,
  WorkspaceArtifactLink,
} from './artifacts/WorkspaceArtifactPreview';
import { workspaceArtifactPath } from './artifacts/artifact-document';
import {
  WorkspaceFileDownload,
  workspaceFileTarget,
} from './WorkspaceFileDownload';
import {
  ChatExportDownload,
  chatExportTarget,
} from './sessions/ChatExportDownload';
import {
  isKnowledgeCitationLink,
  ProjectKnowledgeLink,
} from './projects/ProjectKnowledgeLink';
import {
  AttachmentPageLink,
  isAttachmentPageLink,
} from './attachments/AttachmentPageLink';

function isAbsoluteWebUrl(href: string | undefined): boolean {
  return href !== undefined && /^https?:\/\//i.test(href);
}

function sourceText(children: ReactNode): string {
  return Array.isArray(children)
    ? children.map(sourceText).join('')
    : String(children);
}

const Equation = memo(function Equation({
  source,
  literal,
  display,
}: {
  source: string;
  literal: string;
  display: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const target = ref.current;
    if (!target) return;
    target.textContent = literal;
    if (!source.trim() || source.length > 4096) return;
    let current = true;
    void import('./markdown/typeset')
      .then(({ typeset }) => {
        if (current) typeset(target, source, display);
      })
      .catch(() => {
        // Keep the original text on a parse error or unavailable chunk.
      });
    return () => {
      current = false;
    };
  }, [source, literal, display]);

  return (
    <span
      className="chat-equation"
      data-markdown-overflow={display ? 'math' : undefined}
      ref={ref}
    />
  );
});

function MathText(props: {
  source: string;
  literal: string;
  display: boolean;
}) {
  const { math } = useContext(ReplyDisplay);
  if (math) return <Equation {...props} />;
  return (
    <code
      className="chat-equation"
      data-markdown-overflow={props.display ? 'math' : undefined}
    >
      {props.source}
    </code>
  );
}

const HighlightedCode = lazy(() => import('./markdown/HighlightedCode'));
const DiagramViewer = lazy(() => import('./markdown/DiagramViewer'));

function PlainCode({
  source,
  numbered,
}: {
  source: string;
  numbered?: boolean;
}) {
  return (
    <code className="block font-mono text-xs leading-5 text-ink">
      {numbered
        ? Array.from(source.replace(/\n$/, '').matchAll(/^.*$/gm), (line) => (
            <span className="chat-code-line" key={line.index}>
              {line[0]}
            </span>
          ))
        : source}
    </code>
  );
}

class PreviewFallback extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const MAX_STYLED_CODE = 65_536;

const CodeSource = memo(function CodeSource({
  language,
  source,
  incomplete,
  numbered,
}: {
  language: string;
  source: string;
  incomplete: boolean;
  numbered: boolean;
}) {
  const plain = <PlainCode source={source} numbered={numbered} />;
  if (
    incomplete ||
    source.length > MAX_STYLED_CODE ||
    /^(text|mermaid|math|tex|latex)$/i.test(language)
  )
    return plain;
  return (
    <PreviewFallback key={language + ':' + source} fallback={plain}>
      <Suspense fallback={plain}>
        <HighlightedCode language={language} source={source}>
          {plain}
        </HighlightedCode>
      </Suspense>
    </PreviewFallback>
  );
});

const CodeBlock = memo(function CodeBlock({
  language,
  source,
  incomplete,
}: {
  language: string;
  source: string;
  incomplete: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const diagrams = useContext(DiagramCache);
  const display = useContext(ReplyDisplay);
  const isDiagram = !incomplete && language.toLowerCase() === 'mermaid';
  const isMath = !incomplete && /^(math|latex|tex)$/i.test(language);
  const [diagram, setDiagram] = useState<Diagram | null>();
  const autoPreview = isDiagram ? display.diagrams : isMath && display.math;
  const [showSource, setShowSource] = useState(!autoPreview);
  const [wrap, setWrap] = useState(display.wrapCode);
  useResetOnChange([language, display.wrapCode], () =>
    setWrap(display.wrapCode),
  );
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>(
    'idle',
  );
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const mounted = useRef(true);
  const copyOperation = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      copyOperation.current += 1;
      clearTimeout(resetTimer.current);
    };
  }, []);

  useResetOnChange(
    [language.toLowerCase(), source, incomplete, diagrams, autoPreview],
    () => {
      setCopyState('idle');
      setShowSource(!autoPreview);
      setDiagram(undefined);
    },
  );
  useLayoutEffect(
    () =>
      isDiagram && !showSource && diagram === undefined
        ? requestDiagram(source, diagrams, setDiagram, container.current)
        : undefined,
    [diagrams, isDiagram, source, showSource, diagram],
  );
  useEffect(() => {
    copyOperation.current += 1;
    clearTimeout(resetTimer.current);
  }, [language, source]);

  const copy = async () => {
    const operation = ++copyOperation.current;
    let nextState: 'copied' | 'failed';
    try {
      if (!navigator.clipboard?.writeText)
        throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(source);
      nextState = 'copied';
    } catch {
      nextState = 'failed';
    }
    if (!mounted.current || operation !== copyOperation.current) return;
    setCopyState(nextState);
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setCopyState('idle'), 2_000);
  };

  const diagramLabel = isDiagram
    ? (source.match(/^\s*acc(?:Descr|Title):\s*(.+)$/im)?.[1] ??
      'Mermaid diagram')
    : '';
  const numbered =
    display.lineNumbers && !incomplete && source.length <= MAX_STYLED_CODE;
  const rendering = isDiagram && !showSource && diagram === undefined;
  return (
    <div
      ref={container}
      className="studio-code ph-dark mt-2 overflow-hidden rounded-md border border-line bg-panel-2 text-ink"
    >
      <div className="chat-code-tools flex items-center gap-1 border-b border-line px-3 py-2">
        <span className="mr-auto min-w-0 truncate font-mono text-[12px] text-ink-3">
          {isDiagram && diagram === null ? 'Diagram unavailable' : language}
        </span>
        {diagram && !showSource && (
          <PreviewFallback fallback={null}>
            <Suspense fallback={null}>
              <DiagramViewer image={diagram} label={diagramLabel} />
            </Suspense>
          </PreviewFallback>
        )}
        {!isDiagram && !isMath && (
          <Toggle
            aria-label="Wrap code"
            className="chat-wrap-code"
            pressed={wrap}
            onPressedChange={setWrap}
          >
            Wrap
          </Toggle>
        )}
        {((isDiagram && diagram !== null) || isMath) && (
          <Button
            className="shrink-0 rounded border-0 bg-transparent px-2 py-1 text-xs font-normal text-ink-2 hover:bg-panel hover:text-ink"
            onClick={() => setShowSource(!showSource)}
            disabled={rendering}
            type="button"
          >
            {rendering
              ? 'Drawing…'
              : !showSource
                ? 'Show source'
                : isMath
                  ? 'Show formula'
                  : 'Show diagram'}
          </Button>
        )}
        <button
          className="shrink-0 rounded px-2 py-1 text-xs text-ink-2 hover:bg-panel hover:text-ink"
          onClick={copy}
          type="button"
        >
          {copyState === 'copied'
            ? 'Copied'
            : copyState === 'failed'
              ? 'Copy failed'
              : 'Copy'}
        </button>
        <span
          aria-atomic="true"
          aria-live="polite"
          className="sr-only"
          role="status"
        >
          {copyState === 'idle'
            ? ''
            : copyState === 'copied'
              ? 'Copied'
              : 'Copy failed'}
        </span>
      </div>
      {!showSource && diagram ? (
        <div
          className="chat-diagram"
          data-markdown-overflow="diagram"
          tabIndex={0}
        >
          <img
            alt={diagramLabel}
            src={diagram.url}
            width={diagram.width}
            height={diagram.height}
            style={{ minWidth: diagram.width * 0.75 }}
            draggable={false}
            onError={() => setDiagram(null)}
          />
        </div>
      ) : !showSource && isMath ? (
        <Equation source={source} literal={source} display />
      ) : (
        <pre>
          <span
            className="block max-w-full overflow-x-auto p-3"
            data-markdown-overflow="code"
            data-wrap={wrap || undefined}
            data-numbered={numbered || undefined}
          >
            <CodeSource
              language={language}
              source={source}
              incomplete={incomplete}
              numbered={numbered}
            />
          </span>
        </pre>
      )}
    </div>
  );
});

const MarkdownSource = createContext('');

function Paragraph({ children }: { children?: ReactNode }) {
  return <p className="mt-2 first:mt-0">{children}</p>;
}

const components: Components = {
  h1: ({ children }) => (
    <h1 className="mt-3 text-base font-semibold text-ink first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-3 text-sm font-semibold text-ink">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-3 text-sm font-medium text-ink">{children}</h3>
  ),
  p: Paragraph,
  ul: ({ children, className, node: _node, ...props }) => {
    const taskList = className?.includes('contains-task-list');
    return (
      <ul
        {...props}
        className={`mt-2 space-y-1 ${taskList ? 'list-none pl-0' : 'list-disc pl-5'} ${className ?? ''}`}
      >
        {children}
      </ul>
    );
  },
  ol: ({ children, className, node: _node, ...props }) => (
    <ol
      {...props}
      className={`mt-2 list-decimal space-y-1 pl-5 ${className ?? ''}`}
    >
      {children}
    </ol>
  ),
  li: ({ children, className, node: _node, ...props }) => (
    <li {...props} className={`pl-1 ${className ?? ''}`}>
      {children}
    </li>
  ),
  blockquote: ({ children }) => (
    <blockquote className="mt-2 border-l-2 border-line-strong pl-3 text-ink-2">
      {children}
    </blockquote>
  ),
  a: ({ children, href, className, node: _node, ...props }) =>
    isAttachmentPageLink(href) ? (
      <AttachmentPageLink href={href!}>{children}</AttachmentPageLink>
    ) : isKnowledgeCitationLink(href) ? (
      <ProjectKnowledgeLink href={href!}>{children}</ProjectKnowledgeLink>
    ) : workspaceArtifactPath(href) ? (
      <WorkspaceArtifactLink path={href!}>{children}</WorkspaceArtifactLink>
    ) : (
      <ArtifactLinkBoundary>
        {chatExportTarget(href) ? (
          <ChatExportDownload url={href!}>{children}</ChatExportDownload>
        ) : workspaceFileTarget(href) ? (
          <WorkspaceFileDownload url={href!}>{children}</WorkspaceFileDownload>
        ) : (
          <a
            {...props}
            className={`break-words text-accent underline underline-offset-2 ${className ?? ''}`}
            href={href}
            {...(isAbsoluteWebUrl(href)
              ? { target: '_blank', rel: 'noopener noreferrer' }
              : {})}
          >
            {children}
          </a>
        )}
      </ArtifactLinkBoundary>
    ),
  img: ({ alt }) => (
    <span className="text-ink-3">
      {alt?.trim() ? `[Image: ${alt}]` : '[Image]'}
    </span>
  ),
  table: ({ children }) => (
    <div
      className="mt-2 max-w-full overflow-x-auto rounded-md border border-line"
      data-markdown-overflow="table"
    >
      <table className="w-full min-w-max border-collapse text-left text-xs">
        {children}
      </table>
    </div>
  ),
  thead: ({ children, className, node: _node, ...props }) => (
    <thead {...props} className={`bg-panel-2 ${className ?? ''}`}>
      {children}
    </thead>
  ),
  th: ({ children, className, node, style, ...props }) => {
    const textAlign =
      node?.properties.align === 'left'
        ? 'left'
        : node?.properties.align === 'center'
          ? 'center'
          : node?.properties.align === 'right'
            ? 'right'
            : undefined;
    return (
      <th
        {...props}
        style={{ ...style, ...(textAlign ? { textAlign } : {}) }}
        className={`border-b border-line px-3 py-2 font-semibold ${className ?? ''}`}
      >
        {children}
      </th>
    );
  },
  td: ({ children, className, node, style, ...props }) => {
    const textAlign =
      node?.properties.align === 'left'
        ? 'left'
        : node?.properties.align === 'center'
          ? 'center'
          : node?.properties.align === 'right'
            ? 'right'
            : undefined;
    return (
      <td
        {...props}
        style={{ ...style, ...(textAlign ? { textAlign } : {}) }}
        className={`border-b border-line px-3 py-2 align-top ${className ?? ''}`}
      >
        {children}
      </td>
    );
  },
  hr: () => <hr className="my-3 border-line" />,
  strong: ({ children }) => (
    <strong className="font-semibold text-ink">{children}</strong>
  ),
  del: ({ children }) => <del className="text-ink-3">{children}</del>,
  pre: function Block({ children, node }) {
    const text = useContext(MarkdownSource);
    const code = node?.children[0];
    if (code?.type !== 'element' || code.tagName !== 'code')
      return <pre>{children}</pre>;
    const source =
      code.children[0]?.type === 'text' ? code.children[0].value : '';
    const language =
      String(code.properties.className ?? '').match(/language-([\w-]+)/)?.[1] ??
      'text';
    const raw = text.slice(
      node?.position?.start.offset,
      node?.position?.end.offset,
    );
    const incomplete = isOpenFence(raw);
    if (String(code.properties.className).includes('math-display')) {
      return incomplete ? (
        <span className="chat-equation" data-markdown-overflow="math">
          {raw}
        </span>
      ) : (
        <MathText source={source} literal={raw} display />
      );
    }
    return (
      <CodeBlock language={language} source={source} incomplete={incomplete} />
    );
  },
  code: function Inline({ children, className, node }) {
    const text = useContext(MarkdownSource);
    const source = sourceText(children);
    if (className?.includes('math-inline')) {
      const raw = text.slice(
        node?.position?.start.offset,
        node?.position?.end.offset,
      );
      return (
        <MathText
          source={source}
          literal={raw}
          display={raw.startsWith('$$')}
        />
      );
    }
    return (
      <WorkspaceArtifactLink path={source} literal>
        <code className="rounded bg-panel-2 px-1 py-0.5 font-mono text-[0.9em] [overflow-wrap:anywhere]">
          {children}
        </code>
      </WorkspaceArtifactLink>
    );
  },
};

const MarkdownBlock = memo(function MarkdownBlock({
  text: original,
}: {
  text: string;
}) {
  // A single line of prose can still contain a bare GFM link.
  if (
    /^\p{L}[\p{L}\p{M}\p{N} ,.!?'’…-]*$/u.test(original) &&
    !original.endsWith(' ') &&
    !/www\./i.test(original)
  ) {
    return <Paragraph>{original}</Paragraph>;
  }
  const text = normalizeMath(original);
  return (
    <MarkdownSource.Provider value={text}>
      <ReactMarkdown
        components={components}
        remarkPlugins={markdownPlugins}
        urlTransform={defaultUrlTransform}
      >
        {text}
      </ReactMarkdown>
    </MarkdownSource.Provider>
  );
});

function StreamingMarkdown({ text }: { text: string }) {
  const [stream, setStream] = useState(() => splitStream(text));
  if (stream.source !== text) {
    setStream(splitStream(text, stream));
    return null;
  }
  return stream.blocks.map((block) => (
    <MarkdownBlock key={block.start} text={block.text} />
  ));
}

export const MarkdownMessage = memo(function MarkdownMessage({
  children,
  streaming = false,
}: {
  children: string;
  streaming?: boolean;
}) {
  return (
    <div
      className="chat-md min-w-0 break-words text-sm leading-6 text-ink"
      data-testid="markdown-message"
    >
      {streaming ? (
        <StreamingMarkdown text={children} />
      ) : (
        <MarkdownBlock text={children} />
      )}
    </div>
  );
});
