"""Build many Edmonton neighbourhoods in one go, and report on how good each one is.

    python scripts/build_city.py --next 40 --jobs 4    # the next 40 not built yet
    python scripts/build_city.py --only 4461 1090      # these ones, even if already built

It can be stopped at any time: the next run carries on with whatever is missing. Streets, parks and
other things that neighbourhoods share are downloaded once and kept in .cache. Delete that folder to
download them afresh.
"""
import argparse
import json
import math
import sys
import time
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import build_data
import routes

CACHE = Path(__file__).resolve().parent.parent / ".cache"
# Streets are saved in squares this many degrees wide, about 7 by 11 km.
SQUARE = 0.1
# A neighbourhood gets a warning when more than this share of its homes...
MAX_DOTS = 0.30         # ...have no building outline
MAX_UNREACHABLE = 0.02  # ...have no walking route to a bus stop
MAX_MISSING = 0.01      # ...differ from the number the City lists


def box_of(geometry):
    """Find the box around any GeoJSON shape.

    :param geometry: a shape with coordinates nested to any depth.
    :return: (west, south, east, north) in degrees.
    """
    points, left = [], [geometry["coordinates"]]
    while left:
        item = left.pop()
        if isinstance(item[0], (int, float)):
            points.append(item)
        else:
            left += item
    lons, lats = [p[0] for p in points], [p[1] for p in points]
    return min(lons), min(lats), max(lons), max(lats)


def touches(a, b):
    """Whether two boxes overlap or share an edge.

    :param a: (west, south, east, north).
    :param b: (west, south, east, north).
    :return: True or False.
    """
    return a[0] <= b[2] and b[0] <= a[2] and a[1] <= b[3] and b[1] <= a[3]


def squares(box):
    """List the saved squares of streets that a box needs.

    :param box: (west, south, east, north) in degrees.
    :return: list of (column, row). Multiply by SQUARE for the south-west corner.
    """
    west, south, east, north = (math.floor(round(v / SQUARE, 6)) for v in box)
    return [(x, y) for x in range(west, east + 1) for y in range(south, north + 1)]


class City:
    """Everything neighbourhoods share, downloaded once and then read from disk.

    :param cache: the folder that holds the downloads.
    """

    def __init__(self, cache):
        self.cache = cache
        self.held = {}  # amenity job: list of (box, row), so each file is only read once

    def load(self, name, download):
        """Read a saved download, making it first if it is missing.

        :param name: file name in the cache, without ".json".
        :param download: function that returns the rows. Only called when there is no file.
        :return: list of rows.
        """
        path = self.cache / f"{name}.json"
        if not path.exists():
            build_data.save(path, download())
        return json.loads(path.read_text(encoding="utf-8"))

    def boundaries(self):
        """Every neighbourhood's outline.

        :return: {neighbourhood id: MultiPolygon}.
        """
        rows = self.load("boundaries", lambda: build_data.fetch(
            "65fr-66s6", select="neighbourhood_number,geometry_multipolygon"))
        return {int(r["neighbourhood_number"]): r["geometry_multipolygon"] for r in rows}

    def rows(self, job, box):
        """Get what `build_data.download` would, without asking the portal again.

        :param job: "streets", or a key of `build_data.SHARED`.
        :param box: (west, south, east, north) in degrees.
        :return: list of the rows whose own box touches this one.
        """
        if job == "streets":
            return self.streets(box)
        dataset, column = build_data.SHARED[job]
        if job not in self.held:
            rows = self.load(job, lambda: build_data.fetch(dataset))
            self.held[job] = [(box_of(r[column]) if column else None, r)
                              for r in rows if not column or r.get(column)]
        return [r for own, r in self.held[job] if own is None or touches(own, box)]

    def square(self, x, y):
        """Get one square of streets.

        :param x: its column, from `squares`.
        :param y: its row.
        :return: OpenStreetMap ways and nodes.
        """
        corner = y * SQUARE, x * SQUARE, (y + 1) * SQUARE, (x + 1) * SQUARE
        south, west, north, east = (round(v, 6) for v in corner)
        return self.load(f"streets/{x}_{y}", lambda: routes.download((west, south, east, north)))

    def streets(self, box):
        """Collect the streets and paths around a box from the saved squares.

        :param box: (west, south, east, north) in degrees.
        :return: OpenStreetMap ways and nodes, each once. A way always has all of its nodes.
        """
        ways, nodes = {}, {}
        for x, y in squares(box):
            rows = self.square(x, y)
            here = {r["id"]: r for r in rows if r["type"] == "node"}
            for way in rows:
                if way["type"] != "way" or way["id"] in ways:
                    continue
                its = [here[n] for n in way["nodes"] if n in here]
                if its and touches(box, box_of({"coordinates": [[n["lon"], n["lat"]] for n in its]})):
                    ways[way["id"]] = way
                    nodes.update((n["id"], n) for n in its)
        return [*ways.values(), *nodes.values()]

    def prepare(self, area_ids):
        """Download everything these neighbourhoods will need, one thing at a time.

        Do this before starting several processes, so that they never download the same thing twice.

        :param area_ids: neighbourhood ids.
        """
        boundaries = self.boundaries()
        for job, (dataset, _) in build_data.SHARED.items():
            self.load(job, lambda: build_data.fetch(dataset))
        needed = {s for i in area_ids for s in squares(build_data.bounds(boundaries[i], build_data.STREET_MARGIN))}
        missing = [s for s in sorted(needed) if not (self.cache / f"streets/{s[0]}_{s[1]}.json").exists()]
        for n, (x, y) in enumerate(missing, 1):
            print(f"Streets, square {n} of {len(missing)}", flush=True)
            self.square(x, y)


