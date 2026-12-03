"use strict";

const byId = (id) => document.getElementById(id);
const form = byId("settings");
const editor = byId("district-dialog");
const map = new DispatchMap(byId("city-map"), byId("vehicle-numbers"));
const planningObjectives = ["coverage", "balanced", "profit"];
const windows = ["morning", "daytime", "evening", "night"];
const storageKey = "kerbside-v3";
const tariffFields = ["departure", "perKm", "margin"];
const districtFields = ["ready", "demand", "depleted"];

function readPreferences() {
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored) return JSON.parse(stored) || {};
    const legacy = JSON.parse(localStorage.getItem("kerbside-v2")) || {};
    // The assignment changed the default fleet. Retain district data and preferences.
    const {fleets, ...preferences} = legacy;
    return preferences;
  } catch {
    return {};
  }
}

const saved = readPreferences();
const query = new URLSearchParams(location.search);
const urlLocale = query.get("lang");
const urlWindow = query.get("period");
const state = {
  theme: saved.theme === "dark" ? "dark" : "light",
  locale: ["en", "ru"].includes(urlLocale) ? urlLocale
    : ["en", "ru"].includes(saved.locale) ? saved.locale : (navigator.language.startsWith("ru") ? "ru" : "en"),
  scenarioId: windows.includes(urlWindow) ? urlWindow : windows.includes(saved.scenarioId) ? saved.scenarioId : "morning",
  algorithm: saved.algorithm === "greedy" ? "greedy" : "aco",
  objective: planningObjectives.includes(saved.objective) ? saved.objective : "coverage",
  tariff: saved.tariff || {},
  fleets: saved.fleets || {},
  inventories: saved.inventories || {},
};
let data, scenario, plans, benchmark, request, selectedVan, formats, appliedInput;
let revision = 0;
let appliedRevision = 0;
let fleetEdited = false;
let fileRevision = 0;
let planStatus, uploadStatus;

const t = (key, values) => translate(state.locale, key, values);
const num = (value, digit = 0) => formats[digit].format(value);
const money = (value) => num(value) + " ₽";
const km = (value) => num(value, 1) + " " + t("kmUnit");
const mins = (value) => num(value, 1) + " " + t("minUnit");
const currentObjective = () => form.elements.objective.value;
const activePlan = () => simulator.plan || plans?.[currentObjective()];
const shownBefore = () => document.querySelector('input[name="map"]:checked').value === "before";
const currentInventory = () => state.inventories[scenario.id];
const simulator = new IncidentSimulator({
  translate: t, district: districtName, formatMinutes: mins, paint: draw,
  changed: () => {
    if (simulator.incident?.changedVans.length) selectedVan = simulator.incident.changedVans[0];
    render();
  },
});

function remember() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // The planner still works when the browser blocks or exhausts local storage.
  }
}

function renderThemeButton() {
  const button = byId("theme-toggle");
  const next = state.theme === "light" ? "dark" : "light";
  const label = t(next + "Theme");
  button.title = label;
  button.setAttribute("aria-label", label);
  byId("theme-action").textContent = t(next + "ThemeShort");
}

function applyTheme() {
  const light = state.theme === "light";
  document.documentElement.dataset.theme = state.theme;
  renderThemeButton();
  document.querySelector('meta[name="theme-color"]').content = light ? "#f4f3ef" : "#171719";
  map.readPalette();
}

function updateURL() {
  const url = new URL(location.href);
  url.searchParams.set("lang", state.locale);
  url.searchParams.set("period", state.scenarioId);
  if (url.href !== location.href) history.replaceState(null, "", url);
}

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function districtName(id) {
  const point = data.points[id];
  return state.locale === "ru" ? point.nameRu : point.name;
}

function translatePage() {
  document.documentElement.lang = state.locale;
  updatePageTitle();
  formats = [0, 1, 2, 3].map((digits) => new Intl.NumberFormat(state.locale, {maximumFractionDigits: digits}));
  for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll("[data-i18n-label]")) node.setAttribute("aria-label", t(node.dataset.i18nLabel));
  for (const button of document.querySelectorAll("[data-lang]")) button.setAttribute("aria-pressed", button.dataset.lang === state.locale);
  renderStatus("status", planStatus);
  renderStatus("upload-status", uploadStatus);
  renderRunLabel();
  renderThemeButton();
  document.dispatchEvent(new Event("kerbside:locale"));
  if (!scenario) return;
  for (const button of byId("scenarios").children) button.firstElementChild.textContent = t(button.dataset.scenario);
  updateScenarioLabels();
  updateCapacityLabels();
  render();
  renderBenchmark();
}

