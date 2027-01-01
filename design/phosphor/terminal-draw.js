// A grid of characters, the way a terminal keeps it: one letter and one color in each cell.
// Nothing is drawn between cells, so everything here can be built with ratatui.
const phTerminal = (canvas) => {
  const ctx = canvas.getContext('2d');
  const ink = {
    ink: '#f4f3ef',
    sub: '#ceccd3',
    muted: '#a8a7b1',
    line: '#39393f',
    pink: '#e94dab',
    rose: '#fb86be',
    petal: '#ffbece',
    ok: '#87d7a3',
    warn: '#edbf76',
    bad: '#fa9a9a',
  };
  let cols = 100,
    rows = 30,
    cells = [],
    cw = 10,
    ratio = 1;

  function size(c, r, width, height) {
    cols = c;
    rows = r;
    ratio = window.devicePixelRatio || 1;
    // Whole pixels per cell. A cell is twice as tall as it is wide.
    const fits = Math.min(
      (width * ratio) / cols,
      (height * ratio) / rows / 2,
      13 * ratio,
    );
    cw = Math.max(3, Math.floor(fits));
    canvas.width = cw * cols;
    canvas.height = cw * 2 * rows;
    canvas.style.width = canvas.width / ratio + 'px';
    canvas.style.height = canvas.height / ratio + 'px';
  }
  function clear(x = 0, y = 0, w = cols, h = rows) {
    for (let j = y; j < Math.min(rows, y + h); j++)
      for (let i = x; i < Math.min(cols, x + w); i++)
        cells[j * cols + i] = null;
  }
  // Empty cells that dots may not fill, for a window in front of the orb.
  function blank(x, y, w, h) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++)
        cells[j * cols + i] = { char: '\u00a0', color: 'ink' };
  }
  const at = (x, y) => cells[y * cols + x];
  function set(x, y, char, color, bold) {
    if (x < 0 || y < 0 || x >= cols || y >= rows) return;
    // A space keeps a blank cell blank.
    if (char === ' ' && at(x, y)?.char === '\u00a0') return;
    cells[y * cols + x] = char === ' ' ? null : { char, color, bold };
  }
  // Text is cut at `max` with an ellipsis, never run over its neighbor.
  function put(x, y, text, color = 'ink', options = {}) {
    const { bold = false, max = cols - x } = options;
    let letters = [...String(text)];
    if (letters.length > max)
      letters = [...letters.slice(0, Math.max(0, max - 1)), '…'];
    letters.forEach((char, i) => set(x + i, y, char, color, bold));
    return x + letters.length;
  }
  const right = (x, y, text, color, options) =>
    put(x - [...text].length, y, text, color, options);
  function frame(x, y, w, h, color = 'line', handles = false) {
    for (let i = x + 1; i < x + w - 1; i++) {
      set(i, y, '─', color);
      set(i, y + h - 1, '─', color);
    }
    for (let j = y + 1; j < y + h - 1; j++) {
      set(x, j, '│', color);
      set(x + w - 1, j, '│', color);
    }
    const [a, b, c, d] = handles ? '□□□□' : '┌┐└┘';
    set(x, y, a, color);
    set(x + w - 1, y, b, color);
    set(x, y + h - 1, c, color);
    set(x + w - 1, y + h - 1, d, color);
  }

  // Where the letters end in part of a few rows.
  function end(x, y, w, h) {
    let far = x;
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) if (at(i, j)) far = Math.max(far, i + 1);
    return far;
  }

  // Eight dots fit in one cell, as braille letters.
  const bits = [
    [0x01, 0x08],
    [0x02, 0x10],
    [0x04, 0x20],
    [0x40, 0x80],
  ];
  // The 8 by 8 pattern that decides which dots show for a given brightness.
  const bayer = Array.from({ length: 64 }, (_, i) => {
    let v = 0;
    for (let b = 0; b < 3; b++) {
      const x = (i >> b) & 1,
        y = (i >> (b + 3)) & 1;
      v |= (((x ^ y) << 1) | y) << ((2 - b) * 2);
    }
    return (v + 0.5) / 64;
  });
  // `light` answers 0 to 1 for a dot. Cells that already hold a letter are left alone.
  function dots(x, y, w, h, light, shade) {
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        if (at(x + i, y + j)) continue;
        let code = 0,
          sum = 0;
        for (let b = 0; b < 4; b++)
          for (let a = 0; a < 2; a++) {
            const dx = i * 2 + a,
              dy = j * 4 + b,
              f = light(dx, dy);
            sum += f;
            if (f > bayer[(dy % 8) * 8 + (dx % 8)]) code |= bits[b][a];
          }
        if (code)
          set(x + i, y + j, String.fromCharCode(0x2800 + code), shade(sum / 8));
      }
  }
  const hash = (x, y) => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const noise = (x, y) => {
    const i = Math.floor(x),
      j = Math.floor(y),
      f = x - i,
      g = y - j,
      u = f * f * (3 - 2 * f),
      v = g * g * (3 - 2 * g);
    return (
      (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) +
      (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v
    );
  };
  // `gather` 1 is the whole orb. At 0 it has come apart, which means not running.
  function orb(x, y, w, h, time, gather = 1) {
    const cx = w - 0.5,
      cy = h * 2 - 0.5,
      reach = Math.min(w, h * 2) * (1 + 0.03 * Math.sin(time * 0.9));
    const light = (dx, dy) => {
      const u = (dx - cx) / reach,
        v = (dy - cy) / reach,
        drift = noise(u * 3 + time * 0.12, v * 3 - time * 0.1) - 0.5,
        r = Math.hypot(u + drift * 0.24, v + drift * 0.18),
        body = Math.max(0, 1 - r / 0.98),
        texture = noise(u * 7 - time * 0.2, v * 7 + time * 0.16),
        whole = Math.pow(body, 1.25) * (0.75 + 0.75 * texture),
        loose = hash(dx, dy) > 0.94 && r < 1.1 ? 1 : 0;
      return Math.min(0.94, whole * gather) + loose * (1 - gather);
    };
    dots(x, y, w, h, light, (mean) => {
      if (gather < 0.4) return 'muted';
      return mean > 0.6 ? 'ink' : mean > 0.42 ? 'petal' : 'pink';
    });
  }
  // Dots that flow to the arrow of the chosen row.
  function flow(x, y, w, h, time) {
    dots(
      x,
      y,
      w,
      h,
      (dx, dy) =>
        Math.pow(dx / (w * 2), 1.7) *
        (0.5 + 0.6 * noise(dx * 0.3 - time * 2.4, dy * 0.6)),
      (mean) => (mean > 0.5 ? 'petal' : 'pink'),
    );
  }

  function draw() {
    const ch = cw * 2,
      thin = Math.max(1, Math.round(ratio)),
      px = cw / 0.6;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) {
        const cell = at(x, y);
        if (!cell) continue;
        const { char, color, bold } = cell,
          code = char.codePointAt(0),
          left = x * cw,
          top = y * ch,
          mx = left + (cw >> 1),
          my = top + cw;
        ctx.fillStyle = ctx.strokeStyle = ink[color];
        if (code >= 0x2800 && code < 0x2900) {
          const dot = Math.max(1, Math.round(cw * 0.27));
          for (let b = 0; b < 4; b++)
            for (let a = 0; a < 2; a++)
              if ((code - 0x2800) & bits[b][a])
                ctx.fillRect(
                  left + Math.round((a * cw) / 2),
                  top + Math.round((b * ch) / 4),
                  dot,
                  dot,
                );
        } else if (char === '─') ctx.fillRect(left, my, cw, thin);
        else if (char === '━') ctx.fillRect(left, my - thin, cw, thin * 3);
        else if (char === '│') ctx.fillRect(mx, top, thin, ch);
        else if ('┌┐└┘'.includes(char)) {
          if ('┌└'.includes(char)) ctx.fillRect(mx, my, left + cw - mx, thin);
          else ctx.fillRect(left, my, mx - left + thin, thin);
          if ('┌┐'.includes(char)) ctx.fillRect(mx, my, thin, top + ch - my);
          else ctx.fillRect(mx, top, thin, my - top + thin);
        } else if (char === '□') {
          const s = Math.round(cw * 0.7);
          ctx.lineWidth = thin;
          ctx.strokeRect(
            mx - (s >> 1) + thin / 2,
            my - (s >> 1) + thin / 2,
            s,
            s,
          );
        } else if (char === '■') {
          const s = Math.round(cw * 0.6);
          ctx.fillRect(mx - (s >> 1), my - (s >> 1), s, s);
        } else if (char === '▌')
          ctx.fillRect(left, top + thin, cw >> 1, ch - thin * 2);
        else {
          ctx.font = `${bold ? 650 : 420} ${px}px 'Geist Mono', ui-monospace, monospace`;
          ctx.fillText(char, left + cw / 2, top + ch * 0.68);
        }
      }
  }
  // The same screen as plain text, for a screen reader.
  function text() {
    const lines = [];
    for (let y = 0; y < rows; y++) {
      let line = '';
      for (let x = 0; x < cols; x++) {
        const char = at(x, y)?.char ?? ' ';
        line += /[\u2500-\u25ff\u2800-\u28ff]/.test(char) ? ' ' : char;
      }
      if (line.trim()) lines.push(line.trim());
    }
    return lines.join('\n');
  }
  function cell(event) {
    const box = canvas.getBoundingClientRect();
    return [
      Math.floor(((event.clientX - box.left) / box.width) * cols),
      Math.floor(((event.clientY - box.top) / box.height) * rows),
    ];
  }
  return {
    size,
    clear,
    blank,
    put,
    end,
    right,
    frame,
    dots,
    orb,
    flow,
    draw,
    text,
    cell,
  };
};
