/** Light English dictation edits. Only match standalone hesitations and a
 * short list of common restarts, leaving names and deliberate emphasis alone. */
export function cleanDictation(text: string): string {
  const withoutFillers = text
    .replace(/,?[ \t]+(?:[Uu]m+|[Uu]h+)(?=[.!?](?:\s|$)|$)/g, '')
    .replace(/(?:^|,?[ \t]+)(?:[Uu]m+|[Uu]h+),?(?=[ \t]|$)/g, '')
    .trimStart();
  const cleaned = withoutFillers
    .replace(/\b(I|we)(?:,?[ \t]+\1\b)+/gi, '$1')
    .replace(/\b(I know|I think|I mean)(?:,?[ \t]+\1\b)+/gi, '$1');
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
