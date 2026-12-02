from dataclasses import replace
import json
from pathlib import Path
from typing import Annotated, Literal

from fastapi import FastAPI, HTTPException, Query, Request as HTTPRequest
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .benchmarks_v2 import MAX_CASE_BYTES, solve
from .inventory import MAX_CSV_SIZE, csv_template, custom_scenario
from .planner import Tariff, compare_objectives
from .route_sheets import build_route_sheets
from .scenarios import EDGES, EDGE_METERS, POINT_NAMES_RU, POINTS, SCENARIOS, road_network
from .simulation import simulate_closure

STATIC = Path(__file__).resolve().parent / "static"
app = FastAPI(title="Kerbside", version="3.1.1", redoc_url=None, docs_url=None)
app.mount("/static", StaticFiles(directory=STATIC), name="static")
ScenarioId = Literal["morning", "daytime", "evening", "night"]
Language = Literal["en", "ru"]
Algorithm = Literal["aco", "greedy"]
Capacity = Annotated[int, Field(ge=1, le=120)]


class Request(BaseModel):
    scenario: ScenarioId = "morning"
    algorithm: Algorithm = "aco"
    departure: int = Field(500, ge=0, le=100_000)
    perKm: int = Field(60, ge=0, le=10_000)
    margin: int = Field(110, ge=0, le=10_000)
    seed: int = Field(42, ge=0, le=2_147_483_647)
    inventoryCsv: str | None = Field(default=None, max_length=MAX_CSV_SIZE)
    language: Language = "en"
    fleet: list[Capacity] | None = Field(default=None, min_length=1, max_length=5)
    shiftMinutes: int | None = Field(default=None, ge=10, le=180)


class SimulationRequest(Request):
    objective: Literal["coverage", "balanced", "profit"] = "coverage"
    eventSecond: int = Field(ge=0, le=180 * 60)
    blockedRoad: int = Field(ge=0, lt=len(EDGES))


@app.get("/", include_in_schema=False)
def home():
    return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/api/benchmark")
def benchmark_data():
    return FileResponse(STATIC.parents[1] / "benchmark-results.json", media_type="application/json")


@app.get("/benchmarks-v2", include_in_schema=False)
def external_benchmark():
    return home()


@app.post("/api/benchmarks-v2/solve")
async def solve_external_benchmark(
    request: HTTPRequest,
    algorithm: Algorithm = "aco",
    seed: Annotated[int, Query(ge=0, le=2_147_483_647)] = 42,
    include_route_sheets: bool = False,
):
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_CASE_BYTES:
            raise HTTPException(status_code=413, detail="Case exceeds 256 KiB")
        body.extend(chunk)
    try:
        case = json.loads(body)
        result = await run_in_threadpool(solve, case, algorithm, seed)
        if include_route_sheets:
            result["routeSheets"] = build_route_sheets(case, result["solution"])
        return result
    except (ValueError, RecursionError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.get("/api/scenarios")
def get_scenarios():
    tariff = Tariff()
    return {
        "points": [{**point.__dict__, "nameRu": POINT_NAMES_RU[index]} for index, point in enumerate(POINTS)],
        "edges": EDGES,
        "roads": [{"id": index, "meters": EDGE_METERS[tuple(sorted(edge))],
                   "seconds": {period: road_network(period).edge_seconds[index] for period in SCENARIOS}}
                  for index, edge in enumerate(EDGES)],
        "scenarios": [
            {"id": item.id, "name": item.name, "window": item.window, "description": item.description,
             "minutes": item.minutes, "fleet": item.capacities, "hasCharging": bool(item.reserve),
             "zones": [zone.__dict__ for zone in item.zones]}
            for item in SCENARIOS.values()
        ],
        "tariff": {"departure": tariff.departure, "perKm": tariff.per_km, "margin": tariff.margin},
    }


def plan_parameters(request: Request):
    scenario = SCENARIOS[request.scenario]
    if request.inventoryCsv is not None:
        try:
            scenario = custom_scenario(scenario, request.inventoryCsv, request.language)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
    scenario = replace(
        scenario,
        capacities=tuple(request.fleet) if request.fleet is not None else scenario.capacities,
        minutes=request.shiftMinutes if request.shiftMinutes is not None else scenario.minutes,
    )
    return scenario, Tariff(request.departure, request.perKm, request.margin)


@app.post("/api/plan")
def plan(request: Request):
    scenario, tariff = plan_parameters(request)
    return compare_objectives(scenario, tariff, request.algorithm, request.seed)


@app.post("/api/simulation/closure")
def simulate(request: SimulationRequest):
    scenario, tariff = plan_parameters(request)
    baseline = compare_objectives(scenario, tariff, request.algorithm, request.seed)[request.objective]
    if request.eventSecond >= max((route["seconds"] for route in baseline["routes"]), default=0):
        message = "Choose a point before the last van returns."
        if request.language == "ru":
            message = "Выберите момент до возвращения последнего фургона."
        raise HTTPException(status_code=422, detail=message)
    return simulate_closure(scenario, tariff, baseline, request.eventSecond, request.blockedRoad)


@app.get("/api/inventory/template")
def inventory_template(scenario: ScenarioId = "morning", language: Language = "en"):
    return Response(csv_template(SCENARIOS[scenario], language), media_type="text/csv", headers={
        "Content-Disposition": f'attachment; filename="kerbside-{scenario}.csv"',
    })
