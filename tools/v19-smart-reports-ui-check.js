'use strict';

/**
 * tools/v19-smart-reports-ui-check.js — Task 5 renderer contract in a real window.
 * Uses a newly-created temporary database only; never opens the customer DB.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE npx --no-install electron tools/v19-smart-reports-ui-check.js
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-smart-ui-'));
const RENDERER = path.join(ROOT, 'src', 'renderer');
process.env.SAM_DATA_DIR = DATA;

const TABS = [
  'مطابقة الإنتاج والتكاليف',
  'العملاء والمبيعات',
  'الأكثر والأقل مبيعاً',
  'الخطط المستقبلية',
  'المنتجات الجاهزة'
];
const PROFILE_ROLES = [
  'raw_new', 'raw_reworked', 'raw_return', 'good',
  'defect_pre', 'defect_post', 'ready_made', 'excluded'
];
const PRICE_ROLES = [
  'raw_new_cost', 'raw_reworked_cost', 'good_sale_price', 'ready_cost', 'ready_sale_price'
];
const MUTATION_APIS = new Set([
  'saveDocument', 'saveIssue', 'saveReceipt', 'deleteDocument', 'deleteMove',
  'addItem', 'updateItem', 'deleteItem', 'addParty', 'updateParty', 'deleteParty',
  'addWarehouse', 'updateWarehouse', 'deleteWarehouse'
]);

let pass = 0;
let fail = 0;
let win = null;
let db = null;
let probe = null;
const rendererErrors = [];

function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  if (ok) pass += 1;
  else fail += 1;
}

function eq(name, got, want) {
  check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });
}

function localDate(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

async function waitFor(fn, label, timeout = 10000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`انتهت مهلة انتظار ${label}${last ? ': ' + last.message : ''}`);
}

function businessSnapshot() {
  const out = {};
  for (const table of ['documents', 'doc_lines', 'stock_moves']) {
    out[table] = probe.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
  }
  return out;
}

async function run() {
  db = require(path.join(ROOT, 'src', 'main', 'db.js'));
  const info = db.init(DATA);
  eq('the check opens only its temporary sam.db', info.path, path.join(DATA, 'sam.db'));
  probe = new Database(info.path, { readonly: true });

  const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
  session.ensureSeed();
  db.addWarehouse({ code: 'W1', name: 'المخزن الرئيسي', location: 'صنعاء' });
  db.addWarehouse({ code: 'W2', name: 'المخزن الفرعي', location: 'عدن' });
  const W1 = db.getMainWarehouse().id;
  const rawNew = db.addItem({ code: 'RAW-NEW', name: 'خام جديد', base_unit: 'أمبول', category: 'خام' });
  const rawReworked = db.addItem({ code: 'RAW-REWORK', name: 'خام محرز', base_unit: 'أمبول', category: 'خام' });
  const good = db.addItem({ code: 'GOOD', name: 'منتج سليم', base_unit: 'علبة', category: 'منتج تام' });
  const defectPre = db.addItem({ code: 'DEFECT-PRE', name: 'تالف قبل الإنتاج', base_unit: 'علبة', category: 'منتج تام' });
  const defectPost = db.addItem({ code: 'DEFECT-POST', name: 'تالف بعد الإنتاج', base_unit: 'علبة', category: 'منتج تام' });
  const ready = db.addItem({ code: 'READY', name: 'منتج جاهز', base_unit: 'علبة', category: 'منتج جاهز' });
  const excluded = db.addItem({ code: 'EXCLUDED', name: 'صنف مستبعد', base_unit: 'حبة', category: 'أخرى' });
  const customer = db.addParty({ name: 'عميل الاختبار', phone: '0555', type: 'customer' });
  db.addParty({ name: 'مورد الاختبار', phone: '0444', type: 'supplier' });
  db.saveDocument({
    kind: 'sale', external_no: 'SMART-UI-1', doc_date: '2026-11-10', invoice_value: '412,500',
    party_id: customer.id, warehouse_id: W1,
    lines: [{ item_id: good.id, warehouse_id: W1, bucket: 'good', pieces: 100 }]
  });

  const seededProfile = db.smartProfileSave({
    name: 'قالب كبير للاختبار', size_label: '1080', tolerance: 0,
    items: [
      { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
      { role: 'raw_reworked', item_id: rawReworked.id, source_kind: 'prod_issue' },
      { role: 'raw_return', item_id: rawNew.id, source_kind: 'sale_return' },
      { role: 'good', item_id: good.id, source_kind: 'prod_receipt' },
      { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
      { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' },
      { role: 'ready_made', item_id: ready.id, source_kind: 'sale' },
      { role: 'excluded', item_id: excluded.id, source_kind: 'sale' }
    ]
  });
  db.smartPriceSave({
    profile_id: seededProfile.id, role: 'good_sale_price', amount: 20, valid_from: '2026-11-01'
  });
  db.smartTargetSave({
    profile_id: seededProfile.id, condition: 'new', defect_rate: 0.02, valid_from: '2026-11-01'
  });
  db.addUser({
    username: 'reports-only', full_name: 'مستخدم تقارير فقط', role: 'user',
    screens: ['reports'], perms: { view: true }
  }, session.makeCredentials('reports123'));

  const beforeBusinessWrites = businessSnapshot();
  require(path.join(ROOT, 'src', 'main', 'ipc-db'))();
  require(path.join(ROOT, 'src', 'main', 'ipc-auth'))(() => win);
  require(path.join(ROOT, 'src', 'main', 'ipc'))(() => win);
  ipcMain.handle('update:state', () => ({ ok: true, data: { status: 'idle', percent: 0 } }));

  const rendererErrors = [];
  win = new BrowserWindow({
    width: 1440, height: 900, show: false,
    webPreferences: {
      preload: path.join(ROOT, 'src', 'main', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.webContents.on('console-message', (...args) => {
    const data = typeof args[0] === 'object' && args[0] ? args[0] : { level: args[1], message: args[2] };
    const level = typeof data.level === 'string' ? ({ error: 3, warning: 2 })[data.level] ?? 0 : data.level;
    if (level >= 3) rendererErrors.push(String(data.message || ''));
  });
  win.webContents.on('page-error', (error) => {
    rendererErrors.push(error && error.stack ? error.stack : String(error));
  });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const nextFrame = () => js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const openSmart = async () => {
    await js(`document.getElementById('btnSmartReports').click()`);
    await waitFor(() => js(`SamSmartReports.state.active === true`), 'smart workspace activation');
    await waitFor(() => js(`SamSmartReports.state.profiles.length > 0`), 'smart references');
  };
  const pickCombo = async (selector, label) => js(`(() => {
    const host = document.querySelector(${JSON.stringify(selector)});
    if (!host) return false;
    const input = host.querySelector('.combo-input');
    if (!input) return false;
    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    input.click();
    const pop = [...document.querySelectorAll('.combo-pop')].find(p => getComputedStyle(p).display !== 'none');
    const option = pop && [...pop.querySelectorAll('.combo-opt')].find(n => {
      const text = n.querySelector('.label');
      return text && text.textContent.trim() === ${JSON.stringify(label)};
    });
    if (!option) return false;
    option.click();
    return true;
  })()`);
  const comboOptions = async (selector) => js(`(() => {
    const host = document.querySelector(${JSON.stringify(selector)});
    const input = host && host.querySelector('.combo-input');
    if (!input) return [];
    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    input.click();
    const pop = [...document.querySelectorAll('.combo-pop')].find(p => getComputedStyle(p).display !== 'none');
    return pop ? [...pop.querySelectorAll('.combo-opt .label')].map(n => n.textContent.trim()) : [];
  })()`);
  const lastModal = () => "[...document.querySelectorAll('.overlay .modal')].at(-1)";
  const clickModalSaveCode = () => `(() => {
    const modal = ${lastModal()};
    const button = modal && [...modal.querySelectorAll('.modal-foot .btn-primary')].find(b => b.textContent.includes('حفظ'));
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`;
  const clickModalSave = () => js(clickModalSaveCode());

  await win.loadFile(path.join(RENDERER, 'login.html'));
  await waitFor(() => js(`!!window.sam && !!window.sam.auth`), 'preload bridge');
  await js(`sam.auth.login('admin','admin123')`);
  await waitFor(() => js(`!!document.querySelector('.nav-item[data-view="reports"]')`), 'main renderer');
  await js(`localStorage.removeItem('sam.docreports.v1')`);
  await js(`localStorage.removeItem('sam.smartreports.v1')`);
  await js(`document.querySelector('.nav-item[data-view="reports"]').click()`);
  await waitFor(() => js(`document.querySelectorAll('#drKinds .dr-kind').length === 13`), 'existing reports');

  const hasInterface = await js(`(() => {
    if (!window.SamSmartReports) return false;
    return ['load','show','back','run','print','pdf','excel','sheetNode'].every(name => typeof SamSmartReports[name] === 'function');
  })()`);
  check('the public smart-reports interface is present', hasInterface);
  if (!hasInterface) return;

  await js(`(() => {
    window.__smartCalls = [];
    window.__smartPayloads = [];
    const original = SamDB.call.bind(SamDB);
    SamDB.call = async (name, ...args) => {
      window.__smartCalls.push(name);
      window.__smartPayloads.push({ name, args });
      return original(name, ...args);
    };
  })()`);
  await openSmart();

  const shell = await js(`(() => ({
    view: document.getElementById('v-reports').classList.contains('active'),
    smart: getComputedStyle(document.getElementById('smartReports')).display !== 'none',
    docs: getComputedStyle(document.getElementById('docReportsMain')).display === 'none',
    manager: !!document.getElementById('srProfileManager'),
    output: !!document.getElementById('srOutput'),
    inputs: !!document.getElementById('srInputs')
  }))()`);
  check('smart workspace opens inside the unchanged Reports view', shell.view && shell.smart && shell.docs, shell);
  check('required shell and profile-manager nodes exist', shell.manager && shell.output && shell.inputs, shell);

  eq('the five tabs have the exact Arabic labels and order',
    await js(`[...document.querySelectorAll('#srTabs [data-sr-tab]')].map(x => x.textContent.trim())`), TABS);
  const calls = await js(`window.__smartCalls.slice()`);
  check('references are loaded through smartReferences', calls.includes('smartReferences'), calls);
  check('the smart workspace does not use inventory mutation APIs',
    calls.every((name) => !MUTATION_APIS.has(name)), calls);

  const layout = await js(`(() => {
    const input = document.getElementById('srInputs').getBoundingClientRect();
    const output = document.getElementById('srOutput').getBoundingClientRect();
    return { inputLeft: input.left, inputRight: input.right, outputLeft: output.left, outputRight: output.right,
      inputWidth: input.width, outputWidth: output.width };
  })()`);
  check('inputs are on the right and output is on the left', layout.inputLeft > layout.outputRight, layout);

  const filterLabels = await js(`(() => ['srWarehouses','srParties','srItems'].map(id => {
    const input = document.querySelector('#' + id + ' .combo-input');
    return input ? input.value : null;
  }))()`);
  check('every main multi-select visibly starts at «الكل»', filterLabels.every((text) => text === 'الكل'), filterLabels);
  for (const [id, label] of [['srWarehouses', 'المخزن الرئيسي'], ['srParties', 'عميل الاختبار'], ['srItems', 'خام جديد']]) {
    const options = await comboOptions(`#${id}`);
    check(`${id} exposes «الكل» as a real option`, options.includes('الكل'), options);
    check(`${id} can select a real reference`, await pickCombo(`#${id}`, label));
    const selected = await js(`SamSmartReports.state.${id === 'srWarehouses' ? 'warehouseIds' : id === 'srParties' ? 'partyIds' : 'itemIds'}.length`);
    check(`${id} stores a multi-selection`, selected === 1, selected);
    check(`${id} can clear back to «الكل»`, await pickCombo(`#${id}`, 'الكل'));
    eq(`${id} empty selection means no constraint`,
      await js(`SamSmartReports.state.${id === 'srWarehouses' ? 'warehouseIds' : id === 'srParties' ? 'partyIds' : 'itemIds'}`), []);
  }

  const inputText = await js(`document.getElementById('srInputs').textContent.replace(/\\s+/g, ' ').trim()`);
  for (const label of [
    'خام جديد', 'خام محرز', 'خام مرتجع للمخزن', 'منتج سليم',
    'تالف قبل الإنتاج', 'تالف بعد الإنتاج', 'منتج جاهز', 'أصناف مستبعدة',
    'تكلفة الخام الجديد', 'تكلفة الخام المحرز', 'سعر بيع السليم',
    'تكلفة المنتج الجاهز', 'سعر بيع المنتج الجاهز',
    'هدف تالف الخام الجديد', 'هدف تالف الخام المحرز', 'العملة', 'مؤشرات جودة البيانات'
  ]) check(`input label «${label}» is visible`, inputText.includes(label));

  eq('changing tabs updates the active page',
    await js(`(() => {
      const keys = ['customers','ranking','plans','ready','production'];
      const seen = [];
      for (const key of keys) {
        document.querySelector('#srTabs [data-sr-tab="' + key + '"]').click();
        seen.push(SamSmartReports.state.tab);
      }
      return seen;
    })()`), ['customers', 'ranking', 'plans', 'ready', 'production']);
  check('plans expose all three real horizons', await js(`(() => {
    const buttons = [...document.querySelectorAll('#srHorizons button')];
    return buttons.length === 3 && buttons.every(b => [30,90,365].includes(Number(b.dataset.horizon)));
  })()`));
  eq('the 90-day horizon is selectable', await js(`(() => {
    document.querySelector('#srHorizons [data-horizon="90"]').click();
    return SamSmartReports.state.horizonDays;
  })()`), 90);

  eq('period shortcuts update real dates', await js(`(() => {
    document.querySelector('#srPeriods [data-period="d30"]').click();
    return { period: SamSmartReports.state.period, from: SamSmartReports.state.dateFrom, to: SamSmartReports.state.dateTo };
  })()`), { period: 'd30', from: localDate(-29), to: localDate(0) });
  check('custom dates are accepted and reflected in state', await js(`(() => {
    const from = document.getElementById('srFrom');
    const to = document.getElementById('srTo');
    from.value = '2026-11-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-11-30'; to.dispatchEvent(new Event('change', { bubbles: true }));
    return SamSmartReports.state.period === 'custom' && SamSmartReports.state.dateFrom === '2026-11-01' && SamSmartReports.state.dateTo === '2026-11-30';
  })()`));
  check('custom date changes repaint date-sensitive prices and target inputs', await js(`(() => {
    const from = document.getElementById('srFrom');
    const to = document.getElementById('srTo');
    from.value = '2026-10-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-10-15'; to.dispatchEvent(new Event('change', { bubbles: true }));
    const absent = !document.getElementById('srPrices').textContent.includes('20')
      && document.getElementById('srTargetNew').value === ''
      && document.getElementById('srTargetReworked').value === '';
    from.value = '2026-11-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-11-15'; to.dispatchEvent(new Event('change', { bubbles: true }));
    const present = document.getElementById('srPrices').textContent.includes('20 ريال يمني')
      && document.getElementById('srTargetNew').value === '2';
    return absent && present;
  })()`));
  check('an inverted period shows an Arabic validation message', await js(`(() => {
    const from = document.getElementById('srFrom');
    from.value = '2026-12-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    const error = document.getElementById('srDateError');
    return !!error && error.textContent.includes('تاريخ البداية');
  })()`));
  await js(`(() => {
    const from = document.getElementById('srFrom');
    from.value = '2026-11-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  check('open/WIP wording changes without calling the difference a shortage', await js(`(() => {
    document.querySelector('#srClosed [data-closed="false"]').click();
    return SamSmartReports.state.closed === false && document.getElementById('srPeriodNote').textContent.includes('قيد التشغيل');
  })()`));
  check('currency changes repaint configured prices without stale currency', await js(`(() => {
    const currency = document.getElementById('srCurrency');
    currency.value = 'دولار'; currency.dispatchEvent(new Event('change', { bubbles: true }));
    const quality = document.getElementById('srShowQuality');
    quality.checked = false; quality.dispatchEvent(new Event('change', { bubbles: true }));
    const history = document.getElementById('srCompareHistory');
    history.checked = false; history.dispatchEvent(new Event('change', { bubbles: true }));
    return SamSmartReports.state.currency === 'دولار' && SamSmartReports.state.showQuality === false
      && SamSmartReports.state.compareHistory === false
      && document.getElementById('srPrices').textContent.includes('20 دولار');
  })()`));
  check('current-price fallback repaints as estimated only when enabled', await js(`(() => {
    const from = document.getElementById('srFrom');
    const to = document.getElementById('srTo');
    const fallback = document.getElementById('srCurrentPrice');
    from.value = '2026-10-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-10-15'; to.dispatchEvent(new Event('change', { bubbles: true }));
    fallback.checked = true; fallback.dispatchEvent(new Event('change', { bubbles: true }));
    const shown = document.getElementById('srPrices').textContent.includes('20 دولار')
      && document.getElementById('srPrices').textContent.includes('تقديري');
    fallback.checked = false; fallback.dispatchEvent(new Event('change', { bubbles: true }));
    from.value = '2026-11-01'; from.dispatchEvent(new Event('change', { bubbles: true }));
    to.value = '2026-11-15'; to.dispatchEvent(new Event('change', { bubbles: true }));
    const validAgain = document.getElementById('srPrices').textContent.includes('20')
      && !document.getElementById('srPrices').textContent.includes('تقديري');
    return shown && validAgain;
  })()`));
  check('manual defect allocation validates non-negative numbers and builds numeric filters', await js(`(() => {
    const ids = ['srAllocPreNew','srAllocPreReworked','srAllocPostNew','srAllocPostReworked'];
    const inputs = ids.map(id => document.getElementById(id));
    if (inputs.some(input => !input) || !document.getElementById('srAllocationNote')) return false;
    const note = document.getElementById('srAllocationNote').textContent;
    if (!note.includes('الجديد') || !note.includes('المحرز') || !note.includes('معاً')) return false;
    if (inputs.some(input => input.value !== '' || input.min !== '0')) return false;
    inputs[0].value = '-1'; inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
    if (!document.getElementById('srAllocationError').textContent.includes('غير سالب')) return false;
    const values = ['1','2','3','4'];
    inputs.forEach((input, index) => {
      input.value = values[index]; input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const result = SamSmartReports.run();
    const allocation = result.filters && result.filters.defectAllocation;
    inputs.forEach(input => { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); });
    const blank = SamSmartReports.run().filters.defectAllocation;
    return result.code === 'pending'
      && JSON.stringify(allocation) === JSON.stringify({ preNew: 1, preReworked: 2, postNew: 3, postReworked: 4 })
      && JSON.stringify(blank) === JSON.stringify({ preNew: null, preReworked: null, postNew: null, postReworked: null });
  })()`));

  check('the profile manager renders its add action', await js(`!!document.getElementById('srAddProfile')`));
  await js(`(() => { const button = document.getElementById('srAddProfile'); if (button) button.click(); return !!button; })()`);
  check('the add-profile action opens a modal', await js(`document.querySelectorAll('.overlay .modal').length === 1`));
  eq('the profile modal has one multi-select for every role',
    await js(`[...document.querySelectorAll('.overlay .modal [data-sr-role]')].map(n => n.dataset.srRole)`), PROFILE_ROLES);
  check('every role multi-select visibly offers «الكل»', await js(`[...document.querySelectorAll('.overlay .modal [data-sr-role]')].every(host => {
    const input = host.querySelector('.combo-input');
    return input && input.value === 'الكل';
  })`));
  check('an empty profile name shows an Arabic inline error', await js(`(() => {
    ${clickModalSaveCode()};
    return true;
  })()`).then(() => waitFor(() => js(`(() => {
    const modal = ${lastModal()};
    const error = modal && modal.querySelector('.sr-form-error');
    return error && error.textContent.includes('اسم القالب');
  })()`), 'profile validation')));
  check('profile role selections can be saved', await js(`(() => {
    const modal = ${lastModal()};
    modal.querySelector('#srProfileName').value = 'قالب الاختبار الجديد';
    modal.querySelector('#srProfileName').dispatchEvent(new Event('input', { bubbles: true }));
    modal.querySelector('#srProfileSize').value = '1080';
    modal.querySelector('#srProfileTolerance').value = '1';
    return true;
  })()`).then(async () => {
    check('raw_new can be selected in the manager', await pickCombo('.overlay .modal [data-sr-role="raw_new"]', 'خام جديد'));
    check('raw_return can be selected in the manager', await pickCombo('.overlay .modal [data-sr-role="raw_return"]', 'خام جديد'));
    check('ready_made can be selected in the manager', await pickCombo('.overlay .modal [data-sr-role="ready_made"]', 'منتج جاهز'));
    await clickModalSave();
    await waitFor(() => js(`document.querySelectorAll('.overlay .modal').length === 0`), 'profile save');
    return true;
  }));
  const newProfileId = await js(`SamSmartReports.state.profileId`);
  const newProfile = db.smartProfilesList().find((profile) => profile.id === newProfileId);
  check('the saved profile is selected and has a real ID', Number.isSafeInteger(newProfileId) && newProfileId !== seededProfile.id && !!newProfile, newProfileId);
  eq('the manager persists raw_return and ready_made mappings',
    newProfile ? newProfile.items.map((item) => item.role).sort() : [], ['raw_new', 'raw_return', 'ready_made']);

  await js(`document.getElementById('srManagePrices').click()`);
  eq('the price manager exposes all five price roles',
    await js(`[...document.querySelectorAll('.overlay .modal #srPriceRole option')].map(o => o.value)`), PRICE_ROLES);
  check('an empty price shows an Arabic inline error', await clickModalSave().then(() => waitFor(() => js(`(() => {
    const modal = ${lastModal()};
    const error = modal && modal.querySelector('.sr-form-error');
    return error && error.textContent.includes('السعر');
  })()`), 'price validation')));
  check('a valid price is saved through smartPriceSave', await js(`(() => {
    const modal = ${lastModal()};
    const role = modal.querySelector('#srPriceRole');
    role.value = 'raw_new_cost'; role.dispatchEvent(new Event('change', { bubbles: true }));
    modal.querySelector('#srPriceAmount').value = '12.5';
    modal.querySelector('#srPriceFrom').value = '2026-11-01';
    modal.querySelector('#srPriceNote').value = 'سعر اختبار';
    return true;
  })()`).then(async () => {
    await clickModalSave();
    await waitFor(() => js(`document.querySelectorAll('.overlay .modal').length === 0`), 'price save');
    return true;
  }));
  const savedPrice = db.smartPricesList(newProfileId).find((price) => price.role === 'raw_new_cost');
  check('the new price is persisted with a numeric amount', savedPrice && savedPrice.amount === 12.5, savedPrice);

  await js(`document.getElementById('srManagePrices').click()`);
  await js(`(() => {
    const modal = ${lastModal()};
    modal.querySelector('#srPriceRole').value = 'good_sale_price';
    modal.querySelector('#srPriceAmount').value = '77';
    modal.querySelector('#srPriceFrom').value = '2026-11-01';
    return true;
  })()`);
  await js(`(() => {
    window.__smartSaveOriginal = SamDB.call;
    const original = SamDB.call.bind(SamDB);
    SamDB.call = (name, ...args) => {
      if (name === 'smartPriceSave') {
        return new Promise((resolve, reject) => {
          window.__releaseSmartSave = () => original(name, ...args).then(resolve, reject);
        });
      }
      return original(name, ...args);
    };
    return true;
  })()`);
  await clickModalSave();
  await waitFor(() => js(`typeof window.__releaseSmartSave === 'function'`), 'delayed price save start');
  const pendingSave = await js(`(() => {
    const modal = ${lastModal()};
    const overlay = modal && modal.closest('.overlay');
    const cancel = modal && [...modal.querySelectorAll('.modal-foot button')]
      .find(button => button.textContent.includes('إلغاء'));
    const progress = modal && modal.querySelector('.sr-save-progress');
    if (cancel) cancel.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    if (overlay) overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return {
      modalCount: document.querySelectorAll('.overlay .modal').length,
      cancelDisabled: !!cancel && cancel.disabled,
      progress: progress ? progress.textContent.trim() : '',
      busy: !!modal && modal.getAttribute('aria-busy') === 'true'
    };
  })()`);
  check('pending manager save shows Arabic progress and blocks cancel, Escape, and outside close',
    pendingSave.modalCount === 1 && pendingSave.cancelDisabled && pendingSave.busy
      && pendingSave.progress.includes('جارٍ الحفظ'), pendingSave);
  await js(`window.__releaseSmartSave()`);
  await waitFor(() => js(`document.querySelectorAll('.overlay .modal').length === 0`), 'delayed price save completion');
  await js(`(() => {
    SamDB.call = window.__smartSaveOriginal;
    delete window.__smartSaveOriginal;
    delete window.__releaseSmartSave;
    return true;
  })()`);
  check('the blocked manager save persists only after its pending operation resolves',
    db.smartPricesList(newProfileId).some((price) => price.role === 'good_sale_price' && price.amount === 77));

  await js(`document.getElementById('srManageTargets').click()`);
  eq('the target manager supports new and reworked',
    await js(`[...document.querySelectorAll('.overlay .modal #srTargetCondition option')].map(o => o.value)`), ['new', 'reworked']);
  check('the target manager saves a reworked target', await js(`(() => {
    const modal = ${lastModal()};
    const condition = modal.querySelector('#srTargetCondition');
    condition.value = 'reworked'; condition.dispatchEvent(new Event('change', { bubbles: true }));
    modal.querySelector('#srTargetRate').value = '4';
    modal.querySelector('#srTargetFrom').value = '2026-11-01';
    return true;
  })()`).then(async () => {
    await clickModalSave();
    await waitFor(() => js(`document.querySelectorAll('.overlay .modal').length === 0`), 'target save');
    return true;
  }));
  const savedTarget = db.smartTargetsList(newProfileId).find((target) => target.condition === 'reworked');
  check('the reworked target is stored as a fraction', savedTarget && savedTarget.defect_rate === 0.04, savedTarget);

  await js(`document.getElementById('srManageTargets').click()`);
  const targetScope = await js(`(() => {
    const select = ${lastModal()} && ${lastModal()}.querySelector('#srTargetItem');
    return select ? [...select.options].map(option => ({ value: option.value, label: option.textContent.trim() })) : [];
  })()`);
  check('the target manager offers a profile-wide goal and real item-specific goals',
    targetScope.length > 1 && targetScope[0].value === '' && targetScope[0].label === 'هدف عام للقالب'
      && targetScope.some(option => option.label === 'خام جديد'), targetScope);
  if (targetScope.length > 1) {
    await js(`(() => {
      const modal = ${lastModal()};
      modal.querySelector('#srTargetCondition').value = 'new';
      modal.querySelector('#srTargetItem').value = ${JSON.stringify(String(rawNew.id))};
      modal.querySelector('#srTargetRate').value = '5';
      modal.querySelector('#srTargetFrom').value = '2026-11-01';
      return true;
    })()`);
    await clickModalSave();
    await waitFor(() => js(`document.querySelectorAll('.overlay .modal').length === 0`), 'item-specific target save');
    const itemTargetPayload = await js(`(() => {
      const entry = window.__smartPayloads.filter(entry => entry.name === 'smartTargetSave').at(-1);
      return entry ? entry.args[0] : null;
    })()`);
    check('item-specific target saves send item_id in smartTargetSave',
      itemTargetPayload && itemTargetPayload.condition === 'new' && itemTargetPayload.item_id === rawNew.id,
      itemTargetPayload);
  } else {
    await js(`(() => {
      const modal = ${lastModal()};
      const cancel = modal && [...modal.querySelectorAll('.modal-foot button')]
        .find(button => button.textContent.includes('إلغاء'));
      if (cancel) cancel.click();
      return true;
    })()`);
  }

  check('manual target inputs save both conditions', await js(`(() => {
    document.getElementById('srTargetNew').value = '2.5';
    document.getElementById('srTargetReworked').value = '3';
    document.getElementById('srSaveTargets').click();
    return true;
  })()`).then(async () => {
    await waitFor(() => js(`!document.getElementById('srSaveTargets').disabled`), 'inline target save');
    const targets = await js(`SamSmartReports.state.targets`);
    return targets.new === '2.5' && targets.reworked === '3';
  }));
  const inlineTargets = db.smartTargetsList(newProfileId);
  check('inline targets use smartTargetSave and preserve separate rates',
    inlineTargets.some((target) => target.condition === 'new' && target.defect_rate === 0.025)
      && inlineTargets.some((target) => target.condition === 'reworked' && target.defect_rate === 0.03), inlineTargets);

  check('F5 targets the active smart report instead of the hidden document report', await js(`(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F5', bubbles: true, cancelable: true }));
    return document.getElementById('srOutput').textContent.includes('التنفيذ غير مكتمل');
  })()`));

  const pending = await js(`(() => ({
    run: SamSmartReports.run(),
    print: SamSmartReports.print(),
    pdf: SamSmartReports.pdf(),
    excel: SamSmartReports.excel(),
    sheet: SamSmartReports.sheetNode(),
    result: SamSmartReports.state.result
  }))()`);
  check('Task 5 run/export stubs never claim success',
    pending.run.ok === false && pending.print.ok === false && pending.pdf.ok === false
      && pending.excel.ok === false && pending.sheet === null && pending.result === null, pending);
  const pendingCalls = await js(`window.__smartCalls.slice()`);
  check('stubs do not call report or export APIs',
    !pendingCalls.includes('smartReportRun') && !pendingCalls.includes('saveXlsx') && !pendingCalls.includes('printToPDF'), pendingCalls);

  win.setSize(720, 900);
  await nextFrame();
  const narrow = await js(`(() => {
    const input = document.getElementById('srInputs').getBoundingClientRect();
    const output = document.getElementById('srOutput').getBoundingClientRect();
    return { inputWidth: input.width, outputWidth: output.width, inputBottom: input.bottom, outputTop: output.top };
  })()`);
  check('narrow screens stack the input panel above the output', narrow.inputBottom <= narrow.outputTop + 1
    && Math.abs(narrow.inputWidth - narrow.outputWidth) < 2, narrow);
  check('the input panel can be collapsed', await js(`(() => {
    document.getElementById('srInputsToggle').click();
    return document.getElementById('smartReports').classList.contains('sr-inputs-collapsed')
      && getComputedStyle(document.getElementById('srInputs')).display === 'none';
  })()`));
  const reopenVisibility = await js(`(() => {
    const button = document.getElementById('srInputsReopen');
    const inputs = document.getElementById('srInputs');
    if (!button || inputs.contains(button)) return { visible: false };
    const style = getComputedStyle(button);
    const rect = button.getBoundingClientRect();
    const top = rect.width && rect.height
      ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      : null;
    return {
      visible: style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
        && rect.top >= 0 && rect.bottom <= window.innerHeight && !!top && button.contains(top),
      expanded: button.getAttribute('aria-expanded')
    };
  })()`);
  check('a visible reopen control remains outside the collapsed input panel',
    reopenVisibility.visible && reopenVisibility.expanded === 'false', reopenVisibility);
  const reopened = reopenVisibility.visible && await js(`(() => {
    document.getElementById('srInputsReopen').click();
    return !document.getElementById('smartReports').classList.contains('sr-inputs-collapsed')
      && getComputedStyle(document.getElementById('srInputs')).display !== 'none';
  })()`);
  check('the visible reopen control actually expands the input panel', reopened, reopened);
  if (!reopenVisibility.visible) {
    await js(`document.getElementById('srInputsToggle').click()`);
  }
  win.setSize(1440, 900);
  await nextFrame();

  await js(`document.getElementById('btnBackDocReports').click()`);
  const back = await js(`(() => ({
    active: SamSmartReports.state.active,
    smart: getComputedStyle(document.getElementById('smartReports')).display,
    docs: getComputedStyle(document.getElementById('docReportsMain')).display,
    view: document.getElementById('v-reports').classList.contains('active'),
    kinds: document.querySelectorAll('#drKinds .dr-kind').length
  }))()`);
  check('back returns to the existing document reports without changing the view',
    back.active === false && back.smart === 'none' && back.docs !== 'none' && back.view && back.kinds === 13, back);

  eq('all UI configuration actions leave business tables untouched', businessSnapshot(), beforeBusinessWrites);
  eq('all UI configuration actions leave stock moves untouched', businessSnapshot().stock_moves, beforeBusinessWrites.stock_moves);

  await js(`sam.auth.login('reports-only','reports123')`);
  await waitFor(() => js(`SamSession.user && SamSession.user.username === 'reports-only'`), 'reports-only login');
  await js(`location.reload()`);
  await waitFor(() => js(`!!document.querySelector('.nav-item[data-view="reports"]')`), 'reports-only renderer');
  await js(`(() => {
    window.__smartCalls = [];
    window.__smartPayloads = [];
    const original = SamDB.call.bind(SamDB);
    SamDB.call = async (name, ...args) => {
      window.__smartCalls.push(name);
      window.__smartPayloads.push({ name, args });
      return original(name, ...args);
    };
  })()`);
  await openSmart();
  const reportsOnly = await js(`(() => ({
    items: document.querySelector('#srItems .combo-input').value,
    parties: document.querySelector('#srParties .combo-input').value,
    warehouses: document.querySelector('#srWarehouses .combo-input').value,
    profile: document.querySelector('#srProfileSelect .combo-input').value,
    canManage: SamSession.can('settings', 'manage'),
    addDisabled: document.getElementById('srAddProfile').disabled,
    pricesDisabled: document.getElementById('srManagePrices').disabled,
    targetsDisabled: document.getElementById('srSaveTargets').disabled,
    calls: window.__smartCalls.slice()
  }))()`);
  check('reports-only users get populated smartReferences lists',
    reportsOnly.items === 'الكل' && reportsOnly.parties === 'الكل' && reportsOnly.warehouses === 'الكل'
      && reportsOnly.profile.includes('قالب كبير للاختبار') && reportsOnly.calls.includes('smartReferences'), reportsOnly);
  check('reports-only users cannot invoke configuration saves from the UI',
    reportsOnly.canManage === false && reportsOnly.addDisabled && reportsOnly.pricesDisabled && reportsOnly.targetsDisabled, reportsOnly);
  const realItemOptions = await comboOptions('#srItems');
  check('the reports-only item list contains real items, not only «الكل»',
    realItemOptions.length > 1 && realItemOptions.includes('خام جديد') && realItemOptions.includes('منتج جاهز'), realItemOptions);
  const realPartyOptions = await comboOptions('#srParties');
  check('the reports-only party list contains real option rows, not only «الكل»',
    realPartyOptions.length > 1 && realPartyOptions.includes('عميل الاختبار') && realPartyOptions.includes('مورد الاختبار'), realPartyOptions);
  const realWarehouseOptions = await comboOptions('#srWarehouses');
  check('the reports-only warehouse list contains real option rows, not only «الكل»',
    realWarehouseOptions.length > 1 && realWarehouseOptions.includes('المخزن الرئيسي') && realWarehouseOptions.includes('المخزن الفرعي'), realWarehouseOptions);
  const finalCalls = await js(`window.__smartCalls.slice()`);
  check('reports-only navigation calls no inventory mutation APIs',
    finalCalls.every((name) => !MUTATION_APIS.has(name)), finalCalls);

  eq('database integrity remains valid', probe.pragma('integrity_check', { simple: true }), 'ok');
  eq('foreign keys remain valid', probe.pragma('foreign_key_check'), []);
  eq('renderer has no uncaught console errors', rendererErrors, []);
}

process.on('unhandledRejection', (error) => {
  console.log('UNHANDLED: ' + (error && error.stack ? error.stack : error));
  fail += 1;
});

app.whenReady().then(run).catch((error) => {
  check('focused UI check completes without an exception', false, {
    message: error && error.message ? error.message : String(error),
    rendererErrors
  });
}).finally(() => {
  try { if (win && !win.isDestroyed()) win.destroy(); } catch (error) { /* cleanup only */ }
  try { if (probe) probe.close(); } catch (error) { /* cleanup only */ }
  try { if (db) db.close(); } catch (error) { /* cleanup only */ }
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (error) { /* cleanup only */ }
  console.log(`\n==== ${pass} passed, ${fail} failed ====`);
  app.exit(fail ? 1 : 0);
});