function setStatus(key, values = {}, tone = "") {
  planStatus = {key, values, tone};
  renderStatus("status", planStatus);
}

function setUpload(key = "", values = {}, tone = "", raw = null) {
  uploadStatus = {key, values, tone, raw};
  renderStatus("upload-status", uploadStatus);
}

function renderStatus(id, status) {
  const node = byId(id);
  node.textContent = status?.raw ?? (status?.key ? t(status.key, status.values) : "");
  node.dataset.state = status?.tone || "";
}

function renderRunLabel() {
  byId("run-label").textContent = t(request ? "calculating" : "calculate");
  byId("run").setAttribute("aria-busy", Boolean(request));
}

function applyTariff(values) {
  for (const field of tariffFields) form.elements[field].value = values[field] ?? data.tariff[field];
  updateSettingSummary();
}

function capacityInputs() {
  return [...byId("capacity-fields").querySelectorAll("input")];
}

function updateCapacityLabels() {
  for (const label of byId("capacity-fields").children) {
    label.firstElementChild.textContent = t("vanCapacity", {n: label.dataset.van});
  }
}

function applyFleet(capacities, minutes) {
  form.elements.vanCount.value = capacities.length;
  form.elements.shiftMinutes.value = minutes;
  buildCapacities(capacities);
}

function buildCapacities(capacities) {
  const fields = capacities.map((capacity, index) => {
    const label = element("label", undefined, "field");
    label.dataset.van = index + 1;
    const field = numberInput(capacity, 1, 120, "capacity-" + (index + 1));
    label.append(element("span"), field);
    return label;
  });
  byId("capacity-fields").replaceChildren(...fields);
  updateCapacityLabels();
  updateSettingSummary();
}

function numberInput(value, min, max, name) {
  const field = element("input");
  Object.assign(field, {type: "number", name, inputMode: "numeric", autocomplete: "off", min, max, step: 1, required: true, value});
  return field;
}

function settings() {
  return {
    tariff: Object.fromEntries(tariffFields.map((key) => [key, form.elements[key].valueAsNumber])),
    fleet: capacityInputs().map((field) => field.valueAsNumber),
    minutes: form.elements.shiftMinutes.valueAsNumber,
    algorithm: form.elements.algorithm.value,
  };
}

function updateSettingSummary() {
  if (!scenario) return;
  const rate = form.elements.perKm.valueAsNumber;
  const count = form.elements.vanCount.value;
  const minutes = form.elements.shiftMinutes.value;
  byId("tariff-summary").textContent = Number.isFinite(rate) ? num(rate) + " " + t("perKm") : "";
  byId("fleet-summary").textContent = count + " / " + minutes + " " + t("minUnit");
  byId("fleet").textContent = t("fleetCaption", {n: count, m: minutes || "—"});
}

function updateScenarioLabels() {
  byId("scenario-description").textContent = t(scenario.id + "Note");
  byId("editor-period").textContent = t(scenario.id) + " · " + scenario.window;
  byId("inventory-template").href = "/api/inventory/template?scenario=" + scenario.id + "&language=" + state.locale;
  updateSettingSummary();
  renderInventorySource();
}

function renderInventorySource() {
  const source = byId("inventory-source");
  const inventory = currentInventory();
  source.textContent = inventory?.origin === "edited" ? t("edited")
    : inventory ? t("fileSource", {name: inventory.name}) : t("sample");
  byId("restore-inventory").disabled = !inventory || Boolean(request);
}

