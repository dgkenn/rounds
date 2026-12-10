import { randomUUID } from 'node:crypto';

// Demo mode only: a made-up guest with a paid round, so a bartender trying the demo always has someone to scan.
// Never used outside the isolated demo world (server) or the stand-alone demo pages.
const names = [['Maya', 'Chen'], ['Jordan', 'Ellis'], ['Priya', 'Nair'], ['Sam', 'Okafor'], ['Lena', 'Brooks'], ['Diego', 'Ramos'],
  ['Ava', 'Kim'], ['Theo', 'Walsh'], ['Nina', 'Patel'], ['Marcus', 'Reed']];
const pick = (list) => list[Math.floor(Math.random() * list.length)];

export async function demoPatron(service, venueId) {
  const items = service.catalog(venueId).filter((item) => item.available && !item.requiredModifier && item.price > 0);
  const usual = items.filter((item) => item.popular);
  const menu = usual.length ? usual : items;
  const [firstName, lastName] = pick(names);
  const guest = { venueId, id: `demo-patron-${randomUUID()}`, role: 'customer' };
  const chosen = Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => pick(menu));
  const order = await service.checkout(guest, { firstName, lastName, tipBps: pick([1800, 2000, 2500]), idempotencyKey: randomUUID(),
    items: [...new Set(chosen.map((item) => item.id))].map((itemId) => ({ itemId, quantity: chosen.filter((item) => item.id === itemId).length })) });
  return { id: order.id, claimToken: order.claimToken, firstName, lastName };
}
