import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import lucode from 'lucode-starlight';

const site =
  process.env.ANIMAOS_CONTRIBUTOR_DOCS_SITE ??
  'https://g9000.github.io/animaos/contributor-docs';

function contributorSidebarOverride() {
  return {
    name: 'contributor-sidebar-override',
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
  server: {
    port: 4322,
  },
  integrations: [
    starlight({
      title: 'animaOS Contributors',
      description: 'Contributor documentation for the animaOS monorepo',
      logo: {
        dark: './src/assets/anima-wordmark-dark.svg',
        light: './src/assets/anima-wordmark-light.svg',
        alt: 'Anima contributor docs',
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
        contributorSidebarOverride(),
      ],
      sidebar: [
        { label: 'Overview', link: '/overview/' },
        { label: 'Philosophy', link: '/philosophy/' },
        {
          label: 'Architecture',
          collapsed: false,
          items: [
            { label: 'Monorepo Structure', link: '/architecture/monorepo/' },
          ],
        },
        {
          label: 'Rust Core',
          collapsed: false,
          items: [
            { label: 'Overview', link: '/architecture/rust-core/' },
            {
              label: 'How a turn works',
              link: '/architecture/rust-core/agent-loop/',
            },
            {
              label: 'Crash safety',
              link: '/architecture/rust-core/crash-safety/',
            },
            { label: 'Why Rust?', link: '/architecture/why-rust/' },
            {
              label: 'Building & extending',
              link: '/architecture/rust-core/building/',
            },
            {
              label: 'Agent loops',
              collapsed: true,
              items: [
                {
                  label: 'anima-core',
                  link: '/architecture/rust-core/anima-core/',
                },
                {
                  label: 'AgentRuntime',
                  link: '/architecture/rust-core/anima-core/agent-runtime/',
                },
                {
                  label: 'Durable Engine',
                  link: '/architecture/rust-core/anima-core/durable-engine/',
                },
                {
                  label: 'Traits',
                  link: '/architecture/rust-core/anima-core/traits/',
                },
                {
                  label: 'Events',
                  link: '/architecture/rust-core/anima-core/events/',
                },
                {
                  label: 'anima-harness',
                  link: '/architecture/rust-core/anima-harness/',
                },
              ],
            },
            {
              label: 'Memory',
              collapsed: true,
              items: [
                {
                  label: 'anima-memory',
                  link: '/architecture/rust-core/anima-memory/',
                },
                {
                  label: 'Search',
                  link: '/architecture/rust-core/anima-memory/search/',
                },
                {
                  label: 'Recall',
                  link: '/architecture/rust-core/anima-memory/recall/',
                },
                {
                  label: 'Evaluation',
                  link: '/architecture/rust-core/anima-memory/evaluation/',
                },
                {
                  label: 'In the daemon',
                  link: '/architecture/rust-core/anima-memory/daemon-memory/',
                },
              ],
            },
            {
              label: 'Swarms',
              collapsed: true,
              items: [
                {
                  label: 'anima-swarm',
                  link: '/architecture/rust-core/anima-swarm/',
                },
                {
                  label: 'Strategies',
                  link: '/architecture/rust-core/anima-swarm/strategies/',
                },
                {
                  label: 'Message bus',
                  link: '/architecture/rust-core/anima-swarm/message-bus/',
                },
              ],
            },
            {
              label: 'Other crates',
              collapsed: true,
              items: [
                {
                  label: 'Model adapters',
                  link: '/architecture/rust-core/model-adapters/',
                },
                {
                  label: 'anima-schedule',
                  link: '/architecture/rust-core/anima-schedule/',
                },
                {
                  label: 'Supporting crates',
                  link: '/architecture/rust-core/supporting-crates/',
                },
              ],
            },
          ],
        },
        {
          label: 'Rust Daemon',
          collapsed: false,
          items: [
            { label: 'Overview', link: '/hosts/rust-daemon/' },
            { label: 'Local Development', link: '/hosts/rust-daemon/local/' },
            { label: 'Environment', link: '/hosts/rust-daemon/env/' },
            {
              label: 'Staging Deployment',
              link: '/hosts/rust-daemon/staging/',
            },
            { label: 'HTTP API', link: '/hosts/rust-daemon/api/' },
            { label: 'Runs and Sessions', link: '/hosts/rust-daemon/runs/' },
            { label: 'Persistence', link: '/hosts/rust-daemon/persistence/' },
            { label: 'Connectors', link: '/hosts/rust-daemon/connectors/' },
            {
              label: 'Programs and Helpers',
              link: '/hosts/rust-daemon/coding/',
            },
            { label: 'Operations', link: '/hosts/rust-daemon/ops/' },
          ],
        },
        { label: 'Packaged Anima', link: '/packaged-anima/' },
        {
          label: 'Workflow',
          collapsed: false,
          items: [
            { label: 'Local Playbook', link: '/workflow/playbook/' },
            { label: 'Development', link: '/workflow/dev/' },
            { label: 'Testing', link: '/workflow/testing/' },
            { label: 'Tool-Call Evaluation', link: '/workflow/tool-eval/' },
          ],
        },
      ],
      customCss: ['./src/styles/custom.css'],
      favicon: '/favicon.svg',
    }),
  ],
});