function selectScenario(id) {
  scenario = data.scenarios.find((item) => item.id === id);
  state.scenarioId = id;
  fleetEdited = false;
  updateURL();
  selectedVan = undefined;
  fileRevision++;
  byId("inventory-file").value = "";
  setUpload();
  for (const button of byId("scenarios").children) button.setAttribute("aria-pressed", button.dataset.scenario === id);
  const stored = state.fleets[id];
  applyFleet(stored?.capacities || scenario.fleet, stored?.minutes || scenario.minutes);
  updateScenarioLabels();
}

function validateNumber(field) {
  field.setCustomValidity("");
  if (field.validity.valid) {
    field.removeAttribute("aria-invalid");
    return true;
  }
  field.setAttribute("aria-invalid", "true");
  field.setCustomValidity(t("valueRange", {min: num(Number(field.min)), max: num(Number(field.max))}));
  return false;
}

function validateSettings() {
  for (const field of [...form.querySelectorAll('input[type="number"]')]) {
    if (validateNumber(field)) continue;
    field.closest("details").open = true;
    if (editor.open) setUpload("fixSettings", {}, "error");
    else field.reportValidity();
    return false;
  }
  return true;
}

function lockPending(locked) {
  for (const id of ["run", "edit-inventory", "inventory-file", "save-inventory", "close-editor", "cancel-editor"]) byId(id).disabled = locked;
  form.elements.algorithm.disabled = locked;
  byId("export-plan").disabled = locked || !activePlan()?.routes.length;
  if (scenario) renderInventorySource();
  renderRunLabel();
}

async function calculate(inventoryOverride) {
  if (!scenario || !validateSettings()) return false;
  const replacing = inventoryOverride !== undefined;
  const id = scenario.id;
  const inventory = replacing ? inventoryOverride : currentInventory();
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const inputs = settings();
  const startedRevision = revision;
  const payloadInput = {
    scenario: id, language: state.locale, algorithm: inputs.algorithm,
    ...inputs.tariff, fleet: inputs.fleet, shiftMinutes: inputs.minutes, inventoryCsv: inventory?.text,
  };
  lockPending(true);
  setStatus("calculating", {}, "pending");
  if (replacing) setUpload(inventory ? "checkingCsv" : "restoring", {}, "pending");
  try {
    const response = await fetch("/api/plan", {
      signal: controller.signal, method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify(payloadInput),
    });
    const payload = await response.json().catch(() => null);
    if (request !== controller) return false;
    if (!response.ok || !payload?.coverage) {
      const detail = typeof payload?.detail === "string" ? payload.detail : null;
      if (replacing) {
        setUpload("calculateFailed", {}, "error", detail);
        setStatus(plans ? "kept" : "calculateFailed");
      } else {
        setStatus("calculateFailed", {}, "error");
      }
      return false;
    }

    if (replacing) {
      if (inventory) state.inventories[id] = inventory;
      else delete state.inventories[id];
      if (!inventory) setUpload("restored");
      else if (inventory.origin === "edited") setUpload("savedInventory");
      else setUpload("loadedCsv", {n: num(payload.coverage.zones.length)});
    }
    state.algorithm = inputs.algorithm;
    state.tariff = inputs.tariff;
    state.fleets[id] = {capacities: inputs.fleet, minutes: inputs.minutes};
    appliedRevision = startedRevision;
    if (startedRevision === revision) fleetEdited = false;
    remember();
    plans = payload;
    appliedInput = payloadInput;
    render();
    if (editor.open && replacing) renderEditorRows();
    setStatus(startedRevision === revision ? "updated" : "settingsEdited");
    return true;
  } catch (error) {
    if (error.name !== "AbortError" && request === controller) {
      if (replacing) setUpload("calculateFailed", {}, "error");
      setStatus(plans ? "kept" : "calculateFailed", {}, "error");
    }
    return false;
  } finally {
    if (request === controller) {
      request = undefined;
      lockPending(false);
    }
  }
}

