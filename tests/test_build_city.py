import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import build_city as c
import build_data as b


def node(i, lon, lat):
    return {"type": "node", "id": i, "lon": lon, "lat": lat}


def way(i, *nodes):
    return {"type": "way", "id": i, "nodes": list(nodes), "tags": {"highway": "residential"}}


class Saved(unittest.TestCase):
    """Reads from a folder that already holds the downloads, so nothing goes over the network."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.cache = Path(folder.name)
        blocked = mock.patch("urllib.request.urlopen", side_effect=AssertionError("tried to download"))
        blocked.start()
        self.addCleanup(blocked.stop)

    def put(self, name, rows):
        path = self.cache / f"{name}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(rows), encoding="utf-8")


class Streets(Saved):
    def ids(self, rows, kind):
        return sorted(r["id"] for r in rows if r["type"] == kind)

    def test_a_street_that_crosses_the_box_keeps_all_its_points(self):
        self.put("streets/-1135_535", [way(1, 11, 12), node(11, -113.49, 53.55), node(12, -113.41, 53.55),
                                       way(2, 21, 22), node(21, -113.49, 53.59), node(22, -113.48, 53.59)])
        got = c.City(self.cache).rows("streets", (-113.46, 53.54, -113.45, 53.56))
        self.assertEqual((self.ids(got, "way"), self.ids(got, "node")), ([1], [11, 12]))

    def test_a_street_saved_in_two_squares_comes_back_once(self):
        both = [way(1, 11, 12), node(11, -113.41, 53.55), node(12, -113.39, 53.55)]
        self.put("streets/-1135_535", both)
        self.put("streets/-1134_535", both)
        got = c.City(self.cache).rows("streets", (-113.42, 53.54, -113.38, 53.56))
        self.assertEqual((self.ids(got, "way"), self.ids(got, "node")), ([1], [11, 12]))


class Amenities(Saved):
    def test_only_rows_that_touch_the_box_come_back(self):
        def park(west):
            ring = [[west, 53.5], [west + 0.01, 53.5], [west + 0.01, 53.51], [west, 53.5]]
            return {"geometry_multipolygon": {"type": "MultiPolygon", "coordinates": [[ring]]}}
        near, far = park(-113.505), park(-113.7)
        self.put("parks", [near, far, {"common_name": "No shape"}])
        self.assertEqual(c.City(self.cache).rows("parks", (-113.5, 53.5, -113.4, 53.6)), [near])

    def test_stops_are_points(self):
        stop = {"geometry_point": {"type": "Point", "coordinates": [-113.45, 53.55]}}
        self.put("stops", [stop, {"geometry_point": {"type": "Point", "coordinates": [-113.3, 53.55]}}])
        self.assertEqual(c.City(self.cache).rows("stops", (-113.5, 53.5, -113.4, 53.6)), [stop])


class WhatIsLeft(unittest.TestCase):
    def test_finished_and_empty_neighbourhoods_are_skipped(self):
        self.assertEqual(c.todo({30: 5, 10: 100, 20: 0, 40: 1}, {10}), [30, 40])


class Checks(unittest.TestCase):
    def area(self, outlined, dots, unreachable=0, lots=0):
        def home(i):
            return {"properties": {"kind": "home", "units": 1, "value": 1, **{k: 1 for k in b.AMENITIES},
                                   "transit": None if i < unreachable else 1}}
        return {"id": 7, "name": "Test", "bounds": [0, 0, 1, 1], "lots": lots,
                "buildings": {"features": [home(i) for i in range(outlined)] + [{"properties": {"kind": "none"}}]},
                "markers": {"features": [home(unreachable) for _ in range(dots)]}}

    def test_a_healthy_neighbourhood_has_no_warnings(self):
        self.assertEqual(c.check(self.area(98, 2, 1), 100), [])

    def test_empty_lots_explain_a_lower_count(self):
        self.assertEqual(c.check(self.area(90, 0, lots=10), 100), [])
        self.assertEqual(c.check(self.area(0, 0, lots=9), 9), [])

    def test_each_problem_is_named(self):
        for area, expected, word in [(self.area(60, 40), 100, "dots"), (self.area(100, 0, 3), 100, "bus stop"),
                                     (self.area(0, 0), 0, "no homes"), (self.area(90, 0), 100, "City lists 100")]:
            with self.subTest(word):
                got = c.check(area, expected)
                self.assertEqual(len(got), 1)
                self.assertIn(word, got[0])


class Saving(unittest.TestCase):
    def test_a_failure_part_way_leaves_the_old_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "1.json"
            b.save(path, {"old": True})
            real = Path.write_text

            def half(self, text, **how):
                real(self, text[:3], **how)
                raise OSError("disk full")
            with mock.patch.object(Path, "write_text", half), self.assertRaises(OSError):
                b.save(path, {"new": True})
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"old": True})
            self.assertEqual([p.name for p in Path(folder).glob("*.json")], ["1.json"])


if __name__ == "__main__":
    unittest.main()
