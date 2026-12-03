from dataclasses import dataclass
from functools import lru_cache
from heapq import heappop, heappush
from math import hypot


@dataclass(frozen=True)
class Point:
    name: str
    short: str
    x: int
    y: int


POINTS = (
    Point("Service depot", "Depot", 132, 302),
    Point("North Gardens", "North Gardens", 198, 123),
    Point("University", "University", 378, 118),
    Point("Old Town", "Old Town", 558, 139),
    Point("Central Station", "Central Station", 329, 275),
    Point("Market Square", "Market Square", 511, 284),
    Point("Riverside", "Riverside", 695, 229),
    Point("Business Park", "Business Park", 737, 382),
    Point("East Residences", "East Residences", 895, 300),
    Point("South Park", "South Park", 519, 435),
    Point("West Residences", "West Residences", 291, 417),
    Point("Arena", "Arena", 891, 139),
    Point("North bridge", "", 638, 158),
    Point("South bridge west", "", 620, 357),
    Point("South bridge east", "", 697, 340),
)

EDGES = (
    (0, 1), (0, 4), (0, 10), (1, 2), (1, 4), (2, 3), (2, 4), (2, 5),
    (3, 5), (3, 12), (4, 5), (4, 10), (5, 9), (5, 13), (9, 10), (9, 13),
    (12, 6), (6, 11), (6, 8), (6, 14), (13, 14), (14, 7), (7, 8), (8, 11),
)

POINT_NAMES_RU = (
    "Сервисная база", "Северные сады", "Университет", "Старый город",
    "Центральный вокзал", "Рыночная площадь", "Набережная", "Бизнес-парк",
    "Восточный район", "Южный парк", "Западный район", "Арена",
    "Северный мост", "Южный мост, запад", "Южный мост, восток",
)


def road_meters(a, b):
    first, second = POINTS[a], POINTS[b]
    return round(hypot(first.x - second.x, first.y - second.y) * 7)


EDGE_METERS = {tuple(sorted(edge)): road_meters(*edge) for edge in EDGES}
EDGE_IDS = {tuple(sorted(edge)): index for index, edge in enumerate(EDGES)}
TRAFFIC = {
    "morning": (115, {0: 155, 1: 165, 3: 145, 6: 148, 10: 170, 11: 151}),
    "daytime": (108, {8: 155, 9: 138, 10: 132, 12: 128, 13: 151, 17: 141, 22: 155}),
    "evening": (120, {4: 150, 10: 160, 11: 150, 13: 152, 17: 156, 18: 140, 23: 150}),
    "night": (86, {9: 104, 16: 108, 20: 102}),
}


@dataclass(frozen=True)
class RoadNetwork:
    meters: tuple
    seconds: tuple
    paths: tuple
    edge_seconds: tuple[int, ...]

    def durations(self, path):
        return tuple(self.edge_seconds[EDGE_IDS[tuple(sorted((first, second)))]]
                     for first, second in zip(path, path[1:]))


def road_neighbors(edge_seconds, blocked):
    neighbors = [[] for _ in POINTS]
    for index, (first, second) in enumerate(EDGES):
        if index in blocked:
            continue
        meters = EDGE_METERS[tuple(sorted((first, second)))]
        seconds = edge_seconds[index]
        neighbors[first].append((second, seconds, meters))
        neighbors[second].append((first, seconds, meters))
    return neighbors


