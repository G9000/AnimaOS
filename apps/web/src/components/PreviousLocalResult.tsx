import { useState } from 'react';
import { revealInvisible } from '../lib/skills';

const key = 'animaos.first-task.result.v1';

// This tab may still hold a result that was never added to chat history.
function previousResult() {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved.markdown !== 'string') return null;
    const { markdown, ...details } = saved;
    return {
      markdown: String(markdown),
      details: JSON.stringify(details, null, 2),
    };
  } catch {
    return null;
  }
}

export function PreviousLocalResult() {
  const [saved, setSaved] = useState(previousResult);
  const [error, setError] = useState(false);
  if (!saved) return null;

  function clear() {
    try {
      sessionStorage.removeItem(key);
      setSaved(null);
    } catch {
      setError(true);
    }
  }

  return (
    <details className="mx-4 max-h-56 overflow-auto text-sm text-ink-2">
      <summary className="cursor-pointer">
        Previous local result from this tab
      </summary>
      <p>This saved copy has not been rechecked. It stays out of chat.</p>
      <pre className="whitespace-pre-wrap break-words">
        {revealInvisible(saved.markdown).text}
      </pre>
      <details>
        <summary className="cursor-pointer">Saved details and sources</summary>
        <pre className="whitespace-pre-wrap break-words">
          {revealInvisible(saved.details).text}
        </pre>
      </details>
      <button type="button" className="underline" onClick={clear}>
        Clear saved copy
      </button>
      {error && <p role="alert">Could not clear this tab’s saved copy.</p>}
    </details>
  );
}
