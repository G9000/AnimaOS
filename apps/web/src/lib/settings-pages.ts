import type { PhosphorIconName } from '../components/PhosphorIcon';

/** One part of a Settings page, reached at `#/<page>/<id>`. */
export interface SettingsPart {
  id: string;
  label: string;
}

export interface SettingsPageInfo {
  id: SettingsPageId;
  label: string;
  icon: PhosphorIconName;
  /** Under "Advanced" in the page list. */
  advanced?: boolean;
  /** The parts the page list names under the open page. */
  parts?: readonly SettingsPart[];
}

export const SETTINGS_PAGE_IDS = [
  'you',
  'memory',
  'permissions',
  'connections',
  'automations',
  'work',
  'models',
  'system',
] as const;
export type SettingsPageId = (typeof SETTINGS_PAGE_IDS)[number];

/** Everything the owner can set, in eight pages named by what they are for. */
export function settingsPages(agentName: string): readonly SettingsPageInfo[] {
  return [
    {
      id: 'you',
      label: `You and ${agentName}`,
      icon: 'user',
      parts: [
        { id: 'agent', label: agentName },
        { id: 'voice', label: 'Voice' },
        { id: 'look', label: 'Look' },
        { id: 'notifications', label: 'Notifications' },
      ],
    },
    { id: 'memory', label: 'Memory', icon: 'memory' },
    { id: 'permissions', label: 'Permissions', icon: 'secure' },
    { id: 'connections', label: 'Connections', icon: 'plug' },
    { id: 'automations', label: 'Automations', icon: 'calendar' },
    { id: 'work', label: 'Work', icon: 'list' },
    {
      id: 'models',
      label: 'Model and skills',
      icon: 'chip',
      advanced: true,
      parts: [
        { id: 'model', label: 'Model' },
        { id: 'skills', label: 'Skills' },
      ],
    },
    {
      id: 'system',
      label: 'System',
      icon: 'pulse',
      advanced: true,
      parts: [
        { id: 'cost', label: 'Cost' },
        { id: 'runs', label: 'Where it runs' },
        { id: 'log', label: 'Log' },
      ],
    },
  ];
}

export function isSettingsPage(page: string | null): page is SettingsPageId {
  return (SETTINGS_PAGE_IDS as readonly (string | null)[]).includes(page);
}

/** Settings a search can jump to that are not pages themselves. */
export const SETTINGS_SHORTCUTS: readonly {
  title: string;
  description: string;
  page: SettingsPageId;
  section: string;
}[] = [
  {
    title: 'Theme, accent and text size',
    description: 'How the app looks',
    page: 'you',
    section: 'look',
  },
  {
    title: 'Workspace name and picture',
    description: 'What heads the agent list',
    page: 'you',
    section: 'workspace',
  },
  {
    title: 'Voice and microphone',
    description: 'Talking and dictation',
    page: 'you',
    section: 'voice',
  },
  {
    title: 'Notifications',
    description: 'When you are elsewhere',
    page: 'you',
    section: 'notifications',
  },
  {
    title: 'Project rules',
    description: 'AGENTS.md and other rules it follows',
    page: 'you',
    section: 'rules',
  },
  {
    title: 'Save memories to a file',
    description: 'Keep a copy',
    page: 'memory',
    section: 'copy',
  },
  {
    title: 'Tools',
    description: 'What the agent can use at all',
    page: 'permissions',
    section: 'tools',
  },
  {
    title: 'Step by step work',
    description: 'Work in steps, with your OK',
    page: 'automations',
    section: 'steps',
  },
  {
    title: 'Email drafts',
    description: 'Written, not sent',
    page: 'work',
    section: 'drafts',
  },
  {
    title: 'Files',
    description: 'The workspace folder',
    page: 'work',
    section: 'files',
  },
  {
    title: 'Skills',
    description: 'What it has learned to do',
    page: 'models',
    section: 'skills',
  },
  {
    title: 'Cost and limit',
    description: 'Spending this month',
    page: 'system',
    section: 'cost',
  },
  {
    title: 'Log',
    description: 'What happened under the hood',
    page: 'system',
    section: 'log',
  },
];
