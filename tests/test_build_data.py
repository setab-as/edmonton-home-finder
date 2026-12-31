import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import build_data as b


def square(x, y, size, **info):
    ring = [(x, y), (x + size, y), (x + size, y + size), (x, y + size), (x, y)]
    return b.Shape([ring], True, info={"area": size * size, **info})


def account(value, tax_class="Residential", address="1 Test St", year=2005, lot=400):
    return {"value": value, "tax_class": tax_class, "address": address, "year": year, "lot": lot}


class Geometry(unittest.TestCase):
    def test_distance_is_zero_inside_and_measured_to_the_edge_outside(self):
        s = square(0, 0, 10)
        self.assertEqual(s.distance(5, 5), 0)
        self.assertAlmostEqual(s.distance(13, 14), 5)

    def test_a_point_in_a_hole_is_outside(self):
        s = b.Shape([square(0, 0, 10).paths[0]], True, [square(4, 4, 2).paths[0]])
        self.assertFalse(s.contains(5, 5))
        self.assertAlmostEqual(s.distance(5, 5), 1)

    def test_distance_to_a_line_uses_the_segment_not_just_its_ends(self):
        self.assertAlmostEqual(b.Shape([[(0, 0), (100, 0)]]).distance(50, 7), 7)

    def test_nearest_picks_the_true_closest_and_respects_the_limit(self):
        near, far = square(20, 0, 10), square(50, 0, 10)
        self.assertEqual(b.nearest(0, 5, [far, near]), (20, near))
        self.assertEqual(b.nearest(0, 5, [far, near], 15), (None, None))

    def test_area(self):
        self.assertEqual(b.ring_area([(0, 0), (4, 0), (4, 3), (0, 3), (0, 0)]), 12)


class Matching(unittest.TestCase):
    def test_garage_is_never_the_home_even_when_it_is_closer(self):
        garage, house = square(0, 0, 6), square(10, 0, 12)
        self.assertIs(b.match_building(3, 3, [garage, house]), house)

    def test_nothing_within_reach_means_no_match(self):
        self.assertIsNone(b.match_building(0, 0, [square(40, 0, 12)]))


class Addresses(unittest.TestCase):
    def test_quadrant_stays_upper_case(self):
        row = {"house_number": "5122", "street_name": "213A STREET NW"}
        self.assertEqual(b.address_of(row), "5122 213A Street NW")


class Summaries(unittest.TestCase):
    def test_parking_stalls_do_not_drag_down_the_median(self):
        s = b.summarise([account(300_000), account(320_000), account(5_000), account(5_000)])
        self.assertEqual((s["value"], s["units"], s["low"]), (310_000, 2, 300_000))

    def test_a_point_with_only_parking_is_dropped(self):
        self.assertIsNone(b.summarise([account(5_000)]))

    def test_rental_buildings_report_a_total_not_a_home_value(self):
        s = b.summarise([account(20_000_000, "Other Residential")])
        self.assertEqual((s["kind"], s["total"]), ("rental", 20_000_000))
        self.assertNotIn("value", s)

    def test_homes_win_over_shops_in_a_mixed_building(self):
        s = b.summarise([account(300_000), account(900_000, "Non Residential")])
        self.assertEqual((s["kind"], s["value"]), ("home", 300_000))


if __name__ == "__main__":
    unittest.main()
