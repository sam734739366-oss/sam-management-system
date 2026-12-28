/**
 * tools/_tmp-v37-6rows.js — a 6-line exit permit must stay compact on ONE
 * half-A4 portrait sheet: no promotion, no clipping, signatures + footer
 * visible, and the «م» column a sliver. Produces a real PDF + a screenshot.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe tools/_tmp-v37-6rows.js
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'v37');
const DATA = path.join(ROOT, '.tmp', `v376r-${process.pid}`);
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

/* real PDF through the same printToPDF path the app's «حفظ PDF» uses */
ipcMain.removeHandler('win:savePdf');
ipcMain.handle('win:savePdf', async () => {
  const file = path.join(OUT, 'permit-6rows.pdf');
  fs.mkdirSync(OUT, { recursive: true });
  const data = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, marginType: 'none' });
  fs.writeFileSync(file, data);
  return { ok: true, path: file };
});

function pdfBoxes(buf) {
  const texts = [buf.toString('latin1')];
  const marker = Buffer.from('stream');
  let i = 0;
  while ((i = buf.indexOf(marker, i)) !== -1) {
    const s = buf.indexOf('\n', i) + 1;
    const e = buf.indexOf('endstream', s);
    if (s > 0 && e > s) {
      try { texts.push(zlib.inflateSync(buf.slice(s, e)).toString('latin1')); } catch (err) {}
    }
    i = e > 0 ? e + 9 : buf.length;
  }
  const re = /MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/g;
  const boxes = [];
  texts.forEach((t) => { let m; while ((m = re.exec(t))) boxes.push({ w: +(+m[3] - +m[1]).toFixed(2), h: +(+m[4] - +m[2]).toFixed(2) }); });
  return boxes;
}

app.whenReady().then(async () => {
  dbMod.close();
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
  fs.mkdirSync(DATA, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  dbMod.init(DATA);
  session.ensureSeed();

  const wh = dbMod.addWarehouse({ code: 'W1', name: 'مخزن رئيسي', location: '' });
  const names = ['أمبولة منفوخة 20 مل', 'فيال زجاجي 5 مل', 'سرنجة 10 مل', 'قفاز لاتكس', 'شاش استخلاص', 'أنبوب اختبار'];
  const items = names.map((nm, i) => dbMod.addItem(
    { code: 'I' + (i + 1), name: nm + ' — درجة طبية', base_unit: 'قطعة', pieces_per_carton: 24 },
    [{ warehouseId: wh.id, good: 5000 }]));
  const cust = dbMod.addParty({ name: 'مستشفى النور', type: 'customer' });
  dbMod.saveDocument({
    kind: 'sale', doc_no: 'SAL-6', party_id: cust.id, warehouse_id: wh.id,
    invoice_value: '25000', doc_date: '2026-12-28',
    lines: items.map((it, i) => ({ item_id: it.id, warehouse_id: wh.id, bucket: 'good', pieces: 60 + i * 10, cartons: 2 + i, bags: 0 }))
  });

  win = new BrowserWindow({
    width: 1440, height: 1400, show: false, frame: false, backgroundColor: '#eef2f8',
    webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  const js = async (code) => { try { return await win.webContents.executeJavaScript(code, true); } catch (e) { console.log('JS ERROR: ' + e.message); return null; } };

  await win.loadFile(path.join(RENDERER, 'login.html'));
  await js(`sam.auth.login('admin','admin123')`);
  await sleep(2600);
  await js(`(async () => { await SamDocs.load(); const d=(await SamDB.call('listDocuments',{kind:'sale'}))[0]; await SamDocs.printPermits(d.id); return 1; })()`);
  await sleep(2500);

  const info = await js(`(() => {
    const pg = document.querySelector('.print-page');
    const sh = pg && pg.querySelector('.sheet');
    if (!sh) return { error: 'no sheet' };
    const PXMM = 96 / 25.4;
    const tbl = sh.querySelector('table.tbl');
    const noTh = tbl ? tbl.querySelector('.col-no') : null;
    const foot = sh.querySelector('.doc-foot');
    const sig = sh.querySelector('.sig-band');
    const body = sh.querySelector('.doc-body');
    return {
      pageClass: pg.className,
      sheetClass: sh.className,
      tight: sh.classList.contains('tight'),
      sheetH_mm: +(sh.offsetHeight / PXMM).toFixed(1),
      scrollH_mm: +(sh.scrollHeight / PXMM).toFixed(1),
      clipped: sh.scrollHeight > sh.clientHeight + 2,
      rows: tbl ? tbl.querySelectorAll('tbody tr').length : 0,
      colNo_mm: noTh ? +(noTh.getBoundingClientRect().width / PXMM).toFixed(1) : null,
      footGap_mm: foot ? +((sh.getBoundingClientRect().bottom - foot.getBoundingClientRect().bottom) / PXMM).toFixed(1) : null,
      sigGap_mm: (sig && body) ? +((sig.getBoundingClientRect().top - body.getBoundingClientRect().bottom) / PXMM).toFixed(1) : null,
      pages: document.querySelectorAll('.print-page').length,
      warn: (document.querySelector('.pv-cap .over') || {}).textContent || '',
      blocks: [...sh.children].map((el) => {
        const key = String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || el.tagName).split(' ')[0];
        return key + '=' + +(el.offsetHeight / PXMM).toFixed(1);
      }).join(' ')
    };
  })()`);
  console.log('MEASURE ' + JSON.stringify(info));

  /* real PDF */
  await js(`(() => { const b=[...document.querySelectorAll('.pv-bar .btn')].find(x=>x.textContent.indexOf('PDF')>=0); if(b) b.click(); return 1; })()`);
  await sleep(2500);
  const pdf = path.join(OUT, 'permit-6rows.pdf');
  if (fs.existsSync(pdf)) {
    const boxes = pdfBoxes(fs.readFileSync(pdf));
    console.log('PDF boxes ' + JSON.stringify(boxes));
  } else console.log('PDF MISSING');

  /* screenshot the sheet */
  const sheetRect = await js(`(() => {
    const sh = document.querySelector('.print-page .sheet');
    if (!sh) return null;
    sh.scrollIntoView({ block: 'center', inline: 'center' });
    const r = sh.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  })()`);
  await sleep(300);
  if (sheetRect && sheetRect.w > 0) {
    const img = await win.webContents.capturePage({
      x: Math.max(0, Math.round(sheetRect.x) - 12), y: Math.max(0, Math.round(sheetRect.y) - 12),
      width: Math.min(Math.round(sheetRect.w) + 24, 1440), height: Math.min(Math.round(sheetRect.h) + 24, 1400)
    });
    fs.writeFileSync(path.join(OUT, 'permit-6rows.png'), img.toPNG());
    console.log('shot -> .tmp/v37/permit-6rows.png ' + img.getSize().width + 'x' + img.getSize().height);
  }
  await shutdown(0);
});
