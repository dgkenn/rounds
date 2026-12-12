import { test as base, expect } from '@playwright/test';

export { expect };

// Multi-device tests create their own contexts on the shared worker browser. Playwright cleans up its page fixture,
// but those extra phones otherwise stay alive and keep polling and collecting traces until the whole worker exits.
export const test = base.extend({
  closeExtraContexts: [async ({ browser }, use) => {
    const existing = new Set(browser.contexts());
    try {
      await use();
    } finally {
      await Promise.all(browser.contexts().filter(context => !existing.has(context)).map(context => context.close()));
    }
  }, { auto: true }],
});
