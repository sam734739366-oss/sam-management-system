'use strict';

/**
 * Task 7B — focused export-core, renderer-adapter, and real PDF/Excel checks.
 * Uses temporary files and an isolated Electron renderer only; it never opens
 * the customer database. Plain Node launches the Electron integration child.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE npx electron tools/v20-smart-reports-export-check.js
 * Plain Node remains supported and launches the Electron integration child.
 */
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const ExcelJS = require('exceljs');
const ELECTRON = require('electron');
const IN_ELECTRON = typeof ELECTRON !== 'string';

const ROOT = path.resolve(__dirname, '..');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-v20-export-'));
const ARABIC = /[؀-ۿ]/;
const { writeWorkbook, safeSheetName, planSheetLayout } = require(path.join(ROOT, 'src', 'main', 'xlsx.js'));

let pass = 0;
let fail = 0;

async function test(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    fail += 1;
    console.log(`FAIL  ${name}`);
    console.log(error && error.stack ? error.stack : String(error));
  }
}

async function readWorkbook(file) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  return workbook;
}

async function withPdfHandler({ dialogResult, printToPDF }, run) {
  const ipcPath = require.resolve(path.join(ROOT, 'src', 'main', 'ipc.js'));
  const cachedModule = require.cache[ipcPath];
  const handlers = new Map();
  const win = { webContents: { printToPDF } };
  const electron = {
    app: {},
    BrowserWindow: { fromWebContents: () => win },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    shell: {},
    dialog: { showSaveDialog: async () => dialogResult }
  };
  const originalLoad = Module._load;
  Module._load = function loadElectronDouble(request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  delete require.cache[ipcPath];
  try {
    require(ipcPath)(() => win);
    const handler = handlers.get('win:savePdf');
    assert.equal(typeof handler, 'function');
    await run(handler, { sender: {} });
  } finally {
    Module._load = originalLoad;
    delete require.cache[ipcPath];
    if (cachedModule) require.cache[ipcPath] = cachedModule;
  }
}

function siblingArtifacts(file) {
  const base = path.basename(file);
  return fs.readdirSync(path.dirname(file)).filter((name) => name.startsWith(base) && name !== base);
}

function sparseArray(length, lastValue) {
  const value = new Array(length);
  if (length && arguments.length > 1) value[length - 1] = lastValue;
  return value;
}

async function withoutWorkbookCreation(run) {
  const OriginalWorkbook = ExcelJS.Workbook;
  ExcelJS.Workbook = function unexpectedWorkbookCreation() {
    throw new Error('malformed sheets must fail before workbook creation');
  };
  try {
    await run();
  } finally {
    ExcelJS.Workbook = OriginalWorkbook;
  }
}

function valuesOf(row) {
  const values = [];
  for (let column = 1; column <= row.cellCount; column += 1) {
    const value = row.getCell(column).value;
    values.push(value && typeof value === 'object' && 'result' in value ? value.result : value);
  }
  return values;
}

function headerRow(worksheet, firstHeader) {
  let found = null;
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    if (!found && String(row.getCell(1).value || '').trim() === firstHeader) found = row;
  });
  assert.ok(found, `missing header ${firstHeader}`);
  return found;
}

function rowsBelow(worksheet, header) {
  const rows = [];
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    if (row.number > header.number && String(row.getCell(1).value || '') !== 'الإجمالي') rows.push(row);
  });
  return rows;
}

function totalsRow(worksheet) {
  let found = null;
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    if (String(row.getCell(1).value || '').startsWith('الإجمالي')) found = row;
  });
  assert.ok(found, 'missing totals row');
  return found;
}

/* ---------------- renderer adapter and integration checks ---------------- */

const RESULT_FIXTURE = {
  page: 'production',
  title: 'مطابقة الإنتاج والتكاليف',
  subtitle: 'فترة ثابتة لاختبار التصدير',
  generatedAt: '2026-11-28T12:00:00.000Z',
  filters: { page: 'production', currency: 'دولار' },
  summary: [
    { key: 'issued', label: 'الخام المصروف', value: 21600, unit: 'أمبول', tone: 'info' },
    { key: 'defect_rate', label: 'نسبة التالف', value: 0.1157, unit: 'نسبة', tone: 'warn' },
    { key: 'production_value', label: 'قيمة الإنتاج', value: 4500, unit: 'دولار', tone: 'ok' },
    { key: 'margin', label: 'هامش الإنتاج التقديري', value: null, unit: 'ريال يمني', tone: 'warn' }
  ],
  rows: [{
    profileId: 7, profileName: 'قالب 1080', condition: 'combined', unit: 'أمبول',
    issued: 21600, good: 18000, defectPre: 600, defectPost: 900, rawReturn: 1200,
    accounted: 20700, difference: 900, status: 'shortage', attribution: 'combined',
    yieldRate: 0.8333333, defectRate: 0.0694444, baselineMedian: 0.05, baselineP75: 0.08,
    target: null, defectStatus: 'high', rawCost: 10800, productionValue: 4500,
    margin: null, estimated: false
  }],
  totals: {
    issued: 21600, good: 18000, accounted: 20700, difference: 900,
    rawCost: 10800, productionValue: 4500, margin: null,
    unitsCompatible: true, mappingsComplete: true, closed: true
  },
  charts: [{
    type: 'stack', key: 'production_reconciliation', title: 'مطابقة الخام والمخرجات', total: 21600,
    segments: [
      { key: 'good', label: 'سليم', value: 18000, color: '#059669' },
      { key: 'difference', label: 'فرق غير مفسّر', value: 900, color: '#7c3aed' }
    ]
  }],
  quality: [{ level: 'ok', code: 'fixture_ok', text: 'بيانات الاختبار مكتملة.' }],
  provenance: { rules: ['قاعدة اختبار'], source: 'v20 renderer fixture' }
};

const EXPORT_SHEETS_FIXTURE = [
  {
    id: 'summary', sheetName: 'الملخص', title: 'مطابقة الإنتاج والتكاليف — الملخص', subtitle: RESULT_FIXTURE.subtitle,
    meta: [['وقت الإنشاء', RESULT_FIXTURE.generatedAt], ['مصدر البيانات', 'v20 renderer fixture']],
    columns: [
      { key: 'key', header: 'المفتاح', num: false, money: false, fmt: null, pct: false, width: 18 },
      { key: 'label', header: 'المؤشر', num: false, money: false, fmt: null, pct: false, width: 30 },
      { key: 'value', header: 'القيمة', num: true, money: false, fmt: '#,##0.00', pct: false, width: 18 },
      { key: 'unit', header: 'الوحدة', num: false, money: false, fmt: null, pct: false, width: 16 },
      { key: 'tone', header: 'الحالة', num: false, money: false, fmt: null, pct: false, width: 14 }
    ],
    rows: RESULT_FIXTURE.summary.map(({ key, label, value, unit, tone }) => ({ key, label, value, unit, tone })),
    totals: [], printColumnKeys: ['key', 'label', 'value', 'unit', 'tone']
  },
  {
    id: 'details', sheetName: 'التفاصيل', title: 'مطابقة الإنتاج والتكاليف — التفاصيل', subtitle: RESULT_FIXTURE.subtitle,
    meta: [['وقت الإنشاء', RESULT_FIXTURE.generatedAt], ['فلاتر التقرير', '{"page":"production"}']],
    columns: [
      { key: 'profileId', header: 'معرّف القالب', num: true, money: false, fmt: '#,##0.00', pct: false, width: 18 },
      { key: 'issued', header: 'الخام المصروف', num: true, money: false, fmt: '#,##0.00', pct: false, width: 18 },
      { key: 'productionValue', header: 'قيمة الإنتاج', num: true, money: true, fmt: '#,##0.00', pct: false, width: 18 },
      { key: 'yieldRate', header: 'نسبة السليم', num: true, money: false, fmt: '0.00%', pct: true, width: 18 },
      { key: 'baselineMedian', header: 'الوسيط التاريخي', num: true, money: false, fmt: '0.00%', pct: true, width: 18 },
      { key: 'note', header: 'ملاحظة', num: false, money: false, fmt: null, pct: false, width: 24 }
    ],
    rows: [{
      profileId: 7, issued: 21600, productionValue: 4500, yieldRate: 0.8333333,
      baselineMedian: 0.05, note: '<img src=x onerror="alert(1)">'
    }],
    totals: [
      { key: 'issued', value: 21600, label: 'الإجمالي: الخام المصروف' },
      { key: 'productionValue', value: 4500, label: 'الإجمالي: قيمة الإنتاج' }
    ],
    printColumnKeys: ['issued', 'productionValue', 'yieldRate', 'note']
  },
  {
    id: 'quality', sheetName: 'جودة البيانات', title: 'مطابقة الإنتاج والتكاليف — جودة البيانات', subtitle: RESULT_FIXTURE.subtitle,
    meta: [['مصدر البيانات', 'v20 renderer fixture']],
    columns: [
      { key: 'level', header: 'المستوى', num: false, money: false, fmt: null, pct: false, width: 14 },
      { key: 'code', header: 'الرمز', num: false, money: false, fmt: null, pct: false, width: 28 },
      { key: 'text', header: 'الوصف', num: false, money: false, fmt: null, pct: false, width: 70 }
    ],
    rows: RESULT_FIXTURE.quality.map(({ level, code, text }) => ({ level, code, text })),
    totals: [], printColumnKeys: ['level', 'code', 'text']
  },
  {
    id: 'charts', sheetName: 'الرسوم', title: 'مطابقة الإنتاج والتكاليف — الرسوم', subtitle: RESULT_FIXTURE.subtitle,
    meta: [['مصدر البيانات', 'v20 renderer fixture']],
    columns: [
      { key: 'type', header: 'نوع الرسم', num: false, money: false, fmt: null, pct: false, width: 14 },
      { key: 'title', header: 'العنوان', num: false, money: false, fmt: null, pct: false, width: 34 },
      { key: 'series', header: 'السلسلة', num: false, money: false, fmt: null, pct: false, width: 22 },
      { key: 'value', header: 'القيمة', num: true, money: false, fmt: '#,##0.00', pct: false, width: 18 }
    ],
    rows: [
      { type: 'stack', title: 'مطابقة الخام والمخرجات', series: 'سليم', value: 18000 },
      { type: 'stack', title: 'مطابقة الخام والمخرجات', series: 'فرق غير مفسّر', value: 900 }
    ],
    totals: [], printColumnKeys: ['type', 'title', 'series', 'value']
  }
];

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freezeDeep);
  }
  return value;
}

function fixtureClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function fakeNode(tag, className, html = '') {
  const node = {
    tagName: String(tag || 'div').toUpperCase(), className: className || '', innerHTML: html,
    children: [], style: {}, dataset: {},
    appendChild(child) { this.children.push(child); return child; },
    append(...children) { this.children.push(...children); },
    cloneNode() { return fakeNode(this.tagName, this.className, this.innerHTML); }
  };
  return node;
}

function nodeText(node) {
  if (!node) return '';
  return [node.innerHTML || '', node.textContent || '', ...(node.children || []).map(nodeText)].join(' ');
}

function loadRenderer({ geometry = null } = {}) {
  const calls = { sheets: [], preview: [], pdf: [], excel: [], report: [] };
  const toasts = [];
  const document = {
    getElementById: () => null,
    querySelector: (selector) => {
      if (!geometry) return null;
      if (selector.includes('[data-paper]')) return { dataset: { paper: geometry.paper } };
      if (selector.includes('[data-orient]')) return { dataset: { orient: geometry.landscape ? 'landscape' : 'portrait' } };
      return null;
    },
    addEventListener: () => {}
  };
  const SamUI = {
    CURRENCY: 'ريال يمني',
    WATERMARK: 'SAM 775158678',
    el: (tag, className, html) => fakeNode(tag, className, html),
    esc: (value) => String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    toast: (message, kind) => toasts.push({ message, kind }),
    combo: () => fakeNode('div'), modal: () => fakeNode('div'), field: () => fakeNode('label'),
    input: () => fakeNode('input'), textarea: () => fakeNode('textarea'), iconTile: () => '',
    sheet: (options) => {
      calls.sheets.push(options);
      const className = `sheet${options.landscape ? ' landscape' : ''}${options.paper === 'a5' ? ' a5' : ''}`;
      return { ...fakeNode('section', className, options.bodyHtml), sheetOptions: options };
    },
    printPreview: async (options) => { calls.preview.push(options); return false; },
    exportPdf: async (node, options) => { calls.pdf.push({ node, options }); return { ok: true, path: 'smart-report.pdf' }; }
  };
  const sandbox = {
    console, setTimeout, clearTimeout, Date, JSON, Object, Array, Number, String, Boolean, Promise,
    document, SamUI,
    SamDB: { call: async (name) => { calls.report.push(name); throw new Error('exports must not run reports'); } },
    sam: { app: { saveXlsx: async (spec) => { calls.excel.push(spec); return { ok: true, data: { path: 'smart-report.xlsx', rows: 4 } }; } } },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    SamSession: { can: () => false }
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'js', 'smartreports.js'), 'utf8'), context, {
    filename: 'smartreports.js'
  });
  const api = sandbox.SamSmartReports;
  const install = (sheets = EXPORT_SHEETS_FIXTURE) => {
    api.state.result = freezeDeep(fixtureClone(RESULT_FIXTURE));
    api.state.exportSheets = freezeDeep(fixtureClone(sheets));
  };
  return { api, calls, toasts, SamUI, install, context };
}

