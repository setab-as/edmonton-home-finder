"""Build the map data for Edmonton neighbourhoods from the City's open data portal.

Streets and paths, for walking and driving distances, come from OpenStreetMap.

    python scripts/build_data.py              # The Hamptons
    python scripts/build_data.py 1090 5570    # any neighbourhood ids

Needs only the Python standard library. Writes site/data/areas/<id>.json for each one, then
site/data/city.json, which lists every neighbourhood built so far.
"""
import http.client
import json
import math
import statistics
import sys
import time
import urllib.parse
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

import routes

PORTAL = "https://data.edmonton.ca/resource/"
DATA = Path(__file__).resolve().parent.parent / "site" / "data"
PAGE = 50_000

# What homes are measured to. The same keys as FACTORS in site/score.js.
AMENITIES = ("transit", "bike", "park", "playground", "school")
# The columns used from the details dataset.
DETAILS = "account_number,lot_size,year_built,total_gross_area"
# Datasets that neighbourhoods share: the City's dataset id, and the column holding each row's shape.
SHARED = {
    "parks": ("gdd9-eqv9", "geometry_multipolygon"),
    "bike": ("vd4b-a4iv", "geometry_line"),
    "stops": ("4vt2-8zrq", "geometry_point"),
    "playgrounds": ("9nqb-w48x", "geometry_point"),
    "public_schools": ("996c-239n", None),
    "catholic_schools": ("gfxq-u8uu", None),
}
# Every building and dot in the city has its own id: its neighbourhood's id times this, plus a number.
ID_STEP = 100_000
# Within a neighbourhood, buildings count up from 1 and dots from here.
FIRST_DOT = 50_000

# Residential accounts below this are titled parking stalls and storage, not homes.
MIN_HOME_VALUE = 50_000
# Outlines smaller than this are garages and sheds; never the home itself.
MIN_HOUSE_AREA = 55
# How far an assessment point may sit from the outline it belongs to.
SNAP_METRES = 15
# A building with at least this many homes is a condo that may share its homes with others.
MIN_CONDO_HOMES = 3
# When a condo's pin matches no building, look this far for an empty one that suits it...
CONDO_REACH = 45
# ...with at least this footprint and height, which rules out garages and clubhouses...
MIN_CONDO_AREA, MIN_CONDO_HEIGHT = 100, 5
# ...and about this much floor space for each home, in square metres, counting 3 m to a storey.
HOME_SPACE = 90
# The building outlines are from this year. Anything newer has none.
OUTLINES = 2019
# Look this far past the boundary, so homes at the edge still find their nearest stop.
AMENITY_MARGIN = 2_500
# Streets reach a little further still, for routes that leave the area and come back.
STREET_MARGIN = 3_000


# ---------- geometry (everything in metres on a flat local plane) ----------

class Plane:
    """Converts longitude and latitude to metres, treating the area as flat.

    That is accurate enough for one neighbourhood, but not for a whole province.

    :param lon: longitude of the centre, which becomes x = 0.
    :param lat: latitude of the centre, which becomes y = 0.
    """

    def __init__(self, lon, lat):
        self.lon, self.lat = lon, lat
        self.kx = 111_320 * math.cos(math.radians(lat))
        self.ky = 111_320

    def xy(self, p):
        """Convert one point.

        :param p: (longitude, latitude), as numbers or text.
        :return: (x, y) in metres east and north of the centre.
        """
        return (float(p[0]) - self.lon) * self.kx, (float(p[1]) - self.lat) * self.ky


class Shape:
    """A point, line or polygon in metres, with its bounding box in `box`.

    :param paths: lists of (x, y) vertices. A point is one path holding one vertex.
    :param closed: True for a polygon, so that it has an inside.
    :param holes: rings cut out of a polygon.
    :param info: a dict of anything worth remembering about it, such as its name or area.
    """

    def __init__(self, paths, closed=False, holes=(), info=None):
        self.paths, self.closed, self.holes, self.info = paths, closed, holes, info
        xs = [x for path in paths for x, _ in path]
        ys = [y for path in paths for _, y in path]
        self.box = min(xs), min(ys), max(xs), max(ys)

    def box_distance(self, x, y):
        """Distance to the bounding box: quick, and never more than the true distance.

        :param x: metres east.
        :param y: metres north.
        :return: metres, or 0 inside the box.
        """
        x0, y0, x1, y1 = self.box
        return math.hypot(max(x0 - x, 0, x - x1), max(y0 - y, 0, y - y1))

    def contains(self, x, y):
        """Whether a point is inside the polygon and not in one of its holes.

        :param x: metres east.
        :param y: metres north.
        :return: True or False. Always False for points and lines.
        """
        return (self.closed and any(in_ring(x, y, r) for r in self.paths)
                and not any(in_ring(x, y, r) for r in self.holes))

    def distance(self, x, y):
        """True distance to the shape.

        :param x: metres east.
        :param y: metres north.
        :return: metres to the closest edge, or 0 inside a polygon.
        """
        if self.contains(x, y):
            return 0.0
        return min(path_distance(x, y, p) for p in (*self.paths, *self.holes))


