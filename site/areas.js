// Finding a neighbourhood from what someone typed. No map or page code in here.

// Names people still use for a neighbourhood that has since been renamed, by its id.
export const ALSO_KNOWN = { 1151: 'Oliver' };

/**
 * Reduces a name to plain letters, so that "Wîhkwêntôwin" can be typed as "wihkwentowin".
 *
 * @param {string} text A name, or part of one.
 * @returns {string} Lower case, with no accents, and single spaces in place of punctuation.
 */
const plain = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Lists the neighbourhoods that match what has been typed so far.
 *
 * To let an old name find a neighbourhood, add it to ALSO_KNOWN.
 *
 * @param {{id: number, name: string}[]} areas Neighbourhoods, as listed in city.json.
 * @param {string} text What has been typed.
 * @param {number} limit Most neighbourhoods to return.
 * @returns {Object[]} Names that start with the text, then names with a word that does, then names that
 *   contain it anywhere. Empty if nothing was typed.
 */
export function searchAreas(areas, text, limit = 8) {
  const typed = plain(text);
  if (!typed) return [];
  const ranked = areas.map((area) => {
    const names = [area.name, ALSO_KNOWN[area.id] ?? ''].map(plain);
    const place = [(n) => n.startsWith(typed), (n) => n.includes(` ${typed}`), (n) => n.includes(typed)]
      .findIndex((matches) => names.some(matches));
    return { area, place };
  });
  return ranked.filter(({ place }) => place >= 0).sort((a, b) => a.place - b.place)
    .slice(0, limit).map(({ area }) => area);
}
