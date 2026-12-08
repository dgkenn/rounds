import { createHash } from 'node:crypto';

// A Toast-shaped (menus V2) menu built from the prototype catalog for the Toast simulator.
// Deliberate differences, so tests and demos exercise the import rules:
//   - THE Espresso Marini is $17.00 in "Toast" (prototype $16.00): the Toast price must reach customers.
//   - Boulevardier is happy-hour priced (TIME_SPECIFIC_PRICE): it cannot be enabled.
//   - Athletic IPA uses a different tax rate: it cannot be enabled.
//   - Items with required options get a required modifier group with a priced option: they cannot be enabled.
export const fixtureGuid = (seed) => {
  const hex = createHash('sha256').update(`rounds-toast-fixture:${seed}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
export const STANDARD_TAX_GUID = fixtureGuid('tax:standard');
export const NON_ALCOHOL_TAX_GUID = fixtureGuid('tax:non-alcohol');
const priceOverrides = new Map([['m0', 1700]]);

export function buildToastMenu(catalog, prices = new Map()) {
  const groups = new Map();
  const modifierGroupReferences = {};
  const modifierOptionReferences = {};
  let reference = 1;
  for (const item of catalog) {
    const guid = fixtureGuid(`item:${item.id}`);
    const cents = prices.get(guid) ?? priceOverrides.get(item.id) ?? item.price;
    const menuItem = { guid, name: item.name, description: item.description ?? '', price: cents / 100,
      pricingStrategy: item.id === 'm10' ? 'TIME_SPECIFIC_PRICE' : 'BASE_PRICE',
      taxInfo: [item.id === 'm29' ? NON_ALCOHOL_TAX_GUID : STANDARD_TAX_GUID], visibility: ['POS', 'TOAST_ONLINE_ORDERING'],
      modifierGroupReferences: [] };
    if (item.requiredModifier && item.modifiers.length) {
      const groupRef = reference++;
      const optionRefs = item.modifiers.map((name, index) => {
        const optionRef = reference++;
        modifierOptionReferences[optionRef] = { referenceId: optionRef, guid: fixtureGuid(`option:${item.id}:${name}`), name, price: index === 0 ? 1 : 0 };
        return optionRef;
      });
      modifierGroupReferences[groupRef] = { referenceId: groupRef, guid: fixtureGuid(`group:${item.id}`), name: `${item.name} options`,
        requiredMode: 'REQUIRED', minSelections: 1, maxSelections: 1, pricingStrategy: 'NONE', modifierOptionReferences: optionRefs };
      menuItem.modifierGroupReferences.push(groupRef);
    }
    if (!groups.has(item.category)) groups.set(item.category, { guid: fixtureGuid(`group-name:${item.category}`), name: item.category, menuItems: [], menuGroups: [] });
    groups.get(item.category).menuItems.push(menuItem);
  }
  return { restaurantGuid: null, lastUpdated: '2026-12-08T00:00:00.000+0000', restaurantTimeZone: 'America/New_York',
    menus: [{ guid: fixtureGuid('menu:bar'), name: 'Bar', menuGroups: [...groups.values()] }],
    modifierGroupReferences, modifierOptionReferences };
}
