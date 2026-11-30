'use strict';

/**
 * tools/v23-total-stock-check.js — current total-stock snapshot, proved against
 * a fresh temporary database only. No customer database is opened.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron tools/v23-total-stock-check.js
 */
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-v23-total-stock-'));
let pass = 0, fail = 0;

function test(name, run) {
  try {
    run();
    pass += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    fail += 1;
    console.log(`FAIL  ${name}`);
    console.log(error && error.stack ? error.stack : String(error));
  }
}

function databaseSnapshot(file) {
  const Database = require('better-sqlite3');
  const reader = new Database(file, { readonly: true });
  try {
    const schema = reader.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all();
    const tables = reader.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
    return {
      schema,
      tables: tables.map(({ name }) => ({
        name,
        rows: reader.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}" ORDER BY rowid`).all()
      }))
    };
  } finally {
    reader.close();
  }
}

app.whenReady().then(() => {
  let db;
  try {
    db = require(path.join(ROOT, 'src', 'main', 'db.js'));
    db.init(DATA);

    const W1 = db.getMainWarehouse().id;
    db.addWarehouse({ code: 'TS-W2', name: 'مخزن الفرعي', location: '' });
    const W2 = db.listWarehouses().find((w) => w.code === 'TS-W2').id;
    const customer = db.addParty({ name: 'عميل الاختبار', phone: '', type: 'customer' });
    const supplier = db.addParty({ name: 'مورد الاختبار', phone: '', type: 'supplier' });

    const A = db.addItem({
      code: 'TS-A', name: 'صنف محوّل', base_unit: 'أمبول', category: 'خام',
      pieces_per_carton: 4, pieces_per_bag: 5, unit_label: 'حزمة', unit_pieces: 8
    }, [{ warehouseId: W1, good: 10, defect: 3 }, { warehouseId: W2, good: 15, defect: 2 }]);
    const B = db.addItem({
      code: 'TS-B', name: 'صنف بلا تحويل', base_unit: 'علبة', category: 'منتج تام'
    }, [{ warehouseId: W1, good: 9 }, { warehouseId: W2, good: 6 }]);
    const C = db.addItem({
      code: 'TS-C', name: 'صفر بعد الجمع', base_unit: 'أمبول', category: 'خام'
    }, [{ warehouseId: W1, good: 5 }, { warehouseId: W2, good: 3 }]);
    const D = db.addItem({
      code: 'TS-D', name: 'صنف موقوف', base_unit: 'أمبول', category: 'خام', is_active: false
    }, [{ warehouseId: W1, good: 100 }]);
    const E = db.addItem({ code: 'TS-E', name: 'مادة عميل فقط', base_unit: 'أمبول', category: 'خام' });
    const F = db.addItem({
      code: 'TS-F', name: 'صنف تام', base_unit: 'أمبول', category: 'منتج تام'
    }, [{ warehouseId: W1, good: 1 }]);

    const line = (item, pieces, warehouseId, extra = {}) => ({
      item_id: item.id, warehouse_id: warehouseId, bucket: 'good', pieces, cartons: 0, bags: 0, ...extra
    });
    db.saveDocument({
      kind: 'purchase', external_no: 'TS-PUR', doc_date: '2020-01-01', invoice_value: '1,000.50',
      party_id: supplier.id, warehouse_id: W1, lines: [line(A, 7, W1)]
    });
    db.saveDocument({
      kind: 'sale', external_no: 'TS-SALE', doc_date: '2020-01-02', invoice_value: '20',
      party_id: customer.id, warehouse_id: W1, lines: [line(C, 8, W1)]
    });
    db.saveDocument({
      kind: 'tolling_in', external_no: 'TS-CUSTOMER', doc_date: '2020-01-03',
      party_id: customer.id, warehouse_id: W1, lines: [line(E, 999, W1)]
    });

    const before = databaseSnapshot(db.dbFile());
    const report = () => db.totalStockReport({});
    const row = (itemId) => report().rows.find((r) => r.itemId === itemId);

    test('totalStockReport is exported and the catalogue entry is exact', () => {
      assert.equal(typeof db.totalStockReport, 'function');
      assert.deepEqual(db.DOC_REPORT_KINDS.find((k) => k.key === 'total_stock'), {
        key: 'total_stock', title: 'متبقي المخزون الكلي',
        hint: 'رصيد الصنف الإجمالي في كل المخازن مع الكسور'
      });
    });

    test('docReport IPC dispatch reaches the total-stock snapshot', () => {
      const api = require(path.join(ROOT, 'src', 'main', 'ipc-db.js'))();
      const result = api.docReport({ kind: 'total_stock' });
      assert.equal(result.report, 'total_stock');
      assert.equal(result.kind, 'total_stock');
      assert.equal(result.rows.length, 3);
    });

    test('snapshot returns the standard detail report shape and Arabic title', () => {
      const result = report();
      assert.equal(result.report, 'total_stock');
      assert.equal(result.kind, 'total_stock');
      assert.equal(result.mode, 'detail');
      assert.equal(result.title, 'متبقي المخزون الكلي');
      assert.ok(Array.isArray(result.columns));
      assert.ok(Array.isArray(result.rows));
      assert.ok(Array.isArray(result.totals.byUnit));
      assert.equal(result.totals.rows, 3);
    });

    test('active nonzero items appear once across all warehouses', () => {
      assert.deepEqual(report().rows.map((r) => r.itemId), [A.id, B.id, F.id]);
    });

    test('good and defect sum separately and total is their sum', () => {
      const got = row(A.id);
      assert.deepEqual({
        itemId: got.itemId, itemCode: got.itemCode, itemName: got.itemName, baseUnit: got.baseUnit,
        good: got.good, defect: got.defect, total: got.total
      }, {
        itemId: A.id, itemCode: 'TS-A', itemName: 'صنف محوّل', baseUnit: 'أمبول',
        good: 32, defect: 5, total: 37
      });
    });

    test('configured carton, bag and custom conversions preserve fractions', () => {
      const got = row(A.id);
      assert.deepEqual({ cartons: got.cartons, bags: got.bags, unitCount: got.unitCount, unitLabel: got.unitLabel }, {
        cartons: 9.25, bags: 7.4, unitCount: 4.625, unitLabel: 'حزمة'
      });
    });

    test('unconfigured conversions and custom label stay null', () => {
      const got = row(B.id);
      assert.deepEqual({ cartons: got.cartons, bags: got.bags, unitCount: got.unitCount, unitLabel: got.unitLabel }, {
        cartons: null, bags: null, unitCount: null, unitLabel: null
      });
    });

    test('customer-owned moves are excluded even when includeZero is enabled', () => {
      const result = db.totalStockReport({ includeZero: true });
      const got = result.rows.find((r) => r.itemId === E.id);
      assert.ok(got);
      assert.deepEqual({ good: got.good, defect: got.defect, total: got.total }, { good: 0, defect: 0, total: 0 });
      assert.ok(!result.rows.some((r) => r.itemId === D.id), 'inactive items must stay out');
    });

    test('includeZero is applied after cross-warehouse aggregation', () => {
      assert.ok(!report().rows.some((r) => r.itemId === C.id));
      const got = db.totalStockReport({ includeZero: true }).rows.find((r) => r.itemId === C.id);
      assert.ok(got);
      assert.deepEqual({ good: got.good, defect: got.defect, total: got.total }, { good: 0, defect: 0, total: 0 });
    });

    test('itemId accepts a scalar and narrows the snapshot', () => {
      const result = db.totalStockReport({ itemId: A.id });
      assert.deepEqual(result.rows.map((r) => r.itemId), [A.id]);
      assert.equal(result.rows[0].total, 37);
    });

    test('itemId accepts the existing multi-filter array form', () => {
      const result = db.totalStockReport({ itemId: [A.id, B.id] });
      assert.deepEqual(result.rows.map((r) => r.itemId), [A.id, B.id]);
    });

    test('category filter includes zero items only when requested', () => {
      const result = db.totalStockReport({ category: 'خام', includeZero: true });
      assert.deepEqual(result.rows.map((r) => r.itemId), [A.id, C.id, E.id]);
      assert.ok(result.rows.every((r) => r.itemId !== D.id));
    });

    test('totals.byUnit groups only by baseUnit and never mixes units', () => {
      const units = report().totals.byUnit.slice().sort((a, b) => a.unit.localeCompare(b.unit, 'ar'));
      assert.deepEqual(units, [
        { unit: 'أمبول', good: 33, defect: 5, total: 38 },
        { unit: 'علبة', good: 15, defect: 0, total: 15 }
      ]);
    });

    test('carton, bag and custom quantities are never totalled across items', () => {
      const result = report();
      assert.equal(result.totals.cartons, undefined);
      assert.equal(result.totals.bags, undefined);
      assert.equal(result.totals.unitCount, undefined);
      assert.ok(result.totals.byUnit.every((u) => !('cartons' in u) && !('bags' in u) && !('unitCount' in u)));
    });

    test('every numeric quantity/conversion column allows fractions', () => {
      const columns = new Map(report().columns.map((c) => [c.key, c]));
      for (const key of ['good', 'defect', 'total', 'cartons', 'bags', 'unitCount']) {
        assert.ok(columns.has(key), `missing column ${key}`);
        assert.equal(columns.get(key).num, true, `${key} must be numeric`);
        assert.equal(columns.get(key).fraction, true, `${key} must preserve fractions`);
      }
    });

    test('current snapshot is not narrowed by period or a warehouse selection', () => {
      assert.deepEqual(db.totalStockReport({ dateFrom: '2999-01-01', dateTo: '2999-12-31', warehouseId: W1 }).rows,
        report().rows);
    });

    test('all snapshot and dispatch reads leave every table and schema unchanged', () => {
      assert.deepEqual(databaseSnapshot(db.dbFile()), before);
    });
  } catch (error) {
    fail += 1;
    console.log('FAIL  test setup');
    console.log(error && error.stack ? error.stack : String(error));
  } finally {
    try { if (db) db.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    console.log(`\n==== ${pass} passed, ${fail} failed ====`);
    app.exit(fail ? 1 : 0);
  }
});
