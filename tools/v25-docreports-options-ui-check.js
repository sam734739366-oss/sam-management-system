/**
 * tools/v25-docreports-options-ui-check.js — normal-report warehouse options
 * in the real renderer, backed by a fresh real database and the real IPC path.
 * Only the final PDF file dialog is replaced so the generated sheet can be
 * inspected without writing a file.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE npx electron tools/v25-docreports-options-ui-check.js
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const cp = require('node:child_process');
const path = require('path');
const fs = require('fs');
const ExcelJS = require('exceljs');
const { writeWorkbook } = require(path.resolve(__dirname, '../src/main/xlsx.js'));

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v25ui-${process.pid}`);
const RENDERER = path.join(ROOT, 'src', 'renderer');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SUPPORTED = ['sale', 'purchase', 'prod_receipt', 'prod_issue', 'sale_return',
  'purchase_return', 'tolling_in', 'item_report', 'customer_statement',
  'supplier_statement', 'warehouse_flow'];
const UNSUPPORTED = ['customer_raw', 'category', 'total_stock'];
const errors = [];
let pass = 0, fail = 0;
let win, db;

function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });

process.env.SAM_DATA_DIR = DATA;
process.on('unhandledRejection', (error) => {
  console.log('UNHANDLED: ' + (error && error.message ? error.message : error));
  finish(1);
});

const js = (code) => win.webContents.executeJavaScript(code, true);
async function waitFor(expression, label, timeout = 12000) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try { if (await js(`!!(${expression})`)) return; }
    catch (error) { lastError = error; }
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ': ' + lastError.message : ''}`);
}
async function waitIdle() {
  await waitFor(`(window.__v25Pending == null || window.__v25Pending === 0) && SamDocReports.state.ran`, 'report render');
  await sleep(80);
}
const lastCall = () => js(`window.__v25Calls[window.__v25Calls.length - 1]`);
async function clickKind(kind) {
  await js(`(() => { const b=[...document.querySelectorAll('#drKinds .dr-kind')].find(x=>x.dataset.kind===${JSON.stringify(kind)}); if(b)b.click(); return !!b; })()`);
  await waitIdle();
}
async function pickOptions(hostId, labels) {
  await js(`document.getElementById(${JSON.stringify(hostId)}).querySelector('.combo-input').click()`);
  for (const label of labels) {
    await js(`(() => {
      const pop=[...document.querySelectorAll('.combo-pop')].find(p=>p.style.display!=='none');
      const option=pop && [...pop.querySelectorAll('.combo-opt')].find(n=>n.querySelector('.label').textContent.trim()===${JSON.stringify(label)});
      if(option)option.click();
      return !!option;
    })()`);
  }
  await js(`document.body.click()`);
  await waitIdle();
}
async function clickWarehouseMode(mode) {
  await js(`(() => { const b=document.querySelector('#drWhMode [data-warehouse-mode=${JSON.stringify(mode)}]'); if(b)b.click(); return !!b; })()`);
  await waitIdle();
}
function controls() {
  return js(`(() => {
    const visible = (node) => !!(node && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
    const field = document.getElementById('drWhModeField');
    const buttons = [...document.querySelectorAll('#drWhMode button')];
    const zero = document.getElementById('drIncludeZero');
    return {
      modeVisible: visible(field), modeDisabled: buttons.length > 0 && buttons.every(b=>b.disabled),
      modeButtons: buttons.map(b=>({ text:b.textContent.trim(), on:b.classList.contains('on'), disabled:b.disabled })),
      nearWarehouse: !!field && field.parentElement === document.getElementById('drWhField').parentElement
        && field.previousElementSibling === document.getElementById('drWhField'),
      role: field && field.querySelector('[role=group]') ? field.querySelector('[role=group]').getAttribute('aria-label') : null,
      dateVisible: visible(document.getElementById('drFrom').closest('.field')),
      periodsVisible: visible(document.getElementById('drPeriods')),
      partyVisible: visible(document.getElementById('drParty').closest('.field')),
      warehouseVisible: visible(document.getElementById('drWhField')),
      shapeVisible: visible(document.getElementById('drModeSection')),
      bucketsVisible: visible(document.getElementById('drBucketsSection')),
      itemVisible: visible(document.getElementById('drItem').closest('.field')),
      categoryVisible: visible(document.getElementById('drCategory').closest('.field')),
      zeroVisible: visible(document.getElementById('drIncludeZeroField')),
      zeroChecked: zero ? zero.checked : null,
      zeroText: zero ? zero.parentElement.textContent.trim() : '',
      foot: document.getElementById('drFoot').textContent.trim(),
      explain: document.getElementById('drExplain').textContent.trim(),
      empty: document.getElementById('drEmpty').textContent.trim()
    };
  })()`);
}
function screenTable() {
  return js(`(() => ({
    heads:[...document.querySelectorAll('#drTbl thead th')].map(n=>n.textContent.trim()),
    rows:[...document.querySelectorAll('#drTbl tbody tr.dr-row')].map(tr=>[...tr.children].map(td=>td.textContent.trim()))
  }))()`);
}
async function closePreview() {
  await js(`(() => { const b=[...document.querySelectorAll('.pv-bar .btn')].find(x=>x.textContent.includes('إغلاق')); if(b)b.click(); return !!b; })()`);
  await waitFor(`!document.querySelector('.pv')`, 'preview close');
}

async function realStockPdf(filePath) {
  let requestResolve;
  let finishPdf;
  const requested = new Promise((resolve) => { requestResolve = resolve; });
  ipcMain.removeHandler('win:savePdf');
  ipcMain.handle('win:savePdf', (_event, options) => {
    requestResolve(options);
    return new Promise((resolve) => { finishPdf = resolve; });
  });
  const pending = js('SamDocReports.pdf()');
  const request = await requested;
  const data = await win.webContents.printToPDF({
    printBackground: true, preferCSSPageSize: true, marginType: 'none', landscape: !!request.landscape
  });
  fs.writeFileSync(filePath, data);
  finishPdf({ ok: true, path: filePath });
  await pending;
  const script = "import fitz,sys,json\nd=fitz.open(sys.argv[1])\nprint(json.dumps({'text':'\\n'.join(p.get_text() for p in d),'sizes':[[p.rect.width,p.rect.height] for p in d]},ensure_ascii=True))";
  const raw = cp.execFileSync('python', ['-c', script, filePath], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  return JSON.parse(raw.trim().split(/\r?\n/).filter((line) => line.startsWith('{')).pop());
}
function readPrintTable() {
  return js(`(() => {
    const page=document.querySelector('.pv-frame .print-page');
    const table=page && page.querySelector('.doc-body > table');
    return { text:page ? page.textContent : '', heads:table ? [...table.querySelectorAll('thead th')].map(n=>n.textContent.trim()) : [],
      rows:table ? [...table.querySelectorAll('tbody tr')].map(tr=>[...tr.children].map(td=>td.textContent.trim())) : [] };
  })()`);
}

app.whenReady().then(async () => {
  try {
    fs.rmSync(DATA, { recursive: true, force: true });
    fs.mkdirSync(DATA, { recursive: true });
    app.setPath('userData', path.join(DATA, 'profile'));
    ipcMain.handle('update:state', () => ({ status: 'idle' }));

    db = require(path.join(ROOT, 'src', 'main', 'db.js'));
    const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
    db.init(DATA);
    session.ensureSeed();
    const W1 = db.getMainWarehouse().id;
    const W1Name = db.getWarehouse(W1).name;
    db.addWarehouse({ code: 'W2', name: 'الفرعي', location: '' });
    const W2 = db.listWarehouses().find((w) => w.code === 'W2').id;
    const A = db.addItem({
      code: 'A-1', name: 'أمبول زجاج', base_unit: 'أمبول', category: 'خام',
      pieces_per_carton: 4, pieces_per_bag: 5, unit_label: 'حزمة', unit_pieces: 32
    }, [{ warehouseId: W1, good: 10, defect: 3 }, { warehouseId: W2, good: 15, defect: 9 }]);
    const B = db.addItem({ code: 'B-1', name: 'صنف صفري', base_unit: 'علبة', category: 'منتج تام' }, []);
    const customer = db.addParty({ name: 'عميل الرياض', phone: '0555', type: 'customer' });
    const today = new Date(new Date().getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    db.saveDocument({
      kind: 'sale', external_no: 'S-1', doc_date: today, invoice_value: '20000',
      party_id: customer.id, warehouse_id: W1,
      lines: [
        { item_id: A.id, warehouse_id: W1, bucket: 'good', pieces: 1, cartons: 0, bags: 0 },
        { item_id: A.id, warehouse_id: W2, bucket: 'good', pieces: 2, cartons: 0, bags: 0 }
      ]
    });

    require(path.join(ROOT, 'src', 'main', 'ipc-db'))();
    require(path.join(ROOT, 'src', 'main', 'ipc-auth'))(() => win);
    require(path.join(ROOT, 'src', 'main', 'ipc'))(() => win);
    win = new BrowserWindow({
      width: 1440, height: 900, show: false,
      webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
    });
    win.webContents.on('console-message', (...args) => {
      const data = args[0] && typeof args[0] === 'object' && 'message' in args[0]
        ? args[0] : { level: args[1], message: args[2] };
      const level = typeof data.level === 'string' ? ({ error: 3, warning: 2 })[data.level] || 0 : data.level;
      if (level >= 3) errors.push(String(data.message || ''));
    });

    await win.loadFile(path.join(RENDERER, 'login.html'));
    await sleep(900);
    await js(`localStorage.removeItem('sam.docreports.v1')`);
    await js(`sam.auth.login('admin','admin123')`);
    await waitFor(`window.SamDocReports && document.getElementById('drKinds')`, 'application renderer');
    await js(`(() => {
      const realCall = SamDB.call.bind(SamDB);
      window.__v25Calls = [];
      window.__v25Pending = 0;
      window.__v25Pdf = null;
      SamDB.call = async (name, ...args) => {
        if (name !== 'docReport') return realCall(name, ...args);
        window.__v25Calls.push(JSON.parse(JSON.stringify(args[0])));
        window.__v25Pending++;
        try { return await realCall(name, ...args); }
        finally { window.__v25Pending--; }
      };
      SamUI.exportPdf = async (node, opts) => {
        window.__v25Pdf = { html: node.outerHTML, opts };
        return { ok: false, canceled: true };
      };
      return true;
    })()`);
    await js(`document.querySelector('.nav-item[data-view=reports]').click()`);
    await waitIdle();

    /* ---- real control contract and default payload ---- */
    const initial = await controls();
    check('شاشة التقارير الحقيقية تفتح', await js(`document.getElementById('v-reports').classList.contains('active')`));
    eq('أنواع التقارير الأربعة عشر موجودة', await js(`document.querySelectorAll('#drKinds .dr-kind').length`), 14);
    check('مفتاح المخازن حقيقي وقريب من فلتر المخزن', initial.nearWarehouse && initial.role === 'طريقة عرض المخازن', initial);
    eq('نصا المفتاح مطابقان', initial.modeButtons.map((b) => b.text), ['تفصيل كل مخزن', 'إجمالي المخازن']);
    check('الكل: مفتاح المخازن ظاهر ومفعّل', initial.modeVisible && !initial.modeDisabled, initial);
    check('التفصيل هو الاختيار الافتراضي', initial.modeButtons[0] && initial.modeButtons[0].on && !initial.modeButtons[1].on, initial.modeButtons);
    const defaultCall = await lastCall();
    eq('الحمولة تفصيلية افتراضياً', [defaultCall.warehouseMode, defaultCall.includeZero], ['detail', false]);
    eq('التفصيل الحقيقي يعرض سطري المخزنين', (await screenTable()).rows.length, 2);

    await clickWarehouseMode('aggregate');
    eq('تغيير المفتاح يعيد التشغيل بحمولة إجمالية', (await lastCall()).warehouseMode, 'aggregate');
    const aggregateTable = await screenTable();
    eq('نتيجة الإجمالي الحقيقية تعرض الصنف مرة واحدة', aggregateTable.rows.length, 1);
    eq('نتيجة الإجمالي الحقيقية تجمع الكمية', aggregateTable.rows[0][aggregateTable.heads.indexOf('الكمية')], '3');
    eq('نتيجة الإجمالي الحقيقية تسمي كل المخازن', aggregateTable.rows[0][aggregateTable.heads.indexOf('المخزن')], 'كل المخازن');
    check('تذييل الشاشة يذكر وضع المخازن', (await controls()).foot.includes('إجمالي المخازن'));
    const storedAggregate = await js(`JSON.parse(localStorage.getItem('sam.docreports.v1') || 'null')`);
    eq('وضع المخازن محفوظ', storedAggregate && storedAggregate.warehouseMode, 'aggregate');

    await js(`location.reload()`);
    await sleep(2200);
    await waitFor(`window.SamDocReports && document.getElementById('drKinds')`, 'reloaded renderer');
    await js(`(() => {
      const realCall = SamDB.call.bind(SamDB);
      window.__v25Calls = []; window.__v25Pending = 0; window.__v25Pdf = null;
      SamDB.call = async (name, ...args) => {
        if (name !== 'docReport') return realCall(name, ...args);
        window.__v25Calls.push(JSON.parse(JSON.stringify(args[0]))); window.__v25Pending++;
        try { return await realCall(name, ...args); } finally { window.__v25Pending--; }
      };
      SamUI.exportPdf = async (node, opts) => { window.__v25Pdf = { html: node.outerHTML, opts }; return { ok:false, canceled:true }; };
      return true;
    })()`);
    await js(`document.querySelector('.nav-item[data-view=reports]').click()`);
    await waitIdle();
    const restored = await controls();
    check('وضع المخازن يعود بعد إعادة التحميل', restored.modeButtons[1] && restored.modeButtons[1].on, restored.modeButtons);
    eq('إعادة التحميل ترسل الوضع المحفوظ', (await lastCall()).warehouseMode, 'aggregate');

    /* ---- all / multiple / single warehouse visibility ---- */
    await pickOptions('drWh', [W1Name]);
    const single = await controls();
    check('مخزن واحد: المفتاح مخفي ومعطّل', !single.modeVisible && single.modeDisabled, single);
    check('مخزن واحد: التذييل يصف الوضع الفعلي التفصيلي', single.foot.includes('تفصيل كل مخزن') && !single.foot.includes('إجمالي المخازن'), single.foot);
    await pickOptions('drWh', ['الفرعي']);
    const multiple = await controls();
    check('مخزنان: المفتاح ظاهر ومفعّل', multiple.modeVisible && !multiple.modeDisabled, multiple);
    eq('حمولة المخازنين تحمل الاختيارين', (await lastCall()).warehouseId.length, 2);
    await pickOptions('drWh', ['الكل']);
    check('الكل: المفتاح يعود ظاهراً', (await controls()).modeVisible);
    for (const kind of SUPPORTED) {
      await clickKind(kind);
      const c = await controls();
      check(`«${kind}» يدعم مفتاح المخازن`, c.modeVisible && !c.modeDisabled, c.modeButtons);
    }
    for (const kind of UNSUPPORTED) {
      await clickKind(kind);
      const c = await controls();
      check(`«${kind}» يخفي مفتاح المخازن`, !c.modeVisible && c.modeDisabled, c.modeButtons);
    }
    await clickKind('sale');
    await js(`document.querySelector('#drMode [data-mode="summary"]').click()`);
    await waitIdle();
    const documentSummary = await controls();
    check('ملخص المستندات يخفي مفتاح المخازن لأنه لا يغيّر النتيجة', !documentSummary.modeVisible && documentSummary.modeDisabled, documentSummary);
    check('ملخص المستندات لا يصف وضعاً إجمالياً غير مطبّق', !documentSummary.foot.includes('إجمالي المخازن'), documentSummary.foot);
    await clickKind('item_report');
    await js(`document.querySelector('#drMode [data-mode="detail"]').click()`);
    await waitIdle();
    const itemDetail = await controls();
    check('تفصيل حركة الصنف يخفي مفتاح المخازن لأنه يحتفظ بكل حركة', !itemDetail.modeVisible && itemDetail.modeDisabled, itemDetail);
    await js(`document.querySelector('#drMode [data-mode="summary"]').click()`);
    await waitIdle();
    check('ملخص الصنف يعيد مفتاح المخازن لأنه يجمع فعلاً', (await controls()).modeVisible, await controls());
    await clickKind('total_stock');

    /* ---- real total_stock controls, zero balances and decimal conversions ---- */
    const stock = await controls();
    check('إجمالي المخزون يخفي التواريخ والفترات', !stock.dateVisible && !stock.periodsVisible, stock);
    check('إجمالي المخزون يخفي الطرف والمخزن', !stock.partyVisible && !stock.warehouseVisible, stock);
    check('إجمالي المخزون يخفي الشكل والحالات ووضع المخازن', !stock.shapeVisible && !stock.bucketsVisible && !stock.modeVisible && stock.modeDisabled, stock);
    check('إجمالي المخزون يبقي الصنف والفئة', stock.itemVisible && stock.categoryVisible, stock);
    check('خيار الأصناف الصفرية ظاهر وافتراضه مطفي', stock.zeroVisible && stock.zeroChecked === false, stock);
    eq('نص خيار الأصناف الصفرية', stock.zeroText, 'إظهار الأصناف صفرية الرصيد');
    check('شرح إجمالي المخزون يذكر الأرصدة والأصناف الصفرية', stock.explain.includes('صفرية') && stock.explain.includes('المخازن'), stock.explain);
    eq('خيار الأصناف الصفرية يرسل false', (await lastCall()).includeZero, false);
    const stockHeads = ['كود الصنف', 'الصنف', 'الوحدة', 'سليم', 'تالف', 'الإجمالي', 'كراتين', 'أكياس', 'وحدات', 'اسم الوحدة'];
    const stockRow = ['A-1', 'أمبول زجاج', 'أمبول', '22', '12', '34', '8.5', '6.8', '1.0625', 'حزمة'];
    const zeroRow = ['B-1', 'صنف صفري', 'علبة', '0', '0', '0', '—', '—', '—', '—'];
    const stockTable = await screenTable();
    eq('رأس جدول إجمالي المخزون الحقيقي', stockTable.heads, stockHeads);
    eq('الصف الحقيقي يجمع المخازنين ويحفظ الكسور', stockTable.rows, [stockRow]);
    check('ملخص الوحدات يعرض الإجمالي الحقيقي', (await js(`document.getElementById('drTotals').textContent`)).includes('34'));

    await pickOptions('drItem', ['صنف صفري']);
    check('حالة إجمالي المخزون الفارغة تشرح خيار الصفري', (await controls()).empty.includes('صفرية'));
    await pickOptions('drItem', ['الكل']);
    await js(`(() => { const cb=document.getElementById('drIncludeZero'); cb.checked=true; cb.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
    await waitIdle();
    eq('خيار الأصناف الصفرية يعيد التشغيل بحمولة true', (await lastCall()).includeZero, true);
    const withZero = await screenTable();
    eq('الصنف صفري الرصيد يظهر عند الطلب', withZero.rows, [stockRow, zeroRow]);
    const storedZero = await js(`JSON.parse(localStorage.getItem('sam.docreports.v1') || 'null')`);
    eq('خيار الأصناف الصفرية محفوظ', storedZero && storedZero.includeZero, true);

    /* A5 deliberately exceeds the old paper budget: parity must keep every
       backend column on screen, paper, PDF and Excel. */
    await js(`[...document.querySelectorAll('#drPaper button')].find(b=>b.dataset.paper==='a5').click()`);
    await js(`SamDocReports.print()`);
    await waitFor(`document.querySelector('.pv-frame .print-page')`, 'stock preview');
    const stockPrint = await readPrintTable();
    eq('طباعة A5 تحمل نفس أعمدة إجمالي المخزون', stockPrint.heads, stockTable.heads);
    eq('طباعة A5 تحمل نفس صفوف إجمالي المخزون', stockPrint.rows, withZero.rows);
    eq('طباعة A5 توزع كل الأعمدة بعروض نسبية', await js(`(() => {
      const cols=[...document.querySelectorAll('.pv-frame .print-page .doc-body > table colgroup col')];
      return cols.length === 10 && cols.every(c=>parseFloat(c.style.width)>0) && Math.abs(cols.reduce((n,c)=>n+parseFloat(c.style.width),0)-100)<0.2;
    })()`), true);
    check('الطباعة تحفظ الكسر', stockPrint.text.includes('1.0625'));
    check('الطباعة تذكر خيار الأصناف الصفرية', stockPrint.text.includes('الأصناف صفرية'));
    await closePreview();

    await js(`SamDocReports.pdf()`);
    await sleep(150);
    const pdf = await js(`window.__v25Pdf`);
    check('PDF يستخدم نفس صفحة التقرير', !!pdf && pdf.html.includes('1.0625') && pdf.html.includes('صنف صفري'), pdf && pdf.opts);
    check('PDF يذكر خيار الأصناف الصفرية', !!pdf && pdf.html.includes('الأصناف صفرية'));
    const stockExcel = await js(`SamDocReports.excelSpec()`);
    eq('Excel يحمل نفس أعمدة إجمالي المخزون', stockExcel.columns.map((c) => c.header), stockTable.heads);
    eq('Excel يحمل نفس صفوف إجمالي المخزون', stockExcel.rows.map((r) => [r.itemCode,r.itemName,r.baseUnit,r.good,r.defect,r.total,r.cartons,r.bags,r.unitCount,r.unitLabel]),
      [['A-1','أمبول زجاج','أمبول',22,12,34,8.5,6.8,1.0625,'حزمة'], ['B-1','صنف صفري','علبة',0,0,0,null,null,null,'']]);
    eq('تنسيق كسر Excel صريح', stockExcel.columns.find((c) => c.key === 'unitCount').fmt, '#,##0.####');
    check('Excel يذكر خيار الأصناف الصفرية', stockExcel.meta.some((row) => row[0].includes('صفرية')));
    check('Excel إجمالي المخزون لا يذكر فترة لا تنطبق', !stockExcel.meta.some((row) => row[0] === 'الفترة'), stockExcel.meta);
    const customFmt = await js(`(() => {
      const c=SamDocReports.state.res.columns.find(x=>x.key==='cartons'); const old=c.fmt; c.fmt='#,##0.00';
      const got=SamDocReports.excelSpec().columns.find(x=>x.key==='cartons').fmt; c.fmt=old; return got;
    })()`);
    eq('تنسيق Excel المخصص له الأولوية', customFmt, '#,##0.00');

    await clickKind('sale');
    await js(`document.querySelector('#drMode [data-mode="detail"]').click()`);
    await waitIdle();
    await clickWarehouseMode('aggregate');
    const saleScreen = await screenTable();
    await js(`SamDocReports.print()`);
    await waitFor(`document.querySelector('.pv-frame .print-page')`, 'aggregate preview');
    const salePrint = await readPrintTable();
    eq('طباعة الإجمالي تحمل نفس أعمدة الشاشة', salePrint.heads, saleScreen.heads);
    eq('طباعة الإجمالي تحمل نفس صفوف الشاشة', salePrint.rows, saleScreen.rows);
    check('طباعة الإجمالي تذكر وضع المخازن', salePrint.text.includes('إجمالي المخازن'));
    await closePreview();
    await js(`SamDocReports.pdf()`);
    await sleep(150);
    const salePdf = await js(`window.__v25Pdf`);
    check('PDF الإجمالي يحمل نفس صفوف الشاشة', !!salePdf && salePdf.html.includes('كل المخازن') && salePdf.html.includes('>3</span>') && salePdf.html.includes('إجمالي المخازن'), salePdf && salePdf.opts);
    const saleExcel = await js(`SamDocReports.excelSpec()`);
    eq('Excel الإجمالي يحمل نفس أعمدة الشاشة', saleExcel.columns.map((c) => c.header), saleScreen.heads);
    const saleExcelRow = saleExcel.rows[0];
    eq('Excel الإجمالي يحمل نفس صف الشاشة', [
      saleExcelRow.externalNo, saleExcelRow.docDate, saleExcelRow.partyName, saleExcelRow.itemName,
      saleExcelRow.baseUnit, saleExcelRow.bucketAr, saleExcelRow.pieces, saleExcelRow.cartons,
      saleExcelRow.bags, saleExcelRow.unitCount, saleExcelRow.invoiceValue, saleExcelRow.warehouseName, saleExcelRow.note
    ], saleScreen.rows[0].map((v, index) => index === saleScreen.heads.length - 1 && v === '—' ? '' : /^-?[\d,]+(?:\.\d+)?$/.test(v) ? Number(v.replace(/,/g, '')) : v));
    check('Excel الإجمالي يذكر وضع المخازن', saleExcel.meta.some((row) => row[1] === 'إجمالي المخازن'));

    /* ---- back restores both new options ---- */
    await js(`document.querySelector('#drTbl td[data-drill=item]').click()`);
    await waitIdle();
    eq('التقرير الفرعي يعمل', (await lastCall()).kind, 'item_report');
    await js(`document.getElementById('btnDocBack').click()`);
    await waitIdle();
    eq('الرجوع يعيد وضع المخازن الإجمالي', (await lastCall()).warehouseMode, 'aggregate');
    eq('الرجوع يعيد خيار الصفري المحفوظ', (await lastCall()).includeZero, true);

    /* total_stock hides warehouse/period/bucket controls because they do not
       apply to its snapshot. Drilling must not leak stale values from those
       hidden controls into the item report. */
    await pickOptions('drWh', [W1Name]);
    await js(`(() => {
      const from = document.getElementById('drFrom');
      const to = document.getElementById('drTo');
      from.value = '2000-01-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
      to.value = '2000-01-02'; to.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await waitIdle();
    await clickKind('total_stock');
    const stockArtifacts = await js(`({
      docRef: SamDocReports.sheetOpts().docRef,
      excelFile: SamDocReports.excelSpec().fileName,
      from: SamDocReports.state.from,
      to: SamDocReports.state.to
    })`);
    eq('معرف تقرير الرصيد الكلي لا يحمل فترة مخفية', stockArtifacts.docRef, 'DR-total_stock-current');
    eq('اسم Excel للرصيد الكلي لا يحمل فترة مخفية', stockArtifacts.excelFile, 'SAM-total_stock-current.xlsx');
    await js(`SamDocReports.pdf()`);
    await sleep(120);
    eq('اسم PDF للرصيد الكلي لا يحمل فترة مخفية', await js(`window.__v25Pdf && window.__v25Pdf.opts.fileName`), 'SAM-total_stock-current.pdf');
    await js(`document.querySelector('#drTbl td[data-drill=item]').click()`);
    await waitIdle();
    const stockDrillCall = await lastCall();
    eq('الانتقال من الرصيد الكلي يمسح فلاتر المخزن والفترة المخفية ويشمل السليم والتالف',
      [stockDrillCall.kind, stockDrillCall.warehouseId, stockDrillCall.dateFrom, stockDrillCall.dateTo, stockDrillCall.buckets],
      ['item_report', [], '', '', ['good', 'defect']]);
    await js(`document.getElementById('btnDocBack').click()`);
    await waitIdle();

    await clickKind('total_stock');
    await js(`location.reload()`);
    await sleep(2200);
    await waitFor(`window.SamDocReports && document.getElementById('drKinds')`, 'reloaded stock renderer');
    await js(`document.querySelector('.nav-item[data-view=reports]').click()`);
    await waitFor(`SamDocReports.state.kind === 'total_stock' && SamDocReports.state.ran`, 'reloaded stock report');
    const reloadedStock = await controls();
    check('إعادة التحميل تعيد نوع إجمالي المخزون', await js(`SamDocReports.state.kind === 'total_stock'`));
    check('خيار الصفري يعود مفعلاً بعد إعادة التحميل', reloadedStock.zeroVisible && reloadedStock.zeroChecked === true, reloadedStock.zeroChecked);
    const realPdfPath = path.join(DATA, 'total-stock-real.pdf');
    const realPdf = await realStockPdf(realPdfPath);
    check('PDF الحقيقي لإجمالي المخزون يحمل الكسور والأصناف الصفرية على A5',
      realPdf.text.includes('1.0625') && realPdf.text.includes('B-1') && realPdf.text.includes('صفرية')
        && realPdf.sizes.every(([w, h]) => Math.abs(w - 419) < 2 && Math.abs(h - 595) < 2),
      { text: realPdf.text.slice(0, 1200), sizes: realPdf.sizes });
    const stockSpec = await js('SamDocReports.excelSpec()');
    const stockXlsx = path.join(DATA, 'total-stock-real.xlsx');
    await writeWorkbook({ ...stockSpec, filePath: stockXlsx });
    const stockBook = new ExcelJS.Workbook();
    await stockBook.xlsx.readFile(stockXlsx);
    const stockSheet = stockBook.worksheets[0];
    let stockHeader = null;
    stockSheet.eachRow({ includeEmpty: false }, (row) => {
      if (!stockHeader && row.getCell(1).value === 'كود الصنف') stockHeader = row;
    });
    const stockHeaders = stockHeader ? [...Array(stockHeader.cellCount)].map((_, index) => stockHeader.getCell(index + 1).value) : [];
    const fractionIndex = stockHeaders.indexOf('وحدات');
    const stockFirst = stockHeader ? stockSheet.getRow(stockHeader.number + 1) : null;
    const stockZero = stockHeader ? stockSheet.getRow(stockHeader.number + 2) : null;
    check('Excel الحقيقي يحفظ الكسر وتنسيق الأعمدة والصفر',
      !!stockHeader && stockFirst.getCell(fractionIndex + 1).value === 1.0625
        && stockFirst.getCell(fractionIndex + 1).numFmt === '#,##0.####'
        && stockZero.getCell(stockHeaders.indexOf('الإجمالي') + 1).value === 0,
      stockHeader && stockHeader.values);

    /* A second unit proves the aggregate warehouse-flow summary is rendered
       per unit on the real screen, not as one mixed-unit total row. */
    const flowSupplier = db.addParty({ name: 'مورد اختبار الحركة', phone: '', type: 'supplier' });
    db.saveDocument({
      kind: 'purchase', external_no: 'P-FLOW', doc_date: today, invoice_value: '0', party_id: flowSupplier.id, warehouse_id: W1,
      lines: [{ item_id: B.id, warehouse_id: W1, bucket: 'good', pieces: 4, cartons: 0, bags: 0 }]
    });
    await js(`(() => {
      const kind = [...document.querySelectorAll('#drKinds .dr-kind')].find(b => b.dataset.kind === 'warehouse_flow');
      const summary = document.querySelector('#drMode [data-mode="summary"]');
      const aggregate = document.querySelector('#drWhMode [data-warehouse-mode="aggregate"]');
      if (kind) kind.click();
      if (summary) summary.click();
      if (aggregate) aggregate.click();
      return !!(kind && summary && aggregate);
    })()`);
    await waitFor(`SamDocReports.state.kind === 'warehouse_flow' && SamDocReports.state.mode === 'summary'
      && SamDocReports.state.res && SamDocReports.state.res.rows.length === 2`, 'unit-separated flow summary');
    const flowTable = await screenTable();
    const flowUnitIndex = flowTable.heads.indexOf('الوحدة');
    const flowInIndex = flowTable.heads.indexOf('وارد');
    const flowOutIndex = flowTable.heads.indexOf('صادر');
    eq('شاشة حركة المخازن الإجمالية تعرض سطراً مستقلاً لكل وحدة',
      flowTable.rows.map((r) => [r[flowUnitIndex], r[flowInIndex], r[flowOutIndex]]),
      [['أمبول', '0', '3'], ['علبة', '4', '0']]);
    const flowSpec = await js(`SamDocReports.excelSpec()`);
    check('Excel حركة المخازن الإجمالي يحمل عمود الوحدة وصفوفها المنفصلة',
      flowSpec.columns.some((c) => c.key === 'unit') && flowSpec.rows.map((r) => r.unit).join(',') === 'أمبول,علبة',
      flowSpec.rows.map((r) => r.unit));
    eq('إجماليات حركة المخازن متعددة الوحدات لا تعيد رقماً مختلطاً للواجهة',
      await js(`[SamDocReports.state.res.totals.inQty, SamDocReports.state.res.totals.outQty,
        SamDocReports.state.res.totals.net, SamDocReports.state.res.totals.pieces]`),
      [null, null, null, null]);
    check('شاشة حركة المخازن تكتفي بإجماليات كل وحدة على حدة',
      (await js(`document.getElementById('drTotals').textContent`)).includes('كل وحدة على حدة')
        && !(await js(`document.getElementById('drTotals').textContent`)).includes('إجمالي الوارد'),
      await js(`document.getElementById('drTotals').textContent`));
    check('Excel حركة المخازن لا يحمل إجماليات كمية مختلطة',
      !flowSpec.totals.some((t) => ['pieces', 'inQty', 'outQty', 'net', 'delta'].includes(t.key) && t.value != null),
      flowSpec.totals);
    const flowSheet = await js(`SamDocReports.sheetOpts()`);
    check('طباعة حركة المخازن تذكر فصل الوحدات بدل إجمالي مختلط',
      flowSheet.head.some((row) => (row.k || row[0]) === 'الإجماليات')
        && !flowSheet.head.some((row) => (row.k || row[0]) === 'إجمالي الوارد'), flowSheet.head);

    check('لا أخطاء JavaScript في renderer', errors.length === 0, errors);
  } catch (error) {
    fail++;
    console.log('FAIL  harness crashed :: ' + (error && error.stack ? error.stack : error));
  }
  console.log('\n==== ' + pass + ' passed, ' + fail + ' failed ====');
  finish(fail ? 1 : 0);
});

function finish(code) {
  try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) { /* ignore */ }
  try { if (db) db.close(); } catch (e) { /* ignore */ }
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  app.exit(code);
}