def in_ring(x, y, ring):
    """Whether a point is inside a ring, by ray casting.

    Imagine a line going right from the point: it crosses the ring an odd number of times
    if the point is inside.

    :param x: metres east.
    :param y: metres north.
    :param ring: list of (x, y) vertices.
    :return: True or False.
    """
    inside, j = False, len(ring) - 1
    for i, (xi, yi) in enumerate(ring):
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def path_distance(x, y, path):
    """Distance from a point to the closest spot on a line, not just to its vertices.

    :param x: metres east.
    :param y: metres north.
    :param path: list of (x, y) vertices. A single vertex is treated as a point.
    :return: metres.
    """
    if len(path) == 1:
        return math.hypot(path[0][0] - x, path[0][1] - y)
    best = math.inf
    for (ax, ay), (bx, by) in zip(path, path[1:]):
        dx, dy = bx - ax, by - ay
        length2 = dx * dx + dy * dy
        t = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / length2)) if length2 else 0
        best = min(best, math.hypot(ax + t * dx - x, ay + t * dy - y))
    return best


def ring_area(ring):
    """Area inside a ring, by the shoelace formula.

    :param ring: list of (x, y) vertices in metres.
    :return: square metres.
    """
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1]))) / 2


def nearest(x, y, shapes, limit=math.inf):
    """Find the closest shape to a point.

    It checks shapes in order of bounding box distance, and stops once no remaining box
    could beat the best so far.

    :param x: metres east.
    :param y: metres north.
    :param shapes: list of Shape to search.
    :param limit: ignore anything further than this many metres.
    :return: (distance, shape), or (None, None) if nothing is within the limit.
    """
    best, found = limit, None
    for gap, i in sorted((s.box_distance(x, y), i) for i, s in enumerate(shapes)):
        if gap > best:
            break
        d = shapes[i].distance(x, y)
        if d <= best and (found is None or d < best):
            best, found = d, shapes[i]
    return (best, found) if found else (None, None)


def polygons(geometry, plane):
    """Turn a GeoJSON MultiPolygon into Shapes.

    :param geometry: the MultiPolygon, in longitude and latitude.
    :param plane: the Plane used to convert it to metres.
    :return: list with one Shape per polygon, with no `info` yet.
    """
    return [Shape([[plane.xy(p) for p in poly[0]]], True,
                  [[plane.xy(p) for p in hole] for hole in poly[1:]])
            for poly in geometry["coordinates"]]


# ---------- matching assessments to buildings ----------

def match_building(x, y, shapes):
    """Find the outline a home belongs to: the one it is in, else the nearest house-sized one.

    To match more loosely or strictly, edit SNAP_METRES and MIN_HOUSE_AREA at the top.

    :param x: metres east.
    :param y: metres north.
    :param shapes: building Shapes, each with an "area" in its info.
    :return: the matching Shape, or None if nothing is close enough.
    """
    close = [s for s in shapes
             if s.info["area"] >= MIN_HOUSE_AREA and s.box_distance(x, y) <= SNAP_METRES]
    return nearest(x, y, close, SNAP_METRES)[1]


def place_condos(condos, buildings):
    """Find a building for each condo that the City has pinned to the middle of its site.

    The closest building is often a garage or a neighbour's, so this picks the one nearby whose size best
    suits the number of homes. The largest condos choose first. To be looser or stricter, edit CONDO_REACH
    and the lines below it at the top.

    :param condos: {any key: (x, y, number of homes)}, in metres.
    :param buildings: Shapes that nothing else is matched to, with "id", "area" and "height" in their info.
    :return: {key: building id}. Condos with no suitable building are left out.
    """
    fits = [s for s in buildings
            if s.info["area"] >= MIN_CONDO_AREA and s.info["height"] >= MIN_CONDO_HEIGHT]
    placed = {}
    for key, (x, y, homes) in sorted(condos.items(), key=lambda c: -c[1][2]):
        near = [s for s in fits if s.info["id"] not in placed.values()
                and s.box_distance(x, y) <= CONDO_REACH and s.distance(x, y) <= CONDO_REACH]
        if near:
            placed[key] = min(near, key=lambda s: abs(math.log(
                s.info["area"] * round(s.info["height"] / 3) / homes / HOME_SPACE))).info["id"]
    return placed