function renderEditorRows() {
  const current = new Map((plans?.coverage.zones || []).map((zone) => [zone.node, zone]));
  const rows = scenario.zones.map((sample) => {
    const zone = current.get(sample.node);
    const row = element("tr");
    row.dataset.node = sample.node;
    const name = districtName(sample.node);
    const checkbox = element("input");
    Object.assign(checkbox, {type: "checkbox", name: "include-" + sample.node, checked: Boolean(zone)});
    checkbox.setAttribute("aria-label", t("includeDistrict", {name}));
    const check = element("td");
    const target = element("label", undefined, "include-box");
    target.append(checkbox);
    check.append(target);
    const heading = element("th", name);
    heading.scope = "row";
    row.append(check, heading);
    const values = zone ? {ready: zone.before, demand: zone.demand, depleted: zone.depletedBefore} : sample;
    for (const key of districtFields) {
      const field = numberInput(values[key], 0, 99_999, key + "-" + sample.node);
      field.setAttribute("aria-label", t("fieldDistrict", {field: t(key), name}));
      field.disabled = !checkbox.checked;
      field.addEventListener("input", () => validateNumber(field));
      const cell = element("td");
      cell.append(field);
      row.append(cell);
    }
    checkbox.addEventListener("change", () => {
      for (const field of row.querySelectorAll('input[type="number"]')) field.disabled = !checkbox.checked;
    });
    return row;
  });
  byId("editor-rows").replaceChildren(...rows);
  renderInventorySource();
}

async function loadInventory(event) {
  const input = event.currentTarget;
  const file = input.files[0];
  input.value = "";
  if (!file) return;
  const read = ++fileRevision;
  if (!file.size || file.size > 16_384) {
    setUpload(file.size ? "csvBig" : "csvEmpty", {}, "error");
    return;
  }
  let text;
  try {
    text = new TextDecoder("utf-8", {fatal: true}).decode(await file.arrayBuffer());
  } catch {
    if (read === fileRevision) setUpload("csvUtf", {}, "error");
    return;
  }
  if (read === fileRevision) calculate({text, name: file.name, origin: "file"});
}

function csv(rows, separator) {
  return rows.map((row) => row.map((cell) => '"' + String(cell).replaceAll('"', '""') + '"').join(separator)).join("\r\n");
}

async function saveEditor() {
  const rows = [["district", ...districtFields]];
  for (const row of byId("editor-rows").children) {
    if (!row.querySelector('input[type="checkbox"]').checked) continue;
    const fields = [...row.querySelectorAll('input[type="number"]')];
    const invalid = fields.find((field) => !validateNumber(field));
    if (invalid) {
      invalid.reportValidity();
      return;
    }
    rows.push([data.points[Number(row.dataset.node)].name, ...fields.map((field) => field.valueAsNumber)]);
  }
  if (rows.length === 1) {
    setUpload("chooseDistrict", {}, "error");
    return;
  }
  if (await calculate({text: csv(rows, ","), origin: "edited"})) editor.close();
}

function tableRow(label, values, active = false) {
  const row = element("tr");
  if (active) row.setAttribute("aria-current", "true");
  const title = element("th", label);
  title.scope = "row";
  row.append(title, ...values.map((value) => element("td", value)));
  return row;
}

function itinerary(route) {
  const details = element("details", undefined, "itinerary");
  details.dataset.vehicle = route.vehicle;
  const heading = element("summary");
  heading.addEventListener("click", () => {
    if (!details.open) selectRoute(route.vehicle);
  });
  heading.className = "van-heading";
  const number = element("span", String(route.vehicle).padStart(2, "0"), "van-number");
  number.style.setProperty("--van-color", "var(--route-" + route.vehicle + ")");
  number.setAttribute("aria-hidden", "true");
  const label = element("strong", t("van", {n: route.vehicle}), "van-name");
  const readings = element("span", undefined, "van-readings");
  for (const [key, value] of [
    ["distance", km(route.km)], ["completionShort", mins(route.minutes)], ["capacityShort", num(route.capacity)],
  ]) {
    const reading = element("span", undefined, "van-reading");
    reading.append(element("strong", value), element("small", t(key)));
    readings.append(reading);
  }
  heading.append(number, label, readings, element("span", undefined, "disclosure-icon"));
  const list = element("ol", undefined, "stops route-steps");
  for (const stop of route.stops) {
    const place = districtName(stop.node);
    const travelOnly = ["return", "waypoint", "hold"].includes(stop.kind);
    const action = travelOnly ? t(stop.kind) : t(stop.kind) + " " + num(stop.amount);
    const item = element("li", undefined, "stop-row");
    item.dataset.second = stop.seconds;
    const title = element("div", undefined, "stop-title");
    title.append(element("strong", place), element("span", action, "stop-action"));
    const load = stop.kind === "return" ? t("stopUnload", {n: num(stop.amount)})
      : t("stopLoad", {ready: num(stop.ready), dead: num(stop.depleted)});
    item.append(title, element("small", load, "stop-load"));
    if (stop.driveSeconds) {
      const path = stop.path.map(districtName).join(" → ");
      item.append(element("small", mins(stop.driveSeconds / 60) + " · " + path, "stop-path"));
    }
    item.append(element("span", "+" + mins(stop.minute), "stop-time"));
    list.append(item);
  }
  details.append(heading, list);
  details.addEventListener("toggle", () => {
    if (details.open) updateStopPosition(list, simulator.seconds);
  });
  return details;
}