async function checkRendererSheetProjection() {
  const renderer = loadRenderer();
  renderer.install();
  const options = renderer.api.sheetOpts(1);
  assert.ok(options && typeof options === 'object');
  assert.equal(options.kind, 'report');
  assert.deepEqual(Array.from(options.signatures), []);
  assert.equal(options.paper, 'a4');
  assert.equal(options.landscape, false);
  assert.deepEqual(JSON.parse(JSON.stringify(options.head)), [
    { k: 'وقت الإنشاء', v: RESULT_FIXTURE.generatedAt },
    { k: 'فلاتر التقرير', v: '{"page":"production"}' }
  ]);
  assert.equal(Object.prototype.hasOwnProperty.call(options, 'meta'), false);
  assert.match(options.bodyHtml, /21,600/);
  assert.match(options.bodyHtml, /4,500/);
  assert.match(options.bodyHtml, /83\.33%/);
  assert.match(options.bodyHtml, /—/);
  assert.doesNotMatch(options.bodyHtml, /<th>معرّف القالب<\/th>/);
  assert.doesNotMatch(options.bodyHtml, /<th>الوسيط التاريخي<\/th>/);
  assert.match(options.bodyHtml, /أُخفي من الورق/);
  assert.match(options.bodyHtml, /معرّف القالب/);
  assert.match(options.bodyHtml, /الوسيط التاريخي/);
  assert.match(options.bodyHtml, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.doesNotMatch(options.bodyHtml, /<img src=x/);
  assert.equal(renderer.calls.sheets.length, 0, 'sheetOpts stays pure until SamUI.sheet builds the node');
  const summaryOptions = renderer.api.sheetOpts(0);
  assert.match(summaryOptions.bodyHtml, /<svg/);
  assert.match(summaryOptions.bodyHtml, /مطابقة الخام والمخرجات/);
  assert.match(summaryOptions.bodyHtml, /سليم/);
}

async function checkRendererExcelSpecs() {
  const renderer = loadRenderer();
  renderer.install();
  const spec = renderer.api.excelSpec();
  assert.deepEqual(Object.keys(spec).sort(), ['fileName', 'sheets']);
  assert.equal(spec.sheets.length, 4);
  assert.equal(spec.fileName.endsWith('.xlsx'), true);
  for (let index = 0; index < spec.sheets.length; index += 1) {
    const part = spec.sheets[index];
    assert.deepEqual(Object.keys(part).sort(), ['columns', 'meta', 'rows', 'sheetName', 'subtitle', 'title', 'totals']);
    assert.deepEqual(JSON.parse(JSON.stringify(part.columns)), JSON.parse(JSON.stringify(EXPORT_SHEETS_FIXTURE[index].columns)));
    assert.deepEqual(JSON.parse(JSON.stringify(part.rows)), JSON.parse(JSON.stringify(EXPORT_SHEETS_FIXTURE[index].rows)));
    assert.deepEqual(JSON.parse(JSON.stringify(part.totals)), JSON.parse(JSON.stringify(EXPORT_SHEETS_FIXTURE[index].totals)));
    assert.equal(Object.prototype.hasOwnProperty.call(part, 'printColumnKeys'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(part, 'bodyHtml'), false);
  }
  assert.equal(spec.sheets[1].columns.some((column) => column.key === 'profileId'), true);
  assert.equal(spec.sheets[1].columns.some((column) => column.key === 'baselineMedian'), true);
  assert.equal(typeof spec.sheets[1].rows[0].issued, 'number');

  renderer.api.state.exportSheets = freezeDeep([fixtureClone(EXPORT_SHEETS_FIXTURE[0])]);
  const flat = renderer.api.excelSpec();
  assert.deepEqual(Object.keys(flat).sort(), ['columns', 'fileName', 'meta', 'rows', 'sheetName', 'subtitle', 'title', 'totals']);
  assert.equal(flat.sheetName, 'الملخص');
  assert.equal(flat.rows[0].value, 21600);
  assert.equal(flat.rows.find((row) => row.key === 'margin').value, null);
}

async function checkRendererPdfUsesEveryFrozenSheet() {
  const renderer = loadRenderer();
  renderer.install();
  const outcome = await renderer.api.pdf();
  assert.equal(outcome.ok, true);
  assert.equal(renderer.calls.pdf.length, 1);
  assert.equal(renderer.calls.sheets.length, 4);
  assert.equal(renderer.calls.preview.length, 0);
  assert.equal(renderer.calls.excel.length, 0);
  assert.deepEqual(renderer.calls.report, []);
  const { node, options } = renderer.calls.pdf[0];
  assert.equal(node.className, 'pv-pages');
  assert.equal(node.children.length, 4);
  assert.equal(options.landscape, false);
  assert.equal(options.paper, 'a4');
  assert.match(options.fileName, /\.pdf$/);
  assert.match(nodeText(node), /21,600/);
  assert.match(nodeText(node), /4,500/);
  assert.match(nodeText(node), /أُخفي من الورق/);
  assert.match(nodeText(node), /<svg/);
  assert.match(nodeText(node), /مطابقة الخام والمخرجات/);
  assert.match(nodeText(node), /سليم/);
}

async function checkRendererPrintSerializesPreviewAndPdf() {
  const renderer = loadRenderer();
  renderer.install();
  let closePreview;
  renderer.SamUI.printPreview = (options) => {
    renderer.calls.preview.push(options);
    return new Promise((resolve) => { closePreview = resolve; });
  };
  const printing = renderer.api.print();
  await Promise.resolve();
  assert.equal(renderer.calls.preview.length, 1);
  assert.equal(renderer.calls.preview[0].pages.length, 4);
  assert.equal(renderer.calls.preview[0].paper, 'a4');
  assert.equal(renderer.calls.preview[0].landscape, false);
  const overlapping = await renderer.api.pdf();
  assert.equal(overlapping.ok, false);
  assert.equal(overlapping.code, 'busy');
  assert.ok(ARABIC.test(overlapping.message));
  assert.equal(renderer.calls.pdf.length, 0);
  closePreview(false);
  const closed = await printing;
  assert.equal(closed.ok, false, 'closing preview is not a successful print');
  assert.equal(closed.canceled, true);
  assert.deepEqual(renderer.calls.report, []);
}

async function checkRendererPrintCallbackDistinguishesMissingResult() {
  const renderer = loadRenderer();
  renderer.install();
  renderer.SamUI.printPreview = async (options) => {
    renderer.calls.preview.push(options);
    options.onPrintResult(undefined);
    return false;
  };
  const outcome = await renderer.api.print();
  assert.equal(outcome.ok, false);
  assert.notEqual(outcome.canceled, true, 'a print IPC without a result is a failure, not preview cancellation');
  assert.ok(ARABIC.test(outcome.message));
}

async function checkRendererPdfAndExcelAreSerialized() {
  const renderer = loadRenderer();
  renderer.install();
  let finishPdf;
  renderer.SamUI.exportPdf = (node, options) => {
    renderer.calls.pdf.push({ node, options });
    return new Promise((resolve) => { finishPdf = resolve; });
  };
  const pdfing = renderer.api.pdf();
  await Promise.resolve();
  const overlapping = await renderer.api.excel();
  assert.equal(overlapping.code, 'busy');
  assert.equal(renderer.calls.excel.length, 0);
  finishPdf({ ok: true, path: 'smart-report.pdf' });
  assert.equal((await pdfing).ok, true);
  assert.equal((await renderer.api.excel()).ok, true);
  assert.equal(renderer.calls.excel.length, 1);
}

async function checkRendererMissingResultAndFailures() {
  const renderer = loadRenderer();
  for (const action of ['print', 'pdf', 'excel']) {
    const outcome = await renderer.api[action]();
    assert.equal(outcome.ok, false);
    assert.equal(outcome.code, 'missing_result');
    assert.ok(ARABIC.test(outcome.message));
  }
  assert.equal(renderer.api.sheetOpts(), null);
  assert.equal(renderer.api.excelSpec(), null);
  assert.equal(renderer.api.sheetNode(), null);
  assert.equal(renderer.calls.sheets.length + renderer.calls.preview.length + renderer.calls.pdf.length + renderer.calls.excel.length, 0);
  assert.equal(renderer.toasts.length >= 3, true);

  renderer.install();
  renderer.SamUI.exportPdf = async () => undefined;
  let outcome = await renderer.api.pdf();
  assert.equal(outcome.ok, false);
  assert.ok(ARABIC.test(outcome.message));
  renderer.SamUI.exportPdf = async () => { throw new Error('disk full'); };
  outcome = await renderer.api.pdf();
  assert.equal(outcome.ok, false);
  assert.ok(ARABIC.test(outcome.message));
  renderer.context.sam.app.saveXlsx = async (spec) => {
    renderer.calls.excel.push(spec);
    return { ok: false, error: 'disk full' };
  };
  outcome = await renderer.api.excel();
  assert.equal(outcome.ok, false);
  assert.ok(ARABIC.test(outcome.message));
  renderer.context.sam.app.saveXlsx = async (spec) => {
    renderer.calls.excel.push(spec);
    return { ok: true, data: {} };
  };
  outcome = await renderer.api.excel();
  assert.equal(outcome.ok, false);
  assert.ok(ARABIC.test(outcome.message));
  renderer.SamUI.printPreview = async () => { throw new Error('preview failed'); };
  outcome = await renderer.api.print();
  assert.equal(outcome.ok, false);
  assert.ok(ARABIC.test(outcome.message));
  assert.deepEqual(renderer.calls.report, []);
}

async function checkRendererGeometryAndSnapshotCapture() {
  const renderer = loadRenderer({ geometry: { paper: 'a5', landscape: true } });
  renderer.install();
  let finishPdf;
  renderer.SamUI.exportPdf = (node, options) => {
    renderer.calls.pdf.push({ node, options });
    return new Promise((resolve) => { finishPdf = resolve; });
  };
  const pdfing = renderer.api.pdf();
  await Promise.resolve();
  const first = renderer.calls.pdf[0];
  assert.equal(first.options.paper, 'a5');
  assert.equal(first.options.landscape, true);
  assert.equal(first.node.children.length, 4);
  assert.ok(first.node.children.every((sheet) => sheet.className.includes('a5') && sheet.className.includes('landscape')));
  assert.ok(renderer.calls.sheets.every((options) => options.paper === 'a5' && options.landscape === true));

  const replacement = fixtureClone([EXPORT_SHEETS_FIXTURE[1]]);
  replacement[0].rows[0].issued = 999;
  renderer.api.state.exportSheets = freezeDeep(replacement);
  finishPdf({ ok: true, path: 'snapshot.pdf' });
  await pdfing;
  assert.match(nodeText(first.node), /21,600/);
  assert.doesNotMatch(nodeText(first.node), /999/);
}

async function checkRendererExcelWritesRealWorkbook() {
  const renderer = loadRenderer();
  renderer.install();
  const file = path.join(OUT, 'renderer-smart.xlsx');
  renderer.context.sam.app.saveXlsx = async (spec) => {
    renderer.calls.excel.push(spec);
    const info = await writeWorkbook({ ...spec, filePath: file });
    return { ok: true, data: info };
  };
  const outcome = await renderer.api.excel();
  assert.equal(outcome.ok, true);
  assert.equal(renderer.calls.report.length, 0);
  const workbook = await readWorkbook(file);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['الملخص', 'التفاصيل', 'جودة البيانات', 'الرسوم']);
  const details = workbook.worksheets[1];
  const header = headerRow(details, 'معرّف القالب');
  const headers = valuesOf(header);
  assert.equal(headers.includes('معرّف القالب'), true);
  assert.equal(headers.includes('الوسيط التاريخي'), true);
  const body = rowsBelow(details, header).filter((row) => row.number < totalsRow(details).number);
  assert.equal(body.length, 1);
  assert.equal(body[0].getCell(headers.indexOf('الخام المصروف') + 1).value, 21600);
  assert.equal(body[0].getCell(headers.indexOf('قيمة الإنتاج') + 1).value, 4500);
  assert.equal(body[0].getCell(headers.indexOf('ملاحظة') + 1).value, '<img src=x onerror="alert(1)">');
  const summary = workbook.worksheets[0];
  const summaryHeader = headerRow(summary, 'المفتاح');
  const summaryRows = rowsBelow(summary, summaryHeader);
  assert.equal(summaryRows[0].getCell(3).value, 21600);
  assert.equal(summaryRows.find((row) => row.getCell(1).value === 'production_value').getCell(3).value, 4500);
  assert.equal(summaryRows.find((row) => row.getCell(1).value === 'margin').getCell(3).value, null);
}

function pdfWords(file) {
  const script = `import fitz,sys,json
d=fitz.open(sys.argv[1])
out=[]
for p in d:
    words=[{'x1':w[0],'y1':w[1],'x2':w[2],'y2':w[3],'text':w[4]} for w in p.get_text('words')]
    out.append({'w':p.rect.width,'h':p.rect.height,'words':words})
print(json.dumps(out))`;
  const raw = cp.execFileSync('python', ['-c', script, file], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  return JSON.parse(raw.trim().split(/\r?\n/).filter((line) => line.startsWith('[')).pop());
}

async function waitForRenderer(fn, label, timeout = 15000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${label}: ${JSON.stringify(last)}`);
}

async function capturePdf(win, file, landscape) {
  const data = await win.webContents.printToPDF({
    printBackground: true,
    preferCSSPageSize: true,
    marginType: 'none',
    landscape
  });
  fs.writeFileSync(file, data);
  return pdfWords(file);
}

async function withSmartRenderer(run, name = 'focused') {
  const { app, BrowserWindow } = require('electron');
  await app.whenReady();
  const rendererUrl = pathToFileURL(path.join(ROOT, 'src', 'renderer')).href;
  const htmlFile = path.join(OUT, `${name}.html`);
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
    <base href="${rendererUrl}/">
    <link rel="stylesheet" href="css/theme.css"><link rel="stylesheet" href="css/app.css">
    <link rel="stylesheet" href="css/smartreports.css"><link rel="stylesheet" href="css/print.css">
    </head><body><div id="toasts" class="toasts"></div><div id="printHost" class="print-host"></div>
    <div class="content"><div id="srTabs"></div><div id="srInputBody"></div><div id="srOutput"></div><div id="srProfileManager"></div>
      <div id="srExportStatus" class="sr-export-status" role="status" aria-live="polite" hidden></div>
      <button type="button" id="btnSmartPrint">طباعة</button><button type="button" id="btnSmartPdf">PDF</button><button type="button" id="btnSmartExcel">Excel</button>
    </div>
    </body></html>`;
  fs.writeFileSync(htmlFile, html, 'utf8');
  const win = new BrowserWindow({ width: 1440, height: 900, show: false });
  const errors = [];
  win.webContents.on('page-error', (error) => errors.push(String(error && error.stack || error)));
  win.webContents.on('console-message', (...args) => {
    const data = typeof args[0] === 'object' && args[0] ? args[0] : { level: args[1], message: args[2] };
    const level = typeof data.level === 'string' ? ({ error: 3, warning: 2 })[data.level] ?? 0 : data.level;
    if (level >= 3) errors.push(String(data.message || ''));
  });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  try {
    await win.loadFile(htmlFile);
    await js(`(() => {
      window.SamSignatures = {
        hasSignatureChoice: () => true, signaturesFor: () => [], presetFor: () => [],
        resolveKind: (options) => options && options.kind || 'default',
        setSignatureChoice: () => {}, resetSignatureChoice: () => {}
      };
      window.__reportCalls = [];
      window.__smartFixture = ${JSON.stringify(RESULT_FIXTURE)};
      window.SamDB = { call: async (name) => {
        window.__reportCalls.push(name);
        if (name === 'smartReportRun') return { ok: true, data: window.__smartFixture };
        throw new Error('unexpected report API: ' + name);
      } };
      window.sam = { app: {}, win: {} };
    })()`);
    await js(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'js', 'ui.js'), 'utf8'));
    await js(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'js', 'smartreports.js'), 'utf8'));
    await run({ js, win });
    assert.deepEqual(errors, []);
  } finally {
    win.destroy();
  }
}

