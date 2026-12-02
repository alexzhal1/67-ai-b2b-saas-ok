from dataclasses import dataclass, replace
from functools import lru_cache
from random import Random
from time import perf_counter

from .scenarios import POINTS, Scenario, road_network

ANT_COUNT = 18
ANT_GENERATIONS = 16


@dataclass(frozen=True)
class Tariff:
    departure: int = 500
    per_km: int = 60
    margin: int = 110


@dataclass(frozen=True)
class Stop:
    node: int
    kind: str
    amount: int
    ready: int
    depleted: int
    seconds: int


@dataclass(frozen=True)
class Route:
    vehicle: int
    stops: tuple[Stop, ...]
    meters: int
    seconds: int


@dataclass(frozen=True)
class State:
    stock: tuple[int, ...]
    depleted: tuple[int, ...]
    reserve: int
    vehicle: int = 0
    node: int = 0
    ready: int = 0
    dead: int = 0
    meters: int = 0
    seconds: int = 0
    stops: tuple[Stop, ...] = ()
    routes: tuple[Route, ...] = ()
    collected: int = 0


@dataclass(frozen=True)
class Option:
    node: int
    kind: str
    amount: int
    next: State
    appeal: float


def change(values, index, amount):
    return values[:index] + (values[index] + amount,) + values[index + 1:]


