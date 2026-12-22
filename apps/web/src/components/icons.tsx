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
export const GearIcon = icon('settings');
export const XIcon = icon('close');
export const TrashIcon = icon('trash');
export const SparkIcon = icon('spark');
export const PulseIcon = icon('pulse');
export const ClockIcon = icon('clock');
export const HistoryIcon = icon('history');
export const SearchIcon = icon('search');
export const BoltIcon = icon('bolt');
export const ChevronIcon = icon('down');
export const AlertIcon = icon('alert');
export const ChipIcon = icon('chip');
export const PlusIcon = icon('plus');
export const ShieldIcon = icon('secure');
export const AgentsIcon = icon('agents');
export const LogIcon = icon('logs');
export const HeartIcon = icon('pulse');
export const InboxIcon = icon('inbox');
export const ChartIcon = icon('chart');
export const MicIcon = icon('mic');
export const PaperclipIcon = icon('attach');
export const BellIcon = icon('bell');
export const CheckIcon = icon('check');
export const HashIcon = icon('hash');
export const TelegramIcon = (p: IconProps) =>
  base(p, <path d="M22 2 11 13M22 2l-7 20-4-9-9-4z" />);
export const SnoozeIcon = icon('snooze');
export const UserRoundIcon = icon('user');
export const ShieldCheckIcon = icon('secure');
export const PuzzleIcon = icon('plug');
export const BrainIcon = icon('memory');
export const BlocksIcon = icon('workflow');
export const LinkIcon = icon('link');
export const CalendarClockIcon = icon('calendar');
export const ListChecksIcon = icon('list');
export const FolderIcon = icon('folder');
export const ServerIcon = icon('computer-small');
export const ScrollTextIcon = icon('logs');
export const HardDriveIcon = icon('drive');
export const KeyRoundIcon = icon('key');
export const MoonIcon = icon('moon');
export const SlidersIcon = icon('sliders');
export const RocketIcon = icon('rocket');
export const EyeIcon = icon('eye');
export const PencilIcon = icon('pencil');
export const TerminalIcon = icon('terminal');
export const GlobeIcon = icon('globe');
export const ArrowRightIcon = icon('right');
export const ReturnKeyIcon = icon('return');
export const PlayIcon = icon('play');
export const PauseIcon = icon('pause');
export const SquareDotIcon = (p: IconProps) =>
  base(
    p,
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="12" cy="12" r="1" />
    </>,
  );
export const SquareIcon = (p: IconProps) =>
  base(p, <rect x="3" y="3" width="18" height="18" rx="2" />);
export const DownloadIcon = icon('download');
export const RefreshIcon = icon('again');
export const ExternalLinkIcon = icon('external');
export const CodeIcon = icon('code');
export const MaximizeIcon = icon('expand');
export const MinimizeIcon = icon('collapse');
export const AtSignIcon = icon('at');
export const CopyIcon = icon('copy');
