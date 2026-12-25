'use strict';
const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', 'v35-probe-data');
process.env.SAM_DATA_DIR = DATA;
const dbMod = require(path.join(ROOT, 'src', 'main', 'db.js'));
app.whenReady().then(() => {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });
  fs.copyFileSync(path.join(ROOT, '.tmp', 'v34-realcopy', 'sam.db'), path.join(DATA, 'sam.db'));
  dbMod.init(DATA);
  const rep = (f) => dbMod.stockTotalsReport(f).rows.slice(0, 5)
    .map((r) => ({ n: r.itemName, o: r.opening, i: r.inQty, out: r.outQty, b: r.balance }));
  console.log('ALL   :', JSON.stringify(rep({}), null, 0).slice(0, 1200));
  console.log('MONTH :', JSON.stringify(rep({ dateFrom: '2026-12-01', dateTo: '2026-12-31' })).slice(0, 1200));
  console.log('RANGE :', JSON.stringify(rep({ dateFrom: '2026-06-01', dateTo: '2026-11-30' })).slice(0, 1200));
  app.exit(0);
});
