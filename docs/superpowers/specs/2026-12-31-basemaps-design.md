# Basemaps

**Why:** recognise the area, and see what is really around a home.

**Approved:** 2026-12-31.

## What it does

- A layers button above the dark mode button opens a small menu: Plain, Streets or Satellite.
- **Plain** is the original grey map, and the only one that dark mode changes. **Streets** has coloured roads and parks. **Satellite** is aerial photos with street names.
- The map starts on Plain, and the browser remembers the choice.
- Homes are partly see-through on Satellite, so the roofs show underneath. They are nearly solid from afar, where the value colours would otherwise wash out, and clear as you zoom in.
- Switching keeps the budget, matches, pins and open popup.
- Esri is credited on the map and in the README.

## Approaches

1. **OpenFreeMap streets and Esri photos (chosen).** No key or cost. Esri's terms for using the photos without an account are not confirmed, so check them before Satellite goes live.
2. Google's own map tiles. They need billing and a key that anyone could read on the public page.
3. Replace Plain with Streets. Simplest, but its colours compete with the value colours.

The City's own aerial photos were ruled out: its server refuses requests from other websites, and the tiled set is from 2020.
