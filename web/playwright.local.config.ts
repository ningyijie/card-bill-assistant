import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:44173';
export default defineConfig({
  testDir: './e2e', testMatch: ['local-book.spec.ts', 'kaxu.spec.ts'], workers: 1,
  outputDir: '../.ui-fixture/local-results',
  webServer: {
    command: 'cd ../server && ./node_modules/.bin/tsx scripts/ui-fixture.ts',
    env: { UI_FIXTURE_STATIC: '1', UI_FIXTURE_PORT: '44173', UI_FIXTURE_STORAGE: '../.ui-fixture/local-storage' },
    url: baseURL + '/local/', reuseExistingServer: false,
  },
  use: { baseURL, screenshot: 'only-on-failure', headless: true, viewport: { width: 390, height: 850 } },
  projects: [
    { name: 'chrome', use: { browserName: 'chromium', channel: 'chrome' } },
    { name: 'webkit', use: { browserName: 'webkit', isMobile: true, hasTouch: true } },
  ],
  reporter: 'list',
});