function updateStopPosition(list, second) {
  const next = second > 0 ? Array.from(list.children).find((stop) => Number(stop.dataset.second) > second) : undefined;
  const marked = list.querySelector('[aria-current="step"]');
  if (next === marked) return;
  marked?.removeAttribute("aria-current");
  next?.setAttribute("aria-current", "step");
}

function renderIncident(active, objective) {
  const incident = simulator.incident;
  byId("incident-banner").hidden = !incident;
  byId("incident-road").textContent = incident
    ? data.edges[incident.blockedRoad].map(districtName).join(" — ") : "";
  const warning = byId("balanced-closure-warning");
  const loss = incident && objective === "balanced" && active.net < 0;
  warning.hidden = !loss;
  warning.textContent = loss ? t("balancedClosureLoss", {loss: num(-active.net, 2) + " ₽"}) : "";
  for (const [id, value, format] of [
    ["km", "km", km], ["time", "makespanMinutes", mins], ["unmet", "unmetAfter", num],
  ]) {
    const previous = byId("incident-" + id + "-before");
    previous.hidden = !incident;
    previous.querySelector("[data-prev]").textContent = incident ? format(simulator.baseline[value]) : "";
  }
}

function render() {
  const objective = currentObjective();
  simulator.configure(data, scenario?.id, plans?.[objective], appliedInput, objective);
  const active = activePlan();
  byId("objective-hint").textContent = t(objective + "Hint");
  renderIncident(active, objective);
  const comparison = byId("comparison");
  const routes = byId("itineraries");
  byId("m-shortage").textContent = active ? num(active.unmetAfter) : "—";
  byId("m-km").textContent = active ? km(active.km) : "—";
  byId("m-makespan").textContent = active ? mins(active.makespanMinutes) : "—";
  byId("m-vans").textContent = active ? num(active.departures) + " / " + num(appliedInput.fleet.length) : "—";
  const gain = byId("m-profit");
  gain.textContent = active ? money(active.net) : "—";
  gain.classList.toggle("positive", active?.net > 0);
  gain.classList.toggle("negative", active?.net < 0);
  byId("m-shortage-note").textContent = active ? t("beforeCount", {n: num(active.unmetBefore)}) : "";
  byId("m-shortage-note").hidden = !active || Boolean(simulator.incident);
  const originalDemand = active?.unmetBefore ?? 0;
  const covered = Math.max(0, originalDemand - (active?.unmetAfter ?? 0));
  byId("coverage-reading").hidden = originalDemand === 0;
  byId("coverage-reading-value").textContent = originalDemand ? num(covered) + " / " + num(originalDemand) : "";
  const coverageProgress = byId("coverage-progress");
  coverageProgress.max = originalDemand || 1;
  coverageProgress.value = covered;
  byId("m-vans-note").textContent = scenario?.hasCharging && active ? t("chargingCount", {n: num(active.collected)}) : t("baseCount");
  byId("m-profit-note").textContent = active ? t("gainBreakdown", {margin: money(active.incrementalMargin), cost: money(active.cost)}) : "";
  comparison.replaceChildren();
  if (active) {
    const bestGain = Math.max(0, ...planningObjectives.map((key) => (key === objective ? active : plans[key]).net));
    for (const key of planningObjectives) {
      const plan = key === objective ? active : plans[key];
      const row = tableRow(t(key), [num(plan.unmetAfter), num(plan.km, 1), money(plan.cost), money(plan.net)], objective === key);
      const deficit = row.children[1];
      deficit.classList.toggle("has-deficit", plan.unmetAfter > 0);
      const gainCell = row.lastElementChild;
      if (plan.net < 0) gainCell.classList.add("negative");
      if (plan.net > 0 && plan.net === bestGain) {
        const gain = element("span", money(plan.net), "best-gain");
        gain.append(element("span", t("highestGain"), "sr-only"));
        gainCell.replaceChildren(gain);
      }
      comparison.append(row);
    }
    const baseline = tableRow(t("idleFleet"), [num(active.unmetBefore), "0", money(0), money(0)]);
    baseline.className = "comparison-baseline";
    comparison.append(baseline);
  }
  byId("district-count").textContent = active ? num(active.zones.length) : "";
  byId("district-count").hidden = !active;
  byId("district-rows").replaceChildren(...(active?.zones || []).map((zone) =>
    tableRow(districtName(zone.node), [num(zone.before), num(zone.after), num(zone.demand),
      num(Math.max(0, zone.demand - zone.after)), num(zone.depletedBefore) + " / " + num(zone.depletedAfter)])));
  if (!active?.routes.some((route) => route.vehicle === selectedVan)) selectedVan = undefined;
  routes.replaceChildren();
  if (active?.routes.length) {
    routes.append(...active.routes.map(itinerary));
    const focused = routes.querySelector(`[data-vehicle="${selectedVan}"]`);
    if (focused) focused.open = true;
    else if (matchMedia("(min-width: 881px)").matches) routes.firstElementChild.open = true;
  } else {
    let key = "noDepartures";
    if (!active) key = "noItinerary";
    else if (objective === "profit") key = "keepVans";
    else if (objective === "balanced" && active.unmetAfter > 0) key = "balancedIdle";
    routes.append(element("p", t(key), "empty"));
  }
  updateRouteSelection();
  byId("export-plan").disabled = Boolean(request) || !active?.routes.length;
  renderRouteButtons();
  draw();
}

