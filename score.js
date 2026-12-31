// How well a home fits what someone cares about. No map or page code in here.

// Metres on foot: full marks up to `full`, falling evenly to nothing at `none`.
export const FACTORS = [
  { key: 'transit', label: 'Bus stops', one: 'Bus stop', full: 150, none: 800 },
  { key: 'bike', label: 'Bike routes', one: 'Bike route', full: 100, none: 700 },
  { key: 'park', label: 'Parks', one: 'Park', full: 150, none: 1000 },
  { key: 'playground', label: 'Playgrounds', one: 'Playground', full: 250, none: 1600 },
  { key: 'school', label: 'Schools', one: 'School', full: 400, none: 1900 },
];

/**
 * Turns a distance into a mark from 0 to 1.
 *
 * To change how far is "too far", edit `full` and `none` in FACTORS, not this function.
 *
 * @param {?number} metres Walking distance to the nearest amenity, or null if there is none.
 * @param {{full: number, none: number}} factor One entry of FACTORS.
 * @returns {number} 1 at `full` metres or closer, 0 at `none` or further, a straight line between.
 */
export function closeness(metres, { full, none }) {
  if (metres == null) return 0;
  return Math.max(0, Math.min(1, (none - metres) / (none - full)));
}

/**
 * Scores one home: the average closeness of every amenity, weighted by the sliders.
 *
 * Only the balance between weights matters, because the total is divided back out.
 *
 * @param {Object} home Needs a distance in metres under each FACTORS key, such as `home.transit`.
 * @param {Object<string, number>} weights Slider position (0 to 3) for each FACTORS key.
 * @returns {?number} 0 to 100, or null when every weight is 0.
 */
export function matchScore(home, weights) {
  let sum = 0, total = 0;
  for (const factor of FACTORS) {
    const weight = weights[factor.key] || 0;
    sum += weight * closeness(home[factor.key], factor);
    total += weight;
  }
  return total ? (100 * sum) / total : null;
}

/**
 * Counts the homes in a building that fall inside the budget.
 *
 * @param {{prices: number[]}} home A building, with one price for each home in it.
 * @param {[number, number]} limits Lowest and highest price, both included.
 * @returns {number} How many homes fit. 0 means the building is greyed out.
 */
export function homesInBudget(home, [low, high]) {
  return home.prices.filter((p) => p >= low && p <= high).length;
}

/**
 * Sorts homes from best match to worst.
 *
 * Equal scores go to the home with the smaller weighted distance. A missing amenity counts as 5000 m
 * in that tie-break. To rank by something else, such as price, edit the `.sort(...)` line.
 *
 * @param {Object[]} homes Homes to rank, already filtered by budget.
 * @param {Object<string, number>} weights Slider position (0 to 3) for each FACTORS key.
 * @returns {{home: Object, score: ?number, travel: number}[]} A new list, best first.
 */
export function rank(homes, weights) {
  /**
   * Adds up a home's distances, each multiplied by its weight.
   *
   * @param {Object} h A home.
   * @returns {number} Weighted metres. Lower is better.
   */
  const travel = (h) => FACTORS.reduce((s, f) => s + (weights[f.key] || 0) * (h[f.key] ?? 5000), 0);
  return homes
    .map((home) => ({ home, score: matchScore(home, weights), travel: travel(home) }))
    .sort((a, b) => b.score - a.score || a.travel - b.travel);
}

/**
 * Finds which colour band a number belongs to.
 *
 * With edges [400, 500], 399 is band 0, 400 is band 1 and 500 is band 2.
 *
 * @param {number} value The price or score to place.
 * @param {number[]} edges Where each band after the first begins, in rising order.
 * @returns {number} Position in the matching `colours` list, starting from 0.
 */
export function step(value, edges) {
  const i = edges.findIndex((edge) => value < edge);
  return i < 0 ? edges.length : i;
}
