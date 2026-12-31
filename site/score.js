// How well a home fits what someone cares about. No map or page code in here.

// Straight-line metres: full marks up to `full`, falling evenly to nothing at `none`.
export const FACTORS = [
  { key: 'transit', label: 'Bus stops', one: 'Bus stop', full: 100, none: 500 },
  { key: 'bike', label: 'Bike routes', one: 'Bike route', full: 50, none: 400 },
  { key: 'park', label: 'Parks', one: 'Park', full: 100, none: 600 },
  { key: 'playground', label: 'Playgrounds', one: 'Playground', full: 150, none: 1000 },
  { key: 'school', label: 'Schools', one: 'School', full: 250, none: 1200 },
];

export function closeness(metres, { full, none }) {
  if (metres == null) return 0;
  return Math.max(0, Math.min(1, (none - metres) / (none - full)));
}

/** 0 to 100, or null when nothing has been marked as important. */
export function matchScore(home, weights) {
  let sum = 0, total = 0;
  for (const factor of FACTORS) {
    const weight = weights[factor.key] || 0;
    sum += weight * closeness(home[factor.key], factor);
    total += weight;
  }
  return total ? (100 * sum) / total : null;
}

/** Homes in a building that fall inside the budget. */
export function homesInBudget(home, [low, high]) {
  return home.prices.filter((p) => p >= low && p <= high).length;
}

/** Best first; equal scores go to whichever is closer to what matters. */
export function rank(homes, weights) {
  const travel = (h) => FACTORS.reduce((s, f) => s + (weights[f.key] || 0) * (h[f.key] ?? 5000), 0);
  return homes
    .map((home) => ({ home, score: matchScore(home, weights), travel: travel(home) }))
    .sort((a, b) => b.score - a.score || a.travel - b.travel);
}

/** Which colour step a number belongs to, given the upper edges of all but the last. */
export function step(value, edges) {
  const i = edges.findIndex((edge) => value < edge);
  return i < 0 ? edges.length : i;
}
