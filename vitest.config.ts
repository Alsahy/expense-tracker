import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const p = (s: string) => fileURLToPath(new URL(s, import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@expense/shared': p('./packages/shared/src/index.ts'), '@': p('./apps/web/src') } },
  test: {
    environment: 'node',
    environmentMatchGlobs: [['apps/web/src/ui/**', 'jsdom'], ['apps/web/src/**/*.test.tsx', 'jsdom']],
    include: ['packages/**/*.test.ts', 'apps/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
    setupFiles: ['./apps/web/src/test-setup.ts'],
    testTimeout: 60_000,
  },
});