async function preparePendingPrint(js) {
  const ready = await js('SamSmartReports.run()');
  assert.equal(ready.ok, true);
  await js(`(() => {
    window.__printCalls = [];
    window.__printResolvers = [];
    window.__printRequest = null;
    window.sam.win.print = (options) => new Promise(resolve => {
      window.__printCalls.push(options);
      window.__printResolvers.push(resolve);
      window.__printRequest = options;
    });
    window.__finishPrint = (result) => {
      const resolvers = window.__printResolvers.splice(0);
      resolvers.forEach(resolve => resolve(result));
    };
  })()`);
}

async function checkPreviewWaitsForPendingPrintAfterClose() {
  await withSmartRenderer(async ({ js }) => {
    await preparePendingPrint(js);
    const printing = js('SamSmartReports.print()');
    await waitForRenderer(() => js("!!document.querySelector('.pv')"), 'print preview');
    await js(`(() => {
      const button = document.querySelector('.pv button.btn-primary');
      button.click();
      button.click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
    await waitForRenderer(() => js('window.__printCalls.length > 0'), 'print IPC');
    const printCalls = await js('window.__printCalls.length');
    const printDisabled = await js("document.querySelector('.pv button.btn-primary').disabled");
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    const previewClosed = await js("!!document.querySelector('.pv')") === false;
    const hostPrinting = await js("document.body.classList.contains('is-printing')");
    const overlapping = await js('SamSmartReports.pdf()');
    const pending = await Promise.race([
      printing.then(() => 'settled'),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 100))
    ]);
    await js('window.__finishPrint({ ok: true })');
    const outcome = await printing;
    assert.equal(printCalls, 1, 'print clicks and Ctrl+P must share one in-flight job');
    assert.equal(printDisabled, true);
    assert.equal(previewClosed, true);
    assert.equal(hostPrinting, true);
    assert.equal(overlapping.code, 'busy');
    assert.equal(pending, 'pending', 'closing the preview must not settle the export while print IPC is pending');
    assert.equal(outcome.ok, true);
  }, 'preview-pending-close');
}

async function checkPreviewReportsSuccessfulPrint() {
  await withSmartRenderer(async ({ js }) => {
    await preparePendingPrint(js);
    const printing = js('SamSmartReports.print()');
    await waitForRenderer(() => js("!!document.querySelector('.pv')"), 'print preview');
    await js(`document.querySelector('.pv button.btn-primary').click()`);
    await waitForRenderer(() => js('window.__printCalls.length === 1'), 'print IPC');
    await js('window.__finishPrint({ ok: true })');
    await waitForRenderer(() => js("!document.querySelector('.pv button.btn-primary').disabled"), 'print completion');
    await js(`document.querySelector('.pv button.btn-ghost:last-child').click()`);
    assert.deepEqual(await printing, { ok: true });
  }, 'preview-print-success');
}

async function checkPreviewReportsRealPrintFailure() {
  await withSmartRenderer(async ({ js }) => {
    await preparePendingPrint(js);
    const printing = js('SamSmartReports.print()');
    await waitForRenderer(() => js("!!document.querySelector('.pv')"), 'print preview');
    await js(`document.querySelector('.pv button.btn-primary').click()`);
    await waitForRenderer(() => js('window.__printCalls.length === 1'), 'print IPC');
    await js(`window.__finishPrint({ ok: false, error: 'رفضت الطابعة مهمة الطباعة' })`);
    await waitForRenderer(() => js("!document.querySelector('.pv button.btn-primary').disabled"), 'print completion');
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    const outcome = await printing;
    assert.equal(outcome.ok, false);
    assert.notEqual(outcome.canceled, true, 'a failed print is not preview cancellation');
    assert.ok(ARABIC.test(outcome.message));
    assert.match(outcome.message, /رفضت الطابعة مهمة الطباعة/);
  }, 'preview-print-failure');
}

async function checkPreviewCleanupCannotClearNewerExportHost() {
  await withSmartRenderer(async ({ js }) => {
    await preparePendingPrint(js);
    await js(`(() => {
      window.__pdfRequest = null;
      window.sam.win.savePdf = (options) => new Promise(resolve => {
        window.__pdfRequest = options;
        window.__finishPdf = resolve;
      });
    })()`);
    const printing = js('SamSmartReports.print()');
    await waitForRenderer(() => js("!!document.querySelector('.pv')"), 'print preview');
    await js(`document.querySelector('.pv button.btn-primary').click()`);
    await waitForRenderer(() => js('window.__printCalls.length === 1'), 'print IPC');
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await js('window.__finishPrint({ ok: true })');
    await printing;
    const pdfing = js('SamSmartReports.pdf()');
    await waitForRenderer(() => js('!!window.__pdfRequest'), 'new PDF staging');
    const staged = await js(`(() => {
      window.__pdfHostNode = document.querySelector('#printHost .pv-pages');
      return {
        text: document.getElementById('printHost').textContent,
        printing: document.body.classList.contains('is-printing')
      };
    })()`);
    assert.equal(staged.printing, true);
    assert.match(staged.text, /21,600/);
    await new Promise((resolve) => setTimeout(resolve, 450));
    const afterOldCleanup = await js(`(() => ({
      sameNode: document.querySelector('#printHost .pv-pages') === window.__pdfHostNode,
      printing: document.body.classList.contains('is-printing'),
      sheets: document.querySelectorAll('#printHost .sheet').length
    }))()`);
    await js(`window.__finishPdf({ ok: true, path: ${JSON.stringify(path.join(OUT, 'preview-host-race.pdf'))} })`);
    const pdfOutcome = await pdfing;
    assert.equal(afterOldCleanup.sameNode, true, 'the old 400ms print cleanup must not remove the newer PDF host');
    assert.equal(afterOldCleanup.printing, true);
    assert.equal(afterOldCleanup.sheets, 4);
    assert.equal(pdfOutcome.ok, true);
  }, 'preview-host-race');
}

async function checkExportProgressAndButtonLocks() {
  await withSmartRenderer(async ({ js }) => {
    await preparePendingPrint(js);
    const printing = js('SamSmartReports.print()');
    await waitForRenderer(() => js("!!document.querySelector('.pv')"), 'print progress preview');
    const printProgress = await js(`(() => ({
      text: document.getElementById('srExportStatus').textContent,
      hidden: document.getElementById('srExportStatus').hidden,
      disabled: ['btnSmartPrint', 'btnSmartPdf', 'btnSmartExcel'].map(id => document.getElementById(id).disabled)
    }))()`);
    assert.match(printProgress.text, /طباعة/);
    assert.equal(printProgress.hidden, false);
    assert.deepEqual(printProgress.disabled, [true, true, true]);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await printing;
    assert.equal(await js(`document.getElementById('srExportStatus').hidden`), true);

    await js(`(() => {
      window.__pdfRequest = null;
      window.sam.win.savePdf = (options) => new Promise(resolve => {
        window.__pdfRequest = options;
        window.__finishPdf = resolve;
      });
    })()`);
    const pdfing = js('SamSmartReports.pdf()');
    await waitForRenderer(() => js('!!window.__pdfRequest'), 'PDF progress');
    const pdfProgress = await js(`(() => ({
      text: document.getElementById('srExportStatus').textContent,
      hidden: document.getElementById('srExportStatus').hidden,
      disabled: ['btnSmartPrint', 'btnSmartPdf', 'btnSmartExcel'].every(id => document.getElementById(id).disabled)
    }))()`);
    assert.match(pdfProgress.text, /PDF/);
    assert.equal(pdfProgress.hidden, false);
    assert.equal(pdfProgress.disabled, true);
    await js(`window.__finishPdf({ ok: true, path: ${JSON.stringify(path.join(OUT, 'progress.pdf'))} })`);
    assert.equal((await pdfing).ok, true);
    assert.equal(await js(`document.getElementById('srExportStatus').hidden`), true);
    assert.equal(await js(`['btnSmartPrint', 'btnSmartPdf', 'btnSmartExcel'].every(id => !document.getElementById(id).disabled)`), true);

    await js(`(() => {
      window.sam.app.saveXlsx = () => new Promise(resolve => { window.__finishExcel = resolve; });
    })()`);
    const exceling = js('SamSmartReports.excel()');
    await waitForRenderer(() => js('!!window.__finishExcel'), 'Excel progress');
    const excelProgress = await js(`(() => ({
      text: document.getElementById('srExportStatus').textContent,
      hidden: document.getElementById('srExportStatus').hidden,
      disabled: ['btnSmartPrint', 'btnSmartPdf', 'btnSmartExcel'].every(id => document.getElementById(id).disabled)
    }))()`);
    assert.match(excelProgress.text, /Excel/);
    assert.equal(excelProgress.hidden, false);
    assert.equal(excelProgress.disabled, true);
    await js(`window.__finishExcel({ ok: true, data: { path: ${JSON.stringify(path.join(OUT, 'progress.xlsx'))} } })`);
    assert.equal((await exceling).ok, true);
    assert.equal(await js(`document.getElementById('srExportStatus').hidden`), true);
    assert.equal(await js(`['btnSmartPrint', 'btnSmartPdf', 'btnSmartExcel'].every(id => !document.getElementById(id).disabled)`), true);
  }, 'export-progress');
}

async function checkRealRendererIntegration() {
  await withSmartRenderer(async ({ js, win }) => {
    const screen = await js(`(async () => {
      const outcome = await SamSmartReports.run();
      window.__frozenJson = JSON.stringify(SamSmartReports.state.exportSheets);
      return {
        ok: outcome.ok,
        text: document.getElementById('srOutput').textContent,
        svg: document.querySelectorAll('#srOutput .sr-chart svg').length,
        sheets: SamSmartReports.state.exportSheets.map(sheet => sheet.id),
        frozen: Object.isFrozen(SamSmartReports.state.result) && Object.isFrozen(SamSmartReports.state.exportSheets)
      };
    })()`);
    assert.equal(screen.ok, true);
    assert.match(screen.text, /21,600/);
    assert.match(screen.text, /4,500/);
    assert.ok(screen.svg >= 1);
    assert.deepEqual(screen.sheets, ['summary', 'details', 'quality', 'charts']);
    assert.equal(screen.frozen, true);

    const printing = js('SamSmartReports.print()');
    await waitForRenderer(() => js("!!document.querySelector('.pv')"), 'print preview');
    const preview = await js(`(() => {
      const details = [...document.querySelectorAll('.pv .sheet')].find(node => node.querySelector('h1') && node.querySelector('h1').textContent.includes('التفاصيل'));
      return {
        sheets: document.querySelectorAll('.pv .sheet').length,
        a5: document.querySelectorAll('.pv-frame.a5').length,
        landscape: document.querySelectorAll('.pv-frame.land').length,
        headers: details ? [...details.querySelectorAll('thead th')].map(node => node.textContent) : [],
        omitted: details ? details.textContent : '',
        signatures: document.querySelectorAll('.pv .sig-band').length
      };
    })()`);
    assert.equal(preview.sheets, 4);
    assert.equal(preview.a5, 0);
    assert.equal(preview.landscape, 0);
    assert.equal(preview.headers.includes('معرّف القالب'), false);
    assert.equal(preview.headers.includes('الوسيط التاريخي'), false);
    assert.match(preview.omitted, /أُخفي من الورق/);
    assert.match(preview.omitted, /معرّف القالب/);
    assert.equal(preview.signatures, 0);
    const busy = await js('SamSmartReports.pdf()');
    assert.equal(busy.code, 'busy');
    assert.equal(await js('!!window.__pdfRequest'), false);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    const previewOutcome = await printing;
    assert.equal(previewOutcome.ok, false);
    assert.equal(previewOutcome.canceled, true);

    const pdfPath = path.join(OUT, 'renderer-smart.pdf');
    await js(`(() => {
      window.__pdfRequest = null;
      window.sam.win.savePdf = (options) => new Promise(resolve => {
        window.__pdfRequest = options;
        window.__finishPdf = resolve;
      });
    })()`);
    const pdfing = js('SamSmartReports.pdf()');
    await waitForRenderer(() => js('!!window.__pdfRequest'), 'direct PDF staging');
    const staged = await js(`(() => {
      const host = document.getElementById('printHost');
      const details = [...host.querySelectorAll('.sheet')].find(node => node.querySelector('h1') && node.querySelector('h1').textContent.includes('التفاصيل'));
      return {
        sheets: host.querySelectorAll('.sheet').length,
        printing: document.body.classList.contains('is-printing'),
        text: host.textContent,
        chartTitles: [...host.querySelectorAll('.sr-chart figcaption')].map(node => node.textContent),
        svgCount: host.querySelectorAll('.sr-chart svg').length,
        headers: details ? [...details.querySelectorAll('thead th')].map(node => node.textContent) : [],
        landscape: window.__pdfRequest.landscape
      };
    })()`);
    assert.equal(staged.sheets, 4);
    assert.equal(staged.printing, true);
    assert.equal(staged.landscape, false);
    assert.equal(staged.headers.includes('معرّف القالب'), false);
    assert.match(staged.text, /21,600/);
    assert.match(staged.text, /4,500/);
    assert.match(staged.text, /أُخفي من الورق/);
    assert.deepEqual(staged.chartTitles, ['مطابقة الخام والمخرجات']);
    assert.equal(staged.svgCount, 1);
    const pages = await capturePdf(win, pdfPath, staged.landscape);
    await js('window.__finishPdf({ ok: true, path: ' + JSON.stringify(pdfPath) + ' })');
    assert.equal((await pdfing).ok, true);
    const words = pages.flatMap((page) => page.words.map((word) => word.text));
    assert.ok(words.some((word) => word.includes('21,600')), 'PDF must contain the frozen issued total');
    assert.ok(words.some((word) => word.includes('4,500')), 'PDF must contain the frozen production value');
    assert.ok(words.some((word) => word.includes('11.57%')), 'PDF must print 0.1157 as 11.57%');
    const arabicWords = words.map((word) => word.normalize('NFKC').replace(/[\u064B-\u065F\u0670]/g, ''));
    assert.ok(arabicWords.join('').includes('مطابقةالخاموالمخرجات'), 'PDF must include the SVG chart title');
    assert.ok(pages[0].words.some((word) => word.text.normalize('NFKC').includes('والمخرجات')), 'the summary PDF page must include the rendered SVG chart');
    assert.ok(arabicWords.join('').includes('سليم'), 'PDF must include SVG chart labels');
    assert.ok(arabicWords.join('').includes('معرف'), 'PDF must disclose the omitted column');
    assert.equal(pages.length, 4, 'PDF must contain only the four frozen report sheets');
    assert.ok(pages.every((page) => page.words.length > 0), 'PDF pages must not be blank');
    assert.ok(pages.every((page) => Math.abs(page.w - 595) < 2 && Math.abs(page.h - 842) < 2), 'default PDF pages must be A4 portrait');

    await js(`(() => {
      const paper = document.createElement('div');
      paper.id = 'srPaper';
      paper.innerHTML = '<button type="button" class="on" data-paper="a5">A5</button>';
      const orient = document.createElement('div');
      orient.id = 'srOrient';
      orient.innerHTML = '<button type="button" class="on" data-orient="landscape">أفقي</button>';
      document.querySelector('.content').append(paper, orient);
      window.__pdfRequest = null;
    })()`);
    const a5Path = path.join(OUT, 'renderer-smart-a5-landscape.pdf');
    const a5Pdfing = js('SamSmartReports.pdf()');
    await waitForRenderer(() => js('!!window.__pdfRequest'), 'A5 landscape PDF staging');
    const a5Staged = await js(`(() => ({
      landscape: window.__pdfRequest.landscape,
      sheets: document.querySelectorAll('#printHost .sheet.a5.landscape').length,
      pages: document.querySelectorAll('#printHost .sheet').length
    }))()`);
    assert.equal(a5Staged.landscape, true);
    assert.equal(a5Staged.sheets, 4);
    assert.equal(a5Staged.pages, 4);
    const a5Pages = await capturePdf(win, a5Path, a5Staged.landscape);
    await js('window.__finishPdf({ ok: true, path: ' + JSON.stringify(a5Path) + ' })');
    assert.equal((await a5Pdfing).ok, true);
    assert.ok(a5Pages.every((page) => page.words.some((word) => word.text.includes('SAM'))), 'A5 PDF must not include stray application controls or blank pages');
    assert.ok(a5Pages.every((page) => Math.abs(page.w - 595) < 2 && Math.abs(page.h - 420) < 2), 'selected PDF pages must be A5 landscape');
    assert.ok(a5Pages.every((page) => page.words.length > 0), 'A5 PDF pages must not be blank');

    await js(`(() => {
      document.querySelector('#srPaper [data-paper]').dataset.paper = 'a4';
      window.__pdfRequest = null;
    })()`);
    const a4LandscapePath = path.join(OUT, 'renderer-smart-a4-landscape.pdf');
    const a4LandscapePdfing = js('SamSmartReports.pdf()');
    await waitForRenderer(() => js('!!window.__pdfRequest'), 'A4 landscape PDF staging');
    const a4LandscapeStaged = await js(`(() => ({
      landscape: window.__pdfRequest.landscape,
      sheets: document.querySelectorAll('#printHost .sheet.landscape:not(.a5)').length,
      pages: document.querySelectorAll('#printHost .print-page.land').length
    }))()`);
    assert.equal(a4LandscapeStaged.landscape, true);
    assert.equal(a4LandscapeStaged.sheets, 4);
    assert.equal(a4LandscapeStaged.pages, 4);
    const a4LandscapePages = await capturePdf(win, a4LandscapePath, a4LandscapeStaged.landscape);
    await js('window.__finishPdf({ ok: true, path: ' + JSON.stringify(a4LandscapePath) + ' })');
    assert.equal((await a4LandscapePdfing).ok, true);
    assert.equal(await js('document.body.style.page'), '', 'named host geometry must be restored after export');
    assert.ok(a4LandscapePages.every((page) => page.words.some((word) => word.text.includes('SAM'))), 'A4 landscape PDF must not include stray application controls or blank pages');
    assert.ok(a4LandscapePages.every((page) => Math.abs(page.w - 842) < 2 && Math.abs(page.h - 595) < 2), 'selected PDF pages must be A4 landscape');
    assert.ok(a4LandscapePages.every((page) => page.words.length > 0), 'A4 landscape PDF pages must not be blank');

    const excelPath = path.join(OUT, 'renderer-smart.xlsx');
    const excelOutcome = await js(`(async () => {
      window.sam.app.saveXlsx = async (spec) => {
        window.__excelSpec = spec;
        return { ok: true, data: { path: ${JSON.stringify(excelPath)}, rows: 4, columns: 6, sheetCount: 4 } };
      };
      const outcome = await SamSmartReports.excel();
      return { outcome, spec: window.__excelSpec };
    })()`);
    assert.equal(excelOutcome.outcome.ok, true);
    assert.equal(excelOutcome.spec.sheets.length, 4);
    assert.equal(excelOutcome.spec.sheets[1].columns.some((column) => column.key === 'profileId'), true);
    assert.equal(excelOutcome.spec.sheets[1].columns.some((column) => column.key === 'baselineMedian'), true);
    assert.equal(Object.prototype.hasOwnProperty.call(excelOutcome.spec.sheets[1], 'printColumnKeys'), false);
    await writeWorkbook({ ...excelOutcome.spec, filePath: excelPath });
    const workbook = await readWorkbook(excelPath);
    assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['الملخص', 'التفاصيل', 'جودة البيانات', 'الرسوم']);
    const summary = workbook.worksheets[0];
    const summaryHeader = headerRow(summary, 'الخام المصروف');
    const summaryHeaders = valuesOf(summaryHeader);
    const summaryRows = rowsBelow(summary, summaryHeader);
    assert.equal(summaryRows.length, 1);
    const issuedCell = summaryRows[0].getCell(summaryHeaders.indexOf('الخام المصروف') + 1);
    const rateCell = summaryRows[0].getCell(summaryHeaders.indexOf('نسبة التالف') + 1);
    const moneyIndex = summaryHeaders.findIndex((header) => header.includes('قيمة الإنتاج') && header.includes('دولار'));
    const moneyCell = summaryRows[0].getCell(moneyIndex + 1);
    assert.equal(issuedCell.value, 21600);
    assert.equal(rateCell.value, 0.1157);
    assert.equal(rateCell.numFmt, '0.00%');
    assert.equal(moneyCell.value, 4500);
    const details = workbook.worksheets[1];
    const detailHeader = headerRow(details, 'معرّف القالب');
    const detailHeaders = valuesOf(detailHeader);
    const detailRows = rowsBelow(details, detailHeader).filter((row) => row.number < totalsRow(details).number);
    assert.equal(detailRows.length, 1);
    assert.equal(detailRows[0].getCell(detailHeaders.indexOf('الخام المصروف') + 1).value, 21600);
    assert.equal(detailRows[0].getCell(detailHeaders.indexOf('قيمة الإنتاج') + 1).value, 4500);
    assert.equal(detailRows[0].getCell(detailHeaders.indexOf('الوسيط التاريخي') + 1).value, 0.05);
    const chartSheet = workbook.worksheets[3];
    const chartValues = [];
    chartSheet.eachRow({ includeEmpty: false }, (row) => chartValues.push(...valuesOf(row)));
    assert.equal(chartSheet.name, 'الرسوم');
    assert.ok(chartValues.includes('مطابقة الخام والمخرجات'));
    assert.ok(chartValues.includes('سليم'));

    const parity = await js(`(() => ({
      reportCalls: window.__reportCalls.slice(),
      unchanged: window.__frozenJson === JSON.stringify(SamSmartReports.state.exportSheets),
      resultPage: SamSmartReports.state.result.page
    }))()`);
    assert.deepEqual(parity.reportCalls, ['smartReportRun']);
    assert.equal(parity.unchanged, true);
    assert.equal(parity.resultPage, 'production');
  }, 'renderer');
}

async function checkRendererElectronIntegration() {
  if (IN_ELECTRON) {
    await runElectronRendererChecks({ finish: false });
    return;
  }
  const electronPath = ELECTRON;
  assert.equal(typeof electronPath, 'string', 'plain Node must resolve the Electron executable');
  const env = { ...process.env, SAM_V20_RENDERER: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  await new Promise((resolve, reject) => {
    const child = cp.spawn(electronPath, [__filename], { cwd: ROOT, env, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Electron renderer integration exited with ${code || signal}`));
    });
  });
}