@lru_cache(maxsize=96)
def road_network(period, blocked=()):
    baseline, overrides = TRAFFIC.get(period, (100, {}))
    edge_seconds = tuple((length * 3 * overrides.get(index, baseline) + 2499) // 2500
                         for index, length in enumerate(EDGE_METERS.values()))
    neighbors = road_neighbors(edge_seconds, blocked)

    all_distances, all_seconds, all_paths = [], [], []
    for origin in range(len(POINTS)):
        distances = [float("inf")] * len(POINTS)
        durations = [float("inf")] * len(POINTS)
        paths = [()] * len(POINTS)
        queue = [(0, 0, origin, (origin,))]
        while queue:
            seconds, meters, node, path = heappop(queue)
            if (seconds, meters) >= (durations[node], distances[node]):
                continue
            distances[node], durations[node], paths[node] = meters, seconds, path
            for target, drive, length in neighbors[node]:
                if (seconds + drive, meters + length) < (durations[target], distances[target]):
                    heappush(queue, (seconds + drive, meters + length, target, (*path, target)))
        all_distances.append(tuple(distances))
        all_seconds.append(tuple(durations))
        all_paths.append(tuple(paths))
    return RoadNetwork(tuple(all_distances), tuple(all_seconds), tuple(all_paths), edge_seconds)


@dataclass(frozen=True)
class Zone:
    node: int
    ready: int
    demand: int
    depleted: int = 0


@dataclass(frozen=True)
class Scenario:
    id: str
    name: str
    window: str
    description: str
    zones: tuple[Zone, ...]
    capacities: tuple[int, ...]
    minutes: int
    reserve: int = 0
    closed_roads: tuple[int, ...] = ()


SCENARIOS = {
    "morning": Scenario(
        "morning", "Morning", "07:00–10:00",
        "Stage scooters near homes and transit before the morning commute.",
        (Zone(1, 37, 16), Zone(2, 29, 12), Zone(3, 16, 10), Zone(4, 8, 28),
         Zone(5, 13, 14), Zone(6, 19, 10), Zone(7, 19, 11), Zone(8, 5, 25),
         Zone(9, 13, 8), Zone(10, 7, 24), Zone(11, 10, 7)), (10, 10, 10, 10, 10), 82,
    ),
    "daytime": Scenario(
        "daytime", "Daytime", "10:00–17:00",
        "Move idle stock toward shopping, offices and central streets.",
        (Zone(1, 25, 12), Zone(2, 25, 20), Zone(3, 8, 24), Zone(4, 16, 19),
         Zone(5, 6, 25), Zone(6, 8, 16), Zone(7, 7, 25), Zone(8, 26, 12),
         Zone(9, 19, 10), Zone(10, 24, 11), Zone(11, 20, 7)), (10, 10, 10, 10), 82,
    ),
    "evening": Scenario(
        "evening", "Evening", "17:00–22:00",
        "Restore transit stock and cover nightlife and residential demand.",
        (Zone(1, 24, 19), Zone(2, 25, 9), Zone(3, 8, 16), Zone(4, 5, 25),
         Zone(5, 29, 15), Zone(6, 7, 19), Zone(7, 40, 9), Zone(8, 7, 21),
         Zone(9, 26, 11), Zone(10, 7, 21), Zone(11, 8, 17)), (10, 10, 10, 10, 10), 94,
    ),
    "night": Scenario(
        "night", "Night", "22:00–07:00",
        "Collect depleted scooters and stage available stock for tomorrow's commute.",
        (Zone(1, 10, 14, 4), Zone(2, 19, 8, 5), Zone(3, 16, 7, 5), Zone(4, 6, 21, 4),
         Zone(5, 16, 8, 5), Zone(6, 15, 9, 4), Zone(7, 15, 9, 4), Zone(8, 7, 18, 4),
         Zone(9, 15, 6, 4), Zone(10, 5, 18, 3), Zone(11, 14, 8, 5)), (10, 10, 10, 10, 10), 88, reserve=9,
    ),
}

BENCHMARK = {
    "Easy": Scenario("easy", "Easy", "07:00–10:00", "Small exact instance",
                     (Zone(1, 18, 4), Zone(2, 13, 4), Zone(4, 4, 12), Zone(9, 120, 120), Zone(10, 3, 9)),
                     (10, 10), 46),
    "Medium": SCENARIOS["morning"],
    "Hard": SCENARIOS["evening"],
}
