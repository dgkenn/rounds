import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';

// Taking a drink off an open tab stays on the tab, beside the drink (user, 2026-12-11: it fixes an open bill with the guest
// standing there, before anything is charged), but it asks "are you sure" first and goes in the manager's undo log.
const venueId = 'oconnors';
const guest = { venueId, id: 'guest-chen', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
// Tabs are refused for a few hours after last call (02:00 by default), so last call is put twelve hours away, as in tabs.spec.
// Without it this test failed between 2 and 6 AM bar time (found 2026-12-12, 07:05 UTC).
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-tab-remove-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  app.service.updateConfig(manager, { tabCloseHour: farLastCall() });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('Remove on an open tab asks first; Keep it changes nothing; the removal is in the manager’s undo log', async ({ page }) => {
  const tab = await app.service.openTab(guest, { firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID() });
  app.service.addTabLine(bartender, tab.id, { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true });
  const name = app.service.getTab(bartender, tab.id).lines[0].name;
  const live = () => app.service.getTab(bartender, tab.id).lines.filter(line => !line.removed).length;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: /^Tabs/ }).click();
  await page.getByRole('button', { name: /Open$/ }).click();
  await page.getByRole('button', { name: `Remove ${name}` }).click();
  const ask = page.getByRole('dialog');
  await expect(ask).toContainText('Chen’s tab');
  await expect(ask).toContainText('can’t be reversed');
  await ask.getByRole('button', { name: 'Keep it' }).click();
  await expect(ask).toBeHidden();
  expect(live()).toBe(1);
  await page.getByRole('button', { name: `Remove ${name}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Yes, remove it' }).click();
  await expect.poll(live).toBe(0);
  const [entry] = app.service.dashboard(manager).undos.entries;
  expect(entry).toMatchObject({ kind: 'tab', actorId: 'bartender-a', originalBy: 'bartender-a', guest: 'Maya Chen', drinks: [name] });
});
