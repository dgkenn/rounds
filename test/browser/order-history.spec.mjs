import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApplication } from '../../src/server.mjs';

// The staff order list covers tonight (docs/LOAD_TEST.md, item 1). A manager still reaches older orders on request, and a
// refund this device started stays retryable with its original key even once its order is older than tonight.
const venueId = 'small-victories';
const bartender = { venueId, role: 'bartender', id: 'bartender-a' };
const guest = n => ({ venueId, role: 'customer', id: `history-guest-${n}` });

async function start() {
  const directory = await mkdtemp(join(tmpdir(), 'rounds-browser-history-'));
  const app = await createApplication({ dataDir: directory });
  const address = await app.listen(0);
  const served = async (n, name) => {
    let order = await app.service.checkout(guest(n), { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 0, customerName: name, idempotencyKey: `history-${n}` });
    order = await app.service.claim(bartender, order.id, { version: order.version, eligible: true });
    order = await app.service.prepare(bartender, order.id, { version: order.version, itemId: order.items[0].id, prepared: true });
    return app.service.serve(bartender, order.id, { version: order.version, eligible: true });
  };
  // A night that ended twenty hours ago: only the timestamps the list reads move; the money and its records are untouched.
  const age = id => {
    const control = new DatabaseSync(join(directory, 'rounds.sqlite'));
    try { control.prepare('UPDATE orders SET updated_at = updated_at - 72000000, closed_at = closed_at - 72000000 WHERE id = ?').run(id); }
    finally { control.close(); }
  };
  return { app, address, served, age, close: async () => { await app.close(); await rm(directory, { recursive: true, force: true }); } };
}

test('a manager loads last night’s orders on request and refunds one; the menu is revalidated, not re-sent', async ({ page }) => {
  const { app, address, served, age, close } = await start();
  try {
    const old = await served(1, 'Yesterday Guest');
    age(old.id);
    await served(2, 'Tonight Guest');
    const menuStatuses = [];
    page.on('response', response => { if (new URL(response.url()).pathname === '/api/menu') menuStatuses.push(response.status()); });
    await page.goto(address);
    await page.getByRole('button', { name: 'Manager', exact: true }).click();
    await page.getByRole('button', { name: 'Orders & refunds', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Tonight Guest/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Yesterday Guest/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Show older orders', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Yesterday Guest/ })).toBeVisible();
    await expect(page.getByText('No older orders.', { exact: true })).toBeVisible();
    const row = page.locator('.manager-order').filter({ hasText: 'Yesterday Guest' });
    await row.getByRole('button', { name: 'Refund', exact: true }).click();
    await page.getByLabel('Amount in USD').fill('1.00');
    await page.getByRole('button', { name: 'Confirm demo refund', exact: true }).click();
    await expect(row.getByText('$1.00 refunded')).toBeVisible();
    expect(app.service.getOrder({ venueId, role: 'manager', id: 'manager-local' }, old.id).payment.refunded).toBe(100);
    // Polls carry the menu's ETag; an unchanged menu comes back as 304 and the screen keeps it.
    await expect.poll(() => menuStatuses.filter(status => status === 304).length, { timeout: 12_000 }).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Menu availability', exact: true }).click();
    await expect(page.locator('.control-row').first()).toBeVisible();
    expect(menuStatuses.every(status => [200, 304].includes(status))).toBe(true);
  } finally {
    await close();
  }
});

test('a lost refund answer stays retryable with its key after its order leaves tonight’s list', async ({ page }) => {
  const { app, address, served, age, close } = await start();
  try {
    const order = await served(3, 'Lost Answer');
    const bodies = [];
    await page.route(`${address}/api/orders/${order.id}/refund`, async route => {
      bodies.push(route.request().postDataJSON());
      if (bodies.length === 1) {
        const committed = await route.fetch();
        expect(committed.status()).toBe(200);
        await committed.dispose();
        await route.abort('failed');
      } else {
        await route.continue();
      }
    });
    await page.goto(address);
    await page.getByRole('button', { name: 'Manager', exact: true }).click();
    await page.getByRole('button', { name: 'Orders & refunds', exact: true }).click();
    await page.getByRole('button', { name: 'Refund', exact: true }).click();
    await page.getByLabel('Amount in USD').fill('0.75');
    await page.getByRole('button', { name: 'Confirm demo refund', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Retry refund', exact: true })).toBeVisible();
    age(order.id);
    await page.reload();
    await page.getByRole('button', { name: 'Orders & refunds', exact: true }).click();
    await page.getByRole('button', { name: 'Retry refund', exact: true }).click();
    await page.getByRole('button', { name: 'Retry same refund', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Refund', exact: true })).toBeEnabled();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(app.service.simulator.effects(venueId).filter(effect => effect.kind === 'refund')).toHaveLength(1);
    expect(app.service.getOrder({ venueId, role: 'manager', id: 'manager-local' }, order.id).payment.refunded).toBe(75);
  } finally {
    await close();
  }
});
