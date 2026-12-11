import { defineConfig } from '@playwright/test';

/**
 * Browser tests for the whole product. They run against servers that are
 * already up (`npm run dev`), using whatever AI provider those servers use:
 * the real one, or AI_PROVIDER=fake for a free, deterministic run.
 *
 *   E2E_BASE_URL=http://localhost:3100 npm run e2e
 */
export default defineConfig({
  testDir: 'e2e',
  timeout: 240_000,
  expect: { timeout: 90_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
});