def share_condos(buildings, homes, zones):
    """Work out which unassessed buildings belong to which condo.

    The City lists every home in a complex at one spot, so the other buildings look empty.
    A zoning area whose only homes are condos is taken to be the complex's own site.
    To change what counts as a condo, edit MIN_CONDO_HOMES at the top.

    :param buildings: every building Shape, with "id" and "area" in its info.
    :param homes: {building id: number of homes} for assessed buildings, 0 for a business.
    :param zones: zoning area Shapes.
    :return: {building id: id of the condo building that holds its homes}.
    """
    def centre(shape):
        """Centre of a shape's bounding box.

        :param shape: any Shape.
        :return: (x, y) in metres.
        """
        x0, y0, x1, y1 = shape.box
        return (x0 + x1) / 2, (y0 + y1) / 2

    shared = {}
    for zone in zones:
        inside = [s for s in buildings if zone.contains(*centre(s))]
        counts = [homes.get(s.info["id"], 0) for s in inside]
        condos = [s for s, n in zip(inside, counts) if n >= MIN_CONDO_HOMES]
        if not condos or any(0 < n < MIN_CONDO_HOMES for n in counts):
            continue
        for s in inside:
            if s.info["id"] not in homes and s.info["area"] >= MIN_HOUSE_AREA:
                owner = min(condos, key=lambda c: math.dist(centre(c), centre(s)))
                shared[s.info["id"]] = owner.info["id"]
    return shared


def belongs(row, area_id, plane, outline):
    """Whether an account is in a neighbourhood.

    The City's own label decides. Some accounts have none, so those go by where they stand.

    :param row: one assessment from the portal.
    :param area_id: the City's neighbourhood id.
    :param plane: the Plane used to convert to metres.
    :param outline: the neighbourhood's Shapes.
    :return: True or False.
    """
    if row.get("neighbourhood_id"):
        return int(row["neighbourhood_id"]) == area_id
    if not row.get("longitude"):
        return False
    x, y = plane.xy((row["longitude"], row["latitude"]))
    return any(o.contains(x, y) for o in outline)


def address_of(row):
    """Write an address neatly, such as "5122 213A Street NW".

    :param row: one assessment from the portal.
    :return: the address, or "" if the row has none.
    """
    street = row.get("street_name", "").title()
    if street[-3:] in (" Nw", " Sw", " Ne", " Se"):
        street = street[:-2] + street[-2:].upper()
    return f'{row.get("house_number", "")} {street}'.strip()


def is_empty(details):
    """Whether nothing is built on a property yet, going by the City's details about it.

    The City taxes empty lots and unfinished houses as residential, just like homes.

    :param details: its row from the details dataset, or {} if it has none.
    :return: True if the row has neither a year built nor any floor space. False if there is no row.
    """
    return bool(details) and not number(details.get("year_built")) and not number(details.get("total_gross_area"))


def kind_of(accounts):
    """Decide what sort of building this is. Any residential account makes it a home.

    :param accounts: every account on the building.
    :return: "home", "rental" or "business".
    """
    classes = {a["tax_class"] for a in accounts}
    if "Residential" in classes:
        return "home"
    return "rental" if "Other Residential" in classes else "business"


