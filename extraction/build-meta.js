'use strict';
// One-off: split the current catalog.json into data/meta.json + data/worlds/001_engine.json
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '..', 'data');
const WORLDS = path.join(DATA, 'worlds');
fs.mkdirSync(WORLDS, { recursive: true });

const cat = JSON.parse(fs.readFileSync(path.join(DATA, 'catalog.json'), 'utf8'));

const meta = {
  vehicle: cat.vehicle,
  availabilityLegend: cat.availabilityLegend,
  noteMap: cat.noteMap,
};
fs.writeFileSync(path.join(DATA, 'meta.json'), JSON.stringify(meta, null, 2));

const engine = cat.worlds[0];
const frag = {
  order: 1,
  id: 'engine',
  nameHe: engine.nameHe,
  nameEn: engine.nameEn,
  subAssemblies: engine.subAssemblies,
};
fs.writeFileSync(path.join(WORLDS, '001_engine.json'), JSON.stringify(frag, null, 2));
console.log('Wrote meta.json and worlds/001_engine.json (engine subs:', engine.subAssemblies.length + ')');
