import type { ReactNode } from 'react';
import { PhosphorIcon } from '../PhosphorIcon';

/** One radio choice, as a full-width row. */
export function Choice({
  name,
  checked,
  onChange,
  title,
  summary,
  icon,
}: {
  name: string;
  checked: boolean;
  onChange(): void;
  title: ReactNode;
  summary: string;
  icon: ReactNode;
}) {
  return (
    <label className="onboarding__option">
      <input type="radio" name={name} checked={checked} onChange={onChange} />
      <span className="onboarding__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="onboarding__option-text">
        <span className="onboarding__option-title">{title}</span>
        <span className="onboarding__option-desc">{summary}</span>
      </span>
      <span className="onboarding__mark" aria-hidden="true">
        <PhosphorIcon name="check" />
      </span>
    </label>
  );
}
