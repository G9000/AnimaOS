import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { OutcomeControls } from './OutcomeControls';
import { EMPTY_OUTCOME_DRAFT, outcomeDefinitionFromDraft, suggestOutcome, type OutcomeDraft } from './outcomeDraft';

function Controls() {
  const [draft, setDraft] = useState({ ...EMPTY_OUTCOME_DRAFT });
  return <OutcomeControls value={draft} onChange={setDraft} />;
}

function fileDraft(path: string): OutcomeDraft {
  return { enabled: true, criteria: [{ id: 'result', kind: 'file_text', path, contains: 'Ready' }], maxCorrections: 0, ownerRequired: true };
}

it('keeps criteria omitted until explicitly enabled and preserves literal required text', () => {
  expect(outcomeDefinitionFromDraft(EMPTY_OUTCOME_DRAFT)).toEqual({});
  expect(outcomeDefinitionFromDraft({ ...EMPTY_OUTCOME_DRAFT, enabled: true, criteria: [{ kind: 'response_text', id: 'result', contains: ' Ready ' }] })).toEqual({ definition: {
    criteria: [{ id: 'result', kind: 'response_text', contains: ' Ready ' }],
    maxCorrections: 2, acceptance: 'report_only',
  } });
});

it('requires a file path for a file check and carries the chosen correction cap', () => {
  expect(outcomeDefinitionFromDraft(fileDraft(''))).toEqual({ error: 'Enter the workspace file to check.' });
  expect(outcomeDefinitionFromDraft(fileDraft(' reports/summary.txt '))).toEqual({ definition: {
    criteria: [{ id: 'result', kind: 'file_text', path: 'reports/summary.txt', contains: 'Ready' }],
    maxCorrections: 0, acceptance: 'owner_required',
  } });
  expect(outcomeDefinitionFromDraft({ ...fileDraft('report.txt'), maxCorrections: 3 }).error).toBe('Choose between 0 and 2 automatic corrections.');
});

it.each(['complete_rendering', 'recalculated_without_errors'] as const)('converts %s to an exact document check without required text', (kind) => {
  const draft = (path: string): OutcomeDraft => ({ enabled: true, criteria: [{ id: 'result', kind: 'document', path, check: kind }], maxCorrections: 0, ownerRequired: true });
  expect(outcomeDefinitionFromDraft(draft(''))).toEqual({ error: 'Enter the workspace file to check.' });
  expect(outcomeDefinitionFromDraft(draft(' reports/result.xlsx '))).toEqual({ definition: {
    criteria: [{ id: 'result', kind: 'document', path: 'reports/result.xlsx', check: kind }],
    maxCorrections: 0, acceptance: 'owner_required',
  } });
});

it.each([
  ['complete_rendering', 'Document renders fully', 'Checks whether every page in the exported document view was rendered. This does not assess layout or visual quality.'],
  ['recalculated_without_errors', 'Spreadsheet recalculates without errors', 'Checks all formulas in the original XLSX spreadsheet for recalculation errors. A spreadsheet without formulas also meets this check.'],
] as const)('shows only the path and selected explanation for %s', (kind, label, explanation) => {
  render(<Controls />);
  fireEvent.click(screen.getByText('Success criteria'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Check this result' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Check' }), { target: { value: kind } });
  expect(screen.getByRole('option', { name: label })).toHaveProperty('selected', true);
  expect(screen.getByRole('textbox', { name: 'Workspace file' })).toBeInTheDocument();
  expect(screen.queryByRole('textbox', { name: 'Required text' })).not.toBeInTheDocument();
  expect(screen.getByText(explanation)).toBeInTheDocument();
  expect(screen.getByText('If the check is unavailable or incomplete, the result stays unverified.')).toBeInTheDocument();
  expect(screen.queryByText(/configured independent verifier/)).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox', { name: 'Check' }), { target: { value: 'response_text' } });
  expect(screen.getByRole('textbox', { name: 'Required text' })).toBeInTheDocument();
  expect(screen.queryByRole('textbox', { name: 'Workspace file' })).not.toBeInTheDocument();
});

