// Canvas renderer with a printed-tourist-map aesthetic: cream paper,
// cased streets, curved street-name labels that repeat along long streets
// and reflow with zoom, one-way chevrons, hazard-striped closures, plus
// ambient schematic traffic and elevated A/B map pins with edge pointers.

import { canTraverse } from './graph.js';

const STYLE = {
  paper: '#f5edd8',
  graticule: 'rgba(112, 134, 150, 0.13)',
  water: '#aecfdd',
  waterEdge: '#8db4c6',
  green: '#c5d8a6',
  greenEdge: '#a9c187',
  casing: { major: '#c0955a', mid: '#c4ad84', minor: '#c9b491', ped: '#cdbb9d' },
  fill: { major: '#f6d488', mid: '#fffaf0', minor: '#fffaf0', ped: '#f3ead6' },
  widthM: { major: 15, mid: 12, minor: 9, ped: 7 },
  label: { major: '#574a2f', mid: '#5a5244', minor: '#6a6253', ped: '#7a7263' },
  // label visibility, as a fraction of the fitted "whole map" zoom
  labelMinZoom: { major: 0, mid: 0.45, minor: 0.7, ped: 0.85 },
  route: '#d64f33',
  parRoute: '#3a6ea5',
  start: '#2e7d6b',
  goal: '#c93f24',
  chevron: 'rgba(96, 84, 60, 0.65)',
  ink: '#33302a',
};

// Ambient traffic. Schematic silhouettes — proportions read the type at a
// glance, colours sit inside the map palette. Sizes in metres (L × W).
const VEHICLES = {
  car: { len: 4.6, wid: 2.0, speed: 9, colors: ['#9c5a43', '#5f7d6e', '#6b7f9e', '#b0894a', '#7a6a8a'] },
  bus: { len: 11, wid: 2.7, speed: 6.5, colors: ['#a83118', '#2e6d5e'] },
  moto: { len: 2.2, wid: 0.95, speed: 12, colors: ['#43403a', '#5a4030'] },
  bike: { len: 1.7, wid: 0.8, speed: 4.5, colors: ['#3f6f4f', '#86603a'] },
};
const TRAFFIC_COUNT = 80;
const TRAFFIC_MIN_ZOOM = 0.45;

const LABEL_FONT = {
  major: '600 13px "Archivo Narrow", "Arial Narrow", sans-serif',
  mid: '500 12px "Archivo Narrow", "Arial Narrow", sans-serif',
  minor: '500 11.5px "Archivo Narrow", "Arial Narrow", sans-serif',
  ped: 'italic 500 11px "Archivo Narrow", "Arial Narrow", sans-serif',
};
const POLY_FONT = 'italic 600 12.5px Fraunces, Georgia, serif';

