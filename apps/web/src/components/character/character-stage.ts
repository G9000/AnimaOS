import { CHARACTER_FRAGMENT, CHARACTER_VERTEX } from './character-shader';
import { PICTURE_SIZE, type PictureBody } from './character-picture';
import {
  characterPose,
  settlePose,
  speechLevel,
  stillPose,
  type CharacterMood,
  type CharacterPose,
} from './character-pose';

/** What to draw on one canvas now. */
export interface CharacterView {
  /** The body's number in the shader. A picture is `PICTURE_BODY`. */
  body: number;
  /** `#rrggbb` */
  accent: string;
  mood: CharacterMood;
  temperament: number;
  /** Size of one drawn pixel compared with the usual one. */
  grain: number;
  /** Holds one pose, for reduced motion and for marks on buttons. */
  still: boolean;
  /** Naps after the owner has been away for a while. */
  dozes: boolean;
  /** How loud the voice is, when the caller measures it. */
  level?: () => number;
  picture?: PictureBody;
  /** The picture keeps its own colours and sharpness. */
  original?: boolean;
  eyes?: { on: boolean; x: number; y: number };
}

export const PICTURE_BODY = 12;
export const ALERT_COLOR = '#F2B44B';
const LARGEST = 512;
/** Thirty frames a second suits the pixels and halves the work. */
const FRAME_MS = 30;
const NAP_AFTER = 180;
const FOLLOW_FOR = 3;

type Triple = [number, number, number];

interface Actor {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  read: () => CharacterView;
  dirty: boolean;
  mood: CharacterMood | null;
  began: number;
  pose: CharacterPose | null;
  velocity: CharacterPose | null;
  tint: Triple | null;
  blinkAt: number;
  glance: [number, number];
  glanceAt: number;
}

interface Stage {
  gl: WebGLRenderingContext;
  canvas: HTMLCanvasElement;
  at: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  textures: WeakMap<PictureBody, WebGLTexture>;
  empty: WebGLTexture | null;
}

const UNIFORMS = [
  'res',
  'time',
  'energy',
  'body',
  'eye',
  'zoom',
  'blush',
  'dim',
  'alert',
  'accent',
  'turn',
  'look',
  'face',
  'move',
  'picture',
  'own',
] as const;

const actors = new Set<Actor>();
/** One WebGL context draws every character: browsers allow only a few. */
let stage: Stage | null | undefined;
let lost = false;
let frame = 0;
let last = 0;
let clock = 0;
let point: [number, number] | null = null;
let pointAt = -Infinity;
let activeAt = 0;
let listening = false;

function upload(gl: WebGLRenderingContext, data: Uint8Array, size: number) {
  const texture = gl.createTexture();
  const target = gl.TEXTURE_2D;
  gl.bindTexture(target, texture);
  gl.texImage2D(
    target,
    0,
    gl.RGBA,
    size,
    size,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    data,
  );
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

function prepare(canvas: HTMLCanvasElement): Stage | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl', {
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      antialias: false,
    });
  } catch {
    return null;
  }
  const program = gl?.createProgram();
  if (!gl || !program) return null;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, CHARACTER_VERTEX],
    [gl.FRAGMENT_SHADER, CHARACTER_FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const position = gl.getAttribLocation(program, 'a_position');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const at = {} as Stage['at'];
  for (const name of UNIFORMS)
    at[name] = gl.getUniformLocation(program, 'u_' + name);
  return {
    gl,
    canvas,
    at,
    textures: new WeakMap(),
    empty: upload(gl, new Uint8Array(4).fill(255), 1),
  };
}

/** False when this browser cannot draw characters. */
export function characterStageReady(): boolean {
  if (stage !== undefined) return stage !== null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = LARGEST;
  stage = prepare(canvas);
  canvas.addEventListener('webglcontextlost', (event) => {
    // The last frame stays on screen until the browser gives drawing back.
    event.preventDefault();
    lost = true;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    stage = prepare(canvas) ?? stage;
    lost = false;
    redrawAll();
  });
  return stage !== null;
}

function noticeOwner() {
  // Coming back wakes a napping character with a small start.
  if (clock - activeAt > NAP_AFTER)
    for (const actor of actors)
      if (actor.mood === 'asleep' && actor.velocity && actor.read().dozes) {
        actor.velocity.hop = 3.2;
        actor.blinkAt = clock + 0.25;
      }
  activeAt = clock;
}

