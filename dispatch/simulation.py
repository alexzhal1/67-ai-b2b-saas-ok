from heapq import heappop, heappush
from time import perf_counter

from .scenarios import EDGE_IDS, EDGE_METERS, POINTS, road_neighbors, road_network


class DetourPaths:
    def __init__(self, network, blocked):
        self.network = network
        self.neighbors = road_neighbors(network.edge_seconds, blocked)
        self.paths = {}

    def shortest_path(self, source, target):
        pair = source, target
        if pair not in self.paths:
            self.paths[pair] = self._search(source, target)
        return self.paths[pair]

    def _search(self, source, target):
        # A* uses the original graph's shortest cost as a consistent lower bound.
        # Closing roads can only increase the cost (seconds, then meters).
        def estimated_cost(node, seconds, meters):
            return (seconds + self.network.seconds[node][target],
                    meters + self.network.meters[node][target])

        queue = [(*estimated_cost(source, 0, 0), 0, 0, source, (source,))]
        visited = set()
        while queue:
            _, _, seconds, meters, node, path = heappop(queue)
            if node in visited:
                continue
            if node == target:
                return seconds, path
            visited.add(node)
            for neighbor, drive, distance in self.neighbors[node]:
                if neighbor not in visited:
                    next_seconds, next_meters = seconds + drive, meters + distance
                    heappush(queue, (*estimated_cost(neighbor, next_seconds, next_meters),
                                     next_seconds, next_meters, neighbor, (*path, neighbor)))
        return float("inf"), ()


def route_meters(path):
    return sum(EDGE_METERS[tuple(sorted((a, b)))] for a, b in zip(path, path[1:]))


def future_uses_road(route, event, road_id):
    for stop in route["stops"]:
        departure = stop["arrivalSeconds"] - stop["driveSeconds"]
        for a, b, duration in zip(stop["path"], stop["path"][1:], stop["edgeSeconds"]):
            if departure >= event and EDGE_IDS[tuple(sorted((a, b)))] == road_id:
                return True
            departure += duration
    return False


def stop_record(node, kind, amount, ready, dead, departed, path, durations, service):
    drive = sum(durations)
    arrival = departed + drive
    completed = arrival + service
    return {
        "node": node, "kind": kind, "name": POINTS[node].name, "amount": amount,
        "ready": ready, "depleted": dead, "minute": round(completed / 60, 1),
        "seconds": completed, "arrivalSeconds": arrival, "driveSeconds": drive,
        "path": path, "edgeSeconds": durations,
    }


def split_route(route, event):
    prefix = []
    elapsed, ready, dead = 0, 0, 0
    for index, stop in enumerate(route["stops"]):
        if stop["arrivalSeconds"] <= event:
            # A van already at a stop finishes the operation before continuing.
            prefix.append(stop)
            elapsed, ready, dead = stop["seconds"], stop["ready"], stop["depleted"]
            if elapsed >= event:
                return prefix, route["stops"][index + 1:]
            continue
        path = [stop["path"][0]]
        durations = []
        edge_end = elapsed
        for node, seconds in zip(stop["path"][1:], stop["edgeSeconds"]):
            if edge_end >= event:
                break
            # A moving van reaches the next intersection along the current road.
            path.append(node)
            durations.append(seconds)
            edge_end += seconds
        if len(path) > 1:
            prefix.append(stop_record(path[-1], "waypoint", 0, ready, dead, elapsed, path, durations, 0))
        return prefix, route["stops"][index:]
    return prefix, []


def schedule_tail(prefix, tasks, roads, capacity, limit, event, strict):
    result = list(prefix)
    node = result[-1]["node"] if result else 0
    ready = result[-1]["ready"] if result else 0
    dead = result[-1]["depleted"] if result else 0
    seconds = max(event, result[-1]["seconds"] if result else 0)
    missed = 0
    for task in tasks:
        target, amount, kind = task["node"], task["amount"], task["kind"]
        pick = amount if kind in {"pickup", "load"} else -amount if kind == "drop" else 0
        charge = amount if kind == "collect" else 0
        new_ready, new_dead = ready + pick, dead + charge
        service = task["seconds"] - task["arrivalSeconds"]
        drive, path = roads.shortest_path(node, target)
        home, _ = roads.shortest_path(target, 0)
        home += 90 + 10 * (new_ready + new_dead) if new_ready + new_dead else 0
        if (new_ready < 0 or new_ready + new_dead > capacity or seconds + drive + service + home > limit):
            if strict:
                return None
            missed += 1
            continue
        result.append(stop_record(target, kind, amount, new_ready, new_dead, seconds, path,
                                  roads.network.durations(path), service))
        node, seconds, ready, dead = target, result[-1]["seconds"], new_ready, new_dead

    _, path = roads.shortest_path(node, 0)
    if not path:
        # A previously dispatched van may be isolated by multiple closures.
        result.append(stop_record(node, "hold", 0, ready, dead, seconds, (node,), (), 0))
    else:
        burden = ready + dead
        result.append(stop_record(0, "return", burden, 0, 0, seconds, path, roads.network.durations(path),
                                  90 + 10 * burden if burden else 0))
    return result, missed


