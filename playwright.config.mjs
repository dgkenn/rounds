import { defineConfig } from '@playwright/test';
// The browser suites use the prototype fixture menu (src/catalog.mjs); test servers run in this process and its workers.
process.env.ROUNDS_TEST_MENU ??= 'fixture';
export default defineConfig({ testDir: './test/browser', workers: 1, retries: 0, timeout: 30000, use: { browserName: 'chromium', headless: true, screenshot: 'only-on-failure', trace: 'retain-on-failure' }, reporter: 'list' });
