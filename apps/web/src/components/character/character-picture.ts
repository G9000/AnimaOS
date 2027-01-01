/** Pictures become a square of this many samples. */
export const PICTURE_SIZE = 256;
/** How much of that square the picture fills, leaving room for its rim. */
const ROOM = 0.74;
const SOLID = 110;

export interface PictureBody {
  /** Colour in RGB and the distance to the outline in A, bottom row first. */
  data: Uint8Array;
  /** The picture had a see-through background, so its outline is the body. */
  cut: boolean;
}

/** Distance from every sample to the nearest marked one (Felzenszwalb). */
function distances(marked: Uint8Array, size: number): Float64Array {
  const far = 1e9;
  const grid = Float64Array.from(marked, (value) => (value ? 0 : far));
  const line = new Float64Array(size);
  const apex = new Int32Array(size);
  const edge = new Float64Array(size + 1);
  const pass = (start: number, step: number) => {
    for (let i = 0; i < size; i++) line[i] = grid[start + i * step];
    let k = 0;
    apex[0] = 0;
    edge[0] = -Infinity;
    edge[1] = Infinity;
    for (let q = 1; q < size; q++) {
      let cross: number;
      for (;;) {
        const p = apex[k];
        cross = (line[q] + q * q - line[p] - p * p) / (2 * q - 2 * p);
        if (cross > edge[k]) break;
        k--;
      }
      k++;
      apex[k] = q;
      edge[k] = cross;
      edge[k + 1] = Infinity;
    }
    for (let q = 0, i = 0; q < size; q++) {
      while (edge[i + 1] < q) i++;
      grid[start + q * step] = (q - apex[i]) ** 2 + line[apex[i]];
    }
  };
  for (let x = 0; x < size; x++) pass(x, size);
  for (let y = 0; y < size; y++) pass(y * size, 1);
  return grid.map(Math.sqrt);
}

/** Packs a picture for the shader: 128 is on the outline, less is inside. */
export function packPicture(rgba: Uint8ClampedArray, size: number): Uint8Array {
  const inside = new Uint8Array(size * size);
  const outside = new Uint8Array(size * size);
  for (let i = 0; i < inside.length; i++) {
    inside[i] = rgba[i * 4 + 3] > SOLID ? 1 : 0;
    outside[i] = 1 - inside[i];
  }
  const toShape = distances(inside, size);
  const toGround = distances(outside, size);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const from = y * size + x;
      const to = ((size - 1 - y) * size + x) * 4;
      data.set(rgba.subarray(from * 4, from * 4 + 3), to);
      const signed = ((toShape[from] - toGround[from]) / size) * 1.5;
      data[to + 3] = Math.max(0, Math.min(255, (signed + 0.5) * 255));
    }
  return data;
}

/** More than a few clear samples means a cut-out, not a photo. */
export function isCutOut(rgba: Uint8ClampedArray): boolean {
  let clear = 0;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 40) clear++;
  return clear / (rgba.length / 4) > 0.06;
}

function sampler(size: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Pictures cannot be read here');
  context.imageSmoothingQuality = 'high';
  return context;
}

async function build(src: string): Promise<PictureBody> {
  const image = new Image();
  image.src = src;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!width || !height) throw new Error('The picture is empty');
  const probe = sampler(32);
  probe.drawImage(image, 0, 0, 32, 32);
  const cut = isCutOut(probe.getImageData(0, 0, 32, 32).data);

  const size = PICTURE_SIZE;
  const room = size * ROOM;
  const context = sampler(size);
  // A cut-out is shown whole. A photo fills a round token.
  const scale = (cut ? Math.min : Math.max)(room / width, room / height);
  if (!cut) {
    context.beginPath();
    context.arc(size / 2, size / 2, room / 2, 0, Math.PI * 2);
    context.clip();
  }
  context.drawImage(
    image,
    (size - width * scale) / 2,
    (size - height * scale) / 2,
    width * scale,
    height * scale,
  );
  return {
    data: packPicture(context.getImageData(0, 0, size, size).data, size),
    cut,
  };
}

const bodies = new Map<string, Promise<PictureBody>>();

/** Every place that shows the same picture shares one body. */
export function pictureBody(src: string): Promise<PictureBody> {
  let body = bodies.get(src);
  if (!body) {
    body = build(src);
    bodies.set(src, body);
  }
  return body;
}

export function forgetPictureBody(src: string) {
  bodies.delete(src);
}
