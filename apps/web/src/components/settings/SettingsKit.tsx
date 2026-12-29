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

/** True inside `SettingsRows`: a section there is one opening row. */
const AsRow = createContext(false);

/**
 * The building blocks every settings page shares, so they read alike: a
 * section is a short title and one line of description, with its one action
 * on the right, then a card of rows. A row puts what a setting is on the
 * left and its control on the right; a row with more to it opens in place.
 * Styles live in settings-kit.css.
 */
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
  /** How it stands now, for a section shown as one row of `SettingsRows`. */
  now?: ReactNode;
  defaultOpen?: boolean;
  /** A word or two at the end of the title line, such as whose this is. */
  note?: ReactNode;
  /** The section's one action (Add, New…), beside the title. */
  action?: ReactNode;
  children?: ReactNode;
  /** The heading's id, for aria-labelledby. */
  id?: string;
  /** Links and the page list reach it at `#/<page>/<part>`. */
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

/** A bordered group of rows; rows are divided by hairlines. */
export function SettingsCard({
  children,
  className = '',
  as: Tag = 'div',
  label,
}: {
  children: ReactNode;
  className?: string;
  as?: 'div' | 'ul' | 'ol';
  /** Names a list for assistive tech. */
  label?: string;
}) {
  return (
    <Tag className={`sk-card ${className}`.trim()} aria-label={label}>
      {children}
    </Tag>
  );
}

/** One setting: what it is on the left, its control on the right. Extra
 *  content (details, an editor) goes under it, full width. */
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

/** A card whose sections are one opening row each, so a page lists what can
 *  be set and opens one thing at a time. */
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

/** One of a few values, side by side. */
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
  /** Null when it is none of them. */
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
  /** An agent can neither see nor set it, such as what it may do itself. */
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

/** A row with more to it: what it is now, and the rest when opened. The rest
 *  loads the first time it opens and then stays, so nothing typed is lost;
 *  `eager` rows, whose rest is small, have it ready. */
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
  /** A service's own logo; plain rows have none. */
  icon?: ReactNode;
  description?: ReactNode;
  value?: ReactNode;
  /** Usable without opening the row, such as its switch. */
  control?: ReactNode;
  children: ReactNode;
  /** Links reach it at `#/<page>/<part>`, and open it. */
  part?: string;
  className?: string;
  as?: 'div' | 'li' | 'section';
  defaultOpen?: boolean;
  eager?: boolean;
  /** What opening it does, in a word, in place of the arrow: Connect. */
  cue?: string;
  /** Rows that share a group open one at a time. */
  group?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const [opened, setOpened] = useState(defaultOpen);
  const details = useRef<HTMLDetailsElement>(null);
  // An incoming alert may reveal a row. Resolving it must not close an editor.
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
          // A row inside this one opening is not this one opening.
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

/** One line inside an opened row: what it is, and its value or control. */
export function SettingsLine({
  label,
  description,
  children,
  as: Tag = 'div',
}: {
  label: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** `label` when the line holds one form control. */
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

/** What a card says when it has nothing to list yet. */
export function SettingsEmpty({ children }: { children: ReactNode }) {
  return <p className="sk-empty">{children}</p>;
}