async function runElectronRendererChecks({ finish = true } = {}) {
  const { app } = ELECTRON;
  app.on('window-all-closed', (event) => event.preventDefault());
  try {
    await test('print preview stays locked after close until pending print IPC completes', checkPreviewWaitsForPendingPrintAfterClose);
    await test('print preview propagates a successful print IPC result', checkPreviewReportsSuccessfulPrint);
    await test('print preview propagates the real Arabic print failure', checkPreviewReportsRealPrintFailure);
    await test('stale print cleanup cannot clear a newer export host', checkPreviewCleanupCannotClearNewerExportHost);
    await test('print PDF and Excel show Arabic progress and lock export controls', checkExportProgressAndButtonLocks);
    await test('real renderer screen/preview/PDF/Excel parity uses one frozen A4/A5 result', checkRealRendererIntegration);
  } catch (error) {
    fail += 1;
    console.log(`FAIL  Electron renderer integration completed without an exception`);
    console.log(error && error.stack ? error.stack : String(error));
  } finally {
    if (finish) {
      fs.rmSync(OUT, { recursive: true, force: true });
      console.log(`\n==== ${pass} passed, ${fail} failed ====`);
      ELECTRON.app.exit(fail ? 1 : 0);
    }
  }
}

async function checkLegacyWorkbook() {
  const file = path.join(OUT, 'legacy.xlsx');
  const spec = {
    filePath: file,
    sheetName: "'التقرير: القديم'",
    title: 'تقرير قديم',
    subtitle: 'SAM Management System',
    meta: [['الفترة', 'نوفمبر ٢٠٢٦']],
    columns: [
      { header: 'الصنف', key: 'name' },
      { header: 'الكمية', key: 'quantity', num: true, fmt: '#,##0.00' },
      { header: 'ملاحظة', key: 'note' }
    ],
    rows: [
      { name: 'صنف أول', quantity: '١٢٣', note: 'نص' },
      { name: 'صنف ثاني', quantity: null, note: '' }
    ],
    totals: [{ key: 'quantity', value: 123, label: 'الإجمالي' }]
  };

  const info = await writeWorkbook(spec);
  assert.deepEqual(Object.keys(info).sort(), ['columns', 'path', 'rows', 'size']);
  assert.equal(info.path, file);
  assert.equal(info.size, fs.statSync(file).size);
  assert.equal(info.rows, 2);
  assert.equal(info.columns, 3);

  const workbook = await readWorkbook(file);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['التقرير القديم']);
  const worksheet = workbook.worksheets[0];
  assert.equal(worksheet.getCell(1, 1).value, 'تقرير قديم');
  const header = headerRow(worksheet, 'الصنف');
  assert.deepEqual(valuesOf(header).slice(0, 3), ['الصنف', 'الكمية', 'ملاحظة']);
  const body = rowsBelow(worksheet, header);
  assert.equal(body.length, 2);
  assert.equal(body[0].getCell(2).value, 123);
  assert.equal(typeof body[0].getCell(2).value, 'number');
  assert.equal(body[1].getCell(2).value, null);
  assert.equal(totalsRow(worksheet).getCell(2).value, 123);
  assert.equal(worksheet.views[0].rightToLeft, true);
}

