"use strict";

const playbackTickMs = 16;

class IncidentSimulator {
  constructor({translate, district, formatMinutes, paint, changed}) {
    this.t = translate;
    this.district = district;
    this.minutes = formatMinutes;
    this.paint = paint;
    this.changed = changed;
    this.slider = document.getElementById("sim-time");
    this.play = document.getElementById("play-sim");
    this.reset = document.getElementById("reset-sim");
    this.road = document.getElementById("road-select");
    this.close = document.getElementById("close-road");
    this.status = document.getElementById("sim-status");
    this.clock = document.getElementById("sim-elapsed");
    this.seconds = 0;
    this.slider.addEventListener("input", () => {
      const seconds = this.slider.valueAsNumber;
      this.pause();
      this.seek(seconds);
    });
    this.play.addEventListener("click", () => this.timer ? this.pause() : this.start());
    this.reset.addEventListener("click", () => {
      this.clear();
      this.changed();
    });
    this.close.addEventListener("click", () => this.applyClosure());
    this.road.addEventListener("change", () => { this.manualRoad = true; });
  }

  configure(data, period, baseline, input, objective) {
    if (this.baseline !== baseline) this.clear();
    this.data = data;
    this.period = period;
    this.baseline = baseline;
    this.input = input;
    this.objective = objective;
    this.updateRoads();
    this.suggestRoad();
    this.updateControls();
  }

  get plan() {
    return this.incident?.plan || this.baseline;
  }

  get duration() {
    return Math.max(0, ...(this.plan?.routes.map((route) => route.seconds) || []));
  }

  updateRoads() {
    const current = this.road.value;
    const options = (this.data?.roads || []).map((road) => {
      const [from, to] = this.data.edges[road.id];
      const label = this.district(from) + " — " + this.district(to);
      return new Option(label + " · " + this.minutes(road.seconds[this.period] / 60), String(road.id));
    });
    this.road.replaceChildren(...options);
    if (current !== "") this.road.value = current;
  }

  clear() {
    this.pause();
    this.controller?.abort();
    this.controller = undefined;
    this.incident = undefined;
    this.error = false;
    this.manualRoad = false;
    this.seconds = 0;
  }

  suggestRoad() {
    if (this.manualRoad || this.incident || !this.baseline) return;
    for (const route of this.baseline.routes) {
      for (const stop of route.stops) {
        let departure = stop.arrivalSeconds - stop.driveSeconds;
        for (const [index, duration] of stop.edgeSeconds.entries()) {
          if (departure >= this.seconds) {
            const a = stop.path[index], b = stop.path[index + 1];
            const road = this.data.edges.findIndex(([from, to]) => (from === a && to === b) || (from === b && to === a));
            if (this.road.value !== String(road)) this.road.value = String(road);
            return;
          }
          departure += duration;
        }
      }
    }
  }

  seek(value) {
    const previous = this.seconds;
    const duration = this.duration;
    this.seconds = Math.min(value, duration);
    this.suggestRoad();
    if (!previous || !this.seconds || previous === duration || this.seconds === duration) this.updateControls();
    else this.updatePosition(duration);
    this.paint();
  }

  pause() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.updateControls();
  }

  start() {
    if (!this.duration) return;
    if (this.seconds >= this.duration) this.seconds = 0;
    const after = document.querySelector('input[name="map"][value="after"]');
    if (!after.checked) {
      after.checked = true;
      after.dispatchEvent(new Event("change"));
    }
    this.timer = setInterval(() => {
      this.seek(this.seconds + 1);
      if (this.seconds >= this.duration) this.pause();
    }, playbackTickMs);
    this.updateControls();
  }

  updateControls() {
    const busy = Boolean(this.controller);
    const duration = this.duration;
    this.play.textContent = this.t(this.timer ? "simPause" : "simPlay");
    this.slider.max = duration;
    this.updatePosition(duration);
    this.slider.disabled = busy || !duration;
    this.play.disabled = busy || !duration;
    this.reset.disabled = busy || (!this.seconds && !this.incident);
    this.close.disabled = busy || !duration || Boolean(this.incident) || this.seconds >= duration;
    this.road.disabled = busy || !duration || Boolean(this.incident);
    this.status.dataset.state = this.error ? "error" : "";
    if (busy) this.status.textContent = this.t("simPending");
    else if (this.error) this.status.textContent = this.t("simRetry");
    else if (!duration) this.status.textContent = this.t("simIdle");
    else if (this.incident) {
      const result = this.incident;
      this.status.textContent = this.t("simApplied", {
        n: result.changedVans.length, m: result.unfinishedStops,
        time: this.minutes(this.baseline.makespanMinutes), after: this.minutes(result.plan.makespanMinutes),
      });
    } else this.status.textContent = "";
  }

  updatePosition(duration) {
    if (this.slider.valueAsNumber !== this.seconds) this.slider.valueAsNumber = this.seconds;
    this.slider.style.setProperty("--progress", (duration ? this.seconds / duration * 100 : 0) + "%");
    const clock = Math.floor(this.seconds / 60) + ":" + String(this.seconds % 60).padStart(2, "0");
    this.clock.textContent = clock;
    this.slider.setAttribute("aria-valuetext", clock);
  }

  async applyClosure() {
    if (this.close.disabled) return;
    this.pause();
    this.error = false;
    const controller = new AbortController();
    this.controller = controller;
    this.updateControls();
    try {
      const response = await fetch("/api/simulation/closure", {
        method: "POST", signal: controller.signal, headers: {"Content-Type": "application/json"},
        body: JSON.stringify({...this.input, objective: this.objective,
          eventSecond: this.seconds, blockedRoad: Number(this.road.value)}),
      });
      if (!response.ok) throw new Error("Simulation request failed");
      const incident = await response.json();
      if (this.controller !== controller) return;
      this.incident = incident;
      const after = document.querySelector('input[name="map"][value="after"]');
      after.checked = true;
      this.changed();
    } catch (error) {
      if (error.name !== "AbortError" && this.controller === controller) this.error = true;
    } finally {
      if (this.controller === controller) this.controller = undefined;
      this.updateControls();
    }
  }
}
