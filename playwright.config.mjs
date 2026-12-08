import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './test/browser', workers: 1, retries: 0, timeout: 30000, use: { browserName: 'chromium', headless: true, screenshot: 'only-on-failure', trace: 'retain-on-failure' }, reporter: 'list' });