async function checkLegacyEmptyWorkbook() {
  const file = path.join(OUT, 'legacy-empty.xlsx');
  const info = await writeWorkbook({
    filePath: file,
    sheetName: 'فارغ',
    columns: [{ header: 'كود', key: 'code' }],
    rows: []
  });
  assert.deepEqual(info, {
    path: file,
    size: fs.statSync(file).size,
    rows: 0,
    columns: 1
  });
  const workbook = await readWorkbook(file);
  const worksheet = workbook.worksheets[0];
  assert.equal(worksheet.getCell(2, 1).value, 'لا توجد بيانات');
}

async function checkTwoSheetWorkbook() {
  const file = path.join(OUT, 'two-sheets.xlsx');
  const info = await writeWorkbook({
    filePath: file,
    fileName: 'SAM-smart.xlsx',
    sheets: [
      {
        sheetName: 'ملخص:مبيعات',
        printColumnKeys: ['name', 'printed'],
        bodyHtml: '<p>print-only projection</p>',
        columns: [
          { header: 'الصنف', key: 'name' },
          { header: 'المعروض', key: 'printed', num: true },
          { header: 'المحذوف من الطباعة', key: 'omitted', num: true },
          { header: 'قيمة فارغة', key: 'nullable', num: true }
        ],
        rows: [
          { name: 'الإنتاج', printed: 21600, omitted: 10800, nullable: null },
          { name: 'التفاصيل', printed: 4500, omitted: 900, nullable: null }
        ],
        totals: [
          { key: 'printed', value: 26100 },
          { key: 'omitted', value: 11700 },
          { key: 'nullable', value: null }
        ]
      },
      {
        sheetName: 'ملخص مبيعات',
        columns: [
          { header: 'العميل', key: 'customer' },
          { header: 'الإجمالي', key: 'total', num: true },
          { header: 'ملاحظة', key: 'note' }
        ],
        rows: [{ customer: 'عميل الاختبار', total: 500, note: 'موجود' }],
        totals: [{ key: 'total', value: 500, label: 'الإجمالي' }]
      }
    ]
  });

  assert.equal(info.path, file);
  assert.equal(info.size, fs.statSync(file).size);
  assert.equal(info.rows, 3);
  assert.equal(info.columns, 4);
  assert.equal(info.sheetCount, 2);
  assert.deepEqual(info.sheets, [
    { name: 'ملخص مبيعات', rows: 2, columns: 4 },
    { name: 'ملخص مبيعات 2', rows: 1, columns: 3 }
  ]);

  const workbook = await readWorkbook(file);
  assert.equal(workbook.worksheets.length, 2);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['ملخص مبيعات', 'ملخص مبيعات 2']);

  const first = workbook.worksheets[0];
  const firstHeader = headerRow(first, 'الصنف');
  assert.deepEqual(valuesOf(firstHeader).slice(0, 4), ['الصنف', 'المعروض', 'المحذوف من الطباعة', 'قيمة فارغة']);
  const firstRows = rowsBelow(first, firstHeader);
  assert.deepEqual(firstRows.map(valuesOf), [
    ['الإنتاج', 21600, 10800, null],
    ['التفاصيل', 4500, 900, null]
  ]);
  assert.equal(typeof firstRows[0].getCell(3).value, 'number');
  assert.deepEqual(valuesOf(totalsRow(first)).slice(0, 4), ['الإجمالي', 26100, 11700, null]);

  const second = workbook.worksheets[1];
  const secondHeader = headerRow(second, 'العميل');
  assert.deepEqual(rowsBelow(second, secondHeader).map(valuesOf), [['عميل الاختبار', 500, 'موجود']]);
  assert.equal(totalsRow(second).getCell(2).value, 500);
}

