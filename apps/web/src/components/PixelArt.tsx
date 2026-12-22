import iris from '../../../../design/phosphor/artwork/iris.png';
import layers from '../../../../design/phosphor/artwork/layers.png';
import pages from '../../../../design/phosphor/artwork/pages.png';
import memory from '../../../../design/phosphor/artwork/memory.png';
import type { AvailablePage } from './WorkspaceShell';

type Field = (x: number, y: number) => number;

// Match the ordered dots of the onboarding portrait without a canvas per row.
function threshold(x: number, y: number) {
  let value = 0;
  for (let mask = 8; mask > 0; mask >>= 1) {
    value = value / 4 + ((x ^ y) & mask ? 2 : 0) + (y & mask ? 1 : 0);
  }
  return value / 4;
}

function orb(x: number, y: number) {
  const radius = Math.hypot(x, y) * 1.08;
  return (
    (0.46 - radius) * 2.7 +
    0.064 * Math.sin(x * 19 + y * 9) +
    0.1 * Math.cos(y * 18 - x * 4)
  );
}

const palette = [
  'currentColor',
  'color-mix(in srgb, currentColor 60%, var(--color-ink))',
  'var(--color-ink)',
];

// Group horizontal runs into three reusable paths. Themes only change the ink.
function draw(size: number, field: Field) {
  const paths = palette.map(() => '');
  for (let y = 0; y < size; y++) {
    let start = 0;
    let previous = -1;
    for (let x = 0; x <= size; x++) {
      const value =
        x === size ? 0 : field((x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5);
      const dot = threshold(x, y);
      const tone =
        value * 1.36 < dot + 0.002
          ? -1
          : value > dot * 0.5 + 0.69
            ? 2
            : value > dot * 0.66 + 0.5
              ? 1
              : 0;
      if (tone === previous) continue;
      if (previous >= 0) paths[previous] += `M${start} ${y}h${x - start}`;
      start = x;
      previous = tone;
    }
  }

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${size} ${size}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
    >
      <g transform="translate(0 .5)">
        {paths.map((d, index) => (
          <path key={palette[index]} stroke={palette[index]} d={d} />
        ))}
      </g>
    </svg>
  );
}

export const pixelOrb = draw(18, orb);
const projects = [layers, iris, pages];

export function ProjectMark({ id }: { id: string }) {
  let hash = 0;
  for (let i = 0; i < id.length; i++)
    hash = (Math.imul(hash, 31) + id.charCodeAt(i)) >>> 0;
  return (
    <img src={projects[hash % projects.length]} width={44} height={44} alt="" draggable={false} />
  );
}

const artwork: Partial<Record<AvailablePage, string>> = {
  memory,
  appearance: layers,
  files: pages,
  work: layers,
  skills: iris,
};

export function SettingsArtwork({ page }: { page: AvailablePage }) {
  const src = artwork[page];
  return src ? <img className="settings-artwork" src={src} width={76} height={76} alt="" draggable={false} /> : null;
}
