// Turns slimmed OSM data into a playable street graph:
// nodes = intersections, edges = street segments between intersections,
// each edge keeping its name, class, one-way direction and geometry.

class MinHeap {
  constructor() {
    this.a = [];
  }
  push(d, v) {
    const a = this.a;
    a.push([d, v]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.a.length;
  }
}

export function buildGraph(data, bbox) {
  const lat0 = (bbox[0] + bbox[2]) / 2;
  const lon0 = (bbox[1] + bbox[3]) / 2;
  const kx = Math.cos((lat0 * Math.PI) / 180) * 111320;
  const ky = 110540;
  const proj = ([lat, lon]) => [(lon - lon0) * kx, (lat0 - lat) * ky];

  // A node is an intersection if it appears in more than one street position.
  const usage = new Map();
  for (const st of data.streets) {
    for (const id of st.nodes) usage.set(id, (usage.get(id) || 0) + 1);
  }

  const nodes = new Map();
  const edges = [];
  const chains = [];

  const getNode = (id) => {
    let n = nodes.get(id);
    if (!n) {
      const [x, y] = proj(data.coords[id]);
      n = { id, x, y, edges: [] };
      nodes.set(id, n);
    }
    return n;
  };

  for (const st of data.streets) {
    const ids = st.nodes;
    let segStart = 0;
    const wayEdges = [];
    for (let i = 1; i < ids.length; i++) {
      const isCut = i === ids.length - 1 || usage.get(ids[i]) > 1;
      if (!isCut) continue;
      const slice = ids.slice(segStart, i + 1);
      segStart = i;
      const a = slice[0];
      const b = slice[slice.length - 1];
      if (a === b && slice.length < 3) continue;
      const pts = slice.map((id) => proj(data.coords[id]));
      let len = 0;
      for (let j = 1; j < pts.length; j++) {
        len += Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]);
      }
      if (len < 1) continue;
      const edge = {
        i: edges.length,
        a,
        b,
        name: st.name,
        cls: st.cls,
        ow: st.ow,
        len,
        pts,
        closed: false,
      };
      edges.push(edge);
      wayEdges.push(edge);
      getNode(a).edges.push(edge.i);
      getNode(b).edges.push(edge.i);
    }
    if (wayEdges.length && st.name) {
      const pts = ids.map((id) => proj(data.coords[id]));
      chains.push({ name: st.name, cls: st.cls, pts, wayEdges });
    }
  }

  pruneToLargestComponent(nodes, edges, chains);

  const polys = data.polys.map((p) => ({
    kind: p.kind,
    name: p.name,
    pts: p.pts.map(proj),
  }));

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes.values()) {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }

  for (const c of chains) addBBox(c);
  for (const p of polys) addBBox(p);

  return { nodes, edges, chains, polys, bounds: { minX, minY, maxX, maxY } };
}

function addBBox(obj) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of obj.pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  obj.bbox = { minX, minY, maxX, maxY };
}

function pruneToLargestComponent(nodes, edges, chains) {
  const comp = new Map();
  let best = -1;
  let bestSize = 0;
  let c = 0;
  for (const start of nodes.keys()) {
    if (comp.has(start)) continue;
    const stack = [start];
    comp.set(start, c);
    let size = 0;
    while (stack.length) {
      const id = stack.pop();
      size++;
      for (const ei of nodes.get(id).edges) {
        const e = edges[ei];
        const other = e.a === id ? e.b : e.a;
        if (!comp.has(other)) {
          comp.set(other, c);
          stack.push(other);
        }
      }
    }
    if (size > bestSize) {
      bestSize = size;
      best = c;
    }
    c++;
  }

  for (const e of edges) e.dead = comp.get(e.a) !== best;
  for (const id of [...nodes.keys()]) {
    if (comp.get(id) !== best) nodes.delete(id);
    else {
      const n = nodes.get(id);
      n.edges = n.edges.filter((ei) => !edges[ei].dead);
    }
  }
  for (let i = chains.length - 1; i >= 0; i--) {
    if (chains[i].wayEdges.every((e) => e.dead)) chains.splice(i, 1);
  }
}

