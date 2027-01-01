import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import build_data as b


def square(x, y, size, **info):
    ring = [(x, y), (x + size, y), (x + size, y + size), (x, y + size), (x, y)]
    return b.Shape([ring], True, info={"area": size * size, **info})


def account(value, tax_class="Residential", address="1 Test St", year=2005, lot=400, unit="", empty=False):
    return {"value": value, "tax_class": tax_class, "address": address, "year": year, "lot": lot,
            "unit": unit, "empty": empty}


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


class CondoComplexes(unittest.TestCase):
    def setUp(self):
        self.condo, self.sibling = square(10, 10, 20, id=0), square(50, 10, 20, id=1)
        self.garage, self.outside = square(80, 10, 5, id=2), square(200, 10, 20, id=3)
        self.all = [self.condo, self.sibling, self.garage, self.outside]
        self.zone = square(0, 0, 100)

    def test_empty_buildings_on_the_site_join_the_condo_but_garages_do_not(self):
        self.assertEqual(b.share_condos(self.all, {0: 40}, [self.zone]), {1: 0})

    def test_a_zone_with_ordinary_houses_is_left_alone(self):
        house = square(50, 50, 20, id=4)
        self.assertEqual(b.share_condos([*self.all, house], {0: 40, 4: 1}, [self.zone]), {})

    def test_an_assessed_business_on_the_site_keeps_its_own_details(self):
        self.assertEqual(b.share_condos(self.all, {0: 40, 1: 0}, [self.zone]), {})

    def test_two_condos_in_one_zone_each_take_their_nearest_buildings(self):
        other = square(75, 60, 20, id=4)
        extra = square(50, 60, 20, id=5)
        got = b.share_condos([*self.all, other, extra], {0: 40, 4: 30}, [self.zone])
        self.assertEqual(got, {1: 0, 5: 4})


class CondosBesideTheirBuildings(unittest.TestCase):
    """The City often pins a condo to the middle of its site, too far from any building to match."""

    def test_the_building_that_suits_the_number_of_homes_wins_over_a_closer_one(self):
        house, block = square(15, 0, 12, id=1, height=6), square(30, 0, 40, id=2, height=15)
        self.assertEqual(b.place_condos({"a": (0, 0, 90)}, [house, block]), {"a": 2})

    def test_garages_and_far_buildings_are_never_chosen(self):
        garage, far = square(16, 0, 20, id=1, height=3.9), square(60, 0, 40, id=2, height=15)
        self.assertEqual(b.place_condos({"a": (0, 0, 20)}, [garage, far]), {})

    def test_two_condos_never_share_a_building(self):
        big, small = square(20, 0, 50, id=1, height=18), square(-45, 0, 25, id=2, height=8)
        self.assertEqual(b.place_condos({"few": (0, 0, 20), "many": (5, 0, 170)}, [big, small]),
                         {"many": 1, "few": 2})


class Addresses(unittest.TestCase):
    def test_quadrant_stays_upper_case(self):
        row = {"house_number": "5122", "street_name": "213A STREET NW"}
        self.assertEqual(b.address_of(row), "5122 213A Street NW")


class Summaries(unittest.TestCase):
    def test_parking_stalls_do_not_drag_down_the_median(self):
        s = b.summarise([account(300_000), account(320_000), account(5_000), account(5_000)])
        self.assertEqual((s["value"], s["units"], s["low"]), (310_000, 2, 300_000))

    def test_each_home_in_a_shared_building_keeps_its_own_value(self):
        s = b.summarise([account(320_000, unit="2"), account(300_000, unit="1"), account(5_000)])
        self.assertEqual(s["homes"], [["1 Test St", "1", 300_000], ["1 Test St", "2", 320_000]])
        self.assertNotIn("homes", b.summarise([account(300_000)]))

    def test_a_point_with_only_parking_is_dropped(self):
        self.assertIsNone(b.summarise([account(5_000)]))

    def test_an_empty_lot_is_land_not_a_home(self):
        s = b.summarise([account(150_000, year=None, empty=True)])
        self.assertEqual((s["kind"], s["total"], s["lot"]), ("land", 150_000, 400))
        self.assertNotIn("value", s)

    def test_an_empty_lot_does_not_count_among_the_homes_beside_it(self):
        s = b.summarise([account(300_000), account(100_000, year=None, empty=True)])
        self.assertEqual((s["kind"], s["units"], s["value"]), ("home", 1, 300_000))

    def test_a_home_with_only_its_year_missing_is_still_a_home(self):
        self.assertEqual(b.summarise([account(300_000, year=None)])["kind"], "home")

    def test_rental_buildings_report_a_total_not_a_home_value(self):
        s = b.summarise([account(20_000_000, "Other Residential")])
        self.assertEqual((s["kind"], s["total"]), ("rental", 20_000_000))
        self.assertNotIn("value", s)

    def test_homes_win_over_shops_in_a_mixed_building(self):
        s = b.summarise([account(300_000), account(900_000, "Non Residential")])
        self.assertEqual((s["kind"], s["value"]), ("home", 300_000))


