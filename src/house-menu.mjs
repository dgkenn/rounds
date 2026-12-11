// The house menu: a generic Boston college-bar menu for made-up bars (src/venues.mjs, menu 'house'). Prices are
// illustrative, in integer cents. A real bar replaces it by importing its POS menu.
//
// It is built around how such a bar really sells: most orders come from a short list of usual drinks. The first ten
// items below (`usual: true`) are those; demo guests order them about 80% of the time (src/demo-patron.mjs), so a
// bartender trying the demo sees big same-drink batches in the "by drink" view.
const item = (id, name, category, price, prepSeconds, extra = {}) =>
  ({ id, name, category, price, prepSeconds, description: '', modifiers: [], requiredModifier: false, ...extra });

const usual = { usual: true };
const items = [
  // The usuals.
  item('h-bud-light-can', 'Bud Light · can', 'Cans', 600, 10, usual),
  item('h-miller-lite-can', 'Miller Lite · can', 'Cans', 600, 10, usual),
  item('h-michelob-ultra-can', 'Michelob Ultra · can', 'Cans', 700, 10, usual),
  item('h-white-claw', 'White Claw · can', 'Cans', 800, 10, { ...usual, description: 'Hard seltzer. Ask for the flavors in the cooler.' }),
  item('h-vodka-soda', 'Vodka soda', 'Mixed drinks', 1000, 15, { ...usual, description: 'Vodka, soda water and lime.' }),
  item('h-vodka-cran', 'Vodka cranberry', 'Mixed drinks', 1000, 15, { ...usual, description: 'Vodka and cranberry juice.' }),
  item('h-rum-coke', 'Rum & Coke', 'Mixed drinks', 1000, 15, { ...usual, description: 'Rum, Coke and lime.' }),
  item('h-whiskey-ginger', 'Whiskey ginger', 'Mixed drinks', 1100, 15, { ...usual, description: 'Whiskey and ginger ale.' }),
  item('h-tequila-soda', 'Tequila soda', 'Mixed drinks', 1100, 15, { ...usual, description: 'Tequila, soda water and lime.' }),
  item('h-fireball-shot', 'Fireball shot', 'Shots', 700, 8, usual),

  // Mixed drinks.
  item('h-gin-tonic', 'Gin & tonic', 'Mixed drinks', 1000, 15, { description: 'Gin, tonic water and lime.' }),
  item('h-vodka-lemonade', 'Vodka lemonade', 'Mixed drinks', 1000, 15, { description: 'Vodka and lemonade.' }),
  item('h-whiskey-coke', 'Whiskey & Coke', 'Mixed drinks', 1100, 15, { description: 'Whiskey and Coke.' }),
  item('h-vodka-redbull', 'Vodka Red Bull', 'Mixed drinks', 1200, 15, { description: 'Vodka and Red Bull.' }),
  item('h-screwdriver', 'Screwdriver', 'Mixed drinks', 1000, 15, { description: 'Vodka and orange juice.' }),
  item('h-long-island', 'Long Island iced tea', 'Mixed drinks', 1300, 45, { description: 'Vodka, gin, rum, tequila, triple sec, sour and a splash of Coke.' }),

  // Cocktails.
  item('h-margarita', 'Margarita', 'Cocktails', 1200, 60, { description: 'Tequila, triple sec and lime.', modifiers: ['Rocks', 'Frozen'], requiredModifier: true }),
  item('h-moscow-mule', 'Moscow mule', 'Cocktails', 1200, 45, { description: 'Vodka, ginger beer and lime.' }),
  item('h-espresso-martini', 'Espresso martini', 'Cocktails', 1400, 90, { description: 'Vodka, coffee liqueur and espresso, shaken.' }),
  item('h-old-fashioned', 'Old Fashioned', 'Cocktails', 1300, 60, { description: 'Bourbon, sugar and bitters, with an orange peel.' }),
  item('h-paloma', 'Paloma', 'Cocktails', 1200, 45, { description: 'Tequila, grapefruit soda and lime.' }),

  // Shots.
  item('h-jager-bomb', 'Jäger bomb', 'Shots', 900, 15, { description: 'Jägermeister dropped in Red Bull.' }),
  item('h-green-tea-shot', 'Green tea shot', 'Shots', 800, 20, { description: 'Irish whiskey, peach schnapps, sour and a splash of soda.' }),
  item('h-lemon-drop', 'Lemon drop shot', 'Shots', 800, 20, { description: 'Citrus vodka and lemon, sugar rim.' }),
  item('h-tequila-shot', 'Tequila shot', 'Shots', 800, 8, { description: 'House tequila.', modifiers: ['Salt & lime', 'Neat'], requiredModifier: true }),
  item('h-pickleback', 'Pickleback', 'Shots', 800, 10, { description: 'Irish whiskey with a pickle-brine chaser.' }),

  // Cans.
  item('h-coors-light-can', 'Coors Light · can', 'Cans', 600, 10),
  item('h-pbr-can', 'PBR · tallboy', 'Cans', 600, 10),
  item('h-truly-can', 'Truly · can', 'Cans', 800, 10, { description: 'Hard seltzer.' }),
  item('h-high-noon-can', 'High Noon · can', 'Cans', 900, 10, { description: 'Vodka seltzer.' }),
  item('h-corona-bottle', 'Corona · bottle', 'Cans', 700, 10),
  item('h-modelo-can', 'Modelo · can', 'Cans', 700, 10),

  // Draft.
  item('h-bud-light-pint', 'Bud Light · pint', 'Draft', 600, 30),
  item('h-boston-lager-pint', 'Boston lager · pint', 'Draft', 800, 30),
  item('h-ipa-pint', 'Local IPA · pint', 'Draft', 900, 30),
  item('h-guinness-pint', 'Guinness · pint', 'Draft', 900, 90, { description: 'Poured in two parts. Give it a minute.' }),
  item('h-cider-pint', 'Hard cider · pint', 'Draft', 800, 30),
  item('h-bud-light-pitcher', 'Bud Light · pitcher', 'Draft', 2000, 45),
  item('h-boston-lager-pitcher', 'Boston lager · pitcher', 'Draft', 2600, 45),

  // Wine.
  item('h-house-red', 'House red · glass', 'Wine', 900, 20),
  item('h-house-white', 'House white · glass', 'Wine', 900, 20),
  item('h-prosecco', 'Prosecco · glass', 'Wine', 1000, 20),

  // Zero proof.
  item('h-na-beer', 'Non-alcoholic beer · can', 'Zero proof', 600, 10),
  item('h-shirley-temple', 'Shirley Temple', 'Zero proof', 500, 15),
  item('h-red-bull', 'Red Bull', 'Zero proof', 500, 10),
  item('h-soda', 'Soda', 'Zero proof', 300, 10, { description: 'Coke, Diet Coke, Sprite or ginger ale.' }),
];

export const houseMenu = Object.freeze(items.map((entry) => Object.freeze({ ...entry, modifiers: Object.freeze(entry.modifiers), available: true, source: 'house' })));
// The ten usual drinks, most popular first.
export const usualDrinks = Object.freeze(houseMenu.filter((entry) => entry.usual).map((entry) => entry.id));
