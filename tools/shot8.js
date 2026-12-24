/**
 * tools/shot8.js — V2 smoke test (tasks 1..5).
 * Drives the real UI in a hidden window, checks the numbers behind it,
 * and writes screenshots to .tmp/shots8.
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'shots8');
const DATA = path.join(ROOT, '.tmp', 'data8');
const USER_DATA = path.join(ROOT, '.tmp', 'user-data8');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const checks = [];

const dbMod = require(path.join(ROOT, 'src', 'main', 'db.js'));
const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
const xlsx = require(path.join(ROOT, 'src', 'main', 'xlsx.js'));

function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
}

async function rmRetry(target, { tries = 8, base = 100, label = target } = {}) {
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      if (!fs.existsSync(target)) return true;
    } catch (e) {
      if (attempt === tries) { console.warn(`WARN: ${label} still locked after ${tries} tries (${e.code})`); return false; }
      await sleep(base * 2 ** (attempt - 1));
    }
  }
  return false;
}

let win;
let cleanedUp = false;
async function shutdown(code = 0) {
  if (!cleanedUp) {
    cleanedUp = true;
    try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) {}
    dbMod.close();
    await rmRetry(DATA, { label: 'temp data dir' });
    await rmRetry(USER_DATA, { label: 'temp user data dir' });
    await rmRetry(path.join(ROOT, '.tmp', 'xlsx8'), { tries: 4, label: 'xlsx out dir' });
  }
  app.exit(code);
}
process.on('SIGINT', () => shutdown(130));
process.on('SIGTERM', () => shutdown(143));
process.on('unhandledRejection', (e) => {
  console.log('UNHANDLED: ' + (e && e.message ? e.message : e));
  if (errors.length) console.log('RENDERER ERRORS:\n' + errors.join('\n'));
  shutdown(1);
});
app.on('will-quit', (e) => { if (!cleanedUp) { e.preventDefault(); shutdown(errors.length ? 1 : 0); } });

process.env.SAM_DATA_DIR = DATA;
app.setPath('userData', USER_DATA);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
require(path.join(ROOT, 'src', 'main', 'ipc-db.js'))();
require(path.join(ROOT, 'src', 'main', 'ipc-auth.js'))(() => win);
require(path.join(ROOT, 'src', 'main', 'ipc.js'))(() => win);

async function shot(name, settle = 1000, raw = false) {
  await sleep(settle);
  if (!win || win.isDestroyed()) return;
  /* A hidden window gets no compositor frames, so entry animations sit frozen
     at their 0% keyframe (opacity 0). Finish them so the capture is honest —
     unless the shot is *of* an animation (raw = true). */
  if (!raw) {
    try {
      /* capturePage forces exactly one compositor frame, which is the only
         thing that advances animations in a hidden window: tick once, then
         cancel any entry animation so nothing is caught at its 0% keyframe. */
      await win.webContents.capturePage();
      await win.webContents.executeJavaScript(
        `(() => { try { document.getAnimations().forEach(a => a.cancel()); } catch (e) {} return 1; })()`, true);
    } catch (e) { /* page may be navigating */ }
    await sleep(60);
  }
  const img = await win.webContents.capturePage();
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${name}.png`), img.toPNG());
  console.log('shot ->', name);
}

app.whenReady().then(async () => {
  dbMod.close();
  await rmRetry(DATA);
  await rmRetry(OUT, { tries: 4 });
  await rmRetry(USER_DATA, { label: 'temp user data dir' });
  fs.mkdirSync(DATA, { recursive: true });
  dbMod.init(DATA);
  session.ensureSeed();
  const templateStockBefore = dbMod.summary();
  const templateId = dbMod.printTemplateSave({
    name: 'اختبار قالب', title: 'نموذج تجريبي', subtitle: 'للاختبار فقط',
    columns: ['م', 'البيان', 'الكمية'], rowCount: 6, landscape: true
  });
  const storedTemplate = dbMod.printTemplatesList().find((template) => template.id === templateId);
  check('print template persists independently', !!storedTemplate && storedTemplate.columns.length === 3 && storedTemplate.rowCount === 6 && storedTemplate.landscape);
  dbMod.printTemplateSave({ ...storedTemplate, title: 'نموذج تجريبي محدّث' });
  check('print template edits are retained', dbMod.printTemplatesList().length === 1 && dbMod.printTemplatesList()[0].title === 'نموذج تجريبي محدّث');
  const templateStockAfter = dbMod.summary();
  check('print template changes do not affect stock or documents',
    templateStockBefore.mainPieces === templateStockAfter.mainPieces
      && templateStockBefore.moves === templateStockAfter.moves
      && templateStockBefore.documents === templateStockAfter.documents);
  const salePrefix = dbMod.DOC_KINDS.sale.prefix;
  const nextSale2026 = dbMod.nextDocNo('sale', '2026-03-10');
  const nextSale2027 = dbMod.nextDocNo('sale', '2027-03-10');
  check('document numbers use their document year',
    nextSale2026 === `${salePrefix}-2026-0001` && nextSale2027 === `${salePrefix}-2027-0001`,
    [nextSale2026, nextSale2027]);

  const main = dbMod.getMainWarehouse();
  dbMod.addItem({ code: '0001', name: 'مياه جلدلة 1.5 لتر', base_unit: 'حبة', category: 'خام', pieces_per_carton: 12, pieces_per_bag: 0, min_good_alert: 500, max_defect_alert: 200 },
    [{ warehouseId: main.id, good: 24000 }]);
  dbMod.addItem({ code: '9001', name: 'كيس بلاستيك', base_unit: 'كيس', category: 'ملحقات', pieces_per_carton: 0, pieces_per_bag: 0 },
    [{ warehouseId: main.id, good: 1000 }]);
  dbMod.addItem({ code: '5001', name: 'أمبولة منفوخة', base_unit: 'حبة', category: 'منتج تام', pieces_per_carton: 24, pieces_per_bag: 20 },
    [{ warehouseId: main.id, good: 5000 }]);
  const idOf = (code) => dbMod.listItems(code)[0].id;
  const AMPOULE = idOf('5001');
  const cust = dbMod.addParty({ name: 'موزع الرياض', phone: '0555123456', type: 'customer' });
  dbMod.addParty({ name: 'مورد البوابة للاختبار', type: 'supplier' });
  const hangar = dbMod.addWarehouse({ code: 'H02', name: 'هنجر التالف', kind: 'sub', location: 'خلف الخط' });
  dbMod.setProdRouting({ fgGoodWh: main.id, fgDefectWh: hangar.id, rawDefectWh: hangar.id, bagItemId: idOf('9001'), bagWhId: main.id });
  /* a stock adjustment that writes DEFECT stock — so the bucket filter has
     something of its own to reveal */
  dbMod.saveDocument({
    kind: 'adjustment', doc_date: '2026-10-30', warehouse_id: main.id, notes: 'تالف مخزني',
    lines: [{ item_id: AMPOULE, warehouse_id: main.id, bucket: 'defect', pieces: 120, sign: 1 }]
  });
  const fiscalStockBefore = dbMod.summary();
  const fy2026 = dbMod.fiscalYearSave({ name: '2026', startDate: '2026-01-01', endDate: '2026-12-31', isActive: true });
  const fy2027 = dbMod.fiscalYearSave({ name: '2027', startDate: '2027-01-01', endDate: '2027-12-31', isActive: true });
  const fiscalYears = dbMod.fiscalYearsList();
  const opening2027 = dbMod.fiscalYearOpeningBalances(fy2027);
  const openingGood = opening2027.find((row) => row.itemId === AMPOULE && row.warehouseId === main.id && row.bucket === 'good' && !row.isCustomer);
  const openingDefect = opening2027.find((row) => row.itemId === AMPOULE && row.warehouseId === main.id && row.bucket === 'defect' && !row.isCustomer);
  check('fiscal rollover preserves prior year and activates only the next',
    fiscalYears.length === 2 && fiscalYears.find((year) => year.id === fy2026 && !year.isActive)
      && fiscalYears.find((year) => year.id === fy2027 && year.isActive));
  check('new-year opening balances derive from prior ledger',
    openingGood && openingGood.pieces === 5000 && openingDefect && openingDefect.pieces === 120);
  let fiscalOverlapRejected = false;
  try {
    dbMod.fiscalYearSave({ name: 'متداخلة', startDate: '2026-12-15', endDate: '2027-01-15', isActive: true });
  } catch (error) {
    fiscalOverlapRejected = /تتداخل/.test(error.message);
  }
  check('overlapping fiscal periods are rejected', fiscalOverlapRejected);
  const fiscalStockAfter = dbMod.summary();
  check('fiscal rollover creates no stock or document movements',
    fiscalStockBefore.mainPieces === fiscalStockAfter.mainPieces
      && fiscalStockBefore.moves === fiscalStockAfter.moves
      && fiscalStockBefore.documents === fiscalStockAfter.documents);
  const numberingProbe = dbMod.saveDocument({
    kind: 'sale', doc_date: '2026-03-10', party_id: cust.id, warehouse_id: main.id,
    lines: [{ item_id: AMPOULE, warehouse_id: main.id, bucket: 'good', pieces: 1 }]
  });
  const issuedSaleNo = numberingProbe.doc_no;
  const numberingMove = dbMod.listRecentMoves(20).find((row) => row.doc_id === numberingProbe.id);
  const openingDuringHistoricalEdit = dbMod.fiscalYearOpeningBalances(fy2027)
    .find((row) => row.itemId === AMPOULE && row.warehouseId === main.id && row.bucket === 'good' && !row.isCustomer);
  dbMod.deleteDocument(numberingProbe.id);
  const openingAfterHistoricalDelete = dbMod.fiscalYearOpeningBalances(fy2027)
    .find((row) => row.itemId === AMPOULE && row.warehouseId === main.id && row.bucket === 'good' && !row.isCustomer);
  const saleNoAfterDelete = dbMod.nextDocNo('sale', '2026-03-11');
  const saleNoNewYear = dbMod.nextDocNo('sale', '2027-03-10');
  check('year-specific document counters never reuse deleted numbers',
    issuedSaleNo === `${salePrefix}-2026-0001`
      && saleNoAfterDelete === `${salePrefix}-2026-0002`
      && saleNoNewYear === `${salePrefix}-2027-0001`,
    [issuedSaleNo, saleNoAfterDelete, saleNoNewYear]);
  check('opening balances recalculate after historical edits',
    openingDuringHistoricalEdit && openingDuringHistoricalEdit.pieces === 4999
      && openingAfterHistoricalDelete && openingAfterHistoricalDelete.pieces === 5000,
    [numberingMove && numberingMove.move_date, numberingMove && numberingMove.piece_delta,
      openingDuringHistoricalEdit && openingDuringHistoricalEdit.pieces, openingAfterHistoricalDelete && openingAfterHistoricalDelete.pieces]);

  win = new BrowserWindow({
    width: 1440, height: 900, show: false, frame: false, backgroundColor: '#f8fafc',
    webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  win.webContents.on('console-message', (...a) => {
    const d = typeof a[0] === 'object' && a[0] && a[0].level != null ? a[0] : { level: a[1], message: a[2], lineNumber: a[3], source: a[4] };
    const lvl = typeof d.level === 'string' ? ({ error: 3, warning: 2, log: 0, info: 0 })[d.level] ?? d.level : d.level;
    if (lvl >= 2) errors.push(`[console] ${d.source || ''}:${d.lineNumber || ''} ${d.message}`);
  });
  win.webContents.on('did-fail-load', (_e, c, m, u) => errors.push(`[load] ${c} ${m} ${u}`));
  win.webContents.on('render-process-gone', (_e, d) => errors.push(`[gone] ${JSON.stringify(d)}`));
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const step = async (label, code) => {
    try { const v = await js(code); console.log('  ' + label + ' -> ' + JSON.stringify(v)); return v; }
    catch (e) { console.log('  ' + label + ' FAILED: ' + e.message); throw e; }
  };

  /* ================= 1) login screen is clean + bright ================= */
  await win.loadFile(path.join(RENDERER, 'login.html'));
  await sleep(900);
  const loginState = await step('login page', `({
    hasParticles: !!document.querySelector('.fx'),
    hasSkip: !!document.getElementById('skipBtn'),
    hasBottle: !!document.getElementById('loginCard') || !!document.querySelector('.lc-bottle'),
    bodyBg: getComputedStyle(document.body).backgroundColor,
    cardBg: getComputedStyle(document.querySelector('.login-card')).backgroundColor,
    title: getComputedStyle(document.querySelector('.lc-word h1')).color
  })`);
  check('login has no particle canvas', loginState.hasParticles === false, loginState.hasParticles);
  check('login has no skip-intro button', loginState.hasSkip === false, loginState.hasSkip);
  check('login background is bright',
    (loginState.bodyBg.match(/\d+/g) || []).every((n) => Number(n) >= 220), loginState.bodyBg);
  await shot('v2-01-login');

  await step('wrong password rejected', `(() => {
    document.getElementById('username').value = 'admin';
    document.getElementById('password').value = 'nope';
    document.getElementById('loginForm').dispatchEvent(new Event('submit',{cancelable:true,bubbles:true}));
    return 'sent';
  })()`);
  await sleep(700);
  await step('error text', `document.getElementById('loginError').textContent`);

  /* ================= 2) login -> intro overlay plays ================= */
  await step('admin login', `(() => {
    document.getElementById('username').value = 'admin';
    document.getElementById('password').value = 'admin123';
    document.getElementById('loginForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    return 'submitted';
  })()`);
  await sleep(700);
  const introEarly = await step('intro overlay present', `(() => {
    const ov = document.querySelector('.intro-ov');
    return {
      exists: !!ov,
      bottle: !!(ov && ov.querySelector('.io-bottle')),
      canvas: !!(ov && ov.querySelector('.io-fx')),
      dashboard: document.getElementById('v-dashboard').classList.contains('active')
    };
  })()`);
  check('post-login dashboard is ready', introEarly.dashboard, introEarly);
  // a hidden window never ticks rAF/CSS animations, so pin the bottle to its
  // visible mid-frame purely so the screenshot can show the composition
  await step('pin intro frame for the capture', `(() => {
    const b = document.querySelector('.io-bottle');
    if (b) { b.className = 'io-bottle s-in'; b.style.animation = 'none'; b.style.opacity = '1'; }
    return 'pinned';
  })()`);
  await shot('v2-02-intro', 0, true);
  await sleep(1700);
  const introAfter = await step('intro finished', `({ overlay: !!document.querySelector('.intro-ov'), dashActive: document.getElementById('v-dashboard').classList.contains('active') })`);
  check('intro removes itself within ~2s', introAfter.overlay === false && introAfter.dashActive, introAfter);
  await shot('v2-03-dashboard');

  /* ================= 2b) independent printable templates ================= */
  await js(`document.querySelector('.nav-item[data-view=templates]').click()`);
  await sleep(600);
  const templateScreen = await step('template archive screen', `({
    active: document.getElementById('v-templates').classList.contains('active'),
    listed: document.getElementById('templateList').innerText.includes('اختبار قالب'),
    saveVisible: getComputedStyle(document.getElementById('btnTemplateSave')).display !== 'none'
  })`);
  check('template archive is reachable and populated', templateScreen.active && templateScreen.listed && templateScreen.saveVisible, templateScreen);
  const beforeTemplatePrint = dbMod.summary();
  await js(`document.querySelector('#templateList [data-template-print]').click()`);
  await sleep(500);
  const templatePreview = await step('template paper preview', `({
    shown: !!document.querySelector('.pv'),
    table: !!document.querySelector('.pv .template-print-table'),
    rows: document.querySelectorAll('.pv .template-print-table tbody tr').length,
    title: document.querySelector('.pv .doc-title h1') && document.querySelector('.pv .doc-title h1').textContent.trim()
  })`);
  check('saved template renders as a printable blank form', templatePreview.shown && templatePreview.table && templatePreview.rows === 6 && templatePreview.title === 'نموذج تجريبي محدّث', templatePreview);
  await js(`document.querySelector('.pv-bar .btn-ghost:last-child').click()`);
  await sleep(250);
  const afterTemplatePrint = dbMod.summary();
  check('printing a template does not create an operational record',
    beforeTemplatePrint.mainPieces === afterTemplatePrint.mainPieces
      && beforeTemplatePrint.moves === afterTemplatePrint.moves
      && beforeTemplatePrint.documents === afterTemplatePrint.documents);

  /* ================= 2c) financial years are ledger-derived ================= */
  await js(`document.querySelector('.nav-item[data-view=fiscal]').click()`);
  await sleep(600);
  const fiscalScreen = await step('financial year screen', `({
    active: document.getElementById('v-fiscal').classList.contains('active'),
    years: document.querySelectorAll('#fiscalYearsTbl tbody tr').length,
    openingHasItem: [...document.querySelectorAll('#fiscalOpeningTbl tbody tr')].some(row => row.innerText.includes('أمبولة منفوخة')),
    manageVisible: getComputedStyle(document.getElementById('btnFiscalRollover')).display !== 'none',
    oldFormGone: !document.getElementById('fiscalName') && !document.getElementById('btnFiscalSave')
  })`);
  check('financial year screen loads years and opening balances (V34 simple page)',
    fiscalScreen.active && fiscalScreen.years === 2 && fiscalScreen.openingHasItem && fiscalScreen.manageVisible && fiscalScreen.oldFormGone,
    fiscalScreen);
  await js(`document.getElementById('btnFiscalRollover').click()`);
  await sleep(800);
  const fiscalWizard = await step('rollover wizard', `({
    open: !!document.querySelector('.overlay .modal'),
    hasPartyChoice: !!document.querySelector('input[name="rollPartyMode"][value="zero"]'),
    hasItemsChoice: !!document.querySelector('input[name="rollOpeningMode"][value="zero"]'),
    mentionsNext: (document.querySelector('.overlay .modal-body') || {}).innerText?.includes('2028') || false
  })`);
  check('rollover wizard previews with independent company/customer choices',
    fiscalWizard.open && fiscalWizard.hasPartyChoice && fiscalWizard.hasItemsChoice && fiscalWizard.mentionsNext,
    fiscalWizard);
  await js(`(() => { const b = [...document.querySelectorAll('.overlay .modal-foot button')].find(x => x.textContent.includes('إلغاء')); if (b) b.click(); })()`);
  await sleep(400);
  await js(`document.querySelector('.nav-item[data-view=reports]').click()`);
  await sleep(500);
  await js(`document.querySelectorAll('#drPeriods .dr-chip').forEach(button => { if (button.textContent.trim() === 'السنة المالية') button.click(); })`);
  await sleep(400);
  const reportFiscalDates = await step('document report uses active fiscal dates', `({
    from: document.getElementById('drFrom').value,
    to: document.getElementById('drTo').value
  })`);
  check('document report fiscal filter follows the active period',
    reportFiscalDates.from === '2027-01-01' && reportFiscalDates.to === '2027-12-31', reportFiscalDates);
  await js(`document.querySelectorAll('#drPeriods .dr-chip').forEach(button => { if (button.textContent.trim() === 'كل الفترات') button.click(); })`);
  await js(`document.querySelector('.nav-item[data-view=daily]').click()`);
  await sleep(500);
  await js(`document.querySelectorAll('#dPeriods .dr-chip').forEach(button => { if (button.textContent.trim() === 'السنة المالية') button.click(); })`);
  await sleep(300);
  const dailyFiscalDates = await step('daily report uses active fiscal dates', `({
    from: document.getElementById('dFrom').value,
    to: document.getElementById('dTo').value
  })`);
  check('daily report fiscal filter follows the active period',
    dailyFiscalDates.from === '2027-01-01' && dailyFiscalDates.to === '2027-12-31', dailyFiscalDates);
  await js(`document.querySelectorAll('#dPeriods .dr-chip').forEach(button => { if (button.textContent.trim() === 'اليوم') button.click(); })`);

  /* ================= 3) items form: no default zeros + comma format ================= */
  await js(`document.querySelector('.nav-item[data-view=items]').click()`);
  await sleep(900);
  const itemsHead = await step('items header', `[...document.querySelectorAll('#itemsTbl thead th')].map(t=>t.textContent.trim())`);
  check('no "محجوز" anywhere in the DOM', !/(محجوز)/.test(await js('document.body.innerText')), 'checked');
  check('the items table has no held column at all',
    !itemsHead.some((h) => /محرز|محجوز/.test(h)) && itemsHead.indexOf('سليم') >= 0 && itemsHead.indexOf('تالف') >= 0, itemsHead);

  await js(`document.getElementById('btnAddItem').click()`);
  await sleep(700);
  const formProbe = await step('new item form defaults', `(() => {
    const m = document.querySelector('.modal');
    const nums = [...m.querySelectorAll('[data-num="1"]')];
    return {
      numericCount: nums.length,
      allEmpty: nums.every(n => n.value === ''),
      allPlaceholderZero: nums.every(n => n.placeholder === '0'),
      infoHints: [...m.querySelectorAll('.hint-txt')].map(h => h.textContent).filter(t => t.includes('معلوماتي'))
    };
  })()`);
  check('numeric fields start empty (no default 0)', formProbe.allEmpty && formProbe.numericCount >= 4, formProbe);
  check('carton/bag marked informational', formProbe.infoHints.length >= 2, formProbe.infoHints);

  await step('type 1200000 -> blur shows commas', `(() => {
    const m = document.querySelector('.modal');
    const n = m.querySelectorAll('[data-num="1"]')[0];
    n.focus(); n.value = '1200000';
    n.dispatchEvent(new Event('input', { bubbles: true }));
    n.blur();
    n.dispatchEvent(new Event('blur', { bubbles: true }));
    return n.value;
  })()`).then((v) => check('thousands separator applied on blur', String(v).includes(','), v));

  // cancel the form, then use the API for the rest
  await js(`document.querySelector('.modal .modal-foot .btn-ghost').click()`);
  await sleep(400);

  /* ================= 4) sale bigger than stock warns, then saves ================= */
  await js(`document.querySelector('.nav-item[data-view=transactions]').click()`);
  await sleep(900);
  const launcher = await step('colored document launcher without extra cards', `({
    tiles: document.querySelectorAll('#docKinds .kl-tile').length,
    oldRawCards: !!document.querySelector('#rawIssueStrip, .raw-strip, .raw-card'),
    animation: getComputedStyle(document.getElementById('v-transactions')).animationName
  })`);
  check('operations shows document tiles only, without the extra summaries',
    launcher.tiles > 0 && !launcher.oldRawCards, launcher);
  check('operations page emerges with the V12 layer animation', launcher.animation === 'pageEmergeV12', launcher.animation);
  const shortDocs = await step('oversized sale via db returns warnings', `(() => 1)()`);
  void shortDocs;
  const doc = dbMod.saveDocument({
    kind: 'sale', doc_date: '2026-10-30', party_id: cust.id, warehouse_id: main.id,
    invoice_value: '1,250,000', notes: 'اختبار رصيد سالب',
    lines: [{ item_id: AMPOULE, bucket: 'good', pieces: 6000, cartons: 0, bags: 0 }]
  });
  check('negative stock saved with a warning instead of blocking', Array.isArray(doc.warnings) && doc.warnings.length === 1, doc.warnings);
  const afterSale = dbMod.availablePieces(AMPOULE, 'good');
  check('balance went negative as expected', afterSale === -1000, afterSale);

  /* ================= 5) UI sale editor: warning modal appears ================= */
  await step('items visible to the renderer', `SamDB.call('listItems','').then(r => r.map(i => [i.code, i.name, i.is_active, i.base_unit]))`);
  await js(`document.getElementById('btnNewDoc').click()`);
  await sleep(900);
  await step('switch the editor to مبيعات', `(() => {
    const picker = [...document.querySelectorAll('.modal.picker')].pop();
    const card = [...picker.querySelectorAll('.kind-card')].find(c => (c.querySelector('.kc-name')||{}).textContent === 'مبيعات');
    if (!card) return 'no-card';
    card.click();
    return card.querySelector('.kc-name').textContent.trim();
  })()`);
  const documentStyle = await step('document identity and type sizing', `(() => {
    const ed = [...document.querySelectorAll('.modal.editor')].pop();
    const name = ed && ed.querySelector('.ed-name-shine');
    const probe = ed && ed.querySelector('.ed-cell input');
    return {
      name: name && name.textContent.trim(),
      titleFont: name && getComputedStyle(name).fontSize,
      shine: name && getComputedStyle(name, '::after').animationName,
      fieldFont: probe && getComputedStyle(probe).fontSize
    };
  })()`);
  check('open document clearly names its kind and has a moving highlight',
    documentStyle.name === 'مبيعات' && documentStyle.shine === 'docNameShine', documentStyle);
  check('document form fields use readable text',
    parseFloat(documentStyle.fieldFont) >= 13, documentStyle.fieldFont);
  const pickCombo = (query) => `(() => {
    const ed = [...document.querySelectorAll('.modal.editor')].pop();
    const host = ${JSON.stringify(query)};
    // V4: a line carries three combos (item, warehouse, destination), so each
    // one is found by its own cell, not by its position in the list.
    const inp = host === 'party'
      ? ed.querySelector('.party-cell .combo-input')
      : (host === 'wh'
        ? ed.querySelector('.lines-tbl tbody tr td.wh-c .combo-input')
        : ed.querySelector('.lines-tbl tbody tr td.item-c .combo-input'));
    if (!inp) return -1;
    inp.focus();
    inp.value = host === 'party' ? 'موزع' : (host === 'wh' ? 'المخزن' : 'أمبولة');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    const pop = [...document.querySelectorAll('.combo-pop')].filter(x => x.style.display !== 'none').pop();
    return pop ? pop.querySelectorAll('.combo-opt').length : 0;
  })()`;
  const pickTop = () => `(() => {
    const pop = [...document.querySelectorAll('.combo-pop')].filter(x => x.style.display !== 'none').pop();
    if (!pop) return 'no-pop';
    pop.querySelector('.combo-opt').click();
    return 'picked';
  })()`;
  await step('type into the party combo', pickCombo('party'));
  await sleep(300);
  await step('pick the party', pickTop());
  await sleep(300);
  await step('type into the item combo', pickCombo('item'));
  await sleep(300);
  await step('pick the item', pickTop());
  await sleep(400);
  await step('type into the line warehouse combo', pickCombo('wh'));
  await sleep(300);
  await step('pick the warehouse', pickTop());
  await sleep(700);
  const availRead = await step('availability + unit chip after picking', `(() => {
    const ed = [...document.querySelectorAll('.modal.editor')].pop();
    return {
      avail: ed.querySelector('.avail').textContent,
      lowClass: ed.querySelector('.avail').className,
      unit: ed.querySelector('.unit-chip') ? ed.querySelector('.unit-chip').textContent : null
    };
  })()`);
  check('unit chip shows the picked item base unit', availRead.unit === 'حبة', availRead);
  check('available column resolved', availRead.avail !== '—', availRead);

  await step('set a quantity bigger than stock', `(() => {
    const ed = [...document.querySelectorAll('.modal.editor')].pop();
    const qty = ed.querySelector('.lines-tbl tbody [data-num="1"]');
    qty.focus(); qty.value = '999999';
    qty.dispatchEvent(new Event('input', { bubbles: true }));
    qty.blur();
    qty.dispatchEvent(new Event('blur', { bubbles: true }));
    return { value: qty.value, low: ed.querySelector('.avail').className };
  })()`);
  await sleep(400);
  const ampBefore = dbMod.availablePieces(AMPOULE, 'good');
  // V3: an external invoice number is mandatory, so the editor refuses to
  // save without it — the harness has to fill it like a real user would.
  await step('fill the external invoice number', `(() => {
    const ed = [...document.querySelectorAll('.modal.editor')].pop();
    const inp = [...ed.querySelectorAll('input')].find(i => /رقم الفاتورة/.test(i.placeholder || ''));
    if (!inp) return 'no invoice-number field';
    inp.focus(); inp.value = 'EXT-1001';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return inp.value;
  })()`);
  await sleep(250);
  await step('click save', `[...document.querySelectorAll('.modal.editor')].pop().querySelector('.modal-foot .btn-primary').click()`);
  await sleep(900);
  const warnUi = await step('warning dialog shown', `(() => {
    const m = [...document.querySelectorAll('.modal.info')].pop();
    return { present: !!m, title: m ? m.querySelector('h3').textContent : null, body: m ? m.textContent.replace(/\\s+/g, ' ').slice(0, 200) : null };
  })()`);
  check('insufficient stock raises a confirm dialog, not an error', warnUi.present && /غير كاف/.test(warnUi.title || ''), warnUi.title);
  check('dialog names the item and the negative result', /999,999|999999/.test(warnUi.body || '') && /-/.test(warnUi.body || ''), warnUi.body);
  await shot('v2-04-negative-stock-warning');
  await step('confirm and continue', `(() => {
    const m = [...document.querySelectorAll('.modal.info')].pop();
    [...m.querySelectorAll('.modal-foot .btn')].find(b => /متابعة/.test(b.textContent)).click();
    return 'confirmed';
  })()`);
  await sleep(1400);
  const ampAfter = dbMod.availablePieces(AMPOULE, 'good');
  check('saving after the warning wrote the document', ampAfter === ampBefore - 999999, [ampBefore, ampAfter]);
  const uiDocCount = await step('document list refreshed with the new sale', `document.querySelectorAll('#docsTbl tbody tr').length`);
  check('the sale appears in the grid', uiDocCount >= 2, uiDocCount);
  await shot('v2-05-after-negative-sale');

  /* ================= 6) invoice value: empty + grouped + YER ================= */
  const invUi = await step('invoice value field', `(() => {
    const ed = [...document.querySelectorAll('.modal.editor')].pop();
    return 'gone';
  })()`);
  void invUi;
  await js(`document.getElementById('btnNewDoc').click()`);
  await sleep(800);
  await js(`(() => {
    const card = [...document.querySelectorAll('.modal.picker .kind-card')]
      .find(c => (c.querySelector('.kc-name') || {}).textContent === 'مبيعات');
    if (card) card.click();
  })()`);
  await sleep(800);
  const invProbe = await step('invoice value props', `(() => {
    const ed = [...document.querySelectorAll('.modal.editor')].pop();
    const cells = [...ed.querySelectorAll('.ed-cell')];
    const cell = cells.find(c => /قيمة الفاتورة/.test(c.querySelector('label').textContent));
    const inp = cell.querySelector('input');
    return { label: cell.querySelector('label').textContent, empty: inp.value === '', placeholder: inp.placeholder, affix: cell.querySelector('.affix-txt') ? cell.querySelector('.affix-txt').textContent : null };
  })()`);
  check('invoice value starts empty with 0 placeholder', invProbe.empty && invProbe.placeholder === '0', invProbe);
  check('invoice value shows the currency', /ريال/.test(invProbe.affix || '') && /ريال/.test(invProbe.label), invProbe);
  await js(`[...document.querySelectorAll('.modal.editor')].pop().querySelector('.modal-foot .btn-ghost:last-of-type').click()`);
  await sleep(300);

  /* ================= gate forms: name the supplier / customer ================= */
  for (const [kind, label, query, expectedParty, requiredField] of [
    ['gate_in', 'اسم المورد / الجهة', 'مورد البوابة للاختبار', 'مورد البوابة للاختبار', 'اسم المورد / الجهة'],
    ['gate_out', 'اسم العميل / الجهة', 'موزع الرياض', 'موزع الرياض', 'اسم العميل / الجهة']
  ]) {
    await js(`document.getElementById('btnNewDoc').click()`);
    await sleep(350);
    await js(`document.querySelector('.modal.picker .kind-card[data-kind=${kind}]').click()`);
    await sleep(500);
    const partyField = await step(`${kind} party field`, `(() => {
      const cell = [...document.querySelectorAll('.modal.editor .party-cell')].pop();
      const input = cell && cell.querySelector('.combo-input');
      if (!input) return { display: 'missing', label: '' };
      input.focus();
      input.value = ${JSON.stringify(query)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { display: getComputedStyle(cell).display, label: cell.querySelector('.field-txt').textContent.trim() };
    })()`);
    await sleep(300);
    const partyOptions = await step(`${kind} party search`, `(() => {
      const pop = [...document.querySelectorAll('.combo-pop')].filter(p => p.style.display !== 'none').pop();
      return pop ? [...pop.querySelectorAll('.combo-opt')].map(o => o.textContent.replace(/\\s+/g, ' ').trim()) : [];
    })()`);
    check(`${kind} exposes the correct party field`, partyField.display !== 'none' && partyField.label === label, partyField);
    check(`${kind} offers its matching party`, partyOptions.some((text) => text.includes(expectedParty)), partyOptions);
    await js(`document.querySelector('.modal.editor [data-act=save]').click()`);
    await sleep(100);
    const missingParty = await js(`document.querySelector('.modal.editor .form-err').textContent`);
    check(`${kind} requires a party name before saving`, missingParty.includes(requiredField), missingParty);
    await js(`document.querySelector('.modal.editor [data-act=cancel]').click()`);
    await sleep(250);
  }

  /* ================= 7) tolling: customer material + scrap register ================= */
  const stockBeforeTolling = dbMod.totalStockReport({ itemId: AMPOULE, includeZero: true }).rows[0];
  const tol = dbMod.saveTolling({
    doc_date: '2026-10-30', party_id: cust.id, raw_item_id: AMPOULE, warehouse_id: main.id,
    pieces_in: 4000, bags_in: 10, note: 'نفخ للغير'
  });
  check('tolling order numbered', /^TOL-/.test(tol.doc_no), tol.doc_no);
  const prodReceipt = dbMod.saveDocument({
    kind: 'prod_receipt', doc_date: '2026-10-30', party_id: cust.id, warehouse_id: main.id,
    batch_id: tol.id, notes: 'استلام إنتاج نفخ العميل',
    lines: [
      { item_id: AMPOULE, warehouse_id: main.id, bucket: 'good', pieces: 3000 },
      { item_id: AMPOULE, warehouse_id: main.id, bucket: 'defect', pieces: 600 }
    ]
  });
  const tollingProgress = dbMod.getTolling(tol.id);
  check('production receipt updates tolling progress',
    tollingProgress.producedGood === 3000 && tollingProgress.producedDefect === 600,
    [tollingProgress.producedGood, tollingProgress.producedDefect]);
  const scrapRows = dbMod.listScrap({});
  check('defect written to scrap_movements with is_customer=1', scrapRows.length === 1 && scrapRows[0].is_customer === 1 && scrapRows[0].pieces === 600,
    scrapRows.map((s) => [s.pieces, s.is_customer, s.partyName]));
  check('tolling moves tagged is_customer', dbMod.reportQuery({ buckets: ['good', 'defect'], onlyCustomer: true }).rows.length >= 3,
    dbMod.reportQuery({ buckets: ['good', 'defect'], onlyCustomer: true }).rows.map((r) => [r.docType, r.delta]));
  const stockAfterTolling = dbMod.totalStockReport({ itemId: AMPOULE, includeZero: true }).rows[0];
  check('total stock includes and separates customer-owned tolling stock',
    stockAfterTolling.customerTotal - stockBeforeTolling.customerTotal === 7600 &&
      stockAfterTolling.factoryTotal === stockBeforeTolling.factoryTotal &&
      stockAfterTolling.good - stockBeforeTolling.good === 7000 &&
      stockAfterTolling.defect - stockBeforeTolling.defect === 600,
    [stockBeforeTolling, stockAfterTolling]);

  await js(`document.querySelector('.nav-item[data-view=production]').click()`);
  await sleep(1200);
  await js(`document.querySelector('#prodTabs .tab[data-tab=tolling]').click()`);
  await sleep(800);
  await step('tolling table row', `[...document.querySelectorAll('#tollingTbl tbody tr')].map(t=>[t.children[1].textContent.trim(), t.children[3].textContent.trim(), t.children[5].textContent.trim(), t.children[6].textContent.trim(), t.children[7].textContent.trim()])`);
  await js(`document.getElementById('btnNewTolling').click()`);
  await sleep(900);
  await shot('v2-05b-tolling-form');
  await step('close tolling form', `(() => {
    const m = [...document.querySelectorAll('.modal')].pop();
    const btn = [...m.querySelectorAll('.modal-foot .btn')].find(b => /إلغاء/.test(b.textContent));
    if (btn) btn.click();
    return 'closed';
  })()`);
  await sleep(400);
  await js(`document.querySelector('#prodTabs .tab[data-tab=scrap]').click()`);
  await sleep(700);
  const scrapShot = await step('scrap table', `[...document.querySelectorAll('#scrapTbl tbody tr')].map(t=>[t.children[2].textContent.trim(), t.children[3].textContent.trim(), t.children[5].textContent.trim()])`);
  check('scrap register renders the customer-owned row', /العميل|موزع/.test(JSON.stringify(scrapShot)), scrapShot);
  await shot('v2-05-scrap-register');

  /* ================= 8) production: bag fractions ================= */
  const rec = dbMod.saveReceipt({
    doc_date: '2026-10-30', raw_item_id: AMPOULE, carton_no: 'C-01', carton_pieces: 5000,
    bags_used: 250, note: 'اختبار الكسر',
    lines: [{ item_id: AMPOULE, bags_used: 250, breaks: 100, defect_cans: 40, defect_ampoules: 20 }]
  });
  // 250 bags x 20 units - 100 breaks = 4900 good, computed by the server too
  check('good pieces auto-computed from bags and breaks', rec.lines[0].good === 4900, rec.lines.map((l) => [l.good, l.bags_used, l.breaks]));
  check('shortage/surplus derived from the produced total', rec.produced_total === 4960 && rec.shortage === 40 && rec.surplus === 0,
    [rec.produced_total, rec.shortage, rec.surplus]);

  await js(`document.querySelector('#prodTabs .tab[data-tab=prodreceipts]').click()`);
  await js(`document.getElementById('btnNewReceipt').click()`);
  await sleep(900);
  const autoGood = await step('bag fractions auto-fill good in the UI', `(() => {
    const ed = [...document.querySelectorAll('.modal.editor')].pop();
    const inp = ed.querySelector('.lines-tbl .combo-input');
    inp.focus(); inp.value = 'أمبولة';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    const pop = [...document.querySelectorAll('.combo-pop')].filter(x => x.style.display !== 'none').pop();
    return { opts: pop ? pop.querySelectorAll('.combo-opt').length : 0, items: ed.querySelectorAll('.combo-input').length };
  })()`);
  await sleep(400);
  await step('pick product then bags + breaks', `(() => {
    const ed = [...document.querySelectorAll('.modal.editor')].pop();
    [...document.querySelectorAll('.combo-pop')].filter(x => x.style.display !== 'none').pop().querySelector('.combo-opt').click();
    const nums = [...ed.querySelectorAll('.lines-tbl tbody [data-num="1"]')];
    const set = (n, v) => { n.focus(); n.value = String(v); n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('blur', { bubbles: true })); };
    set(nums[0], 100); // bags
    set(nums[1], 30);  // breaks
    return { good: nums[2].value, unit: ed.querySelector('.unit-chip') ? ed.querySelector('.unit-chip').textContent : null };
  })()`).then((v) => check('UI computed good = 100 bags x 20 - 30 breaks = 1970', v.good === '1,970', v));
  await shot('v2-06-production-bag-fractions');
  await step('close receipt editor', `[...document.querySelectorAll('.modal.editor')].pop().querySelector('.modal-foot .btn-ghost:last-of-type').click()`);
  await sleep(400);

  /* ================= 9) production archive page retired ================= */
  const before = dbMod.summary().mainPieces;
  dbMod.saveArchive({ doc_date: '2026-10-29', shift: 'نهارية', machine: 'خط 2', raw_item_id: AMPOULE, product_item_id: AMPOULE, cartons: 12, bags: 5, good: 900, defect: 40, note: 'يوم سابق' });
  const afterArchive = dbMod.summary().mainPieces;
  check('legacy archive rows remain stored and never touch stock',
    dbMod.listArchive().length === 1 && before === afterArchive, [before, afterArchive]);
  await js(`document.querySelector('.nav-item[data-view=production]').click()`);
  await sleep(700);
  const prodTabs = await step('production tabs after removing the archive page',
    `[...document.querySelectorAll('#prodTabs .tab')].map(t => t.textContent.trim())`);
  check('the retired archive page is gone from production',
    Array.isArray(prodTabs) && !prodTabs.some((t) => /أرشيف/.test(t)) && prodTabs.length >= 1, prodTabs);
  await shot('v2-07-production-no-archive');

  /* ================= 10) تقارير المستندات (V9 — حلّت محل مركز التقارير) ================= */
  await js(`document.querySelector('.nav-item[data-view=daily]').click()`);
  await sleep(900);
  await step('run daily report without the per-item unit breakdown', `SamDaily.run().then(() => 'ran')`);
  await sleep(900);
  const dailyUnits = await step('daily totals keep only the per-unit totals', `(() => {
    const box = document.getElementById('dUnitTotals');
    return {
      text: box.innerText.replace(/\\s+/g, ' ').slice(0, 600),
      itemLines: box.querySelectorAll('.dr-unit-detail').length,
      cards: box.querySelectorAll('.dr-tot.unit').length
    };
  })()`);
  check('daily totals list each unit without the per-item breakdown',
    dailyUnits.itemLines === 0 && dailyUnits.cards > 0 && /كيس/.test(dailyUnits.text) && /حبة/.test(dailyUnits.text) && !/أمبولة منفوخة/.test(dailyUnits.text), dailyUnits);
  const dailyPrint = await step('daily paper keeps the unit totals only', `SamDaily.sheetSpec().bodyHtml`);
  const printUnitBlock = (dailyPrint.match(/<div class="dr-unit-summary"[\s\S]*$/) || [''])[0];
  check('daily print sheet lists unit totals without the per-item breakdown',
    /كيس/.test(printUnitBlock) && !/أمبولة منفوخة/.test(printUnitBlock) && !/<small/.test(printUnitBlock), printUnitBlock.slice(-600));
  const customUnit = await step('custom unit conversion keeps the base-unit name',
    `SamUnits.describeQuantity({ base_unit: 'جرام', unit_label: 'كيلو', unit_pieces: 1000 }, 2030)`);
  check('custom unit total shows its remainder in the chosen base unit',
    customUnit === '2 كيلو + 30 جرام', customUnit);

  await js(`document.querySelector('.nav-item[data-view=reports]').click()`);
  await sleep(1600);
  await step('run the document reports', `window.SamDocReports.run().then(() => 'ran')`);
  await sleep(1500);
  const winProbe = await step('the reports screen is up', `(() => ({
    kinds: document.querySelectorAll('#drKinds .dr-kind').length,
    rows: document.querySelectorAll('#drTbl tbody tr.dr-row').length,
    actions: [...document.querySelectorAll('#v-reports .view-actions .btn')].map(b => b.textContent.trim())
  }))()`);
  check('the reports screen offers all report kinds', winProbe && winProbe.kinds === 14, winProbe);
  check('the screen carries the export / print actions',
    winProbe && winProbe.actions.some((a) => /Excel/.test(a)) && winProbe.actions.some((a) => /طباعة/.test(a)), winProbe && winProbe.actions);
  const quantityReport = await step('document report unit details', `(() => {
    const header = [...document.querySelectorAll('#drTbl thead th')].findIndex(x => /تفصيل الكمية بالوحدات/.test(x.textContent));
    const row = [...document.querySelectorAll('#drTbl tbody tr')].find(x => /أمبولة منفوخة/.test(x.innerText));
    const cell = row && header >= 0 ? row.children[header] : null;
    return {
      header: header >= 0,
      row: !!row,
      value: cell ? cell.innerText.replace(/\\s+/g, ' ').trim() : '',
      panels: document.querySelectorAll('#v-reports .dr-unit-panel').length
    };
  })()`);
  check('document report details show pack counts plus remainder',
    quantityReport.header && /كرتون/.test(quantityReport.value) && /كيس/.test(quantityReport.value), quantityReport);
  check('the aggregate unit panel is gone from the report screen',
    quantityReport.panels === 0, quantityReport);
  const reportExcel = await step('Excel report carries the unit detail',
    `(() => { const x = SamDocReports.excelSpec(); const r = x.rows.find(row => /أمبولة منفوخة/.test(row.itemName || '')); return { column: x.columns.some(c => /تفصيل الكمية/.test(c.header)), value: r ? r.unitBreakdown : '' }; })()`);
  check('Excel export includes the named unit breakdown',
    reportExcel.column && /كيس/.test(reportExcel.value), reportExcel);

  const buckets = await step('bucket checkboxes default', `[...document.querySelectorAll('#drBuckets .col-check')].map(l => [l.textContent.trim(), l.querySelector('input').checked])`);
  check('only Good ticked by default', JSON.stringify(buckets) === JSON.stringify([['سليم', true], ['تالف', false]]), buckets);
  await step('widen the report period to cover the harness history', `(() => {
    const b = [...document.querySelectorAll('#drPeriods .dr-chip')].find(x => /كل الفترات/.test(x.textContent));
    if (b) b.click();
    return 'widened';
  })()`);
  await sleep(1500);
  const rep1 = await step('good-only report', `({ count: document.querySelectorAll('#drTbl tbody tr.dr-row').length, foot: document.getElementById('drTotals').textContent.replace(/\\s+/g,' ').slice(0,180) })`);
  check('report ran and shows rows', rep1.count > 0, rep1.count);
  check('the totals box carries the money and the units', /قيمة الفواتير/.test(rep1.foot) && /ريال/.test(rep1.foot), rep1.foot);
  await shot('v2-08-report-good-only');

  await shot('v2-08b-report-grid');
  // tick Defect -> the rows follow the buckets, the totals follow the rows
  await step('tick defect', `(() => {
    [...document.querySelectorAll('#drBuckets input')].forEach(cb => { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); });
    return 'ticked';
  })()`);
  await sleep(1600);
  const rep2 = await step('all-buckets report', `({ count: document.querySelectorAll('#drTbl tbody tr.dr-row').length })`);
  check('adding buckets never loses rows', rep2.count >= rep1.count, [rep1.count, rep2.count]);

  await step('hide a column', `(() => {
    const lab = [...document.querySelectorAll('#drCols .col-check')].find(l => /ملاحظة/.test(l.textContent));
    const cb = lab && lab.querySelector('input');
    if (cb) { cb.checked = false; cb.dispatchEvent(new Event('change', { bubbles: true })); }
    return 'hidden';
  })()`);
  await sleep(1300);
  const headsAfter = await step('the heads after hiding the column', `[...document.querySelectorAll('#drTbl thead th')].map(t => t.textContent.trim())`);
  check('the hidden column is gone from the table', !/ملاحظة/.test(headsAfter.join('|')), headsAfter);

  await step('select automatic page orientation', `(() => {
    const b = document.querySelector('#drPaper [data-orient="auto"]');
    if (b) b.click();
    return !!b;
  })()`);
  const autoOrientation = await step('wide report chooses landscape automatically',
    `SamDocReports.sheetOpts().landscape`);
  check('wide reports use landscape paper without hiding chosen columns', autoOrientation === true, autoOrientation);

  await step('print report to preview', `(() => { document.getElementById('btnDocPrint').click(); return 'clicked'; })()`);
  await sleep(1600);
  const pv = await step('print sheet structure', `(() => {
    const s = [...document.querySelectorAll('.pv .sheet')].pop();
    if (!s) return { present: false };
    const meta = [...s.querySelectorAll('.doc-meta .m-item')].map(n => n.textContent.replace(/\\s+/g,' ').trim());
    return {
      present: true,
      landscape: s.classList.contains('landscape'),
      title: s.querySelector('.doc-title h1').textContent,
      meta,
      signatures: [...s.querySelectorAll('.sig .nm')].map(n => n.textContent),
      wm: s.querySelector('.wm').textContent,
      wmColor: getComputedStyle(s.querySelector('.wm')).color,
      sheetFont: getComputedStyle(s).fontSize,
      tableFont: getComputedStyle(s.querySelector('table.tbl td')).fontSize,
      tableGeometry: (() => {
        const table = s.querySelector('table.tbl');
        const rect = table.getBoundingClientRect();
        return {
          clientWidth: table.clientWidth,
          scrollWidth: table.scrollWidth,
          tableWidth: Math.round(rect.width),
          sheetWidth: Math.round(s.getBoundingClientRect().width),
          sheetClientWidth: s.clientWidth,
          overflowingCells: [...table.querySelectorAll('th,td')].map((cell, index) => {
            const style = getComputedStyle(cell);
            return {
              index,
              text: cell.innerText.replace(/\s+/g, ' ').trim().slice(0, 40),
              clientWidth: cell.clientWidth,
              scrollWidth: cell.scrollWidth,
              whiteSpace: style.whiteSpace,
              overflowWrap: style.overflowWrap,
              wordBreak: style.wordBreak
            };
          }).filter((cell) => cell.scrollWidth > cell.clientWidth + 2).slice(0, 5)
        };
      })(),
      unitPanels: s.querySelectorAll('.dr-unit-panel').length,
      rowText: (s.querySelector('table.tbl tbody') || {}).innerText || ''
    };
  })()`);
  check('print preview renders the premium sheet', pv.present === true, pv.present);
  check('wide report table fits its landscape sheet',
    pv.landscape === true && pv.tableGeometry.scrollWidth <= pv.tableGeometry.clientWidth + 2,
    [pv.landscape, pv.tableGeometry]);
  check('print preview uses the enlarged matching paper and table sizes',
    parseFloat(pv.sheetFont) >= 15 && parseFloat(pv.tableFont) >= 14, [pv.sheetFont, pv.tableFont]);
  check('print preview has no aggregate unit panel',
    pv.unitPanels === 0 && /أمبولة منفوخة/.test(pv.rowText) && /كيس/.test(pv.rowText),
    [pv.unitPanels, pv.rowText.slice(0, 160)]);
  check('centred meta holds the period and the totals', pv.meta && pv.meta.length >= 4, pv.meta);
  check('a report is not signed unless the customer asks', JSON.stringify(pv.signatures) === JSON.stringify([]), pv.signatures);
  const wmAlpha = Number((pv.wmColor.match(/([\d.]+)\)\s*$/) || [0, 1])[1]);
  check('watermark is subtle', /775158678/.test(pv.wm) && wmAlpha <= 0.08, [pv.wm, pv.wmColor]);
  await step('layer census at print preview', `({
    previews: document.querySelectorAll('.pv').length,
    editors: document.querySelectorAll('.modal.editor').length,
    overlays: document.querySelectorAll('.overlay').length,
    pvZ: (() => { const p = document.querySelector('.pv'); return p ? getComputedStyle(p).zIndex + '/' + getComputedStyle(p).display : null; })(),
    pvBox: (() => { const p = document.querySelector('.pv'); return p ? JSON.stringify(p.getBoundingClientRect()) : null; })(),
    pvStyle: (() => { const p = document.querySelector('.pv'); if (!p) return null; const c = getComputedStyle(p); return [c.position, c.inset, c.opacity, c.visibility, c.transform, c.filter].join(' | '); })(),
    pvParent: (() => { const p = document.querySelector('.pv'); return p ? p.parentElement.className + '#' + p.parentElement.id : null; })(),
    topAtCenter: (() => { const e = document.elementFromPoint(innerWidth / 2, innerHeight / 2); let n = e; const chain = []; while (n && chain.length < 5) { chain.push(n.tagName + '.' + (n.className || '').toString().split(' ')[0]); n = n.parentElement; } return chain.join(' < '); })(),
    anims: (() => {
      const one = (sel) => { const n = document.querySelector(sel); if (!n) return null; return { op: getComputedStyle(n).opacity, anims: n.getAnimations().map((a) => [a.animationName, a.playState, a.currentTime, a.effect.getTiming().fill].join(':')) }; };
      return { pv: one('.pv'), overlay: one('.overlay') };
    })()
  })`);
  await shot('v2-09-print-report');
  await step('close preview', `[...document.querySelectorAll('.pv')].pop().querySelector('.pv-bar .btn-ghost').click()`);
  await sleep(400);

  /* ================= 11) gate pass + invoice printing ================= */
  const saleDoc = dbMod.listDocuments({ kind: 'sale' })[0];
  await step('open gate pass preview', `SamDocs.printPermits(${saleDoc.id})`);
  await sleep(1200);
  const gp = await step('gate pass fields', `(() => {
    const s = [...document.querySelectorAll('.pv .sheet')].pop();
    return {
      title: s.querySelector('.doc-title h1').textContent,
      meta: [...s.querySelectorAll('.doc-meta .m-item')].map(n => n.textContent.replace(/\\s+/g,' ').trim()),
      sigs: [...s.querySelectorAll('.sig .nm')].map(n => n.textContent),
      hasPriceWords: /سعر|قيمة|ريال/.test(s.textContent),
      driverField: /اسم السائق/.test(s.textContent)
    };
  })()`);
  check('gate pass titled and centred', /تصريح خروج/.test(gp.title || '') && gp.meta.length >= 4, gp);
  check('gate pass provides a driver-name field', gp.driverField, gp.driverField);
  check('gate pass shows no prices', gp.hasPriceWords === false, gp.hasPriceWords);
  await shot('v2-10-gate-pass');
  await step('close preview', `[...document.querySelectorAll('.pv')].pop().querySelector('.pv-bar .btn-ghost').click()`);
  await sleep(300);

  /* ================= 12) real xlsx export ================= */
  const ExcelJS = require('exceljs');
  const xlsxDir = path.join(ROOT, '.tmp', 'xlsx8');
  fs.mkdirSync(xlsxDir, { recursive: true });
  const file = path.join(xlsxDir, 'v2-report.xlsx');
  const res = dbMod.reportQuery({ buckets: ['good', 'defect', 'held'], byLocation: true });
  await xlsx.writeWorkbook({
    filePath: file,
    sheetName: 'حركة المخزون',
    title: 'تقرير حركة المخزون',
    subtitle: 'SAM Management System — 775158678',
    meta: [['عدد الأسطر', String(res.totals.rows)], ['الحالات', res.totals.bucketLabels.join(' + ')]],
    columns: [
      { header: 'التاريخ', key: 'createdAt' },
      { header: 'رقم المستند', key: 'docNo' },
      { header: 'الصنف', key: 'itemName' },
      { header: 'الحالة', key: 'bucket' },
      { header: 'وارد', key: 'inQty', num: true },
      { header: 'صادر', key: 'outQty', num: true },
      { header: 'صافي الحركة', key: 'delta', num: true },
      { header: 'الرصيد المتحرك', key: 'movingBalance', num: true }
    ],
    rows: res.rows,
    totals: [{ key: 'delta', value: res.totals.qty }, { key: 'inQty', value: res.rows.reduce((a, r) => a + r.inQty, 0) }]
  });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const headRow = ws.getRow(6);
  const bodyRow = ws.getRow(7);
  const numericCell = bodyRow.getCell(7);
  check('xlsx file written', fs.statSync(file).size > 5000, fs.statSync(file).size);
  check('numbers are real numeric cells with #,##0', numericCell.type === 2 && numericCell.numFmt === '#,##0', [numericCell.type, numericCell.numFmt]);
  check('header row branded', headRow.getCell(1).value === 'التاريخ' && headRow.getCell(1).fill.fgColor.argb === '2563EB', headRow.getCell(1).value);
  check('sheet is right-to-left', ws.views[0].rightToLeft === true, ws.views[0]);
  check('column widths auto-sized', ws.columns.slice(0, 3).every((c) => c.width >= 9), ws.columns.map((c) => Math.round(c.width)));
  check('totals row present and numeric', typeof ws.lastRow.getCell(7).value === 'number', ws.lastRow.getCell(7).value);

  /* ================= 13) hangars screen + keyboard shortcuts ================= */
  await js(`document.querySelector('.nav-item[data-view=warehouses]').click()`);
  await sleep(900);
  const whScreen = await step('hangars screen', `({
    title: document.getElementById('tbTitle').textContent,
    heads: [...document.querySelectorAll('#whTbl thead th')].map(t => t.textContent.trim()),
    rows: document.querySelectorAll('#whTbl tbody tr').length
  })`);
  check('warehouses screen named المخازن', /المخازن/.test(whScreen.title), whScreen.title);
  await shot('v2-11-hangars');

  const shortcuts = await step('Ctrl+N on the hangars screen', `(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }));
    return 'sent';
  })()`);
  void shortcuts;
  await sleep(700);
  const hangarForm = await step('hangar form opened by Ctrl+N', `(() => {
    const m = document.querySelector('.modal');
    return { any: !!m, editor: !!document.querySelector('.modal.editor'), title: m ? m.querySelector('h3').textContent : null };
  })()`);
  check('Ctrl+N opens the screen-specific "new" form', hangarForm.any === true && /مخزن/.test(hangarForm.title || ''), hangarForm);
  await step('Esc closes it', `(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return 'sent';
  })()`);
  await sleep(500);
  check('Esc closes the modal', await js(`!document.querySelector('.modal')`));

  await js(`document.querySelector('.nav-item[data-view=transactions]').click()`);
  await sleep(900);
  await step('Ctrl+N on the transactions screen', `(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }));
    return 'sent';
  })()`);
  await sleep(700);
  const afterCtrlN = await step('document type picker opened by Ctrl+N', `!!document.querySelector('.modal.picker')`);
  check('Ctrl+N opens the document type picker on the operations screen', afterCtrlN === true, afterCtrlN);
  const escWorks = await step('Esc closes it', `(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return 'sent';
  })()`);
  void escWorks;
  await sleep(600);
  check('Esc closes the document type picker', await js(`!document.querySelector('.modal')`));

  /* ================= 14) hard delete still reverses everything ================= */
  const beforeDel = dbMod.availablePieces(AMPOULE, 'good');
  dbMod.deleteDocument(saleDoc.id);
  const afterDel = dbMod.availablePieces(AMPOULE, 'good');
  check('hard delete reversed the sale exactly', afterDel - beforeDel === saleDoc.totalPieces, [beforeDel, afterDel, saleDoc.totalPieces]);
  dbMod.deleteDocument(prodReceipt.id);
  check('deleting a production receipt removes its scrap register entries', dbMod.listScrap({}).length === 0, dbMod.listScrap({}).length);
  const tolBefore = dbMod.availablePieces(AMPOULE, 'good');
  dbMod.deleteTolling(tol.id);
  check('deleting a tolling order removes its customer moves too',
    dbMod.reportQuery({ buckets: ['good', 'defect'], onlyCustomer: true }).rows.length === 0,
    dbMod.reportQuery({ buckets: ['good', 'defect'], onlyCustomer: true }).rows.length);
  void tolBefore;

  const dateDoc = dbMod.saveDocument({
    kind: 'adjustment', external_no: 'DATE-KEEP', doc_date: '2026-11-07', warehouse_id: main.id,
    lines: [{ item_id: AMPOULE, warehouse_id: main.id, bucket: 'good', pieces: 10, sign: 1 }]
  });
  const stockBeforeEdit = dbMod.availablePieces(AMPOULE, 'good');
  dbMod.saveDocument({
    id: dateDoc.id, kind: 'adjustment', external_no: 'DATE-KEEP', warehouse_id: main.id,
    lines: [{ item_id: AMPOULE, warehouse_id: main.id, bucket: 'good', pieces: 15, sign: 1 }]
  });
  const editedDateDoc = dbMod.getDocument(dateDoc.id);
  check('editing without a date preserves the original document date', editedDateDoc.doc_date === '2026-11-07', editedDateDoc.doc_date);
  check('editing a document replaces its stock effect instead of duplicating it',
    dbMod.availablePieces(AMPOULE, 'good') - stockBeforeEdit === 5,
    dbMod.availablePieces(AMPOULE, 'good') - stockBeforeEdit);

  const sortLate = dbMod.saveDocument({
    kind: 'adjustment', external_no: 'SORT-01', doc_date: '2026-11-03', warehouse_id: main.id,
    lines: [{ item_id: AMPOULE, warehouse_id: main.id, bucket: 'good', pieces: 1, sign: 1 }]
  });
  const sortEarly = dbMod.saveDocument({
    kind: 'adjustment', external_no: 'SORT-01', doc_date: '2026-11-01', warehouse_id: main.id,
    lines: [{ item_id: AMPOULE, warehouse_id: main.id, bucket: 'good', pieces: 1, sign: 1 }]
  });
  const sortedByExternalThenDate = dbMod.listDocuments({ kind: 'adjustment' })
    .filter((d) => d.external_no === 'SORT-01').map((d) => d.id);
  check('documents with the same external number are ordered by date',
    JSON.stringify(sortedByExternalThenDate) === JSON.stringify([sortEarly.id, sortLate.id]), sortedByExternalThenDate);
  [dateDoc.id, sortLate.id, sortEarly.id].forEach((id) => dbMod.deleteDocument(id));

  const datedIssue = dbMod.saveIssue({
    doc_no: 'ISS-DATE-01', doc_date: '2026-11-08', item_id: AMPOULE, warehouse_id: main.id,
    cartons: 0, pieces: 10, note: 'اختبار تثبيت التاريخ'
  });
  const stockBeforeIssueEdit = dbMod.availablePieces(AMPOULE, 'good');
  const editedIssue = dbMod.saveIssue({
    id: datedIssue.id, doc_no: datedIssue.doc_no, item_id: AMPOULE, warehouse_id: main.id,
    cartons: 0, pieces: 14, note: 'اختبار تعديل الصرف'
  });
  check('editing production issue without a date preserves its date', editedIssue.doc_date === '2026-11-08', editedIssue.doc_date);
  check('editing production issue replaces its stock movement',
    dbMod.availablePieces(AMPOULE, 'good') - stockBeforeIssueEdit === -4,
    dbMod.availablePieces(AMPOULE, 'good') - stockBeforeIssueEdit);

  const datedTolling = dbMod.saveTolling({
    doc_date: '2026-11-09', party_id: cust.id, raw_item_id: AMPOULE, warehouse_id: main.id,
    pieces_in: 5, bags_in: 0, note: 'اختبار تاريخ الدفعة'
  });
  const stockBeforeTollingEdit = dbMod.availablePieces(AMPOULE, 'good');
  const editedTolling = dbMod.saveTolling({
    id: datedTolling.id, doc_no: datedTolling.doc_no, party_id: cust.id, raw_item_id: AMPOULE,
    warehouse_id: main.id, pieces_in: 8, bags_in: 0, note: 'اختبار تعديل الدفعة'
  });
  check('editing customer batch without a date preserves its date', editedTolling.doc_date === '2026-11-09', editedTolling.doc_date);
  check('editing customer batch replaces its stock movement',
    dbMod.availablePieces(AMPOULE, 'good') - stockBeforeTollingEdit === 3,
    dbMod.availablePieces(AMPOULE, 'good') - stockBeforeTollingEdit);
  dbMod.deleteTolling(datedTolling.id);
  dbMod.deleteIssue(datedIssue.id);

  /* ================= summary ================= */
  console.log('\n--- V2 checks ---');
  const failed = checks.filter((c) => !c.ok);
  checks.forEach((c) => console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}`));
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  if (errors.length) console.log('RENDERER ERRORS:\n' + errors.join('\n'));
  const code = failed.length || errors.length ? 1 : 0;
  await shutdown(code);
});