class Planner:
    def __init__(self, scenario: Scenario, tariff: Tariff, objective: str):
        self.scenario = scenario
        self.tariff = tariff
        self.objective = objective
        self.roads = road_network(scenario.id, scenario.closed_roads)
        self.target = tuple(zone.demand for zone in scenario.zones)
        self.start = State(tuple(zone.ready for zone in scenario.zones),
                           tuple(zone.depleted for zone in scenario.zones), scenario.reserve)
        self.before = self.shortage(self.start)

    def shortage(self, state):
        return sum(max(0, demand - stock) for demand, stock in zip(self.target, state.stock))

    def totals(self, state):
        meters = sum(route.meters for route in state.routes)
        gained = self.before - self.shortage(state)
        cost = len(state.routes) * self.tariff.departure * 1000 + meters * self.tariff.per_km
        return meters, gained, cost, gained * self.tariff.margin * 1000 - cost

    def score(self, state):
        meters, gained, _, net = self.totals(state)
        if self.objective == "profit":
            return net, -len(state.routes), gained, -meters, state.collected
        last_return = max((route.seconds for route in state.routes), default=0)
        if self.objective == "balanced":
            return net >= 0, gained, net, state.collected, -meters, -last_return
        return gained, state.collected, -meters, -last_return

    def finish(self, state):
        if state.vehicle == len(self.scenario.capacities):
            return state
        routes = state.routes
        returned_dead = 0
        if state.meters:
            home_seconds = state.seconds + self.return_seconds(state.node, state.ready + state.dead)
            home = Stop(0, "return", state.ready + state.dead, 0, 0, home_seconds)
            routes += (Route(state.vehicle + 1, state.stops + (home,),
                             state.meters + self.roads.meters[state.node][0], home_seconds),)
            returned_dead = state.dead
        reserve = state.reserve + (state.ready if not state.meters else 0)
        return State(state.stock, state.depleted, reserve, state.vehicle + 1,
                     routes=routes, collected=state.collected + returned_dead)

    def return_seconds(self, node, loaded):
        return self.roads.seconds[node][0] + (90 + 10 * loaded if loaded else 0)

    def close_all(self, state):
        while state.vehicle < len(self.scenario.capacities):
            state = self.finish(state)
        return state

    def options(self, state):
        finished = self.finish(state)
        finish_appeal = 0.10 if not state.meters or state.ready else 0.35
        options = [Option(0, "finish", 0, finished, finish_appeal)]
        capacity = self.scenario.capacities[state.vehicle]
        free = capacity - state.ready - state.dead
        deficits = tuple(max(0, demand - stock) for demand, stock in zip(self.target, state.stock))
        limit = self.scenario.minutes * 60

        def add(index, node, kind, amount):
            meters = self.roads.meters[state.node][node]
            drive = self.roads.seconds[state.node][node]
            seconds = state.seconds + drive + 90 + 12 * amount
            ready = state.ready + (amount if kind in {"pickup", "load"} else -amount if kind == "drop" else 0)
            dead = state.dead + (amount if kind == "collect" else 0)
            if seconds + self.return_seconds(node, ready + dead) > limit:
                return
            stock, depleted, reserve = state.stock, state.depleted, state.reserve
            if kind == "drop":
                stock = change(stock, index, amount)
                value, additional = amount, 0
            elif kind == "collect":
                depleted = change(depleted, index, -amount)
                value, additional = (0.50 if self.objective == "coverage" else 0.015) * amount, 0
            else:
                if kind == "pickup":
                    stock = change(stock, index, -amount)
                else:
                    reserve -= amount
                reachable = [
                    (min(ready, shortage), self.roads.seconds[node][target.node])
                    for target, shortage in zip(self.scenario.zones, deficits)
                    if shortage and seconds + self.roads.seconds[node][target.node]
                    + 90 + 12 * min(ready, shortage)
                    + self.return_seconds(target.node, ready + dead - min(ready, shortage)) <= limit
                ]
                if not reachable:
                    return
                value, additional = max(reachable, key=lambda pair: pair[0] / (pair[1] + 120))
                value *= 0.88
            appeal = 60 * value / (drive + 90 + 12 * amount + additional)
            stop = Stop(node, kind, amount, ready, dead, seconds)
            next_state = replace(state, stock=stock, depleted=depleted, reserve=reserve,
                                 node=node, ready=ready, dead=dead, meters=state.meters + meters,
                                 seconds=seconds, stops=state.stops + (stop,))
            options.append(Option(node, kind, amount, next_state, appeal))

        if not state.stops and state.reserve and sum(deficits):
            add(None, 0, "load", min(free, state.reserve, sum(deficits)))
        for index, zone in enumerate(self.scenario.zones):
            if state.ready and deficits[index]:
                add(index, zone.node, "drop", min(state.ready, deficits[index]))
            if free and self.scenario.id == "night" and state.depleted[index]:
                add(index, zone.node, "collect", min(free, state.depleted[index]))
            surplus = state.stock[index] - zone.demand
            if free and surplus > 0 and any(deficits):
                add(index, zone.node, "pickup", min(free, surplus, sum(deficits)))
        return options

    def greedy(self, record):
        state = self.start
        while state.vehicle < len(self.scenario.capacities):
            options = self.options(state)
            moves = [item for item in options[1:] if self.objective == "coverage" or item.kind != "collect"]
            option = max(moves, key=lambda item: item.appeal) if moves else options[0]
            state = option.next
            record(state)

    def ant_system(self, seed, record, ants=ANT_COUNT, generations=ANT_GENERATIONS):
        rng = Random(seed)
        trails = {}
        for _ in range(generations):
            colony = []
            for _ in range(ants):
                state = self.start
                trail = []
                while state.vehicle < len(self.scenario.capacities):
                    options = self.options(state)
                    links = [(state.node, option.node, option.kind) for option in options]
                    weights = [trails.get(link, 1.0) * (0.07 + option.appeal) ** 1.6
                               for link, option in zip(links, options)]
                    index = rng.choices(range(len(options)), weights=weights)[0]
                    state = options[index].next
                    record(state)
                    trail.append(links[index])
                colony.append((self.score(state), trail))
            trails = {link: max(0.15, level * 0.76) for link, level in trails.items()}
            for rank, (_, trail) in enumerate(sorted(colony, key=lambda item: item[0], reverse=True)[:4]):
                for link in set(trail):
                    starting_level = trails.get(link, 0.76)
                    trails[link] = min(8.0, starting_level + 1.4 / (rank + 1))

    def exact(self):
        best = self.close_all(self.start)
        visited = 0

        def explore(state):
            nonlocal best, visited
            visited += 1
            if state.vehicle == len(self.scenario.capacities):
                if self.score(state) > self.score(best):
                    best = state
                return
            for option in self.options(state):
                explore(option.next)

        explore(self.start)
        return best, visited

    def result(self, state, elapsed):
        meters, gained, cost, net = self.totals(state)
        zones = [{
            "node": zone.node, "name": POINTS[zone.node].name, "before": zone.ready,
            "after": state.stock[index], "demand": zone.demand, "depletedBefore": zone.depleted,
            "depletedAfter": state.depleted[index],
        } for index, zone in enumerate(self.scenario.zones)]
        routes = []
        for route in state.routes:
            nodes = [0]
            stops = []
            previous = 0
            for stop in route.stops:
                path = self.roads.paths[nodes[-1]][stop.node]
                durations = self.roads.durations(path)
                drive = sum(durations)
                nodes.extend(path[1:])
                stops.append({
                    "node": stop.node, "name": POINTS[stop.node].name, "kind": stop.kind, "amount": stop.amount,
                    "ready": stop.ready, "depleted": stop.depleted, "minute": round(stop.seconds / 60, 1),
                    "seconds": stop.seconds, "driveSeconds": drive, "arrivalSeconds": previous + drive,
                    "path": path, "edgeSeconds": durations,
                })
                previous = stop.seconds
            routes.append({
                "vehicle": route.vehicle, "capacity": self.scenario.capacities[route.vehicle - 1],
                "km": round(route.meters / 1000, 3), "minutes": round(route.seconds / 60, 1),
                "path": nodes, "seconds": route.seconds, "stops": stops,
            })
        return {
            "unmetBefore": self.before, "unmetAfter": self.shortage(state), "extraTrips": gained,
            "km": round(meters / 1000, 3), "departures": len(routes), "collected": state.collected,
            "makespanMinutes": round(max((route["seconds"] for route in routes), default=0) / 60, 1),
            "cost": round(cost / 1000, 2), "net": round(net / 1000, 2),
            "incrementalMargin": gained * self.tariff.margin, "runtimeMs": round(elapsed * 1000, 1),
            "zones": zones, "routes": routes,
        }


