# City Maze

A wayfinding game played on **real city streets**, drawn like a printed tourist map.
The game drops a start pin (A) and a destination pin (B) on a real street network and
you drive there, intersection by intersection — obeying real traffic rules.

The hidden purpose: after a few rounds you actually *know* the neighbourhood —
the same idea as the London cab drivers' "Knowledge" exam.

## Play

Any static file server works (ES modules don't run from `file://`):

```bash
python3 -m http.server 8765
# open http://localhost:8765
```

Cities load from **pre-baked static bundles** in `data/<id>.json` — instant (~40 ms)
and served straight from the CDN, no API call. The data flow falls back gracefully:

1. `localStorage` cache (instant, repeat visits)
2. static bundle `data/<id>.json` (instant, the published default)
3. live Overpass API query (slow, only if a bundle is missing — e.g. a brand-new
   city you haven't baked yet)

> Earlier versions queried Overpass live on every visit, which took 10–30 s and could
> stall when the public API was busy. Baking removed that from the player's path.

### Levels

| Level | Name | Rules |
|---|---|---|
| 1 | Stroller | Every street is two-way. Pure maze solving. |
| 2 | Driver | Real one-way streets apply (from OSM `oneway` tags). Chevrons show direction. |
| 3 | Cabbie | One-ways **plus** randomly placed road closures (hazard-striped). Detours required. |

### Controls

- **Click / tap** the next intersection (or street) to drive there
- **Arrow keys** steer toward the matching exit
- **Z / Backspace** undo, or tap the previous intersection
- **Drag** pans, **scroll / pinch** zooms, **C** re-centers on the cab
- **N** new route

Scoring compares your distance to the optimal route under the same rules
(computed with Dijkstra): ≥97 % efficiency is 3 stars. The end screen shows your
itinerary grouped by street name — read it back like a cabbie.

## Map engine decision

The game needed: (1) the *routable graph* — intersections, street names, `oneway`
direction per segment; (2) full visual control to restyle the city as a printed
tourist map; (3) game-controlled label placement (names repeat along long streets
and stay on screen while zooming); (4) free, key-less operation; (5) "any city as
input" extensibility.

| Option | Verdict |
|---|---|
| **Google Maps JS API** | No access to the underlying street graph or one-way data; styling is restricted; ToS forbids deriving data; billing + API key. ❌ |
| **Mapbox GL JS** | Proprietary license since v2, token + billing; vector tiles are clipped/simplified per tile — bad source for a routable graph. ❌ |
| **Leaflet + raster tiles** | Tiles are pre-rendered images — can't restyle into a maze or control labels; no street graph. ❌ |
| **MapLibre GL** | Free and great for *display*, but still tile-based: extracting a clean, connected, one-way-tagged graph from display tiles is a hack. ❌ as the core (viable as a future basemap layer) |
| **Raw OSM via Overpass API + custom Canvas renderer** | Exact street graph with names and `oneway` tags for any bbox on Earth, free (ODbL, attribution required), and the renderer is ours — labels, styling, closures, animations all game-controlled. ✅ **chosen** |

## Architecture

```
index.html          shell + cartouche UI
vercel.json         long-cache headers for /data/*.json on the CDN
css/style.css       printed-map theme (paper grain, frame, cartouches)
data/<id>.json      pre-baked street bundles, one per city (committed; served as-is)
tools/bake.mjs      Node script that (re)generates data/*.json from Overpass
js/
  cities.js         ← city presets. ADD A NEW MAP HERE (one object: id, name, bbox)
  overpass.js       loader: static bundle → live Overpass fallback; localStorage cache.
                    Also exports buildQuery/slim/fetchOverpass reused by bake.mjs
  graph.js          OSM → graph (intersection splitting, largest component,
                    one-way legality, Dijkstra, A/B picking, closure placement)
  render.js         Canvas renderer: streets w/ casings, water/parks, graticule,
                    curved repeating street labels w/ collision avoidance,
                    one-way chevrons, hazard closures, route, markers, camera
  game.js           round state: moves, validation, undo, animation, itinerary
  main.js           bootstrap, UI wiring, pointer/keyboard input, render loop
```

Data flow: `cities.js → overpass.js (static bundle | Overpass) → graph.js → (render.js + game.js) ← main.js`.

### Adding a new city

1. Add one entry to `js/cities.js`:

```js
{
  id: 'vienna',
  name: 'Vienna',
  area: 'Innere Stadt',
  country: 'Austria',
  bbox: [48.203, 16.36, 48.215, 16.378],   // [south, west, north, east]
  blurb: 'Inside the Ringstrasse.',
}
```

2. Bake its static bundle so the published site loads it instantly:

```bash
node tools/bake.mjs vienna     # or: node tools/bake.mjs  (bakes every city)
```

   This writes `data/vienna.json`. Commit it. (Without this step the city still
   works — it just falls back to a slow live Overpass query on first visit.)

Keep the bbox around 0.012–0.02° per side (~1.5 km): big enough to be a maze,
small enough for a fast download. Everything else — graph, one-ways, labels,
closures — is derived automatically.

### Notable internals

- **Graph building**: ways are split at nodes shared by ≥2 ways; each edge keeps
  its full geometry, length (m), name, class, and one-way direction. Only the
  largest connected component is playable so A/B are always reachable.
- **Challenge picking**: A is random; B is sampled from the 60–88 % band of
  Dijkstra distances from A so routes are long but never degenerate.
- **Closures (level 3)**: prefer edges *on* the optimal path (forcing a detour);
  every closure is verified by re-running Dijkstra so B stays reachable, then the
  par route is recomputed.
- **Labels**: anchored by world-space arc length (stable under panning, densify
  with zoom), drawn glyph-by-glyph along the street curve, flipped to stay
  upright, halo'd for readability, with AABB collision pruning. Long streets
  repeat their name ~every 420 px, so at least one instance is visible.

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL).
