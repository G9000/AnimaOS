import type { PhosphorIconName } from '../components/PhosphorIcon';

export const SETTINGS_GROUPS = ['Personal', 'Workspace', 'Advanced'] as const;

export const PERSONAL_TABS = [
  { id: 'agent', label: 'Profile', parts: [] },
  {
    id: 'voice',
    label: 'Voice',
    parts: [
      'engine',
      'read-aloud',
      'microphone',
      'language',
      'push-to-talk',
      'dictation',
      'live-voice',
    ],
  },
  {
    id: 'look',
    label: 'Look',
    parts: [
      'theme',
      'accent',
      'text-size',
      'spacing',
      'workspace',
      'replies',
      'chat',
    ],
  },
  { id: 'notifications', label: 'Notifications', parts: ['connected-apps'] },
] as const;

export type PersonalTab = (typeof PERSONAL_TABS)[number]['id'];

export function personalTab(section?: string): PersonalTab {
  return (
    PERSONAL_TABS.find(
      ({ id, parts }) =>
        section === id || parts.some((part) => section === part),
    )?.id ?? 'agent'
  );
}

export interface SettingsPageInfo {
  id: SettingsPageId;
  label: string;
  icon: PhosphorIconName;
  parts?: readonly { id: string; label: string }[];
  group: (typeof SETTINGS_GROUPS)[number];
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
      parts: PERSONAL_TABS,
      icon: 'user',
      group: 'Personal',
    },
    { id: 'memory', label: 'Memory', icon: 'memory', group: 'Personal' },
    {
      id: 'permissions',
      label: 'Permissions',
      icon: 'secure',
      group: 'Workspace',
    },
    {
      id: 'connections',
      label: 'Connections',
      icon: 'plug',
      group: 'Workspace',
    },
    {
      id: 'automations',
      label: 'Automations',
      icon: 'calendar',
      group: 'Workspace',
    },
    { id: 'work', label: 'Work', icon: 'list', group: 'Workspace' },
    {
      id: 'models',
      label: 'Model and skills',
      parts: [
        { id: 'model', label: 'Model' },
        { id: 'skills', label: 'Skills' },
      ],
      icon: 'chip',
      group: 'Advanced',
    },
    {
      id: 'system',
      label: 'System',
      icon: 'pulse',
      group: 'Advanced',
      parts: [
        { id: 'cost', label: 'Cost' },
        { id: 'runs', label: 'Where it runs' },
        { id: 'log', label: 'Activity log' },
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
  keywords?: string;
  page: SettingsPageId;
  section: string;
}[] = [
  {
    title: 'Theme, accent and text size',
    description: 'How the app looks',
    keywords: 'appearance',
    page: 'you',
    section: 'look',
  },
  {
    title: 'Rich replies',
    description: 'Math, diagrams and code in chat',
    keywords:
      'chat rendering markdown math formulas equations LaTeX Mermaid diagrams code wrap line numbers',
    page: 'you',
    section: 'replies',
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
    keywords: 'alerts sound approvals scheduled work',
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
    keywords: 'export backup download',
    page: 'memory',
    section: 'copy',
  },
  {
    title: 'Tools',
    description: 'What the agent can use at all',
    keywords: 'built-in tools',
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
    keywords: 'installed skills',
    page: 'models',
    section: 'skills',
  },
  {
    title: 'Cost and limit',
    description: 'Spending this month',
    keywords: 'usage subscription',
    page: 'system',
    section: 'cost',
  },
  {
    title: 'Activity log',
    description: 'Recent events and errors',
    page: 'system',
    section: 'log',
  },
];

type SearchEntry = readonly [section: string, title: string, keywords?: string];

// Keep the global command list short. Search inside Settings also finds individual rows.
const ROWS: Record<SettingsPageId, readonly SearchEntry[]> = {
  you: [
    [
      'profile',
      'Edit profile',
      'agent name picture avatar icon character mascot body eyes orb style',
    ],
    ['owner', 'Your name', 'what it calls you'],
    ['purpose', 'What it is for', 'helper purpose bio'],
    [
      'tone',
      'Personality',
      'tone helpful playful straight talker own words grow change over time jokes habits picked up',
    ],
    ['lead', 'How much it takes the lead', 'quiet balanced driven initiative'],
    ['personality', 'Personal instructions', 'SOUL.md prompt'],
    ['context', 'Shared context', 'M.O.T.H.E.R garden'],
    [
      'delete',
      'Manage agent',
      'start over reset delete archive restore resume cleanup',
    ],
    ['engine', 'Voice engine', 'Ming Kokoro browser read aloud'],
    ['read-aloud', 'Read replies aloud', 'reading playback'],
    [
      'microphone',
      'Microphone',
      'input audio device Whisper Base download install offline speech transcription',
    ],
    ['language', 'Spoken language', 'dictation'],
    ['push-to-talk', 'Push to talk', 'recording'],
    [
      'dictation',
      'More voice options',
      'speech dictation transcription local spelling dictionary',
    ],
    [
      'live-voice',
      'MiniCPM Live',
      'voice talk GPU acceleration local conversation hands-free share screen window tab vision',
    ],
    ['theme', 'Theme', 'appearance light dark system'],
    ['accent', 'Accent', 'color colour pink lavender sage amber'],
    ['text-size', 'Text size', 'font large'],
    ['spacing', 'Spacing', 'compact comfortable'],
    [
      'chat',
      'More about the chat',
      'motion character orb work steps tools timing advanced input plan model',
    ],
    ['connected-apps', 'Connected apps', 'away from this computer'],
  ],
  memory: [
    ['about', 'About you', 'remember memories'],
    ['notes', 'Agent notes'],
    ['manage', 'Manage memories', 'replaced'],
  ],
  permissions: [
    ['access', 'Permission mode', 'access level security'],
    ['specific', 'Specific permissions', 'browser desktop files web search'],
    ['rules', 'What it may do', 'approval rules'],
    ['smart-check', 'Smart check'],
    ['capabilities', 'Every tool', 'capabilities'],
    ['readiness', 'Tools for this chat', 'readiness'],
    ['exceptions', 'Your exceptions'],
    ['decisions', 'Recent decisions', 'approvals'],
  ],
  connections: [
    ['google', 'Google', 'Gmail email Calendar Drive'],
    ['microsoft', 'Microsoft 365', 'Office Outlook OneDrive'],
    ['telegram', 'Telegram'],
    ['discord', 'Discord'],
    ['email', 'Other email', 'IMAP'],
    ['search', 'Search your accounts', 'connected search'],
    ['servers', 'Tool servers', 'MCP'],
    ['bundles', 'Bundles'],
    ['sign-in', 'Sign-in settings', 'OAuth'],
  ],
  automations: [
    ['schedule', 'On a schedule', 'recurring time repeat routines'],
  ],
  work: [
    ['tasks', 'Tasks'],
    ['runs', 'Background jobs'],
    ['goals', 'Goals'],
  ],
  models: [
    ['primary', 'Main model', 'provider OpenAI'],
    ['fallbacks', 'Fallback models'],
    ['side-model', 'Side-task model', 'side tasks'],
    ['second-opinion', 'Second opinion', 'check review answer'],
    ['api-keys', 'API keys', 'credentials'],
    ['helpers', 'Helpers', 'delegation limits'],
    ['routes', 'Routes'],
    ['import', 'Import a skill', 'SKILL.md'],
    ['learning', 'How it learns'],
    ['tests', 'Try changes on sample tasks'],
  ],
  system: [
    ['health', 'Health', 'status'],
    ['limit', 'Monthly limit', 'budget spending cost'],
    ['updates', 'The Anima app', 'updates version autostart restart'],
    ['runs', 'Where it runs', 'computer workspace commands'],
    ['terminal', 'From a terminal', 'CLI'],
    ['memory-search', 'Memory search', 'index'],
  ],
};

export function findSettings(
  query: string,
  pages: readonly SettingsPageInfo[],
  {
    workspace,
    helper,
    live,
  }: { workspace: boolean; helper: boolean; live: boolean },
) {
  const words = query.toLowerCase().trim().split(/\s+/);
  const matches = pages.flatMap(({ id: page, label, parts = [] }) => {
    const rows: SearchEntry[] = [
      ['', label],
      ...ROWS[page],
      ...SETTINGS_SHORTCUTS.filter((item) => item.page === page).map(
        ({ section, title, description, keywords }) =>
          [section, title, [description, keywords].join(' ')] as const,
      ),
    ];
    // A named tab or section can also have a more descriptive global shortcut.
    const headings = new Map(parts.map((part) => [part.id, part.label]));
    for (const [id, title] of headings)
      if (!rows.some(([section]) => section === id)) rows.push([id, title]);
    return rows.flatMap(([section, name, keywords = '']) => {
      if (
        (!workspace && section === 'workspace') ||
        (!live && section === 'live-voice') ||
        (helper && section === 'owner') ||
        (!helper && section === 'purpose')
      )
        return [];
      const title =
        helper && section === 'access'
          ? 'Access level'
          : (headings.get(section) ?? name);
      const text = `${title} ${name} ${keywords}`.toLowerCase();
      if (!words.every((word) => text.includes(word))) return [];
      return [{ page, label, section, title }];
    });
  });
  const term = words.join(' ');
  const rank = (title: string) => {
    const name = title.toLowerCase();
    if (name === term) return 0;
    if (name.startsWith(term)) return 1;
    return name.includes(term) ? 2 : 3;
  };
  return matches.sort((a, b) => rank(a.title) - rank(b.title));
}
