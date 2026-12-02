"use strict";

const routeDashes = [[], [8, 4], [2, 4], [9, 3, 2, 3], [6, 2, 2, 2]];
const leftLabels = new Set([3, 6, 8, 11]);
const smallMapLabels = new Set([0, 1, 3, 4, 7, 8, 9]);
const edgeKey = (a, b) => a < b ? a + ":" + b : b + ":" + a;

function remainingEdges(route, eventSecond) {
  const edges = new Set();
  for (const stop of route?.stops || []) {
    let entry = stop.arrivalSeconds - stop.driveSeconds;
    for (const [index, duration] of stop.edgeSeconds.entries()) {
      if (entry >= eventSecond) edges.add(edgeKey(stop.path[index], stop.path[index + 1]));
      entry += duration;
    }
  }
  return edges;
}

// A fraction of a unit on the underlying 990 × 540 map, independent of screen size.
const vehicleCoincidence = 0.35;

function vehicleMarkerGroups(positions) {
  const groups = [];
  for (const position of positions) {
    const group = groups.find((members) => members.every((other) =>
      other.edge === position.edge
      && (position.edge
        ? Math.hypot(other.x - position.x, other.y - position.y) <= vehicleCoincidence
        : other.x === position.x && other.y === position.y)));
    if (group) group.push(position);
    else groups.push([position]);
  }
  return groups;
}

