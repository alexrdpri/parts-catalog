'use strict';
// Builds data/callouts.json — a map { "<subAssemblyId>": { "<sn>": {x,y,w,h fractions 0..1} } }.
// Approach: render each diagram page at 300 DPI, OCR with tesseract.js, then for each
// S/N in the sub-assembly pick the best-matching digit word and store its bbox as
// fractions of the image. Frontend uses the fractions to draw a red marker that scales
// correctly with zoom/pan and any display size.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const T = require('tesseract.js');

const ROOT = path.join(__dirname, '..');
const PDF = path.join(__dirname, 'catalog.pdf');
const CATALOG = path.join(ROOT, 'data', 'catalog.json');
const OUT = path.join(ROOT, 'data', 'callouts.json');
const TMP_DIR = path.join(__dirname, '.ocr_tmp');
fs.mkdirSync(TMP_DIR, { recursive: true });

// Read PNG width/height directly from the IHDR header (offsets 16 and 20, BE uint32).
function pngDims(file) {
  const buf = fs.readFileSync(file);
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function diagramPageOf(sa) {
  // "pages" field is like "247-248" — diagram page is the last number.
  const m = String(sa.pages || '').match(/(\d+)\s*$/);
  return m ? Number(m[1]) : 0;
}

(async () => {
  const cat = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  const worker = await T.createWorker('eng');
  await worker.setParameters({
    tessedit_pageseg_mode: 11, // sparse text — better for isolated callout digits
    tessedit_char_whitelist: '0123456789',
  });

  const callouts = {};
  let processed = 0;
  let withMatches = 0;

  const subs = [];
  for (const w of cat.worlds) for (const sa of w.subAssemblies) subs.push(sa);
  console.log(`Total sub-assemblies: ${subs.length}`);

  for (const sa of subs) {
    const page = diagramPageOf(sa);
    if (!page) continue;
    // Distinct numeric S/Ns the sub-assembly declares (e.g. ["1","2","4","11"]).
    const targets = [...new Set(
      sa.parts.map((p) => String(p.sn)).filter((s) => /^\d{1,3}$/.test(s))
    )];
    if (!targets.length) continue;

    const tmp = path.join(TMP_DIR, `s${sa.id}`);
    try {
      execFileSync('pdftoppm', ['-png', '-r', '300', '-f', String(page), '-l', String(page), '-singlefile', PDF, tmp], { stdio: 'pipe' });
    } catch (e) {
      console.error(`render fail sub${sa.id} page${page}:`, e.message);
      continue;
    }
    const img = tmp + '.png';
    const dims = pngDims(img);

    let words = [];
    try {
      const { data } = await worker.recognize(img, {}, { blocks: true });
      for (const b of data.blocks || [])
        for (const p of b.paragraphs || [])
          for (const l of p.lines || [])
            for (const wo of l.words || []) words.push(wo);
    } catch (e) {
      console.error(`OCR fail sub${sa.id}:`, e.message);
      fs.unlinkSync(img);
      continue;
    }
    fs.unlinkSync(img);

    // Filter: only digit-only words; drop anything in the top/bottom margins (header/page number),
    // drop overly tall boxes (likely titles/captions), keep confidence >=55.
    const ok = words.filter((w) => {
      if (!/^\d{1,3}$/.test(w.text)) return false;
      if ((w.confidence || 0) < 55) return false;
      const b = w.bbox;
      const yC = (b.y0 + b.y1) / 2;
      if (yC / dims.h < 0.06 || yC / dims.h > 0.94) return false;
      const wH = b.y1 - b.y0;
      if (wH > dims.h * 0.04) return false; // callouts are small, ~1-3% of page height
      return true;
    });

    const sub = {};
    for (const sn of targets) {
      const matches = ok.filter((w) => w.text === sn);
      if (!matches.length) continue;
      matches.sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
      const best = matches[0].bbox;
      sub[sn] = {
        x: +(best.x0 / dims.w).toFixed(4),
        y: +(best.y0 / dims.h).toFixed(4),
        w: +((best.x1 - best.x0) / dims.w).toFixed(4),
        h: +((best.y1 - best.y0) / dims.h).toFixed(4),
      };
    }
    if (Object.keys(sub).length) {
      callouts[sa.id] = sub;
      withMatches++;
    }
    processed++;
    if (processed % 10 === 0 || processed === subs.length) {
      console.log(`[${processed}/${subs.length}] subs with callouts: ${withMatches}, current sub${sa.id}: ${Object.keys(sub).length}/${targets.length}`);
      // Periodic flush so partial results survive a crash.
      fs.writeFileSync(OUT, JSON.stringify(callouts, null, 2));
    }
  }
  await worker.terminate();
  fs.writeFileSync(OUT, JSON.stringify(callouts, null, 2));
  console.log(`DONE: ${processed} subs processed, callouts for ${withMatches} subs, file: ${OUT}`);
})();
