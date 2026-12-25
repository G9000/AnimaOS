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
      logo: { src: './src/assets/anima-mark.svg', replacesTitle: false },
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
            { label: 'Why Rust?', link: '/architecture/why-rust/' },
            { label: 'Overview', link: '/architecture/rust-core/' },
            {
              label: 'anima-core',
              collapsed: false,
              items: [
                {
                  label: 'Overview',
                  link: '/architecture/rust-core/anima-core/',
                },
                {
                  label: 'AgentRuntime',
                  link: '/architecture/rust-core/anima-core/agent-runtime/',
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
                  label: 'Durable Engine',
                  link: '/architecture/rust-core/anima-core/durable-engine/',
                },
              ],
            },
            {
              label: 'anima-memory',
              collapsed: false,
              items: [
                {
                  label: 'Overview',
                  link: '/architecture/rust-core/anima-memory/',
                },
                {
                  label: 'Search Pipeline',
                  link: '/architecture/rust-core/anima-memory/search/',
                },
                {
                  label: 'Recall Fusion',
                  link: '/architecture/rust-core/anima-memory/recall/',
                },
                {
                  label: 'Evaluation',
                  link: '/architecture/rust-core/anima-memory/evaluation/',
                },
                {
                  label: 'Memory in the Daemon',
                  link: '/architecture/rust-core/anima-memory/daemon-memory/',
                },
              ],
            },
            {
              label: 'anima-swarm',
              collapsed: false,
              items: [
                {
                  label: 'Overview',
                  link: '/architecture/rust-core/anima-swarm/',
                },
                {
                  label: 'Strategies',
                  link: '/architecture/rust-core/anima-swarm/strategies/',
                },
                {
                  label: 'Message Bus',
                  link: '/architecture/rust-core/anima-swarm/message-bus/',
                },
              ],
            },
            {
              label: 'Model Adapters',
              link: '/architecture/rust-core/model-adapters/',
            },
            {
              label: 'anima-harness',
              link: '/architecture/rust-core/anima-harness/',
            },
            {
              label: 'anima-schedule',
              link: '/architecture/rust-core/anima-schedule/',
            },
            {
              label: 'Supporting Crates',
              link: '/architecture/rust-core/supporting-crates/',
            },
            {
              label: 'Building & Extending',
              link: '/architecture/rust-core/building/',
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
