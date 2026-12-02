"""Plan explicit routes for the external benchmarks_v2 format."""

import argparse
from collections import defaultdict
import csv
from dataclasses import dataclass
from hashlib import sha256
from heapq import heappop, heappush
import json
import math
from pathlib import Path
from random import Random
import re
from tempfile import TemporaryDirectory
from types import ModuleType
from zipfile import BadZipFile, ZipFile

WINDOWS = dict(zip(("morning", "daytime", "evening", "night"), (180, 420, 300, 540)))
EPS = 1e-9
MAX_CASE_BYTES = 256 * 1024
EVALUATOR_SHA256 = "20aafab6e95d3930856facebdc01c571ba0c60bfcc03573743e2cca2ec432e09"
EVALUATION_METRICS = ("complete", "unmet_target", "distance_km", "makespan_minutes", "vehicle_minutes")
RESULT_FIELDS = ("case_id", "difficulty", "period", "algorithm", "seed", "status", *EVALUATION_METRICS, "error")


@dataclass(frozen=True)
class Road:
    id: str
    target: str
    km: float
    minutes: float
    closes: float


@dataclass(frozen=True)
class Station:
    id: str
    node: str
    balance: int


@dataclass(frozen=True)
class PathResult:
    edge_ids: tuple[str, ...]
    minutes: float
    km: float
    latest_departure: float


class Network:
    def __init__(self, roads):
        self.outgoing = defaultdict(list)
        for source, road in roads:
            self.outgoing[source].append(road)
        self.events = sorted({road.closes for _, road in roads if math.isfinite(road.closes)})
        self.trees = {}

    def path(self, source, target, starts):
        phase = sum(event <= starts + EPS for event in self.events)
        key = (source, phase)
        if key not in self.trees:
            phase_start = self.events[phase - 1] if phase else 0.0
            self.trees[key] = self.search(source, phase_start)
        route = self.trees[key].get(target)
        if route is None or starts + EPS < route.latest_departure:
            return route
        return self.search(source, starts, target).get(target)

    def search(self, source, starts, target=None):
        queue = [(0.0, 0.0, source)]
        best = {source: (0.0, 0.0)}
        routes = {source: PathResult((), 0.0, 0.0, math.inf)}
        while queue:
            minutes, km, node = heappop(queue)
            if (minutes, km) != best[node]:
                continue
            if node == target:
                break
            previous = routes[node]
            for road in self.outgoing[node]:
                departure = starts + minutes if target is not None else starts
                if departure + EPS >= road.closes:
                    continue
                cost = (minutes + road.minutes, km + road.km)
                if cost >= best.get(road.target, (math.inf, math.inf)):
                    continue
                best[road.target] = cost
                latest = min(previous.latest_departure, road.closes - minutes)
                routes[road.target] = PathResult(previous.edge_ids + (road.id,), *cost, latest)
                heappush(queue, (*cost, road.target))
        return routes


@dataclass
class Van:
    id: str
    node: str
    stops: list
    minute: float = 0.0
    km: float = 0.0


@dataclass(frozen=True)
class Transfer:
    van: Van
    source: Station
    destination: Station
    pickup_path: PathResult
    drop_path: PathResult
    count: int

    @property
    def km(self):
        return self.pickup_path.km + self.drop_path.km

    @property
    def finish(self):
        return self.van.minute + self.pickup_path.minutes + self.drop_path.minutes

    @property
    def trail(self):
        return self.van.node, self.source.id, self.destination.id

    def apply(self, balance):
        self.van.minute = self.finish
        self.van.km += self.km
        self.van.node = self.destination.node
        self.van.stops.extend((
            {"station_id": self.source.id, "pickup": self.count, "edge_ids": list(self.pickup_path.edge_ids)},
            {"station_id": self.destination.id, "drop": self.count, "edge_ids": list(self.drop_path.edge_ids)},
        ))
        balance[self.source.id] -= self.count
        balance[self.destination.id] += self.count


