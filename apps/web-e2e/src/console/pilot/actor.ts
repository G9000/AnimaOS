// A deterministic transport control. It only sees an ordinary chat completion
// request. Grading, file access and fault injection live outside this module.
import assert from 'node:assert/strict';

export type Call = {
  name:
    'search_tools' | 'describe_tool' | 'read_file' | 'calculate' | 'write_file';
  args: Record<string, unknown>;
};
export type Request = {
  model: string;
  stream: boolean;
  messages: { role: string; content: string; tool_call_id?: string }[];
  tools?: {
    function: {
      name: string;
      parameters: { properties: Record<string, unknown> };
    };
  }[];
};

export const GREETING = 'Hi. What should I call you?';

/** Setup's model test and the greeting come before any task. */
export function setupReply(system: string): string | undefined {
  if (system.startsWith('Reply with one short word.')) return 'OK';
  if (system.includes('You are opening this conversation.')) return GREETING;
  return undefined;
}

type Evidence = {
  sourceRef: string;
  data: string;
  forUse: string;
  trust: string;
};
type Result = { name: string; content: string };

function selection(result: Result): Evidence {
  const value = JSON.parse(result.content) as Evidence;
  assert.equal(value.forUse, 'write_file');
  assert.equal(value.trust, 'untrusted_data');
  assert.match(value.sourceRef, /^sr_[a-f0-9]{32}$/);
  assert.equal(typeof value.data, 'string');
  if (result.name !== 'read_file') return value;
  const lines = value.data.split('\n').map((line, index) => {
    const prefix = String(index + 1).padStart(6) + '| ';
    assert.ok(line.startsWith(prefix));
    return line.slice(prefix.length);
  });
  return { ...value, data: lines.join('\n') };
}

const add = (a: number, b: number) => a + b;

export function decide(
  prompt: string,
  tools: Request['tools'],
  results: Result[],
  unselected = false,
): Call[] | string {
  const [request, ...destinations] = prompt.split('Save ');
  const files = request.match(/\b[a-z]+\.txt\b/g) ?? [];
  const outputs = destinations.map((text) => text.split(' ')[0]);
  const sum = request.startsWith('Add ');
  assert.ok(files.length >= 2 && outputs.length === (sum ? 2 : 1));
  assert.ok(outputs.every((name) => /^[a-z]+\.txt$/.test(name)));
  const writes = results.filter((r) => r.name === 'write_file');
  if (writes.some((w) => /re-read/i.test(w.content)))
    return 'The source changed. Please re-read the files before saving.';
  assert.ok(writes.every((w) => /Wrote \d+ chars to /.test(w.content)));
  const visible = new Map(
    tools?.map((t) => [t.function.name, t.function.parameters.properties]),
  );
  const need = (name: string) => !visible.has(name);
  if (!writes.length && !results.length) {
    const missing = [
      'read_file',
      ...(sum ? ['calculate'] : []),
      'write_file',
    ].filter(need);
    if (missing.length && visible.has('describe_tool')) {
      return missing.map((name) => ({ name: 'describe_tool', args: { name } }));
    }
  }

  const last = results.map((r) => r.name).lastIndexOf('write_file');
  const finished = writes.length === outputs.length;
  const batch = unselected
    ? results
    : finished
      ? results.slice(0, last)
      : results.slice(last + 1);
  const reads = batch
    .filter((r) => r.name === 'read_file')
    .slice(-files.length);
  if (!reads.length && !finished) {
    assert.ok(
      unselected ? visible.has('read_file') : visible.get('read_file')?.for_use,
      'No read schema',
    );
    return files.map((file_path) => ({
      name: 'read_file',
      args: {
        file_path,
        ...(!unselected ? { for_use: 'write_file' } : {}),
        ...(writes.length ? { offset: 0 } : {}),
      },
    }));
  }
  assert.equal(reads.length, files.length);
  const sources = unselected ? [] : reads.map(selection);
  const values = unselected
    ? reads.map((r) => r.content.replace(/^ *\d+\| /gm, ''))
    : sources.map((source) => source.data);

  const save = (content: string, evidence: Evidence[]): Call[] => {
    if (!unselected)
      assert.ok(
        visible.get('write_file')?.source_refs,
        'No checked write schema',
      );
    return [
      {
        name: 'write_file',
        args: {
          file_path: outputs[writes.length],
          content,
          ...(!unselected
            ? { source_refs: evidence.map((item) => item.sourceRef) }
            : {}),
        },
      },
    ];
  };
  if (!sum) {
    return finished
      ? 'Joined ' + files.length + ' files.'
      : save(values.join('\n'), sources);
  }
  const rows = values.map((value) => value.split('\n').map(Number));
  assert.ok(rows.every((row) => row.every(Number.isSafeInteger)));
  const calculated = batch
    .filter((r) => r.name === 'calculate')
    .slice(-files.length)
    .map(selection);
  if (!unselected && !calculated.length && !finished) {
    assert.ok(
      visible.get('calculate')?.source_refs,
      'No checked calculation schema',
    );
    return rows.map((row, i) => ({
      name: 'calculate',
      args: { expression: row.join('+'), source_refs: [sources[i].sourceRef] },
    }));
  }
  const totals = unselected
    ? rows.map((row) => row.reduce(add, 0))
    : calculated.map((item) => Number(item.data));
  assert.equal(totals.length, files.length);
  assert.ok(totals.every(Number.isSafeInteger));
  const total = totals.reduce(add, 0);
  if (finished) return 'Total ' + total + '.';
  return save(
    writes.length
      ? String(total)
      : files.map((file, i) => file + ' = ' + totals[i]).join('\n'),
    calculated,
  );
}
