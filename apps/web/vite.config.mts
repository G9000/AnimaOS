/// <reference types='vitest' />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(() => {
  const backendOrigin =
    process.env.UI_BACKEND_ORIGIN ?? 'http://localhost:8080';
  const proxy = process.env.CI
    ? undefined
    : {
        '/api': backendOrigin,
        '/health': backendOrigin,
      };

  return {
    root: import.meta.dirname,
    cacheDir: '../../node_modules/.vite/apps/web',
    server: {
      port: 4200,
      host: 'localhost',
      proxy,
    },
    preview: {
      port: 4200,
      host: 'localhost',
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'katex-woff2',
        enforce: 'pre',
        transform: {
          filter: { id: /\/katex\/dist\/katex\.min\.css$/ },
          handler(css) {
            // Keep the same font format as the console before Vite emits assets.
            return css.replace(/(url\([^)]+\.woff2\)\s*format\("woff2"\)),[^;}]+/g, '$1');
          },
        },
      },
    ],
    worker: { format: 'es' },
    build: {
      outDir: './dist',
      emptyOutDir: true,
      reportCompressedSize: true,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'controls',
                test: /[/\\]@ui-sdk[/\\]/,
                minShareCount: 2,
                includeDependenciesRecursively: false,
              },
            ],
          },
        },
      },
      commonjsOptions: {
        transformMixedEsModules: true,
      },
    },
  };
});
