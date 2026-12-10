// Live two-phone check on the hosted demo (demo world only, no real accounts or money).
// Usage: PW_CHROMIUM=/opt/pw-browsers/chromium node .claude/skills/rounds-dev/scripts/live-demo-check.mjs <screenshot dir> [site]
import { chromium, devices, expect } from '@playwright/test';
const site = process.argv[3] ?? 'https://roundsdrinks.onrender.com';
const out = process.argv[2];
const last = `Check${Date.now() % 100000}`;
const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
const errors = [];
const shot = (page, name) => page.screenshot({ path: `${out}/${name}.png` });
const phone = async (name) => {
  const context = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 401/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  await page.goto(`${site}/?venue=small-victories`);
  await page.getByRole('button', { name: 'Try demo mode' }).click();
  return page;
};
const step = (text) => console.log('ok:', text);
try {
  const guest = await phone('guest');
  await expect(guest.getByRole('heading', { name: 'How are you drinking tonight?' })).toBeVisible({ timeout: 30_000 });
  await shot(guest, '1-guest-choice'); step('choice screen');
  await guest.getByRole('button', { name: /Start a tab/ }).click();
  await guest.getByRole('button', { name: 'Open a tab', exact: true }).click();
  await guest.getByLabel('First name').fill('Live');
  await guest.getByLabel('Last name').fill(last);
  await guest.getByLabel(/Save this card for this tab/).check();
  await guest.getByRole('button', { name: 'Open tab', exact: true }).click();
  await expect(guest.getByText('Your tab is open', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(guest.getByText(/ending 4242 is saved for this tab/)).toBeVisible({ timeout: 20_000 });
  await expect(guest.locator('#tab-qr img')).toBeVisible();
  await shot(guest, '2-guest-tab-open'); step('guest opened a tab with a QR');

  const bar = await phone('bartender');
  const choice = bar.getByRole('button', { name: /Order rounds in the app/ });
  await choice.waitFor({ timeout: 15_000 }).then(() => choice.click()).catch(() => {});
  await bar.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Bartender', exact: true }).click();
  await bar.getByRole('button', { name: 'Scan pickup QR' }).click();
  await expect(bar.getByText(/^Demo scan: /)).toBeVisible({ timeout: 15_000 });
  step(`demo scan: ${await bar.getByText(/^Demo scan: /).innerText()}`);
  await bar.keyboard.press('Escape');
  const back = bar.getByRole('button', { name: /All tabs/ });
  if (await back.isVisible().catch(() => false)) await back.click();
  else await bar.getByRole('button', { name: /^Tabs/ }).click();
  await bar.locator('#tab-lookup').fill(last);
  await expect(bar.getByRole('button', { name: /^Open tab/ })).toHaveCount(1);
  await bar.getByRole('button', { name: /^Open tab/ }).click();
  await bar.getByLabel('I checked this guest’s ID and can serve them.').check();
  await bar.getByLabel('Find a drink to add').fill('vodka soda');
  await bar.getByRole('button', { name: 'Add Vodka soda to the tab' }).click();
  await expect(bar.getByRole('button', { name: 'Remove Vodka soda' })).toBeVisible({ timeout: 15_000 });
  await shot(bar, '3-bar-tab'); step('bartender rang a Vodka soda onto the tab');

  await expect(guest.locator('.receipt-line', { hasText: 'Vodka soda' })).toBeVisible({ timeout: 20_000 });
  await guest.getByRole('button', { name: '20%', exact: true }).click();
  await expect(guest.getByText(/Ready to close with a 20% tip/)).toBeVisible({ timeout: 15_000 });
  await shot(guest, '4-guest-tip'); step('guest saw the drink and picked 20%');

  const close = bar.getByRole('button', { name: /^Close tab · \$/ });
  await expect(close).toBeVisible({ timeout: 20_000 });
  const amount = (await close.innerText()).match(/\$[\d.]+/)[0];
  await close.click();
  await bar.getByRole('button', { name: `Close & charge ${amount}` }).click();
  await expect(bar.getByText(`Tab closed: ${amount} captured.`)).toBeVisible({ timeout: 20_000 });
  await expect(guest.getByText(`Tab closed. Paid ${amount}.`)).toBeVisible({ timeout: 20_000 });
  await shot(guest, '5-guest-closed'); step(`tab closed and captured ${amount}`);
} catch (error) {
  console.log('FAILED:', error.message.split('\n').slice(0, 3).join(' | '));
  for (const [i, p] of browser.contexts().flatMap((c) => c.pages()).entries()) await p.screenshot({ path: `${out}/fail-${i}.png` });
} finally {
  console.log('page errors:', errors.length ? errors : 'none');
  await browser.close();
}
