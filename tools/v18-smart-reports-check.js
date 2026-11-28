'use strict';

/**
 * tools/v18-smart-reports-check.js — additive smart schema/configuration APIs.
 * Uses a newly-created temporary database only; never opens the customer DB.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE npx electron tools/v18-smart-reports-check.js
 */
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-smart-'));
let pass = 0;
let fail = 0;
let db = null;
let probe = null;

function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  if (ok) pass += 1;
  else fail += 1;
}

function eq(name, got, want) {
  check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });
}

function rejects(name, fn) {
  let message = null;
  try { fn(); } catch (error) { message = error && error.message ? error.message : String(error); }
  check(name, !!message, { message });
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
  eq('test opens only its temporary sam.db', info.path, path.join(DATA, 'sam.db'));

  /* This require is deliberately after db.init: Task 1 RED is the missing
     smart module, and GREEN proves db.init initializes the smart schema. */
  const smart = require(path.join(ROOT, 'src', 'main', 'smart-reports.js'));
  probe = new Database(info.path, { readonly: true });

  const rawNew = db.addItem({ code: 'RAW-NEW', name: 'خام جديد', base_unit: 'أمبول', category: 'خام' });
  const rawRework = db.addItem({ code: 'RAW-REWORK', name: 'خام محرز', base_unit: 'أمبول', category: 'خام' });
  const good = db.addItem({ code: 'GOOD', name: 'منتج سليم', base_unit: 'علبة', category: 'منتج تام' });
  const defectPre = db.addItem({ code: 'DEFECT-PRE', name: 'تالف قبل', base_unit: 'علبة', category: 'منتج تام' });
  const defectPost = db.addItem({ code: 'DEFECT-POST', name: 'تالف بعد', base_unit: 'علبة', category: 'منتج تام' });
  const ready = db.addItem({ code: 'READY', name: 'منتج جاهز', base_unit: 'علبة', category: 'منتج تام' });
  const supplier = db.addParty({ name: 'مورد الاختبار', type: 'supplier' });
  const warehouse = db.addWarehouse({ code: 'W-SMART', name: 'مخزن الاختبار', location: 'صنعاء' });
  db.saveDocument({
    kind: 'purchase', doc_date: '2026-10-01', party_id: supplier.id, warehouse_id: warehouse.id,
    lines: [{ item_id: rawNew.id, warehouse_id: warehouse.id, bucket: 'good', pieces: 25 }]
  });
  const beforeBusinessWrites = businessSnapshot();

  const expectedColumns = {
    smart_profiles: [
      ['id', 'INTEGER', 0, null, 1], ['name', 'TEXT', 1, null, 0],
      ['size_label', 'TEXT', 0, null, 0], ['tolerance', 'INTEGER', 1, '0', 0],
      ['active', 'INTEGER', 1, '1', 0],
      ['created_at', 'TEXT', 1, "datetime('now','localtime')", 0],
      ['updated_at', 'TEXT', 1, "datetime('now','localtime')", 0]
    ],
    smart_profile_items: [
      ['id', 'INTEGER', 0, null, 1], ['profile_id', 'INTEGER', 1, null, 0],
      ['role', 'TEXT', 1, null, 0], ['item_id', 'INTEGER', 1, null, 0],
      ['source_kind', 'TEXT', 1, null, 0], ['active', 'INTEGER', 1, '1', 0],
      ['created_at', 'TEXT', 1, "datetime('now','localtime')", 0]
    ],
    smart_prices: [
      ['id', 'INTEGER', 0, null, 1], ['profile_id', 'INTEGER', 1, null, 0],
      ['role', 'TEXT', 1, null, 0], ['amount', 'REAL', 1, null, 0],
      ['valid_from', 'TEXT', 1, null, 0], ['valid_to', 'TEXT', 0, null, 0],
      ['note', 'TEXT', 0, null, 0],
      ['created_at', 'TEXT', 1, "datetime('now','localtime')", 0],
      ['updated_at', 'TEXT', 1, "datetime('now','localtime')", 0]
    ],
    smart_periods: [
      ['id', 'INTEGER', 0, null, 1], ['profile_id', 'INTEGER', 1, null, 0],
      ['date_from', 'TEXT', 1, null, 0], ['date_to', 'TEXT', 1, null, 0],
      ['is_closed', 'INTEGER', 1, '0', 0], ['note', 'TEXT', 0, null, 0],
      ['created_at', 'TEXT', 1, "datetime('now','localtime')", 0],
      ['updated_at', 'TEXT', 1, "datetime('now','localtime')", 0]
    ],
    smart_targets: [
      ['id', 'INTEGER', 0, null, 1], ['profile_id', 'INTEGER', 1, null, 0],
      ['condition', 'TEXT', 1, null, 0], ['defect_rate', 'REAL', 1, null, 0],
      ['valid_from', 'TEXT', 1, null, 0], ['valid_to', 'TEXT', 0, null, 0],
      ['note', 'TEXT', 0, null, 0],
      ['created_at', 'TEXT', 1, "datetime('now','localtime')", 0],
      ['updated_at', 'TEXT', 1, "datetime('now','localtime')", 0]
    ]
  };
  const smartTables = probe.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'smart_%' ORDER BY name"
  ).all().map((row) => row.name);
  eq('all five additive smart tables exist', smartTables, Object.keys(expectedColumns).sort());
  for (const [table, expected] of Object.entries(expectedColumns)) {
    const columns = probe.prepare(`PRAGMA table_info(${table})`).all()
      .map((row) => [row.name, row.type, row.notnull, row.dflt_value, row.pk]);
    eq(`${table} has the exact specified columns`, columns, expected);
  }

  const expectedForeignKeys = {
    smart_profile_items: [
      ['item_id', 'items', 'id', 'RESTRICT'], ['profile_id', 'smart_profiles', 'id', 'CASCADE']
    ],
    smart_prices: [['profile_id', 'smart_profiles', 'id', 'CASCADE']],
    smart_periods: [['profile_id', 'smart_profiles', 'id', 'CASCADE']],
    smart_targets: [['profile_id', 'smart_profiles', 'id', 'CASCADE']]
  };
  for (const [table, expected] of Object.entries(expectedForeignKeys)) {
    const keys = probe.prepare(`PRAGMA foreign_key_list(${table})`).all()
      .map((row) => [row.from, row.table, row.to, row.on_delete]).sort((a, b) => a[0].localeCompare(b[0]));
    eq(`${table} has the specified foreign keys`, keys, expected);
  }
  const uniqueColumns = (table) => probe.prepare(`PRAGMA index_list(${table})`).all()
    .filter((index) => index.unique)
    .map((index) => probe.prepare(`PRAGMA index_info(${index.name})`).all().map((row) => row.name).sort().join(','))
    .sort();
  eq('profile mapping uniqueness includes source kind', uniqueColumns('smart_profile_items'),
    ['item_id,profile_id,role,source_kind']);
  eq('period uniqueness is profile plus exact range', uniqueColumns('smart_periods'),
    ['date_from,date_to,profile_id']);

  eq('profiles start empty', smart.listSmartProfiles(), []);
  const profile = smart.saveSmartProfile({
    name: 'كبير', size_label: '1080', tolerance: 0,
    items: [{ role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' }]
  });
  check('new profile receives a positive ID', profile.id > 0, profile.id);
  const expectedProfile = {
    id: profile.id, name: 'كبير', size_label: '1080', tolerance: 0, active: 1,
    items: [{
      role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue',
      itemName: 'خام جديد', baseUnit: 'أمبول'
    }]
  };
  eq('saved profile has the specified public shape and item labels', profile, expectedProfile);
  eq('profile list returns the saved profile', smart.listSmartProfiles(), [expectedProfile]);

  smart.saveSmartProfile({
    id: profile.id, name: 'كبير', size_label: '1080', tolerance: 0,
    items: [
      { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
      { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' }
    ]
  });
  eq('saving the same mapping upserts instead of duplicating history',
    probe.prepare('SELECT COUNT(*) AS count FROM smart_profile_items WHERE profile_id=?').get(profile.id).count, 1);

  const price = smart.saveSmartPrice({
    profile_id: profile.id, role: 'raw_new_cost', amount: 12.5, valid_from: '2026-11-01'
  });
  const expectedPrice = {
    id: price.id, profile_id: profile.id, role: 'raw_new_cost', amount: 12.5,
    valid_from: '2026-11-01', valid_to: null, note: null
  };
  eq('saved price has the specified shape and defaults', price, expectedPrice);
  eq('price list returns the saved price', smart.listSmartPrices(profile.id), [expectedPrice]);
  const updatedPrice = smart.saveSmartPrice({
    id: price.id, profile_id: profile.id, role: 'raw_new_cost', amount: 13.75,
    valid_from: '2026-11-01', valid_to: '2026-12-31', note: '  سعر محدث  '
  });
  eq('price save updates the existing ID and normalizes note', updatedPrice, {
    id: price.id, profile_id: profile.id, role: 'raw_new_cost', amount: 13.75,
    valid_from: '2026-11-01', valid_to: '2026-12-31', note: 'سعر محدث'
  });

  const target = smart.saveSmartTarget({
    profile_id: profile.id, condition: 'new', defect_rate: 0.025, valid_from: '2026-11-01'
  });
  const expectedTarget = {
    id: target.id, profile_id: profile.id, condition: 'new', defect_rate: 0.025,
    valid_from: '2026-11-01', valid_to: null, note: null
  };
  eq('saved target has the specified shape and defaults', target, expectedTarget);
  eq('target list returns the saved target', smart.listSmartTargets(profile.id), [expectedTarget]);
  eq('target save updates the existing ID', smart.saveSmartTarget({
    id: target.id, profile_id: profile.id, condition: 'reworked', defect_rate: 0.03,
    valid_from: '2026-11-01', valid_to: '2028-02-29', note: 'هدف محرز'
  }), {
    id: target.id, profile_id: profile.id, condition: 'reworked', defect_rate: 0.03,
    valid_from: '2026-11-01', valid_to: '2028-02-29', note: 'هدف محرز'
  });

  const otherProfile = smart.saveSmartProfile({ name: 'صغير', tolerance: 2, items: [] });
  eq('prices are isolated by profile', smart.listSmartPrices(otherProfile.id), []);
  eq('targets are isolated by profile', smart.listSmartTargets(otherProfile.id), []);

  const refs = smart.smartReferences();
  check('references contain items with IDs and base units',
    refs.items.some((item) => item.id === rawNew.id && item.name === 'خام جديد' && item.base_unit === 'أمبول'), refs.items);
  check('references contain parties', refs.parties.some((party) => party.id === supplier.id), refs.parties);
  check('references contain warehouses', refs.warehouses.some((row) => row.id === warehouse.id), refs.warehouses);
  eq('references contain the same public profiles', refs.profiles, smart.listSmartProfiles());

  const historyProfile = smart.saveSmartProfile({
    name: 'تاريخ', tolerance: 0,
    items: [{ role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' }]
  });
  const oldMappingId = probe.prepare('SELECT id FROM smart_profile_items WHERE profile_id=?').get(historyProfile.id).id;
  const changed = smart.saveSmartProfile({
    id: historyProfile.id, name: 'تاريخ معدل', size_label: null, tolerance: 1,
    items: [{ role: 'good', item_id: good.id, source_kind: 'prod_receipt' }]
  });
  eq('changed profile lists only its current active mapping', changed.items, [{
    role: 'good', item_id: good.id, source_kind: 'prod_receipt', itemName: 'منتج سليم', baseUnit: 'علبة'
  }]);
  const newMappingId = probe.prepare('SELECT id FROM smart_profile_items WHERE profile_id=? AND role=?').get(historyProfile.id, 'good').id;
  eq('removed mapping remains stored as inactive', probe.prepare(
    'SELECT id,role,active FROM smart_profile_items WHERE profile_id=? ORDER BY id'
  ).all(historyProfile.id), [
    { id: oldMappingId, role: 'raw_new', active: 0 },
    { id: newMappingId, role: 'good', active: 1 }
  ]);
  const restored = smart.saveSmartProfile({
    id: historyProfile.id, name: 'تاريخ معدل', tolerance: 1,
    items: [{ role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' }]
  });
  eq('upsert reactivates an existing historical mapping', restored.items[0].role, 'raw_new');
  eq('reactivating history does not hard-delete the other mapping', probe.prepare(
    'SELECT role,active FROM smart_profile_items WHERE profile_id=? ORDER BY id'
  ).all(historyProfile.id), [
    { role: 'raw_new', active: 1 }, { role: 'good', active: 0 }
  ]);

  rejects('empty profile name is rejected', () => smart.saveSmartProfile({ name: '   ', items: [] }));
  rejects('negative tolerance is rejected', () => smart.saveSmartProfile({ name: 'ب', tolerance: -1, items: [] }));
  rejects('fractional tolerance is rejected', () => smart.saveSmartProfile({ name: 'ب', tolerance: 1.5, items: [] }));
  rejects('non-finite tolerance is rejected', () => smart.saveSmartProfile({ name: 'ب', tolerance: Infinity, items: [] }));
  rejects('unknown profile ID is rejected', () => smart.saveSmartProfile({ id: 999999, name: 'ب', items: [] }));
  rejects('non-array profile items are rejected', () => smart.saveSmartProfile({ name: 'ب', items: {} }));
  rejects('unknown mapping role is rejected', () => smart.saveSmartProfile({
    name: 'ب', items: [{ role: 'other', item_id: rawNew.id, source_kind: 'prod_issue' }]
  }));
  rejects('unknown source kind is rejected', () => smart.saveSmartProfile({
    name: 'ب', items: [{ role: 'raw_new', item_id: rawNew.id, source_kind: 'other' }]
  }));
  rejects('missing item is rejected', () => smart.saveSmartProfile({
    name: 'ب', items: [{ role: 'raw_new', item_id: 999999, source_kind: 'prod_issue' }]
  }));
  rejects('one item cannot hold conflicting raw and output roles', () => smart.saveSmartProfile({
    name: 'ب', items: [
      { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
      { role: 'good', item_id: rawNew.id, source_kind: 'prod_receipt' }
    ]
  }));
  rejects('raw return cannot hide conflicting new and reworked roles', () => smart.saveSmartProfile({
    name: 'ب', items: [
      { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
      { role: 'raw_return', item_id: rawNew.id, source_kind: 'sale_return' },
      { role: 'raw_reworked', item_id: rawNew.id, source_kind: 'prod_issue' }
    ]
  }));

  for (const [label, amount] of [['negative', -1], ['infinite', Infinity], ['NaN', NaN], ['empty', '']]) {
    rejects(`${label} price amount is rejected`, () => smart.saveSmartPrice({
      profile_id: profile.id, role: 'raw_new_cost', amount, valid_from: '2026-11-01'
    }));
  }
  rejects('unknown price role is rejected', () => smart.saveSmartPrice({
    profile_id: profile.id, role: 'other', amount: 1, valid_from: '2026-11-01'
  }));
  for (const validFrom of ['', '2026-1-01', '2026-02-30', '2026-11-01T00:00:00']) {
    rejects(`invalid valid_from ${JSON.stringify(validFrom)} is rejected`, () => smart.saveSmartPrice({
      profile_id: profile.id, role: 'raw_new_cost', amount: 1, valid_from: validFrom
    }));
  }
  rejects('valid_to before valid_from is rejected', () => smart.saveSmartPrice({
    profile_id: profile.id, role: 'raw_new_cost', amount: 1, valid_from: '2026-11-02', valid_to: '2026-11-01'
  }));
  rejects('malformed valid_to is rejected', () => smart.saveSmartPrice({
    profile_id: profile.id, role: 'raw_new_cost', amount: 1, valid_from: '2026-11-01', valid_to: 'tomorrow'
  }));
  rejects('price save rejects a missing profile', () => smart.saveSmartPrice({
    profile_id: 999999, role: 'raw_new_cost', amount: 1, valid_from: '2026-11-01'
  }));
  rejects('price update rejects an unknown ID', () => smart.saveSmartPrice({
    id: 999999, profile_id: profile.id, role: 'raw_new_cost', amount: 1, valid_from: '2026-11-01'
  }));

  for (const [label, rate] of [['negative', -0.1], ['above one', 1.1], ['infinite', Infinity], ['NaN', NaN], ['empty', '']]) {
    rejects(`${label} target defect rate is rejected`, () => smart.saveSmartTarget({
      profile_id: profile.id, condition: 'new', defect_rate: rate, valid_from: '2026-11-01'
    }));
  }
  rejects('unknown target condition is rejected', () => smart.saveSmartTarget({
    profile_id: profile.id, condition: 'other', defect_rate: 0.1, valid_from: '2026-11-01'
  }));
  rejects('target save rejects invalid dates', () => smart.saveSmartTarget({
    profile_id: profile.id, condition: 'new', defect_rate: 0.1, valid_from: '2026-02-30'
  }));
  rejects('target save rejects a missing profile', () => smart.saveSmartTarget({
    profile_id: 999999, condition: 'new', defect_rate: 0.1, valid_from: '2026-11-01'
  }));
  rejects('target update rejects an unknown ID', () => smart.saveSmartTarget({
    id: 999999, profile_id: profile.id, condition: 'new', defect_rate: 0.1, valid_from: '2026-11-01'
  }));
  rejects('price list requires a positive profile ID', () => smart.listSmartPrices(0));
  rejects('target list requires a positive profile ID', () => smart.listSmartTargets(0));

  eq('all configuration APIs leave documents untouched', businessSnapshot(), beforeBusinessWrites);
  eq('all configuration APIs leave document lines untouched', businessSnapshot().doc_lines, beforeBusinessWrites.doc_lines);
  eq('all configuration APIs leave stock moves untouched', businessSnapshot().stock_moves, beforeBusinessWrites.stock_moves);

  const dbApiNames = [
    'smartReferences', 'smartProfilesList', 'smartProfileSave', 'smartPricesList', 'smartPriceSave',
    'smartTargetsList', 'smartTargetSave', 'smartReportRun'
  ];
  dbApiNames.forEach((name) => check(`db.js exports ${name}`, typeof db[name] === 'function'));
  eq('db profile wrapper returns the same profile list', db.smartProfilesList(), smart.listSmartProfiles());
  eq('db references wrapper returns the same references', db.smartReferences(), smart.smartReferences());

  const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
  session.ensureSeed();
  session.login('admin', 'admin123');
  db.addUser({
    username: 'reports-only', full_name: 'مستخدم تقارير', role: 'user',
    screens: ['reports'], perms: { view: true }
  }, session.makeCredentials('reports123'));

  let invoke = null;
  let ipcApi = null;
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return { ipcMain: { handle: (channel, handler) => { check('db IPC channel is registered', channel === 'db:invoke'); invoke = handler; } } };
    }
    return originalLoad.apply(this, arguments);
  };
  try {
    ipcApi = require(path.join(ROOT, 'src', 'main', 'ipc-db.js'))();
  } finally {
    Module._load = originalLoad;
  }
  check('IPC registration returns the API', !!ipcApi && typeof ipcApi.smartProfileSave === 'function');
  check('IPC handler was captured', typeof invoke === 'function');
  dbApiNames.forEach((name) => check(`IPC API exposes ${name}`, typeof ipcApi[name] === 'function'));

  session.login('reports-only', 'reports123');
  for (const [name, args] of [
    ['smartReferences', []], ['smartProfilesList', []], ['smartPricesList', [profile.id]], ['smartTargetsList', [profile.id]]
  ]) {
    const result = await invoke(null, name, ...args);
    check(`${name} allows reports.view`, result.ok === true, result);
  }
  for (const [name, payload] of [
    ['smartProfileSave', { name: 'ممنوع', items: [] }],
    ['smartPriceSave', { profile_id: profile.id, role: 'raw_new_cost', amount: 1, valid_from: '2026-11-01' }],
    ['smartTargetSave', { profile_id: profile.id, condition: 'new', defect_rate: 0.1, valid_from: '2026-11-01' }]
  ]) {
    const result = await invoke(null, name, payload);
    check(`${name} denies reports-only users with settings.manage`, result.ok === false && result.denied === true, result);
  }

  /* Task 2 owns runSmartReport. A temporary callable isolates Task 1's exact
     reports.view permission rule without implementing report behavior here. */
  const originalRun = smart.runSmartReport;
  smart.runSmartReport = () => ({ page: 'production' });
  try {
    const allowed = await invoke(null, 'smartReportRun', { page: 'production' });
    check('smartReportRun uses reports.view', allowed.ok === true, allowed);
    session.logout();
    const denied = await invoke(null, 'smartReportRun', { page: 'production' });
    check('smartReportRun denies a missing session', denied.ok === false && denied.denied === true, denied);
  } finally {
    if (originalRun === undefined) delete smart.runSmartReport;
    else smart.runSmartReport = originalRun;
  }

  session.login('admin', 'admin123');
  const ipcPrice = await invoke(null, 'smartPriceSave', {
    profile_id: profile.id, role: 'good_sale_price', amount: 20, valid_from: '2026-11-01'
  });
  check('settings.manage administrator can save through IPC', ipcPrice.ok === true && ipcPrice.data.amount === 20, ipcPrice);
  const ipcTarget = await invoke(null, 'smartTargetSave', {
    profile_id: profile.id, condition: 'new', defect_rate: 0.04, valid_from: '2026-12-01'
  });
  check('administrator can save targets through IPC', ipcTarget.ok === true && ipcTarget.data.defect_rate === 0.04, ipcTarget);
  const ipcProfile = await invoke(null, 'smartProfileSave', {
    id: profile.id, name: 'كبير عبر IPC', size_label: '1080', tolerance: 0,
    items: [{ role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' }]
  });
  check('administrator can save profiles through IPC', ipcProfile.ok === true && ipcProfile.data.name === 'كبير عبر IPC', ipcProfile);

  eq('IPC configuration still leaves documents untouched', businessSnapshot(), beforeBusinessWrites);
  eq('database integrity check passes', probe.pragma('integrity_check', { simple: true }), 'ok');
  eq('foreign key check passes', probe.pragma('foreign_key_check'), []);
}

run().catch((error) => {
  console.log('FATAL: ' + (error && error.stack ? error.stack : error));
  fail += 1;
}).finally(() => {
  try { if (probe) probe.close(); } catch (error) { /* ignore cleanup errors */ }
  try { if (db) db.close(); } catch (error) { /* ignore cleanup errors */ }
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (error) { /* ignore cleanup errors */ }
  console.log(`\n==== ${pass} passed, ${fail} failed ====`);
  app.exit(fail ? 1 : 0);
});