function onPointer(event: PointerEvent) {
  noticeOwner();
  point = [event.clientX, event.clientY];
  pointAt = clock;
}

let ruler: CanvasRenderingContext2D | null = null;

/** While the owner types, characters read along. */
function onInput(event: Event) {
  noticeOwner();
  const field = event.target;
  if (
    !(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)
  )
    return;
  ruler ??= document.createElement('canvas').getContext('2d');
  if (!ruler) return;
  const box = field.getBoundingClientRect();
  ruler.font = getComputedStyle(field).font;
  const line = field.value.slice(field.value.lastIndexOf('\n') + 1);
  point = [
    box.left + Math.min(box.width, ruler.measureText(line).width),
    box.top + box.height / 2,
  ];
  pointAt = clock;
}

const stillness = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;

function redrawAll() {
  for (const actor of actors) actor.dirty = true;
  wake();
}

function listen(on: boolean) {
  if (on === listening) return;
  listening = on;
  const change = on ? 'addEventListener' : 'removeEventListener';
  window[change]('pointermove', onPointer as EventListener);
  window[change]('keydown', noticeOwner);
  document[change]('input', onInput);
  document[change]('visibilitychange', redrawAll);
  stillness()?.[change]?.('change', redrawAll);
}

function rgb(hex: string): Triple {
  const value = parseInt(hex.slice(1), 16);
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

function lookFrom(actor: Actor, temperament: number, width: number) {
  if (clock > actor.glanceAt) {
    actor.glanceAt = clock + (1.6 + Math.random() * 2.6) / temperament;
    actor.glance =
      Math.random() < 0.45
        ? [0, 0]
        : [Math.random() * 1.6 - 0.8, Math.random() * 0.9 - 0.35];
  }
  if (!point || clock - pointAt > FOLLOW_FOR)
    return { look: actor.glance, following: false };
  const box = actor.canvas.getBoundingClientRect();
  const dx = point[0] - box.left - box.width / 2;
  const dy = box.top + box.height / 2 - point[1];
  const away = Math.hypot(dx, dy) || 1;
  const pull = Math.min(1, away / Math.max(140, width)) / away;
  return { look: [dx * pull, dy * pull] as const, following: true };
}

/** Works out this frame's pose and returns the mood it acts out. */
function act(
  actor: Actor,
  view: CharacterView,
  still: boolean,
  width: number,
  seconds: number,
): CharacterMood {
  const naps =
    view.mood === 'idle' &&
    view.dozes &&
    !still &&
    clock - activeAt > NAP_AFTER;
  const mood = naps ? 'asleep' : view.mood;
  if (actor.mood !== mood) {
    actor.mood = mood;
    actor.began = clock;
  }
  const { temperament } = view;
  if (still) {
    actor.pose = stillPose(mood, temperament);
    actor.velocity = null;
    return mood;
  }
  const target = characterPose(mood, {
    time: clock,
    since: clock - actor.began,
    temperament,
    ...lookFrom(actor, temperament, width),
    level: view.level?.() ?? (mood === 'speaking' ? speechLevel(clock) : 0),
  });
  if (target.arc < 0.5) {
    if (clock > actor.blinkAt + 0.13)
      // Sometimes twice in a row, as people do.
      actor.blinkAt =
        clock +
        (Math.random() < 0.2 ? 0.22 : 2 + (Math.random() * 3) / temperament);
    else if (clock > actor.blinkAt) target.open = 0.04;
  }
  actor.pose ??= { ...target };
  actor.velocity ??= Object.fromEntries(
    Object.keys(target).map((key) => [key, 0]),
  ) as unknown as CharacterPose;
  settlePose(actor.pose, actor.velocity, target, seconds);
  return mood;
}

/** Bigger places use bigger pixels, so the dots stay visible. */
function cellSize(view: CharacterView, width: number): number {
  if (view.picture && view.original)
    return 1 / Math.min(window.devicePixelRatio || 1, 2);
  if (width < 60) return 1;
  return (width < 110 ? 1 : width < 200 ? 1.5 : 2) * view.grain;
}

function draw(
  { gl, canvas, at, textures, empty }: Stage,
  actor: Actor,
  view: CharacterView,
  still: boolean,
  width: number,
  seconds: number,
) {
  const mood = act(actor, view, still, width, seconds);
  const pose = actor.pose!;
  const small = width < 60;
  const size = Math.max(
    1,
    Math.min(LARGEST, Math.round(width / cellSize(view, width))),
  );
  if (actor.canvas.width !== size)
    actor.canvas.width = actor.canvas.height = size;
  const goal = rgb(mood === 'needs' ? ALERT_COLOR : view.accent);
  const from = still ? null : actor.tint;
  const tint = from
    ? (goal.map((value, i) => from[i] + (value - from[i]) * 0.2) as Triple)
    : goal;
  actor.tint = tint;

  let texture = empty;
  if (view.picture) {
    texture = textures.get(view.picture) ?? null;
    if (!texture) {
      texture = upload(gl, view.picture.data, PICTURE_SIZE);
      if (texture) textures.set(view.picture, texture);
    }
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.viewport(0, 0, size, size);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform1i(at.picture, 0);
  gl.uniform2f(at.res, size, size);
  gl.uniform1f(at.time, still ? 4 : clock);
  gl.uniform1f(at.energy, pose.energy);
  gl.uniform1f(at.body, view.body);
  // Small characters get bigger eyes and less empty space around them.
  gl.uniform1f(at.eye, small ? 1.5 : width < 120 ? 1.28 : 1.12);
  gl.uniform1f(at.zoom, small ? 0.8 : 1);
  gl.uniform3f(at.accent, ...tint);
  gl.uniform3f(at.turn, pose.yaw, pose.pitch, pose.roll);
  gl.uniform2f(at.look, pose.lookX, pose.lookY);
  gl.uniform4f(at.face, pose.open, pose.arc, pose.curve, pose.mouth);
  gl.uniform4f(
    at.move,
    pose.squash,
    pose.hop * (small ? 0.4 : 1),
    pose.tip,
    pose.lift,
  );
  gl.uniform1f(at.blush, pose.blush);
  gl.uniform1f(at.dim, pose.dim);
  gl.uniform1f(at.alert, mood === 'needs' ? 1 : 0);
  gl.uniform4f(
    at.own,
    view.eyes?.on ? 1 : 0,
    view.eyes?.x ?? 0,
    view.eyes?.y ?? 0,
    view.original ? 0 : 1,
  );
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  actor.context.clearRect(0, 0, size, size);
  actor.context.drawImage(
    canvas,
    0,
    canvas.height - size,
    size,
    size,
    0,
    0,
    size,
    size,
  );
}

function tick(now: number) {
  frame = 0;
  if (!stage || lost || document.hidden) return;
  last ||= now - FRAME_MS;
  const passed = now - last;
  if (passed < FRAME_MS) {
    wake();
    return;
  }
  last = now;
  // The clock keeps real time across a pause; the springs do not.
  clock += passed / 1000;
  const seconds = Math.min(0.05, passed / 1000);
  const quiet = stillness()?.matches ?? false;
  let moving = false;
  for (const actor of actors) {
    const view = actor.read();
    const still = view.still || quiet;
    if (still && !actor.dirty) continue;
    // Hidden places wait for the size change that shows them.
    const width = actor.canvas.clientWidth;
    if (!width) continue;
    draw(stage, actor, view, still, width, seconds);
    actor.dirty = false;
    moving ||= !still;
  }
  if (moving) wake();
}

function wake() {
  if (!frame && actors.size && !lost && !document.hidden)
    frame = requestAnimationFrame(tick);
}

/** Keeps a character on a canvas until `leave` is called. */
export function showCharacter(
  canvas: HTMLCanvasElement,
  read: () => CharacterView,
): { redraw: () => void; leave: () => void } | null {
  const context = characterStageReady() ? canvas.getContext('2d') : null;
  if (!context) return null;
  const actor: Actor = {
    canvas,
    context,
    read,
    dirty: true,
    mood: null,
    began: 0,
    pose: null,
    velocity: null,
    tint: null,
    blinkAt: clock + 1 + Math.random() * 3,
    glance: [0, 0],
    glanceAt: 0,
  };
  const redraw = () => {
    actor.dirty = true;
    wake();
  };
  actors.add(actor);
  listen(true);
  const sizes =
    typeof ResizeObserver === 'function' ? new ResizeObserver(redraw) : null;
  sizes?.observe(canvas);
  redraw();
  return {
    redraw,
    leave() {
      sizes?.disconnect();
      actors.delete(actor);
      if (actors.size) return;
      cancelAnimationFrame(frame);
      frame = 0;
      listen(false);
    },
  };
}
