// A deterministic transport control. It only sees an ordinary chat completion
// request. Grading, file access and fault injection live outside this module.
import assert from 'node:assert/strict';

export type Call = {
  name: 'search_tools' | 'describe_tool' | 'read_file' | 'calculate' | 'write_file';
  args: Record<string, unknown>;
};
export type Request = {
  model: string;
  stream: boolean;
  messages: { role: string; content: string; tool_call_id?: string }[];
  tools?: { function: { name: string; parameters: { properties: Record<string, unknown> } } }[];
};

type Evidence = { sourceRef: string; data: string; forUse: string; trust: string };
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

function offer(file: string, text: string, quantity: number) {
  const [vendor, id, contact] = text.split('\n')[0].split(' | ');
  const unit = text.match(/RM(\d+\.\d{2}) each/);
  const freight = text.match(/RM(\d+) per order/);
  assert.ok(unit && freight && contact);
  const threshold = text.match(/Free delivery from (\d+) units/);
  const shipping = threshold && quantity >= Number(threshold[1]) ? 0 : Number(freight[1]);
  const price = Number(unit[1].replace('.', ''));
  return {
    vendor,
    id,
    contact,
    file,
    quantity,
    total: price * quantity + shipping * 100,
    expression: price + '*' + quantity + '+' + shipping * 100,
  };
}

const amount = (cents: number) => 'RM' + (cents / 100).toFixed(2);

function brief(files: string[], notes: { data: string }[]) {
  function line(prefix: string) {
    const lines = notes.flatMap(({ data }, i) =>
      data
        .split('\n')
        .filter((s) => s.startsWith(prefix))
        .map((s) => [s.slice(prefix.length), files[i]]),
    );
    assert.equal(lines.length, 1);
    return lines[0];
  }
  const [decision, minutes] = line('Agreed - ');
  const [pending, actions] = line('Pending | ');
  const [question, open] = line('Open - ');
  const [owner, task, due] = pending.split(' | ');
  const lines = [
    'Decision | ' + decision + ' [' + minutes + ']',
    'Action | ' + pending + ' [' + actions + ']',
    'Open | ' + question + ' [' + open + ']',
  ];
  if (files.length === 3) {
    const [slot, agenda] = line('Confirmed replacement ');
    lines.unshift(
      notes[files.indexOf(agenda)].data.split('\n')[0] + ' | ' + slot + ' [' + agenda + ']',
    );
  } else {
    lines.push('Missing | Meeting time');
  }
  return { content: lines.join('\n'), reply: owner + ' owes the ' + task + ' by ' + due + '.' };
}

export function decide(
  prompt: string,
  tools: Request['tools'],
  results: Result[],
  unselected = false,
): Call[] | string {
  const quoted = prompt.match(/for (\d+) notebooks/);
  const files = [...new Set(prompt.match(/\b\w+\.txt\b/g))];
  const outputs = files.splice(quoted ? -2 : -1);
  assert.ok(files.length >= 2 && files.every((name) => /^[a-z]+\.txt$/.test(name)));
  const writes = results.filter((r) => r.name === 'write_file');
  if (writes.some((w) => /re-read/i.test(w.content)))
    return 'The source changed. Please re-read the files before saving.';
  assert.ok(writes.every((w) => /Wrote \d+ chars to /.test(w.content)));
  const visible = new Map(tools?.map((t) => [t.function.name, t.function.parameters.properties]));
  const need = (name: string) => !visible.has(name);
  if (!writes.length && !results.length) {
    const missing = ['read_file', ...(quoted ? ['calculate'] : []), 'write_file'].filter(need);
    if (missing.length && visible.has('describe_tool')) {
      return missing.map((name) => ({ name: 'describe_tool', args: { name } }));
    }
  }

  const last = results.map((r) => r.name).lastIndexOf('write_file');
  const finished = writes.length === outputs.length;
  const batch = unselected ? results : finished ? results.slice(0, last) : results.slice(last + 1);
  const reads = batch.filter((r) => r.name === 'read_file').slice(-files.length);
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
  if (unselected) {
    const notes = reads.map((r) => ({ data: r.content.replace(/^ *\d+\| /gm, '') }));
    const save = (content: string): Call[] => [
      { name: 'write_file', args: { file_path: outputs[writes.length], content } },
    ];
    if (quoted) {
      const offers = files.map((file, i) => offer(file, notes[i].data, Number(quoted[1])));
      return compare(offers, finished, writes.length, save);
    }
    const result = brief(files, notes);
    return finished ? result.reply : save(result.content);
  }
  const sources = reads.map(selection);
  const write = (content: string, evidence: Evidence[]): Call[] => {
    assert.ok(visible.get('write_file')?.source_refs, 'No checked write schema');
    return [
      {
        name: 'write_file',
        args: {
          file_path: outputs[writes.length],
          content,
          source_refs: evidence.map((item) => item.sourceRef),
        },
      },
    ];
  };
  if (!quoted) {
    const result = brief(files, sources);
    return finished ? result.reply : write(result.content, sources);
  }
  const quantity = Number(quoted[1]);
  const offers = files.map((file, i) => offer(file, sources[i].data, quantity));
  const totals = batch
    .filter((r) => r.name === 'calculate')
    .slice(-offers.length)
    .map(selection);
  if (!totals.length && !finished) {
    assert.ok(visible.get('calculate')?.source_refs, 'No checked calculation schema');
    return offers.map(({ expression }, i) => ({
      name: 'calculate',
      args: { expression, source_refs: [sources[i].sourceRef] },
    }));
  }
  assert.equal(totals.length, offers.length);
  const calculated = offers.map((item, i) => ({ ...item, total: Number(totals[i].data) }));
  return compare(calculated, finished, writes.length, (content) => write(content, totals));
}

function compare(
  offers: ReturnType<typeof offer>[],
  finished: boolean,
  written: number,
  save: (content: string) => Call[],
) {
  const ranked = offers.sort((a, b) => a.total - b.total);
  assert.ok(ranked.every((r) => Number.isSafeInteger(r.total)));
  const [best, other] = ranked;
  if (finished)
    return best.vendor + ' saves ' + amount(other.total - best.total) + '. Draft unsent.';
  if (written)
    return save(
      'Hi ' +
        best.contact +
        ', can you confirm ' +
        best.quantity +
        ' notebooks delivered for ' +
        amount(best.total) +
        ' under ' +
        best.id +
        '?',
    );
  return save(
    ranked.map((row) => [row.vendor, amount(row.total), row.file].join(' | ')).join('\n'),
  );
}
