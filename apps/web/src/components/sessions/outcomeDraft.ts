import type { OutcomeCriterion, OutcomeDefinition } from '@animaos/sdk';

export interface OutcomeDraft {
  enabled: boolean;
  criteria: OutcomeCriterion[];
  maxCorrections: number;
  ownerRequired: boolean;
}

export const EMPTY_OUTCOME_DRAFT: OutcomeDraft = {
  enabled: false,
  criteria: [{ id: 'result', kind: 'response_text', contains: '' }],
  maxCorrections: 2,
  ownerRequired: false,
};

export const MAX_CHECKS = 16;

function validPath(path: string): boolean {
  return new TextEncoder().encode(path).length <= 512 &&
    !/[:*?[\]{}<>"|\p{Cc}\p{Cf}]/u.test(path) &&
    path.split(/[/\\]/).every((part) =>
      part && part.trim() === part && !part.endsWith('.') &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

export function outcomeDefinitionFromDraft(draft: OutcomeDraft): { definition?: OutcomeDefinition; error?: string } {
  if (!draft.enabled) return {};
  if (!draft.criteria.length || draft.criteria.length > MAX_CHECKS) return { error: 'Choose between 1 and 16 checks.' };
  const criteria = draft.criteria.map((row) => 'path' in row ? { ...row, path: row.path.trim() } : row);
  for (const row of criteria) {
    if ('contains' in row && !row.contains.trim()) return { error: 'Enter the text the result must contain.' };
    if ('contains' in row && (new TextEncoder().encode(row.contains).length > 8192 || row.contains.includes('\0'))) return { error: 'Shorten the required text or remove invalid characters.' };
    if ('path' in row) {
      if (!row.path) return { error: 'Enter the workspace file to check.' };
      if (!validPath(row.path)) return { error: 'Use a relative workspace path without parent folders or wildcards.' };
    }
    if (row.kind === 'document' && (row.check === 'complete_rendering'
      ? !/\.(docx|pptx|xlsx)$/i.test(row.path) : !/\.xlsx$/i.test(row.path))) {
      return { error: row.check === 'complete_rendering' ? 'Choose a DOCX, PPTX or XLSX file to check rendering.' : 'Choose an XLSX file to check calculations.' };
    }
  }
  if (!Number.isInteger(draft.maxCorrections) || draft.maxCorrections < 0 || draft.maxCorrections > 2) return { error: 'Choose between 0 and 2 automatic corrections.' };
  const definition: OutcomeDefinition = {
    criteria, maxCorrections: draft.maxCorrections,
    acceptance: draft.ownerRequired ? 'owner_required' : 'report_only',
  };
  return new TextEncoder().encode(JSON.stringify(definition)).length > 65_536
    ? { error: 'Shorten the checks to fit the message limit.' } : { definition };
}

// Match a named deliverable, never an input mentioned after "from" or "using".
function outputFile(request: string): string | undefined {
  const action = /^(?:create|generate|make|build|prepare|write|save|export|produce|draft|update|edit|fix|recalculate)\s+(.+)$/i.exec(request);
  if (!action || /\b(?:not|never|without|don't|don’t)\b/i.test(request)) return;
  const body = action[1];
  const explicit = /(?:^|\s)(?:as|to|into|called|named)\s+(?=(?:[\x60"“']|[^\s]+\.\w+))/i.exec(body);
  const target = explicit ? body.slice(explicit.index + explicit[0].length) : body;
  const file = /(?:^|\s)(?:\x60([^\x60]+)\x60|"([^"]+)"|“([^”]+)”|'([^']+)'|([\p{L}\p{N}_./\\-]+\.\w+))(?=$|[\s,;.!?])/u.exec(target);
  if (!file || /\b(?:with|using|from|of|in|based on|read|referencing|about|compare|summari[sz]e)\b/i.test(target.slice(0, file.index))) return;
  const path = file.slice(1).find(Boolean)?.replaceAll('\\', '/');
  if (!path || !/\.(?:docx|pptx|xlsx|pdf|txt|csv|tsv|md|json|html?|png|jpe?g|svg|webp)$/i.test(path) || !validPath(path)) return;
  return path;
}

/** Local suggestions never inspect files, dispatch a request or authorize a correction. */
export function suggestOutcome(text: string, project: boolean): OutcomeDraft | null {
  const request = text.trim().replace(/^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/i, '');
  if (!request || request.length > 2048 || /[\r\n]/.test(request)) return null;
  const criteria: OutcomeCriterion[] = [];
  const path = outputFile(request);
  if (path) {
    criteria.push({ id: 'saved', kind: 'file_exists', path });
    if (/\.(?:xlsx|docx|pptx)$/i.test(path)) criteria.push({ id: 'render', kind: 'document', path, check: 'complete_rendering' });
    if (/\.xlsx$/i.test(path)) criteria.push({ id: 'formulas', kind: 'document', path, check: 'recalculated_without_errors' });
  }
  const reply = /^(?:reply|respond|answer) (?:with|using|including) (?:exactly )?(?:"([^"]+)"|“([^”]+)”|'([^']+)')[.!?]?$/i.exec(request);
  if (reply) {
    const contains = reply[1] ?? reply[2] ?? reply[3];
    if (contains.trim()) criteria.push({ id: 'reply', kind: 'response_text', contains });
  }
  if (project && (path || /^(?:summari[sz]e|review|analy[sz]e|compare|use|synthesi[sz]e)\b/i.test(request)) &&
      /\bproject (?:sources|materials|files)\b/i.test(request) && !/\b(?:not|without|ignore|exclude|skip|only)\b/i.test(request)) {
    criteria.push({ id: 'sources', kind: 'source_coverage' });
  }
  return criteria.length ? { criteria, enabled: false, maxCorrections: 0, ownerRequired: false } : null;
}