def summarise(accounts):
    """Collect what the map says about a building, from every account on it.

    To show something new in the popup, add it to `out` here, then use it in `details` in
    site/app.js. Accounts under MIN_HOME_VALUE are left out of homes as parking stalls, and so are
    empty lots. With nothing but empty lots, the kind is "land".

    :param accounts: list of dicts with value, tax_class, address, unit, lot, year and empty.
    :return: dict of facts, where "value" is the median, or None if only parking is left. With
        several homes, "homes" lists each one as [address, unit, value].
    """
    kind = kind_of(accounts)
    if kind == "home":
        accounts = [a for a in accounts
                    if a["tax_class"] == "Residential" and a["value"] >= MIN_HOME_VALUE]
        if not accounts:
            return None
        built = [a for a in accounts if not a["empty"]]
        accounts, kind = (built, "home") if built else (accounts, "land")
    values = [a["value"] for a in accounts]
    years = [a["year"] for a in accounts if a["year"]]
    addresses = sorted({a["address"] for a in accounts if a["address"]})
    out = {"kind": kind, "units": len(accounts), "address": addresses[0] if addresses else "",
           "addresses": len(addresses), "year": round(statistics.median(years)) if years else None}
    if kind == "home":
        out |= {"value": round(statistics.median(values)), "low": min(values), "high": max(values)}
        if len(accounts) > 1:
            out["homes"] = sorted([a["address"], a["unit"], a["value"]] for a in accounts)
    else:
        out["total"] = sum(values)
    if kind in ("home", "land") and len(accounts) == 1:
        out["lot"] = accounts[0]["lot"]
    return out


# ---------- the portal ----------

def fetch(dataset, where="", select="", group=""):
    """Download every matching row of one City dataset, a page at a time.

    :param dataset: the id at the end of the dataset's web address, such as "q7d6-ambg".
    :param where: filter in the portal's query language, or "" for every row.
    :param select: comma-separated columns to download, or "" for all of them.
    :param group: a column to group rows by, for counting, or "" for no grouping.
    :return: list of dicts, one per row. Most values arrive as text. Each page is tried three times.
    """
    rows = []
    while True:
        params = {"$limit": PAGE, "$offset": len(rows), "$order": group or ":id"}
        if where:
            params["$where"] = where
        if select:
            params["$select"] = select
        if group:
            params["$group"] = group
        for wait in (3, 15, None):
            try:
                with urllib.request.urlopen(f"{PORTAL}{dataset}.json?{urllib.parse.urlencode(params)}",
                                            timeout=90) as r:
                    page = json.load(r)
                break
            except (OSError, http.client.HTTPException):
                if wait is None:
                    raise
                time.sleep(wait)
        rows += page
        if len(page) < PAGE:
            return rows


def bounds(geometry, margin=0):
    """Find the box around a MultiPolygon.

    :param geometry: GeoJSON MultiPolygon in longitude and latitude.
    :param margin: metres to add on every side.
    :return: (west, south, east, north) in degrees.
    """
    pts = [p for poly in geometry["coordinates"] for ring in poly for p in ring]
    lons, lats = [p[0] for p in pts], [p[1] for p in pts]
    dy = margin / 111_320
    dx = dy / math.cos(math.radians(lats[0]))
    return min(lons) - dx, min(lats) - dy, max(lons) + dx, max(lats) + dy


def box_query(field, box):
    """Write the filter that asks the portal for rows touching a box.

    :param field: the dataset's geometry column.
    :param box: (west, south, east, north), as `bounds` returns.
    :return: text for the `where` of `fetch`.
    """
    w, s, e, n = box
    return f"intersects({field},'POLYGON(({w} {s},{e} {s},{e} {n},{w} {n},{w} {s}))')"


def download(area_id, boundary, city=None):
    """Download all the datasets and the streets, five at a time.

    To add a dataset, add it to SHARED at the top. If it only matters inside the neighbourhood, add a
    line to `jobs` instead, holding the arguments for `fetch`.

    :param area_id: the City's neighbourhood id.
    :param boundary: the neighbourhood's MultiPolygon.
    :param city: a City from build_city.py to read the shared datasets and streets from, or None to
        download them.
    :return: {job name: list of rows}. The assessments include any nearby that have no
        neighbourhood id, for `belongs` to sort out.
    """
    near, wide = bounds(boundary), bounds(boundary, AMENITY_MARGIN)
    jobs = {
        "assessments": ("q7d6-ambg", f"neighbourhood_id={area_id} OR (neighbourhood_id IS NULL "
                                     f"AND {box_query('point_location', near)})"),
        "details": ("dkk9-cj3x", f"neighbourhood_id={area_id}",
                    DETAILS),
        "roofs": ("jpxi-a9a5", box_query("the_geom", near)),
        "zones": ("fixa-tstc", box_query("geometry_multipolygon", near)),
    }
    if not city:
        jobs |= {name: (dataset, box_query(column, wide) if column else "")
                 for name, (dataset, column) in SHARED.items()}
    with ThreadPoolExecutor(5) as pool:
        running = {name: pool.submit(fetch, *args) for name, args in jobs.items()}
        if not city:
            running["streets"] = pool.submit(routes.download, bounds(boundary, STREET_MARGIN))
        found = {name: job.result() for name, job in running.items()}
    if city:
        found |= {name: city.rows(name, wide) for name in SHARED}
        found["streets"] = city.rows("streets", bounds(boundary, STREET_MARGIN))
    return found