async function checkUniqueSanitizedNames() {
  const file = path.join(OUT, 'unique-names.xlsx');
  const longName = 'A'.repeat(31);
  const names = [longName, longName.toLowerCase(), `${'A'.repeat(29)} 2`, `${'A'.repeat(29)} 3`, '///', null];
  const info = await writeWorkbook({
    filePath: file,
    sheets: names.map((sheetName, index) => ({
      sheetName,
      columns: [{ header: 'رقم', key: 'number', num: true }],
      rows: [{ number: index + 1 }]
    }))
  });

  assert.deepEqual(info.sheets.map((sheet) => sheet.name), [
    longName,
    `${'a'.repeat(29)} 2`,
    `${'A'.repeat(29)} 3`,
    `${'A'.repeat(29)} 4`,
    'التقرير',
    'التقرير 2'
  ]);
  assert.ok(info.sheets.every((sheet) => sheet.name.length <= 31));
  assert.equal(new Set(info.sheets.map((sheet) => sheet.name.toLowerCase())).size, names.length);
  const workbook = await readWorkbook(file);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), info.sheets.map((sheet) => sheet.name));
}

async function checkTruncatedSheetNameIsResanitized() {
  const name = `${'A'.repeat(30)}'B`;
  const expected = 'A'.repeat(30);
  assert.equal(safeSheetName(name), expected);

  const file = path.join(OUT, 'truncated-apostrophe.xlsx');
  const info = await writeWorkbook({
    filePath: file,
    sheets: [{ sheetName: name, columns: [{ header: 'قيمة', key: 'value' }], rows: [{ value: 1 }] }]
  });
  assert.deepEqual(info.sheets.map((sheet) => sheet.name), [expected]);
  const workbook = await readWorkbook(file);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), [expected]);
}

async function checkReservedHistorySheetNamesAreAvoided() {
  assert.equal(safeSheetName('History'), 'التقرير');
  assert.equal(safeSheetName('hIsToRy'), 'التقرير');

  const file = path.join(OUT, 'reserved-history.xlsx');
  const info = await writeWorkbook({
    filePath: file,
    sheets: ['History', 'history', "'HISTORY'"].map((sheetName) => ({
      sheetName,
      columns: [{ header: 'قيمة', key: 'value' }],
      rows: [{ value: 1 }]
    }))
  });
  assert.deepEqual(info.sheets.map((sheet) => sheet.name), ['التقرير', 'التقرير 2', 'التقرير 3']);
  const workbook = await readWorkbook(file);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['التقرير', 'التقرير 2', 'التقرير 3']);
}

async function checkExplicitSingleSheetShape() {
  const file = path.join(OUT, 'explicit-one.xlsx');
  const info = await writeWorkbook({
    filePath: file,
    sheets: [{ columns: [{ header: 'قيمة', key: 'value', num: true }], rows: [{ value: 7 }] }]
  });
  assert.equal(info.sheetCount, 1);
  assert.deepEqual(info.sheets, [{ name: 'التقرير', rows: 1, columns: 1 }]);
  assert.equal(info.rows, 1);
  assert.equal(info.columns, 1);
}

