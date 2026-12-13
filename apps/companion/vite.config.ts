import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

export default defineConfig({
  base: './',
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  resolve: {
    alias: {
      '@nexus/core-schema': path.resolve(repoRoot, 'packages/core-schema/src/index.ts'),
      '@nexus/core-engine': path.resolve(repoRoot, 'packages/core-engine/src/index.ts'),
      '@nexus/ai-core': path.resolve(repoRoot, 'packages/ai-core/src/index.ts'),
    },
  },
  optimizeDeps: {
    exclude: ['@nexus/core-schema', '@nexus/core-engine', '@nexus/ai-core'],
  },
  build: {
    target: ['es2022', 'chrome105', 'safari15'],
    sourcemap: false,
  },
});
