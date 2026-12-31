import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import routes as r
from build_data import Plane, Shape

PLANE = Plane(0, 0)


def town(*ways):
    """Write a small OpenStreetMap download. Each way is (tags, [(x, y) in metres, ...])."""
    ids, rows = {}, []
    for tags, points in ways:
        for p in points:
            if p not in ids:
                ids[p] = len(ids) + 1
                rows.append({"type": "node", "id": ids[p], "lon": p[0] / PLANE.kx, "lat": p[1] / PLANE.ky})
        rows.append({"type": "way", "tags": tags, "nodes": [ids[p] for p in points]})
    return rows


def street(name, *points, **tags):
    return {"highway": "residential", "name": name, **tags}, list(points)


def path(*points, **tags):
    return {"highway": "footway", **tags}, list(points)


def spot(x, y, name=""):
    return Shape([[(x, y)]], info={"name": name})


def measure(rows, home, address, shapes):
    walk, drive = (r.Network(rows, PLANE, mode) for mode in ("walk", "drive"))
    return r.measure([(home, address)], shapes, walk, drive)[0]


class Routes(unittest.TestCase):
    def test_a_route_follows_the_streets_not_the_straight_line(self):
        rows = town(street("A Street NW", (0, 0), (300, 0)), street("B Street NW", (300, 0), (300, 200)))
        walk, drive, shape = measure(rows, (0, 0), "1 A Street NW", [spot(300, 200, "Stop")])
        self.assertAlmostEqual(walk, 500, delta=5)
        self.assertAlmostEqual(drive, 500, delta=5)
        self.assertEqual(shape.info["name"], "Stop")

    def test_walkers_can_use_a_footpath_and_drivers_cannot(self):
        rows = town(street("A Street NW", (0, 0), (0, 300), (200, 300), (200, 0)), path((0, 0), (200, 0)))
        walk, drive, _ = measure(rows, (0, 0), "1 A Street NW", [spot(200, 0)])
        self.assertAlmostEqual(walk, 200, delta=5)
        self.assertAlmostEqual(drive, 800, delta=5)

    def test_drivers_obey_one_way_streets_and_walkers_do_not(self):
        rows = town(street("A Street NW", (200, 0), (0, 0), oneway="yes"),
                    street("B Street NW", (0, 0), (0, 100), (200, 100), (200, 0)))
        walk, drive, _ = measure(rows, (0, 0), "1 A Street NW", [spot(200, 0)])
        self.assertAlmostEqual(walk, 200, delta=5)
        self.assertAlmostEqual(drive, 400, delta=5)

    def test_a_home_starts_from_its_own_street_not_a_closer_one_behind_it(self):
        rows = town(street("Front Street NW", (0, 0), (500, 0)), street("Back Street NW", (0, 60), (500, 60)),
                    street("Link NW", (500, 0), (500, 60)))
        walk, _, _ = measure(rows, (0, 40), "1 Front Street NW", [spot(0, 60)])
        self.assertGreater(walk, 1000)

    def test_a_sidewalk_that_joins_nothing_nearby_does_not_force_a_detour(self):
        rows = town(street("A Street NW", (0, 0), (300, 0), (900, 0)), path((0, 8), (900, 8), (900, 0)))
        walk, _, _ = measure(rows, (0, 20), "1 A Street NW", [spot(300, 0)])
        self.assertLess(walk, 330)

    def test_nearest_means_nearest_on_foot(self):
        rows = town(street("A Street NW", (0, 0), (300, 0), (300, 100), (0, 100)))
        walk, _, shape = measure(rows, (0, 0), "1 A Street NW", [spot(0, 100, "Behind"), spot(200, 0, "Along")])
        self.assertEqual(shape.info["name"], "Along")
        self.assertAlmostEqual(walk, 200, delta=5)

    def test_a_park_is_reached_at_its_edge(self):
        park = Shape([[(400, -50), (600, -50), (600, 50), (400, 50), (400, -50)]], True, info={"name": "Park"})
        rows = town(street("A Street NW", (0, 0), (800, 0)))
        walk, _, _ = measure(rows, (0, 0), "1 A Street NW", [park])
        self.assertAlmostEqual(walk, 400, delta=15)

    def test_walkers_can_cross_the_grass_from_the_street_like_drivers_who_park(self):
        rows = town(street("A Street NW", (0, 0), (300, 0), (900, 0)), path((900, 0), (900, 60), (300, 60)))
        walk, drive, _ = measure(rows, (0, 0), "1 A Street NW", [spot(300, 60)])
        self.assertAlmostEqual(walk, drive)
        self.assertLess(walk, 365)

    def test_scraps_cut_off_from_the_rest_are_ignored(self):
        rows = town(street("A Street NW", (0, 0), (300, 0)), path((0, 5), (10, 5)))
        walk, _, _ = measure(rows, (0, 5), "1 A Street NW", [spot(300, 0)])
        self.assertAlmostEqual(walk, 300, delta=10)

    def test_no_amenities_means_no_distance(self):
        rows = town(street("A Street NW", (0, 0), (300, 0)))
        self.assertEqual(measure(rows, (0, 0), "1 A Street NW", []), (None, None, None))


if __name__ == "__main__":
    unittest.main()
