import {
  SegmentedControl,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { PhosphorIcon, type PhosphorIconName } from '../PhosphorIcon';

const AsRow = createContext(false);

export function SettingsSection({
  title,
  description,
  now,
  defaultOpen,
  note,
  action,
  children,
  id,
  part,
  className = '',
}: {
  title: ReactNode;
  description?: ReactNode;
  now?: ReactNode;
  defaultOpen?: boolean;
  note?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  id?: string;
  part?: string;
  className?: string;
}) {
  const ownId = useId();
  const headingId = id ?? ownId;
  if (useContext(AsRow))
    return (
      <SettingsMore
        title={title}
        headingId={headingId}
        value={now}
        defaultOpen={defaultOpen}
        part={part}
        className={className}
        eager
      >
        {description && <p className="sk-note">{description}</p>}
        {action && <div className="sk-section-action">{action}</div>}
        {children}
      </SettingsMore>
    );
  return (
    <section
      id={part && `settings-${part}`}
      className={`sk-section ${className}`.trim()}
      aria-labelledby={headingId}
    >
      <div className="sk-section-head">
        <div className="sk-section-text">
          <h2
            id={headingId}
            className="sk-section-title"
            tabIndex={part ? -1 : undefined}
          >
            {title}
          </h2>
          {description && <p className="sk-section-desc">{description}</p>}
        </div>
        {note && <small className="sk-section-note">{note}</small>}
        {action && <div className="sk-section-action">{action}</div>}
      </div>
      {children}
    </section>
  );
}

export function SettingsCard({
  children,
  className = '',
  as: Tag = 'div',
  label,
}: {
  children: ReactNode;
  className?: string;
  as?: 'div' | 'ul' | 'ol';
  label?: string;
}) {
  return (
    <Tag className={`sk-card ${className}`.trim()} aria-label={label}>
      {children}
    </Tag>
  );
}

export function SettingsRow({
  title,
  icon,
  description,
  value,
  part,
  control,
  children,
  className = '',
  as: Tag = 'div',
}: {
  title: ReactNode;
  icon?: PhosphorIconName;
  description?: ReactNode;
  value?: ReactNode;
  part?: string;
  control?: ReactNode;
  children?: ReactNode;
  className?: string;
  as?: 'div' | 'li' | 'label';
}) {
  return (
    <Tag
      className={`sk-row ${className}`.trim()}
      id={part && `settings-${part}`}
      tabIndex={part && !control ? -1 : undefined}
    >
      <div className="sk-row-main">
        <div className="sk-row-text">
          {icon && <PhosphorIcon name={icon} size={16} />}
          <span className="sk-row-title">{title}</span>
          {description && <span className="sk-row-desc">{description}</span>}
        </div>
        {value != null && <span className="sk-row-value">{value}</span>}
        {control && <div className="sk-row-control">{control}</div>}
      </div>
      {children}
    </Tag>
  );
}

export function SettingsRows({
  children,
  label,
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <div
      className="sk-card"
      role={label ? 'group' : undefined}
      aria-label={label}
    >
      <AsRow.Provider value>{children}</AsRow.Provider>
    </div>
  );
}

export function SettingsChoice<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
  ownerOnly,
}: {
  label: string;
  options: readonly { value: T; label: string; tone?: string }[];
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
  ownerOnly?: boolean;
}) {
  return (
    <SegmentedControl<T>
      className="sk-segmented"
      aria-label={label}
      data-agent-hidden={ownerOnly || undefined}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      {options.map((option) => (
        <SegmentedControlItem
          key={option.value}
          value={option.value}
          data-tone={option.tone}
        >
          {option.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

export function SettingsMore({
  title,
  headingId,
  icon,
  description,
  value,
  control,
  children,
  part,
  className = '',
  as: Tag = headingId ? 'section' : 'div',
  defaultOpen = false,
  eager = false,
  cue,
  group,
  onOpenChange,
}: {
  title: ReactNode;
  headingId?: string;
  icon?: ReactNode;
  description?: ReactNode;
  value?: ReactNode;
  control?: ReactNode;
  children: ReactNode;
  part?: string;
  className?: string;
  as?: 'div' | 'li' | 'section';
  defaultOpen?: boolean;
  eager?: boolean;
  cue?: string;
  group?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const [opened, setOpened] = useState(defaultOpen);
  const details = useRef<HTMLDetailsElement>(null);
  // Why: resolving an alert must not close an editor the owner has open.
  useLayoutEffect(() => {
    if (defaultOpen && details.current) details.current.open = true;
  }, [defaultOpen]);
  return (
    <Tag
      className={`sk-row sk-more ${className}`.trim()}
      aria-labelledby={headingId}
    >
      <details
        ref={details}
        id={part && `settings-${part}`}
        name={group}
        onToggle={(event) => {
          // Why: toggle also arrives from rows nested inside this one.
          if (event.target !== event.currentTarget) return;
          const { open } = event.currentTarget;
          if (open) setOpened(true);
          onOpenChange?.(open);
        }}
      >
        <summary>
          {icon && <span className="sk-more-icon">{icon}</span>}
          <div className="sk-row-text">
            {headingId ? (
              <h2 id={headingId} className="sk-row-title">
                {title}
              </h2>
            ) : (
              <span className="sk-row-title">{title}</span>
            )}
            {description && <span className="sk-row-desc">{description}</span>}
          </div>
          {value != null && <span className="sk-row-value">{value}</span>}
          {cue && <span className="sk-more-cue">{cue}</span>}
          <PhosphorIcon name="down" />
        </summary>
        <div className="sk-more-body">
          {(eager || opened) && (
            <AsRow.Provider value={false}>{children}</AsRow.Provider>
          )}
        </div>
      </details>
      {control && <div className="sk-row-control">{control}</div>}
    </Tag>
  );
}

export function SettingsLine({
  label,
  description,
  children,
  as: Tag = 'div',
}: {
  label: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  as?: 'div' | 'li' | 'label';
}) {
  return (
    <Tag className="sk-line">
      <span className="sk-line-text">
        <span>{label}</span>
        {description && <small>{description}</small>}
      </span>
      {children}
    </Tag>
  );
}

export function SettingsEmpty({ children }: { children: ReactNode }) {
  return <p className="sk-empty">{children}</p>;
}
