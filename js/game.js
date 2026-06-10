// Round state: the player's position, route, move validation against the
// level rules, undo, and the end-of-round itinerary ("the Knowledge").

import { canTraverse, legalMoves } from './graph.js';
import { pointAlong } from './render.js';

const MOVE_MS = 380;

export class Game {
  constructor(graph, level, challenge, callbacks = {}) {
    this.graph = graph;
    this.level = level;
    this.challenge = challenge;
    this.cb = callbacks;
    this.state = 'playing'; // playing | arrived | surrendered
    this.route = []; // [{edgeId, from}]
    this.dist = 0;
    this.playerNode = challenge.start;
    this.anim = null;
    this.hover = null;
    this.revealPar = false;
    this.startedAt = performance.now();
  }

  legalNext() {
    return legalMoves(this.graph, this.playerNode, this.level);
  }

  routeEdges() {
    // all fully-travelled edges (the last one animates separately)
    const edges = this.route.map((r) => this.graph.edges[r.edgeId]);
    return this.anim ? edges.slice(0, -1) : edges;
  }

  playerPos(timeSec) {
    const t = this.animT(timeSec);
    if (this.anim && t < 1) {
      const e = this.graph.edges[this.anim.edgeId];
      const d = this.anim.from === e.a ? t * e.len : (1 - t) * e.len;
      return pointAlong(e.pts, d).pt;
    }
    if (this.anim) this.finishAnim();
    const n = this.graph.nodes.get(this.playerNode);
    return [n.x, n.y];
  }

  animT(timeSec) {
    if (!this.anim) return 1;
    let t = (timeSec * 1000 - this.anim.t0) / MOVE_MS;
    t = Math.min(1, Math.max(0, t));
    return 1 - (1 - t) * (1 - t); // ease-out
  }

  animPartial(timeSec) {
    const t = this.animT(timeSec);
    if (!this.anim || t >= 1) return null;
    const e = this.graph.edges[this.anim.edgeId];
    const pts = this.anim.from === e.a ? e.pts : [...e.pts].reverse();
    const target = t * e.len;
    const out = [pts[0]];
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (acc + seg >= target) {
        const f = (target - acc) / (seg || 1e-9);
        out.push([
          pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f,
          pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f,
        ]);
        break;
      }
      acc += seg;
      out.push(pts[i]);
    }
    return { pts: out, cls: e.cls };
  }

  finishAnim() {
    this.anim = null;
    if (this.playerNode === this.challenge.goal && this.state === 'playing') {
      this.state = 'arrived';
      this.cb.onArrive?.(this.summary());
    }
  }

  move(edge) {
    const from = this.playerNode;
    this.route.push({ edgeId: edge.i, from });
    this.playerNode = edge.a === from ? edge.b : edge.a;
    this.dist += edge.len;
    this.anim = { edgeId: edge.i, from, t0: performance.now() };
    this.hover = null;
    this.cb.onMove?.();
  }

  undo() {
    if (this.state !== 'playing' || !this.route.length) return false;
    const last = this.route.pop();
    this.dist -= this.graph.edges[last.edgeId].len;
    this.playerNode = last.from;
    this.anim = null;
    this.cb.onMove?.();
    return true;
  }

  reset() {
    if (this.state !== 'playing') return;
    this.route = [];
    this.dist = 0;
    this.playerNode = this.challenge.start;
    this.anim = null;
    this.cb.onMove?.();
  }

  surrender() {
    if (this.state !== 'playing') return;
    this.state = 'surrendered';
    this.revealPar = true;
    this.cb.onArrive?.(this.summary());
  }

  // Find what the player is pointing at: the nearest incident edge of the
  // current node within tolerance, legal or not (illegal => feedback).
  probe(worldPt, tolWorld) {
    if (this.state !== 'playing' || this.anim) return null;
    const node = this.graph.nodes.get(this.playerNode);
    let best = null;
    for (const ei of node.edges) {
      const e = this.graph.edges[ei];
      if (e.dead) continue;
      const d = distToPolyline(worldPt, e.pts);
      if (d < tolWorld && (!best || d < best.d)) {
        best = { edge: e, d, legal: canTraverse(e, this.playerNode, this.level) };
      }
    }
    return best;
  }

  tryTap(worldPt, tolWorld) {
    if (this.state !== 'playing') return { type: 'none' };
    if (this.anim) return { type: 'none' };

    // tapping the previous intersection undoes the last move
    if (this.route.length) {
      const prevId = this.route[this.route.length - 1].from;
      const prev = this.graph.nodes.get(prevId);
      if (Math.hypot(worldPt[0] - prev.x, worldPt[1] - prev.y) < tolWorld * 1.2) {
        this.undo();
        return { type: 'undo' };
      }
    }

    const hit = this.probe(worldPt, tolWorld);
    if (!hit) return { type: 'none' };
    if (!hit.legal) {
      return {
        type: 'blocked',
        reason: hit.edge.closed ? 'closed' : 'oneway',
        name: hit.edge.name,
      };
    }
    this.move(hit.edge);
    return { type: 'moved' };
  }

  // Arrow keys: pick the legal exit whose initial bearing best matches.
  tryDirection(dx, dy) {
    if (this.state !== 'playing' || this.anim) return false;
    const want = Math.atan2(dy, dx);
    let best = null;
    for (const { edge } of this.legalNext()) {
      const pts = edge.a === this.playerNode ? edge.pts : [...edge.pts].reverse();
      const a = Math.atan2(pts[1][1] - pts[0][1], pts[1][0] - pts[0][0]);
      let diff = Math.abs(a - want);
      if (diff > Math.PI) diff = 2 * Math.PI - diff;
      if (diff < Math.PI / 2.6 && (!best || diff < best.diff)) best = { edge, diff };
    }
    if (!best) return false;
    this.move(best.edge);
    return true;
  }

  summary() {
    const par = this.challenge.par;
    const ratio = this.dist > 0 ? par / this.dist : 0;
    let stars = 0;
    if (this.state === 'arrived') {
      stars = ratio >= 0.97 ? 3 : ratio >= 0.8 ? 2 : 1;
    }
    return {
      state: this.state,
      dist: this.dist,
      par,
      stars,
      moves: this.route.length,
      seconds: Math.round((performance.now() - this.startedAt) / 1000),
      itinerary: this.itinerary(),
    };
  }

  itinerary() {
    const legs = [];
    for (const r of this.route) {
      const e = this.graph.edges[r.edgeId];
      const name = e.name || 'unnamed lane';
      const last = legs[legs.length - 1];
      if (last && last.name === name) last.meters += e.len;
      else legs.push({ name, meters: e.len });
    }
    return legs;
  }
}

function distToPolyline([px, py], pts) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const vx = bx - ax;
    const vy = by - ay;
    const len2 = vx * vx + vy * vy || 1e-9;
    let t = ((px - ax) * vx + (py - ay) * vy) / len2;
    t = Math.min(1, Math.max(0, t));
    const d = Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
    if (d < best) best = d;
  }
  return best;
}
