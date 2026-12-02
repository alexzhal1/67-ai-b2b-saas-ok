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
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
  }

  readPalette() {
    const styles = getComputedStyle(this.canvas);
    const color = (name) => styles.getPropertyValue("--" + name).trim();
    this.palette = {
      paper: color("map-paper"), park: color("map-park"), river: color("map-river"),
      road: color("map-road"), roadShadow: color("map-road-shadow"), label: color("map-label"),
      unmet: color("map-unmet"), markerText: color("map-marker-text"),
      covered: color("cover"), depot: color("deep"), noData: color("no-data"),
      closed: color("shortage"), warning: color("warning"), focus: color("accent"),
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
    for (const road of roads) this.line(road, this.palette.roadShadow, 3.2);
    for (const road of roads) this.line(road, this.palette.road, 1.6);
  }

  paint(data, plan, {before, selectedVan, locale, second, incident, baseline}) {
    if (!data) return;
    const {width, height} = this;
    if (!width || !height) return;
    const ctx = this.ctx;
    const density = Math.min(2, window.devicePixelRatio);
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
    if (!before && second > 0) this.vehicles(data.points, routes, sx, sy, second, selectedVan);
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
      const stop = route.stops.find((item) => item.seconds > second);
      if (!stop) continue;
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
      positions.push({vehicle: route.vehicle, x: position.x, y: position.y, edge});
    }

    const ctx = this.ctx;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "700 11px sans-serif";
    for (const members of vehicleMarkerGroups(positions)) {
      const count = members.length;
      const vehicles = members.map(({vehicle}) => vehicle).sort((a, b) => a - b);
      const px = (members.reduce((sum, mark) => sum + mark.x, 0) / count) * sx;
      const py = (members.reduce((sum, mark) => sum + mark.y, 0) / count) * sy;
      const size = count === 1 ? 18 : count === 2 ? 30 : 36;
      const group = count > 1;
      const highlighted = vehicles.includes(selectedVan);
      ctx.beginPath();
      ctx.roundRect(px - size / 2, py - size / 2, size, size, group ? 7 : 5);
      ctx.fillStyle = group || highlighted ? this.palette.focus : this.palette.routes[vehicles[0] - 1];
      ctx.fill();
      ctx.strokeStyle = this.palette.paper;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = this.palette.markerText;
      if (vehicles.length <= 3) {
        ctx.fillText(vehicles.join("·"), px, py);
      } else {
        const firstRow = Math.ceil(vehicles.length / 2);
        ctx.fillText(vehicles.slice(0, firstRow).join("·"), px, py - 6);
        ctx.fillText(vehicles.slice(firstRow).join("·"), px, py + 6);
      }
    }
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
      ctx.font = `650 ${compact ? 9 : 11}px "Golos", sans-serif`;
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