@lru_cache(maxsize=24)
def build_candidates(scenario, algorithm, seed):
    reference = Tariff()
    coverage = Planner(scenario, reference, "coverage")
    reference_profit = Planner(scenario, reference, "profit")
    archive = {}

    def record(state):
        closed = coverage.close_all(state)
        meters, gained, _, _ = coverage.totals(closed)
        key = (gained, len(closed.routes), closed.collected)
        rank = (meters, max((route.seconds for route in closed.routes), default=0))
        if key not in archive or rank < archive[key][0]:
            archive[key] = (rank, closed)

    # An idle fleet is always feasible. Price changes rank the same candidate
    # set, so any tariff effect is separate from stochastic search variation.
    record(coverage.start)
    for planner in (coverage, reference_profit):
        if algorithm == "aco":
            planner.ant_system(seed, record)
        elif algorithm == "greedy":
            planner.greedy(record)
        else:
            raise ValueError(f"Unknown algorithm: {algorithm}")
    return tuple(state for _, state in archive.values())


def compare_objectives(scenario, tariff, algorithm, seed=42):
    started = perf_counter()
    candidates = build_candidates(scenario, algorithm, seed)
    planners = [Planner(scenario, tariff, objective) for objective in ("coverage", "balanced", "profit")]
    selected = [(planner, max(candidates, key=planner.score)) for planner in planners]
    elapsed = perf_counter() - started
    return {
        planner.objective: planner.result(plan, elapsed)
        for planner, plan in selected
    }
