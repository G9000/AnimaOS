import { useEffect, useRef } from 'react';
import {
  slashCommandGroup,
  type SlashCommand,
  type SlashCommandGroup,
} from '../../lib/slash-commands';
import type { ComposerAction } from '../ComposerAdd';
import { PhosphorIcon } from '../PhosphorIcon';

/** The composer's command list (spec §15.3), in sections; the input keeps
 *  focus and moves through it with the arrow keys. */
export function SlashCommandMenu({
  id,
  actions = [],
  commands,
  activeName,
  onPick,
  onAction,
}: {
  id: string;
  /** The + menu's actions, listed above the commands. */
  actions?: readonly ComposerAction[];
  commands: readonly SlashCommand[];
  /** The selected command's name, or `+` and an action's id. */
  activeName: string | null;
  onPick: (command: SlashCommand) => void;
  onAction?: (action: ComposerAction) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!activeName) return;
    // jsdom has no scrollIntoView.
    list.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeName]);

  const sections: { group: SlashCommandGroup; commands: SlashCommand[] }[] =
    [];
  for (const command of commands) {
    const group = slashCommandGroup(command);
    const last = sections[sections.length - 1];
    if (last?.group === group) last.commands.push(command);
    else sections.push({ group, commands: [command] });
  }

  return (
    <div className="slash-menu">
      <ul ref={list} id={id} role="listbox" aria-label="Commands">
        {actions.length > 0 && (
          <li role="presentation">
            <ul role="group" aria-label="Actions">
              {actions.map((action) => (
                <li
                  key={action.id}
                  id={`${id}-+${action.id}`}
                  role="option"
                  aria-selected={activeName === `+${action.id}`}
                  className="slash-menu-option slash-menu-action"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    onAction?.(action);
                  }}
                >
                  <PhosphorIcon name={action.icon} />
                  <span className="slash-menu-label">{action.label}</span>
                  <span className="slash-menu-description">
                    {action.detail}
                  </span>
                </li>
              ))}
            </ul>
          </li>
        )}
        {sections.map(({ group, commands: items }) => (
          <li key={group} role="presentation">
            {sections.length > 1 && (
              <span className="slash-menu-group" aria-hidden>
                {group}
              </span>
            )}
            <ul role="group" aria-label={group}>
              {items.map((command) => (
                <li
                  key={command.name}
                  id={`${id}-${command.name}`}
                  role="option"
                  aria-selected={command.name === activeName}
                  className="slash-menu-option"
                  onMouseDown={(event) => {
                    // Keep focus in the input.
                    event.preventDefault();
                    onPick(command);
                  }}
                >
                  <span className="slash-menu-name">/{command.name}</span>
                  <span className="slash-menu-description">
                    {command.description}
                  </span>
                  {command.placeholder && command.name === activeName && (
                    <span className="slash-menu-args">
                      {command.placeholder}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <footer className="slash-menu-keys" aria-hidden>
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> move
        </span>
        <span>
          <kbd>Tab</kbd> fill in
        </span>
        <span>
          <kbd>Enter</kbd> run
        </span>
        <span>
          <kbd>Esc</kbd> close
        </span>
      </footer>
    </div>
  );
}