// Level 1 ignores one-way restrictions; levels 2-3 respect them.
// Closed edges (level 3 closures) block everyone.
export function canTraverse(edge, fromNodeId, level) {
  if (edge.dead || edge.closed) return false;
  if (level === 1 || !edge.ow) return true;
  return edge.ow === 1 ? fromNodeId === edge.a : fromNodeId === edge.b;
}

export function legalMoves(graph, nodeId, level) {
  const out = [];
  const n = graph.nodes.get(nodeId);
  if (!n) return out;
  for (const ei of n.edges) {
    const e = graph.edges[ei];
    if (!canTraverse(e, nodeId, level)) continue;
    out.push({ edge: e, to: e.a === nodeId ? e.b : e.a });
  }
  return out;
}

export function dijkstra(graph, from, level) {
  const dist = new Map([[from, 0]]);
  const prev = new Map();
  const heap = new MinHeap();
  heap.push(0, from);
  while (heap.size) {
    const [d, id] = heap.pop();
    if (d > dist.get(id)) continue;
    for (const { edge, to } of legalMoves(graph, id, level)) {
      const nd = d + edge.len;
      if (nd < (dist.get(to) ?? Infinity)) {
        dist.set(to, nd);
        prev.set(to, { node: id, edge: edge.i });
        heap.push(nd, to);
      }
    }
  }
  return { dist, prev };
}

function reconstruct(prev, goal) {
  const path = [];
  let cur = goal;
  while (prev.has(cur)) {
    const step = prev.get(cur);
    path.unshift(step.edge);
    cur = step.node;
  }
  return path;
}

// Pick start/goal so the best route is a meaty share of the map,
// and return the optimal ("par") route for that level's rules.
export function pickChallenge(graph, level) {
  const ids = [...graph.nodes.keys()].filter(
    (id) => legalMoves(graph, id, level).length >= 2
  );
  let fallback = null;
  for (let attempt = 0; attempt < 50; attempt++) {
    const start = ids[(Math.random() * ids.length) | 0];
    const { dist, prev } = dijkstra(graph, start, level);
    const reach = [...dist.entries()].filter(([id, d]) => id !== start && d > 0);
    if (reach.length < 25) continue;
    reach.sort((a, b) => a[1] - b[1]);
    const maxd = reach[reach.length - 1][1];
    const band = reach.filter(([, d]) => d >= 0.6 * maxd && d <= 0.88 * maxd);
    if (!band.length) continue;
    const [goal, par] = band[(Math.random() * band.length) | 0];
    const challenge = { start, goal, par, parPath: reconstruct(prev, goal) };
    if (par >= 450) return challenge;
    if (!fallback || par > fallback.par) fallback = challenge;
  }
  if (!fallback) throw new Error('Could not pick a challenge on this map');
  return fallback;
}

// Advanced mode: close a few edges, preferring ones on the par route so a
// detour is forced. Every closure is verified to keep the goal reachable.
export function placeClosures(graph, challenge, level) {
  for (const e of graph.edges) e.closed = false;

  const { start, goal } = challenge;
  const onPath = challenge.parPath
    .slice(1, -1)
    .map((ei) => graph.edges[ei])
    .filter((e) => e.a !== start && e.b !== start && e.a !== goal && e.b !== goal);
  shuffle(onPath);

  const offPath = graph.edges.filter(
    (e) =>
      !e.dead &&
      !challenge.parPath.includes(e.i) &&
      e.a !== start && e.b !== start && e.a !== goal && e.b !== goal
  );
  shuffle(offPath);

  let placed = 0;
  const tryClose = (pool, want) => {
    for (const e of pool) {
      if (placed >= want) return;
      e.closed = true;
      const { dist } = dijkstra(graph, start, level);
      if (dist.has(goal)) placed++;
      else e.closed = false;
    }
  };
  tryClose(onPath, 2);
  tryClose(offPath, placed + 3);

  const { dist, prev } = dijkstra(graph, start, level);
  challenge.par = dist.get(goal);
  challenge.parPath = reconstruct(prev, goal);
  return graph.edges.filter((e) => e.closed);
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [a[i], a[j]] = [a[j], a[i]];
  }
}
