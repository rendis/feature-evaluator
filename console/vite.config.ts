import path from 'node:path';

import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    tanstackRouter({
      autoCodeSplitting: true,
      quoteStyle: 'single',
      routeFileIgnorePattern: '.*\\.test\\.(ts|tsx)$',
    }),
    react(),
    tailwindcss(),
  ],
  build: {
    rolldownOptions: {
      input: {
        main: path.resolve(import.meta.dirname, 'index.html'),
        silent: path.resolve(import.meta.dirname, 'auth/silent-renew.html'),
      },
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /\/node_modules\/(react|react-dom)\// },
            { name: 'identity', test: /\/oidc-client-ts\/|\/src\/config\/oidc\.ts$/ },
            // Keep routes lazy and leave the OIDC callback independent of React.
            {
              name: 'startup',
              tags: ['$initial'],
              test: /\/(?:node_modules\/|src\/(?!auth\/silent-renew\.ts$))/,
              includeDependenciesRecursively: false,
            },
          ],
        },
      },
    },
  },
  envDir: path.resolve(import.meta.dirname, '..'),
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
