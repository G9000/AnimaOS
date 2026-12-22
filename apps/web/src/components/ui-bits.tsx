import type { ReactNode } from 'react';
import { Switch as SDKSwitch, SwitchThumb } from '@ui-sdk/react/switch';
import { PhosphorIcon } from './PhosphorIcon';

export const labelCls =
  'mb-1.5 block font-mono text-[12px] font-medium uppercase tracking-[0.14em] text-ink-3';

// Shared button looks live in styles.css (.ui-button).
export const primaryBtnCls = 'ui-button is-primary';

export const ghostBtnCls = 'ui-button';

export function Switch({
  checked,
  onChange,
  label,
  agentConfirmation,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  agentConfirmation: string;
  disabled?: boolean;
}) {
  return (
    <SDKSwitch
      checked={checked}
      aria-label={label}
      data-agent-confirm={agentConfirmation}
      disabled={disabled}
      onCheckedChange={onChange}
    >
      <SwitchThumb />
    </SDKSwitch>
  );
}

/** The way back from a sub-page: a small bordered button with a chevron,
 * named for where it goes. */
export function BackButton({
  children,
  onClick,
  disabled,
  className,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={className ? `back-button ${className}` : 'back-button'}
      disabled={disabled}
      onClick={onClick}
    >
      <PhosphorIcon name="left" />
      <span className="sr-only">Back to</span> {children}
    </button>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h4 className="font-mono text-[12px] font-semibold uppercase tracking-[0.16em] text-ink-3">
      {children}
    </h4>
  );
}

export function ErrorBanner({
  message,
  onDismiss,
  icon,
}: {
  message: string;
  onDismiss?: () => void;
  icon?: ReactNode;
}) {
  return (
    <div className="animate-fade-in flex items-start gap-2.5 rounded-xl border border-danger/25 bg-danger/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-danger">
      <span className="mt-0.5 shrink-0 text-danger">{icon}</span>
      <span className="flex-1 break-words">{message}</span>
      {onDismiss && (
        <button
          onClick={onDismiss}
          className="shrink-0 cursor-pointer text-danger transition hover:text-ink"
          aria-label="Dismiss"
        >
          <PhosphorIcon name="close" />
        </button>
      )}
    </div>
  );
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}
