/**
 * tools/v9-docreports-check.js — the NEW document reports, proved by numbers.
 *
 * The customer threw away the old report catalogue: it annoyed him and told
 * him nothing. What replaces it must answer one question per document kind,
 * and its totals must be in the unit of the thing counted — 20,000 ريال,
 * 20,000 أمبول, 20,000 كيس, 20,000 كرتون, 20,000 غطاء — never one number
 * that mixes ampoules with covers.
 *
 * Every expectation below is computed BY HAND from the seed, so a wrong
 * query cannot hide behind a query-shaped assertion.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE npx electron tools/v9-docreports-check.js
 */
const { app } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v9doc-${process.pid}`);
process.env.SAM_DATA_DIR = DATA;

let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });

/* a seed or query that throws must FAIL the run, never hang it */
process.on('unhandledRejection', (e) => {
  console.log('UNHANDLED: ' + (e && e.message ? e.message : e));
  console.log('\n==== ' + pass + ' passed, ' + (fail + 1) + ' failed ====');
  app.exit(1);
});

app.whenReady().then(async () => {
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  fs.mkdirSync(DATA, { recursive: true });

  const db = require(path.join(ROOT, 'src', 'main', 'db.js'));
  const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
  db.init(DATA);
  session.ensureSeed();

  /* ---------------- the seed, and the arithmetic it implies ----------------
     W1 main, W2 sub.
     A أمبول زجاج  base_unit 'أمبول'  category 'خام'      perCarton 1080  opening 5000
     B علبة تام    base_unit 'علبة'   category 'منتج تام' perCarton 24    opening 1000
     C غطاء        base_unit 'غطاء'   category 'خام'      perCarton 0     opening 1000

     purchase  PUR  ext 'P-9'     value 7000   A 2000
     sale      S1   ext 'EXT-100' value 20000  A 1000 + B 8 كراتين = 192
     sale      S2   ext 'EXT-050' value 5000   C 300
     sale_return    ext 'R-1'     value 1000   B 50
     purchase_return ext 'PR-1'   value 500    A 200
     prod_receipt   ext 'RC-1'                 B 500 سليم
     prod_issue     ext 'IS-1'                 A 500
     tolling_in     ext 'TL-1'                 A 21600 (20 كرتون)

     sale detail  ⇒ 3 أسطر · 1492 حبة · 8 كراتين · 25000 ريال
     sale byUnit  ⇒ أمبول 1000 · علبة 192 · غطاء 300
     sale order   ⇒ EXT-050 قبل EXT-100 (الرقم الخارجي هو الترتيب)
     daily A      ⇒ وارد 2000 · صادر 1700 (والافتتاحي 5000 لا يُحسب)
  ------------------------------------------------------------------------ */
  db.addWarehouse({ code: 'W1', name: 'الرئيسي', location: '' });
  db.addWarehouse({ code: 'W2', name: 'الفرعي', location: '' });
  const W1 = db.getMainWarehouse().id;
  const W2 = db.listWarehouses().find((w) => w.code === 'W2').id;

  const A = db.addItem({ code: 'A-1', name: 'أمبول زجاج', base_unit: 'أمبول', category: 'خام', pieces_per_carton: 1080 }, [{ warehouseId: W1, good: 5000 }]);
  const B = db.addItem({ code: 'B-1', name: 'علبة تام', base_unit: 'علبة', category: 'منتج تام', pieces_per_carton: 24 }, [{ warehouseId: W1, good: 1000 }]);
  const C = db.addItem({ code: 'C-1', name: 'غطاء', base_unit: 'غطاء', category: 'خام' }, [{ warehouseId: W1, good: 1000 }]);
  const P1 = db.addParty({ name: 'عميل الرياض', phone: '0555', type: 'customer' });
  const P2 = db.addParty({ name: 'مورد جدة', phone: '0444', type: 'supplier' });
  const today = new Date(new Date().getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const line = (item, pieces, extra = {}) => ({ item_id: item.id || item, bucket: 'good', pieces, cartons: 0, bags: 0, ...extra });
  const doc = (kind, ext, value, lines, extra = {}) => db.saveDocument({
    kind, external_no: ext, doc_date: today, invoice_value: value,
    party_id: extra.party_id || null, warehouse_id: extra.warehouse_id || W1, lines, ...extra
  });

  doc('purchase', 'P-9', '7000', [line(A, 2000)], { party_id: P2.id || P2 });
  doc('sale', 'EXT-100', '20000', [line(A, 1000), line(B, 192, { cartons: 8 })], { party_id: P1.id || P1 });
  doc('sale', 'EXT-050', '5000', [line(C, 300)], { party_id: P1.id || P1 });
  doc('sale_return', 'R-1', '1000', [line(B, 50)], { party_id: P1.id || P1 });
  doc('purchase_return', 'PR-1', '500', [line(A, 200)], { party_id: P2.id || P2 });
  doc('prod_receipt', 'RC-1', '', [line(B, 500, { warehouse_id: W1 })]);
  doc('prod_issue', 'IS-1', '', [line(A, 500, { warehouse_id: W1 })]);
  doc('tolling_in', 'TL-1', '', [line(A, 21600, { cartons: 20, warehouse_id: W1 })], { party_id: P1.id || P1 });

  const before = {
    docs: db.listDocuments({}).length,
    moves: db.reportQuery({}).rows.length
  };

  /* ================= 1 — the engine exists and answers per kind ================= */
  check('db.docReport exists', typeof db.docReport === 'function');
  if (typeof db.docReport !== 'function') { finish(); return; }

  const KINDS = ['sale', 'purchase', 'prod_receipt', 'prod_issue', 'sale_return', 'purchase_return', 'tolling_in'];
  const wantDocs = { sale: 2, purchase: 1, prod_receipt: 1, prod_issue: 1, sale_return: 1, purchase_return: 1, tolling_in: 1 };
  for (const k of KINDS) {
    const r = db.docReport({ kind: k, mode: 'summary' });
    eq(`«${k}» يعرض مستنداته فقط`, r.rows.length, wantDocs[k]);
    check(`«${k}» كل صفوفه من نفس النوع`, r.rows.every((x) => x.docKind === k), r.rows.map((x) => x.docKind));
  }
  const all = db.docReport({ kind: '', mode: 'summary' });
  eq('«الكل» في النوع يعرض كل المستندات', all.rows.length, 8);

  /* ================= 2 — detail mode: one row per line ================= */
  const det = db.docReport({ kind: 'sale', mode: 'detail' });
  eq('التفصيلي: سطر لكل صنف داخل المستند', det.rows.length, 3);
  check('التفصيلي يحمل اسم الصنف ووحدته', det.rows.every((r) => r.itemName && r.baseUnit),
    det.rows.map((r) => [r.itemName, r.baseUnit]));
  eq('التفصيلي: مجموع الحبات', det.totals.pieces, 1492);
  eq('التفصيلي: مجموع الكراتين', det.totals.cartons, 8);

  /* ================= 3 — totals in the unit of the thing ================= */
  const byUnit = {};
  (det.totals.byUnit || []).forEach((u) => (byUnit[u.unit] = u.pieces));
  eq('إجمالي الأمبول بوحدته', byUnit['أمبول'], 1000);
  eq('إجمالي العلب بوحدتها', byUnit['علبة'], 192);
  eq('إجمالي الأغطية بوحدتها', byUnit['غطاء'], 300);
  check('لا يُجمع نصّان مختلفان في رقم واحد', (det.totals.byUnit || []).length === 3, det.totals.byUnit);

  /* ================= 4 — money counted once per document ================= */
  eq('قيمة الفواتير تُحسب مرة لكل مستند لا مرة لكل سطر', det.totals.value, 25000);
  eq('الملخّص: نفس القيمة', db.docReport({ kind: 'sale', mode: 'summary' }).totals.value, 25000);
  const firstFlags = det.rows.filter((r) => r.docFirst).length;
  eq('عدد المستندات في التفصيلي', firstFlags, 2);

  /* ================= 5 — the EXTERNAL number is the one shown ================= */
  const sum = db.docReport({ kind: 'sale', mode: 'summary' });
  eq('الترتيب بالرقم الخارجي', sum.rows.map((r) => r.externalNo), ['EXT-050', 'EXT-100']);
  check('الرقم الخارجي موجود في كل صف', sum.rows.every((r) => String(r.externalNo || '').length > 0));
  check('عمود الرقم الخارجي معروض', sum.columns.some((c) => c.key === 'externalNo'));
  check('الرقم الداخلي ليس العمود الأول', sum.columns[0].key === 'externalNo', sum.columns[0]);

  /* ================= 6 — «الكل» means NO constraint, everywhere ================= */
  const base = db.docReport({ kind: 'sale', mode: 'detail' }).rows.length;
  eq('partyId فارغ = الكل', db.docReport({ kind: 'sale', mode: 'detail', partyId: '' }).rows.length, base);
  eq('partyId صفر = الكل', db.docReport({ kind: 'sale', mode: 'detail', partyId: 0 }).rows.length, base);
  eq('itemId فارغ = الكل', db.docReport({ kind: 'sale', mode: 'detail', itemId: '' }).rows.length, base);
  eq('category فارغة = الكل', db.docReport({ kind: 'sale', mode: 'detail', category: '' }).rows.length, base);
  eq('warehouseId فارغ = الكل', db.docReport({ kind: 'sale', mode: 'detail', warehouseId: '' }).rows.length, base);
  eq('buckets فارغة = الكل', db.docReport({ kind: 'sale', mode: 'detail', buckets: [] }).rows.length, base);

  /* and a REAL constraint still constrains */
  const onlyC = db.docReport({ kind: 'sale', mode: 'detail', itemId: C.id || C });
  eq('فلتر الصنف يعمل فعلاً', onlyC.rows.length, 1);
  eq('فلتر الصنف: الكمية', onlyC.totals.pieces, 300);
  const onlyRaw = db.docReport({ kind: 'sale', mode: 'detail', category: 'خام' });
  eq('فلتر الفئة يعمل فعلاً', onlyRaw.rows.length, 2);
  eq('فلتر الفئة: أمبول + غطاء', onlyRaw.totals.pieces, 1300);
  const onlyP2 = db.docReport({ kind: '', mode: 'summary', partyId: P2.id || P2 });
  eq('فلتر الطرف يعمل فعلاً', onlyP2.rows.length, 2);

  /* ================= 7 — the daily report stops showing the opening ================= */
  const dflt = db.dailyReport({ dateFrom: today, dateTo: today });
  const rowA = dflt.rows.find((r) => r.itemCode === 'A-1');
  eq('اليومي: وارد الألف لا يشمل الافتتاحي', rowA.totalIn, 2000);
  eq('اليومي: صادر الألف', rowA.totalOut, 1700);
  const withOpen = db.dailyReport({ dateFrom: today, dateTo: today, includeOpening: true });
  eq('اليومي: مع إظهار الافتتاحي يدخل في الوارد', withOpen.rows.find((r) => r.itemCode === 'A-1').totalIn, 7000);
  check('اليومي يحمل الافتتاحي رقماً مستقلاً', rowA.cells[W1] && typeof rowA.cells[W1].opening === 'number',
    rowA.cells[W1]);
  eq('اليومي: الافتتاحي مستقل = 5000', rowA.cells[W1].opening, 5000);

  /* ================= 8 — the daily report gains the new filters ================= */
  const dSale = db.dailyReport({ dateFrom: today, dateTo: today, kind: 'sale' });
  const dSaleA = dSale.rows.find((r) => r.itemCode === 'A-1');
  eq('اليومي بفلتر النوع: صادر المبيعات فقط', dSaleA.totalOut, 1000);
  eq('اليومي بفلتر النوع: لا وارد', dSaleA.totalIn, 0);
  const dCat = db.dailyReport({ dateFrom: today, dateTo: today, category: 'خام' });
  check('اليومي بفلتر الفئة: أصناف الفئة فقط', dCat.rows.every((r) => r.category === 'خام'),
    dCat.rows.map((r) => [r.itemCode, r.category]));
  const dParty = db.dailyReport({ dateFrom: today, dateTo: today, partyId: P2.id || P2 });
  check('اليومي بفلتر الطرف: مورد جدة فقط', dParty.rows.find((r) => r.itemCode === 'A-1').totalIn === 2000,
    dParty.rows.find((r) => r.itemCode === 'A-1'));
  check('اليومي: إجماليات بالوحدة', Array.isArray(dCat.totalsByUnit) && dCat.totalsByUnit.length > 0, dCat.totalsByUnit);
  const dUnit = {};
  (dCat.totalsByUnit || []).forEach((u) => (dUnit[u.unit] = u.inQty));
  eq('اليومي: وارد الأمبول بوحدته', dUnit['أمبول'], 2000);

  /* ================= 9 — nothing was written ================= */
  const after = { docs: db.listDocuments({}).length, moves: db.reportQuery({}).rows.length };
  eq('التقارير لا تكتب شيئاً في البيانات', after, before);

  /* ================= 10 — the value as the customer REALLY types it =================
     His own database stores the invoice value as formatted text: "412,500",
     "352,000", "178,750" — the editor writes it with SamDB.money(). Number()
     on that text is NaN, so the column showed 0 and the total was nonsense.
     The report must read the number the customer wrote, commas and all. */
  doc('sale', 'EXT-900', '412,500', [line(A, 10)], { party_id: P1.id || P1 });
  doc('sale', 'EXT-901', '1,234.50', [line(B, 5)], { party_id: P1.id || P1 });
  const fmtRes = db.docReport({ kind: 'sale', mode: 'detail' });
  const row900 = fmtRes.rows.find((r) => r.externalNo === 'EXT-900');
  eq('قيمة منسّقة بفاصلة الآلاف تُقرأ رقماً', row900 && row900.invoiceValue, 412500);
  const row901 = fmtRes.rows.find((r) => r.externalNo === 'EXT-901');
  eq('قيمة بفاصلة وكسر عشري تُقرأ رقماً', row901 && row901.invoiceValue, 1234.5);
  eq('إجمالي الفواتير يجمع القيم المنسّقة كلها', fmtRes.totals.value, 25000 + 412500 + 1234.5);
  const fmtSum = db.docReport({ kind: 'sale', mode: 'summary' });
  eq('الملخّص يعرض القيمة المنسّقة رقماً', (fmtSum.rows.find((r) => r.externalNo === 'EXT-900') || {}).invoiceValue, 412500);
  eq('الملخّص والإجمالي متفقان', fmtSum.totals.value, fmtRes.totals.value);

  /* ================= 11 — حركة المخازن: تفصيل وإجمالي ================= */
  const flowDet = db.stockFlowReport({ mode: 'detail' });
  check('حركة المخازن: كل حركة على سطر', flowDet.rows.length > 0, flowDet.rows.length);
  check('حركة المخازن: لا رصيد افتتاحي فيها', flowDet.rows.every((r) => r.docType !== 'opening'),
    [...new Set(flowDet.rows.map((r) => r.docType))]);
  check('حركة المخازن: مادة العملاء خارجها افتراضياً', flowDet.rows.every((r) => r.docType !== 'tolling_in'),
    [...new Set(flowDet.rows.map((r) => r.docType))]);
  const flowSum = db.stockFlowReport({ mode: 'summary' });
  check('الملخّص: سطر لكل مخزن باسمه', flowSum.rows.length >= 1 && flowSum.rows.every((r) => !!r.warehouseName),
    flowSum.rows.map((r) => r.warehouseName));
  eq('إجماليات حركة المخازن متعددة الوحدات لا تعطي رقماً مختلطاً',
    [flowSum.totals.inQty, flowSum.totals.outQty, flowSum.totals.net, flowSum.totals.pieces],
    [null, null, null, null]);
  const amp = (flowDet.totals.byUnit || []).find((u) => u.unit === 'أمبول');
  eq('وارد الأمبول بوحدته (المشتريات فقط، ومادة العميل خارجها)', amp && amp.inQty, 2000);
  check('إجماليات حركة المخازن بالوحدة', Array.isArray(flowDet.totals.byUnit) && flowDet.totals.byUnit.length >= 2,
    flowDet.totals.byUnit);
  eq('فترة بلا حركات تعطي تقريراً فارغاً', db.stockFlowReport({ dateFrom: '2000-01-01', dateTo: '2000-01-02' }).rows.length, 0);
  const flowWh = db.stockFlowReport({ mode: 'summary', warehouseId: W2 });
  check('فلتر المخزن يضيّق حركة المخازن', flowWh.rows.every((r) => r.warehouseName === 'الفرعي'), flowWh.rows);
  const flowOpen = db.stockFlowReport({ mode: 'detail', includeOpening: true });
  check('إظهار الافتتاحي يُدخله عند الطلب فقط', flowOpen.rows.some((r) => r.docType === 'opening'),
    flowOpen.rows.length - flowDet.rows.length);

  /* ================= 12 — warehouseMode=aggregate =================
     Independent fixtures on a fixed old date keep the original V9 seed and
     its hand-checked expectations untouched. X spans both warehouses and
     both buckets; every expected number below comes directly from the lines. */
  const aggDateFrom = '2000-01-01', aggDateTo = '2000-01-03';
  const X = db.addItem({
    code: 'AG-X', name: 'صنف عبر مخزنين', base_unit: 'أمبول', category: 'خام', pieces_per_carton: 10
  }, [{ warehouseId: W1, good: 100, defect: 10 }, { warehouseId: W2, good: 50, defect: 5 }]);
  const Y = db.addItem({
    code: 'AG-Y', name: 'صنف مساعد', base_unit: 'علبة', category: 'منتج تام', pieces_per_carton: 12
  }, [{ warehouseId: W1, good: 20 }]);
  const purchase = doc('purchase', 'AG-PUR', '1,000.50', [
    line(X, 30, { warehouse_id: W1, cartons: 1, bags: 2, unit_count: 3, note: 'ملاحظة أولى' }),
    line(X, 20, { warehouse_id: W2, cartons: 2, bags: 1, unit_count: 4, note: 'ملاحظة الثانية' }),
    line(X, 7, { warehouse_id: W1, bucket: 'defect', bags: 1, unit_count: 1 }),
    line(X, 3, { warehouse_id: W2, bucket: 'defect' }),
    line(Y, 5, { warehouse_id: W1 })
  ], { party_id: P2.id || P2, doc_date: '2000-01-01', notes: 'ملاحظة الشراء' });
  const sale = doc('sale', 'AG-SALE', '2,000.25', [
    line(X, 40, { warehouse_id: W1, cartons: 1, bags: 1, unit_count: 2, note: 'ملاحظة بيع أولى' }),
    line(X, 60, { warehouse_id: W2, cartons: 2, bags: 2, unit_count: 3, note: 'ملاحظة حركة' }),
    line(Y, 10, { warehouse_id: W1 })
  ], { party_id: P1.id || P1, doc_date: '2000-01-02', notes: 'ملاحظة البيع' });
  const returned = doc('sale_return', 'AG-RETURN', '250.75', [
    line(X, 5, { warehouse_id: W1, note: '' }),
    line(X, 5, { warehouse_id: W2, note: 'ملاحظة المرتجع' })
  ], { party_id: P1.id || P1, doc_date: '2000-01-03', notes: 'ملاحظة المرتجع' });
  const aggBefore = { docs: db.listDocuments({}).length, moves: db.reportQuery({}).rows.length, items: db.listItems().length };
  const pick = (r, keys) => Object.fromEntries(keys.map((k) => [k, r[k]]));

  const docAgg = db.docReport({ kind: 'sale', docIds: [sale.id], mode: 'detail', warehouseMode: 'aggregate' });
  eq('المستندات المجمّعة: سطر واحد لكل صنف وحالة ووحدة', docAgg.rows.length, 2);
  const saleX = docAgg.rows.find((r) => r.itemId === X.id);
  eq('المستندات المجمّعة: جمع الكمية والكراتين والأكياس والوحدات', pick(saleX,
    ['warehouseName', 'pieces', 'cartons', 'bags', 'unitCount']), {
    warehouseName: 'كل المخازن', pieces: 100, cartons: 3, bags: 3, unitCount: 5
  });
  eq('قيمة الفاتورة تظهر مرة واحدة بعد الدمج', docAgg.rows.filter((r) => r.invoiceValue != null).map((r) => r.invoiceValue), [2000.25]);
  eq('ملاحظة المستند تظهر مرة واحدة بعد الدمج', docAgg.rows.filter((r) => r.docNote).map((r) => r.docNote), ['ملاحظة البيع']);
  check('كل ملاحظات سطور المستند المجمعة محفوظة مرة واحدة مع ملاحظة المستند',
    ['ملاحظة بيع أولى', 'ملاحظة حركة', 'ملاحظة البيع'].every((note) => String(saleX.note).split(note).length === 2),
    saleX.note);
  eq('إجمالي المستند المجمّع لا يكرر القيمة ولا الكمية', pick(docAgg.totals,
    ['documents', 'pieces', 'cartons', 'bags', 'value']), {
    documents: 1, pieces: 110, cartons: 3, bags: 3, value: 2000.25
  });

  const purchaseAgg = db.docReport({ kind: 'purchase', docIds: [purchase.id], mode: 'detail', warehouseMode: 'aggregate' });
  eq('الدمج لا يخلط السليم بالتالف', purchaseAgg.rows.length, 3);
  eq('سليم الشراء يجمع المخزنين', pick(purchaseAgg.rows.find((r) => r.itemId === X.id && r.bucket === 'good'),
    ['pieces', 'cartons', 'bags', 'unitCount']), { pieces: 50, cartons: 3, bags: 3, unitCount: 7 });
  eq('تالف الشراء يجمع المخزنين', pick(purchaseAgg.rows.find((r) => r.itemId === X.id && r.bucket === 'defect'),
    ['pieces', 'bags', 'unitCount']), { pieces: 10, bags: 1, unitCount: 1 });
  check('ملاحظات سطور الشراء المتعددة لا تُفقد عند الدمج',
    ['ملاحظة أولى', 'ملاحظة الثانية', 'ملاحظة الشراء'].every((note) =>
      String(purchaseAgg.rows.find((r) => r.itemId === X.id && r.bucket === 'good').note).split(note).length === 2),
    purchaseAgg.rows.find((r) => r.itemId === X.id && r.bucket === 'good').note);

  const returnAgg = db.docReport({ kind: 'sale_return', docIds: [returned.id], mode: 'detail', warehouseMode: 'aggregate' });
  eq('ملاحظة سطر مطابقة لملاحظة المستند لا تتكرر', returnAgg.rows[0].note, 'ملاحظة المرتجع');
  eq('ملخّص المستندات يبقىunchanged مع aggregate',
    db.docReport({ kind: 'sale', docIds: [sale.id], mode: 'summary', warehouseMode: 'aggregate' }),
    db.docReport({ kind: 'sale', docIds: [sale.id], mode: 'summary' }));
  eq('مخزن واحد محدد يبقى تفصيلياً مع warehouseMode',
    db.docReport({ kind: 'sale', docIds: [sale.id], mode: 'detail', warehouseId: W1, warehouseMode: 'aggregate' }),
    db.docReport({ kind: 'sale', docIds: [sale.id], mode: 'detail', warehouseId: W1 }));
  const subsetDocAgg = db.docReport({
    kind: 'sale', docIds: [sale.id], mode: 'detail', warehouseId: [W1, W2], warehouseMode: 'aggregate'
  });
  check('المستندات المجمعة تسمي المخازن المحددة لا كل المخازن',
    subsetDocAgg.rows.length > 0 && subsetDocAgg.rows.every((r) => r.warehouseName === 'المخازن المحددة (2)'),
    subsetDocAgg.rows.map((r) => r.warehouseName));

  const stmtFilters = { partyId: P1.id || P1, dateFrom: aggDateFrom, dateTo: aggDateTo };
  const stmt = db.partyStatementReport(stmtFilters, 'customer');
  const stmtAgg = db.partyStatementReport({ ...stmtFilters, warehouseMode: 'aggregate' }, 'customer');
  eq('كشف الحساب المجمّع: سطر لكل مستند وصنف ووحدة', stmtAgg.rows.length, 3);
  eq('كشف الحساب: صادر الصنف من المخزنين', pick(stmtAgg.rows.find((r) => r.docId === sale.id && r.itemId === X.id),
    ['warehouseName', 'inQty', 'outQty']), { warehouseName: 'كل المخازن', inQty: 0, outQty: 100 });
  eq('كشف الحساب: وارد المرتجع من المخزنين', pick(stmtAgg.rows.find((r) => r.docId === returned.id),
    ['warehouseName', 'inQty', 'outQty']), { warehouseName: 'كل المخازن', inQty: 10, outQty: 0 });
  eq('قيمة المستند وحركته مرة واحدة في الكشف', stmtAgg.rows.filter((r) => r.docId === sale.id && r.invoiceValue != null)
    .map((r) => [r.invoiceValue, r.signedValue]), [[2000.25, 2000.25]]);
  eq('الرصيد الجاري يبقى صحيحاً بعد الدمج', stmtAgg.rows.filter((r) => r.balance != null).map((r) => r.balance), [2000.25, 1749.5]);
  check('كشف الحساب يحفظ ملاحظات السطور والمستند مرة واحدة',
    ['ملاحظة بيع أولى', 'ملاحظة حركة', 'ملاحظة البيع'].every((note) =>
      String(stmtAgg.rows.find((r) => r.docId === sale.id && r.itemId === X.id).note).split(note).length === 2),
    stmtAgg.rows.find((r) => r.docId === sale.id && r.itemId === X.id).note);
  const saleYStatement = stmtAgg.rows.find((r) => r.docId === sale.id && r.itemId === Y.id);
  check('ملاحظة المستند لا تتكرر على أصناف المستند الأخرى',
    !!saleYStatement && !String(saleYStatement.note).includes('ملاحظة البيع'), saleYStatement && saleYStatement.note);
  const { rows: _stmtRows, ...stmtTotals } = stmt.totals;
  const { rows: _stmtAggRows, ...stmtAggTotals } = stmtAgg.totals;
  eq('إجماليات كشف الحساب لا تتغير بالدمج', stmtAggTotals, stmtTotals);
  eq('كشف حساب مخزن واحد يبقىunchanged',
    db.partyStatementReport({ ...stmtFilters, warehouseId: W1, warehouseMode: 'aggregate' }, 'customer'),
    db.partyStatementReport({ ...stmtFilters, warehouseId: W1 }, 'customer'));
  const subsetStatement = db.partyStatementReport({
    ...stmtFilters, warehouseId: [W1, W2], warehouseMode: 'aggregate'
  }, 'customer');
  check('كشف الحساب المجمّع يسمي المخازن المحددة',
    subsetStatement.rows.length > 0 && subsetStatement.rows.every((r) => r.warehouseName === 'المخازن المحددة (2)'),
    subsetStatement.rows.map((r) => r.warehouseName));

  const itemFilters = { itemId: X.id || X, dateFrom: aggDateFrom, dateTo: aggDateTo };
  const itemSummary = db.itemReport({ ...itemFilters, mode: 'summary' });
  const itemAgg = db.itemReport({ ...itemFilters, mode: 'summary', warehouseMode: 'aggregate' });
  eq('ملخّص الصنف التفصيلي يعرض مخزنين', itemSummary.rows.length, 2);
  eq('ملخّص الصنف المجمّع يعرض الصنف مرة واحدة', itemAgg.rows.length, 1);
  eq('ملخّص الصنف يجمع الافتتاحي والوارد والصادر والصافي والمتبقي والحركات',
    pick(itemAgg.rows[0], ['itemId', 'baseUnit', 'warehouseName', 'opening', 'inQty', 'outQty', 'net', 'balance', 'moves']), {
      itemId: X.id, baseUnit: 'أمبول', warehouseName: 'كل المخازن', opening: 165,
      inQty: 70, outQty: 100, net: -30, balance: 135, moves: 8
    });
  eq('تفصيل حركات الصنف لا يتغير مع aggregate',
    db.itemReport({ ...itemFilters, mode: 'detail', warehouseMode: 'aggregate' }),
    db.itemReport({ ...itemFilters, mode: 'detail' }));
  eq('ملخّص صنف مخزن واحد يبقىunchanged',
    db.itemReport({ ...itemFilters, warehouseId: W1, mode: 'summary', warehouseMode: 'aggregate' }),
    db.itemReport({ ...itemFilters, warehouseId: W1, mode: 'summary' }));
  const subsetItem = db.itemReport({
    ...itemFilters, warehouseId: [W1, W2], mode: 'summary', warehouseMode: 'aggregate'
  });
  check('ملخّص الصنف المجمّع يسمي المخازن المحددة',
    subsetItem.rows.length > 0 && subsetItem.rows.every((r) => r.warehouseName === 'المخازن المحددة (2)'),
    subsetItem.rows.map((r) => r.warehouseName));

  const flowFilters = { itemId: X.id || X, dateFrom: aggDateFrom, dateTo: aggDateTo };
  const aggFlowDetail = db.stockFlowReport({ ...flowFilters, mode: 'detail' });
  const flowAgg = db.stockFlowReport({ ...flowFilters, mode: 'detail', warehouseMode: 'aggregate' });
  eq('حركة المخازن المجمّعة تحتفظ بمستند كل حركة ولا تخلط عدة مستندات', flowAgg.rows.length, 4);
  eq('مستندات الحركة المجمعة تبقى مستقلة', [...new Set(flowAgg.rows.map((r) => r.docId))].sort(), [purchase.id, sale.id, returned.id].sort());
  eq('حركة السليم للمشتريات تجمع المخزنين داخل المستند',
    pick(flowAgg.rows.find((r) => r.docId === purchase.id && r.bucket === 'good'),
      ['warehouseName', 'inQty', 'outQty', 'delta', 'cartons', 'bags']), {
      warehouseName: 'كل المخازن', inQty: 50, outQty: 0, delta: 50, cartons: 3, bags: 3
    });
  eq('حركة السليم للمبيعات تبقى مرتبطة بمستند المبيعات',
    pick(flowAgg.rows.find((r) => r.docId === sale.id && r.bucket === 'good'),
      ['warehouseName', 'inQty', 'outQty', 'delta', 'cartons', 'bags']), {
      warehouseName: 'كل المخازن', inQty: 0, outQty: 100, delta: -100, cartons: 3, bags: 3
    });
  eq('حركة المرتجع تبقى مرتبطة بمستند المرتجع',
    pick(flowAgg.rows.find((r) => r.docId === returned.id && r.bucket === 'good'),
      ['warehouseName', 'inQty', 'outQty', 'delta']), {
      warehouseName: 'كل المخازن', inQty: 10, outQty: 0, delta: 10
    });
  eq('حركة التالف تبقى مستقلة وتجمع الأكياس',
    pick(flowAgg.rows.find((r) => r.docId === purchase.id && r.bucket === 'defect'),
      ['warehouseName', 'inQty', 'outQty', 'delta', 'cartons', 'bags']), {
      warehouseName: 'كل المخازن', inQty: 10, outQty: 0, delta: 10, cartons: 0, bags: 1
    });
  check('حركة المخازن المجمعة تحفظ ملاحظات السطرين دون نسبة أحدهما لمستند آخر',
    ['ملاحظة بيع أولى', 'ملاحظة حركة'].every((note) =>
      String(flowAgg.rows.find((r) => r.docId === sale.id && r.bucket === 'good').note).split(note).length === 2),
    flowAgg.rows.find((r) => r.docId === sale.id && r.bucket === 'good').note);
  eq('عدد الحركات الأصلي محفوظ في إجمالي التفصيل المجمّع', flowAgg.totals.moves, 8);
  eq('إجماليات حركة المخازن لا تتغير بالدمج', pick(flowAgg.totals,
    ['documents', 'moves', 'inQty', 'outQty', 'net', 'pieces', 'cartons', 'bags', 'byUnit']),
  pick(aggFlowDetail.totals, ['documents', 'moves', 'inQty', 'outQty', 'net', 'pieces', 'cartons', 'bags', 'byUnit']));

  const flowSummary = db.stockFlowReport({ ...flowFilters, mode: 'summary' });
  const flowSummaryAgg = db.stockFlowReport({ ...flowFilters, mode: 'summary', warehouseMode: 'aggregate' });
  eq('ملخّص الحركة العادي يبقى لكل مخزن', flowSummary.rows.length, 2);
  eq('ملخّص الحركة المجمّع يعود بسطر إجمالي واحد', flowSummaryAgg.rows.length, 1);
  eq('سطر الحركة الإجمالي يجمع الأصناف والحركات والوارد والصادر والصافي',
    pick(flowSummaryAgg.rows[0], ['warehouseName', 'itemCount', 'moves', 'inQty', 'outQty', 'net']), {
      warehouseName: 'كل المخازن', itemCount: 1, moves: 8, inQty: 70, outQty: 100, net: -30
    });
  eq('إجماليات الحركة بوحدة واحدة تبقى أرقاماً صريحة',
    pick(flowSummaryAgg.totals, ['inQty', 'outQty', 'net', 'pieces']),
    { inQty: 70, outQty: 100, net: -30, pieces: 70 });
  const flowAllUnitsAgg = db.stockFlowReport({
    dateFrom: aggDateFrom, dateTo: aggDateTo, warehouseId: [W1, W2], mode: 'summary', warehouseMode: 'aggregate'
  });
  eq('ملخّص الحركة الإجمالي يفصل الوحدات ولا يجمع أمبولاً مع علبة',
    flowAllUnitsAgg.rows.map((r) => pick(r, ['warehouseName', 'unit', 'itemCount', 'moves', 'inQty', 'outQty', 'net'])), [
      { warehouseName: 'المخازن المحددة (2)', unit: 'أمبول', itemCount: 1, moves: 8, inQty: 70, outQty: 100, net: -30 },
      { warehouseName: 'المخازن المحددة (2)', unit: 'علبة', itemCount: 1, moves: 2, inQty: 5, outQty: 10, net: -5 }
    ]);
  eq('إجماليات الحركة متعددة الوحدات تبقى فارغة بدل رقم مختلط',
    pick(flowAllUnitsAgg.totals, ['inQty', 'outQty', 'net', 'pieces']),
    { inQty: null, outQty: null, net: null, pieces: null });
  check('ملخّص الحركة الإجمالي يعرض عمود الوحدة',
    flowAllUnitsAgg.columns.some((c) => c.key === 'unit' && c.label === 'الوحدة'), flowAllUnitsAgg.columns);
  eq('ملخّص حركة بلا بيانات يعطي سطراً إجمالياً صفرياً',
    db.stockFlowReport({ dateFrom: '2001-01-01', dateTo: '2001-01-02', mode: 'summary', warehouseMode: 'aggregate' }).rows,
  [{ warehouseName: 'كل المخازن', unit: '—', itemCount: 0, moves: 0, inQty: 0, outQty: 0, net: 0 }]);
  eq('تفصيل حركة مخزن واحد يبقىunchanged',
    db.stockFlowReport({ ...flowFilters, warehouseId: W1, mode: 'detail', warehouseMode: 'aggregate' }),
    db.stockFlowReport({ ...flowFilters, warehouseId: W1, mode: 'detail' }));
  eq('ملخّص حركة مخزن واحد يبقىunchanged',
    db.stockFlowReport({ ...flowFilters, warehouseId: W1, mode: 'summary', warehouseMode: 'aggregate' }),
    db.stockFlowReport({ ...flowFilters, warehouseId: W1, mode: 'summary' }));

  eq('تقرير الفئات يتجاهل warehouseMode', db.categoryReport({ warehouseMode: 'aggregate' }), db.categoryReport({}));
  eq('متابعة خام العميل تتجاهل warehouseMode', db.customerRawReport({ warehouseMode: 'aggregate' }), db.customerRawReport({}));
  const aggAfter = { docs: db.listDocuments({}).length, moves: db.reportQuery({}).rows.length, items: db.listItems().length };
  eq('تقارير التجمع لا تكتب شيئاً في البيانات', aggAfter, aggBefore);

  finish();

  function finish() {
    console.log('\n==== ' + pass + ' passed, ' + fail + ' failed ====');
    try { db.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    app.exit(fail ? 1 : 0);
  }
});