async function checkExcelRenameFailure() {
  const file = path.join(OUT, 'rename-failure.xlsx');
  fs.writeFileSync(file, 'existing workbook sentinel');
  const originalRename = fs.renameSync;
  fs.renameSync = function failingRename(source, target) {
    if (path.resolve(String(target)) === path.resolve(file)) {
      throw new Error('simulated Excel replace failure');
    }
    return originalRename.apply(this, arguments);
  };
  try {
    await assert.rejects(
      () => writeWorkbook({
        filePath: file,
        columns: [{ header: 'قيمة', key: 'value', num: true }],
        rows: [{ value: 1 }]
      }),
      (error) => ARABIC.test(String(error && error.message))
    );
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing workbook sentinel');
  assert.deepEqual(fs.readdirSync(OUT).filter((name) => name.startsWith('rename-failure.xlsx')), ['rename-failure.xlsx']);
}

async function checkRowLimitBoundaryAndOverhead() {
  const columns = [{ header: 'قيمة', key: 'value' }];
  const cases = [
    ['header only', { rows: new Array(1048575).fill({ value: 1 }) }, 1048576],
    ['title and metadata', {
      title: 'تقرير',
      meta: [['الفترة', 'نوفمبر']],
      rows: new Array(1048572).fill({ value: 1 })
    }, 1048576],
    ['separate totals caption', {
      rows: new Array(1048573).fill({ value: 1 }),
      totals: [{ key: 'value', value: 1 }]
    }, 1048576],
    ['no-data message', { rows: [] }, 2]
  ];

  for (const [label, fields, expectedRows] of cases) {
    const layout = planSheetLayout({ columns, ...fields });
    assert.equal(layout.outputRows, expectedRows, label);
  }

  assert.throws(
    () => planSheetLayout({
      columns,
      title: 'تقرير',
      meta: [['الفترة', 'نوفمبر']],
      rows: new Array(1048573).fill({ value: 1 })
    }),
    (error) => ARABIC.test(String(error && error.message)) && String(error.message).includes('1048576')
  );
}

async function checkPdfAtomicSuccessAndUniqueTemp() {
  const file = path.join(OUT, 'pdf-success.pdf');
  fs.writeFileSync(file, 'existing PDF sentinel');
  const documents = ['%PDF-first', '%PDF-second'];
  const sources = [];
  const originalRename = fs.renameSync;
  fs.renameSync = function renameSpy(source, target) {
    sources.push(String(source));
    return originalRename.apply(this, arguments);
  };
  let expected = 'existing PDF sentinel';
  try {
    for (const document of documents) {
      await withPdfHandler({
        dialogResult: { canceled: false, filePath: file },
        printToPDF: async () => {
          assert.equal(fs.readFileSync(file, 'utf8'), expected);
          return Buffer.from(document);
        }
      }, async (handler, event) => {
        assert.deepEqual(await handler(event), { ok: true, path: file });
        assert.equal(fs.readFileSync(file, 'utf8'), document);
        assert.deepEqual(siblingArtifacts(file), []);
      });
      expected = document;
    }
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(sources.length, 2);
  assert.notEqual(sources[0], sources[1]);
  assert.ok(sources.every((source) => source !== file && path.dirname(source) === path.dirname(file)));
  assert.equal(fs.readFileSync(file, 'utf8'), '%PDF-second');
}

async function checkPdfCancellation() {
  const file = path.join(OUT, 'pdf-cancel.pdf');
  fs.writeFileSync(file, 'existing PDF sentinel');
  let printCalls = 0;
  await withPdfHandler({
    dialogResult: { canceled: true, filePath: file },
    printToPDF: async () => {
      printCalls += 1;
      return Buffer.from('%PDF-should-not-exist');
    }
  }, async (handler, event) => {
    assert.deepEqual(await handler(event), { ok: false, canceled: true });
  });
  assert.equal(printCalls, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing PDF sentinel');
  assert.deepEqual(siblingArtifacts(file), []);
}

async function checkPdfPrintFailure() {
  const file = path.join(OUT, 'pdf-print-failure.pdf');
  fs.writeFileSync(file, 'existing PDF sentinel');
  await withPdfHandler({
    dialogResult: { canceled: false, filePath: file },
    printToPDF: async () => { throw new Error('simulated PDF failure'); }
  }, async (handler, event) => {
    const result = await handler(event);
    assert.equal(result.ok, false);
    assert.ok(ARABIC.test(String(result.error)));
  });
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing PDF sentinel');
  assert.deepEqual(siblingArtifacts(file), []);
}

async function checkPdfTempWriteFailure() {
  const file = path.join(OUT, 'pdf-write-failure.pdf');
  fs.writeFileSync(file, 'existing PDF sentinel');
  const originalWrite = fs.writeFileSync;
  fs.writeFileSync = function failingTempWrite(target, ...args) {
    if (path.resolve(String(target)) !== path.resolve(file)) {
      originalWrite.call(this, target, 'partial PDF');
      throw new Error('simulated PDF disk failure');
    }
    return originalWrite.call(this, target, ...args);
  };
  try {
    await withPdfHandler({
      dialogResult: { canceled: false, filePath: file },
      printToPDF: async () => Buffer.from('%PDF-complete')
    }, async (handler, event) => {
      const result = await handler(event);
      assert.equal(result.ok, false);
      assert.ok(ARABIC.test(String(result.error)));
    });
  } finally {
    fs.writeFileSync = originalWrite;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing PDF sentinel');
  assert.deepEqual(siblingArtifacts(file), []);
}

async function checkPdfRenameFailure() {
  const file = path.join(OUT, 'pdf-rename-failure.pdf');
  fs.writeFileSync(file, 'existing PDF sentinel');
  const originalRename = fs.renameSync;
  fs.renameSync = function failingRename(source, target) {
    if (path.resolve(String(target)) === path.resolve(file)) {
      throw new Error('simulated PDF replace failure');
    }
    return originalRename.apply(this, arguments);
  };
  try {
    await withPdfHandler({
      dialogResult: { canceled: false, filePath: file },
      printToPDF: async () => Buffer.from('%PDF-complete')
    }, async (handler, event) => {
      const result = await handler(event);
      assert.equal(result.ok, false);
      assert.ok(ARABIC.test(String(result.error)));
    });
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing PDF sentinel');
  assert.deepEqual(siblingArtifacts(file), []);
}

async function main() {
  await test('renderer sheet options project print columns, totals, nulls, and Arabic omissions', checkRendererSheetProjection);
  await test('renderer Excel specs preserve flat compatibility and full multi-sheet data', checkRendererExcelSpecs);
  await test('renderer PDF uses every frozen sheet without running the report', checkRendererPdfUsesEveryFrozenSheet);
  await test('renderer preview holds the export lock and closing it is not print success', checkRendererPrintSerializesPreviewAndPdf);
  await test('renderer print callback treats a missing IPC result as failure, not cancellation', checkRendererPrintCallbackDistinguishesMissingResult);
  await test('renderer PDF and Excel actions cannot overlap', checkRendererPdfAndExcelAreSerialized);
  await test('missing results and export failures produce Arabic errors without false success', checkRendererMissingResultAndFailures);
  await test('one A5 landscape geometry is used and an in-flight PDF keeps its snapshot', checkRendererGeometryAndSnapshotCapture);
  await test('renderer Excel spec writes a real workbook with full columns and numeric totals', checkRendererExcelWritesRealWorkbook);
  await test('real renderer screen/preview/PDF/Excel parity uses one frozen result', checkRendererElectronIntegration);
  await test('legacy single-sheet values and success shape stay unchanged', checkLegacyWorkbook);
  await test('legacy empty report keeps its no-data row and success shape', checkLegacyEmptyWorkbook);
  await test('two-sheet workbook keeps every column, row, total, number, and null', checkTwoSheetWorkbook);
  await test('sanitized, truncated, and case-insensitive sheet names become unique', checkUniqueSanitizedNames);
  await test('truncated sheet names are re-sanitized before Excel sees them', checkTruncatedSheetNameIsResanitized);
  await test('reserved History sheet names are avoided case-insensitively', checkReservedHistorySheetNamesAreAvoided);
  await test('an explicit one-entry sheets array uses the multi-sheet success shape', checkExplicitSingleSheetShape);
  await test('Excel replacement failure preserves the target and removes its temporary file', checkExcelRenameFailure);
  await test('Excel row-limit boundary includes layout and totals overhead exactly', checkRowLimitBoundaryAndOverhead);
  await test('PDF success replaces the target through distinct temporary files', checkPdfAtomicSuccessAndUniqueTemp);
  await test('PDF cancellation preserves the target and creates no temporary file', checkPdfCancellation);
  await test('PDF print failure preserves the target and creates no temporary file', checkPdfPrintFailure);
  await test('PDF temporary write failure removes the partial file and preserves the target', checkPdfTempWriteFailure);
  await test('PDF replacement failure removes the temporary file and preserves the target', checkPdfRenameFailure);

  const sparseSheets = sparseArray(2, { columns: [], rows: [] });
  const malformedCases = [
  ['empty array', []],
  ['object instead of array', {}],
  ['null instead of array', null],
  ['undefined instead of array', undefined],
  ['null sheet', [null]],
  ['array sheet', [[]]],
  ['sparse sheets', sparseSheets],
  ['sheet without columns or rows', [{}]],
  ['non-array columns', [{ columns: {}, rows: [] }]],
  ['non-array rows', [{ columns: [], rows: {} }]],
  ['non-array meta', [{ columns: [], rows: [], meta: {} }]],
  ['non-array totals', [{ columns: [], rows: [], totals: {} }]],
  ['null column', [{ columns: [null], rows: [] }]],
  ['sparse columns', [{ columns: sparseArray(2, { header: 'قيمة', key: 'value' }), rows: [] }]],
  ['column without header', [{ columns: [{ key: 'value' }], rows: [] }]],
  ['column with empty header', [{ columns: [{ header: '', key: 'value' }], rows: [] }]],
  ['column with whitespace header', [{ columns: [{ header: '   ', key: 'value' }], rows: [] }]],
  ['column with non-string header', [{ columns: [{ header: 7, key: 'value' }], rows: [] }]],
  ['column without key', [{ columns: [{ header: 'قيمة' }], rows: [] }]],
  ['column with empty key', [{ columns: [{ header: 'قيمة', key: '' }], rows: [] }]],
  ['column with whitespace key', [{ columns: [{ header: 'قيمة', key: '   ' }], rows: [] }]],
  ['column with non-string key', [{ columns: [{ header: 'قيمة', key: 7 }], rows: [] }]],
  ['primitive row', [{ columns: [], rows: [7] }]],
  ['sparse rows', [{ columns: [], rows: sparseArray(1) }]],
  ['malformed meta pair', [{ columns: [], rows: [], meta: [['الفترة']] }]],
  ['sparse meta pair', [{ columns: [], rows: [], meta: [sparseArray(2)] }]],
  ['sparse meta', [{ columns: [], rows: [], meta: sparseArray(1) }]],
  ['null total', [{ columns: [], rows: [], totals: [null] }]],
  ['total without key', [{ columns: [], rows: [], totals: [{ value: 1 }] }]],
  ['total with whitespace key', [{ columns: [], rows: [], totals: [{ key: '   ', value: 1 }] }]],
  ['sparse totals', [{ columns: [], rows: [], totals: sparseArray(1) }]],
  ['valid sheet followed by malformed sheet', [{ columns: [], rows: [] }, null]]
];

for (const [label, sheets] of malformedCases) {
  await test(`malformed sheets fail in Arabic: ${label}`, async () => {
    const file = path.join(OUT, `malformed-${malformedCases.findIndex((entry) => entry[0] === label)}.xlsx`);
    await withoutWorkbookCreation(() => assert.rejects(
      () => writeWorkbook({ filePath: file, sheets }),
      (error) => ARABIC.test(String(error && error.message))
    ));
    assert.equal(fs.existsSync(file), false);
  });
}

await test('later-sheet Excel row overflow fails in Arabic without replacing the target', async () => {
  const file = path.join(OUT, 'row-overflow.xlsx');
  fs.writeFileSync(file, 'existing workbook sentinel');
  const rows = new Array(1048576).fill({ value: 1 });
  await assert.rejects(
    () => writeWorkbook({
      filePath: file,
      sheets: [
        { columns: [{ header: 'قيمة', key: 'value', num: true }], rows: [{ value: 1 }] },
        { columns: [{ header: 'قيمة', key: 'value', num: true }], rows }
      ]
    }),
    (error) => ARABIC.test(String(error && error.message)) && String(error.message).includes('1048576')
  );
  assert.equal(rows.length, 1048576);
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing workbook sentinel');
  assert.deepEqual(fs.readdirSync(OUT).filter((name) => name.startsWith('row-overflow.xlsx')), ['row-overflow.xlsx']);
});

await test('each workbook invocation uses a distinct temporary file', async () => {
  const file = path.join(OUT, 'unique-temp.xlsx');
  const originalRename = fs.renameSync;
  const sources = [];
  fs.renameSync = function renameSpy(source, target) {
    sources.push(String(source));
    return originalRename.apply(this, arguments);
  };
  try {
    await Promise.all([1, 2].map((value) => writeWorkbook({
      filePath: file,
      columns: [{ header: 'قيمة', key: 'value', num: true }],
      rows: [{ value }]
    })));
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(sources.length, 2);
  assert.notEqual(sources[0], sources[1]);
  assert.ok(sources.every((source) => source !== file));
  const workbook = await readWorkbook(file);
  assert.ok([1, 2].includes(workbook.worksheets[0].getCell(2, 1).value));
  assert.deepEqual(fs.readdirSync(OUT).filter((name) => name.startsWith('unique-temp.xlsx')), ['unique-temp.xlsx']);
});

await test('failed workbook write preserves the target and removes its partial file', async () => {
  const file = path.join(OUT, 'write-failure.xlsx');
  fs.writeFileSync(file, 'existing workbook sentinel');
  const originalCreateStream = fs.createWriteStream;
  fs.createWriteStream = function failingTempStream(target, ...args) {
    const stream = originalCreateStream.call(this, target, ...args);
    if (path.resolve(String(target)) !== path.resolve(file)) {
      stream.once('open', () => {
        stream.write('partial workbook');
        stream.destroy(new Error('simulated disk failure'));
      });
    }
    return stream;
  };
  try {
    await assert.rejects(
      () => writeWorkbook({
        filePath: file,
        columns: [{ header: 'قيمة', key: 'value', num: true }],
        rows: [{ value: 1 }]
      }),
      (error) => ARABIC.test(String(error && error.message))
    );
  } finally {
    fs.createWriteStream = originalCreateStream;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing workbook sentinel');
  assert.deepEqual(fs.readdirSync(OUT).filter((name) => name.startsWith('write-failure.xlsx')), ['write-failure.xlsx']);
});

}

if (process.env.SAM_V20_RENDERER === '1') {
  runElectronRendererChecks();
} else {
  main().catch((error) => {
    fail += 1;
    console.log('FAIL  focused export check completed without an exception');
    console.log(error && error.stack ? error.stack : String(error));
  }).finally(() => {
    fs.rmSync(OUT, { recursive: true, force: true });
    console.log(`\n==== ${pass} passed, ${fail} failed ====`);
    if (IN_ELECTRON) ELECTRON.app.exit(fail ? 1 : 0);
    else process.exitCode = fail ? 1 : 0;
  });
}
