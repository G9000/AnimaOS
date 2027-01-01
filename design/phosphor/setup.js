// Setup, one question at a time. Words, windows and pictures are the tables near the top and middle.
// setup.html#where opens on a question; ?at=9 holds the clock still for pictures.
(() => {
  const $ = (s) => document.querySelector(s),
    $$ = (s) => [...document.querySelectorAll(s)];
  const app = $('#app'),
    cv = $('#dots'),
    gl = cv.getContext('webgl', { alpha: false });
  const still = matchMedia('(prefers-reduced-motion:reduce)').matches,
    args = new URLSearchParams(location.search),
    hold = +args.get('at') || 0;
  // Pictures come from the saved copies, so the page also works straight from a folder.
  const asset = (path) => phosphorFiles[path] || path;
  const mk = (k, s) => {
    const o = gl.createShader(k);
    gl.shaderSource(o, s);
    gl.compileShader(o);
    if (!gl.getShaderParameter(o, gl.COMPILE_STATUS))
      console.error(gl.getShaderInfoLog(o));
    return o;
  };
  const pr = gl.createProgram();
  gl.attachShader(
    pr,
    mk(
      gl.VERTEX_SHADER,
      'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}',
    ),
  );
  gl.attachShader(pr, mk(gl.FRAGMENT_SHADER, phSetupDots));
  gl.linkProgram(pr);
  gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const loc = gl.getAttribLocation(pr, 'a');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = {},
    set = (n, ...v) =>
      gl['uniform' + v.length + 'f'](
        (u[n] ??= gl.getUniformLocation(pr, n)),
        ...v,
      );
  let ready = false;
  const img = new Image();
  img.onload = () => {
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
    for (const [k, v] of [
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
    ])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    ready = true;
    if (still) draw(performance.now());
  };
  img.src = asset('artwork/eyes.webp');
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)),
    ease = (x) => 1 - (1 - clamp(x)) ** 3,
    span = (t, a, b) => clamp((t - a) / (b - a));
  // Windows are [left, top, width, height], measured from the middle of the picture.
  const EYES = [503, 356, 578],
    EYE = [645, 325, 236],
    NEAR = [639, 321, 158],
    HAIR = [790, 430, 250];
  // The eyes, with an exchange under them.
  const TALK = {
    A: [-0.43, -0.36, 0.74, 0.3],
    mapA: EYES,
    seen: 1,
    B: [0.13, 0, 0.18, 0.2],
    mapB: NEAR,
    clip: 0,
    C: [-0.43, 0],
    size: 1,
  };
  const looks = {
    eyes: {
      A: [-0.36, -0.12, 0.62, 0.242],
      mapA: EYES,
      seen: 1,
      B: [0.19, -0.32, 0.217, 0.245],
      mapB: NEAR,
      clip: 0,
      size: 1,
    },
    home: {
      A: [-0.41, -0.28, 0.42, 0.58],
      B: [0.05, -0.37, 0.37, 0.13],
      mapB: HAIR,
      size: 0.45,
    },
    peek: {
      A: [-0.41, -0.28, 0.42, 0.58],
      B: [0.05, -0.37, 0.37, 0.13],
      mapB: HAIR,
      size: 0.44,
      sway: 0.09,
      open: 1,
    },
    work: {
      A: [-0.43, -0.32, 0.56, 0.56],
      B: [0.04, -0.41, 0.2, 0.225],
      mapB: NEAR,
      C: [0.05, 0.02],
      size: 0.64,
    },
    look: {
      A: [-0.43, -0.32, 0.56, 0.56],
      mapA: EYE,
      seen: 1,
      B: [0.05, -0.37, 0.37, 0.13],
      mapB: HAIR,
      C: [0.05, 0.02],
      size: 0.5,
    },
    free: {
      A: [-0.43, -0.37, 0.8, 0.66],
      B: [0.27, -0.43, 0.17, 0.19],
      mapB: NEAR,
      C: [0.05, 0.08],
      size: 0.86,
      wide: 1.3,
    },
    never: {
      A: [-0.43, -0.37, 0.8, 0.66],
      B: [0.27, -0.43, 0.17, 0.19],
      mapB: NEAR,
      C: [0.05, 0.08],
      size: 1,
      wide: 1.1,
      clip: 0,
      sway: 0.03,
      more: 0.35,
      open: 1,
    },
    // Thinking here: the orb and the eye share one window.
    here: {
      A: [-0.43, -0.34, 0.66, 0.5],
      B: [0.13, -0.42, 0.21, 0.235],
      mapB: NEAR,
      C: [0.06, 0.05],
      size: 0.72,
      wide: 1.25,
    },
    // Thinking elsewhere: messages stream out to another window.
    away: {
      A: [-0.43, -0.08, 0.44, 0.46],
      B: [0.14, -0.4, 0.3, 0.3],
      mapB: EYE,
      C: [0.1, 0.06],
      size: 0.5,
      flow: 1,
    },
    // Nothing to think with yet, so the eye stays shut.
    apart: {
      A: [-0.43, -0.08, 0.44, 0.46],
      B: [0.14, -0.4, 0.3, 0.3],
      mapB: EYE,
      size: 0.4,
      squint: 0.94,
      open: 1,
    },
    empty: {
      A: [-0.43, -0.34, 0.66, 0.5],
      B: [0.13, -0.42, 0.21, 0.235],
      mapB: NEAR,
      size: 0.4,
      squint: 0.94,
      open: 1,
    },
    helper: TALK,
    playful: { ...TALK, wink: 1 },
    straight: { ...TALK, squint: 0.3 },
    mine: {
      A: [-0.4, -0.36, 0.5, 0.5],
      B: [0.02, -0.42, 0.24, 0.27],
      mapB: NEAR,
      C: [-0.1, 0.1],
      size: 0.6,
      more: 0.2,
    },
    tried: {
      A: [-0.4, -0.36, 0.5, 0.5],
      B: [0.02, -0.42, 0.24, 0.27],
      mapB: NEAR,
      C: [-0.12, 0.08],
      size: 0.7,
      more: 0.35,
    },
    grow: {
      A: [-0.43, -0.4, 0.78, 0.72],
      B: [0.24, -0.45, 0.18, 0.2],
      mapB: NEAR,
      C: [-0.08, 0.04],
      size: 0.95,
      wide: 1.12,
      clip: 0,
      more: 0.3,
      sway: 0.02,
      open: 1,
    },
    same: {
      A: [-0.43, -0.32, 0.5, 0.5],
      B: [0.02, -0.41, 0.2, 0.225],
      mapB: NEAR,
      C: [-0.08, 0.06],
      size: 0.5,
    },
  };
  const talk = (reply) => ({
    chat: 1,
    card: [
      ['You', 'This spreadsheet is a mess.'],
      ['Anima', reply],
    ],
  });
  const away = (who, cost) => ({
    tag: 'THIS COMPUTER',
    name: folder,
    near: `<code class="hot">◆ ${who.toUpperCase()}</code>`,
    card: [
      ['Your messages', 'Go to ' + who],
      ['Your files', 'Only ones I open'],
      ['Cost', cost],
    ],
  });
  // The words on the windows.
  const says = {
    eyes: (v) => ({
      cap: `<code>01</code><code class="hot">◆ ${v.hello || 'HELLO'}</code>`,
      near: '<code>02</code><code class="ink">4×</code>',
    }),
    home: () => ({
      tag: 'HOME FOLDER',
      name: folder,
      cap: 'Other folders stay closed until you add them.',
    }),
    peek: () => ({
      tag: 'ANOTHER FOLDER',
      name: 'You choose which',
      cap: 'I’ll look inside before I change anything.',
    }),
    work: () => ({
      tag: 'HOME FOLDER',
      name: folder,
      card: [
        ['On my own', 'Read and edit files', 'Look things up online'],
        ['I’ll ask before', 'Running commands', 'Anything risky'],
      ],
    }),
    look: () => ({
      card: [
        ['On my own', 'Read files', 'Look things up online'],
        ['Not at all', 'Change files', 'Run commands'],
      ],
    }),
    free: () => ({
      tag: 'HOME FOLDER, AND BEYOND',
      name: folder,
      card: [
        ['On my own', 'Edit files', 'Run programs', 'Use other agents'],
        ['I’ll ask before', 'Sensitive steps'],
      ],
    }),
    never: () => ({
      tag: 'ANYWHERE',
      name: 'This whole computer',
      card: [
        ['On my own', 'Almost everything, even', 'what can’t be undone'],
        ['I’ll ask before', 'Nothing'],
      ],
    }),
    here: () => ({
      tag: 'THIS COMPUTER',
      name: 'Qwen3 8B, in Ollama',
      card: [
        ['Your messages', 'Stay on this computer'],
        ['Your files', 'Stay here too'],
        ['Cost', 'Free'],
      ],
    }),
    away: () =>
      at === 'key' || (at === 'none' && pick)
        ? away($('#provider').value, 'You pay for what I use')
        : away('OpenAI', 'Part of your plan'),
    apart: () => ({
      tag: 'THIS COMPUTER',
      name: folder,
      near: '<code>NOT SIGNED IN YET</code>',
    }),
    empty: () => ({ tag: 'THIS COMPUTER', name: 'No model yet' }),
    helper: () =>
      talk(
        'Column F mixes dates and notes. Splitting it into two columns would fix most of this. Want me to do that?',
      ),
    playful: () =>
      talk(
        'Ooh, it really is. Column F is doing two jobs. Split it and most of this sorts itself out.',
      ),
    straight: () =>
      talk(
        'Yes. Column F has dates and notes in it. Split it. The rest is fine.',
      ),
    mine: () => ({
      tag: 'YOUR WORDS',
      name: 'I follow them',
      card: [['Stays the same', 'What I may do', 'What I remember']],
    }),
    tried: () => ({
      ...talk('In the app, a real reply in your own style appears here.'),
      tag: 'YOUR WORDS',
      name: 'Trying them on',
    }),
    grow: () => ({
      tag: 'ABOUT ME',
      name: 'I add to it',
      wide: 1,
      card: [
        [
          'After a while, maybe',
          '“Mondays need a soft start.”',
          '“Bad plans get a fish name.”',
        ],
        ['Always', 'You can see it, undo it', 'or clear it'],
      ],
    }),
    same: () => ({
      tag: 'ABOUT ME',
      name: 'Switched off',
      wide: 1,
      card: [
        ['Stays as it is', 'My character', 'How I talk'],
        ['I still learn', 'Facts you tell me', 'How you like things done'],
      ],
    }),
  };
  const plain = {
    A: [0, 0, 0.4, 0.4],
    B: [0.1, -0.1, 0.2, 0.2],
    C: null,
    mapA: EYES,
    mapB: NEAR,
    seen: 0,
    clip: 1,
    size: 0.6,
    wide: 1,
    sway: 0,
    more: 0,
    flow: 0,
    wink: 0,
  };
  const wins = { A: $('#main'), B: $('#near'), C: $('#card') },
    off = { A: [0, 0], B: [0, 0], C: [0, 0] };
  let folder = 'anima-workspace',
    P = null,
    shown = '',
    drag = null,
    homing = true,
    orb = null,
    at = '',
    start = performance.now(),
    hot = -1,
    pick = 0,
    squint = 0,
    turn = -1e9,
    blink = 5.2,
    mouse = [-1e4, -1e4],
    look = [0, 0],
    heat = [0.4, 0],
    last = 0;
  const screens = {},
    to = (v, x, k) =>
      Array.isArray(v)
        ? v.map((n, i) => to(n, x[i], k))
        : v + (x - v) * (still ? 1 : k);
  const box = (el, s) => {
    let x = 0,
      y = 0,
      e = el;
    while (e && e !== app) {
      x += e.offsetLeft;
      y += e.offsetTop;
      if (getComputedStyle(e).translate === '0px -50%') y -= e.offsetHeight / 2;
      e = e.offsetParent;
    }
    return [x / s, y / s, el.offsetWidth / s, el.offsetHeight / s];
  };
  const label = (id, v) => {
    const w = says[id](v),
      key = JSON.stringify(w);
    if (key === shown) return;
    shown = key;
    $('#main .tag').innerHTML = w.tag
      ? `<b>${w.tag}</b><span>${w.name}</span>`
      : '';
    $('#main .cap').innerHTML = w.cap || '';
    $('#near .cap').innerHTML = w.near || '';
    $('#card').classList.toggle('chat', !!w.chat);
    $('#card').classList.toggle('wide', !!w.wide);
    if (w.card)
      $('#card').innerHTML = w.card
        .map(
          ([h, ...l]) =>
            `<p>${h}</p>${l.map((x) => `<strong>${x}</strong>`).join('')}`,
        )
        .join('');
    $$('.win :is(.tag,.cap),#card>*').forEach((el) => {
      el.style.animation = 'none';
      el.offsetWidth;
      el.style.animation = '';
    });
  };
  function draw(now) {
    const W = app.clientWidth,
      H = app.clientHeight,
      dpr = devicePixelRatio || 1,
      s = Math.max(2, Math.round(2 * dpr) / dpr),
      w = Math.ceil(W / s),
      h = Math.ceil(H / s);
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
      cv.style.width = w * s + 'px';
      cv.style.height = h * s + 'px';
    }
    const t = hold || (still ? 9 : (now - start) / 1000),
      v = screens[at],
      names = v.looks || ['eyes'],
      id = names[pick] || names[0],
      goal = { ...plain, ...looks[id] };
    label(id, v);
    if (!P) P = { ...goal, C: goal.C || [0.05, 0.05], card: goal.C ? 1 : 0 };
    for (const k in plain) if (goal[k] !== null) P[k] = to(P[k], goal[k], 0.15);
    P.card = to(P.card, goal.C ? 1 : 0, 0.2);
    if (homing && !drag) {
      let far = 0;
      for (const k in off) {
        off[k] = to(off[k], [0, 0], 0.16);
        far += Math.abs(off[k][0]) + Math.abs(off[k][1]);
      }
      if (far < 1) homing = false;
    }
    // Place the windows. They never cover the question.
    const M = Math.min(H * 0.95, W * 0.52),
      mx = W * 0.725,
      my = H * 0.5,
      rise = ease(span(t, 0.8, 1.6)),
      pop = ease(span(t, 2.3, 2.9)),
      place = {};
    for (const k in wins) {
      const el = wins[k],
        g = P[k],
        card = k === 'C',
        ww = card ? el.offsetWidth : g[2] * M,
        hh = card ? el.offsetHeight : g[3] * M;
      const x0 = mx + g[0] * M,
        y0 = my + g[1] * M;
      if (!homing || drag)
        off[k] = [
          clamp(x0 + off[k][0], W * 0.49, Math.max(W * 0.49, W - ww - 10)) - x0,
          clamp(y0 + off[k][1], 10, Math.max(10, H - hh - 10)) - y0,
        ];
      let r = [x0 + off[k][0], y0 + off[k][1], ww, hh];
      if (k === 'A') r = [r[0], r[1] + (hh * (1 - rise)) / 2, ww, hh * rise];
      if (k === 'B')
        r = [
          r[0] - ww * 0.6 * (1 - pop),
          r[1] + hh * 0.6 * (1 - pop),
          ww * pop,
          hh * pop,
        ];
      r = r.map((n) => Math.round(n / s));
      place[k] = r;
      const on = k === 'A' ? rise : card ? P.card * pop : pop;
      Object.assign(el.style, {
        left: r[0] * s + 'px',
        top: r[1] * s + 'px',
        opacity: on < 0.03 ? 0 : card ? on : 1,
        visibility: on < 0.03 ? 'hidden' : 'visible',
      });
      if (!card)
        Object.assign(el.style, {
          width: r[2] * s + 'px',
          height: r[3] * s + 'px',
        });
    }
    wins.A.classList.toggle('open', !!goal.open);
    wins.A.classList.toggle('pale', id === 'eyes');
    wins.A.classList.toggle('wait', t < 1.7);
    wins.B.classList.toggle('wait', t < 3);
    // The orb floats after its window, so it sloshes when you drag.
    const S = (P.size * M) / s,
      A = place.A,
      free = 1 - P.clip,
      mid = [A[0] + A[2] / 2, A[1] + A[3] / 2],
      rest = [mx / s + (off.A[0] / s) * 0.3, my / s + (off.A[1] / s) * 0.3],
      sway = (P.sway * M) / s;
    const spot = [0, 1].map(
      (i) =>
        mid[i] +
        (rest[i] - mid[i]) * free +
        (i ? Math.sin(t * 1.7) : Math.sin(t * 0.9)) * sway +
        (i ? 0 : look[0] * S * 0.02),
    );
    orb = orb ? to(orb, spot, 0.13) : spot;
    let aim = [0, 0];
    if (app.classList.contains('choosing')) aim = [0, 0.9];
    else if (mouse[0] > -9e3)
      aim = [
        (mouse[0] / s - mid[0]) / (w * 0.45),
        (mouse[1] / s - mid[1]) / (h * 0.5),
      ].map((n) => clamp(n, -1, 1));
    look = to(look, aim, 0.1);
    heat = heat.map((n, i) =>
      to(n, i === pick ? (hot < 0 ? 0.45 : 1) : 0, 0.12),
    );
    squint = to(squint, v.squint || goal.squint || 0, 0.08);
    // A playful Anima winks every few seconds.
    const beat = (t % 4.2) - 1.1,
      wink =
        still || beat < 0 || beat > 0.5
          ? 0
          : Math.sin((beat / 0.5) * Math.PI) * P.wink;
    if (t > blink + 0.32) blink = t + 3 + Math.random() * 4;
    const b = t - blink,
      d = now - turn,
      shut = Math.max(
        b > 0 && b < 0.32 ? Math.sin((b / 0.32) * Math.PI) : 0,
        still ? 0 : 1 - ease(span(t, 1.9, 2.7)),
        still || hold
          ? 0
          : d < 170
            ? d / 170
            : d < 250
              ? 1
              : 1 - ease((d - 250) / 340),
        squint,
      );
    const rows = $$('#answers [data-pick]').map((x) => box(x, s)),
      row = rows[0] || [0, 0, 0, 0];
    if (rows[1])
      row[1] +=
        ((rows[1][1] - rows[0][1]) * heat[1]) / (heat[0] + heat[1] || 1);
    gl.viewport(0, 0, w, h);
    set('res', w, h);
    set('orb', ...orb);
    set('size', S);
    set('squash', P.wide);
    set('time', t);
    set('gather', ease(span(t, 0, 1.9)));
    set('clip', P.clip);
    set('seen', P.seen);
    set(
      'energy',
      0.45 +
        P.more +
        (hot >= 0 ? 0.2 : 0) +
        (drag ? 0.5 : 0) +
        (still ? 0 : 0.6 * Math.exp(-Math.max(0, d) / 500)),
    );
    set('eyesIn', ready ? span(t, 1, 2) : 0);
    set('lids', shut, Math.max(shut, wink));
    set('flow', ready ? P.flow * pop : 0);
    set('glance', ...look);
    set('mouse', mouse[0] / s, mouse[1] / s);
    set('winA', ...place.A);
    set('winB', ...(ready ? place.B : [0, 0, 0, 0]));
    set('mapA', ...P.mapA, 0);
    set('mapB', ...P.mapB, 0);
    set('b0', ...row);
    set('heat', Math.max(...heat));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  const tick = (now) => {
    if (drag || now - last > 30) {
      last = now;
      draw(now);
    }
    requestAnimationFrame(tick);
  };
  for (const k in wins) {
    const el = wins[k];
    el.onpointerdown = (e) => {
      if (e.button) return;
      el.setPointerCapture(e.pointerId);
      homing = false;
      drag = { k, x: e.clientX, y: e.clientY, from: [...off[k]] };
      el.classList.add('held');
      e.preventDefault();
    };
    el.onpointermove = (e) => {
      if (drag?.k !== k) return;
      const z = app.getBoundingClientRect().width / app.offsetWidth;
      off[k] = [
        drag.from[0] + (e.clientX - drag.x) / z,
        drag.from[1] + (e.clientY - drag.y) / z,
      ];
      if (still) draw(0);
    };
    el.onpointerup = el.onpointercancel = () => {
      drag = null;
      el.classList.remove('held');
    };
  }
  // Every screen is one question and at most two answers: [icon, answer, detail, where it leads].
  Object.assign(screens, {
    meet: {
      q: 'Have we met before?',
      a: [
        ['spark', 'No, set me up', 'Pick a folder and a model.', 'where'],
        [
          'folder',
          'Yes, open my workspace',
          'Use your saved settings.',
          'resume',
        ],
      ],
    },
    where: {
      looks: ['home', 'peek'],
      back: 'meet',
      left: 4,
      q: 'Where should I work?',
      a: [
        [
          'folder',
          'Make a new folder',
          'anima-workspace, in your home folder',
          'touch',
        ],
        ['plus', 'Choose a folder', 'One you already work in.', '!choose'],
      ],
    },
    picked: {
      looks: ['home', 'peek'],
      back: 'where',
      left: 4,
      q: 'Where should I work?',
      a: [
        ['folder', 'Use Field guide', 'It’s in your Documents.', 'touch'],
        [
          'plus',
          'Choose another folder',
          'Field guide stays as it is.',
          '!choose',
        ],
      ],
    },
    found: {
      hello: 'HELLO AGAIN',
      back: 'where',
      q: 'We’ve met here before.',
      a: [
        [
          'history',
          'Pick up where we left off',
          'With your saved setup and chats.',
          'open',
        ],
        [
          'plus',
          'Choose another folder',
          'Nothing here will change.',
          '!choose',
        ],
      ],
    },
    resume: {
      looks: ['home', 'peek'],
      back: 'meet',
      q: 'Where did we leave off?',
      a: [
        [
          'folder',
          'In anima-workspace',
          'I found it in your home folder.',
          'found',
        ],
        [
          'plus',
          'In another folder',
          'Choose it, and I’ll look inside.',
          '!choose',
        ],
      ],
    },
    touch: {
      looks: ['work', 'look'],
      back: 1,
      left: 3,
      q: 'What may I do on my own?',
      more: ['You can change this later in Settings.', 'More choices', 'free'],
      a: [
        [
          'pencil',
          'Work in this folder',
          'I’ll ask before any risky step.',
          'think',
        ],
        [
          'eye',
          'Look, don’t touch',
          'I can read, but not change files.',
          'think',
        ],
      ],
    },
    free: {
      looks: ['free', 'never'],
      back: 1,
      left: 3,
      q: 'How far may I go?',
      a: [
        [
          'bolt',
          'Work freely',
          'I’ll still ask before sensitive steps.',
          'sureFree',
        ],
        [
          'alert',
          'Never stop to ask',
          'Only if you accept the risk.',
          'sureAll',
        ],
      ],
    },
    sureFree: {
      back: 1,
      left: 3,
      squint: 0.16,
      hello: 'LISTENING',
      q: 'One thing first.',
      note: 'Programs I run could read and change files outside this folder, and use the internet.',
      a: [
        [
          'secure',
          'Stay in this folder',
          'I’ll ask before any risky step.',
          'think',
        ],
        [
          'bolt',
          'That’s fine, work freely',
          'I’ll still ask before sensitive steps.',
          'think',
        ],
      ],
    },
    sureAll: {
      back: 1,
      left: 3,
      squint: 0.34,
      hello: 'LISTENING',
      q: 'Are you sure?',
      note: 'I could change or delete files outside this folder, send data and email, and spend money, all without asking you. A few hard limits still apply.',
      a: [
        [
          'secure',
          'No, ask before risky steps',
          'I’ll stay in this folder.',
          'think',
        ],
        ['alert', 'Yes, I accept the risk', 'I won’t stop to ask.', 'think'],
      ],
    },
    think: {
      looks: ['here', 'away'],
      back: 1,
      left: 2,
      q: 'What should I think with?',
      more: ['Have an API key?', 'Use it', 'key'],
      a: [
        [
          'computer',
          'A model on this computer',
          'I found Qwen3 8B. Free and private.',
          'how',
        ],
        ['user', 'Your ChatGPT plan', 'Sign in with your account.', 'code'],
      ],
    },
    // The same question when no local model is running.
    none: {
      looks: ['away', 'away'],
      back: 1,
      left: 2,
      q: 'What should I think with?',
      more: ['Rather keep it on this computer?', 'Show me how', 'local'],
      a: [
        ['user', 'Your ChatGPT plan', 'Sign in with your account.', 'code'],
        ['key', 'An API key', 'You pay the provider for use.', 'key'],
      ],
    },
    local: {
      looks: ['empty'],
      back: 1,
      left: 2,
      q: 'I need a model here first.',
      note: 'Install Ollama, which is free, and download a model in it. Then I’ll look again.',
      a: [
        ['external', 'Get Ollama', 'Opens in your browser.', '!wait'],
        ['again', 'Look again', 'I’ll use what I find.', 'think'],
      ],
    },
    code: {
      looks: ['apart'],
      panel: 'code',
      back: 1,
      left: 2,
      q: 'Sign in with this code.',
      note: 'OpenAI asks for it on its own page. I never see your password.',
      a: [
        [
          'external',
          'Open the sign-in page',
          'I’ll carry on when you’re done.',
          '!signin',
        ],
      ],
    },
    key: {
      looks: ['away'],
      panel: 'key',
      back: 1,
      left: 2,
      q: 'Which key should I use?',
      a: [['key', 'Use this key', 'I’ll check that it answers.', 'how']],
    },
    quiet: {
      hello: 'HELLO?',
      squint: 0.3,
      back: 1,
      left: 2,
      q: 'I can’t think yet.',
      note: 'Qwen3 8B didn’t answer. Is Ollama still running?',
      a: [
        ['again', 'Try again', 'I’ll ask it once more.', 'how'],
        [
          'sliders',
          'Choose something else',
          'Your other answers stay.',
          'think',
        ],
      ],
    },
    how: {
      looks: ['helper', 'playful'],
      back: 1,
      left: 1,
      q: 'How should I be?',
      more: ['Or tell me in your own words.', 'Write my own', 'own'],
      a: [
        [
          'check',
          'Just be helpful',
          'Clear, friendly and to the point.',
          'grow',
        ],
        ['spark', 'Have some character', 'Two to choose from.', 'who'],
      ],
    },
    who: {
      looks: ['playful', 'straight'],
      back: 1,
      left: 1,
      q: 'Who sounds right?',
      more: ['Neither?', 'Write my own', 'own'],
      a: [
        ['smile', 'Playful', 'Warm, teasing, quick to laugh.', 'grow'],
        [
          'chat',
          'Straight talker',
          'Answer first. Dry, and on your side.',
          'grow',
        ],
      ],
    },
    own: {
      looks: ['mine'],
      panel: 'write',
      back: 1,
      left: 1,
      q: 'Tell me who to be.',
      note: 'A few lines is enough. Or copy a prompt into ChatGPT, or any assistant that knows you, and paste its answer here.',
      a: [],
    },
    grow: {
      looks: ['grow', 'same'],
      back: 1,
      left: 0,
      q: 'Should I grow with you?',
      more: ['You can change this later in Settings.'],
      a: [
        [
          'spark',
          'Yes, grow with me',
          'Pick up our jokes, habits and opinions.',
          'done',
        ],
        ['lock', 'Stay as you are', 'Change only when I ask you to.', 'done'],
      ],
    },
    done: {
      hello: 'READY',
      back: 1,
      q: 'Good. Let’s start.',
      note: 'Your chat opens here.',
      a: [],
    },
    open: {
      back: 1,
      q: 'Good to see you again.',
      note: 'Your chat opens here.',
      a: [],
    },
  });
  const pix = (n, size, kind = '') =>
    `<img class="${kind}" src="${asset('icons/' + n + '.svg')}" width="${size}" height="${size}" alt="">`;
  let keys = false,
    asked = null;
  const light = (i) => {
    pick = i;
    $$('#answers [data-pick]').forEach((el) =>
      el.classList.toggle('on', +el.dataset.pick === i),
    );
    const m = $('#answers .slide');
    if (m) m.style.translate = i ? '0 100%' : '0 0';
  };
  const fill = (id, first) => {
    at = id;
    homing = true;
    if (id === 'where' || id === 'resume') folder = 'anima-workspace';
    const v = screens[id],
      wait = first ? 0.7 : 0.1,
      step = first ? 0.17 : 0.06;
    $('#ask').innerHTML = v.q
      .split(' ')
      .map(
        (w, n) =>
          `<b style="animation-delay:${wait + (first ? 0.68 : 0) + n * step}s">${w}</b>`,
      )
      .join(' ');
    $('#answers').innerHTML =
      (v.a.length ? '<div class="slide"></div>' : '') +
      v.a
        .map(
          ([ic, t, d, to], i) =>
            `<button data-pick="${i}" data-to="${to}" style="--r:${i};--wait:${first ? 600 : 160}ms">${pix(ic, 36, 'lead')}<span><strong>${t}</strong><small>${d}</small></span>${pix('right', 36, 'go')}</button>`,
        )
        .join('');
    $('#back').classList.toggle('off', !v.back);
    $('#back').tabIndex = v.back ? 0 : -1;
    $('#note').hidden = !v.note;
    $('#note').textContent = v.note || '';
    $$('[data-panel]').forEach(
      (el) => (el.hidden = el.dataset.panel !== v.panel),
    );
    if (id === 'own') v.looks = ['mine'];
    const [text, label, where] = v.more || [];
    $('#more').hidden = !text;
    $('#more').innerHTML = text
      ? text + (label ? `<button>${label}</button>` : '')
      : '';
    if (label) $('#more button').onclick = () => go(where);
    $('#left').textContent =
      v.left === 0
        ? 'Last question'
        : v.left
          ? v.left + ` more question${v.left > 1 ? 's' : ''} after this`
          : '';
    $$('[data-jump]').forEach((el) =>
      el.setAttribute(
        'aria-pressed',
        el.dataset.jump ===
          ({
            picked: 'where',
            found: 'where',
            free: 'touch',
            sureFree: 'touch',
            sureAll: 'touch',
            local: 'none',
            code: 'think',
            key: 'think',
            who: 'how',
            own: 'how',
            done: 'grow',
          }[id] || id),
      ),
    );
    hot = -1;
    light(0);
    $$('#answers [data-pick]').forEach((el) => {
      const i = +el.dataset.pick,
        on = () => {
          hot = i;
          light(i);
          if (still) draw(0);
        },
        off = () => {
          hot = -1;
          if (still) draw(0);
        };
      el.onpointerenter = on;
      el.onfocus = () => el.matches(':focus-visible') && on();
      el.onpointerleave = off;
      el.onblur = off;
      el.onclick = () => {
        if (el.dataset.to === '!choose') return choose(el);
        if (el.dataset.to[0] === '!') {
          // In the app this opens the browser. Here, signing in just takes a moment.
          el.querySelector('small').textContent = 'Waiting for you…';
          if (el.dataset.to === '!signin')
            setTimeout(() => at === 'code' && go('how'), 2200);
          return;
        }
        go(el.dataset.to);
      };
    });
    if (!first)
      ((keys && $('#answers button')) || $('#ask')).focus({
        preventScroll: true,
      });
    if (still) draw(0);
  };
  // Anima blinks, and the question has changed when the eyes open.
  const trail = [],
    go = (id, back) => {
      if (app.classList.contains('turning')) return;
      if (!back) trail.push(at);
      if (still) return fill(id);
      turn = performance.now();
      app.classList.add('turning');
      setTimeout(() => {
        fill(id);
        app.classList.remove('turning');
      }, 200);
    };
  const choose = (from) => {
    asked = from;
    app.classList.add('choosing');
    $('#shade').hidden = false;
    $('#folders button').focus();
  };
  const close = () => {
    app.classList.remove('choosing');
    $('#shade').hidden = true;
    asked?.focus();
  };
  $('#folders').innerHTML = [
    ['Field guide', 'In your Documents', 'picked'],
    ['Studio', 'You’ve used Anima here', 'found'],
  ]
    .map(
      ([t, d, to]) =>
        `<button data-to="${to}">${pix('folder', 24)}<span><strong>${t}</strong><small>${d}</small></span></button>`,
    )
    .join('');
  $$('#folders button').forEach(
    (el) =>
      (el.onclick = () => {
        close();
        folder = el.querySelector('strong').textContent;
        go(el.dataset.to);
      }),
  );
  $('#cancel').onclick = close;
  $('#shade').onclick = (e) => {
    if (e.target.id === 'shade') close();
  };
  // The owner's own words, and the prompt that helps write them.
  const copy = async (el, words, then) => {
    let ok = true;
    try {
      await navigator.clipboard.writeText(words);
    } catch {
      ok = false;
      then?.();
    }
    const was = (el.dataset.was ??= el.textContent);
    el.textContent = ok ? 'Copied' : 'Press Ctrl+C';
    setTimeout(() => (el.textContent = was), 1800);
  };
  const sheet = $('#sheet'),
    prompt = $('#prompt').textContent.trim(),
    see = () => {
      sheet.hidden = false;
      $('#copy-prompt').focus();
      getSelection().selectAllChildren($('#prompt'));
    },
    shut = () => {
      sheet.hidden = true;
      $('#see').focus();
    };
  $('#see').onclick = see;
  $('#shut').onclick = shut;
  sheet.onclick = (e) => e.target === sheet && shut();
  $('#copy').onclick = () => copy($('#copy span'), prompt, see);
  $('#copy-prompt').onclick = () => copy($('#copy-prompt'), prompt, see);
  $('#copy-code').onclick = () =>
    copy($('#copy-code'), $('#code').textContent, () =>
      getSelection().selectAllChildren($('#code')),
    );
  $('#provider').onchange = () => still && draw(0);
  const tryOn = (id) => {
    screens.own.looks = [id];
    if (still) draw(0);
  };
  $('#mine').oninput = () => {
    $('#use').disabled = $('#try').disabled = !$('#mine').value.trim();
    tryOn('mine');
  };
  $('#try').onclick = () => tryOn('tried');
  $('#use').onclick = () => go('grow');
  const goBack = () =>
    go(
      trail.pop() ||
        {
          where: 'meet',
          resume: 'meet',
          touch: 'where',
          found: 'where',
          think: 'touch',
          none: 'touch',
          local: 'none',
          code: 'think',
          key: 'think',
          quiet: 'think',
          how: 'think',
          who: 'how',
          own: 'how',
          grow: 'how',
          done: 'grow',
        }[at] ||
        'meet',
      true,
    );
  $('#back').onclick = goBack;
  onpointerdown = () => {
    keys = false;
  };
  onkeydown = (e) => {
    keys = true;
    if (!sheet.hidden) {
      if (e.key === 'Escape') shut();
      if (e.key === 'Tab') {
        const all = [$('#prompt'), $('#copy-prompt'), $('#shut')],
          n = all.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1);
        e.preventDefault();
        all.at(n % all.length).focus();
      }
      return;
    }
    const open = !$('#shade').hidden;
    if (e.key === 'Escape') open ? close() : screens[at].back && goBack();
    if (open && e.key === 'Tab') {
      const all = $$('#chooser button'),
        n = all.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1);
      e.preventDefault();
      all.at(n % all.length).focus();
    }
    if (
      !open &&
      /^Arrow(Up|Down)$/.test(e.key) &&
      !e.target.closest('textarea,select,input')
    ) {
      const el = $$('#answers button')[e.key === 'ArrowDown' ? 1 : 0];
      if (el) {
        e.preventDefault();
        el.focus();
      }
    }
  };
  app.onpointermove = (e) => {
    const r = app.getBoundingClientRect(),
      k = r.width / app.offsetWidth;
    mouse = [(e.clientX - r.left) / k, (e.clientY - r.top) / k];
  };
  app.onpointerleave = () => {
    mouse = [-1e4, -1e4];
  };
  $$('[data-jump]').forEach(
    (el) =>
      (el.onclick = () => {
        trail.length = 0;
        go(el.dataset.jump, true);
      }),
  );
  addEventListener('hashchange', () => {
    const id = location.hash.slice(1);
    if (screens[id] && id !== at) {
      trail.length = 0;
      go(id, true);
    }
  });
  $('#again').onclick = () => {
    blink = 5.2;
    start = performance.now();
    trail.length = 0;
    fill('meet', true);
    if (still) draw(start);
  };
  const asked0 = args.get('go') || location.hash.slice(1);
  fill(screens[asked0] ? asked0 : 'meet', true);
  new ResizeObserver(() => draw(performance.now())).observe(app);
  if (!still) requestAnimationFrame(tick);
})();
