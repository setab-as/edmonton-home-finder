// Finding a home from what someone typed, and judging it. No map or page code in here.

const SHORT = {
  st: 'street', av: 'avenue', ave: 'avenue', rd: 'road', cr: 'crescent', cres: 'crescent',
  dr: 'drive', pl: 'place', ct: 'court', crt: 'court', cl: 'close', wy: 'way', pt: 'point', ga: 'gate',
};
const QUADRANTS = new Set(['nw', 'ne', 'sw', 'se']);

/**
 * Breaks an address into plain words, so that different spellings compare equal.
 *
 * "20408 - 51 Ave. NW" and "20408 51 Avenue NW" both give ["20408", "51", "avenue"]. To accept another
 * short form, add it to SHORT.
 *
 * @param {string} text An address, or any text that contains one.
 * @returns {string[]} Lower case words, without the quadrant.
 */
export function words(text) {
  return text.toLowerCase().split(/[^a-z0-9]+/)
    .filter((w) => w && !QUADRANTS.has(w)).map((w) => SHORT[w] ?? w);
}

/**
 * Lists every address on the map, so that typed ones can be looked up.
 *
 * @param {Object[]} places Homes from a neighbourhood's data file. Buildings with several homes list them in `homes`.
 * @returns {Map<string, {place: Object, address: string, units: Map<string, number>}>} Entries by plain
 *   address. `units` holds each unit's assessed value, under "" for a home with no unit number.
 */
export function buildIndex(places) {
  const index = new Map();
  for (const place of places) {
    for (const [address, unit, value] of place.homes ?? [[place.address, '', place.value]]) {
      const key = words(address).join(' ');
      if (!index.has(key)) index.set(key, { place, address, units: new Map() });
      index.get(key).units.set(unit, value);
    }
  }
  return index;
}

/**
 * Looks for a known address anywhere in some text, so a listing link can work too.
 *
 * @param {Map} index What `buildIndex` returned.
 * @param {string} text What someone typed or pasted.
 * @returns {?{entry: Object, unit: string}} The entry, and the unit if a real one came just before the
 *   address. Null if no known address is in the text.
 */
export function find(index, text) {
  const all = words(text);
  for (let size = Math.min(5, all.length); size > 1; size--) {
    for (let i = 0; i + size <= all.length; i++) {
      const entry = index.get(all.slice(i, i + size).join(' '));
      if (!entry) continue;
      const before = all[i - 1];
      return { entry, unit: before && entry.units.has(before) ? before : '' };
    }
  }
  return null;
}

/**
 * Lists the addresses that start with what has been typed so far.
 *
 * @param {Map} index What `buildIndex` returned.
 * @param {string} text What has been typed.
 * @param {number} limit Most addresses to return.
 * @returns {string[]} Addresses as they should be shown. Empty if nothing was typed.
 */
export function suggest(index, text, limit = 8) {
  const start = words(text).join(' ');
  const found = [];
  if (!start) return found;
  for (const [key, entry] of index) {
    if (key.startsWith(start) && found.push(entry.address) === limit) break;
  }
  return found;
}

/**
 * Whether an address has several homes, so that a unit number is needed to tell them apart.
 *
 * @param {{units: Map<string, number>}} entry An entry from `buildIndex`.
 * @returns {boolean} True for condos.
 */
export const needsUnit = (entry) => entry.units.size > 1;

/**
 * Reads a price however it is written: "$479,900", "479900", "479.9k" or "1.2M".
 *
 * @param {string} text What someone typed.
 * @returns {?number} Dollars, null if blank, or NaN if it is not a price of at least $10,000.
 */
export function parsePrice(text) {
  const clean = text.replace(/[$,\s]/g, '').toLowerCase();
  if (!clean) return null;
  const match = /^(\d+(?:\.\d+)?)(k|m)?$/.exec(clean);
  const price = match ? match[1] * ({ k: 1e3, m: 1e6 }[match[2]] ?? 1) : NaN;
  return price >= 10_000 ? Math.round(price) : NaN;
}

/**
 * Checks a web address. Only ordinary web links pass, so a saved link can never run code.
 *
 * @param {string} text What someone typed or pasted. "https://" may be left out.
 * @returns {?string} The full link, "" if blank, or null if it is not a web address.
 */
export function parseLink(text) {
  const clean = text.trim();
  if (!clean) return '';
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(clean) ? clean : `https://${clean}`);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname.includes('.') ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Compares an asking price with an assessment.
 *
 * @param {number} asking Asking price in dollars.
 * @param {number} assessed Assessed value in dollars.
 * @returns {number} Whole percent. Above 0 means the asking price is higher.
 */
export function gap(asking, assessed) {
  return Math.round((100 * (asking - assessed)) / assessed);
}

/**
 * Works out what share of homes a score beats. Equal scores do not count as beaten.
 *
 * @param {number} score The score to place, from 0 to 100.
 * @param {[number, number][]} scored A [score, number of homes] pair for each building.
 * @returns {number} Whole percent, rounded down.
 */
export function betterThan(score, scored) {
  let lower = 0, total = 0;
  for (const [other, homes] of scored) {
    total += homes;
    if (other < score) lower += homes;
  }
  return total ? Math.floor((100 * lower) / total) : 0;
}
