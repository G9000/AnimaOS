// `anima doctor`: a small place to check on Anima from a terminal. Everything shown is a sample.
(() => {
  const q = (s) => document.querySelector(s);
  const canvas = q('#term'),
    t = phTerminal(canvas),
    still = matchMedia('(prefers-reduced-motion: reduce)');
  const pages = [
    ['health', 'Health'],
    ['usage', 'Usage'],
    ['available', 'Available'],
    ['activity', 'Activity'],
  ];

  // Sample usage: tokens for each of the last 30 days, in thousands. Today is last.
  const days = [
    96, 142, 188, 61, 44, 171, 205, 160, 233, 149, 52, 38, 176, 214, 190, 251,
    168, 71, 40, 183, 226, 240, 197, 262, 88, 57, 204, 238, 271, 126,
  ];
  const hours = [
    0, 0, 0, 0, 0, 0, 0, 14, 22, 31, 18, 27, 14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0,
  ];
  const models = [
    ['ChatGPT plan', 0.46, 'In your plan'],
    ['Claude Sonnet', 0.31, null],
    ['Gemma 3 12B', 0.23, 'Free'],
  ];
  const purposes = [
    ['Chats', 0.58],
    ['Automations', 0.21],
    ['Helpers', 0.14],
    ['Telegram', 0.07],
  ];
  const limit = 20;
  const add = (list) => list.reduce((a, b) => a + b, 0);
  const cost = (thousands) => (thousands / 1000) * models[1][1] * 4.6;
  const money = (n) => '$' + n.toFixed(2);
  const count = (thousands) =>
    thousands >= 1000
      ? (thousands / 1000).toFixed(1) + 'M'
      : Math.round(thousands) + 'k';
  const periods = [
    ['Today', hours, ['12 am', '12 pm', '11 pm']],
    ['7 days', days.slice(-7), ['Sat 12', 'Tue 15', 'Today']],
    ['30 days', days, ['19 Nov', '4 Dec', 'Today']],
  ];

  const stock = [
    [
      'Models',
      [
        ['ok', 'Gemma 3 12B', 'On this computer'],
        ['ok', 'ChatGPT plan', 'Signed in'],
        ['ok', 'Claude Sonnet', 'Key saved'],
        ['off', 'Gemini', 'Not set up'],
      ],
      't sends each one a tiny question.',
    ],
    [
      'Connections',
      [
        ['ok', 'Email', 'Connected'],
        ['ok', 'Google Drive', 'Connected'],
        ['ok', 'Telegram', 'Connected'],
        ['off', 'Calendar', 'Not set up'],
        ['off', 'Discord', 'Not set up'],
      ],
      'Add one in the app, under Connections.',
    ],
    [
      'Tools',
      [
        ['ok', 'Files', '9 tools'],
        ['ok', 'Commands', '4 tools'],
        ['ok', 'Memory', '6 tools'],
        ['ok', 'Web search', '3 tools'],
        ['off', 'Browser', 'Not set up'],
      ],
      'Permissions still decide what I may do.',
    ],
    [
      'Skills',
      [
        ['ok', 'Compare quotes', 'Used 12 times'],
        ['ok', 'Weekly summary', 'Used 5 times'],
        ['ok', 'Tidy downloads', 'Never used'],
      ],
      'Teach me one in chat with /learn.',
    ],
    [
      'Limits',
      [
        ['ok', 'Jobs at once', '4'],
        ['ok', 'Waiting per agent', '20'],
        ['ok', 'Largest upload', '20 MB'],
        ['ok', 'This month', money(limit)],
      ],
      'Change these in the app, under System.',
    ],
  ];
  const agents = [
    ['work', 'Anima', 'Working', 'Comparing printer quotes'],
    ['ok', 'Scout', 'Ready', 'Last worked 20 minutes ago'],
    ['ok', 'Studio', 'Ready', 'Last worked yesterday'],
  ];
  const story = [
    ['', 'Scout started looking for paper prices.'],
    ['warn', 'Telegram went quiet. Connected again.'],
    ['', 'Friday print report started.'],
    ['warn', 'lumen.example did not answer. Trying again.'],
    ['', 'Friday print report finished.'],
    ['', 'Scout finished looking for paper prices.'],
    ['', 'Anima read Lumen.pdf and Paperfold.pdf.'],
    ['', 'Studio sent the email you said yes to.'],
    ['', 'Anima is comparing delivery costs.'],
    ['', 'Memory saved one new thing.'],
    ['', 'Anima looked up paper weights online.'],
  ];

  const steps = [
    ['open', 'Open it', 'One command. It is part of the Anima program.'],
    ['health', 'All well', 'One look tells you Anima is fine.'],
    [
      'trouble',
      'Something is wrong',
      'It says so first, and is already on the line that matters.',
    ],
    [
      'fix',
      'Fix it',
      'What happened, and at most two things to do. Pause can be undone.',
    ],
    [
      'usage',
      'Usage',
      'What it cost and what used it. Press t for the period.',
    ],
    [
      'available',
      'What is available',
      'What Anima can use, and what is not set up. Press t to test the models.',
    ],
    [
      'activity',
      'Happening now',
      'Each agent, then the log. Press e for problems only.',
    ],
    ['off', 'Not running', 'The orb has come apart. Enter starts Anima.'],
  ];

  let view = 'open',
    chosen = 0,
    period = 2,
    trouble = false,
    paused = false,
    onlyProblems = false,
    held = false,
    reading = false,
    tested = 0,
    starting = 0,
    lines = 8,
    note = '',
    time = 6,
    spots = [];
  let small = false;

  const page = () => (['trouble', 'fix'].includes(view) ? 'health' : view);
  const spot = (x, y, w, h, act) => spots.push([x, y, w, h, act]);
  const mark = {
    ok: ['✓', 'ok'],
    warn: ['!', 'warn'],
    bad: ['!', 'bad'],
    off: ['·', 'muted'],
    work: ['■', 'pink'],
  };
  const sign = (x, y, kind) =>
    t.put(x, y, mark[kind][0], mark[kind][1], { bold: true });

  // The chosen row: a thin pink frame with dots that flow to the arrow.
  function choice(x, y, w, h) {
    t.frame(x, y, w, h, 'pink');
    t.put(x + w - 3, y + (h >> 1), '→', 'ink', { bold: true });
  }
  function stream(x, y, w, h) {
    // Leave a little air after the words.
    const to = x + w - 4,
      from = Math.max(to - 16, t.end(x + 1, y + 1, w - 5, h - 2) + 2);
    if (to > from) t.flow(from, y + 1, to - from, h - 2, time);
  }
  function top(W) {
    const off = view === 'off';
    const word = off ? 'Not running' : trouble ? 'Needs you' : 'Running';
    t.put(3, 1, '■', off ? 'muted' : 'pink');
    let x = t.put(5, 1, 'anima', 'ink', { bold: true });
    t.put(x + 2, 1, word, off || trouble ? 'warn' : 'ok');
    t.right(W - 3, 1, 'Studio  1.4.0', 'muted');
    x = 3;
    for (let i = 1; i < W - 1; i++) t.put(i, 4, '─', 'line');
    pages.forEach(([id, name], i) => {
      const on = page() === id;
      const end = t.put(x + 2, 3, name, on ? 'ink' : 'muted', { bold: on });
      t.put(x, 3, String(i + 1), on ? 'pink' : 'muted');
      if (on) for (let k = x; k < end; k++) t.put(k, 4, '━', 'pink');
      if (!off) spot(x, 2, end - x, 3, () => go(id));
      x = end + 4;
    });
  }
  function keys(R, list) {
    let x = 3;
    for (const [key, does, act] of list) {
      const from = x;
      x = t.put(x, R - 2, key, 'petal', { bold: true });
      x = t.put(x + 1, R - 2, does, 'muted');
      if (act) spot(from, R - 3, x - from, 3, act);
      x += 3;
    }
  }
  const common = () => [
    ['o', 'open the app', openApp],
    ['q', 'close', () => go('open')],
  ];

  function healthRows() {
    const month = cost(add(days.slice(-18)));
    return [
      ['ok', 'Anima', 'Running for 3 days', 'activity'],
      ['ok', 'Model', 'Gemma 3 12B is set up', 'available'],
      ['ok', 'Memory', '1,284 things, easy to find', null],
      ['ok', 'Saving', 'Everything is saved', null],
      trouble
        ? ['warn', 'Automations', '1 keeps failing', 'fix']
        : [
            'ok',
            'Automations',
            paused ? '3 on, 1 paused' : '4 on, all fine',
            null,
          ],
      ['ok', 'Connections', '3 connected', 'available'],
      ['ok', 'This month', `${money(month)} of ${money(limit)}`, 'usage'],
    ];
  }
  function health(W, R) {
    const list = healthRows(),
      w = small ? W - 6 : 55,
      y = small ? 8 : 11;
    t.put(
      3,
      small ? 6 : 7,
      trouble ? 'One thing needs you.' : 'I’m well.',
      'ink',
      {
        bold: true,
      },
    );
    const under = note
      ? note
      : trouble
        ? 'The rest is fine.'
        : 'Nothing needs you right now.';
    if (small) t.right(W - 3, 6, under, note ? 'ok' : 'muted');
    else t.put(3, 8, under, note ? 'ok' : 'muted');
    choice(3, y - 1 + chosen * 2, w, 3);
    list.forEach(([kind, name, detail, to], i) => {
      const on = i === chosen;
      sign(6, y + i * 2, kind);
      t.put(9, y + i * 2, name, on ? 'ink' : 'sub', { bold: on });
      t.put(
        24,
        y + i * 2,
        detail,
        kind === 'warn' ? 'warn' : on ? 'sub' : 'muted',
      );
      spot(3, y + i * 2, w, 1, () => {
        chosen = i;
        if (to) enter();
      });
    });
    stream(3, y - 1 + chosen * 2, w, 3);
    if (!small)
      portrait(1, [
        [trouble ? 'warn' : 'ink', trouble ? '1 needs you' : 'Nothing waiting'],
        ['ink', '1 job running'],
        ['muted', 'Up to date'],
      ]);
    keys(R, [
      ['←→', 'page'],
      ['↑↓', 'choose'],
      ['enter', 'look closer', enter],
      ...(note ? [['u', 'undo', undo]] : []),
      ...common(),
    ]);
  }
  // The window with the orb, and the small card in front of it.
  function portrait(gather, card) {
    const [x, y, w, h] = [63, 7, 32, 17];
    t.frame(x, y, w, h, gather ? 'pink' : 'muted', true);
    t.put(x + 2, y + 1, '■', gather ? 'pink' : 'muted');
    t.put(x + 4, y + 1, gather ? 'ANIMA' : 'ASLEEP', gather ? 'rose' : 'muted');
    if (card) {
      t.blank(74, 19, 24, 7);
      t.frame(74, 19, 24, 7);
      card.forEach(([color, text], i) => t.put(77, 21 + i, text, color));
    }
    t.orb(x + 1, y + 1, w - 2, h - 2, time, gather);
  }

  function fix(W, R) {
    const w = small ? W - 6 : 55,
      y = small ? 6 : 8;
    t.put(3, y, 'Friday print report keeps failing', 'ink', { bold: true });
    t.put(
      3,
      y + 2,
      'It failed 3 times in a row, last at 7:00 this morning.',
      'sub',
    );
    t.put(3, y + 3, 'lumen.example did not answer.', 'sub');
    answers(3, y + 6, w, [
      ['Pause it', 'I stop trying until you turn it back on.', pause],
      [
        'Open it in the app',
        'Change the time, the steps or the website.',
        openApp,
      ],
    ]);
    if (!small)
      portrait(1, [
        ['warn', 'Failed 3 times'],
        ['ink', 'Worked 11 times'],
        ['muted', 'Next: Friday 7:00'],
      ]);
    keys(R, [
      ['↑↓', 'choose'],
      ['enter', 'do it', enter],
      ['esc', 'back', () => go('trouble')],
      ['q', 'close', () => go('open')],
    ]);
  }
  function answers(x, y, w, list) {
    choice(x, y + chosen * 4, w, 4);
    list.forEach(([title, detail, act], i) => {
      t.put(x + 3, y + 1 + i * 4, title, i === chosen ? 'ink' : 'sub', {
        bold: true,
      });
      t.put(x + 3, y + 2 + i * 4, detail, 'muted', { max: w - 9 });
      spot(x, y + i * 4, w, 4, () => {
        chosen = i;
        act();
      });
    });
    stream(x, y + chosen * 4, w, 4);
  }

  function usage(W, R) {
    const month = cost(add(days.slice(-18))),
      y = small ? 6 : 7;
    let x = t.put(3, y, money(month), 'ink', { bold: true });
    t.put(x + 1, y, `this month, of your ${money(limit)} limit`, 'muted');
    x = W - 3;
    [...periods].reverse().forEach(([name], i) => {
      const at = 2 - i,
        from = x - name.length;
      t.put(from, y, name, at === period ? 'rose' : 'muted', {
        bold: at === period,
      });
      spot(from, y - 1, name.length, 3, () => {
        period = at;
        paint();
      });
      x = from - 3;
    });
    const bar = W - 6,
      full = Math.max(1, Math.round((month / limit) * bar));
    for (let i = 0; i < bar; i++)
      t.put(3 + i, y + 1, i < full ? '━' : '─', i < full ? 'pink' : 'line');

    const [, list, labels] = periods[period],
      top = y + 4,
      tall = small ? 4 : 7,
      room = Math.floor(bar / list.length),
      peak = Math.max(...list),
      wide = list.length * room;
    t.put(3, top - 1, 'Tokens', 'sub', { bold: true });
    t.put(10, top - 1, 'the words I read and wrote', 'muted');
    list.forEach((value, i) => {
      const high = (value / peak) * tall * 4,
        gap = room > 3 ? 1 : 0;
      t.dots(
        3 + i * room,
        top,
        room - gap,
        tall,
        (dx, dy) => {
          if (dx >= (room - gap) * 2 - (gap ? 0 : 2)) return 0;
          const up = tall * 4 - dy;
          return up <= high ? 0.38 + 0.5 * (up / (tall * 4)) : 0;
        },
        // The newest bar is the lighter one.
        () => (i === (period ? list.length - 1 : 12) ? 'petal' : 'pink'),
      );
    });
    t.put(3, top + tall, labels[0], 'muted');
    t.put(3 + (wide >> 1) - 3, top + tall, labels[1], 'muted');
    t.right(3 + wide, top + tall, labels[2], 'muted');

    const total = add(list),
      row = top + tall + 2,
      half = W >> 1;
    t.put(3, row, 'By model', 'ink', { bold: true });
    t.put(half + 2, row, 'By what it was for', 'ink', { bold: true });
    models.forEach(([name, share, price], i) => {
      t.put(3, row + 1 + i, name, 'sub');
      t.right(half - 17, row + 1 + i, count(total * share), 'ink');
      t.right(
        half - 3,
        row + 1 + i,
        price ?? money(cost(total)),
        price ? 'muted' : 'ink',
      );
    });
    purposes.forEach(([name, share], i) => {
      t.put(half + 2, row + 1 + i, name, 'sub');
      t.right(W - 3, row + 1 + i, count(total * share), 'ink');
    });
    if (!small)
      t.put(
        3,
        row + 5,
        '64% of what I read was reused, which costs less.',
        'muted',
      );
    keys(R, [
      ['←→', 'page'],
      ['t', periods[(period + 1) % 3][0].toLowerCase(), nextPeriod],
      ...common(),
    ]);
  }

  function available(W, R) {
    const y = small ? 9 : 11,
      left = small ? 23 : 31,
      x = left + 6,
      w = W - x - 3,
      top = small ? 6 : 7,
      [name, list, hint] = stock[chosen];
    t.put(3, small ? 6 : 7, 'What I can use', 'ink', { bold: true });
    if (!small) t.put(3, 8, 'And what is not set up yet.', 'muted');
    choice(3, y - 1 + chosen * 2, left, 3);
    stock.forEach(([title, items], i) => {
      const ready = items.filter(([kind]) => kind === 'ok').length;
      t.put(6, y + i * 2, title, i === chosen ? 'ink' : 'sub', {
        bold: i === chosen,
      });
      if (title !== 'Limits' && i !== chosen)
        t.right(left - 1, y + i * 2, String(ready), 'muted');
      spot(3, y + i * 2, left, 1, () => {
        chosen = i;
        paint();
      });
    });
    stream(3, y - 1 + chosen * 2, left, 3);
    t.frame(x, top, w, small ? 15 : 18, 'pink', true);
    t.put(x + 3, top + 2, '■', 'pink');
    t.put(x + 5, top + 2, name.toUpperCase(), 'rose');
    list.forEach(([kind, title, detail], i) => {
      const line = top + 4 + i * 2,
        test = name === 'Models' && kind === 'ok' && tested > i;
      if (name !== 'Limits') sign(x + 3, line, kind);
      t.put(
        x + (name === 'Limits' ? 3 : 6),
        line,
        title,
        kind === 'off' ? 'muted' : 'ink',
      );
      t.right(
        x + w - 3,
        line,
        test ? `Answered in ${[0.4, 1.1, 0.9][i]}s` : detail,
        test ? 'ok' : kind === 'off' ? 'muted' : 'sub',
      );
    });
    t.put(x + 3, top + (small ? 13 : 15), hint, 'muted', { max: w - 6 });
    keys(R, [
      ['←→', 'page'],
      ['↑↓', 'choose'],
      ...(name === 'Models' ? [['t', 'test', test]] : []),
      ...common(),
    ]);
  }

  function activity(W, R) {
    const y = small ? 6 : 7;
    t.put(3, y, 'Now', 'ink', { bold: true });
    agents.forEach(([kind, name, state, detail], i) => {
      const line = y + 2 + i;
      sign(4, line, kind);
      t.put(7, line, name, 'ink');
      t.put(
        17,
        line,
        state,
        kind === 'warn' ? 'warn' : kind === 'work' ? 'rose' : 'ok',
      );
      t.put(33, line, detail, 'muted', { max: W - 44 });
      if (kind === 'work') {
        const s = 42 + Math.floor(time - 6);
        t.right(
          W - 3,
          line,
          `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`,
          'sub',
        );
      }
    });
    const from = y + 7,
      tall = R - 4 - from;
    t.put(3, from - 1, 'Log', 'ink', { bold: true });
    t.put(
      8,
      from - 1,
      onlyProblems ? 'problems only' : held ? 'held still' : 'live',
      held ? 'warn' : 'muted',
    );
    const all = Array.from({ length: lines }, (_, i) => [
        i,
        ...story[i % story.length],
      ]),
      // With trouble on, the report is the one that failed.
      failed = (text) => trouble && text.startsWith('Friday print report fin'),
      shown = all
        .map(([n, kind, text]) =>
          failed(text)
            ? [n, 'bad', 'Friday print report failed.']
            : [n, kind, text],
        )
        .filter(([, kind]) => !onlyProblems || kind)
        .slice(-tall);
    shown.forEach(([n, kind, text], i) => {
      const minute = 2 + n * 3;
      t.put(
        3,
        from + 1 + i,
        `${7 + Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}`.padStart(
          5,
        ),
        'muted',
      );
      if (kind) sign(10, from + 1 + i, kind);
      t.put(12, from + 1 + i, text, kind || 'sub', { max: W - 15 });
    });
    keys(R, [
      ['←→', 'page'],
      ['e', onlyProblems ? 'everything' : 'problems only', problems],
      ['space', held ? 'go on' : 'hold still', hold],
      ...common(),
    ]);
  }

  function off(W, R) {
    const w = small ? W - 6 : 55,
      y = small ? 6 : 8,
      busy = starting > 0;
    t.put(3, y, busy ? 'Waking up…' : 'I’m not running.', 'ink', {
      bold: true,
    });
    t.put(3, y + 2, 'Your chats and files are safe on this computer.', 'sub');
    if (!busy)
      answers(3, y + 5, w, [
        ['Start Anima', 'It takes a few seconds.', start],
        [
          'See what happened',
          'Read the end of the last log.',
          () => ((reading = !reading), paint()),
        ],
      ]);
    if (reading && !busy) {
      const x = small ? 3 : 61,
        at = small ? y + 13 : 7,
        wide = small ? W - 6 : 36;
      if (!small) t.frame(x, at, wide, 11, 'line');
      const last = [
        ['muted', '11:42 pm'],
        ['sub', 'You asked Anima to stop.'],
        ['sub', 'Waited for 1 job to finish.'],
        ['ok', 'Everything was saved.'],
      ];
      if (small)
        t.put(x, at, 'Stopped at 11:42 pm. Everything was saved.', 'ok');
      else
        last.forEach(([color, text], i) =>
          t.put(x + 3, at + 2 + i * 2, text, color),
        );
    } else if (!small) portrait(busy ? Math.min(1, starting) : 0, null);
    keys(R, [
      ['↑↓', 'choose'],
      ['enter', 'do it', enter],
      ['q', 'close', () => go('open')],
    ]);
  }
  function shell() {
    t.put(3, 2, '~/Studio', 'muted');
    let x = t.put(3, 3, '$', 'pink');
    x = t.put(x + 1, 3, 'anima doctor', 'ink');
    if (still.matches || Math.floor(time * 1.6) % 2 === 0)
      t.put(x, 3, '▌', 'rose');
    t.put(3, 6, 'Press Enter', 'muted');
    spot(0, 0, 100, 30, () => go('health'));
  }

  function paint() {
    const [W, R] = small ? [80, 24] : [100, 30];
    t.clear();
    spots = [];
    if (view === 'open') shell();
    else {
      top(W);
      ({ health, trouble: health, fix, usage, available, activity, off })[view](
        W,
        R,
      );
    }
    t.draw();
    const words = t.text();
    if (q('#screen').textContent !== words) q('#screen').textContent = words;
  }
  function fit() {
    const box = q('#stage').getBoundingClientRect();
    const [W, R] = small ? [80, 24] : [100, 30];
    t.size(W, R, box.width - 16, box.height - 16);
    // Centered on a whole pixel, so thin lines stay thin.
    const middle = (room, own) => Math.max(0, Math.floor((room - own) / 2));
    canvas.style.margin = `${middle(box.height, parseFloat(canvas.style.height))}px 0 0 ${middle(box.width, parseFloat(canvas.style.width))}px`;
    paint();
  }
  function go(id, record = true) {
    if (!steps.some(([s]) => s === id)) return;
    if (id === 'trouble') [trouble, paused, note] = [true, false, ''];
    else if (id === 'fix') trouble = true;
    else if (view === 'open') trouble = false;
    if (id === 'health' && trouble) id = 'trouble';
    view = id;
    chosen = id === 'trouble' ? 4 : 0;
    [starting, tested, reading] = [0, 0, false];
    if (id !== 'health') note = '';
    const at = steps.findIndex(([s]) => s === id);
    q('#step').value = String(at);
    q('#about').textContent = steps[at][2];
    q('#back').disabled = at === 0;
    q('#next').textContent = at === steps.length - 1 ? 'Start over' : 'Next';
    if (record)
      try {
        history.replaceState(null, '', '#' + id);
      } catch {
        /* Some viewers block changes to the address. */
      }
    paint();
  }
  // The bar shows each screen as drawn, whatever was pressed before it.
  function jump(at) {
    [trouble, paused, note] = [false, false, ''];
    go(steps[at][0]);
  }
  function say(text) {
    q('#about').textContent = text;
  }
  const openApp = () => say('In the real thing, Anima opens in your browser.');
  function pause() {
    [trouble, paused] = [false, true];
    note = 'Paused Friday print report.';
    go('health');
  }
  function undo() {
    if (!note) return;
    go('trouble');
    say('Undone. The report is on again.');
  }
  const nextPeriod = () => ((period = (period + 1) % 3), paint());
  const problems = () => ((onlyProblems = !onlyProblems), paint());
  const hold = () => ((held = !held), paint());
  let waiting = 0;
  function test() {
    clearInterval(waiting);
    tested = 0;
    waiting = setInterval(() => {
      if (view !== 'available' || ++tested >= 3) clearInterval(waiting);
      paint();
    }, 500);
  }
  function start() {
    if (starting) return;
    starting = 0.05;
    if (still.matches) setTimeout(() => view === 'off' && go('health'), 900);
    paint();
  }
  function enter() {
    if (view === 'open') return go('health');
    if (page() === 'health' && view !== 'fix') {
      const to = healthRows()[chosen][3];
      if (!to) return say('Nothing more to see here. It is fine.');
      const name = healthRows()[chosen][1];
      go(to);
      if (name === 'Connections') chosen = 1;
      return paint();
    }
    if (view === 'fix') return chosen ? openApp() : pause();
    if (view === 'off') {
      if (starting) return;
      if (!chosen) return start();
      reading = !reading;
      paint();
    }
  }
  function move(by) {
    const many =
      view === 'fix' || view === 'off'
        ? 2
        : view === 'available'
          ? stock.length
          : page() === 'health'
            ? 7
            : 0;
    if (!many) return;
    chosen = (chosen + by + many) % many;
    paint();
  }
  function turn(by) {
    const at = pages.findIndex(([id]) => id === page());
    if (at >= 0) go(pages[(at + by + pages.length) % pages.length][0]);
  }

  document.addEventListener('keydown', (event) => {
    if (event.target.closest('button,select')) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const running = !['open', 'off'].includes(view);
    const act = {
      Enter: enter,
      ArrowUp: () => move(-1),
      ArrowDown: () => move(1),
      ArrowLeft: () => turn(-1),
      ArrowRight: () => turn(1),
      Escape: () => view === 'fix' && go('trouble'),
      q: () => go('open'),
      o: () => running && openApp(),
      u: undo,
      t: () =>
        view === 'usage'
          ? nextPeriod()
          : view === 'available' && !chosen && test(),
      e: () => view === 'activity' && problems(),
      ' ': () => view === 'activity' && hold(),
    }[event.key];
    if (act) act();
    else if (running && /^[1-4]$/.test(event.key)) go(pages[event.key - 1][0]);
    else return;
    event.preventDefault();
  });
  const under = (event) => {
    const [x, y] = t.cell(event);
    return spots.findLast(
      ([a, b, w, h]) => x >= a && y >= b && x < a + w && y < b + h,
    );
  };
  canvas.addEventListener('click', (event) => under(event)?.[4]());
  canvas.addEventListener('pointermove', (event) => {
    canvas.style.cursor = under(event) ? 'pointer' : 'default';
  });

  steps.forEach(([, title], i) =>
    q('#step').append(new Option(i + 1 + '. ' + title, String(i))),
  );
  q('#step').onchange = () => jump(Number(q('#step').value));
  const here = () => steps.findIndex(([id]) => id === view);
  q('#back').onclick = () => jump(Math.max(0, here() - 1));
  q('#next').onclick = () => jump((here() + 1) % steps.length);
  q('#small').onclick = () => {
    small = document.body.classList.toggle('small');
    q('#small').setAttribute('aria-pressed', String(small));
    fit();
  };
  addEventListener('hashchange', () => go(location.hash.slice(1), false));
  new ResizeObserver(fit).observe(q('#stage'));

  // Twelve pictures a second is plenty for a terminal.
  let last = 0,
    said = 0;
  function tick(now) {
    requestAnimationFrame(tick);
    if (document.hidden || still.matches || now - last < 83) return;
    const passed = Math.min(0.2, (now - last) / 1000);
    last = now;
    time += passed;
    if (view === 'activity' && !held && time - said > 2.4) {
      said = time;
      lines++;
    }
    if (starting && (starting += passed / 2.2) > 1.15) return go('health');
    paint();
  }
  // Letters are measured by the font, so wait for it.
  Promise.all(
    [420, 650].map((weight) =>
      document.fonts.load(`${weight} 16px 'Geist Mono'`),
    ),
  ).finally(() => {
    go(location.hash.slice(1) || 'open', false);
    fit();
    requestAnimationFrame(tick);
  });
})();
