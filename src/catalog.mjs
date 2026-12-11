import { readFileSync } from 'node:fs';
import { houseMenu } from './house-menu.mjs';

// The test fixture menu: the prototype's (reference/rounds-v4.html). Only the test suites use it: node --test marks
// its processes with NODE_TEST_CONTEXT, playwright.config.mjs sets ROUNDS_TEST_MENU=fixture, and a test of the real
// starter menu sets ROUNDS_TEST_MENU=house before importing. Bars on Rounds start from their starter menu
// (src/venues.mjs, src/house-menu.mjs). The fixture names a real bar's drinks, so it never reaches a guest.
const environment = globalThis.process?.env ?? {};
const fixtureMenu = (environment.ROUNDS_TEST_MENU ?? (environment.NODE_TEST_CONTEXT ? 'fixture' : 'house')) === 'fixture';
const menu = fixtureMenu
  ? JSON.parse(readFileSync(new URL('../reference/rounds-v4.html', import.meta.url), 'utf8').match(/^const MENU=(.*);\r?$/m)[1]) : [];

// Common mixed drinks the prototype proposed, plus a few it missed. Prices are prototype figures and need venue approval.
const extraMixed = [
  { id: 'common30', n: 'Vodka tonic', price: 1100, desc: 'Vodka, tonic water and lime.' },
  { id: 'common31', n: 'Gin & soda', price: 1100, desc: 'Gin, soda water and lime.' },
  { id: 'common32', n: 'Whiskey soda', price: 1200, desc: 'Whiskey, soda water and lemon.' },
  { id: 'common33', n: 'Vodka lemonade', price: 1100, desc: 'Vodka and lemonade.' },
].map((item) => ({ ...item, cat: 'Common drinks', secs: 12, mods: [], required: false, food: false, proposed: true }));

const shape = (item) => Object.freeze({
  id: item.id,
  name: item.n,
  description: item.desc,
  category: item.cat === 'Common drinks' ? 'Mixed drinks' : item.cat,
  price: item.price,
  prepSeconds: item.secs,
  available: true,
  modifiers: Object.freeze(item.mods),
  requiredModifier: item.required,
  source: 'prototype',
});

// Food stays disabled, and the kitchen gift is a distinct fulfillment route. Mixed drinks come first: they are the fastest pours.
const mixed = [...menu.filter((item) => !item.food && item.proposed), ...extraMixed].map(shape);
const items = fixtureMenu ? [...mixed, ...menu.filter((item) => !item.food && !item.proposed && item.id !== 'm24').map(shape)] : [];

// The guest menu's first tab. It pulls guests toward the drinks that reach them fastest: two-word mixed drinks,
// then cans from the cooler, then a few well-known cocktails. Matched by name, so it also applies to a menu imported from a POS.
export const popularSections = Object.freeze([
  ['Quick mixed drinks', ['Rum & Coke', 'Vodka soda', 'Vodka cranberry', 'Whiskey & Coke', 'Gin & tonic', 'Vodka tonic', 'Whiskey ginger',
    'Tequila soda', 'Gin & soda', 'Whiskey soda', 'Vodka lemonade', 'Screwdriver']],
  ['Cans from the cooler', ['Bud Light · can', 'Miller Lite · can', 'Michelob Ultra · can', 'White Claw · can', 'Coors Light · can',
    'Miller High Life · can', 'Tecate · can', 'High Noon · can', 'Allagash White · can', 'Harpoon Rec League · can', 'Surfside · can']],
  ['Popular cocktails', ['Margarita', 'Moscow mule', 'Paloma', 'Old Fashioned', 'Espresso martini', 'THE Espresso Marini']],
]);
const normal = (name) => String(name).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
const popularIndex = new Map(popularSections.flatMap(([section, names]) => names.map((name) => [normal(name), section]))
  .map(([name, section], rank) => [name, Object.freeze({ rank, section })]));
export const popularity = (name) => popularIndex.get(normal(name)) ?? null;

// The menu a bar's catalog is seeded with until a POS menu import is published (src/venues.mjs `menu`), and the
// simulated Toast menu. Under the test flag every bar gets the fixture menu instead, so tests keep their item ids.
export const fixtureCatalog = Object.freeze(items);
const starterMenus = Object.freeze({ house: houseMenu });
export const starterCatalog = (name = 'house') => (fixtureMenu ? fixtureCatalog : starterMenus[name] ?? houseMenu);
export const catalog = starterCatalog();
export const menuItem = (id) => catalog.find((item) => item.id === id);
export const prototypeCatalog = fixtureCatalog;
