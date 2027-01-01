/** Draws one character: a solid body found by ray marching, shaded, then
 *  dithered into four flat tones so it matches the pixel orb. */
export const CHARACTER_FRAGMENT = `
precision highp float;
uniform vec2 u_res;
uniform float u_time, u_energy, u_body, u_eye, u_zoom, u_blush, u_dim, u_alert;
uniform vec3 u_accent;
uniform vec3 u_turn;      // yaw, pitch, roll
uniform vec2 u_look;      // where the eyes slide on the face
uniform vec4 u_face;      // open, arc, curve, mouth
uniform vec4 u_move;      // squash, hop, tip swing, tip lift
uniform sampler2D u_picture;
uniform vec4 u_own;       // eyes on, eyes x, eyes y, pixels on

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return v;
}
float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
float bayer(vec2 c) {
  return fract(bayer2(0.125 * c) * 0.015625 + bayer2(0.25 * c) * 0.0625 + bayer2(0.5 * c) * 0.25 + bayer2(c));
}
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}
float box(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
float roundBox(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}
float roundCone(vec3 p, float r1, float r2, float h) {
  float b = (r1 - r2) / h, a = sqrt(1.0 - b * b);
  vec2 q = vec2(length(p.xz), p.y);
  float k = dot(q, vec2(-b, a));
  if (k < 0.0) return length(q) - r1;
  if (k > a * h) return length(q - vec2(0.0, h)) - r2;
  return dot(q, vec2(a, b)) - r1;
}
float starShape(vec2 p, float r, float rf) {
  vec2 k1 = vec2(0.809017, -0.587785), k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}
// A flat outline given thickness and a rounded rim.
float slab(float d, float z, float thick, float r) {
  vec2 w = vec2(d + r, abs(z) - thick);
  return min(max(w.x, w.y), 0.0) + length(max(w, 0.0)) - r;
}
bool isBody(float id) { return abs(u_body - id) < 0.5; }
vec4 picture(vec2 p) { return texture2D(u_picture, clamp(p / 1.8 + 0.5, 0.0, 1.0)); }
// Tall bodies shrink so every character fills about the same space.
float bodyScale() {
  return isBody(5.0) ? 0.8 : isBody(7.0) ? 1.08 : isBody(12.0) ? 1.14 : 1.0;
}

vec3 toLocal(vec3 p) {
  p.y -= u_move.y - 0.1;
  float s = u_move.x;
  p.y = (p.y + 0.72) / s - 0.72;
  p.xz *= sqrt(s);
  p.xy = rot(u_turn.z) * p.xy;
  p.yz = rot(u_turn.y) * p.yz;
  p.xz = rot(u_turn.x) * p.xz;
  p.y += 0.72;
  p /= bodyScale();
  p.y -= 0.72;
  return p;
}

float bodyShape(vec3 p) {
  float d, up = max(p.y - 0.3, 0.0), swing = u_move.z, lift = u_move.w;
  if (isBody(0.0)) {                                             // wisp
    vec3 q = p;
    q.x -= swing * up * up * 1.5;
    q.z += up * up * 0.25;
    d = length(p * vec3(1.0, 1.04, 1.0)) - 0.7;
    d = smin(d, roundCone(q - vec3(0.0, 0.4, 0.0), 0.32, 0.055, 0.5 + lift * 0.16), 0.2);
  } else if (isBody(1.0)) {                                      // ears
    d = length(p * vec3(1.0, 1.06, 1.0)) - 0.7;
    vec3 q = vec3(abs(p.x) - 0.36, p.y - 0.46, p.z);
    q.xy = rot(0.32 - lift * 0.25) * q.xy;
    q.x -= swing * up * up * 0.8 * sign(p.x);
    d = smin(d, roundCone(q, 0.2, 0.09, 0.36 + lift * 0.08), 0.13);
  } else if (isBody(2.0)) {                                      // sprout
    d = length(p * vec3(0.95, 1.1, 1.0)) - 0.68;
    vec3 q = p;
    q.x -= swing * up * up * 0.9;
    d = smin(d, roundCone(q - vec3(0.0, 0.5, 0.0), 0.07, 0.045, 0.32), 0.08);
    vec3 l = vec3(abs(q.x) - 0.19, q.y - 0.92 - lift * 0.03, q.z);
    l.xy = rot(-0.45 - lift * 0.35) * l.xy;
    d = min(d, (length(l / vec3(0.2, 0.085, 0.12)) - 1.0) * 0.085);
  } else if (isBody(3.0)) {                                      // block
    d = roundBox(p - vec3(0.0, 0.02, 0.0), vec3(0.4, 0.4, 0.36), 0.26);
  } else if (isBody(4.0)) {                                      // ghost
    vec3 q = p;
    q.x -= swing * max(-p.y, 0.0) * 0.3;
    float y = q.y - 0.12;
    d = length(vec2(length(q.xz), max(y, 0.0))) - 0.6 - max(-y, 0.0) * 0.1;
    d = max(d, -(q.y + 0.62 + 0.075 * sin(atan(q.z, q.x) * 7.0 + u_time * 2.2))) * 0.85;
  } else if (isBody(5.0)) {                                      // bunny
    d = length(p * vec3(1.0, 1.06, 1.0)) - 0.7;
    vec3 q = vec3(abs(p.x) - 0.27, p.y - 0.5, p.z + 0.05);
    q.xy = rot(-0.13 + min(lift, 0.0) * 1.5) * q.xy;
    q.x -= swing * up * up * 0.35 * sign(p.x);
    q.z *= 1.3;
    d = smin(d, roundCone(q, 0.15, 0.12, 0.62 + lift * 0.05), 0.08);
  } else if (isBody(6.0)) {                                      // cloud
    float b = sin(u_time * 1.3) * 0.015;
    d = length(p - vec3(0.0, -0.08, 0.0)) - 0.54;
    d = smin(d, length(vec3(abs(p.x) - 0.52, p.y + 0.26, p.z)) - 0.34 - b, 0.08);
    d = smin(d, length(p - vec3(-0.24, 0.3 + lift * 0.04, 0.0)) - 0.37 + b, 0.07);
    d = smin(d, length(p - vec3(0.29, 0.24, -0.02)) - 0.34 - b, 0.07);
  } else if (isBody(7.0)) {                                      // star
    vec2 q = rot(swing * 0.1) * p.xy;
    d = slab(starShape(q - vec2(0.0, -0.02), 0.86, 0.62) - 0.02, p.z, 0.1, 0.2);
  } else if (isBody(8.0)) {                                      // bot
    d = roundBox(p - vec3(0.0, -0.06, 0.0), vec3(0.5, 0.4, 0.36), 0.14);
    d = min(d, length(vec2(max(abs(abs(p.x) - 0.68) - 0.05, 0.0),
                           max(length(p.yz + vec2(0.02, 0.0)) - 0.15, 0.0))) - 0.03);
    vec3 a = p - vec3(0.0, 0.44, 0.0);
    a.x -= swing * up * 0.5;
    float h = 0.3 + lift * 0.07;
    d = min(d, length(a - vec3(0.0, clamp(a.y, 0.0, h), 0.0)) - 0.035);
    d = min(d, length(a - vec3(0.0, h + 0.06, 0.0)) - 0.1);
  } else if (isBody(9.0)) {                                      // mushroom
    vec3 q = p;
    q.x -= swing * up * 0.25;
    float cap = (length((q - vec3(0.0, 0.12, 0.0)) / vec3(0.84, 0.7 + lift * 0.05, 0.84)) - 1.0) * 0.7;
    cap = -smin(-cap, q.y - 0.05, 0.09);
    d = min(roundCone(p + vec3(0.0, 0.46, 0.0), 0.36, 0.3, 0.4), cap);
  } else if (isBody(10.0)) {                                     // octopus
    d = length((p - vec3(0.0, 0.17, 0.0)) * vec3(1.0, 0.95, 1.0)) - 0.62;
    float s = 1.0472, a = atan(p.z, p.x) + 0.52, id = floor(a / s), r = length(p.xz);
    a = mod(a, s) - 0.5 * s;
    vec3 q = vec3(r * cos(a), p.y, r * sin(a));
    float wave = sin(u_time * 2.6 + id * 2.1) * (0.03 + 0.05 * u_energy);
    float leg = min(length(q - vec3(0.36, -0.42, 0.0)) - 0.17,
                    length(q - vec3(0.5, -0.58 + wave * 0.5, 0.0)) - 0.125);
    d = smin(d, smin(leg, length(q - vec3(0.66, -0.6 + wave, 0.0)) - 0.09, 0.1), 0.09);
  } else if (isBody(11.0)) {                                     // frog
    d = (length((p - vec3(0.0, -0.14, 0.0)) / vec3(0.76, 0.58, 0.66)) - 1.0) * 0.6;
    d = smin(d, length(vec3(abs(p.x) - 0.33, p.y - 0.4 - lift * 0.05, p.z - 0.12)) - 0.25, 0.1);
    d = smin(d, length(vec3(abs(p.x) - 0.5, p.y + 0.62, p.z - 0.3) / vec3(1.3, 0.7, 1.0)) - 0.14, 0.08);
  } else {                                                       // the owner's picture
    d = slab((picture(p.xy).a - 0.5) * 1.2 - 0.045, p.z, 0.07, 0.07);
  }
  float wobble = sin(p.x * 5.0 + u_time * 1.7) * sin(p.y * 4.3 - u_time * 1.3) * sin(p.z * 4.7 + u_time * 1.1);
  return d + wobble * 0.022 * u_energy;
}
float map(vec3 p) { return bodyShape(toLocal(p)) * 0.72 * bodyScale(); }
vec3 normalAt(vec3 p) {
  vec2 e = vec2(0.004, -0.004);
  return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) +
                   e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx));
}

// Eyes and mouth in x, the glint in y, the blush in z.
vec3 face(vec2 at, float soft) {
  if (isBody(12.0) && u_own.x < 0.5) return vec3(0.0);
  vec2 home = vec2(0.0, 0.03);
  float apart = 0.235 * mix(1.0, u_eye, 0.45), reach = 1.0;
  if (isBody(12.0)) home = u_own.yz;
  else if (isBody(11.0)) { home = vec2(0.0, 0.42); apart = 0.33; reach = 0.45; }
  else if (isBody(10.0)) home = vec2(0.0, 0.14);
  else if (isBody(9.0)) { home = vec2(0.0, -0.3); apart = 0.18 * mix(1.0, u_eye, 0.3); reach = 0.6; }
  else if (isBody(8.0)) { home = vec2(0.0, -0.02); apart = 0.19 * mix(1.0, u_eye, 0.3); }
  else if (isBody(7.0)) home = vec2(0.0);
  else if (isBody(6.0)) home = vec2(0.0, -0.06);
  vec2 p = at - u_look * vec2(0.17, 0.13) * reach - home;
  vec2 e = vec2(abs(p.x) - apart, p.y) / u_eye;
  float open = clamp(u_face.x, 0.07, 1.4);
  vec2 size = vec2(0.082, 0.155 * open);
  float eye = box(e, size, min(0.02, size.y));
  float curve = u_face.z * (0.055 - 5.0 * e.x * e.x);
  float arc = max(abs(e.y - curve) - 0.034, abs(e.x) - 0.125);
  float ink = smoothstep(soft, -soft, mix(eye, arc, smoothstep(0.35, 0.65, u_face.y)));
  vec2 g = vec2(p.x - sign(p.x) * apart, p.y) / u_eye - vec2(-0.028, 0.072 * open);
  float glint = smoothstep(soft, -soft, box(g, vec2(0.026, 0.03), 0.004)) *
                step(u_face.y, 0.4) * step(0.45, open);
  float m = u_face.w, mouth;
  if (isBody(11.0)) {                                            // a frog always smiles
    vec2 w = at - vec2(u_look.x * 0.08, -0.16 + u_look.y * 0.05);
    mouth = smoothstep(soft, -soft, max(abs(w.y - 1.1 * w.x * w.x + 0.04) - 0.022 -
                                        0.07 * m * step(abs(w.x), 0.2), abs(w.x) - 0.27));
  } else {
    vec2 shape = vec2(0.05 + 0.035 * m, 0.012 + 0.085 * m);
    mouth = smoothstep(soft, -soft, box(vec2(p.x, p.y + 0.27), shape, min(0.015, shape.y))) * step(0.04, m);
  }
  float blush = smoothstep(0.13, 0.0, length(vec2(abs(p.x) - 0.42, p.y + 0.16) * vec2(1.0, 1.5))) * u_blush;
  return vec3(max(ink, mouth), glint, blush);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y * u_zoom;
  float dither = bayer(floor(gl_FragCoord.xy));
  vec3 origin = vec3(uv * 2.36 + vec2(0.0, 0.06), 2.4), ray = vec3(0.0, 0.0, -1.0);
  float t = 0.0;
  bool hit = false;
  for (int i = 0; i < 72; i++) {
    float d = map(origin + ray * t);
    if (d < 0.003) { hit = true; break; }
    t += d;
    if (t > 4.0) break;
  }
  if (!hit) { gl_FragColor = vec4(0.0); return; }

  vec3 p = origin + ray * t, n = normalAt(p), lp = toLocal(p);
  vec3 light = normalize(vec3(-0.45, 0.75, 0.62));
  float diffuse = clamp(dot(n, light) * 0.5 + 0.5, 0.0, 1.0);
  float shine = max(dot(n, normalize(light + vec3(0.0, 0.0, 1.0))), 0.0);
  float rim = pow(1.0 - clamp(n.z, 0.0, 1.0), 2.4);
  bool front = lp.z > 0.0;
  vec3 f = front ? face(lp.xy, max(0.472 / u_res.y, 0.002)) : vec3(0.0);
  vec3 ink = vec3(0.09, 0.06, 0.10), white = vec3(0.98, 0.95, 0.94);
  vec3 warm = mix(u_accent, vec3(1.0, 0.2, 0.35), 0.35);

  if (isBody(12.0)) {
    vec4 source = picture(lp.xy);
    vec3 col = u_accent;
    if (front && n.z > 0.35)
      col = (source.a - 0.5) * 1.2 > -0.012 ? (u_alert > 0.5 ? u_accent : white) : source.rgb;
    col *= (0.62 + 0.5 * pow(diffuse, 1.2) + pow(shine, 30.0) * 0.18) * (1.0 - u_dim * 0.4);
    col = mix(col, warm, step(dither + 0.02, f.z * 0.9));
    if (u_own.w > 0.5) col = floor(clamp(col, 0.0, 1.0) * 5.0 + dither * 0.98) / 5.0;
    col = mix(mix(col, ink, step(0.5, f.x)), vec3(1.0), step(0.5, f.y));
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  // Markings: the mushroom's pale stem and spots, the bot's dark screen.
  float pale = 0.0;
  if (isBody(9.0)) {
    vec2 s = lp.xy - vec2(u_turn.x * 0.1, 0.0);
    float spots = min(min(length(s - vec2(-0.3, 0.42)) - 0.13, length(s - vec2(0.26, 0.52)) - 0.1),
                      min(length(s - vec2(0.5, 0.24)) - 0.09, length(s - vec2(0.04, 0.24)) - 0.08));
    pale = lp.y < 0.03 ? 0.34 : (front && spots < 0.0 ? 0.7 : 0.0);
  }
  bool glass = isBody(8.0) && front && n.z > 0.6 &&
               box(lp.xy - vec2(0.0, -0.02), vec2(0.5, 0.32), 0.1) < 0.0;

  float flow = fbm(lp.xy * 2.1 + vec2(u_time * 0.14, -u_time * 0.1) + fbm(lp.xy * 2.0 + u_time * 0.12));
  float shade = mix(0.72, 1.0, smoothstep(-0.8, 0.1, lp.y));
  float tone = pow(diffuse, 1.5) * 1.02 * shade + pow(shine, 14.0) * 0.5 +
               (flow - 0.48) * (0.35 + 0.55 * u_energy) - rim * 0.12 + pale;
  float level = floor(clamp(tone * (1.0 - u_dim * 0.4), 0.0, 1.0) * 2.85 + dither * 0.98);
  vec3 deep = mix(u_accent * 0.34, vec3(0.17, 0.12, 0.34), 0.3);
  vec3 pastel = mix(u_accent, vec3(1.0, 0.96, 0.98), 0.52);
  vec3 col = level < 0.5 ? deep : (level < 1.5 ? u_accent : (level < 2.5 ? pastel : white));
  col = mix(col, warm, step(dither + 0.02, f.z * 0.9));
  if (glass) {
    col = mix(ink, u_accent * 0.45, step(dither + 0.55, diffuse * 0.8));
    col = mix(col, mix(pastel, white, 0.6), step(0.5, f.x));
  } else {
    col = mix(mix(col, ink, step(0.5, f.x)), vec3(1.0), step(0.5, f.y));
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

export const CHARACTER_VERTEX = `
attribute vec2 a_position;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;
