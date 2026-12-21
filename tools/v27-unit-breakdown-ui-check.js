/**
 * tools/v27-unit-breakdown-ui-check.js — V13 «تفصيل الكميات بالوحدات».
 *
 * Runs the real renderer on an isolated database and checks:
 *  · the default totals are ONE number per unit — no sound/damaged or in/out
 *    breakdown unless the customer asks for it;
 *  · choosing «الإجمالي مع التفصيل» shows the breakdown in the totals cards,
 *    on the print preview and in the Excel metadata;
 *  · the per-row breakdown column is gone from the grid.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE npx electron tools/v27-unit-breakdown-ui-check.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v27-unit-breakdown-${process.pid}`);
const RENDERER = path.join(ROOT, 'src', 'renderer');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.env.SAM_DATA_DIR = DATA;

let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}
process.on('unhandledRejection', (error) => {
  console.log('UNHANDLED: ' + (error && error.stack ? error.stack : error));
  console.log('\n==== ' + pass + ' passed, ' + (fail + 1) + ' failed ====');
  app.exit(1);
});

app.whenReady().then(async () => {
  let win, db;
  let cleaned = false;
  const errors = [];
  async function shutdown(code = 0) {
    if (cleaned) return;
    cleaned = true;
    try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) {}
    try { if (db) db.close(); } catch (e) {}
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
    console.log('\n==== ' + pass + ' passed, ' + fail + ' failed ====');
    app.exit(code);
  }

  try {
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    fs.mkdirSync(DATA, { recursive: true });
    db = require(path.join(ROOT, 'src', 'main', 'db.js'));
    const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
    db.init(DATA);
    session.ensureSeed();

    db.addWarehouse({ code: 'W1', name: 'الرئيسي', location: '' });
    db.addWarehouse({ code: 'W2', name: 'الفرعي', location: '' });
    const W1 = db.getMainWarehouse().id;
    const W2 = db.listWarehouses().find((w) => w.code === 'W2').id;
    const A = db.addItem({ code: 'A-1', name: 'أمبول خام', base_unit: 'أمبول', category: 'خام' }, [{ warehouseId: W1, good: 5000 }]);
    const B = db.addItem({ code: 'B-1', name: 'علبة تامة', base_unit: 'علبة', category: 'منتج تام' },
      [{ warehouseId: W1, good: 1000 }, { warehouseId: W2, good: 200 }]);
    const customer = db.addParty({ name: 'عميل الرياض', phone: '0555', type: 'customer' });
    const supplier = db.addParty({ name: 'مورد جدة', phone: '0444', type: 'supplier' });
    const line = (item, pieces, extra = {}) => ({ item_id: item.id, warehouse_id: W1, bucket: 'good', pieces, cartons: 0, bags: 0, ...extra });
    const doc = (kind, ext, date, value, lines, party_id = null) => db.saveDocument({
      kind, external_no: ext, doc_date: date, invoice_value: value, party_id, warehouse_id: W1, lines
    });
    doc('purchase', 'P-1', '2026-01-01', '1,000', [line(A, 100)], supplier.id);
    doc('sale', 'S-1', '2026-01-05', '5,000', [line(A, 50), line(B, 10)], customer.id);
    doc('sale_return', 'SR-1', '2026-01-10', '500', [line(B, 2)], customer.id);
    doc('purchase_return', 'PR-1', '2026-01-15', '100', [line(A, 10)], supplier.id);
    doc('prod_receipt', 'RC-1', '2026-01-20', '', [line(B, 100)]);
    doc('prod_issue', 'IS-1', '2026-01-25', '', [line(A, 200)]);
    db.saveDocument({ kind: 'sale', external_no: 'S-3', doc_date: '2026-01-26', invoice_value: '800',
      party_id: customer.id, warehouse_id: W1, lines: [line(B, 5, { warehouse_id: W2 })] });

    require(path.join(ROOT, 'src', 'main', 'ipc-db'))();
    require(path.join(ROOT, 'src', 'main', 'ipc-auth'))(() => win);
    require(path.join(ROOT, 'src', 'main', 'ipc'))();
    win = new BrowserWindow({ width: 1440, height: 900, show: false,
      webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
    win.webContents.on('console-message', (...args) => {
      const d = typeof args[0] === 'object' && args[0] ? args[0] : { level: args[1], message: args[2] };
      const level = typeof d.level === 'string' ? ({ error: 3, warning: 2 })[d.level] ?? 0 : d.level;
      if (level >= 2) errors.push(String(d.message || ''));
    });
    const js = (code) => win.webContents.executeJavaScript(code, true);
    await win.loadFile(path.join(RENDERER, 'login.html'));
    await sleep(800);
    await js(`sam.auth.login('admin','admin123')`);
    await sleep(1600);
    await js(`localStorage.removeItem('sam.docreports.v1')`);
    await js(`document.querySelector('.nav-item[data-view=reports]').click()`);
    await sleep(1000);

    const openKind = async (kind) => {
      await js(`[...document.querySelectorAll('#drKinds .dr-kind')].find(b => b.dataset.kind === ${JSON.stringify(kind)}).click()`);
      await sleep(900);
    };
    const readTotals = () => js(`(() => {
      const s = SamDocReports.state;
      const sel = document.getElementById('drUnitDetail');
      return {
        kind: s.kind, unitDetail: s.unitDetail,
        selectValue: sel ? sel.value : null,
        selectVisible: sel ? !!(sel.offsetParent) : false,
        text: document.getElementById('drTotals').textContent.replace(/\\s+/g, ' ').trim(),
        smalls: document.querySelectorAll('#drTotals small').length,
        tblHeads: [...document.querySelectorAll('#drTotalsTbl thead th')].map(x => x.textContent.trim()),
        tblRows: [...document.querySelectorAll('#drTotalsTbl tbody tr')].map(tr => [...tr.children].map(td => td.textContent.trim())),
        heads: [...document.querySelectorAll('#drTbl thead th')].map(x => x.textContent.trim())
      };
    })()`);
    const setUnitDetail = (value) => js(`(() => {
      const sel = document.getElementById('drUnitDetail');
      if (!sel) return false;
      sel.value = ${JSON.stringify(value)};
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);

    const expectSplit = {
      category: ['وارد', 'صادر'],
      item_report: ['افتتاحي', 'وارد', 'صادر'],
      total_stock: ['سليم', 'تالف'],
      warehouse_flow: ['وارد', 'صادر'],
      sale: ['سليم', 'تالف']
    };
    for (const kind of Object.keys(expectSplit)) {
      await openKind(kind);
      let view = await readTotals();
      check(`${kind}: default totals are one number per unit and the choice is visible`,
        view.kind === kind && view.unitDetail === 'total' && view.selectValue === 'total'
          && view.selectVisible && view.smalls === 0,
        { unitDetail: view.unitDetail, selectValue: view.selectValue, visible: view.selectVisible, smalls: view.smalls, text: view.text });
      check(`${kind}: no breakdown words by default and the on-screen totals table has one number per unit`,
        !expectSplit[kind].some((word) => view.text.includes(`${word} `) || view.text.includes(`${word}:`))
          && view.tblRows.length > 0 && !expectSplit[kind].some((word) => view.tblHeads.some((h) => h.includes(word))),
        { text: view.text, tblHeads: view.tblHeads, tblRows: view.tblRows });

      const clicked = await setUnitDetail('split');
      await sleep(900);
      view = await readTotals();
      check(`${kind}: choosing «مع التفصيل» shows the breakdown in the totals`,
        clicked && view.unitDetail === 'split' && view.smalls > 0
          && expectSplit[kind].every((word) => view.text.includes(word)),
        { unitDetail: view.unitDetail, smalls: view.smalls, text: view.text });
      check(`${kind}: the on-screen totals TABLE carries the breakdown columns`,
        view.tblHeads.length >= 3 && expectSplit[kind].some((word) => view.tblHeads.some((h) => h.includes(word)))
          && view.tblRows.length > 0,
        { tblHeads: view.tblHeads, tblRows: view.tblRows });

      const preview = await js(`(async () => {
        await SamDocReports.print();
        const pv = [...document.querySelectorAll('.pv')].pop();
        const text = pv ? pv.innerText.replace(/\\s+/g, ' ').trim() : '';
        const btn = pv && [...pv.querySelectorAll('.pv-bar button')].find(n => n.textContent.includes('إغلاق'));
        return { text, closeOk: !!btn, bodyHtml: pv ? pv.innerHTML : '' };
      })()`);
      await sleep(300);
      check(`${kind}: print preview carries the same breakdown`,
        !!preview.text && expectSplit[kind].every((word) => preview.text.includes(word)),
        { text: preview.text.slice(0, 180) });
      await js(`(() => { const pv = [...document.querySelectorAll('.pv')].pop(); const btn = pv && [...pv.querySelectorAll('.pv-bar button')].find(n => n.textContent.includes('إغلاق')); if (btn) btn.click(); return 1; })()`);
      await sleep(300);

      const excel = await js(`SamDocReports.excelSpec()`);
      check(`${kind}: Excel metadata carries the same breakdown`,
        !!excel && excel.meta.some((row) => expectSplit[kind].some((word) => String(row[0]).includes(word))),
        excel && excel.meta);
      check(`${kind}: rows carry no per-row breakdown column`,
        !view.heads.some((h) => h.includes('تفصيل')) && !(excel && excel.columns.some((c) => /unitBreakdown/.test(c.key))),
        view.heads);

      await setUnitDetail('total');
      await sleep(700);
      view = await readTotals();
      check(`${kind}: switching back hides the breakdown again`,
        view.unitDetail === 'total' && view.smalls === 0, { unitDetail: view.unitDetail, smalls: view.smalls });
    }

    check('renderer console has no errors or warnings', errors.length === 0, errors);
    await shutdown(fail ? 1 : 0);
  } catch (error) {
    console.log('UNHANDLED: ' + (error && error.stack ? error.stack : error));
    await shutdown(1);
  }
});
