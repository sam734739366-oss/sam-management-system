'use strict';

/**
 * tools/v35-totals-check.js — V35 verification of the shared
 * وارد/صادر/متبقي totals box and the new «الإجماليات» report.
 * Uses a copy of the real company data. Screenshots in .tmp/v35/.
 *
 * Run: .\node_modules\electron\dist\electron.exe tools\v35-totals-check.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'v35');
const DATA = path.join(ROOT, '.tmp', 'v35-data');
const SRC = path.join(ROOT, '.tmp', 'v34-realcopy', 'sam.db');
const RENDERER = path.join(ROOT, 'src', 'renderer');
process.env.SAM_DATA_DIR = DATA;
const dbMod = require(path.join(ROOT, 'src', 'main', 'db.js'));
const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
let win;
require(path.join(ROOT, 'src', 'main', 'ipc-db.js'))();
require(path.join(ROOT, 'src', 'main', 'ipc-auth.js'))(() => win);
require(path.join(ROOT, 'src', 'main', 'ipc.js'))(() => win);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}

app.whenReady().then(async () => {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.copyFileSync(SRC, path.join(DATA, 'sam.db'));
  const raw = new Database(path.join(DATA, 'sam.db'), { readonly: true });
  dbMod.init(DATA);
  session.ensureSeed();
  const admin = dbMod.getUserByUsername('admin');
  dbMod.updateUser(admin.id, { username: 'admin', full_name: 'مدير النظام', role: 'admin', is_active: true,
    screens: admin.screens, perms: admin.perms }, session.makeCredentials('admin123'));

  /* ---------- backend: the ledger math ---------- */
  const all = dbMod.stockTotals({ buckets: ['good', 'defect'] });
  check('الإجماليات: كل الوحدات موجودة ولا تُخلط', Array.isArray(all.units) && all.units.length >= 4,
    all.units.map((u) => u.unit));
  const sqlIn = raw.prepare(`SELECT COALESCE(SUM(CASE WHEN piece_delta>0 THEN piece_delta ELSE 0 END),0) p
    FROM stock_moves WHERE doc_type NOT IN ('opening','reset','stocktake') AND is_customer=0`).get().p;
  const sqlOut = raw.prepare(`SELECT COALESCE(SUM(CASE WHEN piece_delta<0 THEN -piece_delta ELSE 0 END),0) p
    FROM stock_moves WHERE doc_type NOT IN ('opening','reset','stocktake') AND is_customer=0`).get().p;
  const sqlBal = raw.prepare(`SELECT COALESCE(SUM(piece_delta),0) p FROM stock_moves WHERE is_customer=0`).get().p;
  const unitIn = all.units.reduce((a, u) => a + u.inQty, 0);
  const unitOut = all.units.reduce((a, u) => a + u.outQty, 0);
  const unitBal = all.units.reduce((a, u) => a + u.balance, 0);
  check('الإجماليات: مجموع الوارد عبر الوحدات = حركات الدفتر', Math.abs(unitIn - sqlIn) < 0.01, { got: unitIn, expected: sqlIn });
  check('الإجماليات: مجموع الصادر عبر الوحدات = حركات الدفتر', Math.abs(unitOut - sqlOut) < 0.01, { got: unitOut, expected: sqlOut });
  check('الإجماليات: مجموع المتبقي = رصيد الدفتر الحالي', Math.abs(unitBal - sqlBal) < 0.01, { got: unitBal, expected: sqlBal });
  check('الإجماليات: الرصيد = الحالي في «كل الفترات»', all.units.every((u) => u.balance === u.current), null);
  const packLabels = all.packs.map((p) => p.label);
  check('الإجماليات: الوحدات التعبئة تظهر بأسمائها', packLabels.includes('كراتين') && packLabels.includes('أكياس'), packLabels);

  const saleFilters = { kind: 'sale', mode: 'summary', buckets: ['good', 'defect'] };
  const sale = dbMod.docReport(saleFilters);
  const saleSt = dbMod.reportStockTotals('sale', saleFilters);
  check('تقرير المبيعات يحمل صندوق الإجماليات', !!(saleSt && saleSt.units.length), null);
  const saleSqlIn = raw.prepare(`SELECT COALESCE(SUM(CASE WHEN piece_delta>0 THEN piece_delta ELSE 0 END),0) p
    FROM stock_moves WHERE doc_type='sale' AND is_customer=0`).get().p;
  const saleIn = (saleSt.units || []).reduce((a, u) => a + u.inQty, 0);
  const saleOut = (saleSt.units || []).reduce((a, u) => a + u.outQty, 0);
  const saleOutSql = raw.prepare(`SELECT COALESCE(SUM(CASE WHEN piece_delta<0 THEN -piece_delta ELSE 0 END),0) p
    FROM stock_moves WHERE doc_type='sale' AND is_customer=0`).get().p;
  check('صندوق المبيعات يحسب حركات البيع فقط', Math.abs(saleIn - saleSqlIn) < 0.01 && Math.abs(saleOut - saleOutSql) < 0.01,
    { in: saleIn, inExp: saleSqlIn, out: saleOut, outExp: saleOutSql });

  const period = dbMod.stockTotals({ dateFrom: '2026-01-01', dateTo: '2026-06-30', buckets: ['good', 'defect'] });
  check('الإجماليات: المتبقي نهاية الفترة يختلف عن الحالي عند فترة منتهية',
    period.units.some((u) => u.balance !== u.current),
    period.units.map((u) => ({ u: u.unit, b: u.balance, c: u.current })));

  const st = dbMod.stockTotalsReport({ buckets: ['good', 'defect'] });
  const movedCount = raw.prepare(`SELECT COUNT(DISTINCT item_id) c FROM stock_moves WHERE is_customer=0`).get().c;
  check('تقرير الإجماليات: صف لكل صنف متحرك أو له رصيد', st.rows.length >= movedCount - 5, { rows: st.rows.length, moved: movedCount });
  const sample = st.rows.find((r) => r.inQty || r.outQty);
  check('تقرير الإجماليات: افتتاحي+وارد-صادر=متبقي', sample
    ? Math.abs(sample.opening + sample.inQty - sample.outQty - sample.balance) < 0.01
    : false, sample && { opening: sample.opening, in: sample.inQty, out: sample.outQty, bal: sample.balance });
  check('فهرس التقارير يضم «الإجماليات»', dbMod.DOC_REPORT_KINDS.some((k) => k.key === 'stock_totals'), null);

  /* ---------- UI: the shared box on the reports screen ---------- */
  win = new BrowserWindow({
    width: 1280, height: 800, show: false, frame: false,
    webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => {
    await sleep(150);
    fs.writeFileSync(path.join(OUT, name + '.png'), (await win.capturePage()).toPNG());
  };

  await win.loadFile(path.join(RENDERER, 'login.html'));
  await js(`sessionStorage.setItem('sam.justLoggedIn','1'); 1`);
  await js(`sam.auth.login('admin','admin123'); 1`);
  await sleep(3500);

  await js(`document.querySelector('.nav-item[data-view="reports"]').click(); 1`);
  await sleep(1400);

  /* pick «الإجماليات» and run */
  await js(`(() => {
    const b = [...document.querySelectorAll('#drKinds .dr-kind')].find(x => x.dataset.kind === 'stock_totals');
    if (b) b.click();
    return 1;
  })()`);
  await sleep(2200);
  const ui = await js(`(() => {
    const stot = document.querySelector('#drTotals .dr-stot');
    const tbl = stot && stot.querySelector('.dr-stot-tbl');
    const heads = tbl ? [...tbl.querySelectorAll('thead th')].map(x => x.textContent.trim()) : [];
    const bodyRows = tbl ? [...tbl.querySelectorAll('tbody tr')] : [];
    const main = document.getElementById('drTbl');
    return {
      title: document.getElementById('drTitle').textContent,
      count: document.getElementById('drCount').textContent,
      box: !!stot,
      heads,
      rowCount: bodyRows.length,
      firstDataRow: bodyRows[0] ? bodyRows[0].textContent.trim() : '',
      colHeaders: main ? [...main.querySelectorAll('thead th')].map(x => x.textContent.trim()) : [],
      bodyRows: main ? main.querySelectorAll('tbody tr').length : 0
    };
  })()`);
  check('الشاشة: تقرير «الإجماليات» يعمل', ui.title === 'الإجماليات' && ui.bodyRows > 0, ui);
  check('الشاشة: مربع الوارد/الصادر/المتبقي ظاهر', ui.box && ui.heads[0] === 'الوحدة'
    && ui.heads.includes('وارد') && ui.heads.includes('صادر') && ui.heads.includes('المتبقي'), ui.heads);
  check('الشاشة: جدول الإجماليات فيه أعمدة افتتاحي/وارد/صادر/متبقي',
    ui.colHeaders.join('|').includes('افتتاحي') && ui.colHeaders.join('|').includes('المتبقي'), ui.colHeaders);
  /* the opening column is optional: unticking the box checkbox hides it */
  await js(`(() => { const c = document.querySelector('#drTotals .dr-stot-open'); if (c) { c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); } return 1; })()`);
  await sleep(600);
  const uiNoOpen = await js(`(() => {
    const t = document.querySelector('#drTotals .dr-stot-tbl');
    return t ? [...t.querySelectorAll('thead th')].map(x => x.textContent.trim()) : [];
  })()`);
  check('الشاشة: إلغاء «إظهار الافتتاحي» يخفي عمود المربع', uiNoOpen.length === 4 && !uiNoOpen.includes('افتتاحي'), uiNoOpen);
  await js(`(() => { const c = document.querySelector('#drTotals .dr-stot-open'); if (c) { c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); } return 1; })()`);
  await sleep(600);
  await shot('totals-report');

  /* a document report carries the same box */
  await js(`(() => {
    const b = [...document.querySelectorAll('#drKinds .dr-kind')].find(x => x.dataset.kind === 'warehouse_flow');
    if (b) b.click();
    return 1;
  })()`);
  await sleep(2200);
  const flowUi = await js(`(() => ({
    box: !!document.querySelector('#drTotals .dr-stot'),
    title: document.getElementById('drTitle').textContent
  }))()`);
  check('الشاشة: تقرير حركة المخازن يحمل نفس المربع', flowUi.box === true, flowUi);
  await shot('flow-report');

  /* the daily report carries it too */
  await js(`document.querySelector('.nav-item[data-view="daily"]').click(); 1`);
  await sleep(1600);
  const dailyUi = await js(`(() => {
    const t = document.querySelector('#dUnitTotals .dr-stot-tbl');
    return {
      box: !!document.querySelector('#dUnitTotals .dr-stot'),
      heads: t ? [...t.querySelectorAll('thead th')].map(x => x.textContent.trim()) : []
    };
  })()`);
  check('الشاشة: التقرير اليومي يحمل نفس المربع', dailyUi.box === true, dailyUi);
  await shot('daily-report');

  console.log(`\n${pass} passed, ${fail} failed`);
  app.exit(fail ? 1 : 0);
});
