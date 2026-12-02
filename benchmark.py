import argparse
import json
from statistics import median

from dispatch.planner import Planner, Tariff, compare_objectives
from dispatch.scenarios import BENCHMARK, EDGES, SCENARIOS, road_network
from dispatch.simulation import future_uses_road, simulate_closure

SEEDS = (11, 23, 42, 59, 71)


def validate(result, scenario, tariff):
    assert result["unmetBefore"] >= result["unmetAfter"] >= 0
    assert result["unmetBefore"] - result["unmetAfter"] == result["extraTrips"]
    assert result["incrementalMargin"] == result["extraTrips"] * tariff.margin
    assert abs(result["cost"] - (result["departures"] * tariff.departure + result["km"] * tariff.per_km)) < 0.011
    assert abs(result["net"] - result["incrementalMargin"] + result["cost"]) < 0.011
    assert len(result["routes"]) == result["departures"]
    assert len({route["vehicle"] for route in result["routes"]}) == result["departures"]
    assert all(zone["after"] >= 0 and zone["after"] >= min(zone["before"], zone["demand"]) for zone in result["zones"])
    assert result["collected"] == sum(zone["depletedBefore"] - zone["depletedAfter"] for zone in result["zones"])
    assert result["makespanMinutes"] == max((route["minutes"] for route in result["routes"]), default=0)
    for route in result["routes"]:
        assert route["minutes"] <= scenario.minutes
        assert route["path"][0] == route["path"][-1] == 0
        assert route["stops"][-1]["kind"] == "return"
        assert all(stop["ready"] + stop["depleted"] <= route["capacity"] for stop in route["stops"])
        assert all(a["minute"] <= b["minute"] for a, b in zip(route["stops"], route["stops"][1:]))
        for stop in route["stops"]:
            assert stop["driveSeconds"] == sum(stop["edgeSeconds"])
            assert stop["arrivalSeconds"] <= stop["seconds"]


def summarize(name, algorithm, runs):
    return {
        "scenario": name,
        "algorithm": algorithm,
        "unmet": median(run["unmetAfter"] for run in runs),
        "unmetRange": [min(run["unmetAfter"] for run in runs), max(run["unmetAfter"] for run in runs)],
        "km": round(median(run["km"] for run in runs), 3),
        "makespan": median(run["makespanMinutes"] for run in runs),
        "medianMs": round(median(run["runtimeMs"] for run in runs), 1),
    }


def run():
    rows = []
    sheets = {}
    tariff = Tariff()
    for name, scenario in BENCHMARK.items():
        planner = Planner(scenario, tariff, "coverage")
        greedy = compare_objectives(scenario, tariff, "greedy")["coverage"]
        ants = [compare_objectives(scenario, tariff, "aco", seed)["coverage"] for seed in SEEDS]
        for result in [greedy, *ants]:
            validate(result, scenario, tariff)
        rows.append(summarize(name, "Greedy", [greedy]))
        rows.append(summarize(name, "Ant System", ants))
        sheets[name] = {"seed": 42, "zones": ants[2]["zones"], "routes": ants[2]["routes"],
                        "makespanMinutes": ants[2]["makespanMinutes"], "km": ants[2]["km"]}
        if name == "Easy":
            state, explored = planner.exact()
            exact = planner.result(state, 0)
            validate(exact, scenario, tariff)
            for rival in [greedy, *ants]:
                assert (rival["unmetAfter"], rival["km"]) >= (exact["unmetAfter"], exact["km"])
            optimum = {"unmet": exact["unmetAfter"], "km": exact["km"],
                       "makespanMinutes": exact["makespanMinutes"], "states": explored}

    morning = SCENARIOS["morning"]
    demo = []
    for label, price in (("original", tariff.per_km), ("higher", 200), ("highest", 500)):
        prices = Tariff(tariff.departure, price, tariff.margin)
        alternatives = compare_objectives(morning, prices, "aco")
        plan = alternatives["profit"]
        assert plan["net"] >= alternatives["coverage"]["net"]
        validate(plan, morning, prices)
        demo.append({"tariff": label, "perKm": prices.per_km, **{
            key: plan[key] for key in ("departures", "extraTrips", "unmetAfter", "km", "cost", "net")
        }})
    assert [row["departures"] for row in demo] == [2, 1, 0], demo
    assert all(row["net"] >= 0 for row in demo)
    price_sweep = [compare_objectives(morning, Tariff(tariff.departure, price, tariff.margin), "aco")["profit"]
                   for price in range(60, 661, 20)]
    assert all(first["net"] >= second["net"] and first["km"] >= second["km"]
               for first, second in zip(price_sweep, price_sweep[1:]))
    for scenario in SCENARIOS.values():
        scooters = sum(zone.ready + zone.depleted for zone in scenario.zones) + scenario.reserve
        assert 150 <= scooters <= 200 and 2 <= len(scenario.capacities) <= 5 and set(scenario.capacities) == {10}
        for objective, plan in compare_objectives(scenario, tariff, "aco").items():
            validate(plan, scenario, tariff)
            if objective == "coverage":
                assert plan["unmetAfter"] == 0
            if objective == "profit":
                assert plan["net"] >= 0
            if scenario.id == "night" and objective == "coverage":
                assert plan["collected"] > 0
    original = compare_objectives(morning, tariff, "aco")["coverage"]
    event_second = 360
    closure = next(
        candidate for road in range(len(EDGES))
        if (candidate := simulate_closure(morning, tariff, original, event_second, road))["changedVans"]
        and not candidate["unfinishedStops"]
        and candidate["plan"]["makespanMinutes"] > original["makespanMinutes"]
    )
    assert all(not future_uses_road(route, event_second, closure["blockedRoad"]) for route in closure["plan"]["routes"])
    assert road_network("morning").edge_seconds != road_network("night").edge_seconds
    validate(closure["plan"], morning, tariff)
    event_summary = {
        "road": closure["blockedRoad"], "nodes": EDGES[closure["blockedRoad"]],
        "eventSecond": event_second, "changedVans": closure["changedVans"],
        "beforeKm": original["km"], "afterKm": closure["plan"]["km"],
        "beforeMakespan": original["makespanMinutes"], "afterMakespan": closure["plan"]["makespanMinutes"],
        "unmet": closure["plan"]["unmetAfter"], "replanMs": closure["replanMs"], "routes": closure["plan"]["routes"],
    }
    return {"seeds": SEEDS, "results": rows, "exact": optimum, "tariffDemo": demo,
            "routeSheets": sheets, "closureDemo": event_summary}


def main():
    parser = argparse.ArgumentParser(description="Compare the local dispatch planners.")
    parser.add_argument("--json", action="store_true", help="Print machine-readable benchmark results.")
    args = parser.parse_args()
    results = run()
    if args.json:
        print(json.dumps(results, indent=2))
        return
    print(f"{'Scenario':10} {'Algorithm':14} {'Unmet (range)':15} {'Km':>8} {'Last van (min)':>15} {'Compute (ms)':>12}")
    for row in results["results"]:
        span = f"{row['unmet']} ({row['unmetRange'][0]}–{row['unmetRange'][1]})"
        print(f"{row['scenario']:10} {row['algorithm']:14} {span:15} {row['km']:8.3f} "
              f"{row['makespan']:15.1f} {row['medianMs']:12.1f}")
    print(f"Exact small case: {results['exact']}")
    print(f"Tariff demonstration: {results['tariffDemo']}")
    print(f"Closure demonstration: {dict((key, value) for key, value in results['closureDemo'].items() if key != 'routes')}")


if __name__ == "__main__":
    main()
