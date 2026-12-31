# Edmonton home finder

A 3D map of assessed home values in Edmonton that also ranks homes by what you want close by: bus stops, bike routes, parks, playgrounds and schools. It covers one neighbourhood so far, The Hamptons.

Found a listing you like? Add its address and asking price to see how it scores on what matters to you, and how the price compares with the City's assessment. Your list is saved in your browser and never sent anywhere.

The layers button at the top right switches the map between Plain, Streets and Satellite.

Press "Street view" on any home to look around outside it. Google receives that home's location, and only when you press the button.

**Live map:** https://setab-as.github.io/edmonton-home-finder/

## Run it

You need Python 3.9 or newer. There is nothing to install.

```
python -m http.server 8123 --directory site
```

Then open http://localhost:8123.

## Refresh the data, or try another neighbourhood

```
python scripts/build_data.py          # The Hamptons (id 4461)
python scripts/build_data.py <id>     # another neighbourhood
```

This downloads from [City of Edmonton Open Data](https://data.edmonton.ca) and [OpenStreetMap](https://www.openstreetmap.org/copyright), and replaces `site/data/area.json`. Neighbourhood ids are in the [neighbourhood list](https://data.edmonton.ca/d/3b6m-fezs). Only The Hamptons has been checked so far.

## Update the live map

GitHub Pages serves the `gh-pages` branch, which is a copy of `site/`. Commit your changes, then:

```
git subtree push --prefix site origin gh-pages
```

## Test it

The second command needs Node 22 or newer.

```
python -m unittest discover -s tests
node --test "tests/*.test.mjs"
```

## How it works

| Path | What it does |
|---|---|
| `scripts/build_data.py` | Downloads the data, matches assessments to buildings, measures distances |
| `scripts/routes.py` | Works out walking and driving distances along streets and paths |
| `site/score.js` | Match scores and ranking. The distance limits are at the top |
| `site/shortlist.js` | Finds a home from a typed address or link, and compares prices |
| `site/basemaps.js` | The Plain, Streets and Satellite maps |
| `site/streetview.js` | The Google Street View addresses |
| `site/app.js` | The map, the widgets and dark mode. The map colours are at the top |
| `site/vendor/maplibre` | MapLibre GL JS 6.23.1, unmodified |

**Matching.** An assessment belongs to the building outline it falls inside, or else the nearest one within 15 m. Outlines under 55 m² are treated as garages and skipped.

**Distances.** A route starts on the street in the home's address and follows OpenStreetMap's streets, sidewalks and paths to the nearest amenity on foot. The driving distance is to that same amenity and obeys one-way streets. Both are worked out when the data is built, so the page itself never asks for a route.

**Scoring.** Each amenity earns full marks within a short walk and falls evenly to zero further out. The match is the average, weighted by the sliders.

## Know the limits

- Assessed value is a property tax estimate, not a sale price. It can lag the market, so an asking price above or below it is not proof of a bad or good deal.
- Listings are never fetched. You add each home yourself, and nothing checks whether it is still for sale.
- Building outlines are from 2019. Newer homes without one appear as dots.
- Residential accounts under $50,000 are left out. In The Hamptons there are 544, all under $10,000, and they appear to be parking stalls.
- The City lists all the homes in a condo complex at one spot. The map shares them across the complex's buildings by using zoning areas: if the only homes in an area are condos, its other buildings are treated as part of the complex.
- Distances are estimates. They are only as good as OpenStreetMap, where a missing path makes a walk look longer, and they end at the edge of a park or school, not at its door.
- Street view uses a Google embed that needs no key, but that Google does not document, so it could stop working. The "Open in Google Maps" link under it is documented.
- Satellite uses Esri's World Imagery without an account. It works, but Esri's terms for using it that way have not been confirmed.

The street maps are from [OpenFreeMap](https://openfreemap.org), the aerial photos are from [Esri](https://www.esri.com) (Esri, Vantor, Earthstar Geographics, and the GIS User Community), and the typeface, Overpass, loads from Google Fonts. The page needs an internet connection.
