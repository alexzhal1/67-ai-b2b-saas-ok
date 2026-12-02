from dataclasses import replace
from unittest import TestCase

from dispatch.inventory import csv_template, custom_scenario
from dispatch.planner import Tariff, compare_objectives
from dispatch.scenarios import EDGES, SCENARIOS, road_network
from dispatch.simulation import future_uses_road, simulate_closure


class InventoryTests(TestCase):
    def test_english_and_russian_templates_round_trip(self):
        for scenario in SCENARIOS.values():
            for language in ("en", "ru"):
                with self.subTest(scenario=scenario.id, language=language):
                    self.assertEqual(custom_scenario(scenario, csv_template(scenario, language), language), scenario)

    def test_duplicate_district_across_languages_is_rejected(self):
        source = "район;готовые;спрос\nNorth Gardens;4;8\nСеверные сады;5;9"
        with self.assertRaisesRegex(ValueError, "Строка 3"):
            custom_scenario(SCENARIOS["morning"], source, "ru")

    def test_subset_is_used_without_filling_missing_districts(self):
        source = "district,ready,demand\nCentral Station,4,12"
        result = custom_scenario(SCENARIOS["morning"], source)
        self.assertEqual([(zone.node, zone.ready, zone.demand, zone.depleted) for zone in result.zones],
                         [(4, 4, 12, 0)])


class PlanTests(TestCase):
    def test_custom_fleet_respects_limits_and_leaves_nonnegative_stock(self):
        scenario = replace(SCENARIOS["morning"], capacities=(8,), minutes=30)
        plans = compare_objectives(scenario, Tariff(), "aco")
        for plan in plans.values():
            self.assertLessEqual(plan["departures"], 1)
            self.assertTrue(all(zone["after"] >= 0 for zone in plan["zones"]))
            for route in plan["routes"]:
                self.assertEqual(route["capacity"], 8)
                self.assertLessEqual(route["minutes"], 30)
                self.assertEqual((route["path"][0], route["path"][-1]), (0, 0))
                self.assertTrue(all(stop["depleted"] + stop["ready"] <= 8 for stop in route["stops"]))

    def test_public_demo_has_two_one_and_zero_departures(self):
        scenario = SCENARIOS["morning"]
        outcomes = [compare_objectives(scenario, Tariff(per_km=rate), "aco")["profit"]
                    for rate in (60, 200, 500)]
        self.assertEqual([result["departures"] for result in outcomes], [2, 1, 0])
        self.assertEqual(outcomes[-1]["net"], 0)

    def test_balanced_trades_some_coverage_for_a_nonnegative_gain(self):
        plans = compare_objectives(SCENARIOS["morning"], Tariff(per_km=200), "aco")
        coverage, balanced, profit = (plans[key] for key in ("coverage", "balanced", "profit"))
        self.assertLess(coverage["net"], 0)
        self.assertGreaterEqual(balanced["net"], 0)
        self.assertLess(coverage["unmetAfter"], balanced["unmetAfter"])
        self.assertLess(balanced["unmetAfter"], profit["unmetAfter"])
        self.assertLess(balanced["net"], profit["net"])

    def test_balanced_accepts_break_even_and_can_keep_vans_idle(self):
        scenario = SCENARIOS["morning"]
        free = compare_objectives(scenario, Tariff(departure=0, per_km=0, margin=0), "aco")
        self.assertEqual(free["balanced"]["net"], 0)
        self.assertEqual(free["balanced"]["unmetAfter"], free["coverage"]["unmetAfter"])
        self.assertGreater(free["balanced"]["departures"], 0)
        expensive = compare_objectives(scenario, Tariff(per_km=500), "aco")["balanced"]
        self.assertEqual(expensive["net"], 0)
        self.assertEqual(expensive["unmetAfter"], expensive["unmetBefore"])
        self.assertEqual(expensive["departures"], 0)

    def test_traffic_changes_travel_time_and_closed_roads_are_removed(self):
        self.assertNotEqual(road_network("morning").edge_seconds, road_network("night").edge_seconds)
        a, b = EDGES[0]
        path = road_network("morning", (0,)).paths[a][b]
        self.assertGreater(len(path), 2)

    def test_road_incident_preserves_completed_stops_and_routes_around_closure(self):
        scenario = SCENARIOS["morning"]
        plan = compare_objectives(scenario, Tariff(), "aco")["coverage"]
        second = 360
        road = next(i for i in range(len(EDGES)) if any(future_uses_road(van, second, i) for van in plan["routes"]))
        updated = simulate_closure(scenario, Tariff(), plan, second, road)
        self.assertTrue(updated["changedVans"])
        for previous, current in zip(plan["routes"], updated["plan"]["routes"]):
            self.assertFalse(future_uses_road(current, second, road))
            finished = [stop for stop in previous["stops"] if stop["seconds"] <= second]
            self.assertEqual(current["stops"][:len(finished)], finished)
        self.assertEqual(updated["plan"]["makespanMinutes"], max(van["minutes"] for van in updated["plan"]["routes"]))
