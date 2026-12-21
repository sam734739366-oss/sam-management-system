'use strict';

/**
 * tools/v24-daily-options-ui-check.js — focused daily UI/export contract.
 *
 * Real isolated database + real renderer controls + real preview/PDF sheet
 * builder + the real Excel specification. Only the final PDF file dialog is
 * replaced, so the direct-PDF path can be inspected without writing a file.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE npx electron tools/v24-daily-options-ui-check.js
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const cp = require('node:child_process');
const path = require('path');
const fs = require('fs');
const ExcelJS = require('exceljs');
const { writeWorkbook } = require(path.resolve(__dirname, '../src/main/xlsx.js'));

const ROOT = path.resolve(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const DATA = path.join(ROOT, '.tmp', `v24-daily-options-${process.pid}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const errors = [];
let pass = 0;
let fail = 0;
let win;
let cleanedUp = false;

process.env.SAM_DATA_DIR = DATA;
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const dbMod = require(path.join(ROOT, 'src', 'main', 'db.js'));
const session = require(path.join(ROOT, 'src', 'main', 'session.js'));

function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}

async function rmRetry(target) {
  for (let attempt = 1; attempt <= 6; attempt++) {
    try { fs.rmSync(target, { recursive: true, force: true }); return; }
    catch (error) {
      if (attempt === 6) throw error;
      await sleep(80 * attempt);
    }
  }
}

async function shutdown(code = 0) {
  if (cleanedUp) return;
  cleanedUp = true;
  try { if (win && !win.isDestroyed()) win.destroy(); } catch (error) {}
  try { dbMod.close(); } catch (error) {}
  try { await rmRetry(DATA); } catch (error) { console.log('WARN  data cleanup: ' + error.message); }
  app.exit(code);
}

process.on('unhandledRejection', (error) => {
  console.log('UNHANDLED: ' + (error && error.stack ? error.stack : error));
  shutdown(1);
});

const js = (code) => win.webContents.executeJavaScript(code, true);

async function waitFor(expression, label, timeout = 12000) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await js(`!!(${expression})`)) return;
    } catch (error) { lastError = error; }
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ': ' + lastError.message : ''}`);
}

function readSurface(ids) {
  const txt = (node) => (node ? node.innerText.replace(/\s+/g, ' ').trim() : '');
  const table = (id) => {
    const node = document.getElementById(id);
    if (!node) return null;
    return {
      head1: [...node.querySelectorAll('thead tr:nth-child(1) th')].map(txt),
      head2: [...node.querySelectorAll('thead tr:nth-child(2) th')].map(txt),
      head: [...node.querySelectorAll('thead th')].map(txt),
      rows: [...node.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map(txt))
    };
  };
  const modeHost = document.getElementById(ids.mode);
  const modeButtons = modeHost ? [...modeHost.querySelectorAll('[data-mode]')] : [];
  const checked = (id) => {
    const node = document.getElementById(id);
    return node ? node.checked : null;
  };
  return {
    state: {
      showIncoming: SamDaily.state.showIncoming,
      showOutgoing: SamDaily.state.showOutgoing,
      warehouseMode: SamDaily.state.warehouseMode,
      itemTotalOnly: SamDaily.state.itemTotalOnly,
      showGrand: SamDaily.state.showGrand,
      whFilter: SamDaily.state.whFilter,
      warehouses: (SamDaily.state.res && SamDaily.state.res.warehouses || []).map((w) => w.name)
    },
    controls: {
      incoming: checked(ids.incoming),
      outgoing: checked(ids.outgoing),
      grand: checked(ids.grand),
      grandDisabled: document.getElementById(ids.grand) ? document.getElementById(ids.grand).disabled : null
    },
    mode: {
      labels: modeButtons.map((b) => txt(b)),
      detail: modeButtons.some((b) => b.dataset.mode === 'detail' && b.classList.contains('on')),
      aggregate: modeButtons.some((b) => b.dataset.mode === 'aggregate' && b.classList.contains('on')),
      disabled: modeButtons.length ? modeButtons.every((b) => b.disabled) : null,
      hint: txt(modeHost && modeHost.parentElement && modeHost.parentElement.querySelector('[data-mode-hint]'))
    },
    main: table(ids.tbl),
    sum: table(ids.sumTbl),
    kpis: [...document.querySelectorAll(`#${ids.kpis} .kpi`)].map((node) => ({
      top: txt(node.querySelector('.k-top')),
      val: txt(node.querySelector('.k-val'))
    })),
    foot: txt(document.getElementById(ids.foot)),
    units: txt(document.getElementById(ids.units)),
    empty: txt(document.getElementById(ids.empty)),
    chrome: {
      subtitle: txt(document.querySelector('#v-daily .view-head .sub')),
      badge: txt(document.querySelector('#dailyTbl')?.closest('.card')?.querySelector('.badge')),
      note: txt(document.querySelector('#v-daily > .foot-note')),
      windowSubtitle: txt(document.querySelector('.rw-overlay .rw-sub')),
      tableTitle: txt(document.querySelector('#dailyTbl')?.closest('.card')?.querySelector('h3')),
      summaryTitle: txt(document.querySelector('#dailySumTbl')?.closest('.card')?.querySelector('h3'))
    }
  };
}

function readSheet(root) {
  const host = typeof root === 'string' ? document.createElement('div') : root;
  if (typeof root === 'string') host.innerHTML = root;
  const sheet = host.querySelector('.sheet') || host;
  const txt = (node) => (node ? node.innerText.replace(/\s+/g, ' ').trim() : '');
  const tables = [...sheet.querySelectorAll('table.tbl')];
  const table = (node) => node ? {
    head1: [...node.querySelectorAll('thead tr:nth-child(1) th')].map(txt),
    head2: [...node.querySelectorAll('thead tr:nth-child(2) th')].map(txt),
    head: [...node.querySelectorAll('thead th')].map(txt),
    rows: [...node.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map(txt))
  } : null;
  return {
    title: txt(sheet.querySelector('.doc-title h1')),
    subtitle: txt(sheet.querySelector('.t-sub')),
    text: txt(sheet),
    bodyHtml: sheet.querySelector('.doc-body') ? sheet.querySelector('.doc-body').innerHTML : '',
    main: table(tables[0]),
    sum: table(tables[1]),
    units: table(tables[2])
  };
}

async function surface(ids) {
  return js(`(${readSurface.toString()})(${JSON.stringify(ids)})`);
}

async function setCheckbox(id, value) {
  return js(`(() => {
    const node = document.getElementById(${JSON.stringify(id)});
    if (!node) return false;
    if (node.checked !== ${!!value}) node.click();
    else node.dispatchEvent(new Event('change', { bubbles: true }));
    return node.checked === ${!!value};
  })()`);
}

async function clickMode(hostId, mode) {
  return js(`(() => {
    const host = document.getElementById(${JSON.stringify(hostId)});
    const button = host && host.querySelector('[data-mode="${mode}"]');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
}

async function pickCombo(hostId, label) {
  return js(`(() => {
    const host = document.getElementById(${JSON.stringify(hostId)});
    const input = host && host.querySelector('input');
    if (!input) return false;
    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    input.click();
    const pop = [...document.querySelectorAll('.combo-pop')].find((node) => node.style.display !== 'none');
    const option = pop && [...pop.querySelectorAll('.combo-opt')].find((node) => {
      const text = node.querySelector('.label');
      return text && text.textContent.trim() === ${JSON.stringify(label)};
    });
    if (!option) return false;
    option.click();
    return true;
  })()`);
}

async function closeCombo() {
  await js(`(() => { document.body.click(); return 1; })()`);
}

async function openPreview() {
  await js(`SamDaily.printDaily()`);
  await waitFor(`document.querySelector('.pv')`, 'daily print preview');
  return js(`(${readSheet.toString()})([...document.querySelectorAll('.pv')].pop())`);
}

async function closePreview() {
  await js(`(() => {
    const preview = [...document.querySelectorAll('.pv')].pop();
    const button = preview && [...preview.querySelectorAll('.pv-bar button')].find((node) => node.textContent.includes('إغلاق'));
    if (button) button.click();
    return 1;
  })()`);
  await waitFor(`!document.querySelector('.pv')`, 'print preview close');
}

async function directPdfSheet() {
  const captured = await js(`(async () => {
    const original = SamUI.exportPdf;
    let result = null;
    SamUI.exportPdf = async (node, options) => {
      result = ${readSheet.toString()}(node.outerHTML);
      result.options = { landscape: options.landscape, fileName: options.fileName };
      return { ok: false, canceled: true };
    };
    try { await SamDaily.exportPdf(); }
    finally { SamUI.exportPdf = original; }
    return result;
  })()`);
  return captured;
}

async function realDailyPdf(filePath) {
  let requestResolve;
  let finishPdf;
  const requested = new Promise((resolve) => { requestResolve = resolve; });
  ipcMain.removeHandler('win:savePdf');
  ipcMain.handle('win:savePdf', (_event, options) => {
    requestResolve(options);
    return new Promise((resolve) => { finishPdf = resolve; });
  });
  const pending = js('SamDaily.exportPdf()');
  const request = await requested;
  const data = await win.webContents.printToPDF({
    printBackground: true, preferCSSPageSize: true, marginType: 'none', landscape: !!request.landscape
  });
  fs.writeFileSync(filePath, data);
  finishPdf({ ok: true, path: filePath });
  await pending;
  check('real daily PDF completes through the actual exporter', fs.existsSync(filePath) && fs.statSync(filePath).size > 1000, filePath);
  const script = "import fitz,sys,json\nd=fitz.open(sys.argv[1])\nprint(json.dumps('\\n'.join(p.get_text() for p in d),ensure_ascii=True))";
  const raw = cp.execFileSync('python', ['-c', script, filePath], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  return JSON.parse(raw.trim().split(/\r?\n/).filter((line) => line.startsWith('"')).pop());
}

function storedOptions() {
  return js(`(() => {
    const keys = Object.keys(localStorage).filter((key) => /daily/i.test(key) && /option/i.test(key));
    if (keys.length !== 1) return { keys };
    try { return { key: keys[0], value: JSON.parse(localStorage.getItem(keys[0])) }; }
    catch (error) { return { key: keys[0], invalid: error.message }; }
  })()`);
}

const num = (value) => {
  const clean = String(value == null ? '' : value).replace(/[^\d.-]/g, '').replace(/-$/, '');
  return clean === '' ? 0 : Number(clean);
};
const sameNumbers = (got, want) => Array.isArray(got) && got.length === want.length
  && got.every((value, index) => num(value) === num(want[index]));
const noMovementWords = (value) => !/وارد|صادر/.test(JSON.stringify(value || ''));

app.whenReady().then(async () => {
  try {
    await run();
  } catch (error) {
    fail++;
    console.log('FAIL  harness crashed :: ' + (error && error.stack ? error.stack : error));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (errors.length) console.log('CONSOLE ERRORS:\n' + errors.join('\n'));
  await shutdown(fail || errors.length ? 1 : 0);
});

async function run() {
  dbMod.close();
  await rmRetry(DATA);
  fs.mkdirSync(DATA, { recursive: true });
  dbMod.init(DATA);
  session.ensureSeed();

  /* An empty seeded warehouse would add a meaningless third group. */
  dbMod.listWarehouses().forEach((warehouse) => {
    if (dbMod.warehouseImpact(warehouse.id).moves === 0) dbMod.deleteWarehouse(warehouse.id);
  });

  const today = dbMod.dailyReport({ date: '' }).date;
  const yesterdayDate = new Date(today + 'T12:00:00');
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = yesterdayDate.toISOString().slice(0, 10);
  const whA = dbMod.addWarehouse({ code: 'W-A', name: 'مخزن أ', location: 'الطرف الشرقي' });
  const whB = dbMod.addWarehouse({ code: 'W-B', name: 'مخزن ب', location: 'الطرف الغربي' });
  const item1 = dbMod.addItem({ code: '1001', name: 'صنف أول', base_unit: 'حبة', category: 'منتج' }, []);
  const item2 = dbMod.addItem({ code: '1002', name: 'صنف ثانٍ', base_unit: 'علبة', category: 'منتج' }, []);
  const supplier = dbMod.addParty({ name: 'مورد الاختبار', type: 'supplier', phone: '770000001' });
  const customer = dbMod.addParty({ name: 'عميل الاختبار', type: 'customer', phone: '770000002' });
  const buy = (date, item, warehouse, pieces) => dbMod.saveDocument({
    kind: 'purchase', doc_date: date, party_id: supplier.id, warehouse_id: warehouse,
    lines: [{ item_id: item.id, warehouse_id: warehouse, bucket: 'good', pieces }]
  });
  const sell = (date, item, warehouse, pieces) => dbMod.saveDocument({
    kind: 'sale', doc_date: date, party_id: customer.id, warehouse_id: warehouse,
    lines: [{ item_id: item.id, warehouse_id: warehouse, bucket: 'good', pieces }]
  });
  buy(yesterday, item1, whA.id, 500);
  buy(yesterday, item2, whA.id, 300);
  buy(yesterday, item2, whB.id, 100);
  buy(today, item1, whA.id, 100);
  buy(today, item1, whB.id, 60);
  sell(today, item2, whB.id, 30);

  const backend = dbMod.dailyReport({ date: today, buckets: ['good'] });
  check('backend fixture keeps all incoming values', backend.grand.inQty === 160, backend.grand);
  check('backend fixture keeps all outgoing values', backend.grand.outQty === 30, backend.grand);
  check('backend fixture keeps balance independent of movements', backend.grand.balance === 1030, backend.grand);
  check('backend fixture keeps totals separated by unit',
    backend.totalsByUnit.length === 2
      && backend.totalsByUnit.find((u) => u.unit === 'حبة').balance === 660
      && backend.totalsByUnit.find((u) => u.unit === 'علبة').outQty === 30,
    backend.totalsByUnit);

  require(path.join(ROOT, 'src', 'main', 'ipc-db.js'))();
  require(path.join(ROOT, 'src', 'main', 'ipc-auth.js'))(() => win);
  require(path.join(ROOT, 'src', 'main', 'ipc.js'))(() => win);

  win = new BrowserWindow({
    width: 1440, height: 900, show: false, frame: false, backgroundColor: '#f8fafc',
    webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  win.webContents.on('console-message', (...args) => {
    const data = typeof args[0] === 'object' && args[0] ? args[0] : { level: args[1], message: args[2] };
    const level = typeof data.level === 'string' ? ({ error: 3, warning: 2 })[data.level] || 0 : data.level;
    if (level >= 2) errors.push(String(data.message || ''));
  });

  await win.loadFile(path.join(RENDERER, 'login.html'));
  await js(`(() => {
    Object.keys(localStorage).filter((key) => /daily/i.test(key) && /option/i.test(key)).forEach((key) => localStorage.removeItem(key));
    localStorage.setItem('sam.noIntro', '1');
    return 1;
  })()`);
  await js(`sam.auth.login('admin','admin123')`);
  await waitFor(`window.SamDaily && document.getElementById('dailyTbl')`, 'application renderer');
  await js(`document.querySelector('.nav-item[data-view="daily"]').click()`);
  await waitFor(`SamDaily.state.ran && document.querySelectorAll('#dailyTbl tbody tr').length === 2`, 'daily report');

  const mainIds = { tbl: 'dailyTbl', sumTbl: 'dailySumTbl', kpis: 'dailyKpis', foot: 'dailyFoot', units: 'dUnitTotals', empty: 'dailyEmpty', incoming: 'dIncoming', outgoing: 'dOutgoing', grand: 'dGrand', mode: 'dWarehouseMode' };
  const windowIds = { tbl: 'dwTbl', sumTbl: 'dwSumTbl', kpis: 'dwKpis', foot: 'dwFoot', units: 'dwUnitTotals', empty: 'dwEmpty', incoming: 'dwIncoming', outgoing: 'dwOutgoing', grand: 'dwGrand', mode: 'dwWarehouseMode' };

  let screen = await surface(mainIds);
  /* V13 — the daily report opens on the GRAND TOTAL ONLY: incoming and
     outgoing are off until the customer ticks them. */
  check('daily options default to detail with both movements hidden',
    screen.state.showIncoming === false && screen.state.showOutgoing === false
      && screen.state.warehouseMode === 'detail' && screen.state.itemTotalOnly === false,
    screen.state);
  check('default screen shows only remaining balances and no movement breakdown',
    screen.main.head2.join('|') === 'المتبقي|المتبقي|المتبقي'
      && screen.main.rows.every((row) => row.length === 5)
      && !screen.units.includes('وارد') && !screen.units.includes('صادر')
      && screen.units.includes('متبقي'),
    { main: screen.main, units: screen.units });
  await setCheckbox('dIncoming', true);
  await setCheckbox('dOutgoing', true);
  screen = await surface(mainIds);
  check('main screen has real independent incoming/outgoing controls',
    screen.controls.incoming === true && screen.controls.outgoing === true, screen.controls);
  check('main segmented control has the approved Arabic labels',
    screen.mode.labels.join('|') === 'تفصيل كل مخزن|إجمالي المخازن'
      && screen.mode.detail && !screen.mode.aggregate && !screen.mode.disabled,
    screen.mode);
  check('detail screen keeps both warehouse groups and the grand group',
    screen.main.head1.length === 5
      && screen.main.head1.slice(2).join('|') === 'مخزن أ — الطرف الشرقي|مخزن ب — الطرف الغربي|إجمالي كل المخازن'
      && screen.main.head2.length === 9,
    screen.main);
  check('detail rows retain warehouse and grand balances',
    sameNumbers(screen.main.rows[0], ['1001 صنف أول', 'حبة', 100, 0, 600, 60, 0, 60, 160, 0, 660].map(String))
      && sameNumbers(screen.main.rows[1], ['1002 صنف ثانٍ', 'علبة', 0, 0, 300, 0, 30, 70, 0, 30, 370].map(String)),
    screen.main.rows);

  const payload = await js(`(async () => {
    const original = SamDB.call;
    const calls = [];
    SamDB.call = function (...args) {
      if (args[0] === 'dailyReport') calls.push(args[1]);
      return original.apply(this, args);
    };
    try { await SamDaily.run(); return calls[calls.length - 1]; }
    finally { SamDB.call = original; }
  })()`);
  const payloadKeys = payload ? Object.keys(payload).sort() : [];
  check('display options add no backend dailyReport flags',
    payloadKeys.join(',') === 'buckets,category,dateFrom,dateTo,includeCustomer,includeOpening,itemId,kind,partyId,warehouseId',
    payloadKeys);
  check('backend request still selects all warehouses without a display constraint',
    payload && Array.isArray(payload.warehouseId) && payload.warehouseId.length === 0, payload && payload.warehouseId);

  const incomingToggled = await setCheckbox('dIncoming', false);
  screen = await surface(mainIds);
  check('incoming can be hidden without hiding outgoing',
    incomingToggled && screen.state.showIncoming === false && screen.state.showOutgoing === true
      && screen.controls.incoming === false && screen.controls.outgoing === true,
    screen.state);
  check('hidden incoming disappears from screen columns and summary',
    screen.main.head2.length === 6
      && screen.main.head2.join('|') === 'صادر الفترة|المتبقي|صادر الفترة|المتبقي|صادر|المتبقي'
      && screen.sum.head.join('|') === 'المخزن|صادر الفترة|المتبقي'
      && screen.main.rows.every((row) => row.length === 8),
    { main: screen.main, sum: screen.sum });
  check('hidden incoming disappears from KPIs, footnote and unit totals',
    !screen.kpis.some((kpi) => kpi.top.includes('وارد')) && !screen.foot.includes('وارد') && !screen.units.includes('وارد'),
    { kpis: screen.kpis, foot: screen.foot, units: screen.units });
  check('hidden incoming is removed from static screen labels and footnote',
    !screen.chrome.subtitle.includes('وارد') && !screen.chrome.subtitle.includes('دخل اليوم')
      && !screen.chrome.badge.includes('وارد') && !screen.chrome.note.includes('وارد'),
    screen.chrome);
  let excel = await js(`SamDaily.excelSpec()`);
  check('hidden incoming disappears from Excel columns, rows and totals',
    excel.columns.every((column) => !/وارد|In/.test(column.header + column.key))
      && excel.rows.every((row) => !Object.keys(row).some((key) => /in$|^allIn$/.test(key)))
      && excel.totals.every((total) => !/in$|^allIn$/.test(total.key))
      && !/وارد/.test(JSON.stringify(excel)),
    { columns: excel.columns, rows: excel.rows, totals: excel.totals });
  let preview = await openPreview();
  check('print preview removes incoming headers, cells, summary and unit totals',
    preview.main.head2.join('|') === 'صادر الفترة|المتبقي|صادر الفترة|المتبقي|صادر|المتبقي'
      && preview.sum.head.join('|') === 'المخزن|صادر الفترة|المتبقي'
      && preview.units.head.join('|') === 'الوحدة|صادر الفترة|المتبقي'
      && !preview.text.includes('وارد'),
    preview);
  await closePreview();
  let pdf = await directPdfSheet();
  check('direct PDF uses the same movement columns and totals as preview',
    pdf && pdf.bodyHtml === preview.bodyHtml
      && JSON.stringify(pdf.main.head1) === JSON.stringify(preview.main.head1)
      && JSON.stringify(pdf.main.head2) === JSON.stringify(preview.main.head2)
      && pdf.options.landscape === true,
    pdf && pdf.main);

  await setCheckbox('dOutgoing', false);
  screen = await surface(mainIds);
  check('outgoing can be hidden independently while balance remains',
    screen.state.showIncoming === false && screen.state.showOutgoing === false
      && screen.main.head2.join('|') === 'المتبقي|المتبقي|المتبقي'
      && screen.main.rows.every((row) => row.length === 5)
      && sameNumbers(screen.main.rows[0].slice(-3), [600, 60, 660])
      && sameNumbers(screen.sum.rows[2], ['إجمالي كل المخازن', 1030]),
    { main: screen.main, sum: screen.sum });
  check('hiding both movements leaves only balance and item KPIs',
    screen.kpis.map((kpi) => kpi.top).join('|') === 'إجمالي المتبقي في كل المخازن|الأصناف'
      && !screen.foot.includes('وارد') && !screen.foot.includes('صادر')
      && !screen.units.includes('وارد') && !screen.units.includes('صادر'),
    { kpis: screen.kpis, foot: screen.foot, units: screen.units });
  excel = await js(`SamDaily.excelSpec()`);
  check('balance-only Excel spec has no movement columns or totals',
    excel.columns.map((column) => column.header).join('|') === 'كود الصنف|اسم الصنف|الوحدة|مخزن أ — المتبقي|مخزن ب — المتبقي|كل المخازن — المتبقي'
      && excel.totals.map((total) => total.key).join('|') === `w${whA.id}bal|w${whB.id}bal|total`
      && excel.totals.map((total) => total.value).join('|') === '900|130|1030'
      && !/وارد|صادر/.test(JSON.stringify({ columns: excel.columns, rows: excel.rows, totals: excel.totals })),
    { columns: excel.columns, rows: excel.rows, totals: excel.totals });
  preview = await openPreview();
  check('balance-only print and direct PDF keep identical visible columns',
    preview.main.head2.join('|') === 'المتبقي|المتبقي|المتبقي'
      && preview.sum.head.join('|') === 'المخزن|المتبقي'
      && preview.units.head.join('|') === 'الوحدة|المتبقي'
      && !preview.text.includes('وارد') && !preview.text.includes('صادر'),
    preview.main);
  await closePreview();
  pdf = await directPdfSheet();
  check('balance-only direct PDF matches the printed sheet HTML',
    pdf && pdf.bodyHtml === preview.bodyHtml
      && JSON.stringify(pdf.main.head2) === JSON.stringify(preview.main.head2),
    pdf && pdf.main);

  await setCheckbox('dIncoming', true);
  screen = await surface(mainIds);
  check('incoming returns without re-enabling outgoing',
    screen.state.showIncoming === true && screen.state.showOutgoing === false
      && screen.main.head2.join('|') === 'وارد الفترة|المتبقي|وارد الفترة|المتبقي|وارد|المتبقي'
      && !JSON.stringify(screen).includes('صادر الفترة'),
    screen.main.head2);
  excel = await js(`SamDaily.excelSpec()`);
  check('outgoing-only Excel keeps incoming and balance columns with correct totals',
    excel.columns.map((column) => column.header).join('|') === 'كود الصنف|اسم الصنف|الوحدة|مخزن أ — وارد الفترة|مخزن أ — المتبقي|مخزن ب — وارد الفترة|مخزن ب — المتبقي|كل المخازن — وارد|كل المخازن — المتبقي'
      && excel.totals.map((total) => total.value).join('|') === '100|900|60|130|160|1030'
      && !/صادر/.test(JSON.stringify({ columns: excel.columns, rows: excel.rows, totals: excel.totals })),
    { columns: excel.columns, rows: excel.rows, totals: excel.totals });
  preview = await openPreview();
  check('outgoing-only print removes outgoing headers, cells and totals',
    preview.main.head2.join('|') === 'وارد الفترة|المتبقي|وارد الفترة|المتبقي|وارد|المتبقي'
      && preview.sum.head.join('|') === 'المخزن|وارد الفترة|المتبقي'
      && preview.units.head.join('|') === 'الوحدة|وارد الفترة|المتبقي'
      && !preview.text.includes('صادر'),
    preview.main);
  await closePreview();
  pdf = await directPdfSheet();
  check('outgoing-only direct PDF matches preview HTML',
    pdf && pdf.bodyHtml === preview.bodyHtml,
    pdf && pdf.main);
  await setCheckbox('dOutgoing', true);

  await js(`document.getElementById('btnDailyWindow').click()`);
  await waitFor(`document.getElementById('dwTbl') && document.querySelectorAll('#dwTbl tbody tr').length === 2`, 'detached daily report');
  let detached = await surface(windowIds);
  screen = await surface(mainIds);
  check('detached report has real movement controls synchronized with main',
    detached.controls.incoming === true && detached.controls.outgoing === true
      && detached.controls.grand === screen.controls.grand,
    detached.controls);
  check('detached segmented control has the approved labels',
    detached.mode.labels.join('|') === 'تفصيل كل مخزن|إجمالي المخازن' && detached.mode.detail,
    detached.mode);
  /* innerText joins the item code and the name with or without a space
     depending on the surface's layout width — compare the words, not that
     rendering gap. */
  const loose = (value) => JSON.stringify(value).replace(/\s+/g, '');
  check('detached table, KPIs, footnote and unit totals match the main screen',
    loose(detached.main) === loose(screen.main)
      && loose(detached.sum) === loose(screen.sum)
      && loose(detached.kpis) === loose(screen.kpis)
      && loose(detached.foot) === loose(screen.foot) && loose(detached.units) === loose(screen.units),
    { detached: detached.main, screen: screen.main });
  await setCheckbox('dwIncoming', false);
  detached = await surface(windowIds);
  screen = await surface(mainIds);
  check('detached incoming toggle updates main state and both surfaces',
    detached.state.showIncoming === false && screen.controls.incoming === false
      && loose(detached.main) === loose(screen.main)
      && !detached.units.includes('وارد'),
    { detached: detached.controls, screen: screen.controls });
  check('detached subtitle removes hidden incoming wording',
    !detached.chrome.windowSubtitle.includes('وارد') && !detached.chrome.windowSubtitle.includes('دخل اليوم'),
    detached.chrome);
  await setCheckbox('dwIncoming', true);

  const aggregateClicked = await clickMode('dWarehouseMode', 'aggregate');
  screen = await surface(mainIds);
  detached = await surface(windowIds);
  check('aggregate mode maps the old itemTotalOnly state and persists a real choice',
    aggregateClicked && screen.state.warehouseMode === 'aggregate' && screen.state.itemTotalOnly === true
      && screen.mode.aggregate && detached.mode.aggregate,
    { state: screen.state, mode: screen.mode });
  check('aggregate mode renders one grand group and one row per item',
    screen.main.head1.join('|') === 'الصنف|الوحدة|إجمالي كل المخازن'
      && screen.main.head2.join('|') === 'وارد|صادر|المتبقي'
      && screen.main.rows.length === 2
      && screen.main.rows.every((row) => row.length === 5)
      && sameNumbers(screen.main.rows[0].slice(-3), [160, 0, 660])
      && sameNumbers(screen.main.rows[1].slice(-3), [0, 30, 370]),
    screen.main);
  check('aggregate mode updates the Arabic card headings',
    screen.chrome.tableTitle === 'الصنف × إجمالي المخازن'
      && screen.chrome.summaryTitle === 'إجمالي المخازن',
    screen.chrome);
  check('aggregate mode removes per-warehouse summary rows',
    screen.sum.rows.length === 1 && screen.sum.rows[0][0] === 'إجمالي كل المخازن'
      && sameNumbers(screen.sum.rows[0].slice(1), [160, 30, 1030]),
    screen.sum);
  check('aggregate mode is identical on main and detached surfaces',
    loose(detached.main) === loose(screen.main)
      && loose(detached.sum) === loose(screen.sum)
      && loose(detached.kpis) === loose(screen.kpis),
    detached.main);
  excel = await js(`SamDaily.excelSpec()`);
  check('aggregate Excel has only grand movement columns and correct totals',
    excel.columns.map((column) => column.header).join('|') === 'كود الصنف|اسم الصنف|الوحدة|كل المخازن — وارد|كل المخازن — صادر|كل المخازن — المتبقي'
      && excel.rows.every((row) => !Object.keys(row).some((key) => /^w\d/.test(key)))
      && excel.totals.map((total) => total.key).join('|') === 'allIn|allOut|total'
      && excel.totals.map((total) => total.value).join('|') === '160|30|1030'
      && excel.rows.every((row) => row.allIn === (row.code === '1001' ? 160 : 0)
        && row.allOut === (row.code === '1002' ? 30 : 0)
        && row.total === (row.code === '1001' ? 660 : 370)),
    { columns: excel.columns, rows: excel.rows, totals: excel.totals });
  preview = await openPreview();
  check('aggregate print sheet has no warehouse groups or duplicate item rows',
    preview.main.head1.join('|') === 'الصنف|الوحدة|إجمالي كل المخازن'
      && preview.main.rows.length === 2 && preview.sum.rows.length === 1
      && sameNumbers(preview.main.rows[0].slice(-3), [160, 0, 660]),
    preview.main);
  await closePreview();
  pdf = await directPdfSheet();
  check('aggregate direct PDF matches aggregate preview HTML',
    pdf && pdf.bodyHtml === preview.bodyHtml
      && JSON.stringify(pdf.main.head1) === JSON.stringify(preview.main.head1)
      && JSON.stringify(pdf.main.head2) === JSON.stringify(preview.main.head2),
    pdf && pdf.main);

  await clickMode('dwWarehouseMode', 'detail');
  screen = await surface(mainIds);
  check('detail mode restores per-warehouse groups and clears legacy aggregate state',
    screen.state.warehouseMode === 'detail' && screen.state.itemTotalOnly === false
      && screen.main.head1.length === 5 && screen.main.head2.length === 9,
    screen.main);
  await setCheckbox('dGrand', false);
  screen = await surface(mainIds);
  detached = await surface(windowIds);
  excel = await js(`SamDaily.excelSpec()`);
  preview = await openPreview();
  check('showGrand remains a real detail-mode option on every surface',
    screen.main.head1.length === 4 && screen.main.head2.length === 6
      && detached.main.head1.length === 4 && preview.main.head1.length === 4
      && excel.columns.every((column) => !/^allIn$|^allOut$|^total$/.test(column.key)),
    { screen: screen.main.head1, excel: excel.columns });
  check('hiding the grand group keeps warehouse balances and the balance KPI',
    sameNumbers(screen.main.rows[0].slice(-3), [60, 0, 60])
      && screen.kpis.some((kpi) => kpi.top === 'إجمالي المتبقي في كل المخازن' && num(kpi.val) === 1030)
      && sameNumbers(screen.sum.rows[2].slice(1), [160, 30, 1030]),
    { row: screen.main.rows[0], kpis: screen.kpis });
  await closePreview();
  await setCheckbox('dwGrand', true);
  await clickMode('dWarehouseMode', 'aggregate');
  screen = await surface(mainIds);
  check('aggregate mode always shows the grand group and disables showGrand',
    screen.main.head1.length === 3 && screen.controls.grandDisabled === true,
    { main: screen.main.head1, controls: screen.controls });

  const pickedA = await pickCombo('dWh', 'مخزن أ');
  await waitFor(`SamDaily.state.res && SamDaily.state.res.warehouses.length === 1`, 'single warehouse report');
  await closeCombo();
  screen = await surface(mainIds);
  detached = await surface(windowIds);
  excel = await js(`SamDaily.excelSpec()`);
  check('single warehouse forces detail and disables the mode segmented control',
    pickedA && screen.state.warehouseMode === 'aggregate'
      && screen.mode.detail && !screen.mode.aggregate && screen.mode.disabled
      && detached.mode.disabled && screen.mode.hint.includes('مخزن واحد'),
    { mode: screen.mode, warehouses: screen.state.warehouses });
  check('single warehouse keeps only its detail group and matching Excel columns',
    screen.main.head1.join('|') === 'الصنف|الوحدة|مخزن أ — الطرف الشرقي|إجمالي المخزن المختار'
      && excel.columns.map((column) => column.header).join('|') === `كود الصنف|اسم الصنف|الوحدة|مخزن أ — وارد الفترة|مخزن أ — صادر الفترة|مخزن أ — المتبقي|المخزن المختار — وارد|المخزن المختار — صادر|المخزن المختار — المتبقي`
      && excel.totals.map((total) => total.value).join('|') === '100|0|900|100|0|900'
      && excel.rows.every((row) => row[`w${whA.id}in`] === (row.code === '1001' ? 100 : 0)
        && row[`w${whA.id}bal`] === (row.code === '1001' ? 600 : 300)
        && !Object.keys(row).some((key) => key.startsWith(`w${whB.id}`))),
    { main: screen.main.head1, columns: excel.columns, totals: excel.totals });
  const hasSecondChoice = await js(`(() => {
    const host = document.getElementById('dWh');
    const input = host && host.querySelector('input');
    if (!input) return false;
    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    input.click();
    const pop = [...document.querySelectorAll('.combo-pop')].find((node) => node.style.display !== 'none');
    return !!pop && [...pop.querySelectorAll('.combo-opt .label')].some((node) => node.textContent.trim() === 'مخزن ب');
  })()`);
  check('warehouse choices remain available after selecting one warehouse', hasSecondChoice, hasSecondChoice);
  const pickedB = await pickCombo('dWh', 'مخزن ب');
  await waitFor(`SamDaily.state.res && SamDaily.state.res.warehouses.length === 2`, 'two selected warehouses');
  await closeCombo();
  screen = await surface(mainIds);
  check('multiple selected warehouses re-enable aggregate mode',
    pickedB && screen.state.whFilter.length === 2 && !screen.mode.disabled && screen.mode.aggregate,
    { filter: screen.state.whFilter, mode: screen.mode });
  check('multiple selected warehouses are labeled as the selected subset',
    screen.main.head1.join('|') === 'الصنف|الوحدة|إجمالي المخازن المحددة (2)'
      && screen.sum.rows.length === 1 && screen.sum.rows[0][0] === 'إجمالي المخازن المحددة (2)',
    { main: screen.main.head1, sum: screen.sum.rows });
  await pickCombo('dWh', 'الكل');
  await waitFor(`SamDaily.state.res && SamDaily.state.res.warehouses.length === 2 && SamDaily.state.whFilter.length === 0`, 'all warehouses');
  await closeCombo();

  await setCheckbox('dIncoming', false);
  await setCheckbox('dOutgoing', true);
  await clickMode('dWarehouseMode', 'aggregate');
  const saved = await storedOptions();
  check('daily options persist independent toggles and warehouse mode in localStorage',
    saved.value && saved.value.showIncoming === false && saved.value.showOutgoing === true && saved.value.warehouseMode === 'aggregate',
    saved);
  await win.reload();
  await waitFor(`window.SamDaily && document.getElementById('dailyTbl')`, 'reloaded renderer');
  await js(`document.querySelector('.nav-item[data-view="daily"]').click()`);
  await waitFor(`SamDaily.state.ran && document.querySelectorAll('#dailyTbl tbody tr').length === 2`, 'reloaded daily report');
  screen = await surface(mainIds);
  check('reload restores persisted toggles, mode and real control states',
    screen.state.showIncoming === false && screen.state.showOutgoing === true
      && screen.state.warehouseMode === 'aggregate' && screen.controls.incoming === false
      && screen.controls.outgoing === true && screen.mode.aggregate,
    { state: screen.state, controls: screen.controls, mode: screen.mode });

  await js(`SamDaily.state.itemTotalOnly = false`);
  screen = await surface(mainIds);
  check('legacy itemTotalOnly=false maps back to detail mode',
    screen.state.warehouseMode === 'detail' && screen.mode.detail && screen.main.head1.length === 5,
    screen.state);
  await js(`SamDaily.state.itemTotalOnly = true`);
  screen = await surface(mainIds);
  check('legacy itemTotalOnly=true maps to aggregate mode',
    screen.state.warehouseMode === 'aggregate' && screen.mode.aggregate && screen.main.head1.length === 3,
    screen.state);
  await js(`SamDaily.state.itemTotalOnly = false`);
  await setCheckbox('dIncoming', false);
  await setCheckbox('dOutgoing', false);

  await js(`(() => {
    const from = document.getElementById('dFrom');
    const to = document.getElementById('dTo');
    from.value = '2099-01-01';
    from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2099-01-01';
    to.dispatchEvent(new Event('change', { bubbles: true }));
    return 1;
  })()`);
  await waitFor(`SamDaily.state.res && SamDaily.state.res.from === '2099-01-01' && SamDaily.state.res.to === '2099-01-01' && document.querySelectorAll('#dailyTbl tbody tr').length === 0`, 'empty daily report');
  screen = await surface(mainIds);
  check('empty state has a clear Arabic message and no hidden movement wording',
    screen.empty.includes('لا توجد أصناف في هذا التقرير')
      && !screen.empty.includes('وارد') && !screen.empty.includes('صادر')
      && noMovementWords(screen.foot) && noMovementWords(screen.units),
    { empty: screen.empty, foot: screen.foot, units: screen.units });
  preview = await openPreview();
  check('empty print sheet keeps balance columns without fake movement cells',
    preview.main.head2.join('|') === 'المتبقي|المتبقي|المتبقي'
      && preview.main.rows.length === 0 && preview.sum.rows.length === 3
      && !preview.text.includes('وارد') && !preview.text.includes('صادر'),
    preview.main);
  await closePreview();
  await setCheckbox('dAllItems', true);
  await waitFor(`document.querySelectorAll('#dailyTbl tbody tr').length === 2`, 'show all items in empty period');
  screen = await surface(mainIds);
  check('show-all still reveals balance-only items in an empty movement period',
    screen.main.rows.length === 2 && screen.main.rows.every((row) => row.length === 5)
      && sameNumbers(screen.main.rows[0].slice(-3), [600, 60, 660]),
    screen.main.rows);

  await js(`(() => {
    document.getElementById('dFrom').value = ${JSON.stringify(today)};
    document.getElementById('dFrom').dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('dTo').value = ${JSON.stringify(today)};
    document.getElementById('dTo').dispatchEvent(new Event('change', { bubbles: true }));
    return 1;
  })()`);
  await waitFor(`SamDaily.state.res && SamDaily.state.res.from === ${JSON.stringify(today)} && document.querySelectorAll('#dailyTbl tbody tr').length === 2`, 'real artifact daily period');
  await setCheckbox('dIncoming', true);
  await setCheckbox('dOutgoing', true);
  await clickMode('dWarehouseMode', 'aggregate');
  const realPdfPath = path.join(DATA, 'daily-real.pdf');
  const realPdfText = await realDailyPdf(realPdfPath);
  check('real daily PDF contains aggregate rows and balances without warehouse duplication',
    realPdfText.includes('إجمالي') && realPdfText.includes('1001') && realPdfText.includes('1002')
      && realPdfText.includes('660') && realPdfText.includes('370')
      && !realPdfText.includes('مخزن أ') && !realPdfText.includes('مخزن ب'),
    realPdfText.slice(0, 1200));
  const dailySpec = await js('SamDaily.excelSpec()');
  const dailyXlsx = path.join(DATA, 'daily-real.xlsx');
  await writeWorkbook({ ...dailySpec, filePath: dailyXlsx });
  const dailyBook = new ExcelJS.Workbook();
  await dailyBook.xlsx.readFile(dailyXlsx);
  const dailySheet = dailyBook.worksheets[0];
  let dailyHeader = null;
  dailySheet.eachRow({ includeEmpty: false }, (row) => {
    if (!dailyHeader && row.getCell(1).value === 'كود الصنف') dailyHeader = row;
  });
  check('real daily workbook has the expected aggregate header and balances',
    !!dailyHeader && dailySheet.getRow(dailyHeader.number + 1).getCell(dailyHeader.cellCount).value === 660
      && dailySheet.getRow(dailyHeader.number + 2).getCell(dailyHeader.cellCount).value === 370,
    dailyHeader && dailyHeader.values);

  check('renderer console has no errors or warnings', errors.length === 0, errors);
  await js(`localStorage.removeItem('sam.daily.options.v1')`);
}
