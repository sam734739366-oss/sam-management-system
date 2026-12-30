'use strict';
const path = require('path'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v38-edit-${process.pid}`);
let pass = 0, fail = 0;
const check = (n, ok, d) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d !== undefined ? ' :: ' + JSON.stringify(d) : ''}`); ok ? pass++ : fail++; };
(async () => {
  let db = null;
  try {
    fs.rmSync(DATA, { recursive: true, force: true }); fs.mkdirSync(DATA, { recursive: true });
    db = require(path.join(ROOT, 'src', 'main', 'db.js'));
    db.init(DATA);
    const W1 = db.listWarehouses()[0].id;
    const y1 = db.fiscalYearsList().find((y) => y.isActive);
    const A = db.addItem({ code: 'A-1', name: 'أمبول', base_unit: 'أمبول' }, [{ warehouseId: W1, good: 50 }]);
    const sup = db.addParty({ name: 'مورد', phone: '1', type: 'supplier' });
    db.saveDocument({ kind: 'purchase', external_no: 'P-1', doc_date: '2026-06-15', invoice_value: '10', party_id: sup.id, warehouse_id: W1,
      lines: [{ item_id: A.id, warehouse_id: W1, bucket: 'good', pieces: 5, cartons: 0, bags: 0 }] });

    /* impact: shrink the year so June doc falls outside */
    const imp = db.fiscalYearEditImpact(y1.id, y1.startDate, '2026-03-31');
    check('edit impact counts the June doc as leaving', imp.leaving >= 2 && imp.entering === 0, { leaving: imp.leaving, entering: imp.entering, counts: imp.counts });

    /* rename only (same dates) → zero impact, save works */
    const same = db.fiscalYearEditImpact(y1.id, y1.startDate, y1.endDate);
    check('same-range edit has zero impact', same.leaving === 0 && same.entering === 0);
    db.fiscalYearSave({ id: y1.id, name: '2026-م', startDate: y1.startDate, endDate: y1.endDate, openingMode: 'carry', isActive: true });
    check('rename persists', db.fiscalYearsList().find((y) => y.id === y1.id).name === '2026-م');

    /* overlap still rejected */
    const y2 = db.fiscalYearSave({ name: '2027', startDate: '2027-01-01', endDate: '2027-12-31' });
    let threw = false;
    try { db.fiscalYearSave({ id: y1.id, name: 'x', startDate: '2027-06-01', endDate: '2027-12-31' }); } catch (e) { threw = /تتداخل/.test(e.message); }
    check('overlapping edit rejected', threw);
    await db.fiscalYearDelete(y2);
  } catch (e) { console.log('UNHANDLED: ' + (e && e.stack ? e.stack : e)); fail++; }
  finally {
    try { if (db) db.close && db.close(); } catch (e) {}
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
    console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
  }
})();
