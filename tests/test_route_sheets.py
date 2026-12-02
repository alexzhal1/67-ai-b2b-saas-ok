from copy import deepcopy
from unittest import TestCase

from dispatch.route_sheets import build_route_sheets


class RouteSheetTests(TestCase):
    def test_explicit_legs_loads_and_simultaneous_finishes(self):
        def road(key, evening):
            return {"id": key, "travel_minutes": {"morning": 9, "evening": evening}}

        scenario = {
            "period": "evening",
            "edges": [road("A_B", 1.1), road("B_C", 2.2), road("D_C", 3.3)],
            "trucks": [{"id": truck, "initial_load": 0, "capacity": 10}
                       for truck in ("idle", "first", "second")],
        }
        solution = {"routes": [
            {"truck_id": "first", "stops": [
                {"station_id": "a", "pickup": 6, "edge_ids": []},
                {"station_id": "c", "drop": 4, "edge_ids": ["A_B", "B_C"]},
                {"station_id": "c", "drop": 2, "edge_ids": []},
            ]},
            {"truck_id": "second", "stops": [
                {"station_id": "d", "pickup": 1, "edge_ids": []},
                {"station_id": "c", "drop": 1, "edge_ids": ["D_C"]},
            ]},
            {"truck_id": "idle", "stops": []},
        ]}
        original = deepcopy(solution)
        first, second, idle = build_route_sheets(scenario, solution)
        self.assertEqual(solution, original)
        self.assertEqual([sheet["truckId"] for sheet in (first, second, idle)], ["first", "second", "idle"])
        self.assertEqual([sheet["isLast"] for sheet in (first, second, idle)], [True, True, False])
        self.assertAlmostEqual(first["finishMinutes"], 3.3)
        self.assertAlmostEqual(second["finishMinutes"], 3.3)
        self.assertEqual(idle["finishMinutes"], 0)
        for stop, (leg, arrival, load) in zip(first["stops"], [(0, 0, 6), (3.3, 3.3, 2), (0, 3.3, 0)]):
            self.assertAlmostEqual(stop["legMinutes"], leg)
            self.assertAlmostEqual(stop["arrivalMinutes"], arrival)
            self.assertEqual(stop["loadAfter"], load)

    def test_no_last_finisher_when_all_trucks_are_idle(self):
        scenario = {"period": "night", "edges": [],
                    "trucks": [{"id": tid, "initial_load": 0, "capacity": 10} for tid in ("a", "b")]}
        solution = {"routes": [{"truck_id": tid, "stops": []} for tid in ("a", "b")]}
        sheets = build_route_sheets(scenario, solution)
        self.assertTrue(all(not sheet["stops"] and not sheet["isLast"] for sheet in sheets))
