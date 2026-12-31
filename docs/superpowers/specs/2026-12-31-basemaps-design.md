# Basemaps

**Why:** recognise the area around a home.

**Approved:** 2026-12-31. Satellite was part of the first design, and was dropped the same day.

## What it does

- A layers button above the dark mode button opens a small menu: Plain or Streets.
- **Plain** is the original grey map, and the only one that dark mode changes. **Streets** has coloured roads and parks.
- The map starts on Plain, and the browser remembers the choice.
- Switching keeps the budget, matches, pins and open popup.

## Approaches

1. **OpenFreeMap's street style (chosen).** Free, with no key, and from the service we already use.
2. Google's own map tiles. They cannot be used without a key and billing turned on.
3. Replace Plain with Streets. Simplest, but its colours compete with the value colours.

## Why there is no satellite map

- Esri's photos are the best found, but need an account and a key that expires within a year.
- The City's own photos cannot be used: its server refuses requests from other websites, and the tiled set is from 2020.
