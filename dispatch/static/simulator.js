"use strict";

const playbackTickMs = 16;
const playbackClock = (seconds) => Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");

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
    this.roadDuration = document.getElementById("road-duration");
    this.closureState = document.getElementById("closure-state");
    this.closureMinutes = document.getElementById("closure-minutes");
    this.closureSeconds = document.getElementById("closure-seconds");
    this.timeError = document.getElementById("closure-time-error");
    this.useTime = document.getElementById("use-sim-time");
    this.close = document.getElementById("close-road");
    this.remove = document.getElementById("reset-closure");
    this.status = document.getElementById("sim-status");
    this.playbackStatus = document.getElementById("playback-status");
    this.clock = document.getElementById("sim-elapsed");
    this.seconds = 0;
    this.slider.addEventListener("input", () => {
      const seconds = this.slider.valueAsNumber;
      this.pause();
      this.seek(seconds);
    });
    this.play.addEventListener("click", () => this.timer ? this.pause() : this.start());
    this.reset.addEventListener("click", () => {
      this.pause();
      this.seek(0);
    });
    document.getElementById("closure-form").addEventListener("submit", (event) => {
      event.preventDefault();
      this.applyClosure();
    });
    this.remove.addEventListener("click", () => {
      this.pause();
      this.incident = undefined;
      this.seconds = Math.min(this.seconds, this.duration);
      this.changed();
      this.road.focus();
    });
    this.road.addEventListener("change", () => {
      this.error = false;
      this.showRoadDuration();
      this.updateControls();
    });
    for (const input of [this.closureMinutes, this.closureSeconds]) {
      input.addEventListener("input", () => {
        this.error = false;
        this.updateControls();
      });
    }
    this.useTime.addEventListener("click", () => {
      this.setClosureTime(this.seconds);
      this.error = false;
      this.updateControls();
    });
  }

  configure(data, period, baseline, input, objective) {
    if (this.baseline !== baseline) this.clear();
    this.data = data;
    this.period = period;
    this.baseline = baseline;
    this.input = input;
    this.objective = objective;
    this.updateRoads();
    this.showRoadDuration();
    this.updateControls();
  }

  get plan() {
    return this.incident?.plan || this.baseline;
  }

  get duration() {
    return Math.max(0, ...(this.plan?.routes.map((route) => route.seconds) || []));
  }

  get closureTime() {
    const minute = this.closureMinutes.valueAsNumber;
    const second = this.closureSeconds.valueAsNumber;
    return this.closureMinutes.validity.valid && this.closureSeconds.validity.valid
      && Number.isInteger(minute) && Number.isInteger(second) ? minute * 60 + second : NaN;
  }

  setClosureTime(seconds) {
    this.closureMinutes.valueAsNumber = Math.floor(seconds / 60);
    this.closureSeconds.valueAsNumber = seconds % 60;
  }

  updateRoads() {
    const current = this.road.value;
    const options = (this.data?.roads || []).map((road) => {
      const [from, to] = this.data.edges[road.id];
      const label = this.district(from) + " — " + this.district(to);
      const option = new Option(label, String(road.id));
      option.dataset.duration = this.minutes(road.seconds[this.period] / 60);
      return option;
    });
    const placeholder = new Option(this.t("roadPlaceholder"), "");
    placeholder.disabled = true;
    this.road.replaceChildren(placeholder, ...options);
    this.road.value = options.some((option) => option.value === current) ? current : "";
  }

  showRoadDuration() {
    this.roadDuration.textContent = this.road.selectedOptions[0]?.dataset.duration || "";
  }

  clear() {
    this.pause();
    this.controller?.abort();
    this.controller = undefined;
    this.incident = undefined;
    this.error = false;
    this.seconds = 0;
    this.road.value = "";
    this.setClosureTime(0);
  }

  seek(value) {
    const previous = this.seconds;
    const duration = this.duration;
    this.seconds = Math.min(value, duration);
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
    this.reset.disabled = busy || !this.seconds;
    this.playbackStatus.hidden = Boolean(duration);
    this.playbackStatus.textContent = duration ? "" : this.t("simIdle");
    this.updateClosureControls(busy, duration);
  }

  updateClosureControls(busy, duration) {
    const locked = busy || !duration || Boolean(this.incident);
    this.road.disabled = this.closureMinutes.disabled = this.closureSeconds.disabled = this.useTime.disabled = locked;
    const time = this.closureTime;
    const invalidTime = !locked && !(time >= 0 && time < duration);
    this.timeError.hidden = !invalidTime;
    this.timeError.textContent = invalidTime ? this.t("closureTimeInvalid", {end: playbackClock(duration - 1)}) : "";
    this.close.disabled = locked || invalidTime || this.road.value === "";
    this.close.hidden = Boolean(this.incident);
    this.remove.disabled = busy;
    this.remove.hidden = !this.incident;
    this.closureState.toggleAttribute("data-closure-set", Boolean(this.incident));
    this.closureState.textContent = this.incident ? this.t("closureSet", {time: playbackClock(this.incident.eventSecond)}) : this.t("closureOff");
    this.status.dataset.state = this.error ? "error" : "";
    if (busy) this.status.textContent = this.t("simPending");
    else if (this.error) this.status.textContent = this.t("simRetry");
    else if (this.incident) {
      const result = this.incident;
      this.status.textContent = this.t("simApplied", {
        n: result.changedVans.length, m: result.unfinishedStops,
        time: this.minutes(this.baseline.makespanMinutes), after: this.minutes(result.plan.makespanMinutes),
      });
    } else this.status.textContent = "";
    this.status.hidden = !this.status.textContent;
  }

  updatePosition(duration) {
    if (this.slider.valueAsNumber !== this.seconds) this.slider.valueAsNumber = this.seconds;
    this.slider.style.setProperty("--progress", (duration ? this.seconds / duration * 100 : 0) + "%");
    const clock = playbackClock(this.seconds);
    this.clock.textContent = clock;
    this.slider.setAttribute("aria-valuetext", clock);
  }

  async applyClosure() {
    if (this.close.disabled) return;
    const eventSecond = this.closureTime;
    const blockedRoad = Number(this.road.value);
    this.pause();
    this.error = false;
    const controller = new AbortController();
    this.controller = controller;
    this.updateControls();
    try {
      const response = await fetch("/api/simulation/closure", {
        method: "POST", signal: controller.signal, headers: {"Content-Type": "application/json"},
        body: JSON.stringify({...this.input, objective: this.objective,
          eventSecond, blockedRoad}),
      });
      if (!response.ok) throw new Error("Simulation request failed");
      const incident = await response.json();
      if (this.controller !== controller) return;
      this.incident = incident;
      this.seconds = eventSecond;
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