export class MapRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cam = { x: 0, y: 0, z: 0.4 };
    this.follow = true;
    this.world = null;
    this.minZ = 0.05;
    this.maxZ = 6;
    this.resize();
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const { clientWidth: w, clientHeight: h } = this.canvas;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.dpr = dpr;
    this.w = w;
    this.h = h;
  }

  setWorld(world) {
    this.world = world;
    const { minX, minY, maxX, maxY } = world.bounds;
    this.fitZ = Math.min(this.w / (maxX - minX), this.h / (maxY - minY)) * 0.92;
    this.minZ = this.fitZ * 0.55;
    this.maxZ = this.fitZ * 9;
    this.cam = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: this.fitZ };
    this.lastTime = null;
    this.spawnTraffic();
  }

  fitTo(points, pad = 1.45) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const z = Math.min(this.w / ((maxX - minX) * pad + 1), this.h / ((maxY - minY) * pad + 1));
    this.cam.x = (minX + maxX) / 2;
    this.cam.y = (minY + maxY) / 2;
    this.cam.z = Math.min(Math.max(z, this.minZ), this.maxZ);
  }

  toScreen(x, y) {
    return [
      (x - this.cam.x) * this.cam.z + this.w / 2,
      (y - this.cam.y) * this.cam.z + this.h / 2,
    ];
  }

  toWorld(sx, sy) {
    return [
      (sx - this.w / 2) / this.cam.z + this.cam.x,
      (sy - this.h / 2) / this.cam.z + this.cam.y,
    ];
  }

  zoomAt(sx, sy, factor) {
    const [wx, wy] = this.toWorld(sx, sy);
    this.cam.z = Math.min(Math.max(this.cam.z * factor, this.minZ), this.maxZ);
    const [nx, ny] = this.toWorld(sx, sy);
    this.cam.x += wx - nx;
    this.cam.y += wy - ny;
  }

  pan(dx, dy) {
    this.cam.x -= dx / this.cam.z;
    this.cam.y -= dy / this.cam.z;
    this.follow = false;
  }

  visible(bbox, margin = 60) {
    const [x0, y0] = this.toScreen(bbox.minX, bbox.minY);
    const [x1, y1] = this.toScreen(bbox.maxX, bbox.maxY);
    return x1 > -margin && x0 < this.w + margin && y1 > -margin && y0 < this.h + margin;
  }

  render(game, time) {
    const { ctx, world } = this;
    if (!world) return;

    const dt = this.lastTime == null ? 0 : Math.min(0.05, Math.max(0, time - this.lastTime));
    this.lastTime = time;
    this.updateTraffic(dt);

    if (this.follow && game) {
      const [px, py] = game.playerPos(time);
      this.cam.x += (px - this.cam.x) * 0.06;
      this.cam.y += (py - this.cam.y) * 0.06;
    }

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = STYLE.paper;
    ctx.fillRect(0, 0, this.w, this.h);

    this.drawGraticule(ctx);
    this.drawPolys(ctx);
    this.drawStreets(ctx, game);
    if (game) this.drawClosures(ctx, game);
    this.drawTraffic(ctx);
    if (game) {
      if (game.revealPar) this.drawParRoute(ctx, game);
      this.drawRoute(ctx, game, time);
      this.drawOnewayArrows(ctx, game);
    }
    this.drawLabels(ctx);
    if (game) this.drawMarkers(ctx, game, time);
  }

  drawGraticule(ctx) {
    const stepM = 250;
    const step = stepM * this.cam.z;
    if (step < 26) return;
    const [ox] = this.toScreen(0, 0);
    const [, oy] = this.toScreen(0, 0);
    ctx.strokeStyle = STYLE.graticule;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = ox % step; x < this.w; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.h);
    }
    for (let y = oy % step; y < this.h; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(this.w, y);
    }
    ctx.stroke();
  }

  drawPolys(ctx) {
    for (const kind of ['water', 'green']) {
      for (const p of this.world.polys) {
        if (p.kind !== kind || !this.visible(p.bbox)) continue;
        ctx.beginPath();
        for (let i = 0; i < p.pts.length; i++) {
          const [x, y] = this.toScreen(p.pts[i][0], p.pts[i][1]);
          i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = kind === 'water' ? STYLE.water : STYLE.green;
        ctx.strokeStyle = kind === 'water' ? STYLE.waterEdge : STYLE.greenEdge;
        ctx.lineWidth = 1;
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  edgeWidth(cls) {
    return Math.min(Math.max(STYLE.widthM[cls] * this.cam.z, 1.6), 30);
  }

  strokeEdge(ctx, edge) {
    ctx.beginPath();
    for (let i = 0; i < edge.pts.length; i++) {
      const [x, y] = this.toScreen(edge.pts[i][0], edge.pts[i][1]);
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke();
  }

  drawStreets(ctx, game) {
    const order = ['ped', 'minor', 'mid', 'major'];
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // casings
    for (const cls of order) {
      ctx.strokeStyle = STYLE.casing[cls];
      ctx.lineWidth = this.edgeWidth(cls) + 2.4;
      for (const e of this.world.edges) {
        if (e.dead || e.cls !== cls) continue;
        this.strokeEdge(ctx, e);
      }
    }
    // fills
    for (const cls of order) {
      ctx.strokeStyle = STYLE.fill[cls];
      ctx.lineWidth = this.edgeWidth(cls);
      for (const e of this.world.edges) {
        if (e.dead || e.cls !== cls) continue;
        this.strokeEdge(ctx, e);
      }
    }
    // hover preview of the candidate edge
    if (game && game.hover && game.state === 'playing') {
      const { edge, legal } = game.hover;
      ctx.strokeStyle = legal ? 'rgba(214, 79, 51, 0.35)' : 'rgba(120, 40, 30, 0.25)';
      ctx.lineWidth = this.edgeWidth(edge.cls) + 1;
      this.strokeEdge(ctx, edge);
    }
  }

  drawClosures(ctx, game) {
    if (game.level < 3) return;
    for (const e of this.world.edges) {
      if (!e.closed) continue;
      ctx.strokeStyle = 'rgba(43, 41, 38, 0.4)';
      ctx.lineWidth = this.edgeWidth(e.cls) * 0.55;
      ctx.setLineDash([5, 7]);
      this.strokeEdge(ctx, e);
      ctx.setLineDash([]);
      this.drawHazardBar(ctx, e);
    }
  }

  drawHazardBar(ctx, edge) {
    const { pt, angle } = pointAlong(edge.pts, edge.len / 2);
    const [x, y] = this.toScreen(pt[0], pt[1]);
    const lw = Math.min(30, Math.max(18, this.edgeWidth(edge.cls) * 2.2));
    const lh = Math.max(7, lw * 0.32);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = '#e8b73d';
    ctx.strokeStyle = STYLE.ink;
    ctx.lineWidth = 1.4;
    roundRect(ctx, -lw / 2, -lh / 2, lw, lh, 2);
    ctx.fill();
    ctx.save();
    roundRect(ctx, -lw / 2, -lh / 2, lw, lh, 2);
    ctx.clip();
    ctx.strokeStyle = STYLE.ink;
    ctx.lineWidth = lh * 0.55;
    ctx.beginPath();
    for (let sx = -lw / 2 - lh; sx < lw / 2 + lh; sx += lh * 1.25) {
      ctx.moveTo(sx, lh);
      ctx.lineTo(sx + lh, -lh);
    }
    ctx.stroke();
    ctx.restore();
    roundRect(ctx, -lw / 2, -lh / 2, lw, lh, 2);
    ctx.stroke();
    ctx.restore();
  }

  drawOnewayArrows(ctx, game) {
    if (game.level < 2 || this.cam.z < 0.3) return;
    const spacing = 95;
    ctx.strokeStyle = STYLE.chevron;
    ctx.lineCap = 'round';
    for (const e of this.world.edges) {
      if (e.dead || !e.ow || e.closed) continue;
      const screenLen = e.len * this.cam.z;
      if (screenLen < 34) continue;
      const size = Math.min(5.5, Math.max(3, this.edgeWidth(e.cls) * 0.32));
      ctx.lineWidth = Math.max(1.4, size * 0.42);
      const count = Math.max(1, Math.floor(screenLen / spacing));
      for (let k = 0; k < count; k++) {
        const d = (e.len * (k + 0.5)) / count;
        const { pt, angle } = pointAlong(e.pts, d);
        const [x, y] = this.toScreen(pt[0], pt[1]);
        const a = e.ow === 1 ? angle : angle + Math.PI;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(a);
        ctx.beginPath();
        ctx.moveTo(-size * 0.6, -size);
        ctx.lineTo(size * 0.6, 0);
        ctx.lineTo(-size * 0.6, size);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  drawRoute(ctx, game, time) {
    const edges = game.routeEdges();
    if (!edges.length && !game.anim) return;
    ctx.strokeStyle = STYLE.route;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = 0.85;
    for (const e of edges) {
      ctx.lineWidth = Math.max(3.5, this.edgeWidth(e.cls) * 0.42);
      this.strokeEdge(ctx, e);
    }
    // partially-travelled edge during the move animation
    const partial = game.animPartial(time);
    if (partial && partial.pts.length > 1) {
      ctx.lineWidth = Math.max(3.5, this.edgeWidth(partial.cls) * 0.42);
      ctx.beginPath();
      for (let i = 0; i < partial.pts.length; i++) {
        const [x, y] = this.toScreen(partial.pts[i][0], partial.pts[i][1]);
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  drawParRoute(ctx, game) {
    ctx.strokeStyle = STYLE.parRoute;
    ctx.lineCap = 'round';
    ctx.setLineDash([1, 9]);
    ctx.lineWidth = 4;
    for (const ei of game.challenge.parPath) {
      this.strokeEdge(ctx, this.world.edges[ei]);
    }
    ctx.setLineDash([]);
  }

  // ---- ambient traffic -----------------------------------------------

  spawnTraffic() {
    this.traffic = [];
    const edges = this.world.edges.filter((e) => !e.dead && e.cls !== 'ped');
    if (!edges.length) return;
    // weight by road class so avenues and high streets carry more traffic
    const classW = { major: 4, mid: 2, minor: 1 };
    const cum = [];
    let total = 0;
    for (const e of edges) {
      total += classW[e.cls] || 1;
      cum.push(total);
    }
    const pickEdge = () => {
      const r = Math.random() * total;
      let lo = 0;
      let hi = cum.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      return edges[lo];
    };

    const types = Object.keys(VEHICLES);
    const weights = { car: 0.5, bike: 0.22, moto: 0.16, bus: 0.12 };
    for (let i = 0; i < TRAFFIC_COUNT; i++) {
      const type = weightedPick(types, weights);
      const spec = VEHICLES[type];
      const edge = pickEdge();
      this.traffic.push({
        type,
        edge,
        fromId: Math.random() < 0.5 ? edge.a : edge.b,
        t: Math.random(),
        speed: spec.speed * (0.8 + Math.random() * 0.4),
        color: spec.colors[(Math.random() * spec.colors.length) | 0],
      });
    }
  }

  updateTraffic(dt) {
    if (!this.traffic || !dt) return;
    for (const a of this.traffic) {
      let guard = 0;
      a.t += (a.speed * dt) / a.edge.len;
      while (a.t >= 1 && guard++ < 4) {
        const arrived = a.fromId === a.edge.a ? a.edge.b : a.edge.a;
        const next = this.pickNextEdge(arrived, a.edge);
        if (!next) {
          // dead end with nowhere legal to go: turn around
          a.fromId = arrived;
          a.t = a.t - 1;
          break;
        }
        a.edge = next;
        a.fromId = arrived;
        a.t -= 1;
      }
      if (a.t >= 1) a.t = 0.999;
    }
  }

  pickNextEdge(nodeId, prevEdge) {
    const node = this.world.nodes.get(nodeId);
    if (!node) return null;
    const out = [];
    for (const ei of node.edges) {
      const e = this.world.edges[ei];
      if (e.dead || e.closed) continue;
      if (!canTraverse(e, nodeId, 2)) continue; // obey one-ways for realism
      out.push(e);
    }
    if (!out.length) return null;
    const fwd = out.filter((e) => e.i !== prevEdge.i);
    const pool = fwd.length ? fwd : out;
    return pool[(Math.random() * pool.length) | 0];
  }

  drawTraffic(ctx) {
    if (!this.traffic || this.cam.z < TRAFFIC_MIN_ZOOM) return;
    const z = this.cam.z;
    for (const a of this.traffic) {
      const spec = VEHICLES[a.type];
      const pts = a.fromId === a.edge.a ? a.edge.pts : sliceReverse(a.edge.pts);
      const { pt, angle } = pointAlong(pts, a.t * a.edge.len);
      const [sx, sy] = this.toScreen(pt[0], pt[1]);
      if (sx < -20 || sx > this.w + 20 || sy < -20 || sy > this.h + 20) continue;

      const L = Math.max(spec.len * z, a.type === 'bus' ? 6 : 3);
      const W = Math.max(spec.wid * z, 1.8);
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(angle);
      // soft ground shadow
      ctx.fillStyle = 'rgba(51, 48, 42, 0.16)';
      roundRect(ctx, -L / 2 + 0.6, -W / 2 + 1.1, L, W, Math.min(W / 2, 2));
      ctx.fill();
      // body
      ctx.fillStyle = a.color;
      roundRect(ctx, -L / 2, -W / 2, L, W, Math.min(W / 2, 2));
      ctx.fill();
      if (L > 7) {
        ctx.strokeStyle = 'rgba(30, 28, 24, 0.4)';
        ctx.lineWidth = 0.6;
        ctx.stroke();
      }
      // type hints, only when big enough to read
      if (L > 9) {
        if (a.type === 'bus') {
          // roof line + a front cab tick
          ctx.strokeStyle = 'rgba(255, 250, 240, 0.4)';
          ctx.lineWidth = Math.max(0.8, W * 0.18);
          ctx.beginPath();
          ctx.moveTo(-L / 2 + L * 0.18, 0);
          ctx.lineTo(L / 2 - L * 0.14, 0);
          ctx.stroke();
        } else if (a.type === 'car') {
          // windscreen tick toward the front
          ctx.fillStyle = 'rgba(20, 30, 40, 0.32)';
          roundRect(ctx, L * 0.04, -W / 2 + W * 0.2, L * 0.26, W * 0.6, 1);
          ctx.fill();
        }
      }
      // rider dot for two-wheelers
      if ((a.type === 'moto' || a.type === 'bike') && L > 4) {
        ctx.fillStyle = 'rgba(40, 36, 30, 0.7)';
        ctx.beginPath();
        ctx.arc(-L * 0.1, 0, Math.max(0.9, W * 0.45), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  drawMarkers(ctx, game, time) {
    const nodeXY = (id) => {
      const n = this.world.nodes.get(id);
      return this.toScreen(n.x, n.y);
    };
    const nodePt = (id) => {
      const n = this.world.nodes.get(id);
      return [n.x, n.y];
    };

    // legal next intersections: breathing rings
    if (game.state === 'playing' && !game.anim) {
      const r = 5.5 + Math.sin(time * 4.2) * 1.6;
      for (const { to } of game.legalNext()) {
        const [x, y] = nodeXY(to);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(214, 79, 51, 0.75)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, 2.1, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(214, 79, 51, 0.55)';
        ctx.fill();
      }
    }

    // player dot (drawn under the pins)
    const [px, py] = this.toScreen(...game.playerPos(time));
    ctx.beginPath();
    ctx.arc(px, py, 11 + Math.sin(time * 5) * 1.2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(214, 79, 51, 0.18)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(px, py, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = STYLE.route;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#fffaf0';
    ctx.stroke();

    // A (start) and B (destination): elevated pins when on-screen, otherwise
    // an arrow at the screen edge pointing the way — so they're never lost
    this.drawWaypoint(ctx, nodePt(game.challenge.start), 'A', STYLE.start, '46, 125, 107', time);
    this.drawWaypoint(ctx, nodePt(game.challenge.goal), 'B', STYLE.goal, '201, 63, 36', time);
  }

  drawWaypoint(ctx, worldPt, letter, color, rgb, time) {
    const [sx, sy] = this.toScreen(worldPt[0], worldPt[1]);
    const m = 48;
    const insetX = this.w / 2 - m;
    const insetY = this.h / 2 - m;
    if (Math.abs(sx - this.w / 2) <= insetX && Math.abs(sy - this.h / 2) <= insetY) {
      this.drawPin(ctx, sx, sy, letter, color, rgb, time);
    } else {
      this.drawEdgePointer(ctx, sx, sy, letter, color, time);
    }
  }

  drawPin(ctx, x, y, letter, color, rgb, time) {
    const r = 11;
    const cy = y - 23; // head sits above the point so the player dot can't hide it

    // expanding attention pulse at the point
    const ph = (time % 1.6) / 1.6;
    ctx.beginPath();
    ctx.arc(x, y, 5 + ph * 15, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(${rgb}, ${(1 - ph) * 0.5})`;
    ctx.lineWidth = 2;
    ctx.stroke();

    // ground shadow
    ctx.fillStyle = 'rgba(51, 48, 42, 0.2)';
    ctx.beginPath();
    ctx.ellipse(x, y, 4, 1.8, 0, 0, Math.PI * 2);
    ctx.fill();

    // teardrop body: tail triangle + head circle
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - r * 0.52, cy + r * 0.5);
    ctx.lineTo(x + r * 0.52, cy + r * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, Math.PI * 2);
    ctx.fill();

    // white outline
    ctx.strokeStyle = '#fffaf0';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(x - r * 0.52, cy + r * 0.5);
    ctx.lineTo(x, y);
    ctx.lineTo(x + r * 0.52, cy + r * 0.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#fffaf0';
    ctx.font = '700 12px Archivo, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letter, x, cy + 0.5);
  }

  drawEdgePointer(ctx, sx, sy, letter, color, time) {
    const m = 48;
    const insetX = this.w / 2 - m;
    const insetY = this.h / 2 - m;
    let dx = sx - this.w / 2;
    let dy = sy - this.h / 2;
    if (dx === 0 && dy === 0) dy = -1;
    const scale = Math.min(
      insetX / Math.max(Math.abs(dx), 1e-3),
      insetY / Math.max(Math.abs(dy), 1e-3)
    );
    const ex = this.w / 2 + dx * scale;
    const ey = this.h / 2 + dy * scale;
    const ang = Math.atan2(dy, dx);
    const bob = Math.sin(time * 4) * 1.2;

    ctx.save();
    ctx.translate(ex + Math.cos(ang) * bob, ey + Math.sin(ang) * bob);
    // outward arrow
    ctx.save();
    ctx.rotate(ang);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(20, 0);
    ctx.lineTo(9, -7);
    ctx.lineTo(9, 7);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    // badge
    ctx.beginPath();
    ctx.arc(0, 0, 13, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fffaf0';
    ctx.stroke();
    ctx.fillStyle = '#fffaf0';
    ctx.font = '700 13px Archivo, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letter, 0, 0.5);
    ctx.restore();
  }

  // ---- street name labels --------------------------------------------

  drawLabels(ctx) {
    const placed = [];
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    const chains = this.world.chains;
    const byPriority = ['major', 'mid', 'minor', 'ped'];
    for (const cls of byPriority) {
      if (this.cam.z < STYLE.labelMinZoom[cls] * this.fitZ) continue;
      ctx.font = LABEL_FONT[cls];
      ctx.fillStyle = STYLE.label[cls];
      for (const chain of chains) {
        if (chain.cls !== cls || !this.visible(chain.bbox, 160)) continue;
        this.labelChain(ctx, chain, placed);
      }
    }

    ctx.font = POLY_FONT;
    for (const p of this.world.polys) {
      if (!p.name || !this.visible(p.bbox, 0)) continue;
      const areaPx =
        (p.bbox.maxX - p.bbox.minX) * (p.bbox.maxY - p.bbox.minY) * this.cam.z * this.cam.z;
      if (areaPx < 5200) continue;
      const [cx, cy] = this.toScreen(
        (p.bbox.minX + p.bbox.maxX) / 2,
        (p.bbox.minY + p.bbox.maxY) / 2
      );
      const w = ctx.measureText(p.name).width;
      const box = { x: cx - w / 2, y: cy - 8, w, h: 16 };
      if (collides(box, placed)) continue;
      placed.push(box);
      ctx.save();
      ctx.textAlign = 'center';
      ctx.strokeStyle = 'rgba(245, 237, 216, 0.85)';
      ctx.lineWidth = 3;
      ctx.fillStyle = p.kind === 'water' ? '#4a7c96' : '#5d7c43';
      ctx.strokeText(p.name, cx, cy);
      ctx.fillText(p.name, cx, cy);
      ctx.restore();
    }
  }

  labelChain(ctx, chain, placed) {
    const text = chain.cls === 'major' ? chain.name.toUpperCase() : chain.name;
    const spc = chain.cls === 'major' ? 1.1 : 0.5; // letter tracking, px
    let textW = 0;
    const charW = [];
    for (const ch of text) {
      const w = ctx.measureText(ch).width;
      charW.push(w);
      textW += w + spc;
    }

    const worldLen = polyLen(chain.pts);
    const screenLen = worldLen * this.cam.z;
    if (screenLen < textW + 18) return;

    // anchors fixed in world arc-length => labels stay put while panning,
    // and long streets repeat their name roughly every 420 screen px
    const spacingW = 420 / this.cam.z;
    const anchors = [];
    if (screenLen < 420 + textW) {
      anchors.push(worldLen / 2);
    } else {
      for (let s = spacingW * 0.5; s < worldLen - (textW / this.cam.z) * 0.5; s += spacingW) {
        anchors.push(s);
      }
    }

    const cum = cumLengths(chain.pts);
    for (const anchorW of anchors) {
      this.placeLabel(ctx, chain.pts, cum, worldLen, anchorW, text, charW, spc, textW, placed);
    }
  }

  placeLabel(ctx, ptsW, cum, worldLen, anchorW, text, charW, spc, textW, placed) {
    const z = this.cam.z;
    let startW = anchorW - textW / 2 / z;
    if (startW < 4 / z || startW + textW / z > worldLen - 4 / z) {
      startW = Math.min(Math.max(startW, 4 / z), worldLen - textW / z - 4 / z);
      if (startW < 0) return;
    }

    // check the midpoint tangent: if the text would be upside-down,
    // walk the polyline from the other end
    let pts = ptsW;
    let cumA = cum;
    let start = startW;
    const a = screenAngle(this, ptsW, cum, startW + textW / 2 / z);
    if (a > Math.PI / 2 || a < -Math.PI / 2) {
      pts = [...ptsW].reverse();
      cumA = cumLengths(pts);
      start = worldLen - startW - textW / z;
      if (start < 0) return;
    }

    // lay out characters along the path
    const glyphs = [];
    let d = start;
    let prevA = null;
    let maxBend = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < text.length; i++) {
      const w = charW[i] / z;
      const s = sampleAt(pts, cumA, d + w / 2);
      if (!s) return;
      const [gx, gy] = this.toScreen(...s.pt);
      const ga = screenAngle(this, pts, cumA, d + w / 2);
      if (prevA !== null) maxBend = Math.max(maxBend, Math.abs(angleDiff(ga, prevA)));
      prevA = ga;
      glyphs.push({ ch: text[i], x: gx, y: gy, a: ga });
      if (gx < minX) minX = gx;
      if (gx > maxX) maxX = gx;
      if (gy < minY) minY = gy;
      if (gy > maxY) maxY = gy;
      d += w + spc / z;
    }
    if (maxBend > 0.5) return;

    const box = { x: minX - 7, y: minY - 8, w: maxX - minX + 14, h: maxY - minY + 16 };
    if (collides(box, placed)) return;
    placed.push(box);

    ctx.save();
    ctx.strokeStyle = 'rgba(245, 237, 216, 0.88)';
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    for (const g of glyphs) {
      ctx.save();
      ctx.translate(g.x, g.y);
      ctx.rotate(g.a);
      ctx.strokeText(g.ch, 0, 0);
      ctx.fillText(g.ch, 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }
}

// ---- geometry helpers ---------------------------------------------------

function sliceReverse(pts) {
  return [...pts].reverse();
}

function weightedPick(keys, weights) {
  let total = 0;
  for (const k of keys) total += weights[k] || 0;
  let r = Math.random() * total;
  for (const k of keys) {
    r -= weights[k] || 0;
    if (r <= 0) return k;
  }
  return keys[0];
}

function polyLen(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return len;
}

function cumLengths(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  return cum;
}

function sampleAt(pts, cum, d) {
  if (d < 0 || d > cum[cum.length - 1]) return null;
  let i = 1;
  while (i < cum.length && cum[i] < d) i++;
  if (i >= cum.length) i = cum.length - 1;
  const segLen = cum[i] - cum[i - 1] || 1e-9;
  const t = (d - cum[i - 1]) / segLen;
  const [x0, y0] = pts[i - 1];
  const [x1, y1] = pts[i];
  return { pt: [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t], seg: i };
}

function screenAngle(r, pts, cum, d) {
  const s = sampleAt(pts, cum, d);
  if (!s) return 0;
  const i = s.seg;
  const [ax, ay] = r.toScreen(pts[i - 1][0], pts[i - 1][1]);
  const [bx, by] = r.toScreen(pts[i][0], pts[i][1]);
  return Math.atan2(by - ay, bx - ax);
}

export function pointAlong(pts, d) {
  const cum = cumLengths(pts);
  const s = sampleAt(pts, cum, Math.min(Math.max(d, 0), cum[cum.length - 1]));
  const i = s.seg;
  const angle = Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0]);
  return { pt: s.pt, angle };
}

function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

function collides(box, placed) {
  for (const p of placed) {
    if (box.x < p.x + p.w && box.x + box.w > p.x && box.y < p.y + p.h && box.y + box.h > p.y) {
      return true;
    }
  }
  return false;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
