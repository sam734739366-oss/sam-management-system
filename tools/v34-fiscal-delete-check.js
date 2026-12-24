'use strict';

/**
 * tools/v34-fiscal-delete-check.js — V34 safe year delete + independent
 * customer-material carry at rollover.
 *
 *  · An empty future/test year is deletable and the previous year becomes
 *    active again, with balances untouched.
 *  · A zero-party rollover resets ONLY customer material; deleting that
 *    year removes its reset rows and restores the carried balances.
 *  · A year with documents, and any non-newest year, refuse to delete.
 *
 * Run (the native module is built for Electron's ABI):
 *   $env:ELECTRON_RUN_AS_NODE='1'; .\node_modules\electron\dist\electron.exe tools\v34-fiscal-delete-check.js
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v34-fiscal-delete-${process.pid}`);
let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-9;
const sumAt = (rows, isCustomer) => rows.filter((r) => !!r.isCustomer === isCustomer)
  .reduce((s, r) => s + Number(r.pieces || 0), 0);

(async () => {
  let db = null;
  try {
    fs.rmSync(DATA, { recursive: true, force: true });
    fs.mkdirSync(DATA, { recursive: true });
    db = require(path.join(ROOT, 'src', 'main', 'db.js'));
    db.init(DATA);

    const W1 = db.listWarehouses()[0].id;
    const A = db.addItem({ code: 'A-1', name: 'أمبول', base_unit: 'أمبول', category: 'خام' }, [{ warehouseId: W1, good: 100 }]);
    const customer = db.addParty({ name: 'عميل المادة', phone: '0555', type: 'customer' });
    const supplier = db.addParty({ name: 'مورد الاختبار', phone: '0444', type: 'supplier' });
    const line = (item, pieces, extra = {}) => ({ item_id: item.id, warehouse_id: W1, bucket: 'good', pieces, cartons: 0, bags: 0, ...extra });

    db.saveDocument({ kind: 'purchase', external_no: 'P-1', doc_date: '2026-03-01', invoice_value: '1000', party_id: supplier.id, warehouse_id: W1,
      lines: [line(A, 20)] });
    db.saveDocument({ kind: 'tolling_in', external_no: 'TOL-1', doc_date: '2026-05-01', party_id: customer.id, warehouse_id: W1,
      lines: [line(A, 30)] });

    const active0 = db.fiscalYearsList().find((y) => y.isActive);
    const snap0 = db.fiscalOpeningAt('2027-01-01');
    check('opening snapshot splits company (120) and customer material (30)',
      near(sumAt(snap0, false), 120) && near(sumAt(snap0, true), 30), snap0.map((r) => [r.isCustomer, r.pieces]));

    /* empty future year: deletable, prior year restored */
    const y2028 = db.fiscalYearSave({ name: '2028', startDate: '2028-01-01', endDate: '2028-12-31' });
    const impEmpty = db.fiscalYearDeleteImpact(y2028);
    check('empty future year is deletable', impEmpty.deletable === true && impEmpty.counts.documents === 0, impEmpty);
    const delEmpty = await db.fiscalYearDelete(y2028);
    const afterEmpty = db.fiscalYearsList();
    check('deleting the empty year restores the previous year as active and keeps balances',
      delEmpty.restoredYear.id === active0.id && afterEmpty.find((y) => y.isActive).id === active0.id
      && !afterEmpty.some((y) => y.name === '2028')
      && near(sumAt(db.fiscalOpeningAt('2027-01-01'), true), 30), delEmpty);

    /* independent party mode: company carries, customer material resets */
    const roll = await db.fiscalYearRollover({ sourceYearId: active0.id, name: '2027',
      startDate: '2027-01-01', endDate: '2027-12-31', openingMode: 'carry', partyMode: 'zero' });
    const resets = db.reportQuery({ buckets: ['good', 'defect'] }).rows.filter((r) => r.docType === 'reset');
    const snapAfter = db.fiscalOpeningAt('2027-01-02');
    check('party-zero rollover carries company (120) and resets only customer material (30)',
      roll.partyMode === 'zero' && roll.rowCount === 1 && near(roll.totalPieces, 120)
      && resets.length === 0
      && near(sumAt(snapAfter, false), 120) && near(sumAt(snapAfter, true), 0),
      { roll, companyResetsInReport: resets.map((r) => r.delta), after: snapAfter.map((r) => [r.isCustomer, r.pieces]) });

    /* deleting that year removes its reset rows and restores everything */
    const del2027 = await db.fiscalYearDelete(roll.yearId);
    const snapRestored = db.fiscalOpeningAt('2027-01-01');
    check('deleting the party-zero year removes resets and restores customer material',
      del2027.restoredYear.id === active0.id
      && db.reportQuery({ buckets: ['good', 'defect'] }).rows.filter((r) => r.docType === 'reset').length === 0
      && near(sumAt(snapRestored, false), 120) && near(sumAt(snapRestored, true), 30), del2027);

    /* a year with documents refuses */
    const roll2 = await db.fiscalYearRollover({ sourceYearId: active0.id, name: '2027',
      startDate: '2027-01-01', endDate: '2027-12-31', openingMode: 'carry', partyMode: 'carry' });
    db.saveDocument({ kind: 'purchase', external_no: 'P-2027', doc_date: '2027-06-01', invoice_value: '50', party_id: supplier.id, warehouse_id: W1,
      lines: [line(A, 5)] });
    const impDocs = db.fiscalYearDeleteImpact(roll2.yearId);
    let threwDocs = false;
    try { await db.fiscalYearDelete(roll2.yearId); } catch (e) { threwDocs = /لا يمكن حذف/.test(e.message); }
    check('a year with documents cannot be deleted',
      impDocs.deletable === false && impDocs.counts.documents >= 1 && threwDocs
      && db.fiscalYearsList().find((y) => y.isActive).id === roll2.yearId, impDocs.counts);

    /* only the newest year can go */
    const y2028b = db.fiscalYearSave({ name: '2028', startDate: '2028-01-01', endDate: '2028-12-31' });
    const impOld = db.fiscalYearDeleteImpact(roll2.yearId);
    check('a non-newest year cannot be deleted even though it is active',
      impOld.deletable === false && impOld.reasons.some((r) => r.includes('أحدث سنة')), impOld.reasons);
    await db.fiscalYearDelete(y2028b);
    check('the newest empty year still deletes cleanly afterwards',
      !db.fiscalYearsList().some((y) => y.name === '2028')
      && db.fiscalYearsList().find((y) => y.isActive).id === roll2.yearId);
  } catch (error) {
    console.log('UNHANDLED: ' + (error && error.stack ? error.stack : error));
    fail++;
  } finally {
    try { if (db) db.close && db.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    console.log(`\n==== ${pass} passed, ${fail} failed ====`);
    process.exit(fail ? 1 : 0);
  }
})();