class Neighbourhoods(unittest.TestCase):
    def setUp(self):
        self.plane = b.Plane(-113.5, 53.5)
        self.outline = [square(-500, -500, 1000)]

    def row(self, lon, lat, **columns):
        return {"longitude": str(lon), "latitude": str(lat), **columns}

    def test_an_account_with_this_id_is_kept_even_just_outside_the_line(self):
        self.assertTrue(b.belongs(self.row(-113.4, 53.5, neighbourhood_id="7"), 7, self.plane, self.outline))

    def test_an_account_with_another_id_is_dropped_even_inside(self):
        self.assertFalse(b.belongs(self.row(-113.5, 53.5, neighbourhood_id="8"), 7, self.plane, self.outline))

    def test_an_account_with_no_id_belongs_where_it_stands(self):
        self.assertTrue(b.belongs(self.row(-113.5, 53.5), 7, self.plane, self.outline))
        self.assertFalse(b.belongs(self.row(-113.4, 53.5), 7, self.plane, self.outline))
        self.assertFalse(b.belongs({}, 7, self.plane, self.outline))


class EmptyLots(unittest.TestCase):
    def test_no_year_and_no_floor_space_means_nothing_is_built(self):
        self.assertTrue(b.is_empty({"lot_size": "367.9"}))
        self.assertTrue(b.is_empty({"total_gross_area": "0"}))
        self.assertFalse(b.is_empty({"year_built": "1978"}))
        self.assertFalse(b.is_empty({"total_gross_area": "120.5"}))

    def test_an_account_with_no_record_gets_the_benefit_of_the_doubt(self):
        self.assertFalse(b.is_empty({}))


class CityIndex(unittest.TestCase):
    def test_evenly_spreads_across_the_whole_range(self):
        got = b.evenly(list(range(100)))
        self.assertEqual(len(got), 20)
        self.assertLess(got[0], 5)
        self.assertGreater(got[-1], 94)

    def test_evenly_copes_with_short_and_empty_lists(self):
        self.assertEqual(b.evenly([7]), [7] * 20)
        self.assertEqual(b.evenly([]), [])

    def test_evenly_puts_unreachable_last(self):
        self.assertEqual(b.evenly([None, 3, 1], 3), [1, 3, None])

    def area(self, buildings, markers=()):
        def features(items):
            return {"features": [{"properties": p} for p in items]}
        return {"id": 7, "name": "Test", "bounds": [0, 0, 1, 1],
                "buildings": features(buildings), "markers": features(markers)}

    def home(self, distance, **facts):
        return {"kind": "home", "units": 1, **{key: distance for key in b.AMENITIES}, **facts}

    def test_every_home_in_a_condo_counts(self):
        condo = self.home(100, units=3, value=200, homes=[["a", "1", 100], ["a", "2", 200], ["a", "3", 300]])
        got = b.summary(self.area([condo, {"kind": "none"}, {"kind": "part", "of": 1}],
                                  [self.home(900, value=400)]))
        self.assertEqual((got["id"], got["name"], got["homes"], got["value"]), (7, "Test", 4, 250))
        self.assertEqual((got["prices"][0], got["prices"][-1]), (100, 400))
        self.assertEqual(set(got["distances"]), set(b.AMENITIES))
        self.assertEqual((got["distances"]["park"].count(100), got["distances"]["park"].count(900)), (15, 5))

    def test_an_area_with_no_homes_has_no_value(self):
        got = b.summary(self.area([{"kind": "business"}]))
        self.assertEqual((got["homes"], got["value"], got["prices"]), (0, None, []))


if __name__ == "__main__":
    unittest.main()
