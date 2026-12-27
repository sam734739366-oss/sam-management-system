/**
 * tools/_tmp-v36-a5shot.js — capture the REAL permit preview on A5 landscape
 * and report the column widths, so the «م» sliver / item-name room and the
 * compact writing can be checked on the actual paper, not guessed.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe tools/_tmp-v36-a5shot.js
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'v36');
const DATA = path.join(ROOT, '.tmp', `v36a5-${process.pid}`);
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
ipcMain.handle('win:savePdf', async () => ({ ok: false, canceled: true }));

app.whenReady().then(async () => {
  dbMod.close();
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
  fs.mkdirSync(DATA, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  dbMod.init(DATA);
  session.ensureSeed();

  const wh = dbMod.addWarehouse({ code: 'W1', name: 'مخزن رئيسي', location: '' });
  const item = dbMod.addItem({ code: 'I1', name: 'أمبولة منفوخة 20 مل — لون أزرق', base_unit: 'أمبولة', pieces_per_carton: 24 },
    [{ warehouseId: wh.id, good: 5000 }]);
  const cust = dbMod.addParty({ name: 'موزع الرياض', type: 'customer' });
  dbMod.saveDocument({
    kind: 'sale', doc_no: 'SAL-T1', party_id: cust.id, warehouse_id: wh.id,
    invoice_value: '12000', doc_date: '2026-12-28',
    lines: [
      { item_id: item.id, warehouse_id: wh.id, bucket: 'good', pieces: 120, cartons: 5, bags: 2 },
      { item_id: item.id, warehouse_id: wh.id, bucket: 'defect', pieces: 36, cartons: 1, bags: 1 }
    ]
  });

  win = new BrowserWindow({
    width: 1440, height: 900, show: false, frame: false, backgroundColor: '#eef2f8',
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
    const title = sh.querySelector('.doc-title h1');
    const tbl = sh.querySelector('table.tbl');
    const cols = tbl ? [...tbl.querySelectorAll('thead th')].map((th) => ({
      label: th.textContent.trim(), w: Math.round(th.getBoundingClientRect().width),
      fs: getComputedStyle(th).fontSize, fw: getComputedStyle(th).fontWeight
    })) : [];
    const firstTd = tbl ? tbl.querySelector('tbody td') : null;
    const r = pg.getBoundingClientRect();
    return {
      pageClass: pg.className,
      sheetClass: sh.className,
      title: title ? title.textContent.trim() : '',
      tableLayout: tbl ? getComputedStyle(tbl).tableLayout : '',
      cols,
      firstCell: firstTd ? { fs: getComputedStyle(firstTd).fontSize, fw: getComputedStyle(firstTd).fontWeight } : null,
      sigNames: [...sh.querySelectorAll('.sig .nm')].map((n) => n.textContent.trim()),
      frame: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
    };
  })()`);
  console.log(JSON.stringify(info, null, 2));

  /* screenshot just the first permit frame */
  const frame = info && info.frame;
  if (frame && frame.w > 0) {
    const img = await win.webContents.capturePage({
      x: Math.max(0, frame.x - 20), y: Math.max(0, frame.y - 60),
      width: Math.min(frame.w + 40, 1440), height: Math.min(frame.h + 120, 900)
    });
    fs.writeFileSync(path.join(OUT, 'a5-permit.png'), img.toPNG());
    console.log('shot -> .tmp/v36/a5-permit.png');
  }
  await shutdown(0);
});
