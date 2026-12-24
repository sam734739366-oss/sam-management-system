/**
 * tools/v34-shots.js — V34 layout verification captures.
 * Primary size is 1024x768 (the owner's main screen), in light and dark,
 * plus a wide-short 1920x640 pass and a 1440x900 baseline.
 * Seeds long Arabic item names, a sale with per-line notes, and an empty
 * future fiscal year (2028) so its safe-delete button appears.
 * Writes .tmp/shots34/*.png and prints measured PASS/FAIL lines.
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'shots34');
const DATA = path.join(ROOT, '.tmp', 'data34');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}

const dbMod = require(path.join(ROOT, 'src', 'main', 'db.js'));
const session = require(path.join(ROOT, 'src', 'main', 'session.js'));

async function rmRetry(target, opts = {}) {
  const { tries = 8, base = 100, label = target } = opts;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try { fs.rmSync(target, { recursive: true, force: true }); if (!fs.existsSync(target)) return true; }
    catch (e) {
      if (attempt === tries) { console.warn(`WARN: ${label} still locked (${e.code})`); return false; }
      await sleep(base * 2 ** (attempt - 1));
    }
  }
  return false;
}

let win;
let cleanedUp = false;
let saleDocId = null;
const ONLY = process.argv.includes('editor-only') ? 'editor' : '';
const mark = (t) => console.log('[v34]', t, new Date().toISOString());
async function shutdown(code = 0) {
  if (cleanedUp) return;
  cleanedUp = true;
  try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) {}
  try { dbMod.close(); } catch (e) {}
  await rmRetry(DATA, { label: 'data dir' });
  console.log(`\n==== ${pass} passed, ${fail} failed, ${errors.length} renderer errors ====`);
  app.exit((code || fail || errors.length) ? 1 : 0);
}
process.on('SIGINT', () => shutdown(130));
process.on('SIGTERM', () => shutdown(143));
process.on('unhandledRejection', (e) => { console.log('UNHANDLED: ' + (e && e.message ? e.message : e)); shutdown(1); });
app.on('will-quit', (e) => { if (!cleanedUp) { e.preventDefault(); shutdown(0); } });

process.env.SAM_DATA_DIR = DATA;
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
require(path.join(ROOT, 'src', 'main', 'ipc-db.js'))();
require(path.join(ROOT, 'src', 'main', 'ipc-auth.js'))(() => win);
require(path.join(ROOT, 'src', 'main', 'updater.js')).init(() => win);
require(path.join(ROOT, 'src', 'main', 'ipc.js'))(() => win);

async function shot(name, settle = 700) {
  await sleep(settle);
  if (!win || win.isDestroyed()) return;
  try {
    await win.webContents.capturePage();
    await win.webContents.executeJavaScript(`(() => { try { document.getAnimations().forEach(a => a.cancel()); } catch (e) {} return 1; })()`, true);
  } catch (e) { /* navigating */ }
  await sleep(50);
  const img = await win.webContents.capturePage();
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${name}.png`), img.toPNG());
  console.log('shot ->', name);
}

app.whenReady().then(async () => {
  try { dbMod.close(); } catch (e) {}
  await rmRetry(DATA);
  await rmRetry(OUT, { tries: 4 });
  fs.mkdirSync(DATA, { recursive: true });
  dbMod.init(DATA);
  session.ensureSeed();

  const main = dbMod.getMainWarehouse();
  const seed = [
    ['0001', 'مياه معدنية طبيعية قليلة الصوديوم حجم عائلي 1.5 لتر عبوة كرتون كبيرة', 'حبة', 'خام', 12, 0, 24000, 120, 40],
    ['5001', 'أمبولة بلاستيك منفوخة مخصصة للتعبئة حجم عشرين مل لون أبيض مطفي', 'حبة', 'منتج تام', 24, 20, 9400, 310, 250]
  ];
  const ids = {};
  for (const [code, name, unit, cat, ctn, bag, good, defect, held] of seed) {
    const it = dbMod.addItem({ code, name, base_unit: unit, category: cat, pieces_per_carton: ctn, pieces_per_bag: bag, min_good_alert: 1000, max_defect_alert: 300 },
      [{ warehouseId: main.id, good, defect, held }]);
    ids[code] = it.id;
  }
  for (let i = 1; i <= 50; i++) {
    dbMod.addItem({ code: `G-${String(i).padStart(2, '0')}`, name: `صنف تجريبي طويل الاسم رقم ${i} لاختبار التفاف النص داخل جدول الأصناف`,
      base_unit: 'حبة', category: 'تجريبي' }, [{ warehouseId: main.id, good: 10 }]);
  }
  const customer = dbMod.addParty({ name: 'موزع الرياض لشركة المياه والمشروبات', phone: '0555123456', type: 'customer' }).id;
  const supplier = dbMod.addParty({ name: 'شركة البركة للتوريد', phone: '0112345678', type: 'supplier' }).id;
  const money = (n) => n.toLocaleString('en-US');
  dbMod.saveDocument({ kind: 'purchase', doc_date: '2026-10-28', party_id: supplier, warehouse_id: main.id, invoice_value: money(185000), notes: 'توريد خام', lines: [
    { item_id: ids['0001'], bucket: 'good', pieces: 12000, cartons: 1000, bags: 0 }] });
  const sale = dbMod.saveDocument({ kind: 'sale', doc_date: '2026-10-29', party_id: customer, warehouse_id: main.id, invoice_value: money(246000), notes: 'توزيع على دفعتين', lines: [
    { item_id: ids['5001'], bucket: 'good', pieces: 4800, cartons: 200, bags: 240, note: 'تسليم على دفعتين يومي الاثنين والأربعاء' },
    { item_id: ids['0001'], bucket: 'good', pieces: 2400, cartons: 200, bags: 0, note: 'دفعة أولى من المستودع الرئيسي' }] });
  saleDocId = sale.id || (sale.doc && sale.doc.id) || dbMod.listDocuments({ kind: 'sale' })[0].id;
  /* an empty future year, exactly the accident the user must be able to undo */
  dbMod.fiscalYearSave({ name: '2028', startDate: '2028-01-01', endDate: '2028-12-31' });

  win = new BrowserWindow({
    width: 1024, height: 768, show: false, frame: false, backgroundColor: '#f8fafc',
    webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  win.webContents.on('console-message', (...a) => {
    const d = typeof a[0] === 'object' && a[0] && a[0].level != null ? a[0] : { level: a[1], message: a[2], source: a[4] };
    const lvl = typeof d.level === 'string' ? ({ error: 3, warning: 2, log: 0, info: 0 })[d.level] ?? d.level : d.level;
    if (lvl >= 2) { errors.push(`[console] ${d.source || ''} ${d.message}`); console.log('CONSOLE ' + lvl + ': ' + (d.message || '').slice(0, 300)); }
  });
  const js = (code) => win.webContents.executeJavaScript(code, true).catch((e) => {
    console.log('JS FAILED: ' + String(code).replace(/\s+/g, ' ').slice(0, 140) + ' :: ' + e.message);
    throw e;
  });
  const go = async (view) => { await js(`document.querySelector('.nav-item[data-view=${view}]').click()`); await sleep(900); };
  const closeTop = async () => {
    try {
      await js(`(() => {
        const m = [...document.querySelectorAll('.overlay .modal')].pop();
        if (!m) return 'none';
        const btns = [...m.querySelectorAll('.modal-foot .btn')];
        const b = btns.slice().reverse().find(x => /إلغاء|إغلاق|فهمت|رجوع/.test(x.textContent));
        (b || btns[btns.length - 1]).click();
        return 'closed';
      })()`);
      await sleep(350);
    } catch (e) { console.log('  closeTop skipped: ' + e.message); }
  };
  const measureEditor = () => js(`(() => {
    const ed = [...document.querySelectorAll('.modal.editor')].pop();
    if (!ed) return null;
    const mr = ed.getBoundingClientRect();
    const grid = ed.querySelector('.ed-grid');
    const wrap = ed.querySelector('.lines-wrap');
    const itemTh = ed.querySelector('.lines-tbl .item-h');
    const delTh = ed.querySelector('.lines-tbl .del-h');
    const firstItem = ed.querySelector('.lines-tbl .item-c .combo-input');
    return { vw: innerWidth, vh: innerHeight,
      inView: mr.left >= 0 && mr.right <= innerWidth + 1 && mr.top >= 0 && mr.bottom <= innerHeight + 1,
      modalH: Math.round(mr.height),
      gridH: grid ? Math.round(grid.getBoundingClientRect().height) : 0,
      wrapH: wrap ? Math.round(wrap.getBoundingClientRect().height) : 0,
      itemW: itemTh ? Math.round(itemTh.getBoundingClientRect().width) : 0,
      delW: delTh ? Math.round(delTh.getBoundingClientRect().width) : 0,
      itemInputVisible: !!firstItem };
  })()`);
  const measureView = () => js(`(() => {
    const name = document.querySelector('.doc-view-lines .sam-item-name');
    if (!name) return null;
    const td = name.closest('td'); const tr = name.closest('tr');
    const noteCols = [...document.querySelectorAll('.doc-view-lines thead th')].map(t => t.textContent.trim());
    return { color: getComputedStyle(name).color, rowH: tr ? Math.round(tr.getBoundingClientRect().height) : 0,
      cellW: td ? Math.round(td.getBoundingClientRect().width) : 0, text: name.textContent.trim().slice(0, 30),
      hasUnit: noteCols.includes('الوحدة'), hasNote: noteCols.includes('ملاحظة') };
  })()`);
  const measureItems = () => js(`(() => {
    const tr = document.querySelector('#itemsTbl tbody tr');
    const wrap = document.querySelector('#itemsTbl') ? document.querySelector('#itemsTbl').closest('.tbl-wrap') : null;
    if (!tr) return null;
    return { rowH: Math.round(tr.getBoundingClientRect().height),
      scrollW: wrap ? wrap.scrollWidth : 0, clientW: wrap ? wrap.clientWidth : 0 };
  })()`);

  await win.loadFile(path.join(RENDERER, 'login.html'));
  await js(`sessionStorage.setItem('sam.justLoggedIn','1')`);
  await js(`sam.auth.login('admin','admin123')`);
  await sleep(2600);

  async function editorPass(tag, strict) {
    mark(tag + ' editor: go transactions');
    await go('transactions');
    mark(tag + ' editor: opening');
    await js(`SamDocs.openEditor(null, 'sale'); 1`);
    mark(tag + ' editor: opened');
    await sleep(1000);
    mark(tag + ' editor: measuring');
    const m = await measureEditor();
    mark(tag + ' editor: measured ' + JSON.stringify(m));
    await shot(`${tag}-editor`);
    mark(tag + ' editor: shot done');
    if (strict) {
      check(`${tag}: editor modal fits the window`, !!m && m.inView, m);
      check(`${tag}: item column is wide and delete column is small`,
        !!m && m.itemW >= 180 && m.itemW <= 420 && m.delW > 0 && m.delW <= 58, m);
      check(`${tag}: top fields compact and lines table gets real height`,
        !!m && m.wrapH >= 140 && m.gridH < m.modalH * 0.45, m);
    } else {
      check(`${tag}: editor modal fits the window`, !!m && m.inView, m);
      console.log('  editor metrics:', JSON.stringify(m));
    }
    await closeTop();
  }
  async function viewPass(tag, strict) {
    await js(`SamDocs.viewDoc(${saleDocId}); 1`);
    await sleep(900);
    const m = await measureView();
    await shot(`${tag}-docview`);
    if (strict) {
      check(`${tag}: saved doc item name visible (not the old dark-on-dark ink)`,
        !!m && m.color !== 'rgb(23, 32, 47)' && m.cellW >= 160 && m.rowH <= 110, m);
      check(`${tag}: saved doc shows unit and per-line note columns`, !!m && m.hasUnit && m.hasNote, m);
    } else {
      check(`${tag}: saved doc item name visible`, !!m && m.color !== 'rgb(23, 32, 47)' && m.rowH <= 110, m);
      console.log('  view metrics:', JSON.stringify(m));
    }
    await closeTop();
  }
  async function fiscalPass(tag, strict) {
    await go('fiscal');
    await shot(`${tag}-fiscal`);
    const m = await js(`(() => ({
      hero: (document.getElementById('fiscalCurrentName') || {}).textContent,
      range: (document.getElementById('fiscalCurrentRange') || {}).textContent.trim(),
      years: document.querySelectorAll('#fiscalYearsTbl tbody tr').length,
      deleteBtn: !!document.querySelector('[data-fiscal-delete="2"], [data-fiscal-delete]'),
      oldFormGone: !document.getElementById('fiscalName')
    }))()`);
    if (strict) {
      check(`${tag}: fiscal page simple with delete for the empty future year`,
        !!m && m.years >= 2 && m.deleteBtn && m.oldFormGone, m);
    } else console.log('  fiscal metrics:', JSON.stringify(m));
    await js(`document.getElementById('btnFiscalRollover') && document.getElementById('btnFiscalRollover').click(); 1`);
    await sleep(1000);
    const w = await js(`(() => {
      const modal = [...document.querySelectorAll('.overlay .modal')].pop();
      if (!modal) return null;
      const r = modal.getBoundingClientRect();
      return { inView: r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1,
        partyZero: !!modal.querySelector('input[name="rollPartyMode"][value="zero"]'),
        previewRows: modal.querySelectorAll('.rollover-dialog tbody tr').length };
    })()`);
    await shot(`${tag}-rollover-wizard`);
    if (strict) {
      check(`${tag}: rollover wizard fits and shows preview + party choice`,
        !!w && w.inView && w.partyZero && w.previewRows > 0, w);
    } else console.log('  wizard metrics:', JSON.stringify(w));
    await closeTop();
  }
  async function itemsPass(tag, strict) {
    await go('items');
    const m = await measureItems();
    await shot(`${tag}-items`);
    if (strict) {
      check(`${tag}: items rows are readable height (no letter-by-letter)`, !!m && m.rowH <= 110, m);
    } else console.log('  items metrics:', JSON.stringify(m));
  }

  /* A — primary 1024×768 light */
  await itemsPass('a1024-light', true);
  await go('transactions');
  await shot('a1024-light-transactions');
  await editorPass('a1024-light', true);
  if (ONLY === 'editor') {
    await viewPass('a1024-light', true);
    await fiscalPass('a1024-light', true);
    mark('editor-only done');
    await shutdown(0);
    return;
  }
  await viewPass('a1024-light', true);
  await fiscalPass('a1024-light', true);

  /* B — primary 1024×768 dark */
  await js(`document.documentElement.dataset.theme = 'dark'; 1`);
  await sleep(500);
  await itemsPass('b1024-dark', true);
  await editorPass('b1024-dark', true);
  await viewPass('b1024-dark', true);
  await fiscalPass('b1024-dark', true);
  await js(`delete document.documentElement.dataset.theme; 1`);

  /* C — wide-short 1920×640 */
  win.setSize(1920, 640);
  await sleep(700);
  await editorPass('c1920x640', false);
  await viewPass('c1920x640', false);
  await fiscalPass('c1920x640', false);

  /* D — baseline 1440×900 */
  win.setSize(1440, 900);
  await sleep(700);
  await editorPass('d1440-light', false);
  await viewPass('d1440-light', false);

  if (errors.length) console.log('RENDERER ERRORS:\n' + errors.join('\n'));
  await shutdown(0);
});
