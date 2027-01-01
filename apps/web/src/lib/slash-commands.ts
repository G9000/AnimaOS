import type { Skill, SessionCompactInput } from '@animaos/sdk';
import { parseChatModelCommand } from './chat-model-command';

export type SlashCommandName =
  | 'new'
  | 'clear'
  | 'reset'
  | 'stop'
  | 'rename'
  | 'archive'
  | 'export'
  | 'search'
  | 'model'
  | 'tools'
  | 'review'
  | 'share'
  | 'compact'
  | 'branch'
  | 'fork'
  | 'undo'
  | 'retry'
  | 'usage'
  | 'learn'
  | 'help';

export interface SlashCommand {
  name: string;
  description: string;
  needs?: string;
  placeholder?: string;
  skill?: string;
  turn?: boolean;
  acceptsArgument?: boolean;
  aliasOf?: string;
}

export const MAX_SKILL_COMMAND_DESCRIPTION = 80;
export const SKILL_NOT_IN_TELEGRAM_CHAT =
  'Skills can’t be used in a Telegram chat.';

export const SLASH_COMMANDS: readonly (SlashCommand & {
  name: SlashCommandName;
})[] = [
  { name: 'new', description: 'Return to the main chat' },
  { name: 'stop', description: 'Stop the reply in progress' },
  {
    name: 'rename',
    description: 'Rename this chat',
    needs: 'a title',
    placeholder: '<title>',
  },
  {
    name: 'search',
    description: 'Search your chats',
    needs: 'words to find',
    placeholder: '<words>',
  },
  { name: 'branch', description: 'Continue a copy of this chat' },
  { name: 'fork', description: 'Continue a copy of this chat', aliasOf: 'branch' },
  { name: 'undo', description: 'Open a revision without the latest exchange' },
  { name: 'retry', description: 'Open a revision and edit the latest prompt' },
  { name: 'archive', description: 'Archive or unarchive this chat' },
  { name: 'export', description: 'Download this chat as Markdown' },
  { name: 'share', description: 'Choose who can read this chat' },
  { name: 'model', description: 'Switch this chat’s model, or open model settings', acceptsArgument: true, placeholder: '[inherit | <provider> <model> [effort]]' },
  { name: 'review', description: 'Get a second opinion on the latest reply', acceptsArgument: true, placeholder: '[focus]' },
  { name: 'tools', description: 'Open this agent’s tools in Settings' },
  {
    name: 'compact',
    description: 'Summarize earlier messages to make room',
    placeholder: '[keep 1–100 | focus <topic>]',
    acceptsArgument: true,
  },
  {
    name: 'clear',
    description: 'Clear the main chat; keep your companion and memories',
  },
  {
    name: 'reset',
    description: 'Clear the main chat; keep your companion and memories',
    aliasOf: 'clear',
  },
  {
    name: 'learn',
    description: 'Turn a workflow or source into a reusable skill',
    placeholder: '<workflow or source>',
    turn: true,
  },
  { name: 'usage', description: 'Show usage for this chat and today' },
  { name: 'help', description: 'Show every command' },
];

export const SLASH_COMMAND_GROUPS = [
  'Chat',
  'Model',
  'Context',
  'Help',
  'Skills',
] as const;
export type SlashCommandGroup = (typeof SLASH_COMMAND_GROUPS)[number];

const GROUP_OF: Record<SlashCommandName, SlashCommandGroup> = {
  new: 'Chat',
  stop: 'Chat',
  rename: 'Chat',
  search: 'Chat',
  branch: 'Chat',
  fork: 'Chat',
  undo: 'Chat',
  retry: 'Chat',
  archive: 'Chat',
  export: 'Chat',
  share: 'Chat',
  model: 'Model',
  review: 'Model',
  tools: 'Model',
  compact: 'Context',
  clear: 'Context',
  reset: 'Context',
  learn: 'Context',
  usage: 'Help',
  help: 'Help',
};

export function slashCommandGroup(command: SlashCommand): SlashCommandGroup {
  if (command.skill) return 'Skills';
  return GROUP_OF[command.name as SlashCommandName] ?? 'Skills';
}

export function skillSlashCommands(
  skills: readonly Skill[],
  builtins: readonly SlashCommand[] = SLASH_COMMANDS,
): SlashCommand[] {
  const taken = new Set(builtins.map((command) => command.name));
  return skills
    .filter(
      (skill) =>
        skill.enabled && skill.status === 'active' && !taken.has(skill.slug),
    )
    .map((skill) => ({
      name: skill.slug,
      description: skill.description.slice(0, MAX_SKILL_COMMAND_DESCRIPTION),
      placeholder: '<request>',
      skill: skill.slug,
    }));
}

export interface ParsedSlashCommand {
  command: SlashCommand;
  argument: string;
}

export function parseSlashCommand(
  text: string,
  commands: readonly SlashCommand[] = SLASH_COMMANDS,
): ParsedSlashCommand | null {
  const match = /^\/([a-z0-9][a-z0-9-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  const command = commands.find((item) => item.name === match[1]);
  return command ? { command, argument: (match[2] ?? '').trim() } : null;
}

export function slashSuggestions(
  draft: string,
  commands: readonly SlashCommand[] = SLASH_COMMANDS,
): SlashCommand[] {
  const match = /^\/([a-z0-9-]*)$/.exec(draft);
  if (!match) return [];
  const found = commands.filter((item) => item.name.startsWith(match[1]));
  const names = new Set(found.map((item) => item.name));
  const order = (item: SlashCommand) =>
    SLASH_COMMAND_GROUPS.indexOf(slashCommandGroup(item));
  return found
    .filter((item) => !item.aliasOf || !names.has(item.aliasOf))
    .sort((a, b) => order(a) - order(b));
}

export type SlashCommandHandlers = Partial<
  Record<SlashCommandName, (argument: string) => void>
>;

export function runSlashCommand(
  parsed: ParsedSlashCommand,
  handlers: SlashCommandHandlers,
): string | null {
  const { command, argument } = parsed;
  const handler = command.skill
    ? undefined
    : handlers[command.name as SlashCommandName];
  if (!handler) return `/${command.name} is not available here.`;
  if (command.needs && !argument)
    return `Add ${command.needs} after /${command.name}.`;
  // Why: extra text is refused, not silently dropped.
  if (!command.needs && !command.acceptsArgument && argument)
    return `/${command.name} takes no text.`;
  if (command.name === 'compact') {
    try {
      parseCompactOptions(argument);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
  if (command.name === 'model') {
    try { parseChatModelCommand(argument); }
    catch (error) { return error instanceof Error ? error.message : String(error); }
  }
  handler(argument);
  return null;
}

export function parseCompactOptions(argument: string): SessionCompactInput {
  const text = argument.trim();
  if (!text) return {};
  const keep = /^(?:keep|here)\s+(\d+)$/.exec(text);
  if (keep) {
    const count = Number(keep[1]);
    if (Number.isSafeInteger(count) && count >= 1 && count <= 100)
      return { keepLatestExchanges: count };
  }
  const focus = /^focus\s+([\s\S]+)$/.exec(text)?.[1].trim();
  if (focus && Array.from(focus).length <= 500) return { focus };
  throw new Error(
    'Use /compact, /compact keep 1–100, or /compact focus <topic up to 500 characters>.',
  );
}
