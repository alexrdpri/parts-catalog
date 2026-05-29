'use strict';
// Render any diagram PNGs that are referenced by world fragments but missing.
// Diagram page is taken from each sub-assembly's "pages" field (number after the last '-').
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DATA = path.join(__dirname, '..', 'data');
const WORLDS = path.join(DATA, 'worlds');
const DIAGRAMS = path.join(DATA, 'diagrams');
const PDF = path.join(__dirname, 'catalog.pdf');
fs.mkdirSync(DIAGRAMS, { recursive: true });

let rendered = 0, skipped = 0, problems = [];
const files = fs.readdirSync(WORLDS).filter((f) => f.endsWith('.json'));

for (const f of files) {
  let frag;
  try { frag = JSON.parse(fs.readFileSync(path.join(WORLDS, f), 'utf8')); }
  catch (e) { problems.push(`BAD JSON ${f}: ${e.message}`); continue; }
  for (const sa of frag.subAssemblies || []) {
    const out = path.join(DIAGRAMS, `sub${sa.id}.png`);
    if (fs.existsSync(out)) { skipped++; continue; }
    const m = String(sa.pages || '').match(/(\d+)\s*$/); // last number = diagram page
    if (!m) { problems.push(`No diagram page for sub ${sa.id} (pages="${sa.pages}")`); continue; }
    const page = m[1];
    try {
      execFileSync('pdftoppm', ['-png', '-r', '150', '-f', page, '-l', page, '-singlefile', PDF, path.join(DIAGRAMS, `sub${sa.id}`)], { stdio: 'pipe' });
      rendered++;
    } catch (e) {
      problems.push(`Render failed sub ${sa.id} (page ${page}): ${e.message}`);
    }
  }
}
console.log(`Rendered ${rendered}, skipped ${skipped} existing.`);
if (problems.length) { console.log('PROBLEMS:'); problems.forEach((p) => console.log(' -', p)); }
