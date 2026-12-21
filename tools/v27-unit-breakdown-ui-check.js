/**
 * tools/v27-unit-breakdown-ui-check.js — V14 «تفصيل الكميات بالوحدات».
 *
 * Runs the real renderer on an isolated database and checks:
 *  · the quantity cells of the main tables are written in the item's own
 *    packs («50 كيس + 40 علبة») instead of raw pieces numbers;
 *  · there is NO separate breakdown column in the grid;
 *  · total_stock offers «الإجمالي فقط» (total column only) and
 *    «تفصيل سليم وتالف» (good/defect columns written in packs too);
 *  · item_report offers «الإجمالي فقط» (balance column only) and
 *    «تفصيل وارد وصادر» (in/out columns written in packs too);
 *  · the same text is on screen, in the print preview and in the Excel rows;
 *  · other reports (category, flow, statements) keep their numeric unit rows
 *    and hide the option.
 *
 * Run: npx electron tools/v27-unit-breakdown-ui-check.js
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
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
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
    db.addItem({ code: 'A-1', name: 'أمبول خام', base_unit: 'أمبول', category: 'خام', pieces_per_bag: 20 },
      [{ warehouseId: W1, good: 5000 }]);
    db.addItem({ code: 'B-1', name: 'علبة تامة', base_unit: 'علبة', category: 'منتج تام',
      pieces_per_carton: 24, pieces_per_bag: 12 },
      [{ warehouseId: W1, good: 1000 }, { warehouseId: W2, good: 200 }]);
    const items = db.listItems('');
    const A = items.find((i) => i.code === 'A-1');
    const B = items.find((i) => i.code === 'B-1');
    const customer = db.addParty({ name: 'عميل الرياض', phone: '0555', type: 'customer' });
    const supplier = db.addParty({ name: 'مورد جدة', phone: '0444', type: 'supplier' });
    const line = (item, pieces, extra = {}) => ({ item_id: item.id, warehouse_id: W1, bucket: 'good', pieces, cartons: 0, bags: 0, ...extra });
    const doc = (kind, ext, date, value, lines, party_id = null) => db.saveDocument({
      kind, external_no: ext, doc_date: date, invoice_value: value, party_id, warehouse_id: W1, lines
    });
    doc('purchase', 'P-1', '2026-01-01', '1,000', [line(A, 100)], supplier.id);
    doc('sale', 'S-1', '2026-01-05', '5,000', [line(A, 50), line(B, 10), line(A, 15, { bucket: 'defect' })], customer.id);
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
    const setUnitDetail = async (value) => {
      const ok = await js(`(() => {
        const sel = document.getElementById('drUnitDetail');
        if (!sel) return false;
        sel.value = ${JSON.stringify(value)};
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      await sleep(800);
      return ok;
    };
    const readTable = () => js(`(() => {
      const s = SamDocReports.state;
      const sel = document.getElementById('drUnitDetail');
      const heads = [...document.querySelectorAll('#drTbl thead th')].map(x => x.textContent.trim());
      const rows = [...document.querySelectorAll('#drTbl tbody tr')].slice(0, 12).map(tr => [...tr.children].map(td => td.textContent.replace(/\\s+/g, ' ').trim()));
      const cols = {};
      heads.forEach((h, ci) => { cols[h] = rows.map(r => r[ci]); });
      return {
        kind: s.kind, mode: s.mode, unitDetail: s.unitDetail,
        selectValue: sel ? sel.value : null, selectVisible: sel ? !!(sel.offsetParent) : false,
        selectOptions: sel ? [...sel.options].map(o => o.value) : [],
        totalsText: document.getElementById('drTotals').textContent.replace(/\\s+/g, ' ').trim(),
        smalls: document.querySelectorAll('#drTotals small').length,
        breakdownHeads: heads.filter(h => h.includes('تفصيل')),
        heads, rows, cols
      };
    })()`);
    const cell = (v, key, i) => { const arr = v.cols[key]; return arr ? arr[i] : null; };
    /* «50 كيس + 40 علبة» / «50 كرتون» / «242 كيس» — numbers followed by unit words */
    const isUnitText = (t) => typeof t === 'string' && /(^|\+ )-?[\d,]+ (كيس|كرتون|علبة|أمبول)( \+ |$)/.test(t);
    const isPlainNumber = (t) => typeof t === 'string' && /^[+-]?[\d,]+(\.\d+)?$/.test(t);

    /* ============ 1) متبقي المخزون الكلي */
    await openKind('total_stock');
    let v = await readTable();
    check('total_stock: option visible with الإجمالي فقط + تفصيل سليم وتالف only',
      v.selectVisible && v.selectValue === 'total' && v.selectOptions.join(',') === 'total,goods',
      { visible: v.selectVisible, value: v.selectValue, opts: v.selectOptions });
    check('total_stock: الإجمالي cells are written in packs, not raw numbers',
      v.rows.length > 0 && v.rows.every((_, i) => isUnitText(cell(v, 'الإجمالي', i))),
      { col: 'الإجمالي', cells: v.cols['الإجمالي'], heads: v.heads });
    check('total_stock: default keeps سليم/تالف numeric and no separate breakdown column',
      v.rows.every((_, i) => isPlainNumber(cell(v, 'سليم', i)) && isPlainNumber(cell(v, 'تالف', i)))
        && v.breakdownHeads.length === 0 && v.smalls === 0,
      { good: v.cols['سليم'], defect: v.cols['تالف'], smalls: v.smalls });

    await setUnitDetail('goods');
    v = await readTable();
    check('total_stock/goods: سليم and تالف columns are written in packs too',
      v.unitDetail === 'goods' && v.rows.length > 0
        && v.rows.every((_, i) => isUnitText(cell(v, 'الإجمالي', i)) && isUnitText(cell(v, 'سليم', i)))
        && v.rows.every((_, i) => cell(v, 'تالف', i) === '0' || isUnitText(cell(v, 'تالف', i)))
        && v.rows.some((_, i) => isUnitText(cell(v, 'تالف', i))),
      { good: v.cols['سليم'], defect: v.cols['تالف'] });
    check('total_stock/goods: totals cards carry سليم/تالف breakdown, still no separate column',
      v.smalls > 0 && v.totalsText.includes('سليم') && v.totalsText.includes('تالف') && v.breakdownHeads.length === 0,
      { smalls: v.smalls, text: v.totalsText.slice(0, 140) });

    let preview = await js(`(async () => {
      await SamDocReports.print();
      const pv = [...document.querySelectorAll('.pv')].pop();
      const text = pv ? pv.innerText.replace(/\\s+/g, ' ').trim() : '';
      const tbl = pv ? pv.querySelector('table.tbl') : null;
      const body = tbl ? [...tbl.querySelectorAll('tbody tr')].slice(0, 4).map(tr => [...tr.children].map(td => td.textContent.replace(/\\s+/g, ' ').trim())) : [];
      const heads = tbl ? [...tbl.querySelectorAll('thead th')].map(x => x.textContent.trim()) : [];
      return { text, body, heads };
    })()`);
    await sleep(300);
    check('total_stock/goods: print preview carries the same pack text inside the main table',
      preview.body.length > 0 && (() => {
        const gi = preview.heads.indexOf('سليم'); const di = preview.heads.indexOf('تالف'); const ti = preview.heads.indexOf('الإجمالي');
        const okDef = (t) => t === '0' || isUnitText(t);
        return preview.body.every((r) => isUnitText(r[ti]) && isUnitText(r[gi]) && okDef(r[di]))
          && preview.body.some((r) => isUnitText(r[di]));
      })(),
      { heads: preview.heads, body: preview.body.slice(0, 2) });
    await js(`(() => { const pv = [...document.querySelectorAll('.pv')].pop(); const btn = pv && [...pv.querySelectorAll('.pv-bar button')].find(n => n.textContent.includes('إغلاق')); if (btn) btn.click(); return 1; })()`);
    await sleep(300);

    let excel = await js(`SamDocReports.excelSpec()`);
    const excelCol = (spec, key) => spec.columns.find((c) => c.key === key);
    check('total_stock/goods: Excel rows carry pack text in الإجمالي/سليم/تالف as text columns',
      !!excel && excel.rows.length > 0
        && excel.rows.every((r) => isUnitText(r.total) && isUnitText(r.good))
        && excelCol(excel, 'total').num === false && excelCol(excel, 'good').num === false && excelCol(excel, 'defect').num === false,
      excel && { cols: excel.columns.filter((c) => ['total', 'good', 'defect'].includes(c.key)), sample: excel.rows.slice(0, 2) });

    await setUnitDetail('total');
    v = await readTable();
    check('total_stock: switching back to الإجمالي فقط keeps pack text in الإجمالي and restores numeric سليم/تالف',
      v.unitDetail === 'total' && v.rows.every((_, i) => isUnitText(cell(v, 'الإجمالي', i)) && isPlainNumber(cell(v, 'سليم', i))) && v.smalls === 0,
      { good: v.cols['سليم'], smalls: v.smalls });

    /* ============ 2) تقرير الصنف */
    await openKind('item_report');
    await setUnitDetail('total');
    v = await readTable();
    check('item_report: option visible with الإجمالي فقط + تفصيل وارد وصادر only',
      v.selectVisible && v.selectValue === 'total' && v.selectOptions.join(',') === 'total,inout',
      { visible: v.selectVisible, value: v.selectValue, opts: v.selectOptions });
    check('item_report/default: only المتبقي column is in pack text; وارد/صادر stay numeric',
      v.rows.length > 0 && v.rows.every((_, i) => isUnitText(cell(v, 'المتبقي', i)) && isPlainNumber(cell(v, 'وارد', i)) && isPlainNumber(cell(v, 'صادر', i)))
        && v.breakdownHeads.length === 0 && v.smalls === 0,
      { balance: v.cols['المتبقي'], in: v.cols['وارد'], heads: v.heads });

    await setUnitDetail('inout');
    v = await readTable();
    check('item_report/inout: المتبقي + وارد + صادر columns are in pack text',
      v.unitDetail === 'inout' && v.rows.length > 0
        && v.rows.every((_, i) => isUnitText(cell(v, 'المتبقي', i)))
        && v.rows.some((_, i) => isUnitText(cell(v, 'وارد', i)))
        && v.rows.some((_, i) => isUnitText(cell(v, 'صادر', i))),
      { balance: v.cols['المتبقي'].slice(0, 3), in: v.cols['وارد'].slice(0, 3), out: v.cols['صادر'].slice(0, 3) });
    check('item_report/inout: totals cards carry وارد/صادر breakdown and no separate column',
      v.smalls > 0 && v.totalsText.includes('وارد') && v.totalsText.includes('صادر') && v.breakdownHeads.length === 0,
      { smalls: v.smalls, text: v.totalsText.slice(0, 140) });

    excel = await js(`SamDocReports.excelSpec()`);
    check('item_report/inout: Excel rows carry pack text in المتبقي/وارد/صادر',
      !!excel && excel.rows.length > 0
        && excel.rows.every((r) => isUnitText(r.balance))
        && excel.rows.some((r) => isUnitText(r.inQty)) && excel.rows.some((r) => isUnitText(r.outQty))
        && excelCol(excel, 'balance').num === false && excelCol(excel, 'inQty').num === false,
      excel && { sample: excel.rows.slice(0, 2) });
    await setUnitDetail('total');

    /* detail mode (every movement) too */
    await js(`[...document.querySelectorAll('#drMode button')].find(b => b.dataset.mode === 'detail').click()`);
    await sleep(800);
    v = await readTable();
    check('item_report/detail: الرصيد الجاري is in pack text, وارد/صادر numeric by default',
      v.mode === 'detail' && v.rows.length > 0 && v.rows.every((_, i) => isUnitText(cell(v, 'الرصيد الجاري', i)) && isPlainNumber(cell(v, 'وارد', i))),
      { heads: v.heads, sample: v.rows[0] });
    await js(`[...document.querySelectorAll('#drMode button')].find(b => b.dataset.mode === 'summary').click()`);
    await sleep(600);

    /* ============ 3) تقرير المبيعات (مستندات) */
    await openKind('sale');
    await js(`[...document.querySelectorAll('#drMode button')].find(b => b.dataset.mode === 'detail').click()`);
    await sleep(800);
    v = await readTable();
    check('sale/detail: the الكمية column is written in packs and there is no separate breakdown column or option',
      v.rows.length > 0 && v.rows.every((_, i) => isUnitText(cell(v, 'الكمية', i)))
        && v.breakdownHeads.length === 0 && !v.selectVisible,
      { heads: v.heads, cells: v.cols['الكمية'], selectVisible: v.selectVisible });
    const saleQty = v.cols['الكمية'];

    preview = await js(`(async () => {
      await SamDocReports.print();
      const pv = [...document.querySelectorAll('.pv')].pop();
      const tbl = pv ? pv.querySelector('table.tbl') : null;
      const heads = tbl ? [...tbl.querySelectorAll('thead th')].map(x => x.textContent.trim()) : [];
      const body = tbl ? [...tbl.querySelectorAll('tbody tr')].slice(0, 12).map(tr => [...tr.children].map(td => td.textContent.replace(/\\s+/g, ' ').trim())) : [];
      return { heads, body };
    })()`);
    await sleep(300);
    check('sale/detail: print preview shows the same pack text in الكمية',
      (() => { const ci = preview.heads.indexOf('الكمية'); return ci >= 0 && preview.body.length > 0 && preview.body.every((r) => isUnitText(r[ci])); })(),
      { heads: preview.heads, body: preview.body.slice(0, 2) });
    await js(`(() => { const pv = [...document.querySelectorAll('.pv')].pop(); const btn = pv && [...pv.querySelectorAll('.pv-bar button')].find(n => n.textContent.includes('إغلاق')); if (btn) btn.click(); return 1; })()`);
    await sleep(300);

    excel = await js(`SamDocReports.excelSpec()`);
    check('sale/detail: Excel الكمية cells carry the same pack text',
      !!excel && excel.rows.length > 0 && excel.rows.every((r) => isUnitText(r.pieces)) && excelCol(excel, 'pieces').num === false
        && !excel.columns.some((c) => /unitBreakdown/.test(c.key)),
      excel && { sample: excel.rows.slice(0, 3).map((r) => r.pieces), cols: excel.columns.map((c) => c.key) });

    await js(`[...document.querySelectorAll('#drMode button')].find(b => b.dataset.mode === 'summary').click()`);
    await sleep(800);
    v = await readTable();
    check('sale/summary: الكمية cell lists each item of the document in its own pack text',
      v.mode === 'summary' && v.rows.length > 0
        && v.rows.every((_, i) => /: [^:]*?[\d,]+ (كيس|كرتون|علبة|أمبول)/.test(cell(v, 'الكمية', i)))
        && v.cols['الكمية'].some((t) => (t.match(/:/g) || []).length >= 2),
      { cells: v.cols['الكمية'].slice(0, 3) });

    /* ============ 4) other reports keep numeric unit rows and hide the option */
    for (const kind of ['category', 'warehouse_flow', 'customer_statement']) {
      await openKind(kind);
      v = await readTable();
      const ni = v.heads.indexOf('الصافي');
      check(`${kind}: option hidden, no separate breakdown column, unit totals stay numbers`,
        !v.selectVisible && v.breakdownHeads.length === 0
          && (ni < 0 || v.rows.slice(0, 6).every((_, i) => { const t = cell(v, 'الصافي', i); return t == null || t === '—' || isPlainNumber(t); })),
        { heads: v.heads, visible: v.selectVisible, sample: v.rows[0] });
    }

    check('renderer console has no errors or warnings', errors.length === 0, errors.slice(0, 5));
    console.log('sample sale pack cells: ' + JSON.stringify(saleQty));
    await shutdown(fail ? 1 : 0);
  } catch (error) {
    console.log('UNHANDLED: ' + (error && error.stack ? error.stack : error));
    await shutdown(1);
  }
});