function renderRouteButtons() {
  const group = byId("route-legend");
  const plan = activePlan();
  group.replaceChildren();
  if (shownBefore() || !plan) return;
  const {routes} = plan;
  const list = routes.length ? [{vehicle: undefined}, ...routes] : [];
  for (const {vehicle} of list) {
    const button = element("button", undefined, "button route-button");
    button.type = "button";
    button.dataset.vehicle = vehicle ?? "";
    button.setAttribute("aria-pressed", selectedVan === vehicle);
    if (vehicle) {
      const mark = element("i", undefined, "route-line");
      mark.style.setProperty("--route", "var(--route-" + vehicle + ")");
      mark.setAttribute("aria-hidden", "true");
      button.append(mark, element("span", t("van", {n: vehicle})));
      button.setAttribute("aria-label", t("mapFilter", {n: vehicle}));
    } else {
      button.textContent = t("allRoutes");
    }
    button.addEventListener("click", () => {
      selectRoute(vehicle);
      const route = byId("itineraries").querySelector(`[data-vehicle="${vehicle}"]`);
      if (route) route.open = true;
    });
    group.append(button);
  }
  const dispatched = new Set(routes.map(({vehicle}) => vehicle));
  const idle = appliedInput.fleet.map((_, index) => index + 1).filter((vehicle) => !dispatched.has(vehicle));
  if (idle.length) group.append(element("span", t("idleVans", {numbers: idle.map((vehicle) => num(vehicle)).join(", ")}), "route-idle"));
}

function updateRouteSelection() {
  const selection = String(selectedVan ?? "");
  for (const button of byId("route-legend").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", button.dataset.vehicle === selection);
  }
  for (const route of byId("itineraries").querySelectorAll("[data-vehicle]")) {
    route.toggleAttribute("data-selected", route.dataset.vehicle === selection);
  }
}

function selectRoute(vehicle) {
  selectedVan = vehicle;
  updateRouteSelection();
  draw();
}

