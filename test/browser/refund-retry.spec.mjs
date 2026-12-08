import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

test('a lost partial refund response and a throttled retry reuse one request across reload', async ({ page }) => {
  const directory = await mkdtemp(join(tmpdir(), 'rounds-browser-refund-'));
  const app = await createApplication({ dataDir: directory });
  try {
    const address = await app.listen(0);
    const venueId = 'small-victories';
    const customer = { venueId, role: 'customer', id: 'review-guest' };
    const bartender = { venueId, role: 'bartender', id: 'bartender-a' };
    const order = await app.service.checkout(customer, {
      items: [{ itemId: 'm0', quantity: 1 }], tipBps: 0, idempotencyKey: 'review-refund-checkout',
    });
    await app.service.claim(bartender, order.id, { version: order.version, eligible: true });
    const bodies = [];
    await page.route(`${address}/api/orders/${order.id}/refund`, async route => {
      bodies.push(route.request().postDataJSON());
      if (bodies.length === 1) {
        // The real local server commits the refund, but the browser loses its response.
        const committed = await route.fetch();
        expect(committed.status()).toBe(200);
        await committed.dispose();
        await route.abort('failed');
      } else if (bodies.length === 2) {
        await route.fulfill({ status: 429, json: { error: { code: 'RATE_LIMITED', message: 'Retry later.' } } });
      } else {
        await route.continue();
      }
    });
    await page.goto(address);
    await page.getByRole('button', { name: 'Manager', exact: true }).click();
    await page.getByRole('button', { name: 'Orders & refunds', exact: true }).click();
    await page.getByRole('button', { name: 'Refund', exact: true }).click();
    await page.getByLabel('Amount in USD').fill('1.25');
    await page.getByRole('button', { name: 'Confirm demo refund', exact: true }).click();
    await page.getByRole('button', { name: 'Retry refund', exact: true }).click();
    await page.getByRole('button', { name: 'Retry same refund', exact: true }).click();
    await expect(page.getByText('Retry later.', { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Orders & refunds', exact: true }).click();
    await page.getByRole('button', { name: 'Retry refund', exact: true }).click();
    await page.getByRole('button', { name: 'Retry same refund', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Refund', exact: true })).toBeEnabled();
    expect(bodies).toHaveLength(3);
    expect(bodies[0].amount).toBe(125);
    expect(bodies[0].idempotencyKey).toBeTruthy();
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);
    expect(app.service.simulator.effects(venueId).filter(effect => effect.kind === 'refund')).toHaveLength(1);
    expect(app.service.getOrder(customer, order.id).payment.refunded).toBe(125);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
