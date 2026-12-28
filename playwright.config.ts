import { defineConfig, devices } from '@playwright/test';

// The app under test is the PRODUCTION BUILD (apps/web/dist, built with the e2e env by `npm run e2e:build`) served by scripts/e2e/server.ts,
// which also speaks the Supabase HTTP API over the real migrations (PGlite). Two viewports: a phone and a laptop.
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,                 // one in-memory database: tests isolate themselves with a unique user each
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: { baseURL: 'http://127.0.0.1:4173', locale: 'ar-EG', timezoneId: 'Africa/Cairo', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'phone', use: { ...devices['Pixel 7'], serviceWorkers: 'block' } },
    { name: 'laptop', use: { viewport: { width: 1366, height: 768 }, serviceWorkers: 'block' } },
  ],
  webServer: {
    command: 'npx tsx scripts/e2e/server.ts',
    url: 'http://127.0.0.1:54399/__e2e/health',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: 'pipe',
  },
});
