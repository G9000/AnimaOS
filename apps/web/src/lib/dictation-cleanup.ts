/** Light English dictation edits. Only match standalone hesitations and a
 * short list of common restarts, leaving names and deliberate emphasis alone. */
export function cleanDictation(text: string): string {
  const withoutFillers = text
    .replace(/,?[ \t]+(?:[Uu]m+|[Uu]h+)(?=[.!?](?:\s|$)|$)/g, '')
    .replace(/(?:^|,?[ \t]+)(?:[Uu]m+|[Uu]h+),?(?=[ \t]|$)/g, '')
    .trimStart();
  const cleaned = withoutFillers
    .replace(/\b(I|we)(?:,?[ \t]+\1\b)+/gi, '$1')
    .replace(/\b(I know|I think|I mean|do you think|can we|can you|could we|could you|we should|I want to)(?:,?[ \t]+\1\b)+/gi, '$1');
  // Keep an utterance made up entirely of hesitations available to send.
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return text;
  if (!/^U(?:m|h)/.test(text)) return cleaned;
  // Only capitalize familiar sentence starters. Product names such as iOS
  // and commands such as npm keep their original spelling.
  return cleaned.replace(
    /^(?:i|we|you|it|the|this|that|can|could|do|does|is|are|let|how|what|why)\b/,
    (word) => word[0].toUpperCase() + word.slice(1),
  );
}

/** One literal, case-insensitive substitution pass over speech only. */
export function applyDictationDictionary(text: string, dictionary: string): string {
  if (!dictionary || !text) return text;
  const terms = new Map<string, string>();
  for (const line of dictionary.split('\n')) {
    const divider = line.indexOf('=');
    if (divider < 1) continue;
    const spoken = line.slice(0, divider).trim().toLowerCase();
    const written = line.slice(divider + 1).trim();
    if (spoken && written && spoken.length <= 100 && written.length <= 100) {
      terms.set(spoken, written);
      if (terms.size === 100) break;
    }
  }
  if (!terms.size) return text;
  const escaped = [...terms.keys()]
    .sort((a, b) => b.length - a.length)
    .map((term) => term.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'));
  const word = '[\\p{L}\\p{N}\\p{M}_]';
  const pattern = new RegExp('(?<!' + word + ')(?:' + escaped.join('|') + ')(?!' + word + ')', 'giu');
  let remaining = 16_384 - text.length;
  const result = text.replace(pattern, (matched) => {
    if (remaining < 0) return matched;
    const replacement = terms.get(matched.toLowerCase()) ?? matched;
    remaining -= replacement.length - matched.length;
    return replacement;
  });
  return remaining < 0 ? text : result;
}
