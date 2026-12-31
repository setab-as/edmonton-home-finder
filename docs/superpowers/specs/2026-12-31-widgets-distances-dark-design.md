# Widgets, route distances and dark mode

**Why:** the left bar was getting cluttered, and straight lines made homes look closer to things than they are.

**Approved:** 2026-12-31.

## What it does

- **Widgets.** The map fills the screen. A column of buttons (Budget, Nearby, Matches, Saved, About) opens one card at a time, and the colour key stays in view. Phones show every card, stacked under the map.
- **Distances.** Popups show walking and driving distance. Homes are scored on the walk, with the limits in `site/score.js` raised so that typical scores stay about the same.
- **Dark mode.** It starts from the device's setting. The button above the zoom buttons changes it, and the browser remembers.

## Approaches

**Distances**
1. **OpenStreetMap, worked out when the data is built (chosen).** Free, no key, and the page stays fast.
2. Google Routes API. Its terms rule out saving the results, and using them with a map that is not Google's.
3. Links to directions in Google Maps. No distances on the page, so nothing to score.

**Widgets**
1. **Buttons that open one card (chosen).** Leaves the most map in view. The sliders and rankings cannot be seen together, so each links to the other.
2. Cards on both sides. Everything in view, but it covers the most map.
3. Cards that can be dragged. More code, and cards can end up covering each other.
