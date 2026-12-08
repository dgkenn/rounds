import { readFileSync } from 'node:fs';

const prototype = readFileSync(new URL('../reference/rounds-v4.html', import.meta.url), 'utf8');
const menu = JSON.parse(prototype.match(/^const MENU=(.*);\r?$/m)[1]);

// The kitchen gift is a distinct fulfillment route. Food and proposed items stay disabled.
const items = menu.filter((item) => !item.food && !item.proposed && item.id !== 'm24').map((item) =>
  Object.freeze({
    id: item.id,
    name: item.n,
    description: item.desc,
    category: item.cat,
    price: item.price,
    prepSeconds: item.secs,
    available: true,
    modifiers: Object.freeze(item.mods),
    requiredModifier: item.required,
    source: 'prototype',
  }));

export const catalog = Object.freeze(items);
export const menuItem = (id) => catalog.find((item) => item.id === id);
// The prototype list seeds a venue's catalog until a POS menu import is published.
export const prototypeCatalog = catalog;
