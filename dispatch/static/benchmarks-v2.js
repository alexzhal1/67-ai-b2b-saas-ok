"use strict";

const byId = (id) => document.getElementById(id);
const fileInput = byId("benchmark-file");
const algorithm = byId("benchmark-algorithm");
const run = byId("benchmark-run");
const status = byId("benchmark-status");
const resultSection = byId("external-result");
const languages = [...document.querySelectorAll("[data-lang]")];
const url = new URL(location.href);
const initialLocale = url.searchParams.get("lang");
let locale = ["en", "ru"].includes(initialLocale) ? initialLocale : navigator.language.startsWith("ru") ? "ru" : "en";
let message, result, selectedName, selectedMethod;

const t = (key, values) => translate(locale, key, values);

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

function renderResult() {
  resultSection.hidden = !result;
  if (!result) return;
  const {metrics, solution} = result;
  const number = new Intl.NumberFormat(locale, {maximumFractionDigits: 2});
  byId("external-case").textContent = [
    selectedName, selectedMethod === "aco" ? "Ant System" : t("greedy"),
    t(metrics.complete ? "externalComplete" : "externalIncomplete"),
  ].join(" · ");
  byId("benchmark-unmet").textContent = number.format(metrics.unmet_target);
  byId("benchmark-distance").textContent = number.format(metrics.distance_km);
  byId("benchmark-makespan").textContent = number.format(metrics.makespan_minutes);
  const list = byId("benchmark-routes");
  const opened = [...list.children].map((route) => route.open);
  list.replaceChildren(...solution.routes.map((route, index) => {
    const details = element("details", "");
    details.className = "itinerary";
    details.open = opened[index] || false;
    details.append(element("summary", route.truck_id));
    if (route.stops.length === 0) {
      const idle = element("p", t("externalIdle"));
      idle.className = "fineprint";
      details.append(idle);
      return details;
    }
    const stops = element("ol", "");
    stops.className = "stops";
    for (const stop of route.stops) {
      const operation = stop.pickup ? "externalPickup" : "externalDrop";
      const item = element("li", t(operation, {station: stop.station_id, count: stop.pickup || stop.drop}));
      const roads = stop.edge_ids.length ? stop.edge_ids.join(" → ") : t("externalNoDrive");
      item.append(element("small", roads));
      stops.append(item);
    }
    details.append(stops);
    return details;
  }));
}

function translatePage() {
  document.documentElement.lang = locale;
  document.title = "Kerbside — " + t("externalBenchmark");
  for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll("[data-i18n-label]")) node.setAttribute("aria-label", t(node.dataset.i18nLabel));
  for (const button of languages) button.setAttribute("aria-pressed", button.dataset.lang === locale);
  for (const id of ["dispatch-brand", "dispatch-link"]) byId(id).href = "/?lang=" + locale;
  url.searchParams.set("lang", locale);
  if (url.href !== location.href) history.replaceState(null, "", url);
  renderStatus(message);
  renderResult();
}

function clearResult() {
  result = null;
  byId("benchmark-routes").replaceChildren();
  renderResult();
  renderStatus();
}

for (const button of languages) button.addEventListener("click", () => {
  locale = button.dataset.lang;
  translatePage();
});

fileInput.addEventListener("change", clearResult);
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
    const response = await fetch("/api/benchmarks-v2/solve?algorithm=" + selectedMethod, {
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

translatePage();
