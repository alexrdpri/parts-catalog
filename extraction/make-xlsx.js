'use strict';
const path = require('path');
const ExcelJS = require('exceljs');
const cat = require('../data/catalog.json');

(async () => {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Parts Catalog';
  const ws = wb.addWorksheet('מקטים', {
    views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }],
  });

  ws.columns = [
    { header: 'מק"ט', key: 'pn', width: 26 },
    { header: 'תיאור (אנגלית)', key: 'en', width: 52 },
    { header: 'תיאור (עברית)', key: 'he', width: 44 },
    { header: 'מכלול אב', key: 'world', width: 22 },
    { header: 'מלאי קיים', key: 'stock', width: 12 },
  ];

  let rows = 0;
  for (const w of cat.worlds)
    for (const s of w.subAssemblies)
      for (const p of s.parts) {
        const stock = Math.floor(Math.random() * 100) + 1; // demo data, random 1-100
        ws.addRow({ pn: p.partNumber, en: p.nameEn, he: p.nameHe, world: w.nameHe, stock });
        rows++;
      }
  ws.getColumn('stock').alignment = { horizontal: 'center' };

  // Header styling
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.alignment = { vertical: 'middle' };
  head.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC8390F' } };
  });
  ws.getColumn('en').alignment = { horizontal: 'left' };
  ws.autoFilter = { from: 'A1', to: 'E1' };

  const out = path.join(__dirname, '..', 'רשימת מקטים.xlsx');
  await wb.xlsx.writeFile(out);
  console.log(`Wrote ${rows} part rows to: ${out}`);
})();