def home_counts(boundaries):
    """Count the homes the City lists in each neighbourhood. It counts empty lots as homes.

    :param boundaries: what `City.boundaries` returned.
    :return: {neighbourhood id: number of homes}, including those with none.
    """
    homes = f"tax_class='Residential' AND assessed_value >= {build_data.MIN_HOME_VALUE}"
    counts = dict.fromkeys(boundaries, 0)
    for r in build_data.fetch("q7d6-ambg", homes + " AND neighbourhood_id IS NOT NULL",
                              "neighbourhood_id,count(*) AS n", "neighbourhood_id"):
        if int(r["neighbourhood_id"]) in counts:
            counts[int(r["neighbourhood_id"])] = int(r["n"])
    # The rest have no label, so see which outline each one stands in.
    plane = build_data.Plane(-113.5, 53.5)
    outlines = [(i, s) for i, shape in boundaries.items() for s in build_data.polygons(shape, plane)]
    spots = defaultdict(int)
    for r in build_data.fetch("q7d6-ambg", homes + " AND neighbourhood_id IS NULL", "longitude,latitude"):
        spots[plane.xy((r["longitude"], r["latitude"]))] += 1
    for (x, y), n in spots.items():
        for i in {i for i, s in outlines if not s.box_distance(x, y) and s.contains(x, y)}:
            counts[i] += n
    return counts


def todo(counts, done):
    """List the neighbourhoods still to build.

    :param counts: {neighbourhood id: number of homes}.
    :param done: ids that already have a file.
    :return: ids with at least one home and no file, in order.
    """
    return sorted(i for i, homes in counts.items() if homes and i not in done)


def check(area, expected):
    """Look for signs that a neighbourhood did not build well.

    :param area: what `build_data.build` returned.
    :param expected: how many homes the City lists there, which includes empty lots.
    :return: list of warnings, empty if all is well. The limits are at the top of this file.
    """
    def homes(source):
        """The homes among the buildings or the dots.

        :param source: "buildings" or "markers".
        :return: list of their properties.
        """
        return [f["properties"] for f in area[source]["features"] if f["properties"]["kind"] == "home"]

    dots = sum(p["units"] for p in homes("markers"))
    total = dots + sum(p["units"] for p in homes("buildings"))
    if not total:
        return [] if area["lots"] else ["It has no homes"]
    stuck = sum(p["units"] for s in ("buildings", "markers") for p in homes(s) if p["transit"] is None)
    warnings = []
    if abs(total + area["lots"] - expected) > MAX_MISSING * expected:
        warnings.append(f"It has {total} homes and {area['lots']} empty lots, but the City lists {expected}")
    if dots > MAX_DOTS * total:
        warnings.append(f"{dots / total:.0%} of homes are dots, with no building outline")
    if stuck > MAX_UNREACHABLE * total:
        warnings.append(f"{stuck / total:.0%} of homes have no walking route to a bus stop")
    return warnings


def build_one(area_id, expected, cache):
    """Build, check and save one neighbourhood. This runs in its own process.

    :param area_id: the City's neighbourhood id.
    :param expected: how many homes the City lists there.
    :param cache: the folder that holds the shared downloads.
    :return: (line for the report, list of warnings).
    """
    started = time.time()
    city = build_one.city = getattr(build_one, "city", None) or City(cache)  # kept for the next one
    area = build_data.build(area_id, city)
    path = build_data.area_file(area_id)
    build_data.save(path, area)
    facts = build_data.summary(area)
    return (f'{area["name"]} ({area_id}): {facts["homes"]:,} homes, {path.stat().st_size / 1e6:.1f} MB, '
            f'{time.time() - started:.0f} s'), check(area, expected)


def main():
    """Read the command line, build what it asks for and print a report."""
    options = argparse.ArgumentParser(description="Build many neighbourhoods.")
    which = options.add_mutually_exclusive_group(required=True)
    which.add_argument("--next", type=int, metavar="N", help="build the next N that have no file yet")
    which.add_argument("--only", type=int, nargs="+", metavar="ID", help="build these ids")
    options.add_argument("--jobs", type=int, default=1, help="how many to build at once (default 1)")
    chosen = options.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")  # Windows may not be able to print names like Wîhkwêntôwin

    city = City(CACHE)
    counts = home_counts(city.boundaries())
    left = todo(counts, {int(p.stem) for p in build_data.area_file(0).parent.glob("*.json")})
    ids = chosen.only or left[:chosen.next]
    if unknown := [i for i in ids if i not in counts]:
        sys.exit(f"The City has no neighbourhood with id {unknown[0]}.")
    city.prepare(ids)

    failed, warned = [], []
    with ProcessPoolExecutor(chosen.jobs) as pool:
        running = {pool.submit(build_one, i, counts[i], CACHE): i for i in ids}
        for n, job in enumerate(as_completed(running), 1):
            try:
                line, warnings = job.result()
            except Exception as error:  # one bad neighbourhood must not stop the rest
                failed.append(f"{running[job]}: {type(error).__name__}: {error}")
                print(f"[{n}/{len(ids)}] {failed[-1]}", flush=True)
                continue
            print(f"[{n}/{len(ids)}] {line}", flush=True)
            warned += [f"{line.split(':')[0]}: {w}" for w in warnings]
    build_data.write_city()

    print(f"\nBuilt {len(ids) - len(failed)} of {len(ids)}. "
          f"{len([i for i in left if i not in ids])} still to build.")
    for title, lines in (("Failed", failed), ("Worth a look", warned)):
        if lines:
            print(f"\n{title}:", *lines, sep="\n  ")
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
