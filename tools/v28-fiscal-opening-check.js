'use strict';

/**
 * tools/v28-fiscal-opening-check.js — V13 «السنة الجديدة: بالأرصدة / بدون أرصدة»
 *
 * Plain-Node database check (no Electron window):
 *  · «بالأرصدة» keeps the current behaviour: opening = the ledger before the year.
 *  · «بدون أرصدة» zeroes every carried balance on day one with reset rows while
 *    keeping the items, customers and suppliers.
 *  · The stocktake modal data / save / clear write counted quantities (fractions
 *    included) as opening of the new year without touching the previous one.
 *  · Reset and stocktake rows never appear as in/out movements of any report.
 *  · The closing-balance export covers the chosen year.
 *
 * Run: node tools/v28-fiscal-opening-check.js
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v28-fiscal-opening-${process.pid}`);
process.env.SAM_DATA_DIR = DATA;
let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}
const addDays = (iso, days) => {
  const d = new Date(`${iso}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-9;

(async () => {
  let db = null;
  try {
    fs.rmSync(DATA, { recursive: true, force: true });
    fs.mkdirSync(DATA, { recursive: true });
    db = require(path.join(ROOT, 'src', 'main', 'db.js'));
    db.init(DATA);

    const W1 = db.listWarehouses()[0].id;
    const A = db.addItem({ code: 'A-1', name: 'أمبول', base_unit: 'أمبول', category: 'خام' }, [{ warehouseId: W1, good: 100 }]);
    const B = db.addItem({ code: 'B-1', name: 'علبة', base_unit: 'علبة', category: 'تام' }, [{ warehouseId: W1, good: 20 }]);
    const customer = db.addParty({ name: 'عميل الرياض', phone: '0555', type: 'customer' });
    const supplier = db.addParty({ name: 'مورد جدة', phone: '0444', type: 'supplier' });

    const line = (item, pieces, extra = {}) => ({ item_id: item.id, warehouse_id: W1, bucket: 'good', pieces, cartons: 0, bags: 0, ...extra });
    db.saveDocument({ kind: 'purchase', external_no: 'P-1', doc_date: '2026-03-01', invoice_value: '1000', party_id: supplier.id, warehouse_id: W1,
      lines: [line(A, 50), line(B, 10)] });
    db.saveDocument({ kind: 'purchase', external_no: 'P-2', doc_date: '2026-03-05', invoice_value: '100', party_id: supplier.id, warehouse_id: W1,
      lines: [line(B, 5, { bucket: 'defect' })] });
    db.saveDocument({ kind: 'sale', external_no: 'S-1', doc_date: '2026-04-01', invoice_value: '500', party_id: customer.id, warehouse_id: W1,
      lines: [line(A, 30)] });
    db.saveDocument({ kind: 'purchase', external_no: 'P-3', doc_date: '2027-02-01', invoice_value: '200', party_id: supplier.id, warehouse_id: W1,
      lines: [line(B, 4)] });

    const active0 = db.fiscalYearsList().find((y) => y.isActive);
    check('initial active fiscal year exists with a carry opening mode', !!active0 && active0.openingMode === 'carry', active0);
    const s1 = addDays(active0.endDate, 1);
    const e1 = addDays(s1, 364);
    const s2 = addDays(e1, 1);
    const e2 = addDays(s2, 364);

    /* ---------------- 1. «بالأرصدة» ---------------- */
    const movesBeforeCarry = db.reportQuery({}).rows.length;
    const carry = await db.fiscalYearRollover({ sourceYearId: active0.id, name: 'سنة 2027', startDate: s1, endDate: e1, openingMode: 'carry' });
    check('carry rollover reports carry mode and keeps items/parties', carry.openingMode === 'carry' && carry.itemCount === 2 && carry.partyCount === 0, carry);
    check('carry rollover adds no synthetic stock rows', db.reportQuery({}).rows.length === movesBeforeCarry);
    const year1 = db.fiscalYearsList().find((y) => y.id === carry.yearId);
    check('new year is active, marked «بالأرصدة» and remembers the rollover', year1.isActive && year1.openingMode === 'carry' && !!year1.rolledAt, year1);

    const rep1 = db.itemReport({ dateFrom: s1, dateTo: e1, mode: 'summary', buckets: ['good', 'defect'], warehouseId: [W1] });
    const rowA1 = rep1.rows.find((r) => r.itemId === A.id);
    const rowB1 = rep1.rows.find((r) => r.itemId === B.id);
    check('carry mode: item A opens with its full ledger balance (120)', near(rowA1.opening, 120) && near(rowA1.balance, 120), rowA1);
    check('carry mode: item B opens with good+defect (35) and ends at 39 after +4', near(rowB1.opening, 35) && near(rowB1.balance, 39), rowB1);
    check('carry mode: period in/out only counts the new year (B +4)', near(rowB1.inQty, 4) && near(rowB1.outQty, 0) && near(rowB1.balance, 39), rowB1);

    /* ---------------- 2. «بدون أرصدة» ---------------- */
    const zero = await db.fiscalYearRollover({ sourceYearId: carry.yearId, name: 'سنة 2028', startDate: s2, endDate: e2, openingMode: 'zero' });
    check('zero rollover reports zero mode and zero carried pieces', zero.openingMode === 'zero' && zero.rowCount === 0 && zero.totalPieces === 0, zero);
    const resetRows = db.reportQuery({ buckets: ['good','defect'] }).rows.filter((r) => r.docType === 'reset');
    check('zero rollover writes one reset row per nonzero balance bucket', resetRows.length === 3 && resetRows.every((r) => r.docNo === `RS-${s2}`), resetRows.map((r) => [r.itemName, r.bucket, r.delta]));
    const year2 = db.fiscalYearsList().find((y) => y.id === zero.yearId);
    check('new year is active, marked «بدون أرصدة» and has rollover info', year2.isActive && year2.openingMode === 'zero' && !!year2.rolledAt, year2);

    const rep2 = db.itemReport({ dateFrom: s2, dateTo: e2, mode: 'summary', buckets: ['good', 'defect'], warehouseId: [W1] });
    const rowA2 = rep2.rows.find((r) => r.itemId === A.id) || { opening: 0, inQty: 0, outQty: 0, balance: 0 };
    const rowB2 = rep2.rows.find((r) => r.itemId === B.id) || { opening: 0, inQty: 0, outQty: 0, balance: 0 };
    check('zero mode: both items open the new year at zero', near(rowA2.opening, 0) && near(rowA2.balance, 0) && near(rowB2.opening, 0) && near(rowB2.balance, 0),
      { A: rowA2 && [rowA2.opening, rowA2.inQty, rowA2.outQty, rowA2.balance], B: rowB2 && [rowB2.opening, rowB2.inQty, rowB2.outQty, rowB2.balance] });
    const daily0 = db.dailyReport({ dateFrom: s2, dateTo: e2, buckets: ['good', 'defect'] });
    check('zero mode: reset rows never count as incoming or outgoing', near(daily0.grand.inQty, 0) && near(daily0.grand.outQty, 0) && near(daily0.grand.balance, 0),
      { inQty: daily0.grand.inQty, outQty: daily0.grand.outQty, balance: daily0.grand.balance });
    const flow0 = db.stockFlowReport({ dateFrom: s2, dateTo: e2, buckets: ['good', 'defect'], warehouseId: [W1] });
    check('zero mode: warehouse movement report hides reset rows', flow0.rows.length === 0, flow0.rows.map((r) => r.docType));

    /* ---------------- 3. stocktake data / save / clear ---------------- */
    const st0 = db.fiscalStocktakeData(zero.yearId);
    check('stocktake screen lists warehouses and active items with no saved counts yet',
      st0.warehouses.length === 1 && st0.items.length === 2 && Object.keys(st0.saved).length === 0 && st0.year.openingMode === 'zero',
      { warehouses: st0.warehouses, items: st0.items.map((i) => i.code), saved: st0.saved });

    const saved = db.fiscalStocktakeSave({ yearId: zero.yearId, entries: [
      { itemId: A.id, warehouseId: W1, bucket: 'good', pieces: 121 },
      { itemId: B.id, warehouseId: W1, bucket: 'good', pieces: 10 },
      { itemId: B.id, warehouseId: W1, bucket: 'defect', pieces: 2 },
      { itemId: 0, warehouseId: W1, bucket: 'good', pieces: 50 },
      { itemId: B.id, warehouseId: W1, bucket: 'good', pieces: 0 }
    ] });
    check('stocktake save keeps fractional counts and drops empty/invalid rows', saved.rows === 3, saved);
    const st1 = db.fiscalStocktakeData(zero.yearId);
    check('stocktake data returns the saved counts keyed by item:warehouse:bucket',
      near(st1.saved[`${A.id}:${W1}:good`], 121) && near(st1.saved[`${B.id}:${W1}:good`], 10) && near(st1.saved[`${B.id}:${W1}:defect`], 2), st1.saved);

    const rep3 = db.itemReport({ dateFrom: s2, dateTo: e2, mode: 'summary', buckets: ['good', 'defect'], warehouseId: [W1] });
    const rowA3 = rep3.rows.find((r) => r.itemId === A.id);
    const rowB3 = rep3.rows.find((r) => r.itemId === B.id);
    check('after the stocktake: A opens with 121, B with 12, and they are NOT in/out movements',
      near(rowA3.opening, 121) && near(rowA3.inQty, 0) && near(rowA3.outQty, 0) && near(rowA3.balance, 121)
        && near(rowB3.opening, 12) && near(rowB3.inQty, 0) && near(rowB3.outQty, 0) && near(rowB3.balance, 12),
      { A: rowA3 && [rowA3.opening, rowA3.inQty, rowA3.outQty, rowA3.balance], B: rowB3 && [rowB3.opening, rowB3.inQty, rowB3.outQty, rowB3.balance] });
    const daily1 = db.dailyReport({ dateFrom: s2, dateTo: e2, buckets: ['good', 'defect'] });
    check('daily report: stocktake lifts the balance only, with zero in/out',
      near(daily1.grand.balance, 133) && near(daily1.grand.inQty, 0) && near(daily1.grand.outQty, 0),
      { inQty: daily1.grand.inQty, outQty: daily1.grand.outQty, balance: daily1.grand.balance });
    const stock1 = db.totalStockReport({ includeZero: true });
    const stockA = stock1.rows.find((r) => r.itemId === A.id);
    const stockB = stock1.rows.find((r) => r.itemId === B.id);
    check('total stock shows the counted quantities split by good/defect',
      near(stockA.total, 121) && near(stockB.good, 10) && near(stockB.defect, 2) && near(stockB.total, 12),
      { A: stockA && [stockA.good, stockA.defect, stockA.total], B: stockB && [stockB.good, stockB.defect, stockB.total] });
    const flow1 = db.stockFlowReport({ dateFrom: s2, dateTo: e2, buckets: ['good', 'defect'], warehouseId: [W1] });
    check('warehouse movement report still shows no stocktake rows', flow1.rows.length === 0, flow1.rows.map((r) => r.docType));

    const prev = db.itemReport({ dateFrom: s1, dateTo: e1, mode: 'summary', buckets: ['good', 'defect'], warehouseId: [W1] });
    const prevA = prev.rows.find((r) => r.itemId === A.id);
    const prevB = prev.rows.find((r) => r.itemId === B.id);
    check('previous year stays intact and unchanged by the new year / stocktake',
      near(prevA.opening, 120) && near(prevA.balance, 120) && near(prevB.opening, 35) && near(prevB.inQty, 4) && near(prevB.balance, 39),
      { A: prevA && [prevA.opening, prevA.inQty, prevA.outQty, prevA.balance], B: prevB && [prevB.opening, prevB.inQty, prevB.outQty, prevB.balance] });

    /* re-saving replaces, not doubles */
    const resaved = db.fiscalStocktakeSave({ yearId: zero.yearId, entries: [{ itemId: A.id, warehouseId: W1, bucket: 'good', pieces: 100 }] });
    const rep4 = db.itemReport({ dateFrom: s2, dateTo: e2, mode: 'summary', buckets: ['good', 'defect'], warehouseId: [W1] });
    const rowA4 = rep4.rows.find((r) => r.itemId === A.id);
    const rowB4 = rep4.rows.find((r) => r.itemId === B.id);
    check('re-saving stocktake replaces the previous counts (no doubling, cleared item returns to zero)',
      resaved.rows === 1 && near(rowA4.balance, 100) && near(rowA4.opening, 100) && !rowB4, { rowA4, rowB4 });

    /* export before clear */
    db.fiscalStocktakeSave({ yearId: zero.yearId, entries: [
      { itemId: A.id, warehouseId: W1, bucket: 'good', pieces: 100 },
      { itemId: B.id, warehouseId: W1, bucket: 'defect', pieces: 2 }
    ] });
    const exp = db.fiscalYearBalancesExport(zero.yearId);
    const expA = exp.rows.find((r) => r.itemId === A.id && r.bucket === 'سليم');
    const expB = exp.rows.find((r) => r.itemId === B.id && r.bucket === 'تالف');
    check('closing-balance export returns the year with its counted good/defect rows',
      exp.year.id === zero.yearId && expA && near(expA.pieces, 100) && expB && near(expB.pieces, 2) && !exp.rows.some((r) => near(r.pieces, 0)),
      exp.rows.map((r) => [r.itemName, r.warehouseName, r.bucket, r.pieces]));

    const cleared = db.fiscalStocktakeClear({ yearId: zero.yearId });
    const rep5 = db.itemReport({ dateFrom: s2, dateTo: e2, mode: 'summary', buckets: ['good', 'defect'], warehouseId: [W1] });
    const rowA5 = rep5.rows.find((r) => r.itemId === A.id) || { opening: 0, balance: 0 };
    check('clearing the stocktake removes every counted row and returns the balance to zero (reset stays)',
      cleared.removed === 2 && near(rowA5.balance, 0) && near(rowA5.opening, 0) && db.reportQuery({ buckets: ['good','defect'] }).rows.filter((r) => r.docType === 'reset').length === 3,
      { removed: cleared.removed, rowA5 });
  } catch (error) {
    console.log('UNHANDLED: ' + (error && error.stack ? error.stack : error));
    fail++;
  } finally {
    try { if (db && typeof db.close === 'function') db.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    console.log(`\n==== ${pass} passed, ${fail} failed ====`);
    process.exit(fail ? 1 : 0);
  }
})();
