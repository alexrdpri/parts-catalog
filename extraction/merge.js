'use strict';
// Merge data/meta.json + all data/worlds/*.json fragments into data/catalog.json.
// Fragments sharing the same "id" are combined (sub-assemblies concatenated,
// de-duplicated by sub id, sorted). Worlds are ordered by "order".
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '..', 'data');
const WORLDS = path.join(DATA, 'worlds');

const meta = JSON.parse(fs.readFileSync(path.join(DATA, 'meta.json'), 'utf8'));

const files = fs.readdirSync(WORLDS).filter((f) => f.endsWith('.json')).sort();
const byId = new Map();
let issues = [];

for (const f of files) {
  let frag;
  try {
    frag = JSON.parse(fs.readFileSync(path.join(WORLDS, f), 'utf8'));
  } catch (e) {
    issues.push(`BAD JSON in ${f}: ${e.message}`);
    continue;
  }
  if (!frag.id || !Array.isArray(frag.subAssemblies)) {
    issues.push(`Fragment ${f} missing id/subAssemblies`);
    continue;
  }
  if (!byId.has(frag.id)) {
    byId.set(frag.id, {
      order: frag.order ?? 999,
      id: frag.id,
      nameHe: frag.nameHe,
      nameEn: frag.nameEn,
      subAssemblies: [],
    });
  }
  byId.get(frag.id).subAssemblies.push(...frag.subAssemblies);
}

const worlds = [...byId.values()].sort((a, b) => a.order - b.order);
for (const w of worlds) {
  const seen = new Set();
  w.subAssemblies = w.subAssemblies
    .filter((s) => {
      if (seen.has(s.id)) { issues.push(`Duplicate sub id ${s.id} in world ${w.id}`); return false; }
      seen.add(s.id);
      return true;
    })
    .sort((a, b) => Number(a.id) - Number(b.id));
}

const catalog = { ...meta, worlds };
fs.writeFileSync(path.join(DATA, 'catalog.json'), JSON.stringify(catalog, null, 2));

const totalSubs = worlds.reduce((s, w) => s + w.subAssemblies.length, 0);
const totalParts = worlds.reduce((s, w) => s + w.subAssemblies.reduce((x, a) => x + a.parts.length, 0), 0);
console.log(`Merged ${files.length} fragment(s) -> ${worlds.length} world(s), ${totalSubs} sub-assemblies, ${totalParts} parts.`);
console.log('Worlds:', worlds.map((w) => `${w.order}:${w.id}(${w.subAssemblies.length})`).join(', '));
if (issues.length) { console.log('\nISSUES:'); issues.forEach((i) => console.log(' -', i)); }
