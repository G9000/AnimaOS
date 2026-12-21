/* Original Phosphor voice study, in its true-black palette. Time is in milliseconds. */
function drawPhosphorVoice(el, elapsed = 0) {
  const { sin, cos, pow, abs, min, max, PI, round } = Math;
  const TAU = 2 * PI;
  const time = elapsed * 0.00056;
  const b = el.getBoundingClientRect();
  if (!b.width || !b.height) return;
  const scale = 2;
  const w = round(b.width * scale),
    h = round(b.height * scale);
  if (el.width !== w || el.height !== h) {
    el.width = w;
    el.height = h;
  }
  const ct = el.getContext('2d');
  ct.clearRect(0, 0, w, h);
  const small = b.width < 260;
  const n = round(w / (small ? 5.4 : 6.2));
  const m = round(min(52, max(25, b.height / 3.8)));
  const pink = '#f046a5',
    core = '#fff4ed',
    shadow = '#b5377c';
  for (let j = 0; j <= m; j++) {
    let t = j / m,
      z = cos(PI * t);
    for (let i = 0; i < n; i++) {
      const p = i / (n - 1),
        v = TAU * p;
      const e = pow(sin(PI * p), 1.42);
      let a = v * 1.78 + time - 1.15;
      let s =
        sin(a - 2.25 * t + 0.46 * sin(v * 1.9 + time + 2 * t)) * 0.52 +
        sin(a * 0.57 - 3.4 * t - 1) * 0.51;
      let H =
        0.32 * s +
        (0.052 + 0.065 * sin(v * 2.13 + time * 0.73)) * z +
        0.065 * cos(v * 3.12 - 4.8 * t + time);
      let X = p * w + (sin(PI * t) * cos(v + time) + t * 0.2) * e * w * 0.066;
      let Y =
        h *
        (0.5 +
          0.98 * e * H +
          (0.5 - t) * (0.034 + 0.035 * cos(v * 2 + time)) +
          0.038 * cos(v * 1.3 + time));
      const peak = 0.5 + 0.5 * cos(a * 1.42 - 3.4 * t - 0.5);
      const roll = 0.5 + 0.5 * cos(v * 2.25 - 3.8 * t - 0.5 + time * 0.82);
      const hot = pow(peak, 3) * (0.58 + 0.49 * t) + pow(roll, 7) * 0.44;
      const side = pow(abs(2 * t - 1), 3);
      const lum =
        (0.31 + 0.5 * side + 0.76 * hot) * (0.48 + 0.52 * pow(e, 0.31));
      const d = (small ? 2.46 : 2.89) * (0.67 + 0.46 * lum + side * 0.25);
      ct.fillStyle =
        hot > 0.78
          ? core
          : hot > 0.57
            ? '#ffb1d5'
            : t < 0.36 && roll < 0.45
              ? shadow
              : pink;
      ct.globalAlpha = min(1, lum) * min(1, (1 - p) * 12, p * 12);
      ct.fillRect(round(X), round(Y), round(d), round(d));
    }
  }
  ct.globalAlpha = 1;
}
