// Pre-fetch every city's street network from Overpass and write it to
// data/<id>.json. The published site loads these static bundles instantly
// instead of hitting the (slow, sometimes overloaded) Overpass API per visitor.
//
//   node tools/bake.mjs            # bake all cities
//   node tools/bake.mjs paris rome # bake only the named cities
//
// Re-run whenever you add a city to js/cities.js or want fresher map data.

import { writeFileSync, mkdirSync } from 'node:fs';
import { CITIES } from '../js/cities.js';
import { buildQuery, slim, fetchOverpass } from '../js/overpass.js';

const only = new Set(process.argv.slice(2));
const targets = only.size ? CITIES.filter((c) => only.has(c.id)) : CITIES;

const outDir = new URL('../data/', import.meta.url);
mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Overpass rate-limits bursts (HTTP 429), so go one city at a time with a
// pause between them and a few backoff retries each.
async function bakeCity(city) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const osm = await fetchOverpass(buildQuery(city.bbox));
      const data = slim(osm);
      if (!data.streets.length) throw new Error('no streets returned');
      const json = JSON.stringify(data);
      writeFileSync(new URL(`${city.id}.json`, outDir), json);
      console.log(`${data.streets.length} streets, ${(json.length / 1024) | 0} KB`);
      return true;
    } catch (err) {
      if (attempt === 4) {
        console.log(`FAILED — ${err.message}`);
        return false;
      }
      const wait = 8000 * attempt;
      process.stdout.write(`retry in ${wait / 1000}s… `);
      await sleep(wait);
    }
  }
}

let failures = 0;
for (let i = 0; i < targets.length; i++) {
  const city = targets[i];
  process.stdout.write(`Baking ${city.name} (${city.area})… `);
  if (!(await bakeCity(city))) failures++;
  if (i < targets.length - 1) await sleep(4000);
}

console.log(failures ? `\nDone with ${failures} failure(s).` : '\nAll cities baked.');
process.exit(failures ? 1 : 0);
