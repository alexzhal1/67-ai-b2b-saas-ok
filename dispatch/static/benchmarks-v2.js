"use strict";

const byId = (id) => document.getElementById(id);
const fileInput = byId("benchmark-file");
const algorithm = byId("benchmark-algorithm");
const run = byId("benchmark-run");
const status = byId("benchmark-status");
const resultSection = byId("external-result");
let message, result, selectedName, selectedMethod;

const t = (key, values) => translate(document.documentElement.lang, key, values);

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function renderStatus(key) {
  message = key;
  status.textContent = key ? t(key) : "";
  status.classList.toggle("negative", ["externalTooLarge", "externalInvalid", "externalFailed"].includes(key));
}

function renderFileName() {
  byId("benchmark-filename").textContent = fileInput.files[0]?.name ?? t("externalChooseFile");
}

function renderResult() {
  resultSection.hidden = !result;
  if (!result) return;
  const {metrics, solution} = result;
  const routeSheets = result.routeSheets ?? solution.routes.map(({truck_id, stops}) => ({truckId: truck_id, stops}));
  const number = new Intl.NumberFormat(document.documentElement.lang, {maximumFractionDigits: 2});
  byId("external-case").textContent = [
    selectedName, selectedMethod === "aco" ? "Ant System" : t("greedy"),
    t(metrics.complete ? "externalComplete" : "externalIncomplete"),
  ].join(" · ");
  byId("benchmark-unmet").textContent = number.format(metrics.unmet_target);
  byId("benchmark-distance").textContent = number.format(metrics.distance_km);
  byId("benchmark-makespan").textContent = number.format(metrics.makespan_minutes);
  const list = byId("benchmark-routes");
  const opened = [...list.children].map((route) => route.open);
  list.replaceChildren(...routeSheets.map((route, index) => {
    const details = element("details", "");
    details.className = "itinerary";
    details.open = opened[index] || false;
    const summary = element("summary", "");
    const label = element("span", "");
    label.className = "benchmark-route-label";
    label.append(element("strong", route.truckId));
    const disclosure = element("span", "");
    disclosure.className = "disclosure-icon";
    disclosure.setAttribute("aria-hidden", "true");
    summary.append(label, disclosure);
    details.append(summary);
    if (route.stops.length === 0) {
      const idle = element("p", t("externalIdle"));
      idle.className = "fineprint";
      details.append(idle);
      return details;
    }
    const hasTiming = route.finishMinutes !== undefined;
    if (hasTiming) {
      const finish = element("span", t("externalFinishTime", {time: number.format(route.finishMinutes)}));
      finish.className = "benchmark-route-finish";
      label.append(finish);
    }
    if (route.isLast) {
      const last = element("span", t("externalLastVan"));
      last.className = "last-finisher";
      label.append(last);
    }
    const stops = element("ol", "");
    stops.className = "stops";
    for (const stop of route.stops) {
      const operation = stop.pickup ? "externalPickup" : "externalDrop";
      const item = element("li", t(operation, {station: stop.station_id, count: stop.pickup || stop.drop}));
      const roads = stop.edge_ids.length ? stop.edge_ids.join(" → ") : t("externalNoDrive");
      if (hasTiming) {
        const timing = t("externalStopDetails", {
          leg: number.format(stop.legMinutes), arrival: number.format(stop.arrivalMinutes),
          load: number.format(stop.loadAfter), capacity: number.format(route.capacity),
        });
        item.append(element("small", timing));
      }
      item.append(element("small", roads));
      stops.append(item);
    }
    details.append(stops);
    return details;
  }));
}

document.addEventListener("kerbside:locale", () => {
  renderFileName();
  renderStatus(message);
  renderResult();
});

function clearResult() {
  result = null;
  byId("benchmark-routes").replaceChildren();
  renderResult();
  renderStatus();
}

fileInput.addEventListener("change", () => {
  renderFileName();
  clearResult();
});
renderFileName();
algorithm.addEventListener("change", clearResult);
byId("benchmark-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (run.disabled) return;
  const file = fileInput.files[0];
  if (!file) return;
  clearResult();
  if (file.size > 256 * 1024) {
    renderStatus("externalTooLarge");
    return;
  }
  selectedName = file.name;
  selectedMethod = algorithm.value;
  for (const control of [run, fileInput, algorithm]) control.disabled = true;
  renderStatus("externalPending");
  try {
    const response = await fetch("/api/benchmarks-v2/solve?include_route_sheets=true&algorithm=" + selectedMethod, {
      method: "POST", headers: {"Content-Type": "application/json"}, body: file,
    });
    if (response.status === 422) renderStatus("externalInvalid");
    else if (response.status === 413) renderStatus("externalTooLarge");
    else if (!response.ok) renderStatus("externalFailed");
    else {
      result = await response.json();
      renderResult();
      renderStatus("externalCalculated");
    }
  } catch {
    renderStatus("externalFailed");
  } finally {
    for (const control of [run, fileInput, algorithm]) control.disabled = false;
  }
});

byId("benchmark-download").addEventListener("click", () => {
  if (!result) return;
  const blob = new Blob([JSON.stringify(result.solution, null, 2) + "\n"], {type: "application/json"});
  const address = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = address;
  link.download = selectedName.replace(/\.json$/i, "") + "." + selectedMethod + ".solution.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(address), 1000);
});
