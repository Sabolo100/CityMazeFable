// Loads the street network for a city. Fast path: a pre-baked static JSON
// bundle (data/<id>.json) served from the CDN — instant. Fallbacks: a live
// Overpass API query, then a localStorage cache of either source.
// Run `node tools/bake.mjs` to (re)generate the static bundles.

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const CACHE_PREFIX = 'citymaze:v2:';
const CACHE_TTL = 7 * 24 * 3600 * 1000;

const STREET_RE =
  /^(primary|secondary|tertiary|unclassified|residential|living_street|pedestrian)(_link)?$/;

export function buildQuery([s, w, n, e]) {
  const bbox = `${s},${w},${n},${e}`;
  return `[out:json][timeout:60];
(
  way["highway"~"^(primary|secondary|tertiary|unclassified|residential|living_street|pedestrian|primary_link|secondary_link|tertiary_link)$"](${bbox});
  way["leisure"~"^(park|garden|playground)$"](${bbox});
  way["landuse"~"^(grass|recreation_ground|village_green)$"](${bbox});
  way["natural"="water"](${bbox});
  way["waterway"="riverbank"](${bbox});
);
out body;
>;
out skel qt;`;
}

function classOf(hw) {
  if (hw.startsWith('primary') || hw.startsWith('secondary')) return 'major';
  if (hw.startsWith('tertiary') || hw === 'unclassified') return 'mid';
  if (hw === 'pedestrian') return 'ped';
  return 'minor';
}

function onewayOf(tags) {
  const ow = tags.oneway;
  if (ow === 'yes' || ow === '1' || ow === 'true') return 1;
  if (ow === '-1') return -1;
  if (tags.junction === 'roundabout' && ow !== 'no') return 1;
  return 0;
}

// Reduce a raw Overpass response to the minimal structure the game uses.
export function slim(osm) {
  const coords = new Map();
  for (const el of osm.elements) {
    if (el.type === 'node') coords.set(el.id, [el.lat, el.lon]);
  }

  const streets = [];
  const polys = [];
  const usedCoords = {};

  for (const el of osm.elements) {
    if (el.type !== 'way' || !el.tags) continue;
    const t = el.tags;

    if (t.highway && STREET_RE.test(t.highway)) {
      const nodes = el.nodes.filter((id) => coords.has(id));
      if (nodes.length < 2) continue;
      streets.push({
        id: el.id,
        name: t.name || null,
        cls: classOf(t.highway),
        ow: onewayOf(t),
        nodes,
      });
      for (const id of nodes) usedCoords[id] = coords.get(id);
    } else if (t.natural === 'water' || t.waterway === 'riverbank') {
      const pts = el.nodes.map((id) => coords.get(id)).filter(Boolean);
      if (pts.length >= 3) polys.push({ kind: 'water', name: t.name || null, pts });
    } else if (t.leisure || t.landuse) {
      const pts = el.nodes.map((id) => coords.get(id)).filter(Boolean);
      if (pts.length >= 3) polys.push({ kind: 'green', name: t.name || null, pts });
    }
  }

  return { streets, coords: usedCoords, polys };
}

export async function fetchOverpass(query) {
  let lastErr = null;
  for (const url of ENDPOINTS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 75000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        body: 'data=' + encodeURIComponent(query),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          // Overpass rejects User-Agent-less requests (429). Browsers ignore
          // this header (it's forbidden), but Node honours it during baking.
          'User-Agent': 'CityMaze/1.0 (+https://github.com/Sabolo100/CityMazeFable)',
        },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`Overpass ${res.status} at ${url}`);
      return await res.json();
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }
  throw lastErr || new Error('All Overpass endpoints failed');
}

const inflight = new Map();

export function loadCityData(city) {
  if (inflight.has(city.id)) return inflight.get(city.id);
  const p = doLoad(city).finally(() => inflight.delete(city.id));
  inflight.set(city.id, p);
  return p;
}

async function doLoad(city) {
  const key = CACHE_PREFIX + city.id;
  try {
    const cached = JSON.parse(localStorage.getItem(key));
    if (cached && Date.now() - cached.ts < CACHE_TTL && cached.data.streets.length) {
      return cached.data;
    }
  } catch {
    /* cache miss or corrupt entry — fall through */
  }

  // Fast path: pre-baked static bundle served from the same origin / CDN.
  try {
    const url = new URL(`../data/${city.id}.json`, import.meta.url);
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      if (data.streets && data.streets.length) {
        cacheLocal(key, data);
        return data;
      }
    }
  } catch {
    /* no bundle (or offline) — fall through to live Overpass */
  }

  const osm = await fetchOverpass(buildQuery(city.bbox));
  const data = slim(osm);
  if (!data.streets.length) throw new Error('No streets returned for this area');
  cacheLocal(key, data);
  return data;
}

function cacheLocal(key, data) {
  const entry = JSON.stringify({ ts: Date.now(), data });
  try {
    localStorage.setItem(key, entry);
  } catch {
    // quota exceeded: evict other cached cities and retry once
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith(CACHE_PREFIX) && k !== key) localStorage.removeItem(k);
    }
    try {
      localStorage.setItem(key, entry);
    } catch {
      /* still too big — play without cache */
    }
  }
}
