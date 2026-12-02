"""Display details for the explicit routes returned by the Kerbside planner."""

from .benchmarks_v2 import EPS


def build_route_sheets(scenario, solution):
    minutes_by_edge = {edge["id"]: edge["travel_minutes"][scenario["period"]]
                       for edge in scenario["edges"]}
    trucks = {truck["id"]: truck for truck in scenario["trucks"]}
    sheets = []
    for route in solution["routes"]:
        truck = trucks[route["truck_id"]]
        load = truck["initial_load"]
        elapsed = 0.0
        stops = []
        for stop in route["stops"]:
            departure = elapsed
            for edge_id in stop["edge_ids"]:
                elapsed += minutes_by_edge[edge_id]
            load = load - stop.get("drop", 0) + stop.get("pickup", 0)
            stops.append({**stop, "legMinutes": elapsed - departure,
                          "arrivalMinutes": elapsed, "loadAfter": load})
        sheets.append({"truckId": truck["id"], "capacity": truck["capacity"],
                       "finishMinutes": elapsed, "stops": stops})

    last_finish = max((sheet["finishMinutes"] for sheet in sheets), default=0)
    for sheet in sheets:
        sheet["isLast"] = bool(sheet["stops"]) and last_finish - sheet["finishMinutes"] <= EPS
    return sheets
