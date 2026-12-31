# Street view

**Why:** see what a home and its street look like without leaving the map.

**Approved:** 2026-12-31.

## What it does

- Each home's popup has a "Street view" button beside "Consider this home".
- It opens a large window over the map, facing the building that was clicked. In a condo complex that is the clicked building, not the complex's listed spot.
- The close button, a click outside, or Escape returns to the map as it was. Escape stops working once you click into the photo, because Google's frame then has the keyboard.
- "Open in Google Maps" sits under the viewer, as a backup if the embed stops working.
- Google is not told a building's location until its button is pressed. The README says so.

## Approaches

1. **Google embed without a key (chosen).** Nothing to set up. It is not in Google's documentation, so it could stop working.
2. Google Maps Embed API. Documented and free, but needs a billing account and a public key. Google's terms for it also rule out street view on the same screen as a map that is not Google's, so it is not a fallback either.
3. A link to Google Maps only. Documented, but leaves the page.

Mapillary and Panoramax were ruled out: neither has photos of the residential streets in The Hamptons.

## Not included

Photos in the popup itself, a street view button in the shortlist, and any check that Google has a photo of a given home.