class DispatchMap {
  constructor(canvas, numberLayer) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.numbers = Array.from({length: 5}, (_, index) => {
      const label = document.createElement("span");
      label.className = "vehicle-number";
      label.textContent = index + 1;
      label.hidden = true;
      numberLayer.append(label);
      return label;
    });
  }

  readPalette() {
    const styles = getComputedStyle(this.canvas);
    const color = (name) => styles.getPropertyValue("--" + name).trim();
    this.palette = {
      paper: color("map-paper"), grid: color("map-grid"), park: color("map-park"), river: color("map-river"),
      road: color("map-road"), roadShadow: color("map-road-shadow"), label: color("map-label"),
      unmet: color("map-unmet"),
      loadReady: color("load-ready"), loadDepleted: color("load-depleted"), loadEmpty: color("load-empty"),
      covered: color("map-covered"), depot: color("map-depot"), noData: color("map-no-data"),
      closed: color("map-unmet"), warning: color("map-warning"), focus: color("map-focus"),
      routes: Array.from({length: 5}, (_, index) => color("route-" + (index + 1))),
    };
  }

  resize({width, height}) {
    this.width = width;
    this.height = height;
  }

  line(points, color, width, dash = []) {
    if (points.length < 2) return;
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  backdrop(data) {
    const ctx = this.ctx;
    ctx.fillStyle = this.palette.paper;
    ctx.fillRect(0, 0, 990, 540);
    for (let x = 38; x < 990; x += 54) this.line([[x, 0], [x, 540]], this.palette.grid, .75);
    for (let y = 29; y < 540; y += 54) this.line([[0, y], [990, y]], this.palette.grid, .75);

    const parks = [
      "M0 12 L155 10 Q211 10 236 51 L197 100 L0 116 Z",
      "M423 527 L477 439 L517 403 L573 409 L602 485 L561 540 Z",
      "M762 426 L791 353 L847 356 L886 399 L858 473 L779 504 Z",
      "M460 42 L529 15 L597 53 L595 82 L530 93 L471 76 Z",
    ];
    ctx.fillStyle = this.palette.park;
    for (const park of parks) ctx.fill(new Path2D(park));

    const river = new Path2D("M655 -24 C605 57 685 111 658 169 C633 225 629 250 650 301 C676 360 679 394 649 434 C617 476 662 525 707 567");
    ctx.strokeStyle = this.palette.river;
    ctx.lineWidth = 38;
    ctx.stroke(river);
    const roads = data.edges.map(([from, to]) => [data.points[from], data.points[to]].map((p) => [p.x, p.y]));
    for (const road of roads) this.line(road, this.palette.roadShadow, 4.2);
    for (const road of roads) this.line(road, this.palette.road, 2.6);
  }

  paint(data, plan, {before, selectedVan, locale, second, incident, baseline}) {
    if (!data) return;
    const {width, height} = this;
    if (!width || !height) return;
    const ctx = this.ctx;
    const pixelRatio = window.devicePixelRatio;
    const density = Math.min(2, pixelRatio);
    const pixelsWide = Math.round(width * density);
    const pixelsHigh = Math.round(height * density);
    if (this.canvas.width !== pixelsWide) this.canvas.width = pixelsWide;
    if (this.canvas.height !== pixelsHigh) this.canvas.height = pixelsHigh;
    ctx.resetTransform();
    const sx = width / 990;
    const mapHeight = Math.min(height, 65 + width * 0.72);
    const sy = mapHeight / 540;
    const offsetY = (height - mapHeight) / 2;
    ctx.fillStyle = this.palette.paper;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(density * sx, 0, 0, density * sy, 0, density * offsetY);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    this.backdrop(data);

    ctx.setTransform(density, 0, 0, density, 0, density * offsetY);
    const routes = before ? [] : plan?.routes || [];
    const detours = new Map();
    if (incident) {
      for (const route of routes.filter((item) => incident.changedVans.includes(item.vehicle))) {
        const original = baseline.routes.find((item) => item.vehicle === route.vehicle);
        const previous = remainingEdges(original, incident.eventSecond);
        const added = remainingEdges(route, incident.eventSecond);
        for (const edge of previous) added.delete(edge);
        detours.set(route.vehicle, added);
      }
    }
    const showDetour = this.routes(data.points, routes, sx, sy, selectedVan, detours);
    if (incident) this.closure(data, incident.blockedRoad, sx, sy);
    this.districts(data.points, plan?.zones || [], sx, sy, width, before, locale);
    const markers = !before && second > 0 ? this.vehicles(data.points, routes, sx, sy, second, selectedVan) : [];
    this.positionNumbers(markers, offsetY, pixelRatio);
    return showDetour;
  }

  closure(data, blockedRoad, sx, sy) {
    const points = data.edges[blockedRoad].map((node) => [data.points[node].x * sx, data.points[node].y * sy]);
    this.line(points, this.palette.paper, 10);
    this.line(points, this.palette.closed, 4, [7, 5]);
    const [[ax, ay], [bx, by]] = points;
    const x = (ax + bx) / 2, y = (ay + by) / 2;
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, 2 * Math.PI);
    ctx.fillStyle = "#b93a50";
    ctx.fill();
    ctx.strokeStyle = "#ffe4e6";
    ctx.lineWidth = 1.6;
    ctx.stroke();
    this.line([[x - 3.5, y], [x + 3.5, y]], "#fff", 2);
  }

  vehicles(points, routes, sx, sy, second, selectedVan) {
    const positions = [];
    for (const route of routes) {
      if (second >= route.seconds) continue;
      const nextStop = route.stops.findIndex((item) => item.seconds > second);
      if (nextStop === -1) continue;
      const stop = route.stops[nextStop];
      const completed = route.stops[nextStop - 1];
      let position = points[stop.node];
      let edge;
      let remaining = second - (stop.arrivalSeconds - stop.driveSeconds);
      if (remaining < 0) position = points[stop.path[0]];
      else {
        for (const [index, duration] of stop.edgeSeconds.entries()) {
          if (remaining < duration) {
            const from = stop.path[index], to = stop.path[index + 1];
            const start = points[from], end = points[to];
            edge = from + ":" + to;
            const fraction = remaining / duration;
            position = {x: start.x + (end.x - start.x) * fraction, y: start.y + (end.y - start.y) * fraction};
            break;
          }
          remaining -= duration;
        }
      }
      const readyBefore = completed?.ready ?? 0;
      const depletedBefore = completed?.depleted ?? 0;
      // Animate the load only during service, using simulation time so scrubbing is consistent.
      const progress = second > stop.arrivalSeconds
        ? (second - stop.arrivalSeconds) / (stop.seconds - stop.arrivalSeconds) : 0;
      positions.push({
        vehicle: route.vehicle, x: position.x, y: position.y, edge, capacity: route.capacity,
        ready: readyBefore + (stop.ready - readyBefore) * progress,
        depleted: depletedBefore + (stop.depleted - depletedBefore) * progress,
      });
    }

    const ctx = this.ctx;
    const markers = [];
    for (const members of vehicleMarkerGroups(positions)) {
      const count = members.length;
      const x = (members.reduce((sum, mark) => sum + mark.x, 0) / count) * sx;
      const y = (members.reduce((sum, mark) => sum + mark.y, 0) / count) * sy;
      if (count === 1) {
        markers.push(this.vehicleLoad(members[0], x - 13, y - 13, 26, 26, selectedVan));
        continue;
      }

      const size = count === 2 ? 40 : count <= 4 ? 50 : 56;
      const left = x - size / 2, top = y - size / 2;
      ctx.beginPath();
      ctx.roundRect(left, top, size, size, 7);
      ctx.fillStyle = this.palette.paper;
      ctx.fill();
      ctx.strokeStyle = this.palette.focus;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const columns = count === 4 ? 2 : Math.min(count, 3);
      const rows = Math.ceil(count / columns);
      const inset = 3, gap = 2;
      const width = (size - 2 * inset - (columns - 1) * gap) / columns;
      const height = (size - 2 * inset - (rows - 1) * gap) / rows;
      members.sort((a, b) => a.vehicle - b.vehicle).forEach((mark, index) => {
        const col = index % columns, row = Math.floor(index / columns);
        markers.push(this.vehicleLoad(mark, left + inset + col * (width + gap), top + inset + row * (height + gap),
          width, height, selectedVan));
      });
    }
    return markers;
  }

  positionNumbers(markers, offsetY, density) {
    const snap = (value) => Math.round(value * density) / density + "px";
    for (const [index, label] of this.numbers.entries()) {
      const marker = markers.find(({vehicle}) => vehicle === index + 1);
      label.hidden = !marker;
      if (!marker) continue;
      label.classList.toggle("compact", marker.width < 20);
      label.style.left = snap(marker.x);
      label.style.top = snap(marker.y + offsetY);
    }
  }

  vehicleLoad({vehicle, ready, depleted, capacity}, x, y, width, height, selectedVan) {
    const ctx = this.ctx;
    const readyHeight = height * ready / capacity;
    const depletedHeight = height * depleted / capacity;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, 4);
    ctx.save();
    ctx.clip();
    ctx.fillStyle = this.palette.loadEmpty;
    ctx.fillRect(x, y, width, height);
    ctx.fillStyle = this.palette.loadReady;
    ctx.fillRect(x, y + height - readyHeight, width, readyHeight);
    ctx.fillStyle = this.palette.loadDepleted;
    ctx.fillRect(x, y + height - readyHeight - depletedHeight, width, depletedHeight);
    ctx.restore();

    ctx.strokeStyle = vehicle === selectedVan ? this.palette.focus : this.palette.routes[vehicle - 1];
    ctx.lineWidth = 1.5;
    ctx.stroke();
    return {vehicle, x: x + width / 2, y: y + height / 2, width};
  }

  routes(points, routes, sx, sy, selectedVan, detours) {
    const ordered = [...routes].sort((a, b) => Number(a.vehicle === selectedVan) - Number(b.vehicle === selectedVan));
    let showDetour = false;
    for (const route of ordered) {
      const focused = route.vehicle === selectedVan;
      const muted = selectedVan && !focused;
      const traversed = new Set();
      for (let index = 1; index < route.path.length; index++) {
        const key = edgeKey(route.path[index - 1], route.path[index]);
        if (traversed.has(key)) continue;
        traversed.add(key);
        const [start, end] = key.split(":").map(Number);
        const a = points[start], b = points[end];
        const ax = a.x * sx, ay = a.y * sy, bx = b.x * sx, by = b.y * sy;
        const extent = Math.hypot(bx - ax, by - ay);
        if (!extent) continue;
        const offset = routes.length > 1 && !focused ? (route.vehicle - 3) * 2.8 : 0;
        const x = offset * (ay - by) / extent;
        const y = offset * (bx - ax) / extent;
        const segment = [[ax + x, ay + y], [bx + x, by + y]];
        const detour = !muted && detours.get(route.vehicle)?.has(key);
        showDetour ||= Boolean(detour);
        const color = detour ? this.palette.warning : focused ? this.palette.focus : this.palette.routes[route.vehicle - 1];
        const width = focused ? 4.5 : 3;
        this.ctx.globalAlpha = muted ? 0.38 : 1;
        this.line(segment, this.palette.paper, width + 3);
        this.line(segment, color, width, detour ? [6, 4] : focused ? [] : routeDashes[route.vehicle - 1]);
      }
    }
    this.ctx.globalAlpha = 1;
    return showDetour;
  }

  districts(points, values, sx, sy, width, before, locale) {
    const ctx = this.ctx;
    const zones = new Map(values.map((zone) => [zone.node, zone]));
    const compact = width < 540;
    const markers = [];
    for (const [index, point] of points.entries()) {
      if (!point.short) continue;
      const x = point.x * sx, y = point.y * sy;
      const zone = zones.get(index);
      const unmet = zone ? Math.max(0, zone.demand - (before ? zone.before : zone.after)) : 0;
      const label = locale === "ru" ? (index ? point.nameRu : "База") : point.short;
      ctx.beginPath();
      if (!index) ctx.roundRect(x - 7, y - 7, 14, 14, 3);
      else ctx.arc(x, y, unmet ? (compact ? 8 : 10) : 5.4, 0, 2 * Math.PI);
      ctx.fillStyle = !index ? this.palette.depot : !zone ? this.palette.noData : unmet ? this.palette.unmet : this.palette.covered;
      ctx.fill();
      ctx.strokeStyle = this.palette.paper;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      if (unmet) {
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `700 ${unmet > 99 ? 8 : 9}px sans-serif`;
        ctx.fillStyle = "#fff";
        ctx.fillText(unmet > 99 ? "99+" : String(unmet), x, y, 17);
      }
      if (!compact || smallMapLabels.has(index)) markers.push({index, x, y, label});
    }
    for (const {index, x, y, label} of markers) {
      const above = compact && (index === 1 || index === 4 || index === 7);
      const left = leftLabels.has(index);
      ctx.textAlign = above ? "center" : left ? "right" : "left";
      ctx.textBaseline = "middle";
      ctx.font = `650 ${compact ? 10 : 12}px "Inter Tight", "Golos", sans-serif`;
      ctx.strokeStyle = this.palette.paper;
      ctx.lineWidth = 3.8;
      ctx.fillStyle = this.palette.label;
      const labelX = x + (above ? 0 : left ? -11 : 11);
      const lift = above || index === 5 || index === 8;
      const labelY = y + (lift ? -14 : 0);
      ctx.strokeText(label, labelX, labelY);
      ctx.fillText(label, labelX, labelY);
    }
  }
}
