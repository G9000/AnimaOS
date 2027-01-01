import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import lucode from 'lucode-starlight';

const site = process.env.ANIMAOS_DOCS_SITE ?? 'https://g9000.github.io/animaos';

function docsSidebarOverride() {
  return {
    name: 'docs-sidebar-override',
    hooks: {
      'config:setup'({ config, updateConfig }) {
        updateConfig({
          components: {
            ...(config.components ?? {}),
            Hero: './src/components/Hero.astro',
            Sidebar: './src/components/Sidebar.astro',
            PageTitle: './src/components/PageTitle.astro',
          },
        });
      },
    },
  };
}

export default defineConfig({
  site,
  srcDir: './src',
  outDir: './dist',
  vite: {
    ssr: { external: ['satteri'] },
  },
  integrations: [
    starlight({
      title: 'animaOS',
      description:
        'Rust core, TypeScript SDK, CLI and terminal UI documentation',
      logo: {
        dark: './src/assets/anima-wordmark-dark.svg',
        light: './src/assets/anima-wordmark-light.svg',
        alt: 'Anima docs',
        replacesTitle: true,
      },
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/G9000/animaos',
        },
      ],
      plugins: [
        lucode({
          footerText: 'Built with [animaOS](https://github.com/G9000/animaos).',
        }),
        docsSidebarOverride(),
      ],
      sidebar: [
        { label: 'Overview', link: '/overview/' },
        { label: 'Rust Core Quick Start', link: '/rust-core/' },
        {
          label: 'SDK',
          collapsed: false,
          items: [
            { label: 'Quick Start', link: '/sdk/quickstart/' },
            { label: 'Client Basics', link: '/sdk/client/' },
            { label: 'Connectors', link: '/sdk/connectors/' },
            {
              label: 'Agents',
              collapsed: false,
              items: [
                { label: 'Overview', link: '/sdk/agents/' },
                { label: 'Lifecycle & Retry', link: '/sdk/agents/lifecycle/' },
                { label: 'Tools', link: '/sdk/agents/tools/' },
              ],
            },
            {
              label: 'Swarms',
              collapsed: false,
              items: [
                { label: 'Overview', link: '/sdk/swarms/' },
                { label: 'Event Streaming', link: '/sdk/swarms/events/' },
              ],
            },
            {
              label: 'Memories',
              collapsed: false,
              items: [
                { label: 'Overview', link: '/sdk/memories/' },
                { label: 'Search & Recall', link: '/sdk/memories/recall/' },
                {
                  label: 'Evaluation & Retention',
                  link: '/sdk/memories/operations/',
                },
                { label: 'Core Memory & Export', link: '/sdk/memories/core/' },
              ],
            },
            {
              label: 'Working with the Daemon',
              collapsed: false,
              items: [
                { label: 'Sessions & Runs', link: '/sdk/sessions/' },
                { label: 'Approvals', link: '/sdk/approvals/' },
                { label: 'Jobs & Automations', link: '/sdk/automations/' },
                { label: 'MCP, Skills & Learning', link: '/sdk/extensions/' },
                { label: 'Usage, Logs & Status', link: '/sdk/observability/' },
                { label: 'Workspace & Capabilities', link: '/sdk/workspace/' },
              ],
            },
            { label: 'API Reference', link: '/sdk/reference/' },
          ],
        },
        {
          label: 'CLI',
          collapsed: false,
          items: [
            { label: 'Overview', link: '/cli/' },
            { label: 'Workspace Workflow', link: '/cli/workspaces/' },
            { label: 'Daemon Commands', link: '/cli/daemon/' },
            { label: 'Providers & Environment', link: '/cli/providers/' },
          ],
        },
        {
          label: 'TUI',
          collapsed: false,
          items: [
            { label: 'Overview', link: '/tui/' },
            { label: 'Commands & States', link: '/tui/commands/' },
            { label: 'History & Resume', link: '/tui/history/' },
          ],
        },
      ],
      customCss: ['./src/styles/custom.css'],
      favicon: '/favicon.svg',
    }),
  ],
});