def index(items, kind, limit):
    if not isinstance(items, list) or len(items) > limit:
        raise ValueError(f"Expected at most {limit} {kind} entries")
    indexed = {}
    for item in items:
        key = item["id"]
        if not isinstance(key, str) or not key or key in indexed:
            raise ValueError(f"Invalid or duplicate {kind} ID")
        indexed[key] = item
    return indexed


def positive(value, name):
    if type(value) not in (int, float) or value <= 0 or value > 1e12 or not math.isfinite(value):
        raise ValueError(f"{name} must be positive and finite")
    return value


class Benchmark:
    def __init__(self, case):
        if case["version"] != 2 or case["distance_model"] != "weighted_graph":
            raise ValueError("Expected a version 2 weighted graph")
        period = case["period"]
        if period not in WINDOWS or case["day_type"] != "weekday":
            raise ValueError("Expected a valid weekday period")
        self.deadline = positive(case["deadline_minutes"], "Deadline")
        if self.deadline > WINDOWS[period]:
            raise ValueError("Deadline exceeds the selected period")
        nodes = index(case["nodes"], "node", 128)
        edges = index(case["edges"], "edge", 1024)
        stations = index(case["stations"], "station", 128)
        trucks = index(case["trucks"], "truck", 5)
        if len(trucks) < 2:
            raise ValueError("Expected 2–5 trucks")
        self.starts = []
        for truck_id, truck in sorted(trucks.items()):
            if (truck["start_node_id"] not in nodes or truck["capacity"] != 10
                    or truck["initial_load"] != 0):
                raise ValueError("Expected empty 10-scooter trucks with valid starting nodes")
            self.starts.append((truck_id, truck["start_node_id"]))
        self.stations = []
        total = target_total = 0
        for station_id, station in stations.items():
            node, available, target = station["node_id"], station["available"], station["target"]
            if node not in nodes or any(type(n) is not int or not 0 <= n <= 200 for n in (available, target)):
                raise ValueError(f"Invalid stock, target or node for station {station_id}")
            self.stations.append(Station(station_id, node, available - target))
            total += available
            target_total += target
        if not 150 <= total <= 200 or total != target_total:
            raise ValueError("Expected 150–200 scooters with equal total stock and target")
        if not isinstance(case["events"], list) or len(case["events"]) > 16:
            raise ValueError("Expected at most 16 closure events")
        closures = {}
        for event in case["events"]:
            minute = positive(event["at_minute"], "Closure time")
            ids = event["edge_ids"]
            if (minute >= self.deadline or not isinstance(ids, list) or not ids
                    or len(set(ids)) != len(ids) or any(key not in edges for key in ids)):
                raise ValueError("Invalid road closure")
            for key in ids:
                closures[key] = min(minute, closures.get(key, math.inf))
        roads = []
        for key, edge in edges.items():
            source, target = edge["from"], edge["to"]
            weights = edge["travel_minutes"]
            if source == target or source not in nodes or target not in nodes or set(weights) != set(WINDOWS):
                raise ValueError(f"Invalid endpoints or travel periods for road {key}")
            for value in weights.values():
                positive(value, "Travel time")
            km = positive(edge["distance_km"], "Road length")
            roads.append((source, Road(key, target, km, weights[period], closures.get(key, math.inf))))
        self.network = Network(roads)
        self.sources = [station for station in self.stations if station.balance > 0]
        self.destinations = sorted((station for station in self.stations if station.balance < 0),
                                   key=lambda station: (station.balance, station.id))

    def candidates(self, vans, balance, destination):
        for source in self.sources:
            if not balance[source.id]:
                continue
            amount = min(10, balance[source.id], -balance[destination.id])
            for van in vans:
                pickup = self.network.path(van.node, source.node, van.minute)
                if pickup is None:
                    continue
                reached = van.minute + pickup.minutes
                drop = self.network.path(source.node, destination.node, reached)
                if drop is not None and reached + drop.minutes <= self.deadline + EPS:
                    yield Transfer(van, source, destination, pickup, drop, amount)

    def construct(self, choose, rng=None):
        balance = {station.id: station.balance for station in self.stations}
        vans = [Van(truck, node, []) for truck, node in self.starts]
        remaining = self.destinations.copy()
        trail = []
        while remaining:
            window = min(4, len(remaining))
            index = rng.randrange(window) if rng else 0
            destination = remaining[index]
            candidate = choose(list(self.candidates(vans, balance, destination)))
            if candidate is not None:
                trail.append(candidate.trail)
                candidate.apply(balance)
            if candidate is None or not balance[destination.id]:
                remaining.pop(index)
        unmet = sum(-min(0, count) for count in balance.values())
        return (unmet, sum(van.km for van in vans), max(van.minute for van in vans)), vans, trail

    def plan(self, algorithm, seed):
        best = self.construct(lambda options: min(
            options, key=lambda move: (move.finish, move.km / move.count), default=None,
        ))
        if algorithm == "greedy":
            return best
        best = min(best, self.construct(lambda options: min(
            options, key=lambda move: (move.km / move.count, move.finish), default=None,
        )), key=lambda plan: plan[0])
        rng = Random(seed)
        pheromones = {}

        def choose(options):
            if not options:
                return None
            weights = [pheromones.get(move.trail, 1.0)
                       * (move.count / (0.20 + move.km + 0.015 * move.finish)) ** 2
                       for move in options]
            return rng.choices(options, weights=weights)[0]

        for _ in range(3):
            colony = sorted((self.construct(choose, rng) for _ in range(4)), key=lambda run: run[0])
            best = min(best, colony[0], key=lambda run: run[0])
            pheromones = {link: level * 0.76 for link, level in pheromones.items() if level > 0.2}
            for rank, (_, _, trail) in enumerate(colony[:2], 1):
                for link in set(trail):
                    pheromones[link] = min(8.0, pheromones.get(link, 0.76) + 1.4 / rank)
        return best


