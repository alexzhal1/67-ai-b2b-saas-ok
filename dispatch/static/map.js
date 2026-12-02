"use strict";

const routeColors = ["#1558b0", "#843b94", "#127263", "#a95618", "#683c42"];
const routeDashes = [[], [8, 4], [2, 4], [9, 3, 2, 3], [6, 2, 2, 2]];
const leftLabels = new Set([3, 6, 8, 11]);
const smallMapLabels = new Set([0, 1, 3, 4, 7, 8, 9]);

class DispatchMap {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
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
    ctx.fillStyle = "#e8edf5";
    ctx.fillRect(0, 0, 990, 540);

    const parks = [
      "M0 12 L155 10 Q211 10 236 51 L197 100 L0 116 Z",
      "M423 527 L477 439 L517 403 L573 409 L602 485 L561 540 Z",
      "M762 426 L791 353 L847 356 L886 399 L858 473 L779 504 Z",
      "M460 42 L529 15 L597 53 L595 82 L530 93 L471 76 Z",
    ];
    ctx.fillStyle = "#d8e7e2";
    for (const park of parks) ctx.fill(new Path2D(park));

    const blocks = [
      [18, 128, 184, 386, 26], [177, 76, 446, 310, 30], [385, 142, 607, 372, 29],
      [215, 281, 515, 506, 32], [716, 46, 985, 360, 31], [805, 338, 985, 503, 28],
    ];
    for (const [x0, y0, x1, y1, step] of blocks) {
      for (let y = y0; y < y1; y += step) {
        for (let x = x0; x < x1; x += step + 8) {
          const pattern = (x * 17 + y * 13) % 29;
          if (pattern < 5) continue;
          ctx.fillStyle = pattern % 3 === 0 ? "#d4dfea" : "#dde5ef";
          ctx.fillRect(x + pattern % 8, y + pattern % 5, 13 + pattern % 14, 9 + pattern % 9);
        }
      }
    }

    const river = new Path2D("M655 -24 C605 57 685 111 658 169 C633 225 629 250 650 301 C676 360 679 394 649 434 C617 476 662 525 707 567");
    ctx.strokeStyle = "#f1f3f7";
    ctx.lineWidth = 59;
    ctx.stroke(river);
    ctx.strokeStyle = "#bfd8ee";
    ctx.lineWidth = 43;
    ctx.stroke(river);
    ctx.strokeStyle = "#9ec5e3";
    ctx.lineWidth = 1.5;
    ctx.stroke(river);
    const roads = data.edges.map(([from, to]) => [data.points[from], data.points[to]].map((p) => [p.x, p.y]));
    for (const road of roads) this.line(road, "#c6d1e0", 9);
    for (const road of roads) this.line(road, "#fafbff", 6.5);
  }

  paint(data, plan, {before, selectedVan, locale, second, blocked, eventSecond}) {
    if (!data) return;
    const {width, height} = this;
    if (!width || !height) return;
    const ctx = this.ctx;
    const density = Math.min(2, window.devicePixelRatio);
    this.canvas.width = Math.round(width * density);
    this.canvas.height = Math.round(height * density);
    const sx = width / 990;
    const mapHeight = Math.min(height, 65 + width * 0.72);
    const sy = mapHeight / 540;
    const offsetY = (height - mapHeight) / 2;
    ctx.fillStyle = "#e8edf5";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(density * sx, 0, 0, density * sy, 0, density * offsetY);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    this.backdrop(data);

    ctx.setTransform(density, 0, 0, density, 0, density * offsetY);
    const plannedRoutes = plan?.routes || [];
    const routes = before ? [] : plannedRoutes.filter((route) => !selectedVan || route.vehicle === selectedVan);
    this.routes(data.points, routes, sx, sy, plannedRoutes.length);
    this.districts(data.points, plan?.zones || [], sx, sy, width, before, locale);
    if (!before && blocked !== undefined && second >= eventSecond) {
      const closed = data.edges[blocked].map((node) => [data.points[node].x * sx, data.points[node].y * sy]);
      this.line(closed, "#fff", 8);
      this.line(closed, "#a92326", 4, [7, 5]);
    }
    if (!before && second > 0) this.vehicles(data.points, routes, sx, sy, second);
  }

  vehicles(points, routes, sx, sy, second) {
    const ctx = this.ctx;
    for (const route of routes) {
      if (second >= route.seconds) continue;
      const stop = route.stops.find((item) => item.seconds > second);
      if (!stop) continue;
      let position = points[stop.node];
      let remaining = second - (stop.arrivalSeconds - stop.driveSeconds);
      if (remaining < 0) position = points[stop.path[0]];
      else {
        for (const [index, duration] of stop.edgeSeconds.entries()) {
          if (remaining <= duration) {
            const start = points[stop.path[index]];
            const end = points[stop.path[index + 1]];
            const fraction = remaining / duration;
            position = {x: start.x + (end.x - start.x) * fraction, y: start.y + (end.y - start.y) * fraction};
            break;
          }
          remaining -= duration;
        }
      }
      const x = position.x * sx, y = position.y * sy;
      ctx.beginPath();
      ctx.roundRect(x - 9, y - 9, 18, 18, 5);
      ctx.fillStyle = routeColors[route.vehicle - 1];
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "700 10px sans-serif";
      ctx.fillStyle = "#fff";
      ctx.fillText(String(route.vehicle), x, y);
    }
  }

  routes(points, routes, sx, sy, count) {
    for (const route of routes) {
      const traversed = new Set();
      for (let index = 1; index < route.path.length; index++) {
        const start = Math.min(route.path[index - 1], route.path[index]);
        const end = Math.max(route.path[index - 1], route.path[index]);
        const key = start + ":" + end;
        if (traversed.has(key)) continue;
        traversed.add(key);
        const a = points[start];
        const b = points[end];
        const ax = a.x * sx, ay = a.y * sy, bx = b.x * sx, by = b.y * sy;
        const extent = Math.hypot(bx - ax, by - ay);
        const offset = routes.length > 1 ? (route.vehicle - (count + 1) / 2) * 3.7 : 0;
        const x = offset * (ay - by) / extent;
        const y = offset * (bx - ax) / extent;
        const segment = [[ax + x, ay + y], [bx + x, by + y]];
        this.line(segment, "#fcfdff", routes.length === 1 ? 7.7 : 5.3);
        this.line(segment, routeColors[route.vehicle - 1], routes.length === 1 ? 4.6 : 3, routeDashes[route.vehicle - 1]);
      }
    }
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
      ctx.fillStyle = !index ? "#203c62" : !zone ? "#67778a" : unmet ? "#aa3b20" : "#18725e";
      ctx.fill();
      ctx.strokeStyle = "#fcfdff";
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
      ctx.strokeStyle = "#f5f8fd";
      ctx.lineWidth = 3.8;
      ctx.fillStyle = "#273e58";
      const labelX = x + (above ? 0 : left ? -11 : 11);
      const lift = above || index === 5 || index === 8;
      const labelY = y + (lift ? -14 : 0);
      ctx.strokeText(label, labelX, labelY);
      ctx.fillText(label, labelX, labelY);
    }
  }
}
