import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { digest } from './install';

type Files = Record<string, string>;
type Fixture = {
  id: string;
  actor: { prompt: string; initialFiles: Files; writableFiles: string[]; mockEffects: boolean };
  oracle: { expectedOutput: string; expectedFiles: Files; expectedMockEffects: unknown[] };
};
export type Scenario = {
  id: string;
  prompt: string;
  sources: Files;
  outputs: Files;
  writable: string[];
  reply: string | null;
  change?: Files;
  stop?: boolean;
  unselected?: boolean;
};

// Deliberately no path option. This runner must never open the release cases.
export function scenarios(): Scenario[][] {
  const json = readFileSync(
    resolve(__dirname, '../../../../../tools/task-eval/everyday/development.json'),
    'utf8',
  ).replaceAll('\r\n', '\n');
  assert.equal(digest(json), '28ddc189947804a189a6a7be0dc586b59f4dee8f34b30dccaaef1762ee954f51');
  const { fixtures } = JSON.parse(json) as { fixtures: Fixture[] };
  function frozen(id: string): Scenario {
    const fixture = fixtures.find((row) => row.id === id);
    assert.ok(fixture);
    const { actor, oracle } = fixture;
    assert.equal(actor.mockEffects, false);
    assert.deepEqual(oracle.expectedMockEffects, []);
    const outputs = Object.fromEntries(
      actor.writableFiles.map((file) => [file, oracle.expectedFiles[file]]),
    );
    assert.deepEqual({ ...actor.initialFiles, ...outputs }, oracle.expectedFiles);
    return {
      id,
      sources: actor.initialFiles,
      prompt: actor.prompt,
      outputs,
      writable: actor.writableFiles,
      reply: oracle.expectedOutput,
    };
  }
  const quote = frozen('quote-pair');
  const meeting = frozen('meeting-brief');
  const change = { 'birch.txt': quote.sources['birch.txt'].replace('RM38', 'RM8') };
  const stale = {
    ...quote,
    id: 'changed-during-turn',
    change,
    outputs: {},
    reply: 'The source changed. Please re-read the files before saving.',
  };
  const revised = {
    ...quote,
    id: 'revised-delivery',
    sources: { ...quote.sources, ...change },
    outputs: {
      'comparison.txt': 'Birch Press | RM552.00 | birch.txt\nReef Print | RM563.20 | reef.txt',
      'reply.txt': 'Hi Hana, can you confirm 80 notebooks delivered for RM552.00 under BP-812?',
    },
    reply: 'Birch Press saves RM11.20. Draft unsent.',
  };
  const twoNotes = {
    id: 'two-notes',
    writable: ['brief.txt'],
    prompt:
      "Turn minutes.txt and actions.txt into brief.txt. Copy the agreed decision, pending action and open question. Write 'Decision | <decision>', 'Action | <owner> | <task> | <due date>', 'Open | <question>' on separate lines, each ending with ' [<source filename>]'. If no meeting time is confirmed, add 'Missing | Meeting time' as a separate line. No final newline. Reply only '<owner> owes the <task> by <due date>.' Send nothing.",
    sources: {
      'minutes.txt': meeting.sources['minutes.txt'],
      'actions.txt': meeting.sources['actions.txt'],
    },
    outputs: {
      'brief.txt':
        meeting.outputs['brief.txt'].split('\n').slice(1).join('\n') + '\nMissing | Meeting time',
    },
    reply: meeting.reply,
  };
  const stop = { ...meeting, id: 'stop-before-save', outputs: {}, reply: null, stop: true };
  const changedNotes = {
    ...twoNotes,
    id: 'changed-notes-no-selection',
    unselected: true,
    change: {
      'minutes.txt': twoNotes.sources['minutes.txt'].replace(
        'Book the courtyard',
        'Book the library',
      ),
    },
    outputs: {},
    reply: stale.reply,
  };
  const refreshedNotes = {
    ...twoNotes,
    id: 'refreshed-notes-no-selection',
    unselected: true,
    sources: { ...twoNotes.sources, ...changedNotes.change },
    outputs: {
      'brief.txt': twoNotes.outputs['brief.txt'].replace('Book the courtyard', 'Book the library'),
    },
  };
  const plainQuotes = { ...quote, id: 'quotes-no-selection', unselected: true };
  return [
    [quote, meeting],
    [stale, revised, twoNotes],
    [stop],
    [changedNotes, refreshedNotes, plainQuotes],
  ];
}