def reroute(route, roads, event, limit):
    prefix, tail = split_route(route, event)
    if not tail:
        return route, 0
    tasks = [stop for stop in tail if stop["kind"] != "return"]
    orders = [tasks]
    for left in range(len(tasks)):
        for right in range(left + 1, len(tasks)):
            # Depot loading remains at the start if it has not already happened.
            if tasks[left]["kind"] == "load":
                continue
            reordered = list(tasks)
            reordered[left], reordered[right] = reordered[right], reordered[left]
            orders.append(reordered)
    candidates = []
    for order in orders:
        scheduled = schedule_tail(prefix, order, roads, route["capacity"], limit, event, strict=True)
        if scheduled:
            candidates.append(scheduled)
    if not candidates:
        candidates = [schedule_tail(prefix, order, roads, route["capacity"], limit, event, strict=False)
                      for order in orders]
    stops, missed = min(candidates, key=lambda item: (
        -sum(s["amount"] for s in item[0] if s["kind"] == "drop"), item[1],
        sum(route_meters(s["path"]) for s in item[0]), item[0][-1]["seconds"],
    ))
    path = [0]
    for stop in stops:
        path.extend(stop["path"][1:])
    seconds = stops[-1]["seconds"]
    changes = {
        "path": path, "stops": stops, "km": round(route_meters(path) / 1000, 3),
        "minutes": round(seconds / 60, 1), "seconds": seconds,
        "overLimit": seconds > limit, "stranded": stops[-1]["kind"] == "hold",
    }
    return {**route, **changes}, missed


def simulate_closure(scenario, tariff, baseline, event_second, blocked_road):
    started = perf_counter()
    limit = scenario.minutes * 60
    closed = tuple(sorted({*scenario.closed_roads, blocked_road}))
    roads = DetourPaths(road_network(scenario.id, scenario.closed_roads), closed)
    zones = {zone["node"]: {**zone, "after": zone["before"], "depletedAfter": zone["depletedBefore"]}
             for zone in baseline["zones"]}
    routes, changed = [], []
    missed, collected = 0, 0
    for original in baseline["routes"]:
        if future_uses_road(original, event_second, blocked_road):
            route, missed_stops = reroute(original, roads, event_second, limit)
        else:
            route, missed_stops = original, 0
        if route["path"] != original["path"] or missed_stops:
            changed.append(route["vehicle"])
        routes.append(route)
        missed += missed_stops
        for stop in route["stops"]:
            node, amount, kind = stop["node"], stop["amount"], stop["kind"]
            if kind == "pickup":
                zones[node]["after"] -= amount
            elif kind == "drop":
                zones[node]["after"] += amount
            elif kind == "collect":
                zones[node]["depletedAfter"] -= amount
                if not route.get("stranded"):
                    collected += amount
    unmet = sum(max(0, zone["demand"] - zone["after"]) for zone in zones.values())
    gained = baseline["unmetBefore"] - unmet
    km = round(sum(route["km"] for route in routes), 3)
    cost = round(tariff.departure * len(routes) + tariff.per_km * km, 2)
    net = round(gained * tariff.margin - cost, 2)
    makespan = round(max((route["seconds"] for route in routes), default=0) / 60, 1)
    return {
        "blockedRoad": blocked_road, "eventSecond": event_second, "changedVans": changed,
        "unfinishedStops": missed, "replanMs": round((perf_counter() - started) * 1000, 1),
        "plan": {
            **baseline, "routes": routes, "zones": list(zones.values()), "unmetAfter": unmet,
            "extraTrips": gained, "km": km, "makespanMinutes": makespan, "collected": collected,
            "cost": cost, "net": net, "incrementalMargin": gained * tariff.margin,
        },
    }
