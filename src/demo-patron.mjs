import { randomUUID } from 'node:crypto';
import { usualDrinks } from './house-menu.mjs';

// Demo mode only: a made-up guest with a paid round, so a bartender trying the demo always has someone to scan.
// Never used outside the isolated demo world (server) or the stand-alone demo pages.
const names = [['Maya', 'Chen'], ['Jordan', 'Ellis'], ['Priya', 'Nair'], ['Sam', 'Okafor'], ['Lena', 'Brooks'], ['Diego', 'Ramos'],
  ['Ava', 'Kim'], ['Theo', 'Walsh'], ['Nina', 'Patel'], ['Marcus', 'Reed']];
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// Like a college bar: about 80% of drinks come from the ten usuals (src/house-menu.mjs), the most popular most often, so a
// bartender scanning a crowd in the demo sees big same-drink batches in "by drink". The rest is anything else on the menu.
// A menu without the usuals (the test fixture, an imported POS menu) falls back to its popular drinks.
export function barDrinkPicker(items, random = Math.random) {
  const orderable = items.filter((item) => item.available && !item.requiredModifier && item.price > 0);
  const usual = usualDrinks.map((id) => orderable.find((item) => item.id === id)).filter(Boolean);
  const rest = orderable.filter((item) => !usual.includes(item));
  if (!usual.length) {
    const popular = orderable.filter((item) => item.popular);
    const menu = popular.length ? popular : orderable;
    return () => menu[Math.floor(random() * menu.length)];
  }
  // Weights 10, 9, … 1: the top drink is ordered about ten times as often as the tenth.
  const weights = usual.map((_, index) => usual.length - index);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return () => {
    if (rest.length && random() >= 0.8) return rest[Math.floor(random() * rest.length)];
    let roll = random() * total;
    for (let index = 0; index < usual.length; index += 1) {
      roll -= weights[index];
      if (roll < 0) return usual[index];
    }
    return usual[usual.length - 1];
  };
}

export async function demoPatron(service, venueId) {
  const drink = barDrinkPicker(service.catalog(venueId));
  const [firstName, lastName] = pick(names);
  const guest = { venueId, id: `demo-patron-${randomUUID()}`, role: 'customer' };
  const chosen = Array.from({ length: 1 + Math.floor(Math.random() * 3) }, drink);
  const order = await service.checkout(guest, { firstName, lastName, tipBps: pick([1800, 2000, 2500]), idempotencyKey: randomUUID(),
    items: [...new Set(chosen.map((item) => item.id))].map((itemId) => ({ itemId, quantity: chosen.filter((item) => item.id === itemId).length })) });
  return { id: order.id, claimToken: order.claimToken, firstName, lastName };
}
