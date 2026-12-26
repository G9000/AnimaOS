import type { ReactNode } from 'react';
import { PhosphorIcon, type PhosphorIconName } from '../PhosphorIcon';

/** One line of help under a choice. Errors are announced. */
export function Note({
  icon = 'info',
  tone,
  children,
}: {
  icon?: PhosphorIconName;
  tone?: 'warning' | 'error';
  children: ReactNode;
}) {
  return (
    <p
      className="onboarding__note"
      data-tone={tone}
      role={tone === 'error' ? 'alert' : undefined}
    >
      <PhosphorIcon name={tone ? 'alert' : icon} />
      <span>{children}</span>
    </p>
  );
}
