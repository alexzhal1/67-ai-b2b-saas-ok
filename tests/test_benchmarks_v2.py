from io import BytesIO
import unittest
from zipfile import ZipFile

from dispatch.benchmarks_v2 import Network, Road, original_evaluator, solve


class BenchmarkRoutingTests(unittest.TestCase):
    def test_archive_evaluation_rejects_unverified_python_before_execution(self):
        data = BytesIO()
        with ZipFile(data, "w") as archive:
            archive.writestr("benchmarks_v2/benchmark.py", "raise RuntimeError('executed')")
        with ZipFile(data) as archive:
            with self.assertRaisesRegex(ValueError, "does not match"):
                original_evaluator(archive, "benchmarks_v2/")

    def test_closure_at_entry_forces_detour_but_allows_finishing_a_leg(self):
        graph = Network([
            ("origin", Road("onward", "junction", 1, 2, 1)),
            ("junction", Road("shortcut", "target", 1, 1, 2.5)),
            ("junction", Road("detour", "target", 3, 4, float("inf"))),
        ])
        self.assertEqual(graph.path("origin", "target", 0).edge_ids, ("onward", "shortcut"))
        self.assertEqual(graph.path("origin", "target", 0.5).edge_ids, ("onward", "detour"))
        self.assertEqual(graph.path("origin", "target", 0.999).edge_ids, ("onward", "detour"))
        self.assertIsNone(graph.path("origin", "target", 1))
        self.assertEqual(graph.path("junction", "target", 3).edge_ids, ("detour",))
        self.assertIsNone(graph.path("target", "origin", 0))

    def test_solution_exports_empty_leg_and_preserves_idle_truck(self):
        case = {
            "version": 2, "distance_model": "weighted_graph", "period": "morning",
            "day_type": "weekday", "deadline_minutes": 180, "events": [],
            "nodes": [{"id": "start"}, {"id": "next"}],
            "edges": [{"id": "road", "from": "start", "to": "next", "distance_km": 1,
                       "travel_minutes": {"morning": 2, "daytime": 3, "evening": 4, "night": 1}}],
            "stations": [
                {"id": "from", "node_id": "start", "available": 100, "target": 94},
                {"id": "to", "node_id": "next", "available": 50, "target": 56},
            ],
            "trucks": [
                {"id": "delivery", "start_node_id": "start", "capacity": 10, "initial_load": 0},
                {"id": "idle", "start_node_id": "next", "capacity": 10, "initial_load": 0},
            ],
        }
        for method in ("aco", "greedy"):
            with self.subTest(method=method):
                result = solve(case, method)
                self.assertEqual(result["solution"], {"routes": [
                    {"truck_id": "delivery", "stops": [
                        {"station_id": "from", "pickup": 6, "edge_ids": []},
                        {"station_id": "to", "drop": 6, "edge_ids": ["road"]},
                    ]},
                    {"truck_id": "idle", "stops": []},
                ]})
                self.assertEqual(result["metrics"], {
                    "complete": True, "unmet_target": 0, "distance_km": 1, "makespan_minutes": 2,
                })


if __name__ == "__main__":
    unittest.main()
