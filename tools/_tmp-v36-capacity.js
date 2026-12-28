/**
 * tools/_tmp-v36-capacity.js — measure how many item lines fit on ONE
 * A5-landscape permit sheet, and how a longer permit paginates.
 * Run: env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe tools/_tmp-v36-capacity.js
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v36cap-${process.pid}`);
const RENDERER = path.join(ROOT, 'src', 'renderer');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dbMod = require(path.join(ROOT, 'src', 'main', 'db.js'));
const session = require(path.join(ROOT, 'src', 'main', 'session.js'));

let win;
let cleanedUp = false;
async function shutdown(code = 0) {
  if (cleanedUp) return;
  cleanedUp = true;
  try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) {}
  try { dbMod.close(); } catch (e) {}
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
  app.exit(code);
}
process.on('unhandledRejection', (e) => console.log('UNHANDLED: ' + (e && e.message ? e.message : e)));
app.on('will-quit', (e) => { if (!cleanedUp) { e.preventDefault(); shutdown(0); } });

process.env.SAM_DATA_DIR = DATA;
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
require(path.join(ROOT, 'src', 'main', 'ipc-db.js'))();
require(path.join(ROOT, 'src', 'main', 'ipc-auth.js'))(() => win);
require(path.join(ROOT, 'src', 'main', 'ipc.js'))(() => win);
['update:state', 'update:feed', 'update:check', 'update:backup'].forEach((ch) => {
  try { ipcMain.handle(ch, () => ({ ok: true, data: ch === 'update:feed' ? [] : { state: 'idle' } })); }
  catch (e) {}
});
ipcMain.removeHandler('win:savePdf');
ipcMain.handle('win:savePdf', async () => {
  const file = path.join(ROOT, '.tmp', 'v36', 'capacity-big.pdf');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const data = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, marginType: 'none' });
  fs.writeFileSync(file, data);
  return { ok: true, path: file };
});
const zlib = require('zlib');
function pdfPages(buf) {
  const texts = [buf.toString('latin1')];
  const marker = Buffer.from('stream');
  let i = 0;
  while ((i = buf.indexOf(marker, i)) !== -1) {
    const start = buf.indexOf('\n', i) + 1;
    const end = buf.indexOf('endstream', start);
    if (start > 0 && end > start) {
      try { texts.push(zlib.inflateSync(buf.slice(start, end)).toString('latin1')); } catch (e) {}
    }
    i = end > 0 ? end + 9 : buf.length;
  }
  const re = /\/Type\s*\/Page\b/g;
  let n = 0;
  texts.forEach((t) => { let m; while ((m = re.exec(t))) n++; });
  return n;
}

app.whenReady().then(async () => {
  dbMod.close();
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
  fs.mkdirSync(DATA, { recursive: true });
  dbMod.init(DATA);
  session.ensureSeed();

  const wh = dbMod.addWarehouse({ code: 'W1', name: 'مخزن رئيسي', location: '' });
  const items = [];
  for (let i = 1; i <= 40; i++) {
    items.push(dbMod.addItem({ code: 'I' + i, name: 'صنف تجريبي رقم ' + i + ' — اسم طويل نوعا ما', base_unit: 'قطعة', pieces_per_carton: 24 },
      [{ warehouseId: wh.id, good: 1000 }]));
  }
  const cust = dbMod.addParty({ name: 'موزع', type: 'customer' });
  const lines = items.map((it, i) => ({ item_id: it.id, warehouse_id: wh.id, bucket: 'good', pieces: 10 + i, cartons: 1, bags: 0 }));
  const N = Number(process.env.CAP_N || 40);
  const doc = dbMod.saveDocument({
    kind: 'sale', doc_no: 'SAL-BIG', party_id: cust.id, warehouse_id: wh.id,
    invoice_value: '999', doc_date: '2026-12-28', lines: lines.slice(0, N)
  });

  win = new BrowserWindow({
    width: 1440, height: 900, show: false, frame: false, backgroundColor: '#eef2f8',
    webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  const js = async (code) => { try { return await win.webContents.executeJavaScript(code, true); } catch (e) { console.log('JS ERROR: ' + e.message); return null; } };

  await win.loadFile(path.join(RENDERER, 'login.html'));
  await js(`sam.auth.login('admin','admin123')`);
  await sleep(2600);
  await js(`(async () => { await SamDocs.load(); await SamDocs.printPermits(${doc.id}); return 1; })()`);
  await sleep(2500);

  /* measure in REAL mm: the sheet is 210mm wide on screen at some zoom —
     use offsetWidth (unscaled layout px) and the CSS px→mm factor 3.7795 */
  const info = await js(`(() => {
    const pg = document.querySelector('.print-page');
    const sh = pg && pg.querySelector('.sheet');
    if (!sh) return { error: 'no sheet' };
    const tbl = sh.querySelector('table.tbl');
    const rows = tbl ? tbl.querySelectorAll('tbody tr') : [];
    const rowH = rows.length ? rows[0].getBoundingClientRect().height / (pg.getBoundingClientRect().width / pg.offsetWidth) : 0;
    const PXMM = 96 / 25.4;
    const sheetH = sh.offsetHeight / PXMM;
    const sheetW = sh.offsetWidth / PXMM;
    /* height consumed by everything that is NOT the table body */
    const nonTable = (sh.offsetHeight - (tbl ? tbl.offsetHeight : 0)) / PXMM;
    const tblH = tbl ? tbl.offsetHeight / PXMM : 0;
    const bodyRows = rows.length;
    const usableMm = 147 - 10; /* A5 landscape 148mm minus sheet padding 2×5mm? measure instead */
    /* per-block heights so we know where the A5 sheet loses its space */
    const kids = {};
    [...sh.children].forEach((el) => {
      const key = el.className && el.className.baseVal !== undefined ? el.className.baseVal : String(el.className || el.tagName).split(' ')[0];
      kids[key] = +(el.offsetHeight / PXMM).toFixed(1);
    });
    /* footer pinning check: distance from doc-foot bottom to sheet bottom */
    const foot = sh.querySelector('.doc-foot');
    const sig = sh.querySelector('.sig-band');
    const body = sh.querySelector('.doc-body');
    const unscale = (dy) => dy / (pg.getBoundingClientRect().width / pg.offsetWidth) / PXMM;
    const footGapMm = foot ? +unscale(sh.getBoundingClientRect().bottom - foot.getBoundingClientRect().bottom).toFixed(1) : null;
    const sigGapMm = (sig && body) ? +unscale(sig.getBoundingClientRect().top - body.getBoundingClientRect().bottom).toFixed(1) : null;
    return {
      pageClass: pg.className,
      rows: bodyRows,
      footGapMm,
      sigGapMm,
      sheetMm: { w: +sheetW.toFixed(1), h: +sheetH.toFixed(1) },
      kidsMm: kids,
      nonTableMm: +nonTable.toFixed(1),
      tableMm: +tblH.toFixed(1),
      rowMm: +(rowH / PXMM).toFixed(2),
      pagesEstimate: Math.ceil(sheetH / 147)
    };
  })()`);
  console.log(JSON.stringify(info, null, 2));

  /* export the real PDF and count its pages */
  await js(`(() => { const b=[...document.querySelectorAll('.pv-bar .btn')].find(x=>x.textContent.indexOf('حفظ PDF')>=0); if(b) b.click(); return 1; })()`);
  await sleep(3000);
  const pdf = path.join(ROOT, '.tmp', 'v36', 'capacity-big.pdf');
  if (fs.existsSync(pdf)) {
    console.log('PDF pages: ' + pdfPages(fs.readFileSync(pdf)) + ' — ' + pdf);
  } else {
    console.log('PDF not written');
  }
  await shutdown(0);
});