function draw() {
  const active = activePlan();
  const before = shownBefore();
  byId("no-data-key").hidden = !active || active.zones.length === scenario.zones.length;
  const incident = simulator.incident;
  const showIncident = !before && incident && simulator.seconds >= incident.eventSecond;
  byId("closure-key").hidden = !showIncident;
  const visiblePlan = incident && !showIncident ? simulator.baseline : active;
  byId("vehicle-load-key").hidden = before || simulator.seconds <= 0 || !visiblePlan?.routes.length;
  const hasDetour = map.paint(data, visiblePlan, {before, selectedVan, locale: state.locale, second: simulator.seconds,
    incident: showIncident ? incident : undefined, baseline: simulator.baseline});
  byId("detour-key").hidden = !hasDetour;
  for (const list of document.querySelectorAll("#itineraries details[open] .route-steps")) {
    updateStopPosition(list, simulator.seconds);
  }
}

function exportRoutes() {
  const active = activePlan();
  if (!active?.routes.length) return;
  const rows = [["vanCount", "routeStep", "district", "routeAction", "quantity", "elapsed",
    "driveMinutes", "legPath", "carried", "carriedDead"].map((key) => t(key))];
  for (const route of active.routes) {
    for (const [index, stop] of route.stops.entries()) {
      rows.push([route.vehicle, index + 1, districtName(stop.node), t(stop.kind), stop.amount,
        num(stop.minute, 1), num(stop.driveSeconds / 60, 1), stop.path.map(districtName).join(" → "), stop.ready, stop.depleted]);
    }
  }
  const url = URL.createObjectURL(new Blob(["\ufeff" + csv(rows, state.locale === "ru" ? ";" : ",")], {type: "text/csv;charset=utf-8"}));
  const link = element("a");
  Object.assign(link, {href: url, download: "kerbside-" + scenario.id + "-" + currentObjective() + ".csv"});
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus("exported");
}

function renderBenchmark() {
  const note = byId("benchmark-note");
  if (benchmark === false) {
    note.textContent = t("benchmarkFail");
    return;
  }
  if (!benchmark) return;
  const rows = benchmark.results.map((row) => tableRow(t(row.scenario), [
    row.algorithm === "Greedy" ? t("greedy") : row.algorithm, num(row.unmet), num(row.km, 3),
    row.makespan === undefined ? "—" : mins(row.makespan), num(row.medianMs, 1),
  ]));
  byId("benchmark-rows").replaceChildren(...rows);
  note.textContent = t("benchmarkNote", {km: num(benchmark.exact.km, 3)});
}

function updateDraft() {
  revision++;
  updateSettingSummary();
  setStatus("settingsEdited");
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  calculate();
});
form.addEventListener("input", (event) => {
  if (event.target.type === "number") {
    validateNumber(event.target);
    if (event.target.closest("#fleet-section")) fleetEdited = true;
    updateDraft();
  }
});
form.addEventListener("change", (event) => {
  if (event.target.name === "objective") {
    state.objective = currentObjective();
    remember();
    render();
  } else if (event.target.name === "algorithm") {
    calculate();
  } else if (event.target.name === "vanCount") {
    const old = capacityInputs().map((field) => field.value);
    buildCapacities(Array.from({length: Number(event.target.value)}, (_, index) => old[index] ?? scenario.fleet[index] ?? 20));
    fleetEdited = true;
    updateDraft();
  }
});
for (const radio of document.querySelectorAll('input[name="map"]')) radio.addEventListener("change", () => {
  renderRouteButtons();
  draw();
});
for (const button of document.querySelectorAll("[data-lang]")) button.addEventListener("click", () => {
  state.locale = button.dataset.lang;
  updateURL();
  remember();
  translatePage();
});
byId("theme-toggle").addEventListener("click", () => {
  state.theme = state.theme === "light" ? "dark" : "light";
  applyTheme();
  remember();
  draw();
});

function currentPage() {
  const hash = location.hash;
  if (hash === "#benchmark-v2" || (!hash && location.pathname === "/benchmarks-v2")) return "benchmark";
  return hash === "#method" ? "method" : "dispatch";
}

function updatePageTitle() {
  const page = currentPage();
  const key = page === "benchmark" ? "externalBenchmark" : page === "method" ? "navMethod" : "title";
  document.title = "Scooter Dispatch — " + t(key);
}

