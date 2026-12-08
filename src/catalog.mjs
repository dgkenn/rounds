import { readFileSync } from 'node:fs';

const prototype = readFileSync(new URL('../reference/rounds-v4.html', import.meta.url), 'utf8');
const menu = JSON.parse(prototype.match(/^const MENU=(.*);\r?$/m)[1]);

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
const items = [...mixed, ...menu.filter((item) => !item.food && !item.proposed && item.id !== 'm24').map(shape)];

// The guest menu's first tab. It pulls guests toward the drinks that reach them fastest: two-word mixed drinks,
// then cans from the cooler, then a few well-known cocktails. Matched by name, so it also applies to a menu imported from a POS.
export const popularSections = Object.freeze([
  ['Quick mixed drinks', ['Rum & Coke', 'Vodka soda', 'Vodka cranberry', 'Whiskey & Coke', 'Gin & tonic', 'Vodka tonic', 'Whiskey ginger',
    'Tequila soda', 'Gin & soda', 'Whiskey soda', 'Vodka lemonade', 'Screwdriver']],
  ['Cans from the cooler', ['Miller Lite · can', 'Michelob Ultra · can', 'Miller High Life · can', 'Tecate · can', 'High Noon · can',
    'Allagash White · can', 'Harpoon Rec League · can', 'Surfside · can']],
  ['Popular cocktails', ['Margarita', 'Moscow mule', 'Paloma', 'Old Fashioned', 'THE Espresso Marini']],
]);
const normal = (name) => String(name).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
const popularIndex = new Map(popularSections.flatMap(([section, names]) => names.map((name) => [normal(name), section]))
  .map(([name, section], rank) => [name, Object.freeze({ rank, section })]));
export const popularity = (name) => popularIndex.get(normal(name)) ?? null;

export const catalog = Object.freeze(items);
export const menuItem = (id) => catalog.find((item) => item.id === id);
// The prototype list seeds a venue's catalog until a POS menu import is published.
export const prototypeCatalog = catalog;
