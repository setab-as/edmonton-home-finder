# Edmonton home finder

A 3D map of assessed home values in Edmonton that also ranks homes by what you want close by: bus stops, bike routes, parks, playgrounds and schools. It covers the whole city, one neighbourhood at a time. Search for one under the title to switch to it.

Found a listing you like? Add its address and asking price to see how it scores on what matters to you, and how the price compares with the City's assessment. Your list is saved in your browser and never sent anywhere.

The layers button at the top right switches the map between Plain and Streets.

Press "Street view" on any home to look around outside it. Google receives that home's location, and only when you press the button.

**Live map:** https://setab-as.github.io/edmonton-home-finder/

## Run it

You need Python 3.9 or newer. There is nothing to install.

```
python -m http.server 8123 --directory site
```

Then open http://localhost:8123.

## Refresh the data

```
python scripts/build_data.py              # The Hamptons (id 4461)
python scripts/build_data.py 1090 5570    # any others, by id; this is Downtown and Windermere
```

This downloads from [City of Edmonton Open Data](https://data.edmonton.ca) and [OpenStreetMap](https://www.openstreetmap.org/copyright), and writes one file per neighbourhood in `site/data/areas/`. It then updates `site/data/city.json`, which lists every neighbourhood built so far. Ids are in the [neighbourhood list](https://data.edmonton.ca/d/65fr-66s6).

To refresh the whole city, delete `.cache` and the files in `site/data/areas/`, then use the batch builder. It downloads what neighbourhoods share only once, warns about any that did not build well, and carries on where it left off if you stop it. The city takes about half an hour with four jobs, and comes to 290 MB:

```
python scripts/build_city.py --next 400 --jobs 4   # everything not built yet, or fewer at a time
python scripts/build_city.py --only 4461 1090      # these ones, even if already built
```

Each job needs about half a gigabyte of memory, so use fewer if your computer is busy. The shared downloads are kept in `.cache`.

The map opens the neighbourhood you last chose, or The Hamptons on a first visit.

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
| `scripts/build_city.py` | Builds many neighbourhoods and checks each one. The limits for warnings are at the top |
| `scripts/routes.py` | Works out walking and driving distances along streets and paths |
| `site/areas.js` | Finds a neighbourhood from a typed name. Old names are at the top |
| `site/score.js` | Match scores and ranking. The distance limits are at the top |
| `site/shortlist.js` | Finds a home from a typed address or link, and compares prices |
| `site/basemaps.js` | The Plain and Streets maps |
| `site/streetview.js` | The Google Street View addresses |
| `site/app.js` | The map, the widgets and dark mode. The map colours are at the top |
| `site/vendor/maplibre` | MapLibre GL JS 6.23.1, unmodified |

**Matching.** An assessment belongs to the building outline it falls inside, or else the nearest one within 15 m. Outlines under 55 m² are treated as garages and skipped. The City often pins a condo to the middle of its site, so one that matches nothing takes the empty building within 45 m whose size best suits its number of homes.

**Distances.** A route starts on the street in the home's address and follows OpenStreetMap's streets, sidewalks and paths to the nearest amenity on foot. The driving distance is to that same amenity and obeys one-way streets. Both are worked out when the data is built, so the page itself never asks for a route.

**Scoring.** Each amenity earns full marks within a short walk and falls evenly to zero further out. The match is the average, weighted by the sliders.

## Know the limits

- Assessed value is a property tax estimate, not a sale price. It can lag the market, so an asking price above or below it is not proof of a bad or good deal.
- Listings are never fetched. You add each home yourself, and nothing checks whether it is still for sale.
- Building outlines are from 2019. Newer homes without one appear as dots, which is most of the homes in a new suburb such as Keswick.
- Empty lots and unfinished houses are left out of the homes, though the City taxes them as residential too. They are the accounts with no year built and no floor space.
- Residential accounts under $50,000 are left out. In The Hamptons there are 544, all under $10,000, and they appear to be parking stalls.
- The City lists all the homes in a condo complex at one spot. The map shares them across the complex's buildings by using zoning areas: if the only homes in an area are condos, its other buildings are treated as part of the complex.
- Distances are estimates. They are only as good as OpenStreetMap, where a missing path makes a walk look longer, and they end at the edge of a park or school, not at its door.
- Street view uses a Google embed that needs no key, but that Google does not document, so it could stop working. The "Open in Google Maps" link under it is documented.

The street maps are from [OpenFreeMap](https://openfreemap.org) and the typeface, Overpass, loads from Google Fonts, so the page needs an internet connection.