def details_for(numbers):
    """Download the lot size, year built and floor space of particular accounts.

    :param numbers: account numbers, as text.
    :return: list of rows. Accounts the City has no details for are left out.
    """
    rows = []
    for i in range(0, len(numbers), 200):  # more at once would make the web address too long
        listed = ",".join(f"'{n}'" for n in numbers[i:i + 200])
        rows += fetch("dkk9-cj3x", f"account_number in ({listed})", DETAILS)
    return rows


# ---------- putting it together ----------

def number(value):
    """Read a number that may be missing or badly written.

    :param value: usually text from the portal, or None.
    :return: a float, or None if it is not a number.
    """
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def amenities(raw, plane, box):
    """Turn the raw amenity rows into Shapes that distances can be measured to.

    To add a type, such as libraries, add its dataset to SHARED, a line to the dict returned
    here and its key to AMENITIES, then add the same key to FACTORS in site/score.js. That gives it a slider
    and a score. To draw it on the map too, add the key to "places" at the end of `build`, and
    to the lists of keys in `paint` and `addLayers` in site/app.js.

    :param raw: what `download` returned.
    :param plane: the Plane used to convert to metres.
    :param box: ignore points outside this (west, south, east, north).
    :return: {amenity key: list of Shapes, each with a "name" in its info}.
    """
    def points(rows, lon, lat, name):
        """Turn rows that each have one location into Shapes.

        :param rows: rows from the portal.
        :param lon: name of the longitude column.
        :param lat: name of the latitude column.
        :param name: name of the column to show as the label.
        :return: list of Shapes inside the box. Rows with no location are skipped.
        """
        found = []
        for r in rows:
            x, y = number(r.get(lon)), number(r.get(lat))
            if x and y and box[0] <= x <= box[2] and box[1] <= y <= box[3]:
                found.append(Shape([[plane.xy((x, y))]],
                                   info={"name": r.get(name, ""), "at": [x, y]}))
        return found

    parks = []
    for r in raw["parks"]:
        if r.get("status") == "Active" and r.get("geometry_multipolygon"):
            for s in polygons(r["geometry_multipolygon"], plane):
                s.info = {"name": r.get("common_name", "")}
                parks.append(s)
    bike = [Shape([[plane.xy(p) for p in line]], info={
                "name": "", "line": [[round(c, 6) for c in p] for p in line]})
            for r in raw["bike"] if r.get("geometry_line") and not r.get("route_coming_soon")
            for line in r["geometry_line"]["coordinates"]]
    return {
        "transit": points(raw["stops"], "stop_lon", "stop_lat", "stop_name"),
        "bike": bike,
        "park": parks,
        "playground": points(raw["playgrounds"], "longitude", "latitude", "name"),
        "school": points(raw["public_schools"], "longitude", "latitude", "school_nam")
        + points(raw["catholic_schools"], "longitude", "latitude", "school_name"),
    }


