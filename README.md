# Kerbside

**A dispatch web application for urban scooter rebalancing.** Kerbside decides which van visits
which district and how many scooters it picks up or drops off, builds time-dependent routes on a
city road graph, re-plans in milliseconds when a road closes mid-shift, and shows when rebalancing
pays for itself at a given transport tariff.

Course prototype for the **Introduction to AI** hackathon (Innopolis University, Fall 2026),
topic *Smart rebalancing and routing of shared scooters*. Application version **3.1.1**.

Source: <https://github.com/alexxhall1/67-ai-b2b-saas-ok> ·
Live stand: <http://147.90.15.203:8088/>

![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.115-009688?logo=fastapi&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![Tests](https://img.shields.io/badge/tests-14%20passing-brightgreen)

---

## Contents

1. [Problem](#1-problem)
2. [What the prototype does](#2-what-the-prototype-does)
3. [Quick start](#3-quick-start)
4. [Using the dispatcher](#4-using-the-dispatcher)
5. [Custom scenarios (CSV)](#5-custom-scenarios-csv)
6. [Model and algorithms](#6-model-and-algorithms)
7. [Economics of rebalancing](#7-economics-of-rebalancing)
8. [Benchmarks](#8-benchmarks)
9. [HTTP API](#9-http-api)
10. [Defense demo script](#10-defense-demo-script)
11. [Project layout and architecture](#11-project-layout-and-architecture)
12. [Pros, cons and future work](#12-pros-cons-and-future-work)
13. [Brief coverage map](#13-brief-coverage-map)
14. [Testing](#14-testing)
15. [Credits](#15-credits)

---

## 1. Problem

On a working day, scooters drift across the city with the passenger flow:

| Time slot | Window | Dominant flow |
|---|---|---|
| Morning | 07:00–10:00 | Residential areas → transport hubs, universities |
| Daytime | 10:00–17:00 | → business clusters, malls, parks and pedestrian streets |
| Evening | 17:00–22:00 | Transit hubs → residential areas, nightlife streets |
| Night | 22:00–07:00 | Collection, charging and staging for the morning peak |

The operator moves scooters with vans. The modelled city holds **150–200 scooters** and **2–5 vans
with 10 seats each**, all vans starting empty. Scooter battery range (20–50 km) and the average
rental (10–12 min) from the brief are reflected in one simplification: **a ready scooter covers at
most one modelled trip within a time slot**. The city is a weighted graph whose edge weights are
travel times that **change with the time slot**, individual roads can be blocked by incidents, and
rebalancing must finish before the next slot begins.

Kerbside answers three questions: *how much to move*, *in which order and along which roads*, and
*what to do when a road disappears under a moving van*.

## 2. What the prototype does

**Required by the brief**

- **Allocation plan** — which van visits which districts and how many scooters it picks up or drops
  off, with imbalances resolved, total distance minimised and van capacity respected.
- **Route per van** — the visiting order plus the explicit path between stops on the city graph,
  using period-dependent travel times.
- **En-route re-planning** — close any road while the vans are moving and get an updated plan
  immediately, preserving everything already completed.

**Beyond the minimum**

- Two planners over one model: **Ant System** and **Greedy**, directly comparable.
- Three planning objectives: **Cover demand**, **Balanced**, **Maximize gain**.
- An **economic layer** (departure fee, per-km tariff, margin per trip) that can recommend leaving
  the vans at the depot.
- **Night mode**: depleted scooters are collected to the depot, a pre-charged reserve is staged.
- Editable stocks and demand, district exclusion, **CSV import** with a localized template.
- **Route sheet export** with the road path, drive time and on-board load for every stop.
- A **road closure simulator** with playback, pause and per-road closure time.
- Integration with the shared **`benchmarks_v2`** suite, validated by its official evaluator.
- Bilingual UI (EN / RU), light and dark themes, deep links such as `?lang=en&period=morning`.
- Fully offline after the image is built: the city map and the font are local assets.

## 3. Quick start

### With Docker (recommended)

**Requirements:** Docker with Compose v2.

```bash
docker compose up --build -d --wait
```

Open **http://127.0.0.1:8765**. The port is published on the loopback interface only; `--wait`
relies on a container healthcheck that polls `GET /health`. The first build downloads the base
image and packages; afterwards the application runs offline.

Use another free port:

```powershell
# PowerShell
$env:DISPATCH_PORT = '8766'
docker compose up --build -d --wait
```

```bash
# Bash / Zsh
export DISPATCH_PORT=8766
docker compose up --build -d --wait
```

Run the local benchmark inside the container:

```bash
docker compose exec -T dispatch python benchmark.py
docker compose exec -T dispatch python benchmark.py --json
```

Stop the stack:

```bash
docker compose down
```

### Without Docker

Python 3.12 is enough:

```bash
pip install -r requirements.txt
python -m uvicorn dispatch.web:app --host 127.0.0.1 --port 8765
```

### Public stand

A deployed instance is available at **http://147.90.15.203:8088/** (plain HTTP, no authentication).
Data entered there is processed in memory and is not persisted server-side.

### Tests

The unit tests run on the host; the Docker image intentionally ships without the `tests/` folder:

```bash
python -m unittest discover -s tests -v
```

14 tests, about two seconds, standard library only. See [Testing](#14-testing).

## 4. Using the dispatcher

1. **Pick the language (EN / RU) and the demand window.** Both can be passed in the URL:
   `?lang=en&period=morning`.
2. **Edit districts.** Adjust stocks and demand by hand, clear the *Use* checkbox to exclude a
   district, or press *Import CSV* (a *CSV template* is available in the interface language).
   *Use sample data* restores the window's demo data after confirmation; *Save and calculate*
   applies the edits and recalculates.
3. **Plan settings.** Choose the *Planner* (**Ant System** or **Greedy**) and the *Planning
   objective* (**Cover demand**, **Balanced**, **Maximize gain**). In *Transport costs* set the
   *Departure fee* (₽ / van), *Distance tariff* (₽ / km) and *Margin per trip* (₽ / trip);
   *Reset tariffs* returns the defaults (500 / 60 / 110).
4. **Fleet and shift.** Set the number of vans (1–5), the *Route limit, min* (10–180) and per-van
   capacity (1–120). The task scenarios use 2–5 vans of 10 seats; *Reset fleet* restores them.
5. **Calculate plan.** The *Plan results* block shows *Unmet demand* (with the before-dispatch
   value), *Distance*, *Completion time*, *Departures* and *Expected gain* as
   “margin − transport”. *Compare objectives* places the three objectives and the *No dispatch*
   option side by side. *Vehicle itineraries* list every stop (*Pick up*, *Deliver*, *Load at
   depot*, *Collect for charging*, *Return to depot*) with the load on board; the map highlights
   all routes or a single van. *Export routes* downloads the route sheet.
6. **Road closure simulator.** Press *Play routes*, pause at the desired *Elapsed since departure*
   (or set *Closure time from departure* in minutes and seconds, or tick *Use playback time*),
   pick a *Road to close* from the list with its current travel time, and press *Close road and
   replan*. The summary reports rerouted vans, unserved stops and the finish-time change;
   *Remove closure* and *Reset simulation* return to the original plan.

Applied settings and imported district data are stored **in the browser, per time window**;
tariffs are shared across windows. The *Method & benchmark* page explains the model and shows the
stored benchmark table; the *Benchmark v2* page solves cases of the shared suite in the browser.

## 5. Custom scenarios (CSV)

```csv
district,ready,demand,depleted
North Gardens,45,0,0
Central Station,0,18,3
```

- Required columns: `district`, `ready`, `demand`; optional: `depleted`. Russian headers are
  accepted: `район`, `готовые`, `спрос`, `разряженные`. Headers are matched case-insensitively.
- Encoding UTF-8 (a BOM is tolerated). Delimiter: a comma, or a semicolon if the first line
  contains semicolons and no commas. The downloaded template uses `,` for EN and `;` for RU.
- File size up to **16 KiB**; counts are whole numbers from 0 to 99 999.
- District names must come from the template (EN or RU). Unknown names, duplicate districts,
  wrong column counts and malformed rows are rejected with a localized message and a line number.
- Districts without a row are **excluded** from the calculation and greyed out on the map; the
  remaining rows are used as-is, missing districts are not filled in.
- Depleted scooters are collected to the depot in night mode.

## 6. Model and algorithms

### 6.1 City graph and traffic

The city has **15 nodes** — 11 districts with stocks, the service depot and 3 junctions without
stocks — connected by **24 two-way roads**. Road length is the planar distance between nodes
scaled by 7 m per unit. Travel time per period is

```text
seconds = floor((meters × 3 × factor + 2499) / 2500)
```

where `factor = 100` corresponds to 30 km/h free flow. Period baselines are ×1.15 (morning),
×1.08 (daytime), ×1.20 (evening) and ×0.86 (night), with per-road overrides up to ×1.70
(Central Station – Market Square in the morning). All-pairs shortest paths are computed with
**Dijkstra** comparing `(time, distance)` lexicographically and cached per period and per set of
closed roads.

### 6.2 Feasible actions and service times

A van may **pick up** scooters where stock exceeds demand, **deliver** where demand remains,
**collect** depleted scooters (night only), **load** from the depot reserve (first stop only) and
**return** to the depot. Operation volumes are the largest feasible at each step: free seats,
available surplus / deficit / depleted stock and the remaining city-wide deficit. Serving a stop
costs **90 s plus 12 s per scooter** handled; unloading at the depot costs **90 s plus 10 s per
scooter**. Every candidate action is rejected unless the van can still return to the depot within
the shift limit, unloading included. An idle fleet is always a feasible plan.

### 6.3 Greedy (course Week 5)

At each step the greedy planner takes the action with the highest **appeal** — heuristic value per
minute of van time. For pickups and depot loading the value is the best reachable delivery
(covered demand divided by its reach time), discounted by 0.88 because the delivery still lies
ahead; for deliveries it is the delivered amount; collecting depleted scooters is valued only
under the coverage objective, which is also the only objective for which greedy collects at all.

### 6.4 Ant System (course Week 11, Tutorial 10)

The local planner runs **two search series of 18 ants × 16 generations**: one tuned for coverage,
one using the base economic parameters. An ant picks a feasible action probabilistically with
weight `pheromone(link) × (0.07 + appeal)^1.6`, where a link is *(from node, to node, action
kind)*. Each generation the pheromone evaporates by ×0.76 (floor 0.15) and the **four best
solutions** reinforce their links by `1.4 / (rank + 1)`, capped at 8.0.

### 6.5 Candidate pool and objectives

Both series archive every visited state keyed by *(covered demand, departures, collected
scooters)*, keeping the shortest and earliest finish per key; the idle fleet is always archived.
The three objectives then **select from this single pool**, so a tariff change re-ranks identical
candidates and never re-rolls the stochastic search:

| Objective | Ranking (lexicographic) |
|---|---|
| Cover demand | covered demand ↓, collected ↓, distance ↑, makespan ↑ |
| Balanced | non-negative gain first, then covered demand ↓, gain ↓, collected ↓, distance ↑, makespan ↑ |
| Maximize gain | expected gain ↓, departures ↑, covered demand ↓, distance ↑, collected ↓ |

(↓ = maximise, ↑ = minimise.) Ties on gain prefer fewer departures, which makes “no dispatch” a
legitimate outcome.

### 6.6 En-route road closure

Completed stops are preserved. A van standing at a stop finishes the operation; a van in motion
advances to the next intersection along its current road (a *waypoint* record). The remaining
tasks are rescheduled on the graph without the closed road: the planner tries the original order
plus **all pairwise swaps** of the remaining stops, first requiring strict feasibility (capacity,
non-negative load, return within the limit), otherwise allowing skipped stops and counting them.
The best candidate delivers the most, skips the fewest, drives the least and finishes earliest.
If several closures isolate a van from the depot, it stops and waits (*Wait for a passable road*)
and is reported as stranded. Re-planning a van takes about **1.7 ms** (see
[Benchmarks](#8-benchmarks)).

### 6.7 Shared benchmark mode

For `benchmarks_v2` the model switches to the suite's rules: directed roads with per-period travel
minutes taken from the input, per-van start nodes, a deadline, instantaneous loading, and a
closure schedule known in advance. Dijkstra respects edge availability at the moment of entry.
Greedy picks the delivery that finishes earliest (ties by km per scooter); Ant System keeps two
deterministic seed solutions and then explores with **4 ants × 3 generations**, pheromone on
*(van node, source station, destination station)*, evaporation ×0.76 and top-two reinforcement.
Plans are ranked by remaining deficit, then distance, then last-van finish time.

## 7. Economics of rebalancing

```text
covered demand (district) = min(ready scooters, period demand)
extra trips               = covered demand with the plan − covered demand without vans
transport costs           = departure fee × departures + per-km tariff × distance
expected gain             = extra trips × margin per trip − transport costs
```

Defaults: **500 ₽ per departure, 60 ₽/km, 110 ₽ margin per trip**; all three are editable on
screen and belong to the model scenario. **Balanced** selects, among plans with expected gain
≥ 0 ₽, the one covering the most demand; if a closure makes the detour unprofitable, the interface
reports the expected loss.

The objectives genuinely disagree. Morning, Ant System, 200 ₽/km:

| Objective | Unmet demand | Expected gain |
|---|---:|---:|
| Cover demand | 0 | −1,274.60 ₽ |
| Balanced | 9 | +183.00 ₽ |
| Maximize gain | 28 | +749.00 ₽ |

## 8. Benchmarks

### 8.1 Local benchmark

`benchmark.py` compares the planners on three reproducible scenarios with identical constraints:
one greedy run and five fixed seeds (**11, 23, 42, 59, 71**) for Ant System. *Medium* is the
morning scenario, *Hard* the evening one, *Easy* a small instance (5 districts, 2 vans, 46 min,
including a self-sufficient district with 120 ready / 120 demanded). Reported values are medians
over the seeds; compute time is measured **without a warm candidate cache** and is
machine-dependent. Default tariff, Cover demand:

| Scenario | Planner | Unmet | Distance, km | Last van, min | Compute, ms |
|---|---|---:|---:|---:|---:|
| Easy | Greedy | 0 | 7.445 | 28.8 | 0.9 |
| Easy | Ant System | 0 | 7.445 | 28.8 | 160.7 |
| Medium | Greedy | 0 | 40.063 | 77.7 | 3.8 |
| Medium | Ant System | 0 | **33.273** | **74.8** | 1,337.8 |
| Hard | Greedy | 0 | 58.677 | 92.9 | 4.2 |
| Hard | Ant System | 0 | **41.033** | **91.4** | 1,446.4 |

On *Easy* an **exhaustive search** over action sequences (1,372 states) confirms the optimum of
7.445 km / 28.8 min, and **both heuristics reach it**. The script additionally asserts, for every
plan: capacity and shift limits, depot return, non-negative stocks, demand balance, cost and gain
arithmetic, night collection of depleted scooters, a monotone price sweep from 60 to 660 ₽/km, and
the tariff demonstration in which the profit plan keeps **2, 1 and 0 departures** at 60, 200 and
500 ₽/km.

**Closure demonstration.** With the morning plan running, road *Service depot — Central Station*
is closed at second 360 (06:00 from departure). One van is rerouted, all completed operations are
preserved, unmet demand stays 0, distance grows 33.273 → 34.361 km and the finish time 75.3 →
76.5 min; the re-plan itself takes **1.7 ms**. Route sheets in `benchmark-results.json` (and in
`--json` output) are the seed-42 plans, while the table above shows medians.

Scenario fleet and volumes:

| Window | Vans | Shift limit | Scooters | Initial deficit |
|---|---:|---:|---:|---:|
| Morning | 5 | 82 min | 176 | 58 |
| Daytime | 4 | 82 min | 184 | 64 |
| Evening | 5 | 94 min | 186 | 77 |
| Night | 5 | 88 min | 194 (138 ready + 47 depleted + 9 depot reserve) | 43 |

### 8.2 Shared suite `benchmarks_v2`

`benchmarks_v2` is the common suite produced by the benchmark team for all participants; Kerbside
integrates it unmodified, in the UI (*Benchmark v2* page), over HTTP and from the command line.

**Input contract.** Version 2 weighted graph, weekday period; deadline within the window length
(morning 180, daytime 420, evening 300, night 540 min); at most 128 nodes, 1,024 edges and 128
stations; 2–5 trucks, each with capacity 10 and empty initial load; station stocks and targets
0–200 with totals between 150 and 200 and equal sums; at most 16 closure events, each before the
deadline; positive travel minutes for all four periods.

**Integrity.** The archive manifest and every case file are verified by SHA-256 before use, and
the official evaluator inside the archive is executed **only if its SHA-256 matches the reviewed
release** (`20aafab6…2e09`, pinned in `dispatch/benchmarks_v2.py`).

**Full run on any machine** (Python 3.10+, no third-party packages, no Docker):

```bash
python -m dispatch.benchmarks_v2 ./benchmarks_v2.zip --algorithm both --evaluate --output ./kerbside-bench-run
```

The command solves all 1,000 cases with both algorithms at `seed=42`, validates every solution
with the archive's evaluator and writes the solutions plus `results.csv` (completeness, deficit,
km, makespan, vehicle-minutes) into a **new** directory; incomplete or rejected solutions stay in
the report and the exit code becomes 2. Progress is printed every 100 cases. With Docker only:

```bash
docker run --rm --mount "type=bind,source=${PWD},target=/work" -w /work python:3.12-slim-bookworm python -m dispatch.benchmarks_v2 ./benchmarks_v2.zip --algorithm both --evaluate --output ./kerbside-bench-run
```

**Single case and the official evaluator:**

```bash
python -m dispatch.benchmarks_v2 ./benchmarks_v2/cases/easy_daytime_s11.json --output ./easy.aco.json
python ./benchmarks_v2/benchmark.py evaluate ./benchmarks_v2/cases/easy_daytime_s11.json ./easy.aco.json
```

**Results.** The evaluator accepted **2,000 Kerbside runs** (1,000 cases × 2 algorithms) with
explicitly declared edge paths; both methods reached `complete` on all 1,000 scenarios, including
the 9 control cases. Mean metrics per difficulty at `seed=42`:

| Group | Greedy, km | Ant System, km | Greedy, min | Ant System, min |
|---|---:|---:|---:|---:|
| Easy | 18.38 | **13.46** | 24.98 | **21.99** |
| Medium | 71.53 | **54.13** | 61.06 | **60.85** |
| Hard | 216.51 | **147.06** | **112.20** | 122.39 |

Ant System cuts total distance by **24–32 %** in every group; on hard cases this costs about 9 %
of makespan — the trade-off between the two final metrics. In this suite closures are known in
advance; re-planning after an *unexpected* closure is demonstrated by the simulator
(section 6.6).

**Route sheets.** Expanding a van under the final metrics shows, per stop: the road ids of the
leg, leg minutes, minutes from the shift start and the load after the operation. The van that
finishes last is marked; on a simultaneous finish all vans finishing at that moment are marked.

## 9. HTTP API

Interactive docs are disabled by design (`docs_url=None`); the contract is the table below.

| Method | Path | Purpose |
|---|---|---|
| GET | `/` , `/benchmarks-v2` | Application UI |
| GET | `/health` | Liveness probe used by the compose healthcheck |
| GET | `/api/scenarios` | Graph, per-period road times, scenarios, default tariff |
| GET | `/api/benchmark` | Stored local benchmark results (`benchmark-results.json`) |
| GET | `/api/inventory/template?scenario=&language=` | CSV template (UTF-8 with BOM) |
| POST | `/api/plan` | Plans for all three objectives at the given tariff |
| POST | `/api/simulation/closure` | Baseline plan plus closure re-plan |
| POST | `/api/benchmarks-v2/solve?algorithm=&seed=&include_route_sheets=` | `benchmarks_v2` solution, preliminary metrics and optional route sheets |

Request limits: departure fee 0–100 000; per-km tariff and margin 0–10 000; seed 0–2 147 483 647;
fleet 1–5 vans of capacity 1–120; shift 10–180 min; CSV up to 16 KiB; case JSON up to 256 KiB
(HTTP 413 above that); closure moment 0–10 800 s and strictly before the last van returns; closed
road index 0–23. Invalid input returns HTTP 422 with a localized message.

## 10. Defense demo script

About ten minutes, in judging order:

1. **Morning → Ant System → Cover demand.** Show *Before* / *After plan* on the map, then open one
   van's itinerary: where it picks scooters up, where it delivers them, the load on board.
2. **Road closure simulator.** Advance to 06:00, choose *Service depot — Central Station*, press
   *Close road and replan*. Point out the preserved operations and the change in distance and
   finish time; *Reset simulation* to return.
3. **Planner → Greedy.** Compare distance and completion time against Ant System, switch back,
   open the *Method & benchmark* table.
4. **Maximize gain.** In *Transport costs* set 60, 200 and 500 ₽/km, pressing *Calculate plan*
   each time: the profit plan keeps two, one and zero departures.
5. **Reset tariffs → Night → Cover demand.** Show delivery of ready scooters and the return of
   depleted ones to the depot; use *Edit districts* for a custom input and *Export routes* for
   the route sheet.

## 11. Project layout and architecture

```text
.
├── compose.yaml              # single-container stack, loopback-only port, /health healthcheck
├── Dockerfile                # python:3.12-slim-bookworm, non-root user 65534
├── requirements.txt          # FastAPI + Uvicorn only
├── benchmark.py              # local benchmark: heuristics, exact check, tariff & closure demos
├── benchmark-results.json    # stored local benchmark output served by /api/benchmark
├── dispatch/
│   ├── web.py                # HTTP layer, JSON API, request validation
│   ├── planner.py            # model, objectives, Greedy, Ant System, candidate pool
│   ├── scenarios.py          # city graph, period-dependent weights, demo scenarios
│   ├── simulation.py         # en-route closure and re-planning
│   ├── inventory.py          # CSV template, parsing and validation
│   ├── route_sheets.py       # per-leg route sheets for benchmarks_v2 solutions
│   ├── benchmarks_v2.py      # shared suite runner, integrity checks, evaluator bridge
│   └── static/               # index.html, app.js, map.js, simulator.js, i18n.js, styles, font
└── tests/                    # 14 unit tests (host only, not shipped in the image)
```

Kerbside is a **modular monolith in one container**: `web.py` owns HTTP, `planner.py` owns
allocation and route search, `scenarios.py` owns the time-dependent graph, `simulation.py` owns
closures, `inventory.py` owns CSV. The front end is dependency-free JavaScript split into screen
state, map, simulator and translations. The container runs as a non-root user and publishes its
port on loopback only; after the build no network access is required.

## 12. Pros, cons and future work

**Pros**

- One model, two interchangeable planners, three objectives; tariff changes re-score the *same*
  candidate pool, so comparisons are honest and reproducible (fixed seeds, identical constraints).
- The small scenario's optimum is **proven by exhaustive search**, and both heuristics reach it.
- Re-planning preserves completed work, needs ~1.7 ms per affected van and degrades gracefully
  (skipped stops are counted, isolated vans wait instead of “disappearing”).
- The economic layer can justify *not* dispatching — rare in rebalancing prototypes — and its
  monotonicity over prices is asserted.
- Reproducibility by construction: manifest and case SHA-256 checks, a hash-pinned evaluator,
  2,000 accepted runs on the shared suite.
- Single offline container, non-root user, healthcheck, 14 unit tests.

**Cons and limitations**

- The four time windows are independent; a ready scooter covers at most one modelled trip per
  window. Real data would require trip history, rental probability and within-window turnover.
- The candidate pool is built at the **reference tariff** (500 / 60 / 110). Changing prices
  re-ranks existing plans but does not re-run the search, so an optimum for an extreme tariff is
  not guaranteed.
- Operation volumes are maximal per step and the planner chooses among explored routes, so no
  global optimum is guaranteed on large scenarios; occasionally a pickup splits into several
  consecutive one-scooter stops at the same district (visible in the Medium route sheet, van 2,
  South Park).
- Night mode models collection and staging but not charging duration or the depot queue.
- In `benchmarks_v2` the closure schedule is known in advance; unexpected closures exist only in
  the simulator.
- Ant System costs ~1.3–1.4 s per plan against ~4 ms for greedy (local scenarios, median of five
  seeds).

**Future work**

1. Calibrate demand and costs on real operator data.
2. Test scenarios with forecast error and measure plan robustness.
3. Chain the windows by carrying leftover stock over, turning four problems into one day.
4. Model charging duration and the depot queue at night.
5. Merge split same-district pickups into single stops for cleaner route sheets.

## 13. Brief coverage map

| Brief requirement | Where to look |
|---|---|
| Van → district allocation with pickup / drop-off amounts | *Calculate plan*, allocation in benchmark JSON |
| All imbalances resolved | Cover demand; `unmetAfter = 0` in every local scenario |
| Total distance minimised | Objective tie-breaks; km columns in section 8 |
| Van capacity not exceeded | Feasibility filter in `planner.py`; asserted in `benchmark.py` |
| Optimal visiting order + paths with traffic | Dijkstra over the period-weighted graph; itineraries |
| Prompt re-planning on a blocked road | Simulator; section 6.6; 1.7 ms re-plan |
| Allocation plan / route sheet / makespan / distance | UI, CSV export, `results.csv` |
| Simulation of work demonstrated | Playback with pause and closure time control |
| Course algorithms used | Greedy (Week 5), Ant System (Week 11, Tutorial 10) |
| Benchmark used for demonstration | Sections 8.1 and 8.2, `benchmark-results.json` |

## 14. Testing

```bash
python -m unittest discover -s tests -v
```

14 tests, ~2 s. Coverage by group:

- **InventoryTests** — EN/RU template round-trip; duplicate districts across languages rejected;
  a CSV subset is used without filling missing districts.
- **PlanTests** — Balanced accepts break-even plans and can keep vans idle; Balanced trades some
  coverage for a non-negative gain; custom fleets respect limits and leave non-negative stock;
  the public tariff demo yields 2 / 1 / 0 departures; a road incident preserves completed stops
  and routes around the closure; traffic changes travel times and closed roads are removed.
- **BenchmarkRoutingTests** — an archive whose evaluator fails the SHA-256 check is rejected
  before execution; a closure at leg entry forces a detour but still allows finishing the leg;
  solutions export empty legs and preserve idle trucks.
- **RouteSheetTests** — explicit legs, loads and simultaneous finishes; no “last finisher” mark
  when all trucks are idle.

## 15. Credits

Course material: **Week 5** (greedy methods), **Week 11 and Tutorial 10** (Ant System). The
`benchmarks_v2` suite is the shared benchmark produced by the benchmark team of the hackathon and
is used unmodified. Team responsibilities are listed in the defense presentation, as required by
the hackathon brief; speaker notes are attached to it.

The bundled **Golos Text** font is distributed under the SIL Open Font License; the license text
ships next to the font in `dispatch/static/Golos-OFL.txt`.

Codex was used for prototype implementation, scenario verification and preparation of the
materials; the carrier-fee accounting idea came from the human author of the project.
