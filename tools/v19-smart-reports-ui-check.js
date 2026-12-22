'use strict';

/**
 * tools/v19-smart-reports-ui-check.js — Task 5 shell and Task 6 result renderer in a real window.
 * Uses a newly-created temporary database only; never opens the customer DB.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE npx --no-install electron tools/v19-smart-reports-ui-check.js
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-smart-ui-'));
const RENDERER = path.join(ROOT, 'src', 'renderer');
process.env.SAM_DATA_DIR = DATA;

const TABS = [
  'مطابقة الإنتاج والتكاليف',
  'العملاء والمبيعات',
  'الأكثر والأقل مبيعاً',
  'الخطط المستقبلية',
  'المنتجات الجاهزة'
];
const PROFILE_ROLES = [
  'raw_new', 'raw_reworked', 'raw_return', 'good',
  'defect_pre', 'defect_post', 'ready_made', 'excluded'
];
const PRICE_ROLES = [
  'raw_new_cost', 'raw_reworked_cost', 'good_sale_price', 'ready_cost', 'ready_sale_price'
];
const MUTATION_APIS = new Set([
  'saveDocument', 'saveIssue', 'saveReceipt', 'deleteDocument', 'deleteMove',
  'deleteIssue', 'deleteReceipt', 'saveTolling', 'deleteTolling', 'deleteScrap',
  'saveArchive', 'deleteArchive',
  'addItem', 'updateItem', 'deleteItem', 'deleteItemImpact',
  'addParty', 'updateParty', 'deleteParty',
  'addWarehouse', 'updateWarehouse', 'deleteWarehouse'
]);

function resultFixture(page, parts) {
  return {
    page,
    title: 'تقرير اختبار',
    subtitle: 'فترة ثابتة مستقلة عن خادم التقارير',
    generatedAt: '2026-11-28T12:00:00.000Z',
    filters: { page },
    summary: [],
    rows: [],
    totals: {},
    charts: [],
    quality: [{ level: 'ok', code: 'fixture_ok', text: 'بيانات fixture مكتملة.' }],
    provenance: { rules: ['قاعدة اختبار ثابتة.'], source: 'v19 renderer fixture' },
    ...parts
  };
}

const RESULT_FIXTURES = {
  production: resultFixture('production', {
    title: 'مطابقة الإنتاج والتكاليف',
    summary: [
      { key: 'issued', label: 'الخام المصروف', value: 21600, unit: 'أمبول', tone: 'info' },
      { key: 'accounted', label: 'الكمية المفسّرة', value: 20700, unit: 'أمبول', tone: 'info' },
      { key: 'difference', label: 'الفرق غير المفسّر', value: 900, unit: 'أمبول', tone: 'bad' },
      { key: 'good', label: 'الإنتاج السليم', value: 18000, unit: 'أمبول', tone: 'ok' },
      { key: 'defect_rate', label: 'نسبة التالف', value: 0.0694444, unit: 'نسبة', tone: 'warn' },
      { key: 'quality_rate', label: 'معدل جودة للاختبار', value: 0.1157, unit: 'نسبة', tone: 'info' },
      { key: 'raw_cost', label: 'تكلفة الخام', value: 10800, unit: 'ريال يمني', tone: 'info' },
      { key: 'production_value', label: 'قيمة الإنتاج', value: 4500, unit: 'ريال يمني', tone: 'info' },
      { key: 'margin', label: 'هامش الإنتاج التقديري', value: null, unit: 'ريال يمني', tone: 'warn' }
    ],
    rows: [
      {
        profileId: 7, profileName: 'قالب 1080', condition: 'combined', unit: 'أمبول',
        issued: 21600, good: 18000, defectPre: 600, defectPost: 900, rawReturn: 1200,
        accounted: 20700, difference: 900, status: 'shortage', attribution: 'combined',
        yieldRate: 0.8333333, defectRate: 0.0694444, baselineMedian: 0.05, baselineP75: 0.08,
        target: null, defectStatus: 'high', rawCost: 10800, productionValue: 4500,
        margin: null, estimated: false
      },
      {
        profileId: 7, profileName: 'قالب 1080', condition: 'new', unit: 'أمبول',
        issued: 12000, good: null, defectPre: 200, defectPost: 300, rawReturn: null,
        accounted: null, difference: null, status: 'incomplete', attribution: 'manual',
        yieldRate: null, defectRate: 0.0416667, baselineMedian: 0.03, baselineP75: 0.05,
        target: 0.04, defectStatus: 'above_target', rawCost: 6000, productionValue: null,
        margin: null, estimated: false
      },
      {
        profileId: 7, profileName: 'قالب 1080', condition: 'reworked', unit: 'أمبول',
        issued: 9600, good: null, defectPre: 400, defectPost: 600, rawReturn: null,
        accounted: null, difference: null, status: 'incomplete', attribution: 'manual',
        yieldRate: null, defectRate: 0.1041667, baselineMedian: 0.09, baselineP75: 0.12,
        target: 0.1, defectStatus: 'high', rawCost: 4800, productionValue: null,
        margin: null, estimated: false
      }
    ],
    totals: {
      issued: 21600, good: 18000, defectPre: 600, defectPost: 900, rawReturn: 1200,
      accounted: 20700, difference: 900, yieldRate: 0.8333333, defectRate: 0.0694444,
      rawCost: 10800, productionValue: 4500, margin: null, estimated: false,
      unitsCompatible: true, mappingsComplete: true, closed: true
    },
    charts: [
      {
        type: 'stack', key: 'production_reconciliation', title: 'مطابقة الخام والمخرجات', total: 21600,
        segments: [
          { key: 'good', label: 'سليم', value: 18000, color: '#059669' },
          { key: 'defect_pre', label: 'تالف قبل الإنتاج', value: 600, color: '#dc2626' },
          { key: 'defect_post', label: 'تالف بعد الإنتاج', value: 900, color: '#d97706' },
          { key: 'raw_return', label: 'خام مرتجع', value: 1200, color: '#1d4ed8' },
          { key: 'difference', label: 'فرق غير مفسّر', value: 900, color: '#7c3aed' }
        ]
      },
      {
        type: 'bars', key: 'defects_by_condition', title: 'مقارنة التالف: جديد ومحرز',
        labels: ['خام جديد', 'خام محرز'],
        series: [
          { key: 'defect_rate', label: 'نسبة التالف', color: '#dc2626', values: [0.0416667, 0.1041667] },
          { key: 'baseline_median', label: 'الوسيط التاريخي', color: '#0891b2', values: [0.03, 0.09] },
          { key: 'baseline_p75', label: 'P75 التاريخي', color: '#7c3aed', values: [0.05, 0.12] },
          { key: 'target', label: 'الهدف اليدوي', color: '#1d4ed8', values: [0.04, 0.1] }
        ]
      }
    ],
    quality: [
      { level: 'ok', code: 'mappings_complete', text: 'روابط الإنتاج مكتملة.' },
      { level: 'warn', code: 'condition_allocation_manual', text: 'توزيع التالف بين الجديد والمحرز يدوي.' },
      { level: 'bad', code: 'ledger_mismatch', text: 'توجد اختلافات تحتاج مراجعة.' }
    ]
  }),
  customers: resultFixture('customers', {
    title: 'العملاء والمبيعات',
    summary: [
      { key: 'customers', label: 'عدد العملاء', value: 2, unit: 'عميل', tone: 'info' },
      { key: 'invoices', label: 'الفواتير', value: 3, unit: 'فاتورة', tone: 'info' },
      { key: 'net_value', label: 'صافي المبيعات', value: 4500, unit: 'ريال يمني', tone: 'ok' },
      { key: 'missing_value_docs', label: 'فواتير بلا قيمة', value: 1, unit: 'فاتورة', tone: 'warn' }
    ],
    rows: [
      {
        partyId: 11, partyName: 'عميل ألف', invoices: 2, distinctItems: 2, netValue: 3000,
        missingValueDocs: 0, share: 0.6666667, lastPurchase: '2026-11-20', topItemName: 'منتج أ',
        basket: [
          { itemId: 1, itemName: 'منتج أ', unit: 'علبة', netQty: 80 },
          { itemId: 2, itemName: 'منتج ب', unit: 'علبة', netQty: 20 }
        ]
      },
      {
        partyId: 12, partyName: 'عميل باء', invoices: 1, distinctItems: 1, netValue: 1500,
        missingValueDocs: 1, share: 0.3333333, lastPurchase: '2026-11-10', topItemName: 'منتج ج',
        basket: [{ itemId: 3, itemName: 'منتج ج', unit: 'حبة', netQty: 50 }]
      }
    ],
    totals: { customers: 2, invoices: 3, netValue: 4500, missingValueDocs: 1 },
    charts: [{
      type: 'donut', key: 'customer_share', title: 'حصة العملاء من المبيعات',
      segments: [
        { key: 'customer_11', label: 'عميل ألف', value: 3000, color: '#1d4ed8' },
        { key: 'customer_12', label: 'عميل باء', value: 1500, color: '#059669' }
      ]
    }]
  }),
  ranking: resultFixture('ranking', {
    title: 'الأكثر والأقل مبيعاً',
    summary: [
      { key: 'products', label: 'الأصناف المصنفة', value: 3, unit: 'صنف', tone: 'info' },
      { key: 'customers', label: 'العملاء المصنفون', value: 3, unit: 'عميل', tone: 'info' },
      { key: 'top5_concentration', label: 'تركّز أكبر ٥ عملاء', value: 0.6, unit: 'نسبة', tone: 'info' },
      { key: 'top10_concentration', label: 'تركّز أكبر ١٠ عملاء', value: 1, unit: 'نسبة', tone: 'info' }
    ],
    rows: [
      { section: 'top_products', rank: 1, entityType: 'item', id: 1, name: 'منتج أ', unit: 'علبة', netQty: 100, netValue: 3000, invoices: 2, distinctItems: 1, share: 0.5, lastPurchase: '2026-11-20', basket: [] },
      { section: 'bottom_products', rank: 1, entityType: 'item', id: 2, name: 'منتج ب', unit: 'علبة', netQty: 10, netValue: 300, invoices: 1, distinctItems: 1, share: 0.02, lastPurchase: '2026-11-10', basket: [] },
      { section: 'top_products', rank: 1, entityType: 'item', id: 3, name: 'منتج ج', unit: 'حبة', netQty: 50, netValue: null, invoices: 1, distinctItems: 1, share: 1, lastPurchase: '2026-11-18', basket: [] },
      { section: 'bottom_products', rank: 1, entityType: 'item', id: 3, name: 'منتج ج', unit: 'حبة', netQty: 50, netValue: null, invoices: 1, distinctItems: 1, share: 1, lastPurchase: '2026-11-18', basket: [] },
      { section: 'zero_sale_products', rank: null, entityType: 'item', id: 4, name: 'منتج لم يباع', unit: 'علبة', netQty: 0, netValue: null, invoices: 0, distinctItems: 0, share: null, lastPurchase: null, basket: [] },
      { section: 'top_customers', rank: 1, entityType: 'customer', id: 11, name: 'عميل ألف', unit: null, netQty: null, netValue: 3000, invoices: 2, distinctItems: 2, share: 0.6, lastPurchase: '2026-11-20', basket: [{ itemId: 1, itemName: 'منتج أ', unit: 'علبة', netQty: 80 }, { itemId: 2, itemName: 'منتج ب', unit: 'حبة', netQty: 20 }] },
      { section: 'top_customers', rank: 2, entityType: 'customer', id: 15, name: 'عميل جيم', unit: null, netQty: null, netValue: 2000, invoices: 1, distinctItems: 2, share: 0.4, lastPurchase: '2026-11-18', basket: [{ itemId: 1, itemName: 'منتج أ', unit: 'علبة', netQty: 10 }, { itemId: 3, itemName: 'منتج ج', unit: 'حبة', netQty: 50 }] },
      { section: 'bottom_customers', rank: 1, entityType: 'customer', id: 12, name: 'عميل باء', unit: null, netQty: null, netValue: 1500, invoices: 1, distinctItems: 1, share: 0.3333333, lastPurchase: '2026-11-10', basket: [{ itemId: 3, itemName: 'منتج ج', unit: 'حبة', netQty: 50 }] },
      { section: 'inactive_customers', rank: null, entityType: 'customer', id: 13, name: 'عميل غير نشط', unit: null, netQty: null, netValue: null, invoices: 0, distinctItems: 0, share: null, lastPurchase: '2026-01-01', basket: [] },
      { section: 'incomplete_customers', rank: null, entityType: 'customer', id: 14, name: 'عميل ناقص البيانات', unit: null, netQty: null, netValue: null, invoices: 1, distinctItems: null, share: null, lastPurchase: null, missingValueDocs: 1, basket: [] }
    ],
    totals: {
      productsByUnit: [
        { unit: 'علبة', top: [{ name: 'منتج أ', netQty: 100 }], bottom: [{ name: 'منتج ب', netQty: 10 }] },
        { unit: 'حبة', top: [{ name: 'منتج ج', netQty: 50 }], bottom: [{ name: 'منتج ج', netQty: 50 }] }
      ],
      zeroSaleProducts: [{ id: 4, name: 'منتج لم يباع', unit: 'علبة', netQty: 0 }],
      concentration: { top5: 0.6, top10: 1 }
    },
    charts: [{
      type: 'bars', key: 'top_products_علبة', title: 'الأكثر مبيعاً — علبة',
      labels: ['منتج أ'],
      series: [{ key: 'net_qty', label: 'الكمية الصافية', color: '#059669', values: [100] }]
    }]
  }),
  ready: resultFixture('ready', {
    title: 'المنتجات الجاهزة',
    summary: [
      { key: 'net_qty', label: 'صافي الكمية', value: 150, unit: 'علبة', tone: 'info' },
      { key: 'estimated_revenue', label: 'الإيراد التقديري', value: 4500, unit: 'ريال يمني', tone: 'ok' },
      { key: 'estimated_cost', label: 'التكلفة التقديرية', value: null, unit: 'ريال يمني', tone: 'warn' },
      { key: 'estimated_profit', label: 'الربح التقديري', value: null, unit: 'ريال يمني', tone: 'warn' }
    ],
    rows: [
      { itemId: 21, itemName: 'جاهز أ', unit: 'علبة', netQty: 100, cost: 500, salePrice: 45, estimatedRevenue: 4500, estimatedCost: 500, estimatedProfit: 4000, estimated: false },
      { itemId: 22, itemName: 'جاهز ب', unit: 'علبة', netQty: 50, cost: null, salePrice: null, estimatedRevenue: null, estimatedCost: null, estimatedProfit: null, estimated: false }
    ],
    totals: { netQty: 150, estimatedRevenue: 4500, estimatedCost: null, estimatedProfit: null },
    charts: [{
      type: 'bars', key: 'ready_quantities', title: 'كميات المنتجات الجاهزة',
      labels: ['جاهز أ', 'جاهز ب'],
      series: [{ key: 'net_qty', label: 'صافي الكمية', color: '#059669', values: [100, 50] }]
    }]
  }),
  plans: resultFixture('plans', {
    title: 'الخطط المستقبلية',
    summary: [
      { key: 'horizon_days', label: 'أفق التخطيط', value: 90, unit: 'يوم', tone: 'info' },
      { key: 'wape', label: 'خطأ التوقع WAPE', value: 0.18, unit: 'نسبة', tone: 'ok' },
      { key: 'history_days', label: 'أيام التاريخ', value: 180, unit: 'يوم', tone: 'info' },
      { key: 'confidence', label: 'مستوى الثقة', value: 'متوسط', unit: '', tone: 'warn' }
    ],
    rows: [
      { horizonDays: 30, itemId: 31, itemName: 'صنف مستقبلي', unit: 'علبة', historyDays: 180, meanDaily: 4, forecast: 120, conservative: 100, optimistic: 140, wape: 0.18, dataSufficient: true, backtestSufficient: true, confidence: 'medium' },
      { horizonDays: 90, itemId: 31, itemName: 'صنف مستقبلي', unit: 'علبة', historyDays: 180, meanDaily: 4, forecast: 360, conservative: 300, optimistic: 420, wape: 0.18, dataSufficient: true, backtestSufficient: true, confidence: 'medium' },
      { horizonDays: 365, itemId: 31, itemName: 'صنف مستقبلي', unit: 'علبة', historyDays: 180, meanDaily: 4, forecast: 1460, conservative: 1200, optimistic: 1720, wape: 0.18, dataSufficient: true, backtestSufficient: true, confidence: 'medium' }
    ],
    totals: {
      horizonDays: 90, dataSufficient: true, historyDays: 180, wape: 0.18,
      backtestSufficient: true, confidence: 'medium',
      actions: [
        { type: 'restock', title: 'أعد توريد صنف مستقبلي', reason: 'الطلب المتوقع أعلى من المتاح.', horizonDays: 90, kpi: 'forecast', expectedRange: '300 — 420', confidence: 'medium' },
        { type: 'review', title: 'راجع دقة التوقع', reason: 'تحسن WAPE قبل زيادة المخزون.', horizonDays: 90, kpi: 'wape', expectedRange: null, confidence: 'medium' }
      ]
    },
    charts: [{
      type: 'line', key: 'forecast_line', title: 'التوقع حسب الأفق',
      labels: ['30 يوم', '90 يوم', '365 يوم'],
      series: [
        { key: 'conservative', label: 'محافظ', color: '#d97706', values: [100, 300, 1200] },
        { key: 'forecast', label: 'أساسي', color: '#1d4ed8', values: [120, 360, 1460] },
        { key: 'optimistic', label: 'متفائل', color: '#059669', values: [140, 420, 1720] }
      ]
    }]
  })
};

let pass = 0;
let fail = 0;
let win = null;
let db = null;
let probe = null;
const rendererErrors = [];

function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  if (ok) pass += 1;
  else fail += 1;
}

function eq(name, got, want) {
  check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });
}

function localDate(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

async function waitFor(fn, label, timeout = 10000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`انتهت مهلة انتظار ${label}${last ? ': ' + last.message : ''}`);
}

function businessSnapshot() {
  const out = {};
  for (const table of ['documents', 'doc_lines', 'stock_moves']) {
    out[table] = probe.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
  }
  return out;
}

function stockSnapshot() {
  return {
    documents: probe.prepare('SELECT COUNT(*) n FROM documents').get().n,
    lines: probe.prepare('SELECT COUNT(*) n FROM doc_lines').get().n,
    moves: probe.prepare('SELECT COUNT(*) n FROM stock_moves').get().n,
    pieces: probe.prepare('SELECT COALESCE(SUM(piece_delta),0) n FROM stock_moves').get().n
  };
}

async function run() {
  db = require(path.join(ROOT, 'src', 'main', 'db.js'));
  const info = db.init(DATA);
  eq('the check opens only its temporary sam.db', info.path, path.join(DATA, 'sam.db'));
  probe = new Database(info.path, { readonly: true });

  const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
  session.ensureSeed();
  db.addWarehouse({ code: 'W1', name: 'المخزن الرئيسي', location: 'صنعاء' });
  const W2 = db.addWarehouse({ code: 'W2', name: 'المخزن الفرعي', location: 'عدن' }).id;
  const W1 = db.getMainWarehouse().id;
  const rawNew = db.addItem({ code: 'RAW-NEW', name: 'خام جديد', base_unit: 'أمبول', category: 'خام' });
  const rawReworked = db.addItem({ code: 'RAW-REWORK', name: 'خام محرز', base_unit: 'أمبول', category: 'خام' });
  const rawReturn = db.addItem({ code: 'RAW-RETURN', name: 'خام مرتجع', base_unit: 'أمبول', category: 'خام' });
  const good = db.addItem({ code: 'GOOD', name: 'منتج سليم', base_unit: 'علبة', category: 'منتج تام' });
  const defectPre = db.addItem({ code: 'DEFECT-PRE', name: 'تالف قبل الإنتاج', base_unit: 'علبة', category: 'منتج تام' });
  const defectPost = db.addItem({ code: 'DEFECT-POST', name: 'تالف بعد الإنتاج', base_unit: 'علبة', category: 'منتج تام' });
  const ready = db.addItem({
    code: 'READY', name: 'منتج جاهز', base_unit: 'علبة', category: 'منتج جاهز',
    pieces_per_carton: 10
  });
  Object.assign(RESULT_FIXTURES.ready.rows[0], {
    itemId: ready.id, itemName: ready.name, netQty: 103
  });
  const excluded = db.addItem({ code: 'EXCLUDED', name: 'صنف مستبعد', base_unit: 'حبة', category: 'أخرى' });
  const customer = db.addParty({ name: 'عميل الاختبار', phone: '0555', type: 'customer' });
  db.addParty({ name: 'مورد الاختبار', phone: '0444', type: 'supplier' });
  db.saveDocument({
    kind: 'sale', external_no: 'SMART-UI-1', doc_date: '2026-11-10', invoice_value: '412,500',
    party_id: customer.id, warehouse_id: W1,
    lines: [{ item_id: good.id, warehouse_id: W1, bucket: 'good', pieces: 100 }]
  });

  const seededProfile = db.smartProfileSave({
    name: 'قالب كبير للاختبار', size_label: '1080', tolerance: 0,
    items: [
      { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
      { role: 'raw_reworked', item_id: rawReworked.id, source_kind: 'prod_issue' },
      { role: 'raw_return', item_id: rawReturn.id, source_kind: 'prod_issue' },
      { role: 'good', item_id: good.id, source_kind: 'prod_receipt' },
      { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
      { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' },
      { role: 'ready_made', item_id: ready.id, source_kind: 'sale' },
      { role: 'excluded', item_id: excluded.id, source_kind: 'sale' }
    ]
  });
  db.smartPriceSave({
    profile_id: seededProfile.id, role: 'good_sale_price', amount: 20, valid_from: '2026-11-01'
  });
  db.smartPriceSave({
    profile_id: seededProfile.id, role: 'good_sale_price', amount: 888, valid_from: '2026-01-01', valid_to: '2026-09-30'
  });
  db.smartPriceSave({
    profile_id: seededProfile.id, role: 'good_sale_price', amount: 999, valid_from: '2099-01-01'
  });
  db.smartTargetSave({
    profile_id: seededProfile.id, condition: 'new', defect_rate: 0.02, valid_from: '2026-11-01'
  });
  db.addUser({
    username: 'reports-only', full_name: 'مستخدم تقارير فقط', role: 'user',
    screens: ['reports'], perms: { view: true }
  }, session.makeCredentials('reports123'));

  const beforeBusinessWrites = businessSnapshot();
  require(path.join(ROOT, 'src', 'main', 'ipc-db'))();
  require(path.join(ROOT, 'src', 'main', 'ipc-auth'))(() => win);
  require(path.join(ROOT, 'src', 'main', 'ipc'))(() => win);
  ipcMain.handle('update:state', () => ({ ok: true, data: { status: 'idle', percent: 0 } }));

  win = new BrowserWindow({
    width: 1440, height: 900, show: false,
    webPreferences: {
      preload: path.join(ROOT, 'src', 'main', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.webContents.on('console-message', (...args) => {
    const data = typeof args[0] === 'object' && args[0] ? args[0] : { level: args[1], message: args[2] };
    const level = typeof data.level === 'string' ? ({ error: 3, warning: 2 })[data.level] ?? 0 : data.level;
    if (level >= 3) rendererErrors.push(String(data.message || ''));
  });
  win.webContents.on('page-error', (error) => {
    rendererErrors.push(error && error.stack ? error.stack : String(error));
  });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const nextFrame = () => js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const openSmart = async () => {
    await js(`document.getElementById('btnSmartReports').click()`);
    await waitFor(() => js(`SamSmartReports.state.active === true`), 'smart workspace activation');
    await waitFor(() => js(`SamSmartReports.state.profiles.length > 0`), 'smart references');
  };
  const pickCombo = async (selector, label) => js(`(() => {
    const host = document.querySelector(${JSON.stringify(selector)});
    if (!host) return false;
    const input = host.querySelector('.combo-input');
    if (!input) return false;
    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    input.click();
    const pop = [...document.querySelectorAll('.combo-pop')].find(p => getComputedStyle(p).display !== 'none');
    const option = pop && [...pop.querySelectorAll('.combo-opt')].find(n => {
      const text = n.querySelector('.label');
      return text && text.textContent.trim() === ${JSON.stringify(label)};
    });
    if (!option) return false;
    option.click();
    return true;
  })()`);
  const comboOptions = async (selector) => js(`(() => {
    const host = document.querySelector(${JSON.stringify(selector)});
    const input = host && host.querySelector('.combo-input');
    if (!input) return [];
    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    input.click();
    const pop = [...document.querySelectorAll('.combo-pop')].find(p => getComputedStyle(p).display !== 'none');
    return pop ? [...pop.querySelectorAll('.combo-opt .label')].map(n => n.textContent.trim()) : [];
  })()`);
  const lastModal = () => "[...document.querySelectorAll('.overlay .modal')].at(-1)";
  const clickModalSaveCode = () => `(() => {
    const modal = ${lastModal()};
    const button = modal && [...modal.querySelectorAll('.modal-foot .btn-primary')].find(b => b.textContent.includes('حفظ'));
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`;
  const clickModalSave = () => js(clickModalSaveCode());
  const selectAndRun = async (page) => {
    const before = stockSnapshot();
    const outcome = await js(`(async () => {
      document.querySelector('#srTabs [data-sr-tab="${page}"]').click();
      const outcome = await SamSmartReports.run();
      return { ok: outcome.ok, page: SamSmartReports.state.result && SamSmartReports.state.result.page };
    })()`);
    eq(`${page} UI run preserves document/line/move counts and piece sum`, stockSnapshot(), before);
    return outcome;
  };

  await win.loadFile(path.join(RENDERER, 'login.html'));
  await waitFor(() => js(`!!window.sam && !!window.sam.auth`), 'preload bridge');
  await js(`sam.auth.login('admin','admin123')`);
  await waitFor(() => js(`!!document.querySelector('.nav-item[data-view="reports"]')`), 'main renderer');
  await js(`localStorage.removeItem('sam.docreports.v1')`);
  await js(`localStorage.removeItem('sam.smartreports.v1')`);
  await js(`document.querySelector('.nav-item[data-view="reports"]').click()`);
  await waitFor(() => js(`document.querySelectorAll('#drKinds .dr-kind').length === 14`), 'existing reports');

  const hasInterface = await js(`(() => {
    if (!window.SamSmartReports) return false;
    return ['load','show','back','run','print','pdf','excel','sheetNode'].every(name => typeof SamSmartReports[name] === 'function');
  })()`);
  check('the public smart-reports interface is present', hasInterface);
  if (!hasInterface) return;

  await js(`(() => {
    window.__smartCalls = [];
    window.__smartPayloads = [];
    window.__smartRunPayloads = [];
    window.__smartFixtures = ${JSON.stringify(RESULT_FIXTURES)};
    window.__smartFailRun = false;
    window.__smartUseRealReports = false;
    window.__smartFilterProbe = null;
    window.__smartClosedProbe = false;
    window.__smartRealCall = SamDB.call.bind(SamDB);
    const original = window.__smartRealCall;
    SamDB.call = async (name, ...args) => {
      window.__smartCalls.push(name);
      window.__smartPayloads.push({ name, args });
      if (name === 'smartReportRun') {
        window.__smartRunPayloads.push({ name, args });
        if (window.__smartFailRun) throw new Error('خطأ fixture متعمد');
        if (window.__smartUseRealReports) return original(name, ...args);
        const fixture = window.__smartFixtures[args[0] && args[0].page];
        if (!fixture) throw new Error('fixture غير موجود للصفحة المطلوبة');
        const result = JSON.parse(JSON.stringify(fixture));
        const filters = args[0] || {};
        result.filters = { ...result.filters, ...filters };
        if (window.__smartClosedProbe && result.page === 'production') {
          const combined = result.rows.find(row => row.condition === 'combined');
          if (combined) combined.status = filters.closed === false ? 'wip' : 'shortage';
          result.totals.closed = filters.closed !== false;
        }
        if (window.__smartFilterProbe) {
          const key = window.__smartFilterProbe;
          const raw = filters[key];
          const value = key === 'defectAllocation' ? JSON.stringify(raw || {})
            : Array.isArray(raw) ? raw.join(',') : String(raw);
          result.subtitle = 'نتيجة الفلتر: ' + value;
          result.summary = [{ key: 'filter_probe', label: 'قيمة الفلتر', value, unit: '', tone: 'info' }];
        }
        return result;
      }
      return original(name, ...args);
    };
  })()`);
  await openSmart();

  const shell = await js(`(() => ({
    view: document.getElementById('v-reports').classList.contains('active'),
    smart: getComputedStyle(document.getElementById('smartReports')).display !== 'none',
    docs: getComputedStyle(document.getElementById('docReportsMain')).display === 'none',
    manager: !!document.getElementById('srProfileManager'),
    output: !!document.getElementById('srOutput'),
    inputs: !!document.getElementById('srInputs'),
    paper: !!document.getElementById('srPaper'),
    orient: !!document.getElementById('srOrient')
  }))()`);
  check('smart workspace opens inside the unchanged Reports view', shell.view && shell.smart && shell.docs, shell);
  check('required shell and profile-manager nodes exist', shell.manager && shell.output && shell.inputs, shell);
  check('visible smart paper and orientation controls exist', shell.paper && shell.orient, shell);

  eq('the five tabs have the exact Arabic labels and order',
    await js(`[...document.querySelectorAll('#srTabs [data-sr-tab]')].map(x => x.textContent.trim())`), TABS);
  const calls = await js(`window.__smartCalls.slice()`);
  check('references are loaded through smartReferences', calls.includes('smartReferences'), calls);
  check('the smart workspace does not use inventory mutation APIs',
    calls.every((name) => !MUTATION_APIS.has(name)), calls);

  const layout = await js(`(() => {
    const input = document.getElementById('srInputs').getBoundingClientRect();
    const output = document.getElementById('srOutput').getBoundingClientRect();
    return { inputLeft: input.left, inputRight: input.right, outputLeft: output.left, outputRight: output.right,
      inputWidth: input.width, outputWidth: output.width };
  })()`);
  check('inputs are on the right and output is on the left', layout.inputLeft > layout.outputRight, layout);

  const filterLabels = await js(`(() => ['srWarehouses','srParties','srItems'].map(id => {
    const input = document.querySelector('#' + id + ' .combo-input');
    return input ? input.value : null;
  }))()`);
  check('every main multi-select visibly starts at «الكل»', filterLabels.every((text) => text === 'الكل'), filterLabels);
  for (const [id, label] of [['srWarehouses', 'المخزن الرئيسي'], ['srParties', 'عميل الاختبار'], ['srItems', 'خام جديد']]) {
    const options = await comboOptions(`#${id}`);
    check(`${id} exposes «الكل» as a real option`, options.includes('الكل'), options);
    check(`${id} can select a real reference`, await pickCombo(`#${id}`, label));
    const selected = await js(`SamSmartReports.state.${id === 'srWarehouses' ? 'warehouseIds' : id === 'srParties' ? 'partyIds' : 'itemIds'}.length`);
    check(`${id} stores a multi-selection`, selected === 1, selected);
    check(`${id} can clear back to «الكل»`, await pickCombo(`#${id}`, 'الكل'));
    eq(`${id} empty selection means no constraint`,
      await js(`SamSmartReports.state.${id === 'srWarehouses' ? 'warehouseIds' : id === 'srParties' ? 'partyIds' : 'itemIds'}`), []);
  }

  const inputText = await js(`document.getElementById('srInputs').textContent.replace(/\\s+/g, ' ').trim()`);
  for (const label of [
    'خام جديد', 'خام محرز', 'خام مرتجع للمخزن', 'منتج سليم',
    'تالف قبل الإنتاج', 'تالف بعد الإنتاج', 'منتج جاهز', 'أصناف مستبعدة',
    'تكلفة الخام الجديد', 'تكلفة الخام المحرز', 'سعر بيع السليم',
    'تكلفة المنتج الجاهز', 'سعر بيع المنتج الجاهز',
    'هدف تالف الخام الجديد', 'هدف تالف الخام المحرز', 'العملة', 'مؤشرات جودة البيانات'
  ]) check(`input label «${label}» is visible`, inputText.includes(label));

  eq('changing tabs updates the active page',
    await js(`(() => {
      const keys = ['customers','ranking','plans','ready','production'];
      const seen = [];
      for (const key of keys) {
        document.querySelector('#srTabs [data-sr-tab="' + key + '"]').click();
        seen.push(SamSmartReports.state.tab);
      }
      return seen;
    })()`), ['customers', 'ranking', 'plans', 'ready', 'production']);
  check('plans expose all three real horizons', await js(`(() => {
    const buttons = [...document.querySelectorAll('#srHorizons button')];
    return buttons.length === 3 && buttons.every(b => [30,90,365].includes(Number(b.dataset.horizon)));
  })()`));
  eq('the 90-day horizon is selectable', await js(`(() => {
    document.querySelector('#srHorizons [data-horizon="90"]').click();
    return SamSmartReports.state.horizonDays;
  })()`), 90);

  eq('period shortcuts update real dates', await js(`(() => {
    document.querySelector('#srPeriods [data-period="d30"]').click();
    return { period: SamSmartReports.state.period, from: SamSmartReports.state.dateFrom, to: SamSmartReports.state.dateTo };
  })()`), { period: 'd30', from: localDate(-29), to: localDate(0) });
  check('custom dates are accepted and reflected in state', await js(`(() => {
    const from = document.getElementById('srFrom');
    const to = document.getElementById('srTo');
    from.value = '2026-11-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-11-30'; to.dispatchEvent(new Event('change', { bubbles: true }));
    return SamSmartReports.state.period === 'custom' && SamSmartReports.state.dateFrom === '2026-11-01' && SamSmartReports.state.dateTo === '2026-11-30';
  })()`));
  check('custom date changes repaint date-sensitive prices and target inputs', await js(`(() => {
    const from = document.getElementById('srFrom');
    const to = document.getElementById('srTo');
    from.value = '2026-10-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-10-15'; to.dispatchEvent(new Event('change', { bubbles: true }));
    const absent = !document.getElementById('srPrices').textContent.includes('20')
      && document.getElementById('srTargetNew').value === ''
      && document.getElementById('srTargetReworked').value === '';
    from.value = '2026-11-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-11-15'; to.dispatchEvent(new Event('change', { bubbles: true }));
    const present = document.getElementById('srPrices').textContent.includes('20 ريال يمني')
      && document.getElementById('srTargetNew').value === '2';
    return absent && present;
  })()`));
  check('an inverted period shows an Arabic validation message', await js(`(() => {
    const from = document.getElementById('srFrom');
    from.value = '2026-12-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    const error = document.getElementById('srDateError');
    return !!error && error.textContent.includes('تاريخ البداية');
  })()`));
  await js(`(() => {
    const from = document.getElementById('srFrom');
    from.value = '2026-11-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  check('open/WIP wording changes without calling the difference a shortage', await js(`(() => {
    document.querySelector('#srClosed [data-closed="false"]').click();
    return SamSmartReports.state.closed === false && document.getElementById('srPeriodNote').textContent.includes('قيد التشغيل');
  })()`));
  check('currency changes repaint configured prices without stale currency', await js(`(() => {
    const currency = document.getElementById('srCurrency');
    currency.value = 'دولار'; currency.dispatchEvent(new Event('change', { bubbles: true }));
    const quality = document.getElementById('srShowQuality');
    quality.checked = false; quality.dispatchEvent(new Event('change', { bubbles: true }));
    const history = document.getElementById('srCompareHistory');
    history.checked = false; history.dispatchEvent(new Event('change', { bubbles: true }));
    return SamSmartReports.state.currency === 'دولار' && SamSmartReports.state.showQuality === false
      && SamSmartReports.state.compareHistory === false
      && document.getElementById('srPrices').textContent.includes('20 دولار');
  })()`));
  check('current-price fallback repaints as estimated only when enabled', await js(`(() => {
    const from = document.getElementById('srFrom');
    const to = document.getElementById('srTo');
    const fallback = document.getElementById('srCurrentPrice');
    from.value = '2026-10-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-10-15'; to.dispatchEvent(new Event('change', { bubbles: true }));
    fallback.checked = true; fallback.dispatchEvent(new Event('change', { bubbles: true }));
    const shown = document.getElementById('srPrices').textContent.includes('20 دولار')
      && document.getElementById('srPrices').textContent.includes('تقديري')
      && !document.getElementById('srPrices').textContent.includes('888')
      && !document.getElementById('srPrices').textContent.includes('999');
    fallback.checked = false; fallback.dispatchEvent(new Event('change', { bubbles: true }));
    from.value = '2026-11-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-11-15'; to.dispatchEvent(new Event('change', { bubbles: true }));
    const validAgain = document.getElementById('srPrices').textContent.includes('20')
      && !document.getElementById('srPrices').textContent.includes('تقديري');
    return shown && validAgain;
  })()`));
  check('all-period prices are labeled estimated even when fallback is off', await js(`(() => {
    document.querySelector('#srPeriods [data-period="all"]').click();
    const shown = document.getElementById('srPrices').textContent.includes('20 دولار')
      && document.getElementById('srPrices').textContent.includes('تقديري');
    const from = document.getElementById('srFrom');
    const to = document.getElementById('srTo');
    from.value = '2026-11-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-11-15'; to.dispatchEvent(new Event('change', { bubbles: true }));
    return shown;
  })()`));
  check('manual defect allocation validates non-negative numbers and builds numeric filters', await js(`(async () => {
    const ids = ['srAllocPreNew','srAllocPreReworked','srAllocPostNew','srAllocPostReworked'];
    const inputs = ids.map(id => document.getElementById(id));
    if (inputs.some(input => !input) || !document.getElementById('srAllocationNote')) return false;
    const note = document.getElementById('srAllocationNote').textContent;
    if (!note.includes('الجديد') || !note.includes('المحرز') || !note.includes('معاً')) return false;
    if (inputs.some(input => input.value !== '' || input.min !== '0')) return false;
    inputs[0].value = '-1'; inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
    if (!document.getElementById('srAllocationError').textContent.includes('غير سالب')) return false;
    const values = ['1','2','3','4'];
    inputs.forEach((input, index) => {
      input.value = values[index]; input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const result = await SamSmartReports.run();
    const allocation = result.filters && result.filters.defectAllocation;
    const sent = window.__smartRunPayloads.at(-1)?.args[0].defectAllocation;
    inputs.forEach(input => { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); });
    const blank = await SamSmartReports.run();
    return result.ok === true
      && JSON.stringify(allocation) === JSON.stringify({ preNew: 1, preReworked: 2, postNew: 3, postReworked: 4 })
      && JSON.stringify(sent) === JSON.stringify(allocation)
      && blank.ok === true
      && JSON.stringify(blank.filters.defectAllocation) === JSON.stringify({ preNew: null, preReworked: null, postNew: null, postReworked: null });
  })()`));

  check('the profile manager renders its add action', await js(`!!document.getElementById('srAddProfile')`));
  await js(`(() => { const button = document.getElementById('srAddProfile'); if (button) button.click(); return !!button; })()`);
  check('the add-profile action opens a modal', await js(`document.querySelectorAll('.overlay .modal').length === 1`));
  eq('the profile modal has one multi-select for every role',
    await js(`[...document.querySelectorAll('.overlay .modal [data-sr-role]')].map(n => n.dataset.srRole)`), PROFILE_ROLES);
  check('every role multi-select visibly offers «الكل»', await js(`[...document.querySelectorAll('.overlay .modal [data-sr-role]')].every(host => {
    const input = host.querySelector('.combo-input');
    return input && input.value === 'الكل';
  })`));
  eq('profile source choices are filtered by role and raw_return defaults to production issue', await js(`(() => {
    const expected = {
      raw_new: ['prod_issue'], raw_reworked: ['prod_issue'], raw_return: ['prod_issue', 'prod_receipt'],
      good: ['prod_receipt'], defect_pre: ['prod_receipt'], defect_post: ['prod_receipt'],
      ready_made: ['sale', 'sale_return'], excluded: ['prod_issue', 'prod_receipt', 'sale', 'sale_return']
    };
    return Object.fromEntries(Object.entries(expected).map(([role, values]) => {
      const select = document.getElementById('srSource_' + role);
      return [role, { values: select ? [...select.options].map(option => option.value) : [], selected: select ? select.value : null }];
    }));
  })()`), {
    raw_new: { values: ['prod_issue'], selected: 'prod_issue' },
    raw_reworked: { values: ['prod_issue'], selected: 'prod_issue' },
    raw_return: { values: ['prod_issue', 'prod_receipt'], selected: 'prod_issue' },
    good: { values: ['prod_receipt'], selected: 'prod_receipt' },
    defect_pre: { values: ['prod_receipt'], selected: 'prod_receipt' },
    defect_post: { values: ['prod_receipt'], selected: 'prod_receipt' },
    ready_made: { values: ['sale', 'sale_return'], selected: 'sale' },
    excluded: { values: ['prod_issue', 'prod_receipt', 'sale', 'sale_return'], selected: 'sale' }
  });
  check('an empty profile name shows an Arabic inline error', await js(`(() => {
    ${clickModalSaveCode()};
    return true;
  })()`).then(() => waitFor(() => js(`(() => {
    const modal = ${lastModal()};
    const error = modal && modal.querySelector('.sr-form-error');
    return error && error.textContent.includes('اسم القالب');
  })()`), 'profile validation')));
  check('profile role selections can be saved', await js(`(() => {
    const modal = ${lastModal()};
    modal.querySelector('#srProfileName').value = 'قالب الاختبار الجديد';
    modal.querySelector('#srProfileName').dispatchEvent(new Event('input', { bubbles: true }));
    modal.querySelector('#srProfileSize').value = '1080';
    modal.querySelector('#srProfileTolerance').value = '1';
    return true;
  })()`).then(async () => {
    check('raw_new can be selected in the manager', await pickCombo('.overlay .modal [data-sr-role="raw_new"]', 'خام جديد'));
    check('raw_return can be selected in the manager', await pickCombo('.overlay .modal [data-sr-role="raw_return"]', 'خام مرتجع'));
    check('ready_made can be selected in the manager', await pickCombo('.overlay .modal [data-sr-role="ready_made"]', 'منتج جاهز'));
    await clickModalSave();
    await waitFor(() => js(`document.querySelectorAll('.overlay .modal').length === 0`), 'profile save');
    return true;
  }));
  const newProfileId = await js(`SamSmartReports.state.profileId`);
  const newProfile = db.smartProfilesList().find((profile) => profile.id === newProfileId);
  check('the saved profile is selected and has a real ID', Number.isSafeInteger(newProfileId) && newProfileId !== seededProfile.id && !!newProfile, newProfileId);
  eq('the manager persists raw_return and ready_made mappings',
    newProfile ? newProfile.items.map((item) => item.role).sort() : [], ['raw_new', 'raw_return', 'ready_made']);

  await js(`document.getElementById('srManagePrices').click()`);
  eq('the price manager exposes all five price roles',
    await js(`[...document.querySelectorAll('.overlay .modal #srPriceRole option')].map(o => o.value)`), PRICE_ROLES);
  check('an empty price shows an Arabic inline error', await clickModalSave().then(() => waitFor(() => js(`(() => {
    const modal = ${lastModal()};
    const error = modal && modal.querySelector('.sr-form-error');
    return error && error.textContent.includes('السعر');
  })()`), 'price validation')));
  check('a valid price is saved through smartPriceSave', await js(`(() => {
    const modal = ${lastModal()};
    const role = modal.querySelector('#srPriceRole');
    role.value = 'raw_new_cost'; role.dispatchEvent(new Event('change', { bubbles: true }));
    modal.querySelector('#srPriceAmount').value = '12.5';
    modal.querySelector('#srPriceFrom').value = '2026-11-01';
    modal.querySelector('#srPriceNote').value = 'سعر اختبار';
    return true;
  })()`).then(async () => {
    await clickModalSave();
    await waitFor(() => js(`document.querySelectorAll('.overlay .modal').length === 0`), 'price save');
    return true;
  }));
  const savedPrice = db.smartPricesList(newProfileId).find((price) => price.role === 'raw_new_cost');
  check('the new price is persisted with a numeric amount', savedPrice && savedPrice.amount === 12.5, savedPrice);

  await js(`document.getElementById('srManagePrices').click()`);
  await js(`(() => {
    const modal = ${lastModal()};
    modal.querySelector('#srPriceRole').value = 'good_sale_price';
    modal.querySelector('#srPriceAmount').value = '77';
    modal.querySelector('#srPriceFrom').value = '2026-11-01';
    return true;
  })()`);
  await js(`(() => {
    window.__smartSaveOriginal = SamDB.call;
    const original = SamDB.call.bind(SamDB);
    SamDB.call = (name, ...args) => {
      if (name === 'smartPriceSave') {
        return new Promise((resolve, reject) => {
          window.__releaseSmartSave = () => original(name, ...args).then(resolve, reject);
        });
      }
      return original(name, ...args);
    };
    return true;
  })()`);
  await clickModalSave();
  await waitFor(() => js(`typeof window.__releaseSmartSave === 'function'`), 'delayed price save start');
  const pendingSave = await js(`(() => {
    const modal = ${lastModal()};
    const overlay = modal && modal.closest('.overlay');
    const cancel = modal && [...modal.querySelectorAll('.modal-foot button')]
      .find(button => button.textContent.includes('إلغاء'));
    const progress = modal && modal.querySelector('.sr-save-progress');
    if (cancel) cancel.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    if (overlay) overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return {
      modalCount: document.querySelectorAll('.overlay .modal').length,
      cancelDisabled: !!cancel && cancel.disabled,
      progress: progress ? progress.textContent.trim() : '',
      busy: !!modal && modal.getAttribute('aria-busy') === 'true'
    };
  })()`);
  check('pending manager save shows Arabic progress and blocks cancel, Escape, and outside close',
    pendingSave.modalCount === 1 && pendingSave.cancelDisabled && pendingSave.busy
      && pendingSave.progress.includes('جارٍ الحفظ'), pendingSave);
  await js(`window.__releaseSmartSave()`);
  await waitFor(() => js(`document.querySelectorAll('.overlay .modal').length === 0`), 'delayed price save completion');
  await js(`(() => {
    SamDB.call = window.__smartSaveOriginal;
    delete window.__smartSaveOriginal;
    delete window.__releaseSmartSave;
    return true;
  })()`);
  check('the blocked manager save persists only after its pending operation resolves',
    db.smartPricesList(newProfileId).some((price) => price.role === 'good_sale_price' && price.amount === 77));

  await js(`document.getElementById('srManageTargets').click()`);
  eq('the target manager supports new and reworked',
    await js(`[...document.querySelectorAll('.overlay .modal #srTargetCondition option')].map(o => o.value)`), ['new', 'reworked']);
  check('the target manager saves a reworked target', await js(`(() => {
    const modal = ${lastModal()};
    const condition = modal.querySelector('#srTargetCondition');
    condition.value = 'reworked'; condition.dispatchEvent(new Event('change', { bubbles: true }));
    modal.querySelector('#srTargetRate').value = '4';
    modal.querySelector('#srTargetFrom').value = '2026-11-01';
    return true;
  })()`).then(async () => {
    await clickModalSave();
    await waitFor(() => js(`document.querySelectorAll('.overlay .modal').length === 0`), 'target save');
    return true;
  }));
  const savedTarget = db.smartTargetsList(newProfileId).find((target) => target.condition === 'reworked');
  check('the reworked target is stored as a fraction', savedTarget && savedTarget.defect_rate === 0.04, savedTarget);

  await js(`document.getElementById('srManageTargets').click()`);
  const targetScope = await js(`(() => {
    const select = ${lastModal()} && ${lastModal()}.querySelector('#srTargetItem');
    return select ? [...select.options].map(option => ({ value: option.value, label: option.textContent.trim() })) : [];
  })()`);
  check('the target manager offers a profile-wide goal and real item-specific goals',
    targetScope.length > 1 && targetScope[0].value === '' && targetScope[0].label === 'هدف عام للقالب'
      && targetScope.some(option => option.label === 'خام جديد'), targetScope);
  if (targetScope.length > 1) {
    await js(`(() => {
      const modal = ${lastModal()};
      modal.querySelector('#srTargetCondition').value = 'new';
      modal.querySelector('#srTargetItem').value = ${JSON.stringify(String(rawNew.id))};
      modal.querySelector('#srTargetRate').value = '5';
      modal.querySelector('#srTargetFrom').value = '2026-11-01';
      return true;
    })()`);
    await clickModalSave();
    await waitFor(() => js(`document.querySelectorAll('.overlay .modal').length === 0`), 'item-specific target save');
    const itemTargetPayload = await js(`(() => {
      const entry = window.__smartPayloads.filter(entry => entry.name === 'smartTargetSave').at(-1);
      return entry ? entry.args[0] : null;
    })()`);
    check('item-specific target saves send item_id in smartTargetSave',
      itemTargetPayload && itemTargetPayload.condition === 'new' && itemTargetPayload.item_id === rawNew.id,
      itemTargetPayload);
  } else {
    await js(`(() => {
      const modal = ${lastModal()};
      const cancel = modal && [...modal.querySelectorAll('.modal-foot button')]
        .find(button => button.textContent.includes('إلغاء'));
      if (cancel) cancel.click();
      return true;
    })()`);
  }

  check('manual target inputs save both conditions', await js(`(() => {
    document.getElementById('srTargetNew').value = '2.5';
    document.getElementById('srTargetReworked').value = '3';
    document.getElementById('srSaveTargets').click();
    return true;
  })()`).then(async () => {
    await waitFor(() => js(`!document.getElementById('srSaveTargets').disabled`), 'inline target save');
    const targets = await js(`SamSmartReports.state.targets`);
    return targets.new === '2.5' && targets.reworked === '3';
  }));
  const inlineTargets = db.smartTargetsList(newProfileId);
  check('inline targets use smartTargetSave and preserve separate rates',
    inlineTargets.some((target) => target.condition === 'new' && target.defect_rate === 0.025)
      && inlineTargets.some((target) => target.condition === 'reworked' && target.defect_rate === 0.03), inlineTargets);

  await js(`(() => {
    const quality = document.getElementById('srShowQuality');
    quality.checked = true;
    quality.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);

  eq('production runs against the injected SmartReportResult fixture', await selectAndRun('production'), { ok: true, page: 'production' });
  const productionView = await js(`(() => {
    const output = document.getElementById('srOutput');
    const margin = output.querySelector('[data-sr-key="margin"] .sr-kpi-value');
    const charts = [...output.querySelectorAll('.sr-chart svg')].map(svg => ({
      viewBox: svg.getAttribute('viewBox'), role: svg.getAttribute('role'), text: svg.textContent
    }));
    return {
      text: output.textContent.replace(/\\s+/g, ' ').trim(),
      margin: margin && margin.textContent.trim(),
      charts,
      canvas: output.querySelectorAll('canvas').length,
      quality: [...output.querySelectorAll('[data-sr-quality]')].map(node => node.dataset.srQuality),
      table: output.querySelector('.sr-production-table')?.textContent.replace(/\\s+/g, ' ').trim() || '',
      kpis: [...output.querySelectorAll('.sr-kpi')].map(card => {
        const plate = card.querySelector('.t3d');
        return {
          key: card.dataset.srKey,
          icon: plate?.querySelector('use')?.getAttribute('href') || '',
          tone: plate?.classList.contains('tone-info') ? 'info'
            : plate?.classList.contains('tone-ok') ? 'ok'
            : plate?.classList.contains('tone-warn') ? 'warn'
            : plate?.classList.contains('tone-adjust') ? 'bad' : 'neutral',
          color: plate ? getComputedStyle(plate).getPropertyValue('--t').trim() : ''
        };
      })
    };
  })()`);
  check('production renders KPI cards, reconciliation, defect bars, table, costs, and quality badges',
    productionView.text.includes('الخام المصروف') && productionView.text.includes('مطابقة الخام والمخرجات')
      && productionView.text.includes('مقارنة التالف: جديد ومحرز') && productionView.text.includes('11.57%')
      && productionView.text.includes('تكلفة الخام')
      && productionView.table.includes('قالب 1080') && productionView.quality.length === 3, productionView);
  eq('a null production margin renders an em dash instead of fake zero', productionView.margin, '—');
  check('production charts are accessible inline SVG without canvas',
    productionView.charts.length >= 2 && productionView.canvas === 0
      && productionView.charts.every(chart => !!chart.viewBox && chart.role === 'img'), productionView.charts);
  check('historical baseline chart values render as percentages rather than raw decimals',
    productionView.charts[1].text.includes('3%') && productionView.charts[1].text.includes('5%')
      && productionView.charts[1].text.includes('12%') && !productionView.charts[1].text.includes('0.03'),
    productionView.charts[1].text);
  check('smart paper and orientation controls drive export geometry', await js(`(() => {
    document.querySelector('#srPaper [data-paper="a5"]').click();
    document.querySelector('#srOrient [data-orient="landscape"]').click();
    const selected = SamSmartReports.sheetOpts(0);
    const ok = selected && selected.paper === 'a5' && selected.landscape === true;
    document.querySelector('#srPaper [data-paper="a4"]').click();
    document.querySelector('#srOrient [data-orient="portrait"]').click();
    return ok;
  })()`));
  eq('production quality badges preserve ok/warn/bad levels', productionView.quality, ['ok', 'warn', 'bad']);
  check('snake_case money KPIs use money icons and Theme A icon tones', (() => {
    const money = productionView.kpis.filter(kpi => ['raw_cost', 'production_value', 'margin'].includes(kpi.key));
    const tones = { info: '#1d4ed8', ok: '#059669', warn: '#d97706', bad: '#dc2626', neutral: '#64748b' };
    return money.length === 3 && money.every(kpi => kpi.icon === '#i-money')
      && productionView.kpis.every(kpi => kpi.color === tones[kpi.tone]);
  })(), productionView.kpis);

  const exportSnapshot = await js(`(() => {
    const deepFrozen = value => !value || typeof value !== 'object'
      || (Object.isFrozen(value) && Object.values(value).every(deepFrozen));
    const sheets = Array.isArray(SamSmartReports.state.exportSheets) ? SamSmartReports.state.exportSheets : [];
    const details = sheets.find(sheet => sheet.id === 'details');
    const summary = sheets.find(sheet => sheet.id === 'summary');
    const combined = details && details.rows.find(row => row.condition === 'combined');
    const adapterErrors = [];
    const columnFields = ['fmt', 'header', 'key', 'money', 'num', 'pct', 'width'];
    const scalar = value => value === null || typeof value === 'string'
      || (typeof value === 'number' && Number.isFinite(value));
    for (const sheet of sheets) {
      const keys = new Set(sheet.columns.map(column => column.key));
      for (const column of sheet.columns) {
        if (JSON.stringify(Object.keys(column).sort()) !== JSON.stringify(columnFields)) {
          adapterErrors.push(sheet.id + ':' + column.key + ':fields');
        }
        if (typeof column.key !== 'string' || !column.key || typeof column.header !== 'string' || !column.header
          || typeof column.num !== 'boolean' || typeof column.money !== 'boolean' || typeof column.pct !== 'boolean'
          || !(column.fmt === null || typeof column.fmt === 'string')
          || typeof column.width !== 'number' || !Number.isFinite(column.width) || column.width <= 0) {
          adapterErrors.push(sheet.id + ':' + column.key + ':types');
        }
      }
      for (const row of sheet.rows) {
        for (const [key, value] of Object.entries(row)) {
          if (!keys.has(key) || !scalar(value)) adapterErrors.push(sheet.id + ':' + key + ':row-value');
        }
        for (const key of keys) if (!Object.prototype.hasOwnProperty.call(row, key)) {
          adapterErrors.push(sheet.id + ':' + key + ':missing-cell');
        }
      }
      for (const total of sheet.totals) {
        if (typeof total.key !== 'string' || !total.key || !keys.has(total.key) || !scalar(total.value)
          || !(total.label === null || typeof total.label === 'string')) {
          adapterErrors.push(sheet.id + ':' + total.key + ':total');
        }
      }
      for (const key of sheet.printColumnKeys) if (!keys.has(key)) adapterErrors.push(sheet.id + ':' + key + ':print-key');
    }
    const resultTotals = SamSmartReports.state.result.totals;
    const totalKeys = new Set((details?.totals || []).map(total => total.key));
    const detailKeys = new Set((details?.columns || []).map(column => column.key));
    window.__exportSnapshot = sheets;
    window.__exportSnapshotJson = JSON.stringify(sheets);
    return {
      frozen: deepFrozen(sheets),
      ids: sheets.map(sheet => sheet.id),
      names: sheets.map(sheet => sheet.sheetName),
      fullColumns: details ? details.columns.length : 0,
      printColumns: details ? details.printColumnKeys.length : 0,
      margin: combined ? combined.margin : undefined,
      numericIssued: combined ? typeof combined.issued : undefined,
      estimated: combined ? combined.estimated : undefined,
      summaryRatePct: !!summary && summary.columns.find(column => column.key === 'quality_rate')?.pct === true,
      summaryRateFmt: summary?.columns.find(column => column.key === 'quality_rate')?.fmt || null,
      summaryMoney: !!summary && summary.columns.find(column => column.key === 'raw_cost')?.money === true,
      summaryCurrencyHeader: summary?.columns.find(column => column.key === 'raw_cost')?.header || '',
      adapterErrors,
      missingTotalKeys: Object.keys(resultTotals).filter(key => !totalKeys.has(key) || !detailKeys.has(key)),
      scalarTotals: Object.fromEntries(['unitsCompatible', 'mappingsComplete', 'closed', 'estimated']
        .map(key => [key, details?.totals.find(total => total.key === key)?.value]))
    };
  })()`);
  check('production derives deeply immutable summary/details/quality/chart export sheets',
    exportSnapshot.frozen && exportSnapshot.ids.includes('summary') && exportSnapshot.ids.includes('details')
      && exportSnapshot.ids.includes('quality') && exportSnapshot.ids.includes('charts'), exportSnapshot);
  eq('export sheet names match the Task 7 contract', exportSnapshot.names, ['الملخص', 'التفاصيل', 'جودة البيانات', 'الرسوم']);
  check('export details keep full numeric/null columns while naming a print subset',
    exportSnapshot.fullColumns > exportSnapshot.printColumns && exportSnapshot.numericIssued === 'number'
      && exportSnapshot.summaryRatePct && exportSnapshot.summaryRateFmt === '0.00%'
      && exportSnapshot.summaryMoney && exportSnapshot.summaryCurrencyHeader.includes('دولار')
      && exportSnapshot.margin === null, exportSnapshot);
  eq('every export column has exactly the adapter fields and valid field types', exportSnapshot.adapterErrors, []);
  check('export row values are scalar and booleans become Arabic yes/no strings',
    exportSnapshot.estimated === 'لا', exportSnapshot.estimated);
  eq('export adaptation preserves totals even without matching detail columns', exportSnapshot.missingTotalKeys, []);
  eq('non-detail boolean totals remain Arabic strings rather than being dropped',
    exportSnapshot.scalarTotals, { unitsCompatible: 'نعم', mappingsComplete: 'نعم', closed: 'نعم', estimated: 'لا' });

  await js(`(() => {
    window.__productionFixtureBackup = JSON.parse(JSON.stringify(window.__smartFixtures.production));
    const fixture = window.__smartFixtures.production;
    const row = fixture.rows.find(entry => entry.condition === 'reworked');
    row.attribution = 'unavailable';
    row.defectPre = null;
    row.defectPost = null;
    row.defectRate = null;
    row.defectStatus = 'no_data';
    fixture.charts[1].labels = ['خام جديد'];
    fixture.charts[1].series[0].values = [0.0416667];
    return true;
  })()`);
  await selectAndRun('production');
  check('unallocated new/reworked defects show an unavailable rate instead of a guessed zero', await js(`(() => {
    const row = [...document.querySelectorAll('[data-sr-production-condition]')]
      .find(node => node.dataset.srProductionCondition === 'reworked');
    const rate = row?.querySelector('[data-sr-field="defectRate"]');
    return !!rate && rate.textContent.includes('غير متاحة') && !rate.textContent.includes('0%');
  })()`));
  await js(`(() => {
    window.__smartFixtures.production = window.__productionFixtureBackup;
    delete window.__productionFixtureBackup;
    return true;
  })()`);

  eq('customers runs against its fixture', await selectAndRun('customers'), { ok: true, page: 'customers' });
  const customersView = await js(`(() => {
    const details = document.querySelector('[data-sr-basket="11"]');
    const summary = details && details.querySelector('summary');
    const before = details ? details.open : null;
    if (summary) summary.click();
    return {
      text: document.getElementById('srOutput').textContent.replace(/\\s+/g, ' ').trim(),
      before,
      open: details ? details.open : false,
      basket: details ? details.textContent.replace(/\\s+/g, ' ').trim() : '',
      svg: [...document.querySelectorAll('#srOutput .sr-chart svg')].map(node => ({ role: node.getAttribute('role'), viewBox: node.getAttribute('viewBox') }))
    };
  })()`);
  check('customers renders KPIs, the customer table, and a working basket drilldown',
    customersView.text.includes('عميل ألف') && customersView.text.includes('صافي المبيعات')
      && customersView.before === false && customersView.open && customersView.basket.includes('منتج أ')
      && customersView.basket.includes('80'), customersView);
  check('customer share uses an accessible inline donut SVG',
    customersView.svg.length >= 1 && customersView.svg.every(chart => chart.role === 'img' && !!chart.viewBox), customersView.svg);
  check('a new result replaces export sheets without mutating the previous snapshot', await js(`(() => {
    const current = SamSmartReports.state.exportSheets;
    return current !== window.__exportSnapshot && JSON.stringify(window.__exportSnapshot) === window.__exportSnapshotJson
      && Object.isFrozen(window.__exportSnapshot);
  })()`));

  await js(`(() => {
    window.__customersFixtureBackup = JSON.parse(JSON.stringify(window.__smartFixtures.customers));
    const segments = window.__smartFixtures.customers.charts[0].segments;
    for (let index = 0; index < 12; index += 1) {
      segments.push({ key: 'extra_' + index, label: 'عميل إضافي ' + index, value: 0, color: '#64748b' });
    }
    segments.push({ key: 'missing_null', label: 'عميل بقيمة فارغة', value: null, color: '#d97706' });
    segments.push({ key: 'missing_undefined', label: 'عميل بلا قيمة', color: '#dc2626' });
    return true;
  })()`);
  await selectAndRun('customers');
  const donutView = await js(`(() => {
    const svg = document.querySelector('#srOutput .sr-chart-donut svg');
    const legend = svg ? [...svg.querySelectorAll('text')].filter(node => Number(node.getAttribute('x')) >= 356) : [];
    const titles = svg ? [...svg.querySelectorAll('circle > title')].map(node => node.textContent.trim()) : [];
    const viewBox = svg?.getAttribute('viewBox') || '';
    return {
      missing: legend.filter(node => node.textContent.includes('عميل بقيمة فارغة') || node.textContent.includes('عميل بلا قيمة'))
        .map(node => legend.find(other => other !== node && other.getAttribute('y') === node.getAttribute('y')
          && other.getAttribute('x') === '676')?.textContent.trim() || ''),
      titles,
      height: Number(viewBox.split(/\\s+/)[3]) || 0,
      lastLegendY: legend.length ? Math.max(...legend.map(node => Number(node.getAttribute('y')) || 0)) : 0
    };
  })()`);
  check('donut null and undefined segments stay missing and display em dashes',
    donutView.missing.length === 2 && donutView.missing.every(text => text.includes('—') && !text.includes('0%'))
      && !donutView.titles.some(text => text.includes('عميل بقيمة فارغة') || text.includes('عميل بلا قيمة')), donutView);
  check('donut viewBox height grows so every legend row stays inside the SVG',
    donutView.height > 260 && donutView.lastLegendY < donutView.height, donutView);
  await js(`(() => {
    window.__smartFixtures.customers = window.__customersFixtureBackup;
    delete window.__customersFixtureBackup;
    return true;
  })()`);
  await selectAndRun('customers');

  eq('ranking runs against its fixture', await selectAndRun('ranking'), { ok: true, page: 'ranking' });
  const rankingView = await js(`(() => {
    const output = document.getElementById('srOutput');
    return {
      text: output.textContent.replace(/\\s+/g, ' ').trim(),
      sections: [...output.querySelectorAll('[data-sr-ranking-section]')].map(node => node.dataset.srRankingSection),
      charts: [...output.querySelectorAll('.sr-chart svg')].map(node => node.textContent),
      barTitles: [...output.querySelectorAll('.sr-chart svg rect title')].map(node => node.textContent.trim()),
      basketCharts: [...output.querySelectorAll('.sr-chart-stack')]
        .filter(node => node.querySelector('figcaption')?.textContent.includes('سلة'))
        .map(node => ({ title: node.querySelector('figcaption').textContent.trim(), text: node.textContent.replace(/\\s+/g, ' ').trim() })),
      inactiveText: output.querySelector('[data-sr-ranking-section="inactive_customers"]')?.textContent.replace(/\\s+/g, ' ').trim() || '',
      incompleteText: output.querySelector('[data-sr-ranking-section="incomplete_customers"]')?.textContent.replace(/\\s+/g, ' ').trim() || '',
      missingExportTotalKeys: (() => {
        const details = SamSmartReports.state.exportSheets.find(sheet => sheet.id === 'details');
        const keys = new Set((details?.totals || []).map(total => total.key));
        return Object.keys(SamSmartReports.state.result.totals).filter(key => !keys.has(key));
      })()
    };
  })()`);
  check('ranking renders product/customer tables plus return-only, zero-sale, inactive, and incomplete lists',
    rankingView.text.includes('العملاء الأقل شراءً') && rankingView.text.includes('العملاء غير النشطين')
      && rankingView.text.includes('أصناف بمرتجعات صافية فقط') && rankingView.text.includes('أصناف لم تُباع خلال الفترة')
      && rankingView.text.includes('تركّز أكبر ٥ عملاء') && rankingView.text.includes('عملاء ببيانات ناقصة')
      && rankingView.sections.length === 8, rankingView);
  check('ranking derives each top customer own stacked item mix per unit', (() => {
    const find = (title) => rankingView.basketCharts.find(chart => chart.title === title);
    const alphaBox = find('سلة عميل ألف — علبة');
    const jimBox = find('سلة عميل جيم — علبة');
    const alphaPiece = find('سلة عميل ألف — حبة');
    const jimPiece = find('سلة عميل جيم — حبة');
    return rankingView.basketCharts.length === 4 && !!alphaBox && !!jimBox && !!alphaPiece && !!jimPiece
      && alphaBox.text.includes('منتج أ: 80') && !alphaBox.text.includes('منتج ب')
      && jimBox.text.includes('منتج أ: 10')
      && alphaPiece.text.includes('منتج ب: 20') && !alphaPiece.text.includes('منتج ج')
      && jimPiece.text.includes('منتج ج: 50')
      && !rankingView.basketCharts.some(chart => chart.text.includes('منتج أ: 90') || chart.text.includes('منتج ج: 100'));
  })(), rankingView.basketCharts);
  check('ranking unit bars align bottom-product values with their own labels',
    rankingView.barTitles.includes('منتج ب — الأقل مبيعاً: 10')
      && !rankingView.barTitles.includes('منتج أ — الأقل مبيعاً: 10'), rankingView.barTitles);
  check('inactive customers with null netValue are not badged as incomplete',
    !rankingView.inactiveText.includes('بيانات ناقصة') && rankingView.incompleteText.includes('بيانات ناقصة'),
    { inactive: rankingView.inactiveText, incomplete: rankingView.incompleteText });
  eq('ranking export preserves every aggregate total, including arrays', rankingView.missingExportTotalKeys, []);

  eq('ready-made runs against its fixture', await selectAndRun('ready'), { ok: true, page: 'ready' });
  eq('ready-made report shows the configured unit and base-unit remainder',
    await js(`document.querySelector('[data-sr-ready-item="${ready.id}"] [data-sr-field="unitBreakdown"]')?.textContent.trim()`),
    'صافي الكمية: 10 كرتون + 3 علبة');
  const readyExport = await js(`(() => {
    const workbook = SamSmartReports.excelSpec();
    const details = workbook.sheets.find(sheet => sheet.sheetName === 'التفاصيل');
    const row = details.rows.find(item => item.itemId === ${ready.id});
    const print = SamSmartReports.sheetOpts('details');
    return {
      column: details.columns.some(column => column.header === 'تفصيل الكمية بالوحدات'),
      excel: row && row.unitBreakdown,
      print: print.bodyHtml.includes('10 كرتون + 3 علبة')
    };
  })()`);
  check('smart-report Excel and print include the converted quantity',
    readyExport.column && /10 كرتون \+ 3 علبة/.test(readyExport.excel) && readyExport.print, readyExport);
  const readyView = await js(`(() => {
    const output = document.getElementById('srOutput');
    const missing = output.querySelector('[data-sr-ready-item="22"]');
    return {
      text: output.textContent.replace(/\\s+/g, ' ').trim(),
      cost: missing?.querySelector('[data-sr-field="estimatedCost"]')?.textContent.trim(),
      profit: missing?.querySelector('[data-sr-field="estimatedProfit"]')?.textContent.trim(),
      revenue: missing?.querySelector('[data-sr-field="estimatedRevenue"]')?.textContent.trim(),
      svg: output.querySelectorAll('.sr-chart svg').length,
      moneyIcons: [...output.querySelectorAll('.sr-kpi')]
        .filter(card => ['estimated_revenue', 'estimated_cost', 'estimated_profit'].includes(card.dataset.srKey))
        .map(card => card.querySelector('.t3d use')?.getAttribute('href') || '')
    };
  })()`);
  check('ready-made renders sales/cost/profit and preserves missing money as em dashes',
    readyView.text.includes('جاهز أ') && readyView.text.includes('الإيراد التقديري')
      && readyView.cost === '—' && readyView.profit === '—' && readyView.revenue === '—', readyView);
  check('ready-made tab excludes production reconciliation labels and totals',
    !readyView.text.includes('الخام المصروف') && !readyView.text.includes('الكمية المفسّرة')
      && !readyView.text.includes('21,600') && !readyView.text.includes('20,700'), readyView.text);
  check('ready-made quantities render as accessible inline SVG bars', readyView.svg >= 1);
  eq('snake_case ready-made money KPIs all use the money icon',
    readyView.moneyIcons, ['#i-money', '#i-money', '#i-money']);

  eq('plans runs against its fixture', await selectAndRun('plans'), { ok: true, page: 'plans' });
  const plansView = await js(`(() => {
    const output = document.getElementById('srOutput');
    return {
      text: output.textContent.replace(/\\s+/g, ' ').trim(),
      horizons: [...output.querySelectorAll('[data-sr-horizon]')].map(node => Number(node.dataset.srHorizon)),
      lines: output.querySelectorAll('.sr-chart svg polyline').length,
      svg: [...output.querySelectorAll('.sr-chart svg')].map(node => ({ role: node.getAttribute('role'), viewBox: node.getAttribute('viewBox') })),
      exportTotals: (() => {
        const details = SamSmartReports.state.exportSheets.find(sheet => sheet.id === 'details');
        const totalKeys = new Set((details?.totals || []).map(total => total.key));
        const columnKeys = new Set((details?.columns || []).map(column => column.key));
        const actionTotal = details?.totals.find(total => total.key === 'actions');
        let actions = null;
        if (typeof actionTotal?.value === 'string') {
          try { actions = JSON.parse(actionTotal.value); } catch (error) { actions = null; }
        }
        return {
          missingKeys: Object.keys(SamSmartReports.state.result.totals).filter(key => !totalKeys.has(key) || !columnKeys.has(key)),
          actionType: typeof actionTotal?.value,
          actions,
          expectedActions: SamSmartReports.state.result.totals.actions,
          dataSufficient: details?.totals.find(total => total.key === 'dataSufficient')?.value,
          backtestSufficient: details?.totals.find(total => total.key === 'backtestSufficient')?.value
        };
      })()
    };
  })()`);
  check('plans renders horizon cards, WAPE, three scenarios, forecast rows, and actions',
    plansView.text.includes('WAPE') && plansView.text.includes('محافظ') && plansView.text.includes('أساسي')
      && plansView.text.includes('متفائل') && plansView.text.includes('أعد توريد صنف مستقبلي')
      && plansView.text.includes('النطاق: —') && plansView.horizons.length === 3, plansView);
  eq('plan horizon cards cover 30, 90, and 365 days', plansView.horizons, [30, 90, 365]);
  check('plan scenarios render as accessible inline SVG lines',
    plansView.lines === 3 && plansView.svg.every(chart => chart.role === 'img' && !!chart.viewBox), plansView.svg);
  eq('plan export preserves every total, including non-detail status fields', plansView.exportTotals.missingKeys, []);
  eq('plan totals.actions survives export adaptation without losing action fields',
    plansView.exportTotals.actions, plansView.exportTotals.expectedActions);
  eq('plan action arrays use scalar JSON text and status booleans use Arabic strings',
    { type: plansView.exportTotals.actionType, data: plansView.exportTotals.dataSufficient, backtest: plansView.exportTotals.backtestSufficient },
    { type: 'string', data: 'نعم', backtest: 'نعم' });

  const probeText = (value) => value == null || value === '' ? '—'
    : Array.isArray(value) ? value.join(',')
      : value && typeof value === 'object' ? JSON.stringify(value) : String(value);
  const runFilterProbe = async (key) => {
    const before = stockSnapshot();
    const outcome = await js(`(async () => {
      window.__smartFilterProbe = ${JSON.stringify(key)};
      const outcome = await SamSmartReports.run();
      const output = document.getElementById('srOutput');
      return {
        ok: outcome.ok === true,
        sent: outcome.filters && outcome.filters[${JSON.stringify(key)}],
        shown: output.querySelector('[data-sr-key="filter_probe"] .sr-kpi-value')?.textContent.trim() || '',
        rows: SamSmartReports.state.result ? SamSmartReports.state.result.rows.length : -1
      };
    })()`);
    eq(`${key} filter run preserves document/line/move counts and piece sum`, stockSnapshot(), before);
    return outcome;
  };
  const verifyFilterProbe = async (name, page, key, setBaseline, setChanged, reset) => {
    await js(`document.querySelector('#srTabs [data-sr-tab="${page}"]').click()`);
    await setBaseline();
    const before = await runFilterProbe(key);
    await setChanged();
    const after = await runFilterProbe(key);
    check(`${name} changes the executed filter and rendered result`,
      before.ok && after.ok && JSON.stringify(before.sent) !== JSON.stringify(after.sent)
      && after.shown === probeText(after.sent) && after.shown !== before.shown,
      { before, after });
    if (reset) {
      await reset();
      const restored = await runFilterProbe(key);
      check(`${name} restores the baseline result when reset`,
        restored.ok && JSON.stringify(restored.sent) === JSON.stringify(before.sent)
        && restored.shown === before.shown, { before, restored });
    }
  };
  const setDates = (from, to) => js(`(() => {
    const fromInput = document.getElementById('srFrom');
    const toInput = document.getElementById('srTo');
    fromInput.value = ${JSON.stringify(from)}; fromInput.dispatchEvent(new Event('change', { bubbles: true }));
    toInput.value = ${JSON.stringify(to)}; toInput.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const setClosed = (closed) => js(`document.querySelector('#srClosed [data-closed="${closed}"]').click()`);
  const setCheckbox = (id, checked) => js(`(() => {
    const input = document.getElementById(${JSON.stringify(id)});
    input.checked = ${checked ? 'true' : 'false'};
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const setAllocation = (value) => js(`(() => {
    const input = document.getElementById('srAllocPreNew');
    input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);

  await verifyFilterProbe('profile selector', 'production', 'profileId',
    async () => {
      await pickCombo('#srProfileSelect', 'قالب كبير للاختبار');
      await waitFor(() => js(`SamSmartReports.state.profileId === ${seededProfile.id}`), 'baseline profile');
    },
    async () => {
      await pickCombo('#srProfileSelect', 'قالب الاختبار الجديد');
      await waitFor(() => js(`SamSmartReports.state.profileId === ${newProfileId}`), 'changed profile');
    },
    async () => {
      await pickCombo('#srProfileSelect', 'قالب كبير للاختبار');
      await waitFor(() => js(`SamSmartReports.state.profileId === ${seededProfile.id}`), 'reset profile');
    });
  await verifyFilterProbe('from-date input', 'production', 'dateFrom',
    () => setDates('2026-11-01', '2026-11-15'),
    () => setDates('2026-11-02', '2026-11-15'),
    () => setDates('2026-11-01', '2026-11-15'));
  await verifyFilterProbe('to-date input', 'production', 'dateTo',
    () => setDates('2026-11-01', '2026-11-15'),
    () => setDates('2026-11-01', '2026-11-16'),
    () => setDates('2026-11-01', '2026-11-15'));
  await verifyFilterProbe('closed/WIP selector', 'production', 'closed',
    () => setClosed(true), () => setClosed(false), () => setClosed(true));
  await verifyFilterProbe('warehouse multi-select', 'production', 'warehouseIds',
    async () => {
      await pickCombo('#srWarehouses', 'الكل');
      await waitFor(() => js(`SamSmartReports.state.warehouseIds.length === 0`), 'baseline warehouses');
    },
    async () => {
      await pickCombo('#srWarehouses', 'الكل');
      await waitFor(() => js(`SamSmartReports.state.warehouseIds.length === 0`), 'cleared baseline warehouse');
      await pickCombo('#srWarehouses', 'المخزن الفرعي');
      await waitFor(() => js(`SamSmartReports.state.warehouseIds.length === 1
        && SamSmartReports.state.warehouseIds[0] === ${W2}`), 'changed warehouse');
    },
    async () => {
      await pickCombo('#srWarehouses', 'الكل');
      await waitFor(() => js(`SamSmartReports.state.warehouseIds.length === 0`), 'cleared warehouses');
    });
  await verifyFilterProbe('current-price fallback', 'production', 'allowCurrentPriceFallback',
    () => setCheckbox('srCurrentPrice', false), () => setCheckbox('srCurrentPrice', true),
    () => setCheckbox('srCurrentPrice', false));
  await verifyFilterProbe('historical comparison toggle', 'production', 'compareHistory',
    () => setCheckbox('srCompareHistory', true), () => setCheckbox('srCompareHistory', false),
    () => setCheckbox('srCompareHistory', true));
  await verifyFilterProbe('target comparison toggle', 'production', 'compareTargets',
    () => setCheckbox('srCompareTargets', true), () => setCheckbox('srCompareTargets', false),
    () => setCheckbox('srCompareTargets', true));
  check('currency and operational note are sent in executed report filters', await js(`(async () => {
    const currency = document.getElementById('srCurrency');
    currency.value = 'دولار'; currency.dispatchEvent(new Event('change', { bubbles: true }));
    const note = document.getElementById('srNote');
    note.value = 'ملاحظة تشغيل للاختبار'; note.dispatchEvent(new Event('input', { bubbles: true }));
    const outcome = await SamSmartReports.run();
    const sent = window.__smartRunPayloads.at(-1)?.args[0];
    return outcome.ok === true && sent.currency === 'دولار'
      && sent.operationalNote === 'ملاحظة تشغيل للاختبار'
      && outcome.filters.currency === 'دولار'
      && outcome.filters.operationalNote === 'ملاحظة تشغيل للاختبار';
  })()`));
  await verifyFilterProbe('manual defect allocation', 'production', 'defectAllocation',
    () => setAllocation(''), () => setAllocation('7'), () => setAllocation(''));
  await verifyFilterProbe('customer multi-select', 'customers', 'partyIds',
    async () => {
      await pickCombo('#srParties', 'الكل');
      await waitFor(() => js(`SamSmartReports.state.partyIds.length === 0`), 'baseline customers');
    },
    async () => {
      await pickCombo('#srParties', 'عميل الاختبار');
      await waitFor(() => js(`SamSmartReports.state.partyIds.length === 1`), 'changed customer');
    },
    async () => {
      await pickCombo('#srParties', 'الكل');
      await waitFor(() => js(`SamSmartReports.state.partyIds.length === 0`), 'cleared customers');
    });
  await verifyFilterProbe('item multi-select', 'customers', 'itemIds',
    async () => {
      await pickCombo('#srItems', 'الكل');
      await waitFor(() => js(`SamSmartReports.state.itemIds.length === 0`), 'baseline items');
    },
    async () => {
      await pickCombo('#srItems', 'خام جديد');
      await waitFor(() => js(`SamSmartReports.state.itemIds.length === 1`), 'changed item');
    },
    async () => {
      await pickCombo('#srItems', 'الكل');
      await waitFor(() => js(`SamSmartReports.state.itemIds.length === 0`), 'cleared items');
    });
  await verifyFilterProbe('plan horizon selector', 'plans', 'horizonDays',
    () => js(`document.querySelector('#srHorizons [data-horizon="30"]').click()`),
    () => js(`document.querySelector('#srHorizons [data-horizon="90"]').click()`),
    () => js(`document.querySelector('#srHorizons [data-horizon="30"]').click()`));
  await verifyFilterProbe('period shortcut', 'production', 'dateFrom',
    () => setDates('2020-01-01', '2020-01-15'),
    () => js(`document.querySelector('#srPeriods [data-period="d30"]').click()`),
    () => setDates('2020-01-01', '2020-01-15'));
  await verifyFilterProbe('all periods shortcut', 'production', 'dateFrom',
    () => setDates('2026-11-01', '2026-11-15'),
    () => js(`document.querySelector('#srPeriods [data-period="all"]').click()`),
    () => setDates('2026-11-01', '2026-11-15'));
  await verifyFilterProbe('ready-made item multi-select', 'ready', 'itemIds',
    async () => {
      await pickCombo('#srItems', 'الكل');
      await waitFor(() => js(`SamSmartReports.state.itemIds.length === 0`), 'baseline ready items');
    },
    async () => {
      await pickCombo('#srItems', 'منتج جاهز');
      await waitFor(() => js(`SamSmartReports.state.itemIds.length === 1`), 'changed ready item');
    },
    async () => {
      await pickCombo('#srItems', 'الكل');
      await waitFor(() => js(`SamSmartReports.state.itemIds.length === 0`), 'cleared ready items');
    });
  await js(`window.__smartFilterProbe = null`);

  await js(`(() => {
    window.__smartUseRealReports = true;
    document.querySelector('#srTabs [data-sr-tab="customers"]').click();
    const from = document.getElementById('srFrom');
    const to = document.getElementById('srTo');
    from.value = '2020-01-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2020-01-02'; to.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const realEmptyBefore = stockSnapshot();
  const realEmpty = await js(`(async () => {
    const outcome = await SamSmartReports.run();
    const output = document.getElementById('srOutput');
    return {
      ok: outcome.ok === true,
      rows: SamSmartReports.state.result && SamSmartReports.state.result.rows.length,
      emptyRows: output.querySelectorAll('.sr-table-empty').length,
      text: output.textContent.replace(/\\s+/g, ' ').trim()
    };
  })()`);
  check('a real no-match date filter renders a genuine empty state',
    realEmpty.ok && realEmpty.rows === 0 && realEmpty.emptyRows > 0
      && realEmpty.text.includes('لا توجد بيانات'), realEmpty);
  eq('real empty-state run preserves document/line/move counts and piece sum', stockSnapshot(), realEmptyBefore);
  await js(`(() => {
    window.__smartUseRealReports = false;
    const from = document.getElementById('srFrom');
    const to = document.getElementById('srTo');
    from.value = '2026-11-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-11-15'; to.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);

  await js(`window.__smartClosedProbe = true`);
  await setClosed(true);
  await selectAndRun('production');
  const closedStatus = await js(`(() => {
    const row = [...document.querySelectorAll('[data-sr-production-condition]')]
      .find(node => node.dataset.srProductionCondition === 'combined');
    return row?.querySelector('[data-sr-field="status"]')?.textContent.trim() || '';
  })()`);
  await setClosed(false);
  await selectAndRun('production');
  const wipStatus = await js(`(() => {
    const row = [...document.querySelectorAll('[data-sr-production-condition]')]
      .find(node => node.dataset.srProductionCondition === 'combined');
    return row?.querySelector('[data-sr-field="status"]')?.textContent.trim() || '';
  })()`);
  check('closed/WIP changes the rendered production status without labeling WIP a shortage',
    closedStatus === 'عجز غير مفسّر' && wipStatus === 'قيد التشغيل', { closedStatus, wipStatus });
  await js(`window.__smartClosedProbe = false`);
  await setClosed(true);

  await js(`(() => {
    window.__productionPriceBackup = JSON.parse(JSON.stringify(window.__smartFixtures.production));
    const fixture = window.__smartFixtures.production;
    const combined = fixture.rows.find(row => row.condition === 'combined');
    combined.rawCost = null; combined.productionValue = null; combined.margin = null;
    for (const key of ['raw_cost', 'production_value', 'margin']) {
      const summary = fixture.summary.find(item => item.key === key);
      if (summary) summary.value = null;
    }
    return true;
  })()`);
  await selectAndRun('production');
  const missingProductionPrices = await js(`(() => {
    const row = [...document.querySelectorAll('[data-sr-production-condition]')]
      .find(node => node.dataset.srProductionCondition === 'combined');
    return ['rawCost', 'productionValue', 'margin'].map(key =>
      row?.querySelector('[data-sr-field="' + key + '"]')?.textContent.trim() || '');
  })()`);
  eq('missing production prices and margin render em dashes, never fake zero', missingProductionPrices, ['—', '—', '—']);
  await js(`(() => {
    window.__smartFixtures.production = window.__productionPriceBackup;
    delete window.__productionPriceBackup;
    return true;
  })()`);

  await setCheckbox('srShowQuality', false);
  await selectAndRun('production');
  const hiddenQuality = await js(`document.querySelectorAll('#srOutput [data-sr-quality]').length`);
  await setCheckbox('srShowQuality', true);
  await selectAndRun('production');
  const shownQuality = await js(`document.querySelectorAll('#srOutput [data-sr-quality]').length`);
  check('the visible quality option changes the rendered report', hiddenQuality === 0 && shownQuality === 3,
    { hiddenQuality, shownQuality });

  const failedRun = await js(`(async () => {
    window.__smartFailRun = true;
    const outcome = await SamSmartReports.run();
    const failed = {
      ok: outcome.ok,
      code: outcome.code,
      message: outcome.message,
      text: document.getElementById('srOutput').textContent,
      result: SamSmartReports.state.result,
      sheets: SamSmartReports.state.exportSheets
    };
    window.__smartFailRun = false;
    const okBtn = document.querySelector('#errPop .err-ok');
    if (okBtn) okBtn.click();
    return failed;
  })()`);
  check('report failures show an Arabic message and clear stale result/export state',
    failedRun.ok === false && failedRun.code === 'run_failed' && /[؀-ۿ]/.test(failedRun.message)
      && failedRun.text.includes('تعذّر') && failedRun.result === null
      && Array.isArray(failedRun.sheets) && failedRun.sheets.length === 0, failedRun);

  await selectAndRun('production');
  const beforeF5 = await js(`window.__smartRunPayloads.length`);
  check('F5 targets the active smart report instead of the hidden document report', await js(`(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F5', bubbles: true, cancelable: true }));
    return true;
  })()`).then(() => waitFor(() => js(`window.__smartRunPayloads.length > ${beforeF5}
    && SamSmartReports.state.result && SamSmartReports.state.result.page === 'production'
    && document.getElementById('srOutput').textContent.includes('مطابقة الإنتاج والتكاليف')`), 'F5 smart report').catch(() => false)));

  // v20 owns real export integration; inspect the contracts without invoking async exports.
  const exportReady = await js(`(() => ({
    print: typeof SamSmartReports.print,
    pdf: typeof SamSmartReports.pdf,
    excel: typeof SamSmartReports.excel,
    sheetNode: typeof SamSmartReports.sheetNode,
    result: SamSmartReports.state.result,
    rendered: document.getElementById('srOutput').textContent.includes('مطابقة الإنتاج والتكاليف'),
    sheets: Array.isArray(SamSmartReports.state.exportSheets) ? SamSmartReports.state.exportSheets.length : 0
  }))()`);
  check('Task 7B exposes export actions and retains the rendered production result',
    exportReady.print === 'function' && exportReady.pdf === 'function'
      && exportReady.excel === 'function' && exportReady.sheetNode === 'function'
      && exportReady.result && exportReady.result.page === 'production' && exportReady.rendered
      && exportReady.sheets >= 3, exportReady);
  const reportCalls = await js(`window.__smartCalls.slice()`);
  check('report execution calls smartReportRun', reportCalls.includes('smartReportRun'), reportCalls);
  check('all smart workspace and manager actions avoid inventory mutation APIs',
    reportCalls.every((name) => !MUTATION_APIS.has(name)), reportCalls);

  win.setSize(720, 900);
  await nextFrame();
  const narrow = await js(`(() => {
    const input = document.getElementById('srInputs').getBoundingClientRect();
    const output = document.getElementById('srOutput').getBoundingClientRect();
    return { inputWidth: input.width, outputWidth: output.width, inputBottom: input.bottom, outputTop: output.top };
  })()`);
  check('narrow screens stack the input panel above the output', narrow.inputBottom <= narrow.outputTop + 1
    && Math.abs(narrow.inputWidth - narrow.outputWidth) < 2, narrow);
  check('the input panel can be collapsed', await js(`(() => {
    document.getElementById('srInputsToggle').click();
    return document.getElementById('smartReports').classList.contains('sr-inputs-collapsed')
      && getComputedStyle(document.getElementById('srInputs')).display === 'none';
  })()`));
  const reopenVisibility = await js(`(() => {
    const button = document.getElementById('srInputsReopen');
    const inputs = document.getElementById('srInputs');
    if (!button || inputs.contains(button)) return { visible: false };
    const style = getComputedStyle(button);
    const rect = button.getBoundingClientRect();
    const top = rect.width && rect.height
      ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      : null;
    return {
      visible: style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
        && rect.top >= 0 && rect.bottom <= window.innerHeight && !!top && button.contains(top),
      expanded: button.getAttribute('aria-expanded')
    };
  })()`);
  check('a visible reopen control remains outside the collapsed input panel',
    reopenVisibility.visible && reopenVisibility.expanded === 'false', reopenVisibility);
  const reopened = reopenVisibility.visible && await js(`(() => {
    document.getElementById('srInputsReopen').click();
    return !document.getElementById('smartReports').classList.contains('sr-inputs-collapsed')
      && getComputedStyle(document.getElementById('srInputs')).display !== 'none';
  })()`);
  check('the visible reopen control actually expands the input panel', reopened, reopened);
  if (!reopenVisibility.visible) {
    await js(`document.getElementById('srInputsToggle').click()`);
  }
  win.setSize(1440, 900);
  await nextFrame();

  await js(`document.getElementById('btnBackDocReports').click()`);
  const back = await js(`(() => ({
    active: SamSmartReports.state.active,
    smart: getComputedStyle(document.getElementById('smartReports')).display,
    docs: getComputedStyle(document.getElementById('docReportsMain')).display,
    view: document.getElementById('v-reports').classList.contains('active'),
    kinds: document.querySelectorAll('#drKinds .dr-kind').length
  }))()`);
  check('back returns to the existing document reports without changing the view',
    back.active === false && back.smart === 'none' && back.docs !== 'none' && back.view && back.kinds === 14, back);

  eq('all UI configuration actions leave business tables untouched', businessSnapshot(), beforeBusinessWrites);
  eq('all UI configuration actions leave stock moves untouched', businessSnapshot().stock_moves, beforeBusinessWrites.stock_moves);

  await js(`sam.auth.login('reports-only','reports123')`);
  await waitFor(() => js(`SamSession.user && SamSession.user.username === 'reports-only'`), 'reports-only login');
  await js(`localStorage.setItem('sam.smartreports.v1', JSON.stringify({
    currency: 'دولار', allowCurrentPriceFallback: true, compareHistory: false,
    compareTargets: false, showQuality: false, note: 'ملاحظة محفوظة'
  }))`);
  await js(`location.reload()`);
  await waitFor(() => js(`!!document.querySelector('.nav-item[data-view="reports"]')`), 'reports-only renderer');
  await js(`(() => {
    window.__smartCalls = [];
    window.__smartPayloads = [];
    const original = SamDB.call.bind(SamDB);
    SamDB.call = async (name, ...args) => {
      window.__smartCalls.push(name);
      window.__smartPayloads.push({ name, args });
      return original(name, ...args);
    };
  })()`);
  await openSmart();
  const reportsOnly = await js(`(() => ({
    items: document.querySelector('#srItems .combo-input').value,
    parties: document.querySelector('#srParties .combo-input').value,
    warehouses: document.querySelector('#srWarehouses .combo-input').value,
    profile: document.querySelector('#srProfileSelect .combo-input').value,
    canManage: SamSession.can('settings', 'manage'),
    addDisabled: document.getElementById('srAddProfile').disabled,
    pricesDisabled: document.getElementById('srManagePrices').disabled,
    targetsDisabled: document.getElementById('srSaveTargets').disabled,
    currency: document.getElementById('srCurrency').value,
    currentPrice: document.getElementById('srCurrentPrice').checked,
    compareHistory: document.getElementById('srCompareHistory').checked,
    compareTargets: document.getElementById('srCompareTargets').checked,
    showQuality: document.getElementById('srShowQuality').checked,
    note: document.getElementById('srNote').value,
    calls: window.__smartCalls.slice()
  }))()`);
  check('reports-only users get populated smartReferences lists',
    reportsOnly.items === 'الكل' && reportsOnly.parties === 'الكل' && reportsOnly.warehouses === 'الكل'
      && reportsOnly.profile.includes('قالب كبير للاختبار') && reportsOnly.calls.includes('smartReferences'), reportsOnly);
  check('reports-only users cannot invoke configuration saves from the UI',
    reportsOnly.canManage === false && reportsOnly.addDisabled && reportsOnly.pricesDisabled && reportsOnly.targetsDisabled, reportsOnly);
  check('persisted currency and checkbox states are reapplied to visible controls',
    reportsOnly.currency === 'دولار' && reportsOnly.currentPrice === true
      && reportsOnly.compareHistory === false && reportsOnly.compareTargets === false
      && reportsOnly.showQuality === false && reportsOnly.note === 'ملاحظة محفوظة', reportsOnly);
  const realItemOptions = await comboOptions('#srItems');
  check('the reports-only item list contains real items, not only «الكل»',
    realItemOptions.length > 1 && realItemOptions.includes('خام جديد') && realItemOptions.includes('منتج جاهز'), realItemOptions);
  const realPartyOptions = await comboOptions('#srParties');
  check('the reports-only party list contains real option rows, not only «الكل»',
    realPartyOptions.length > 1 && realPartyOptions.includes('عميل الاختبار') && realPartyOptions.includes('مورد الاختبار'), realPartyOptions);
  const realWarehouseOptions = await comboOptions('#srWarehouses');
  check('the reports-only warehouse list contains real option rows, not only «الكل»',
    realWarehouseOptions.length > 1 && realWarehouseOptions.includes('المخزن الرئيسي') && realWarehouseOptions.includes('المخزن الفرعي'), realWarehouseOptions);
  const finalCalls = await js(`window.__smartCalls.slice()`);
  check('reports-only navigation calls no inventory mutation APIs',
    finalCalls.every((name) => !MUTATION_APIS.has(name)), finalCalls);

  eq('database integrity remains valid', probe.pragma('integrity_check', { simple: true }), 'ok');
  eq('foreign keys remain valid', probe.pragma('foreign_key_check'), []);
  eq('renderer has no uncaught console errors', rendererErrors, []);
}

process.on('unhandledRejection', (error) => {
  console.log('UNHANDLED: ' + (error && error.stack ? error.stack : error));
  fail += 1;
});

app.whenReady().then(run).catch((error) => {
  check('focused UI check completes without an exception', false, {
    message: error && error.message ? error.message : String(error),
    rendererErrors
  });
}).finally(() => {
  try { if (win && !win.isDestroyed()) win.destroy(); } catch (error) { /* cleanup only */ }
  try { if (probe) probe.close(); } catch (error) { /* cleanup only */ }
  try { if (db) db.close(); } catch (error) { /* cleanup only */ }
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (error) { /* cleanup only */ }
  console.log(`\n==== ${pass} passed, ${fail} failed ====`);
  app.exit(fail ? 1 : 0);
});