def solve(case, algorithm="aco", seed=42):
    """Return a solution ready for the evaluator and a separate local preview."""
    if algorithm not in ("aco", "greedy"):
        raise ValueError("Unknown benchmark algorithm")
    try:
        benchmark = Benchmark(case)
    except KeyError as error:
        raise ValueError(f"Missing benchmark field: {error.args[0]}") from error
    except (TypeError, AttributeError) as error:
        raise ValueError("Invalid benchmark JSON structure") from error
    (unmet, km, minutes), vans, _ = benchmark.plan(algorithm, seed)
    return {
        "solution": {"routes": [{"truck_id": van.id, "stops": van.stops} for van in vans]},
        "metrics": {"complete": not unmet, "unmet_target": unmet, "distance_km": km,
                    "makespan_minutes": minutes},
    }


def read_limited(stream, limit=MAX_CASE_BYTES):
    payload = stream.read(limit + 1)
    if len(payload) > limit:
        raise ValueError(f"Input exceeds {limit // 1024} KiB")
    return payload


def original_evaluator(archive, prefix):
    path = prefix + "benchmark.py"
    with archive.open(path) as stream:
        source = read_limited(stream)
    # The evaluator is executable code. Load only the reviewed release, even
    # when someone supplies a ZIP with a different benchmark.py inside it.
    if sha256(source).hexdigest() != EVALUATOR_SHA256:
        raise ValueError("benchmark.py does not match the checked benchmarks_v2 evaluator")
    module = ModuleType("benchmarks_v2_reference")
    module.__file__ = path
    exec(compile(source, path, "exec"), module.__dict__)
    return module.evaluate


def evaluate_solution(evaluate, case, solution, algorithm, seed):
    row = {"case_id": case["id"], "difficulty": case["difficulty"], "period": case["period"],
           "algorithm": algorithm, "seed": seed}
    try:
        metrics = evaluate(case, solution)
    except (ValueError, KeyError, TypeError) as error:
        return dict(row, status="rejected", complete=False, error=str(error))
    return dict(row, status="ok", **{key: metrics[key] for key in EVALUATION_METRICS})


