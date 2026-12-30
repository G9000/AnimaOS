import type { SVGProps } from 'react';
import { PhosphorIcon, type PhosphorIconName } from './PhosphorIcon';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function icon(name: PhosphorIconName) {
  return function Icon(props: IconProps) {
    return <PhosphorIcon {...props} name={name} />;
  };
}

function base({ size = 16, ...props }: IconProps, path: React.ReactNode) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...props}
    >
      {path}
    </svg>
  );
}

export const SendIcon = icon('send');
export const StopIcon = icon('stop');
export const XIcon = icon('close');
export const TrashIcon = icon('trash');
export const SparkIcon = icon('spark');
export const ClockIcon = icon('clock');
export const HistoryIcon = icon('history');
export const SearchIcon = icon('search');
export const BoltIcon = icon('bolt');
export const ChevronIcon = icon('down');
export const AlertIcon = icon('alert');
export const PlusIcon = icon('plus');
export const AgentsIcon = icon('agents');
export const InboxIcon = icon('inbox');
export const PaperclipIcon = icon('attach');
export const BellIcon = icon('bell');
export const CheckIcon = icon('check');
export const HashIcon = icon('hash');
export const TelegramIcon = (p: IconProps) =>
  base(p, <path d="M22 2 11 13M22 2l-7 20-4-9-9-4z" />);
export const SnoozeIcon = icon('snooze');
export const BrainIcon = icon('memory');
export const FolderIcon = icon('folder');
export const ArrowRightIcon = icon('right');
export const ReturnKeyIcon = icon('return');
export const PlayIcon = icon('play');
export const PauseIcon = icon('pause');
export const DownloadIcon = icon('download');
export const RefreshIcon = icon('again');
export const ExternalLinkIcon = icon('external');
export const CodeIcon = icon('code');
export const MaximizeIcon = icon('expand');
export const MinimizeIcon = icon('collapse');
export const AtSignIcon = icon('at');
export const CopyIcon = icon('copy');
