// The bars on Rounds. To add a bar, add one entry here: everything else (sessions, menus, settings, staff and invites,
// Square connections, QR codes, the bar picker, demo mode) is keyed by its id and needs no other change.
//   id            stable slug, used in links and QR codes (?venue=<id>) and in every database row; never reuse or rename one
//   name          shown to guests and staff
//   neighborhood  shown in the bar picker
//   timeZone      the bar's business day (settings can change it later)
//   menu          the starter menu its catalog is seeded with until a POS menu is imported ('house': src/house-menu.mjs)
//   fictional     a made-up bar for demos and testing; the picker says so
// Both bars below are made up. Neither is a real business.
const list = [
  { id: 'oconnors', name: 'O’Connor’s', neighborhood: 'Boston', timeZone: 'America/New_York', menu: 'house', fictional: true },
  { id: 'fitzpatricks', name: 'Fitzpatrick’s', neighborhood: 'Boston', timeZone: 'America/New_York', menu: 'house', fictional: true },
];
export const venueList = Object.freeze(list.map((venue) => Object.freeze({ ...venue })));
export const defaultVenueId = venueList[0].id;
// id → display name, the shape most of the code reads.
export const venues = Object.freeze(Object.fromEntries(venueList.map((venue) => [venue.id, venue.name])));
export const venueInfo = (id) => venueList.find((venue) => venue.id === id) ?? null;

// Ids that were renamed. Old links, QR codes, saved choices and settings that still carry one lead to the new bar.
// 'small-victories' was a real bar's name used while Rounds was a prototype (2026-12-11: replaced by O’Connor’s).
export const renamedVenues = Object.freeze({ 'small-victories': 'oconnors' });
export const currentVenueId = (id) => (typeof id === 'string' && Object.hasOwn(renamedVenues, id) ? renamedVenues[id] : id);

// Moves rows of settings that are still under a renamed id to the new one, once, at start. Only mutable settings move
// (staff, invites, sessions, bar settings, devices, Square connections). Orders, tabs, events and close-outs are an
// immutable record and stay under the id they were written with.
export function moveRenamedVenues(db, tables) {
  const exists = (table) => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table));
  for (const [from, to] of Object.entries(renamedVenues)) {
    for (const table of tables) {
      if (!exists(table)) continue;
      // A row already under the new id wins; the old one is dropped instead of overwriting it.
      db.prepare(`UPDATE OR IGNORE ${table} SET venue_id = ? WHERE venue_id = ?`).run(to, from);
      db.prepare(`DELETE FROM ${table} WHERE venue_id = ?`).run(from);
    }
  }
}
