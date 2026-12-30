'use strict';

/**
 * tools/v38-opening-year-check.js — V38 «opening balance belongs to the
 * viewed fiscal year»:
 *
 *  · After a «بدون أرصدة» rollover + stocktake, the item form's opening
 *    shows the COUNTED stock (stocktake), never last year's creation
 *    opening — and saving the item cannot leak the old opening forward.
 *  · Editing the opening writes only the delta vs the stocktake, as
 *    «opening» rows dated inside the viewed year; stocktake rows stay
 *    untouched and keep feeding the stocktake screen.
 *  · Switching the viewed year back shows that year's own opening, and
 *    the item report's opening column never counts a later year's
 *    «opening» rows (the move_date <= period-end guard).
 *
 * Run (the native module is built for Electron's ABI):
 *   $env:ELECTRON_RUN_AS_NODE='1'; .\node_modules\electron\dist\electron.exe tools\v38-opening-year-check.js
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v38-opening-${process.pid}`);
let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-9;
const whGood = (map, whId) => (map && map[whId] && map[whId].good) || 0;

(async () => {
  let db = null;
  try {
    fs.rmSync(DATA, { recursive: true, force: true });
    fs.mkdirSync(DATA, { recursive: true });
    db = require(path.join(ROOT, 'src', 'main', 'db.js'));
    db.init(DATA);

    const W1 = db.listWarehouses()[0].id;
    const y1 = db.fiscalYearsList().find((y) => y.isActive);
    const A = db.addItem({ code: 'A-1', name: 'أمبول', base_unit: 'أمبول', category: 'خام' },
      [{ warehouseId: W1, good: 100 }]);

    /* the bug scenario: new year «بدون أرصدة», then a stocktake of 40 */
    const roll = await db.fiscalYearRollover({ sourceYearId: y1.id, name: '2027',
      startDate: '2027-01-01', endDate: '2027-12-31', openingMode: 'zero', partyMode: 'zero' });
    const y2 = db.fiscalYearsList().find((y) => y.id === roll.yearId);
    db.fiscalStocktakeSave({ yearId: y2.id, entries: [
      { itemId: A.id, warehouseId: W1, bucket: 'good', pieces: 40 }
    ] });

    /* 1 — viewed year = 2027: the form must show the stocktake (40), not 100 */
    const ob2 = db.openingBalances(A.id);
    check('new year opening = stocktake count (40), old creation opening hidden',
      near(whGood(ob2, W1), 40), ob2);

    /* 2 — saving the item unchanged keeps 40 and never touches stocktake */
    const itemA = db.getItem(A.id);
    db.updateItem(A.id, itemA, [{ warehouseId: W1, good: 40 }]);
    const ob2b = db.openingBalances(A.id);
    const stSaved = db.fiscalStocktakeData(y2.id).saved[`${A.id}:${W1}:good`];
    check('re-saving the same opening is a no-op; stocktake rows intact',
      near(whGood(ob2b, W1), 40) && near(stSaved, 40), { ob: ob2b, stSaved });

    /* 3 — raising the opening to 55 writes only the +15 delta */
    db.updateItem(A.id, itemA, [{ warehouseId: W1, good: 55 }]);
    const ob2c = db.openingBalances(A.id);
    check('opening 55 = stocktake 40 + delta 15', near(whGood(ob2c, W1), 55), ob2c);
    check('stocktake screen still reports 40 (it owns its rows)',
      near(db.fiscalStocktakeData(y2.id).saved[`${A.id}:${W1}:good`], 40));

    /* 4 — the year report opening equals 55, not 100+15 */
    const rep2 = db.itemReport({ dateFrom: y2.startDate, dateTo: y2.endDate, mode: 'summary' });
    const row2 = rep2.rows ? rep2.rows.find((r) => r.itemId === A.id) : rep2.find((r) => r.itemId === A.id);
    check('2027 item-report opening is 55 (stocktake+delta, no leak of 2026)',
      row2 && near(row2.opening, 55), row2 && { opening: row2.opening, balance: row2.balance });

    /* 5 — back in 2026 the form shows that year\'s own opening (100) */
    db.setFiscalViewYear(y1.id);
    const ob1 = db.openingBalances(A.id);
    check('old year view shows its own opening (100)', near(whGood(ob1, W1), 100), ob1);
    const rep1 = db.itemReport({ dateFrom: y1.startDate, dateTo: y1.endDate, mode: 'summary' });
    const rows1 = rep1.rows || rep1;
    const row1 = rows1.find((r) => r.itemId === A.id);
    check('2026 item-report opening stays 100 — no 2027 delta leaks backwards',
      row1 && near(row1.opening, 100), row1 && { opening: row1.opening });

    /* 6 — editing while viewing the OLD year rewrites only that year */
    db.updateItem(A.id, itemA, [{ warehouseId: W1, good: 100 }]);
    db.setFiscalViewYear(y2.id);
    const ob2d = db.openingBalances(A.id);
    check('old-year edit leaves the new year opening at 55', near(whGood(ob2d, W1), 55), ob2d);

    /* 7 — a brand-new item created while viewing 2027 opens inside 2027 */
    const B = db.addItem({ code: 'B-1', name: 'منتج', base_unit: 'حبة', category: 'منتج' },
      [{ warehouseId: W1, good: 10 }]);
    db.setFiscalViewYear(y1.id);
    const obB1 = db.openingBalances(B.id);
    db.setFiscalViewYear(y2.id);
    const obB2 = db.openingBalances(B.id);
    check('item created in 2027 has opening there (10) and none in 2026',
      near(whGood(obB1, W1), 0) && near(whGood(obB2, W1), 10), { y1: obB1, y2: obB2 });
  } catch (error) {
    console.log('UNHANDLED: ' + (error && error.stack ? error.stack : error));
    fail++;
  } finally {
    try { if (db) db.close && db.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
