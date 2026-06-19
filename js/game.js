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
    this.route = []; // [{edgeId, from, tap}]
    this.pending = []; // queued {edge, tap} segments waiting to animate
    this.tapId = 0; // groups segments produced by one player action (for undo)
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
    // advance through any finished segments (a glide chains several)
    while (this.anim && this.rawT(timeSec) >= 1) this.finishAnim();
    if (this.anim) {
      const t = this.animT(timeSec);
      const e = this.graph.edges[this.anim.edgeId];
      const d = this.anim.from === e.a ? t * e.len : (1 - t) * e.len;
      return pointAlong(e.pts, d).pt;
    }
    const n = this.graph.nodes.get(this.playerNode);
    return [n.x, n.y];
  }

  rawT(timeSec) {
    if (!this.anim) return 1;
    return (timeSec * 1000 - this.anim.t0) / (this.anim.dur || MOVE_MS);
  }

  animT(timeSec) {
    const t = Math.min(1, Math.max(0, this.rawT(timeSec)));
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
    if (this.pending.length) {
      this.startNext();
      return;
    }
    if (this.playerNode === this.challenge.goal && this.state === 'playing') {
      this.state = 'arrived';
      this.cb.onArrive?.(this.summary());
    }
  }

  // Queue one or more edges as a single undoable action and start animating.
  enqueue(edges) {
    if (!edges.length) return;
    this.tapId++;
    for (const edge of edges) this.pending.push({ edge, tap: this.tapId });
    if (!this.anim) this.startNext();
    this.hover = null;
    this.cb.onMove?.();
  }

  startNext() {
    const item = this.pending.shift();
    if (!item) return;
    const edge = item.edge;
    const from = this.playerNode;
    this.route.push({ edgeId: edge.i, from, tap: item.tap });
    this.playerNode = edge.a === from ? edge.b : edge.a;
    this.dist += edge.len;
    const dur = Math.min(Math.max(edge.len * 4, 150), 430);
    this.anim = { edgeId: edge.i, from, t0: performance.now(), dur };
    this.cb.onMove?.(); // keep the HUD live as a glide advances segment by segment
  }

  // Actual direction changes along the route (a straight glide counts as 0).
  turnCount() {
    let turns = 0;
    for (let i = 1; i < this.route.length; i++) {
      const prev = this.graph.edges[this.route[i - 1].edgeId];
      const cur = this.graph.edges[this.route[i].edgeId];
      const inB = arriveBearing(prev, this.route[i - 1].from);
      const outB = leaveBearing(cur, this.route[i].from);
      if (angleAbs(inB, outB) > 0.6) turns++;
    }
    return turns;
  }

  move(edge) {
    this.enqueue([edge]);
  }

  // Undo the whole last action (a single step or an entire glide).
  undo() {
    if (this.state !== 'playing' || !this.route.length) return false;
    this.pending = [];
    this.anim = null;
    const tap = this.route[this.route.length - 1].tap;
    while (this.route.length && this.route[this.route.length - 1].tap === tap) {
      const r = this.route.pop();
      this.dist -= this.graph.edges[r.edgeId].len;
      this.playerNode = r.from;
    }
    this.cb.onMove?.();
    return true;
  }

  reset() {
    if (this.state !== 'playing') return;
    this.route = [];
    this.pending = [];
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

    // tapping the start of the last action's group undoes that whole action
    if (this.route.length) {
      const lastTap = this.route[this.route.length - 1].tap;
      let i = this.route.length - 1;
      while (i > 0 && this.route[i - 1].tap === lastTap) i--;
      const groupStart = this.graph.nodes.get(this.route[i].from);
      if (Math.hypot(worldPt[0] - groupStart.x, worldPt[1] - groupStart.y) < tolWorld * 1.2) {
        this.undo();
        return { type: 'undo' };
      }
    }

    // snap to the nearest intersection and glide straight along the street to it
    const target = this.nearestNode(worldPt, tolWorld);
    if (target && target !== this.playerNode) {
      const path = this.buildCorridor(target);
      if (path) {
        this.enqueue(path);
        return { type: 'moved' };
      }
    }

    // fallback: a single step onto an incident edge (a deliberate turn), or
    // feedback if that edge is illegal (one-way / closed)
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

  // Nearest graph intersection to a world point, within tolerance.
  nearestNode(worldPt, tolWorld) {
    let best = null;
    let bestD = tolWorld;
    for (const n of this.graph.nodes.values()) {
      const d = Math.hypot(worldPt[0] - n.x, worldPt[1] - n.y);
      if (d < bestD) {
        bestD = d;
        best = n.id;
      }
    }
    return best;
  }

  // Build a path from the player to `targetId` that stays on one street:
  // pick the first edge heading toward the target, then keep following the
  // straightest (and same-named) continuation. Returns null if the target
  // isn't reachable in a straight corridor (the player must turn there).
  buildCorridor(targetId) {
    const start = this.playerNode;
    const tgt = this.graph.nodes.get(targetId);
    const sNode = this.graph.nodes.get(start);
    const first = this.legalNext();
    if (!first.length) return null;

    const wantBearing = Math.atan2(tgt.y - sNode.y, tgt.x - sNode.x);
    let pick = null;
    let pickScore = Infinity;
    for (const m of first) {
      if (m.to === targetId) {
        pick = m; // directly adjacent — just go
        pickScore = 0;
        break;
      }
      const diff = angleAbs(leaveBearing(m.edge, start), wantBearing);
      if (diff < pickScore) {
        pickScore = diff;
        pick = m;
      }
    }
    if (!pick) return null;
    if (pick.to !== targetId && pickScore > 1.4) return null; // best road points away

    const path = [pick.edge];
    let cur = pick.to;
    let lastEdge = pick.edge;
    let prevNode = start;
    const visited = new Set([start, cur]);
    const goal = this.challenge.goal;
    if (cur === targetId || cur === goal) return path;

    for (let guard = 0; guard < 80; guard++) {
      const moves = legalMoves(this.graph, cur, this.level).filter(
        (x) => x.edge.i !== lastEdge.i && !visited.has(x.to)
      );
      if (!moves.length) break;
      const inB = arriveBearing(lastEdge, prevNode);
      const named = lastEdge.name ? moves.filter((x) => x.edge.name === lastEdge.name) : [];
      const pool = named.length ? named : moves;
      let best = null;
      let bestTurn = Infinity;
      for (const x of pool) {
        const turn = angleAbs(leaveBearing(x.edge, cur), inB);
        if (turn < bestTurn) {
          bestTurn = turn;
          best = x;
        }
      }
      // no same-named continuation and the straightest option is a real turn:
      // we've hit a junction — stop the corridor here
      if (!named.length && bestTurn > 0.7) break;
      path.push(best.edge);
      visited.add(best.to);
      prevNode = cur;
      cur = best.to;
      lastEdge = best.edge;
      if (cur === targetId) return path;
      if (cur === goal) return path; // never drive through the destination
    }
    return cur === targetId ? path : null;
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
      moves: this.turnCount(),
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

// Bearing of the first segment when an edge is traversed starting at fromId.
function leaveBearing(edge, fromId) {
  const p = fromId === edge.a ? edge.pts : [...edge.pts].reverse();
  return Math.atan2(p[1][1] - p[0][1], p[1][0] - p[0][0]);
}

// Bearing of the final segment when an edge is traversed starting at fromId.
function arriveBearing(edge, fromId) {
  const p = fromId === edge.a ? edge.pts : [...edge.pts].reverse();
  const n = p.length;
  return Math.atan2(p[n - 1][1] - p[n - 2][1], p[n - 1][0] - p[n - 2][0]);
}

// Smallest absolute angle between two bearings, in [0, π].
function angleAbs(a, b) {
  let d = Math.abs(a - b) % (2 * Math.PI);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return d;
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