def solve_archive(source, output, algorithm, seed, with_evaluation=False):
    if output.exists():
        raise ValueError("Choose a new directory for the benchmark solutions")
    algorithms = ("greedy", "aco") if algorithm == "both" else (algorithm,)
    rows = []
    with ZipFile(source) as archive:
        manifests = [name for name in archive.namelist() if name.split("/")[-1] == "manifest.json"]
        if len(manifests) != 1:
            raise ValueError("Expected one manifest.json in the archive")
        manifest_name = manifests[0]
        prefix = manifest_name.removesuffix("manifest.json")
        with archive.open(manifest_name) as stream:
            manifest = json.loads(read_limited(stream, 1024 * 1024))
        cases = manifest["cases"]
        if manifest["version"] != 2 or not cases or len(cases) != manifest["total_cases"]:
            raise ValueError("Invalid benchmarks_v2 manifest")
        evaluate = original_evaluator(archive, prefix) if with_evaluation else None
        with TemporaryDirectory(prefix=".kerbside-", dir=output.parent) as folder:
            staged = Path(folder) / "solutions"
            staged.mkdir()
            for index, entry in enumerate(cases, 1):
                name = entry["file"]
                if not re.fullmatch(r"cases/[A-Za-z0-9_-]+\.json", name):
                    raise ValueError(f"Invalid case path in the manifest: {name}")
                with archive.open(prefix + name) as stream:
                    payload = read_limited(stream)
                if sha256(payload).hexdigest() != entry["sha256"]:
                    raise ValueError(f"Checksum mismatch: {name}")
                case = json.loads(payload)
                for method in algorithms:
                    solution = solve(case, method, seed)["solution"]
                    path = staged / f"{Path(name).stem}.{method}.json"
                    with path.open("x", encoding="utf-8") as target:
                        json.dump(solution, target, ensure_ascii=False, indent=2)
                        target.write("\n")
                    if evaluate:
                        rows.append(evaluate_solution(evaluate, case, solution, method, seed))
                if evaluate and index % 100 == 0:
                    print(f"{index}/{len(cases)} cases evaluated", flush=True)
            if evaluate:
                with (staged / "results.csv").open("w", encoding="utf-8", newline="") as report:
                    writer = csv.DictWriter(report, fieldnames=RESULT_FIELDS)
                    writer.writeheader()
                    writer.writerows(rows)
            staged.rename(output)
    if not with_evaluation:
        return 0
    complete = sum(row["complete"] for row in rows)
    rejected = sum(row["status"] == "rejected" for row in rows)
    print(f"{complete}/{len(rows)} complete, {rejected} rejected. Report: {output / 'results.csv'}")
    return 0 if complete == len(rows) else 2


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Path to one benchmarks_v2 case JSON or the original ZIP")
    parser.add_argument("--output", type=Path, help="New solution file or directory, required for ZIP input")
    parser.add_argument("--algorithm", choices=("aco", "greedy", "both"), default="aco")
    parser.add_argument("--evaluate", action="store_true",
                        help="Evaluate ZIP solutions with the verified benchmark.py and write results.csv")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    try:
        if args.input.suffix.lower() == ".zip":
            if args.output is None:
                raise ValueError("Use --output to choose a new directory for the ZIP run")
            return solve_archive(args.input, args.output, args.algorithm, args.seed, args.evaluate)
        if args.evaluate or args.algorithm == "both":
            raise ValueError("--evaluate and --algorithm both require the benchmark ZIP")
        with args.input.open("rb") as stream:
            content = read_limited(stream)
        result = solve(json.loads(content), args.algorithm, args.seed)
        output = json.dumps(result["solution"], ensure_ascii=False, indent=2) + "\n"
        if args.output:
            with args.output.open("x", encoding="utf-8") as stream:
                stream.write(output)
        else:
            print(output, end="")
    except (OSError, ValueError, RecursionError, BadZipFile, KeyError, TypeError) as error:
        parser.exit(1, f"Error: {error}\n")


if __name__ == "__main__":
    raise SystemExit(main())