it('offers bounded fields rather than raw definitions, and disabling the controls prevents edits', () => {
  const { rerender } = render(<Controls />);
  fireEvent.click(screen.getByText('Success criteria'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Check this result' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Check' }), { target: { value: 'file_text' } });
  expect(screen.getByRole('textbox', { name: 'Workspace file' })).toBeInTheDocument();
  expect(Array.from((screen.getByRole('combobox', { name: 'Maximum automatic corrections' }) as HTMLSelectElement).options).map((option) => option.value)).toEqual(['0', '1', '2']);
  rerender(<OutcomeControls value={{ ...EMPTY_OUTCOME_DRAFT, enabled: true }} onChange={() => {}} disabled />);
  fireEvent.click(screen.getByText('Success criteria · enabled for next message'));
  expect(screen.getByRole('textbox', { name: 'Required text' })).toBeDisabled();
});

it('proposes independent saved-file, native rendering, calculation and project checks without enabling them', () => {
  const draft = suggestOutcome('Could you please create "reports/Q4 budget.xlsx" from all project sources?', true);
  expect(draft).toEqual({ enabled: false, maxCorrections: 0, ownerRequired: false, criteria: [
    { id: 'saved', kind: 'file_exists', path: 'reports/Q4 budget.xlsx' },
    { id: 'render', kind: 'document', path: 'reports/Q4 budget.xlsx', check: 'complete_rendering' },
    { id: 'formulas', kind: 'document', path: 'reports/Q4 budget.xlsx', check: 'recalculated_without_errors' },
    { id: 'sources', kind: 'source_coverage' },
  ] });
  expect(outcomeDefinitionFromDraft(draft!)).toEqual({});
  expect(suggestOutcome('Save input.csv as output.docx.', false)?.criteria).toEqual([
    { id: 'saved', kind: 'file_exists', path: 'output.docx' },
    { id: 'render', kind: 'document', path: 'output.docx', check: 'complete_rendering' },
  ]);
  expect(suggestOutcome('Export the chart to summary.pdf', false)?.criteria).toEqual([{ id: 'saved', kind: 'file_exists', path: 'summary.pdf' }]);
  expect(suggestOutcome('Create summary.md from the data in input.xlsx', false)?.criteria).toEqual([{ id: 'saved', kind: 'file_exists', path: 'summary.md' }]);
  expect(suggestOutcome('Summarize the project sources', true)?.criteria).toEqual([{ id: 'sources', kind: 'source_coverage' }]);
  expect(suggestOutcome('Reply with “ Ready ”', false)?.criteria).toEqual([{ id: 'reply', kind: 'response_text', contains: ' Ready ' }]);
});

it.each([
  'How do I create totals.xlsx?', 'Why is the report late?', 'Read totals.xlsx', 'Write about totals.xlsx',
  'Create a report using inputs.xlsx', 'Summarize the project sources', 'Do not create report.docx',
  'Create a report from the data in inputs.xlsx', 'Write a summary of notes.txt',
  'Create ../private.txt', 'Export https://example.org/r.xlsx', 'Create C:\\files\\report.docx',
  'Create NUL.txt', 'Make it beautiful', '/btw write summary.md', 'Write a great response',
])('leaves ambiguous or unsupported input alone: %s', (text) => {
  expect(suggestOutcome(text, false)).toBeNull();
});

it('rejects unsafe paths, wrong inspection formats and excess checks before dispatch', () => {
  const enabled = { ...EMPTY_OUTCOME_DRAFT, enabled: true };
  for (const path of ['../a', 'x//a', 'CON.txt', 'a:b', 'a/*', 'a. ', 'a/./b', 'a/\\b', '文'.repeat(171)]) {
    expect(outcomeDefinitionFromDraft({ ...enabled, criteria: [{ id: 'a', kind: 'file_exists', path }] }).error).toBeDefined();
  }
  expect(outcomeDefinitionFromDraft({ ...enabled, criteria: [{ id: 'a', kind: 'document', path: 'report.docx', check: 'recalculated_without_errors' }] }).error).toContain('XLSX');
  expect(outcomeDefinitionFromDraft({ ...enabled, criteria: Array.from({ length: 17 }, (_, index) => ({ id: String(index), kind: 'source_coverage' as const })) }).error).toContain('16');
});
