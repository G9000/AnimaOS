import { Highlight, Prism, themes } from 'prism-react-renderer';
import type { ReactNode } from 'react';

export default function HighlightedCode({
  language,
  source,
  children,
}: {
  language: string;
  source: string;
  children: ReactNode;
}) {
  if (!Object.hasOwn(Prism.languages, language)) return children;
  return (
    <Highlight
      code={source.replace(/\n$/, '')}
      language={language}
      theme={themes.vsDark}
    >
      {({ getLineProps, getTokenProps, tokens }) => (
        <code className="block font-mono text-xs leading-5">
          {tokens.map((line, index) => (
            <span
              key={index}
              {...getLineProps({ line })}
              className="chat-code-line block"
            >
              {line.map((token, tokenIndex) => (
                <span key={tokenIndex} {...getTokenProps({ token })} />
              ))}
            </span>
          ))}
        </code>
      )}
    </Highlight>
  );
}
