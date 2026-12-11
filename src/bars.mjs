import { venueList, venues } from './domain.mjs';

// The bar picker's directory: bars on Rounds first (they open the app), then other Boston bars, shown greyed out as
// "not on Rounds yet". The second list is for discovery only: those bars have no relationship with Rounds, and nothing
// is ordered from them. Keep names and neighborhoods current; remove a bar that closes.
// Bars on Rounds come from src/venues.mjs; a made-up one is marked so the picker can say so.

const otherBars = Object.freeze([
  ['bell-in-hand', 'Bell in Hand Tavern', 'Faneuil Hall'],
  ['black-rose', 'The Black Rose', 'Faneuil Hall'],
  ['bleacher-bar', 'Bleacher Bar', 'Fenway'],
  ['boston-sail-loft', 'Boston Sail Loft', 'North End'],
  ['bukowski-tavern', 'Bukowski Tavern', 'Back Bay'],
  ['cask-n-flagon', 'Cask ’n Flagon', 'Fenway'],
  ['cheers-beacon-hill', 'Cheers Beacon Hill', 'Beacon Hill'],
  ['drink', 'Drink', 'Fort Point'],
  ['jj-foleys', 'JJ Foley’s', 'Downtown'],
  ['lansdowne-pub', 'Lansdowne Pub', 'Fenway'],
  ['lincoln-tavern', 'Lincoln Tavern', 'South Boston'],
  ['lolita-back-bay', 'Lolita Back Bay', 'Back Bay'],
  ['lookout-rooftop', 'Lookout Rooftop', 'Seaport'],
  ['shenannigans', 'Shenannigans', 'South Boston'],
  ['stats-bar', 'Stats Bar & Grille', 'South Boston'],
  ['the-banshee', 'The Banshee', 'Dorchester'],
  ['the-hawthorne', 'The Hawthorne', 'Kenmore'],
  ['the-last-hurrah', 'The Last Hurrah', 'Downtown'],
  ['the-tam', 'The Tam', 'Downtown'],
  ['the-wig-shop', 'The Wig Shop', 'Downtown'],
  ['trillium-fort-point', 'Trillium Fort Point', 'Fort Point'],
  ['wallys-cafe', 'Wally’s Café Jazz Club', 'South End'],
  ['warren-tavern', 'Warren Tavern', 'Charlestown'],
]);

export function barDirectory() {
  const onRounds = venueList.map(({ id, name, neighborhood, fictional }) => ({ id, name, neighborhood: neighborhood ?? 'Boston', onRounds: true,
    ...(fictional && { fictional: true }) }));
  const others = otherBars.filter(([id]) => !Object.hasOwn(venues, id))
    .map(([id, name, neighborhood]) => ({ id, name, neighborhood, onRounds: false }));
  const byName = (a, b) => a.name.replace(/^The /, '').localeCompare(b.name.replace(/^The /, ''));
  return [...onRounds.sort(byName), ...others.sort(byName)];
}