function showPage(moveFocus = false) {
  const page = currentPage();
  const dispatch = page === "dispatch";
  const main = byId("main");
  main.dataset.page = page;
  byId("dispatch-view").hidden = !dispatch;
  byId("method-view").hidden = dispatch;
  byId("method-content").hidden = page !== "method";
  byId("external-tool").hidden = page !== "benchmark";
  const currentHash = page === "benchmark" ? "#benchmark-v2" : page === "method" ? "#method" : "#dispatch";
  for (const link of document.querySelectorAll(".main-nav a")) {
    if (link.hash === currentHash) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (!dispatch && simulator.timer) simulator.pause();
  updatePageTitle();
  const heading = byId(dispatch ? "dispatch-title" : page === "benchmark" ? "benchmark-v2-title" : "method-title");
  if (moveFocus) heading.focus({preventScroll: true});
  if (moveFocus) window.scrollTo(0, 0);
}

function syncPage() {
  if (byId("main").dataset.page !== currentPage()) showPage(true);
}

window.addEventListener("hashchange", syncPage);
window.addEventListener("popstate", () => {
  syncPage();
  updateURL();
});
for (const link of document.querySelectorAll('a[href="#dispatch"], a[href="#method"], a[href="#benchmark-v2"]')) {
  link.addEventListener("click", (event) => {
    if (location.hash === link.hash && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      showPage(true);
    }
  });
}
document.querySelector(".skip").addEventListener("click", (event) => {
  event.preventDefault();
  byId("main").focus();
});
byId("reset-tariff").addEventListener("click", () => {
  applyTariff(data.tariff);
  calculate();
});
byId("reset-fleet").addEventListener("click", () => {
  applyFleet(scenario.fleet, scenario.minutes);
  calculate();
});
byId("edit-inventory").addEventListener("click", () => {
  setUpload();
  renderEditorRows();
  editor.showModal();
});
for (const id of ["close-editor", "cancel-editor"]) byId(id).addEventListener("click", () => editor.close());
editor.addEventListener("close", () => {
  fileRevision++;
  byId("edit-inventory").focus();
});
editor.addEventListener("cancel", (event) => {
  if (request) event.preventDefault();
});
byId("save-inventory").addEventListener("click", saveEditor);
byId("restore-inventory").addEventListener("click", () => {
  if (window.confirm(t("confirmSample"))) calculate(null);
});
byId("inventory-file").addEventListener("change", loadInventory);
byId("export-plan").addEventListener("click", exportRoutes);
new ResizeObserver(([entry]) => {
  map.resize(entry.contentRect);
  draw();
}).observe(byId("city-map").parentElement);
window.addEventListener("beforeunload", (event) => {
  if (revision === appliedRevision) return;
  event.preventDefault();
  event.returnValue = "";
});

async function start() {
  if (matchMedia("(max-width: 880px)").matches) byId("controls-panel").open = false;
  applyTheme();
  showPage();
  translatePage();
  setStatus("loading", {}, "pending");
  try {
    const response = await fetch("/api/scenarios");
    if (!response.ok) throw new Error();
    data = await response.json();
    form.elements.algorithm.value = state.algorithm;
    form.elements.objective.value = state.objective;
    for (const period of data.scenarios) {
      const button = element("button", undefined, "scenario");
      Object.assign(button, {type: "button", title: period.window});
      button.dataset.scenario = period.id;
      button.append(element("span", t(period.id)), element("small", period.window));
      button.addEventListener("click", () => {
        if (scenario.id === period.id) return;
        if (!validateSettings()) return;
        if (fleetEdited && !window.confirm(t("confirmShift"))) return;
        plans = undefined;
        selectScenario(period.id);
        render();
        calculate();
      });
      byId("scenarios").append(button);
    }
    selectScenario(state.scenarioId);
    applyTariff(state.tariff);
    render();
    calculate();
    fetch("/api/benchmark").then((result) => result.ok ? result.json() : false)
      .then((result) => { benchmark = result; }, () => { benchmark = false; })
      .finally(renderBenchmark);
  } catch {
    setStatus("startupFailed", {}, "error");
  }
}

start();
