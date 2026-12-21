import { defineConfig } from '@playwright/test';

// Each test starts its own mock claude.ai server (tests/mock-server.mjs), so
// there is no shared web server here.
export default defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.mjs',
  fullyParallel: true,
  timeout: 60_000,
  use: {
    browserName: 'chromium',
    headless: true,
    acceptDownloads: true,
    viewport: { width: 1400, height: 900 },
  },
  reporter: [['list']],
});
