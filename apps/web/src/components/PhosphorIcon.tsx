import type { SVGProps } from 'react';
import wordmark from '../../../../design/phosphor/brand/anima-wordmark.svg';

const icons = import.meta.glob<string>(
  '../../../../design/phosphor/icons/*.svg',
  {
    eager: true,
    import: 'default',
    query: '?url',
  },
);

export type PhosphorIconName =
  | 'again'
  | 'agents'
  | 'alert'
  | 'at'
  | 'attach'
  | 'bell'
  | 'bolt'
  | 'book'
  | 'calendar'
  | 'channel'
  | 'chart'
  | 'chat'
  | 'check'
  | 'chip'
  | 'clock'
  | 'close'
  | 'code'
  | 'collapse'
  | 'computer'
  | 'computer-small'
  | 'copy'
  | 'doc'
  | 'down'
  | 'download'
  | 'drive'
  | 'expand'
  | 'external'
  | 'eye'
  | 'filter'
  | 'focus'
  | 'folder'
  | 'globe'
  | 'hash'
  | 'history'
  | 'idea'
  | 'image'
  | 'inbox'
  | 'info'
  | 'key'
  | 'key-small'
  | 'left'
  | 'link'
  | 'list'
  | 'lock'
  | 'logs'
  | 'mail'
  | 'memory'
  | 'menu'
  | 'mic'
  | 'moon'
  | 'more'
  | 'off'
  | 'palette'
  | 'pause'
  | 'pencil'
  | 'play'
  | 'plug'
  | 'plus'
  | 'pulse'
  | 'return'
  | 'right'
  | 'rocket'
  | 'search'
  | 'secure'
  | 'send'
  | 'settings'
  | 'share'
  | 'sliders'
  | 'smile'
  | 'snooze'
  | 'spark'
  | 'speaker'
  | 'stop'
  | 'terminal'
  | 'tool'
  | 'trash'
  | 'undo'
  | 'upload'
  | 'user'
  | 'workflow';

type Props = Omit<SVGProps<SVGSVGElement>, 'name'> & {
  name: PhosphorIconName;
  size?: number;
};

const large = new Set<string>([
  'computer',
  'folder',
  'key',
  'memory',
  'spark',
  'user',
]);

export function PhosphorIcon({ name, size, className, ...props }: Props) {
  const glyph =
    (name === 'key' || name === 'computer') && size && size <= 16
      ? `${name}-small`
      : name;
  const grid = glyph === 'down' ? 12 : large.has(glyph) ? 24 : 16;
  const src = icons[`../../../../design/phosphor/icons/${glyph}.svg`];
  return (
    <svg
      width={size ?? grid}
      height={size ?? grid}
      viewBox={`0 0 ${grid} ${grid}`}
      className={className ? `ph-icon ${className}` : 'ph-icon'}
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      <image href={src} width={grid} height={grid} />
    </svg>
  );
}

export function AnimaWordmark({
  className,
  alt = 'Anima',
}: {
  className?: string;
  alt?: string;
}) {
  return (
    <img
      src={wordmark}
      className={className ? `ph-wordmark ${className}` : 'ph-wordmark'}
      alt={alt}
      width={269}
      height={69}
      draggable={false}
    />
  );
}