def build(area_id, city=None):
    """Do the whole job for one neighbourhood: download, match, measure and assemble.

    :param area_id: the City's neighbourhood id.
    :param city: passed on to `download`.
    :return: everything that goes in the neighbourhood's file. Stops the program if the id is unknown.
    """
    found = fetch("65fr-66s6", f"neighbourhood_number={area_id}")
    if not found:
        sys.exit(f"The City has no neighbourhood with id {area_id}.")
    boundary, name = found[0]["geometry_multipolygon"], found[0]["descriptive_name"]
    first = area_id * ID_STEP
    raw = download(area_id, boundary, city)
    box = bounds(boundary)
    plane = Plane((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)
    outline = polygons(boundary, plane)

    buildings = []
    for r in raw["roofs"]:
        for poly, shape in zip(r["the_geom"]["coordinates"], polygons(r["the_geom"], plane)):
            x0, y0, x1, y1 = shape.box
            if not any(o.contains((x0 + x1) / 2, (y0 + y1) / 2) for o in outline):
                continue
            shape.info = {"id": len(buildings), "area": ring_area(shape.paths[0]),
                          "height": round(number(r.get("building_height")) or 0, 1),
                          "coordinates": [[[round(a, 6), round(b, 6)] for a, b in ring]
                                          for ring in poly]}
            buildings.append(shape)

    accounts = [r for r in raw["assessments"] if belongs(r, area_id, plane, outline)]
    unlabelled = [r["account_number"] for r in accounts if not r.get("neighbourhood_id")]
    details = {r["account_number"]: r for r in raw["details"] + details_for(unlabelled)}
    at_point = defaultdict(list)
    for r in accounts:
        if not r.get("longitude"):
            continue
        extra = details.get(r["account_number"], {})
        at_point[float(r["longitude"]), float(r["latitude"])].append({
            "value": round(float(r["assessed_value"])), "tax_class": r.get("tax_class"),
            "address": address_of(r), "unit": r.get("suite", "").lower(),
            "lot": number(extra.get("lot_size")),
            "year": int(number(extra.get("year_built")) or 0) or None, "empty": is_empty(extra)})
    lots = sum(a["empty"] and a["tax_class"] == "Residential" and a["value"] >= MIN_HOME_VALUE
               for found in at_point.values() for a in found)

    on_building, loose = defaultdict(list), []
    for lonlat, accounts in at_point.items():
        match = match_building(*plane.xy(lonlat), buildings)
        if match:
            on_building[match.info["id"]].append((lonlat, accounts))
        else:
            loose.append((lonlat, accounts))

    condos = {}
    for i, (lonlat, accounts) in enumerate(loose):
        info = summarise(accounts)
        if info and info["kind"] == "home" and info["units"] >= MIN_CONDO_HOMES and (info["year"] or 0) < OUTLINES:
            condos[i] = (*plane.xy(lonlat), info["units"])
    placed = place_condos(condos, [s for s in buildings if s.info["id"] not in on_building])
    for i, building in placed.items():
        on_building[building].append(loose[i])
    loose = [group for i, group in enumerate(loose) if i not in placed]

    places = amenities(raw, plane, bounds(boundary, AMENITY_MARGIN))

    measured = []  # (facts about a building, where it is), for the distances below

    def describe(groups):
        """Summarise one building, and note where it is so that its distances can be added.

        :param groups: list of ((longitude, latitude), accounts) belonging to the building.
        :return: dict for the map, or None if it holds only parking.
        """
        info = summarise([a for _, accounts in groups for a in accounts])
        if not info:
            return None
        lon = statistics.mean(p[0] for p, _ in groups)
        lat = statistics.mean(p[1] for p, _ in groups)
        measured.append((info, plane.xy((lon, lat))))
        return info

    known = {i: info for i, groups in on_building.items() if (info := describe(groups))}
    alone = [(lonlat, info) for lonlat, accounts in loose if (info := describe([(lonlat, accounts)]))]

    walk, drive = (routes.Network(raw["streets"], plane, mode) for mode in ("walk", "drive"))
    spots = [(xy, info["address"]) for info, xy in measured]
    for key, shapes in places.items():
        for (info, _), (on_foot, by_car, shape) in zip(
                measured, routes.measure(spots, shapes, walk, drive)):
            info[key] = None if on_foot is None else round(on_foot)
            info[key + "_drive"] = None if by_car is None else round(by_car)
            info[key + "_name"] = shape.info["name"] if shape else ""

    zones = [s for r in raw["zones"] if r.get("geometry_multipolygon")
             for s in polygons(r["geometry_multipolygon"], plane)]
    shared = share_condos(buildings, {i: info["units"] if info["kind"] == "home" else 0
                                      for i, info in known.items()}, zones)
    for owner in set(shared.values()):
        known[owner]["buildings"] = 1 + sum(o == owner for o in shared.values())

    features = []
    for b in buildings:
        i = b.info["id"]
        info = known.get(i) or ({"kind": "part", "of": first + shared[i] + 1} if i in shared
                                else {"kind": "none"})
        features.append({"type": "Feature", "id": first + i + 1,
                         "geometry": {"type": "Polygon", "coordinates": b.info["coordinates"]},
                         "properties": {"height": b.info["height"], **info}})
    markers = []
    for lonlat, info in alone:
        if info["kind"] == "home":
            markers.append({"type": "Feature", "id": first + FIRST_DOT + len(markers),
                            "geometry": {"type": "Point",
                                         "coordinates": [round(c, 6) for c in lonlat]},
                            "properties": info})

    # Draw bike routes only where they pass near the neighbourhood.
    half_w, half_h = (box[2] - box[0]) / 2 * plane.kx + 300, (box[3] - box[1]) / 2 * plane.ky + 300
    drawn = [s for s in places["bike"] if s.box[0] < half_w and s.box[2] > -half_w
             and s.box[1] < half_h and s.box[3] > -half_h]

    def collection(items):
        """Wrap features in the GeoJSON container that MapLibre expects.

        :param items: list of GeoJSON features.
        :return: a FeatureCollection.
        """
        return {"type": "FeatureCollection", "features": items}

    return {
        "name": name, "id": area_id, "built": date.today().isoformat(), "bounds": box, "lots": lots,
        "boundary": {"type": "Feature", "properties": {}, "geometry": boundary},
        "buildings": collection(features), "markers": collection(markers),
        "places": collection([
            {"type": "Feature", "properties": {"kind": k, "name": s.info["name"]},
             "geometry": {"type": "Point", "coordinates": s.info["at"]}}
            for k in ("transit", "playground", "school") for s in places[k]] + [
            {"type": "Feature", "properties": {"kind": "bike"},
             "geometry": {"type": "LineString", "coordinates": s.info["line"]}} for s in drawn]),
    }


# ---------- the list of neighbourhoods ----------

def evenly(values, count=20):
    """Pick evenly spaced values from a list, to stand in for all of them.

    :param values: numbers in any order. None means "cannot be reached" and sorts last.
    :param count: how many to pick.
    :return: that many values in rising order, repeated if there are too few. Empty if there are none.
    """
    ordered = sorted(values, key=lambda v: math.inf if v is None else v)
    return [ordered[int((i + 0.5) * len(ordered) / count)] for i in range(count)] if ordered else []


def summary(area):
    """Describe a neighbourhood in a few numbers, so the page can compare them all without their homes.

    Distances are kept as they are, not scored, because the scoring limits live in site/score.js.

    :param area: what `build` returned.
    :return: one entry of the "areas" in city.json. Every home in a condo counts.
    """
    prices, distances = [], {key: [] for key in AMENITIES}
    for f in area["buildings"]["features"] + area["markers"]["features"]:
        place = f["properties"]
        if place["kind"] != "home":
            continue
        prices += [value for _, _, value in place["homes"]] if "homes" in place else [place["value"]]
        for key in AMENITIES:
            distances[key] += [place[key]] * place["units"]
    return {"id": area["id"], "name": area["name"], "homes": len(prices),
            "value": round(statistics.median(prices)) if prices else None, "bounds": area["bounds"],
            "prices": evenly(prices), "distances": {key: evenly(d) for key, d in distances.items()}}


def area_file(area_id):
    """Where a neighbourhood's data is kept.

    :param area_id: the City's neighbourhood id.
    :return: a Path, whether or not the file exists.
    """
    return DATA / "areas" / f"{area_id}.json"


def save(path, content):
    """Write a data file, as small as JSON gets.

    It is written beside the old one and then swapped in, so stopping part way never leaves half a file.

    :param path: where to put it. Missing folders are made.
    :param content: anything JSON can hold.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(".part")
    part.write_text(json.dumps(content, separators=(",", ":")), encoding="utf-8")
    part.replace(path)


def write_city():
    """Rebuild city.json from every neighbourhood's file, in order of name."""
    entries, built = [], ""
    for path in (DATA / "areas").glob("*.json"):  # one at a time, as together they are very large
        area = json.loads(path.read_text(encoding="utf-8"))
        entries.append(summary(area))
        built = max(built, area["built"])
    save(DATA / "city.json", {"built": built, "areas": sorted(entries, key=lambda a: a["name"])})


def main():
    """Build the neighbourhoods named on the command line, save them and print a summary of each."""
    for area_id in [int(a) for a in sys.argv[1:]] or [4461]:
        area = build(area_id)
        path = area_file(area_id)
        save(path, area)
        kinds = defaultdict(int)
        for f in area["buildings"]["features"]:
            kinds[f["properties"]["kind"]] += 1
        print(f'{area["name"]}: {dict(kinds)} buildings, {len(area["markers"]["features"])} homes '
              f'without an outline, {path.stat().st_size / 1e6:.1f} MB', flush=True)
    write_city()


if __name__ == "__main__":
    main()
