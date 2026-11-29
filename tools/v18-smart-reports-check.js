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
let writer = null;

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

function rejectsMessage(name, fn, pattern) {
  let message = null;
  try { fn(); } catch (error) { message = error && error.message ? error.message : String(error); }
  check(name, !!message && pattern.test(message), { message });
}

function businessSnapshot(database = probe) {
  const out = {};
  for (const table of ['documents', 'doc_lines', 'stock_moves']) {
    out[table] = database.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
  }
  return out;
}

function stockSnapshot(database = probe) {
  return {
    documents: database.prepare('SELECT COUNT(*) n FROM documents').get().n,
    lines: database.prepare('SELECT COUNT(*) n FROM doc_lines').get().n,
    moves: database.prepare('SELECT COUNT(*) n FROM stock_moves').get().n,
    pieces: database.prepare('SELECT COALESCE(SUM(piece_delta),0) n FROM stock_moves').get().n
  };
}

function itemStockSnapshot(database = probe) {
  return database.prepare(`SELECT item_id,COALESCE(SUM(piece_delta),0) pieces
    FROM stock_moves GROUP BY item_id ORDER BY item_id`).all();
}

async function run() {
  db = require(path.join(ROOT, 'src', 'main', 'db.js'));
  const info = db.init(DATA);
  eq('test opens only its temporary sam.db', info.path, path.join(DATA, 'sam.db'));

  /* This require is deliberately after db.init: Task 1 RED is the missing
     smart module, and GREEN proves db.init initializes the smart schema. */
  const smart = require(path.join(ROOT, 'src', 'main', 'smart-reports.js'));
  probe = new Database(info.path, { readonly: true });
  writer = new Database(info.path);
  writer.pragma('foreign_keys = ON');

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
  let beforeBusinessWrites = businessSnapshot();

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
      ['is_closed', 'INTEGER', 1, '0', 0], ['mapping_json', 'TEXT', 0, null, 0],
      ['allocation_json', 'TEXT', 0, null, 0], ['note', 'TEXT', 0, null, 0],
      ['created_at', 'TEXT', 1, "datetime('now','localtime')", 0],
      ['updated_at', 'TEXT', 1, "datetime('now','localtime')", 0]
    ],
    smart_targets: [
      ['id', 'INTEGER', 0, null, 1], ['profile_id', 'INTEGER', 1, null, 0],
      ['item_id', 'INTEGER', 0, null, 0],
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
    smart_targets: [
      ['item_id', 'items', 'id', 'RESTRICT'], ['profile_id', 'smart_profiles', 'id', 'CASCADE']
    ]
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

  const legacyPath = path.join(DATA, 'legacy-smart.db');
  const legacy = new Database(legacyPath);
  legacy.exec(`
    CREATE TABLE items (id INTEGER PRIMARY KEY);
    CREATE TABLE smart_periods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL REFERENCES smart_profiles(id) ON DELETE CASCADE,
      date_from TEXT NOT NULL,
      date_to TEXT NOT NULL,
      is_closed INTEGER NOT NULL DEFAULT 0,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      UNIQUE(profile_id, date_from, date_to)
    );
    CREATE TABLE smart_targets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL REFERENCES smart_profiles(id) ON DELETE CASCADE,
      condition TEXT NOT NULL,
      defect_rate REAL NOT NULL,
      valid_from TEXT NOT NULL,
      valid_to TEXT,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
  `);
  smart.initSmart(legacy);
  const legacyPeriodColumns = legacy.prepare('PRAGMA table_info(smart_periods)').all().map((row) => row.name);
  const legacyTargetColumns = legacy.prepare('PRAGMA table_info(smart_targets)').all().map((row) => row.name);
  check('Task 1 databases gain period mapping snapshots idempotently', legacyPeriodColumns.includes('mapping_json'), legacyPeriodColumns);
  check('Task 1 databases gain period allocation snapshots idempotently', legacyPeriodColumns.includes('allocation_json'), legacyPeriodColumns);
  check('Task 1 databases gain item-specific targets idempotently', legacyTargetColumns.includes('item_id'), legacyTargetColumns);
  smart.initSmart(legacy);
  check('reinitializing a migrated Task 1 database keeps one copy of each additive column',
    legacy.prepare('PRAGMA table_info(smart_periods)').all().filter((row) => row.name === 'mapping_json').length === 1
    && legacy.prepare('PRAGMA table_info(smart_periods)').all().filter((row) => row.name === 'allocation_json').length === 1
    && legacy.prepare('PRAGMA table_info(smart_targets)').all().filter((row) => row.name === 'item_id').length === 1);
  legacy.close();
  smart.initSmart(writer);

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
    id: target.id, profile_id: profile.id, item_id: null, condition: 'new', defect_rate: 0.025,
    valid_from: '2026-11-01', valid_to: null, note: null
  };
  eq('saved target has the specified shape and defaults', target, expectedTarget);
  eq('target list returns the saved target', smart.listSmartTargets(profile.id), [expectedTarget]);
  eq('target save updates the existing ID', smart.saveSmartTarget({
    id: target.id, profile_id: profile.id, condition: 'reworked', defect_rate: 0.03,
    valid_from: '2026-11-01', valid_to: '2028-02-29', note: 'هدف محرز'
  }), {
    id: target.id, profile_id: profile.id, item_id: null, condition: 'reworked', defect_rate: 0.03,
    valid_from: '2026-11-01', valid_to: '2028-02-29', note: 'هدف محرز'
  });
  const itemTarget = smart.saveSmartTarget({
    profile_id: profile.id, item_id: rawNew.id, condition: 'new', defect_rate: 0.04,
    valid_from: '2026-11-01', note: 'هدف صنف'
  });
  eq('item-specific targets retain their item and public fields', itemTarget, {
    id: itemTarget.id, profile_id: profile.id, item_id: rawNew.id, condition: 'new', defect_rate: 0.04,
    valid_from: '2026-11-01', valid_to: null, note: 'هدف صنف'
  });
  check('target lists include item-specific rows', smart.listSmartTargets(profile.id).some((row) =>
    row.id === itemTarget.id && row.item_id === rawNew.id));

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
  for (const [role, sourceKind] of [
    ['raw_new', 'prod_receipt'], ['raw_reworked', 'sale'], ['raw_return', 'sale_return'],
    ['good', 'prod_issue'], ['defect_pre', 'sale'], ['defect_post', 'sale_return'],
    ['ready_made', 'prod_receipt']
  ]) {
    rejects(`${role} rejects incompatible source ${sourceKind}`, () => smart.saveSmartProfile({
      name: 'مصدر غير صالح', items: [{ role, item_id: rawNew.id, source_kind: sourceKind }]
    }));
  }
  const validReturnProfile = smart.saveSmartProfile({
    name: 'مرتجع صالح', items: [{ role: 'raw_return', item_id: rawNew.id, source_kind: 'prod_issue' }]
  });
  eq('raw_return accepts its production issue default', validReturnProfile.items[0].source_kind, 'prod_issue');
  const validExcludedProfile = smart.saveSmartProfile({
    name: 'مستبعد صالح', items: [{ role: 'excluded', item_id: rawNew.id, source_kind: 'sale_return' }]
  });
  eq('excluded accepts an allowed sales source', validExcludedProfile.items[0].source_kind, 'sale_return');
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
      { role: 'raw_return', item_id: rawNew.id, source_kind: 'prod_issue' },
      { role: 'raw_reworked', item_id: rawNew.id, source_kind: 'prod_issue' }
    ]
  }));
  rejectsMessage('one item and document source cannot carry two production roles', () => smart.saveSmartProfile({
    name: 'ربط غامض', items: [
      { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
      { role: 'raw_return', item_id: rawNew.id, source_kind: 'prod_issue' }
    ]
  }), /نوع المستند نفسه/);
  const distinctSourceReturn = smart.saveSmartProfile({
    name: 'مرتجع بمصدر مختلف', items: [
      { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
      { role: 'raw_return', item_id: rawNew.id, source_kind: 'prod_receipt' }
    ]
  });
  eq('the same item can be new issue and return receipt without key ambiguity',
    distinctSourceReturn.items.map((item) => [item.role, item.source_kind]),
    [['raw_new', 'prod_issue'], ['raw_return', 'prod_receipt']]);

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
  rejects('item-specific target rejects a missing item', () => smart.saveSmartTarget({
    profile_id: profile.id, item_id: 999999, condition: 'new', defect_rate: 0.1, valid_from: '2026-11-01'
  }));
  rejects('target update rejects an unknown ID', () => smart.saveSmartTarget({
    id: 999999, profile_id: profile.id, condition: 'new', defect_rate: 0.1, valid_from: '2026-11-01'
  }));
  rejects('price list requires a positive profile ID', () => smart.listSmartPrices(0));
  rejects('target list requires a positive profile ID', () => smart.listSmartTargets(0));

  eq('all configuration APIs leave documents untouched', businessSnapshot(), beforeBusinessWrites);
  eq('all configuration APIs leave document lines untouched', businessSnapshot().doc_lines, beforeBusinessWrites.doc_lines);
  eq('all configuration APIs leave stock moves untouched', businessSnapshot().stock_moves, beforeBusinessWrites.stock_moves);

  const hasProductionEngine = typeof smart.runSmartReport === 'function';
  eq('runSmartReport is exported', hasProductionEngine, true);
  if (hasProductionEngine) {
    const rawReturn = db.addItem({ code: 'RAW-RETURN', name: 'خام مرتجع', base_unit: 'أمبول', category: 'خام' });
    const bagRaw = db.addItem({ code: 'RAW-BAG', name: 'خام بوحدة كيس', base_unit: 'كيس', category: 'خام' });
    const otherWarehouse = db.addWarehouse({ code: 'W-SMART-2', name: 'مخزن الإنتاج الثاني', location: 'صنعاء' });
    const unitWarehouse = db.addWarehouse({ code: 'W-UNIT', name: 'مخزن اختبار الوحدات', location: 'صنعاء' });
    const ledgerWarehouse = db.addWarehouse({ code: 'W-LEDGER', name: 'مخزن اختبار دفتر المخزون', location: 'صنعاء' });
    const customer = db.addParty({ name: 'عميل النفخ للاختبار', type: 'customer' });

    const p = smart.saveSmartProfile({
      name: 'كبير', tolerance: 0,
      items: [
        { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
        { role: 'raw_reworked', item_id: rawRework.id, source_kind: 'prod_issue' },
        { role: 'good', item_id: good.id, source_kind: 'prod_receipt' },
        { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
        { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' }
      ]
    });
    db.saveDocument({
      kind: 'prod_issue', doc_date: '2026-11-05', warehouse_id: warehouse.id,
      lines: [
        { item_id: rawNew.id, warehouse_id: warehouse.id, pieces: 10800 },
        { item_id: rawRework.id, warehouse_id: warehouse.id, pieces: 10800 }
      ]
    });
    db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-11-20', warehouse_id: warehouse.id,
      lines: [
        { item_id: good.id, warehouse_id: warehouse.id, pieces: 14600, bucket: 'good' },
        { item_id: defectPre.id, warehouse_id: warehouse.id, pieces: 600, bucket: 'defect' },
        { item_id: defectPost.id, warehouse_id: warehouse.id, pieces: 1900, bucket: 'defect' }
      ]
    });
    const briefSnapshot = businessSnapshot();
    const brief = smart.runSmartReport({
      page: 'production', profileId: p.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [warehouse.id], closed: true
    });
    eq('brief fixture calculates 21600 issued and 17100 accounted', {
      issued: brief.rows[0].issued, accounted: brief.rows[0].accounted, difference: brief.rows[0].difference,
      status: brief.rows[0].status
    }, { issued: 21600, accounted: 17100, difference: 4500, status: 'shortage' });
    check('brief fixture yield is 14600 divided by 21600', Math.abs(brief.rows[0].yieldRate - 14600 / 21600) < 1e-9);
    eq('brief fixture open period is WIP', smart.runSmartReport({
      page: 'production', profileId: p.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [warehouse.id], closed: false
    }).rows[0].status, 'wip');
    check('brief fixture reports leave inventory unchanged', JSON.stringify(businessSnapshot()) === JSON.stringify(briefSnapshot));
    smart.saveSmartProfile({
      id: p.id, name: 'كبير', tolerance: 0,
      items: [
        { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
        { role: 'raw_reworked', item_id: rawRework.id, source_kind: 'prod_issue' },
        { role: 'raw_return', item_id: rawReturn.id, source_kind: 'prod_issue' },
        { role: 'good', item_id: good.id, source_kind: 'prod_receipt' },
        { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
        { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' },
        { role: 'ready_made', item_id: ready.id, source_kind: 'sale' }
      ]
    });
    db.saveDocument({
      kind: 'prod_issue', doc_date: '2026-11-25', warehouse_id: warehouse.id,
      lines: [{ item_id: rawReturn.id, warehouse_id: warehouse.id, pieces: 500 }]
    });
    db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-11-26', warehouse_id: warehouse.id,
      lines: [{ item_id: ready.id, warehouse_id: warehouse.id, pieces: 400, bucket: 'good' }]
    });

    /* Batch ownership and ledger ownership are independent exclusion guards. */
    const customerBatch = db.saveTolling({
      doc_date: '2026-11-01', party_id: customer.id, raw_item_id: rawNew.id,
      warehouse_id: warehouse.id, pieces_in: 2000, note: 'خام عميل'
    });
    const batchIssue = db.saveDocument({
      kind: 'prod_issue', doc_date: '2026-11-10', warehouse_id: warehouse.id, batch_id: customerBatch.id,
      lines: [{ item_id: rawNew.id, warehouse_id: warehouse.id, pieces: 777 }]
    });
    const batchReceipt = db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-11-11', warehouse_id: warehouse.id, batch_id: customerBatch.id,
      lines: [{ item_id: good.id, warehouse_id: warehouse.id, pieces: 123, bucket: 'good' }]
    });
    writer.prepare("UPDATE stock_moves SET is_customer=0 WHERE doc_id=? AND doc_type='prod_issue'").run(batchIssue.id);
    writer.prepare("UPDATE stock_moves SET is_customer=0 WHERE doc_id=? AND doc_type='prod_receipt'").run(batchReceipt.id);
    const flaggedIssue = db.saveDocument({
      kind: 'prod_issue', doc_date: '2026-11-12', warehouse_id: warehouse.id,
      lines: [{ item_id: rawNew.id, warehouse_id: warehouse.id, pieces: 999 }]
    });
    writer.prepare("UPDATE stock_moves SET is_customer=1 WHERE doc_id=? AND doc_type='prod_issue'").run(flaggedIssue.id);
    const flaggedReceipt = db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-11-13', warehouse_id: warehouse.id,
      lines: [{ item_id: good.id, warehouse_id: warehouse.id, pieces: 444, bucket: 'good' }]
    });
    writer.prepare("UPDATE stock_moves SET is_customer=1 WHERE doc_id=? AND doc_type='prod_receipt'").run(flaggedReceipt.id);

    db.saveDocument({
      kind: 'prod_issue', doc_date: '2026-11-30', warehouse_id: otherWarehouse.id,
      lines: [{ item_id: rawNew.id, warehouse_id: otherWarehouse.id, pieces: 1200 }]
    });
    db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-11-30', warehouse_id: otherWarehouse.id,
      lines: [{ item_id: good.id, warehouse_id: otherWarehouse.id, pieces: 300, bucket: 'good' }]
    });

    const unitItems = [
      { role: 'raw_new', item_id: bagRaw.id, source_kind: 'prod_issue' },
      { role: 'good', item_id: good.id, source_kind: 'prod_receipt' },
      { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
      { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' }
    ];
    const unitProfile = smart.saveSmartProfile({
      name: 'وحدات', tolerance: 0,
      items: unitItems
    });
    db.saveDocument({
      kind: 'prod_issue', doc_date: '2026-12-02', warehouse_id: unitWarehouse.id,
      lines: [{ item_id: bagRaw.id, warehouse_id: unitWarehouse.id, pieces: 1000 }]
    });
    db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-12-02', warehouse_id: unitWarehouse.id,
      lines: [{ item_id: good.id, warehouse_id: unitWarehouse.id, pieces: 600, bucket: 'good' }]
    });

    const historyRaw = db.addItem({ code: 'HIST-RAW', name: 'خام تاريخي', base_unit: 'أمبول', category: 'خام' });
    const historyGood = db.addItem({ code: 'HIST-GOOD', name: 'سليم تاريخي', base_unit: 'علبة', category: 'منتج تام' });
    const historyPre = db.addItem({ code: 'HIST-PRE', name: 'تالف قبل تاريخي', base_unit: 'علبة', category: 'منتج تام' });
    const historyPost = db.addItem({ code: 'HIST-POST', name: 'تالف بعد تاريخي', base_unit: 'علبة', category: 'منتج تام' });
    const historyWarehouse = db.addWarehouse({ code: 'W-HISTORY', name: 'مخزن التاريخ', location: 'صنعاء' });
    const historyItems = [
      { role: 'raw_new', item_id: historyRaw.id, source_kind: 'prod_issue' },
      { role: 'good', item_id: historyGood.id, source_kind: 'prod_receipt' },
      { role: 'defect_pre', item_id: historyPre.id, source_kind: 'prod_receipt' },
      { role: 'defect_post', item_id: historyPost.id, source_kind: 'prod_receipt' }
    ];
    const historyProfile = smart.saveSmartProfile({ name: 'تاريخ كافٍ', tolerance: 0, items: historyItems });
    const incompleteHistoryProfile = smart.saveSmartProfile({ name: 'تاريخ ناقص', tolerance: 0, items: historyItems });
    const historyPeriods = [
      ['2026-06-01', '2026-06-30', 4],
      ['2026-07-01', '2026-07-31', 8],
      ['2026-08-01', '2026-08-31', 12],
      ['2026-09-01', '2026-09-30', 16],
      ['2026-10-01', '2026-10-31', 20]
    ];
    for (const [dateFrom, dateTo, defects] of historyPeriods) {
      db.saveDocument({
        kind: 'prod_issue', doc_date: dateFrom, warehouse_id: historyWarehouse.id,
        lines: [{ item_id: historyRaw.id, warehouse_id: historyWarehouse.id, pieces: 200 }]
      });
      db.saveDocument({
        kind: 'prod_receipt', doc_date: dateTo, warehouse_id: historyWarehouse.id,
        lines: [
          { item_id: historyGood.id, warehouse_id: historyWarehouse.id, pieces: 200 - defects, bucket: 'good' },
          { item_id: historyPre.id, warehouse_id: historyWarehouse.id, pieces: defects, bucket: 'defect' }
        ]
      });
      smart.runSmartReport({
        page: 'production', profileId: historyProfile.id, dateFrom, dateTo,
        warehouseIds: [historyWarehouse.id], closed: true
      });
      if (dateFrom <= '2026-09-01') {
        smart.runSmartReport({
          page: 'production', profileId: incompleteHistoryProfile.id, dateFrom, dateTo,
          warehouseIds: [historyWarehouse.id], closed: true
        });
      }
    }
    smart.runSmartReport({
      page: 'production', profileId: incompleteHistoryProfile.id,
      dateFrom: '2026-10-01', dateTo: '2026-10-31', warehouseIds: [historyWarehouse.id], closed: false
    });
    db.saveDocument({
      kind: 'prod_issue', doc_date: '2026-11-05', warehouse_id: historyWarehouse.id,
      lines: [{ item_id: historyRaw.id, warehouse_id: historyWarehouse.id, pieces: 200 }]
    });
    db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-11-20', warehouse_id: historyWarehouse.id,
      lines: [
        { item_id: historyGood.id, warehouse_id: historyWarehouse.id, pieces: 188, bucket: 'good' },
        { item_id: historyPre.id, warehouse_id: historyWarehouse.id, pieces: 12, bucket: 'defect' }
      ]
    });
    db.saveDocument({
      kind: 'prod_issue', doc_date: '2026-12-05', warehouse_id: historyWarehouse.id,
      lines: [{ item_id: historyRaw.id, warehouse_id: historyWarehouse.id, pieces: 200 }]
    });
    db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-12-20', warehouse_id: historyWarehouse.id,
      lines: [
        { item_id: historyGood.id, warehouse_id: historyWarehouse.id, pieces: 182, bucket: 'good' },
        { item_id: historyPre.id, warehouse_id: historyWarehouse.id, pieces: 18, bucket: 'defect' }
      ]
    });
    const historyTarget = smart.saveSmartTarget({
      profile_id: historyProfile.id, condition: 'new', defect_rate: 0.05, valid_from: '2026-11-01'
    });
    smart.saveSmartTarget({
      profile_id: incompleteHistoryProfile.id, condition: 'new', defect_rate: 0.05, valid_from: '2026-11-01'
    });

    const lowRaw = db.addItem({ code: 'LOW-RAW', name: 'خام تاريخي قليل', base_unit: 'أمبول', category: 'خام' });
    const lowGood = db.addItem({ code: 'LOW-GOOD', name: 'سليم تاريخي قليل', base_unit: 'علبة', category: 'منتج تام' });
    const lowProfile = smart.saveSmartProfile({
      name: 'حجم غير كافٍ', tolerance: 0,
      items: [
        { role: 'raw_new', item_id: lowRaw.id, source_kind: 'prod_issue' },
        { role: 'good', item_id: lowGood.id, source_kind: 'prod_receipt' },
        { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
        { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' }
      ]
    });
    for (const [dateFrom, dateTo] of [
      ['2025-01-01', '2025-01-31'], ['2025-02-01', '2025-02-28'], ['2025-03-01', '2025-03-31'],
      ['2025-04-01', '2025-04-30'], ['2025-05-01', '2025-05-31']
    ]) {
      db.saveDocument({
        kind: 'prod_issue', doc_date: dateFrom, warehouse_id: historyWarehouse.id,
        lines: [{ item_id: lowRaw.id, warehouse_id: historyWarehouse.id, pieces: 160 }]
      });
      db.saveDocument({
        kind: 'prod_receipt', doc_date: dateTo, warehouse_id: historyWarehouse.id,
        lines: [{ item_id: lowGood.id, warehouse_id: historyWarehouse.id, pieces: 160, bucket: 'good' }]
      });
      smart.runSmartReport({
        page: 'production', profileId: lowProfile.id, dateFrom, dateTo,
        warehouseIds: [historyWarehouse.id], closed: true
      });
    }

    const snapshotlessProfile = smart.saveSmartProfile({ name: 'تاريخ بلا لقطة', tolerance: 0, items: historyItems });
    for (const [dateFrom, dateTo] of historyPeriods) {
      writer.prepare('INSERT INTO smart_periods(profile_id,date_from,date_to,is_closed) VALUES(?,?,?,1)')
        .run(snapshotlessProfile.id, dateFrom, dateTo);
    }
    const snapshotless = smart.runSmartReport({
      page: 'production', profileId: snapshotlessProfile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [historyWarehouse.id], closed: true
    }).rows.find((row) => row.condition === 'new');
    eq('closed periods without stored mapping snapshots never form a baseline', {
      baselineMedian: snapshotless.baselineMedian, baselineP75: snapshotless.baselineP75
    }, { baselineMedian: null, baselineP75: null });

    const sharedConditionProfile = smart.saveSmartProfile({
      name: 'تاريخ مشروط', tolerance: 0,
      items: [
        { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
        { role: 'raw_reworked', item_id: rawRework.id, source_kind: 'prod_issue' },
        { role: 'good', item_id: good.id, source_kind: 'prod_receipt' },
        { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
        { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' }
      ]
    });
    for (const [dateFrom, dateTo] of [
      ['2026-01-01', '2026-01-31'], ['2026-02-01', '2026-02-28'], ['2026-03-01', '2026-03-31'],
      ['2026-04-01', '2026-04-30'], ['2026-05-01', '2026-05-31']
    ]) {
      db.saveDocument({
        kind: 'prod_issue', doc_date: dateFrom, warehouse_id: historyWarehouse.id,
        lines: [
          { item_id: rawNew.id, warehouse_id: historyWarehouse.id, pieces: 100 },
          { item_id: rawRework.id, warehouse_id: historyWarehouse.id, pieces: 100 }
        ]
      });
      db.saveDocument({
        kind: 'prod_receipt', doc_date: dateTo, warehouse_id: historyWarehouse.id,
        lines: [
          { item_id: good.id, warehouse_id: historyWarehouse.id, pieces: 190, bucket: 'good' },
          { item_id: defectPre.id, warehouse_id: historyWarehouse.id, pieces: 10, bucket: 'defect' }
        ]
      });
      smart.runSmartReport({
        page: 'production', profileId: sharedConditionProfile.id, dateFrom, dateTo,
        warehouseIds: [historyWarehouse.id], closed: true
      });
    }
    db.saveDocument({
      kind: 'prod_issue', doc_date: '2026-06-05', warehouse_id: historyWarehouse.id,
      lines: [
        { item_id: rawNew.id, warehouse_id: historyWarehouse.id, pieces: 100 },
        { item_id: rawRework.id, warehouse_id: historyWarehouse.id, pieces: 100 }
      ]
    });
    db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-06-20', warehouse_id: historyWarehouse.id,
      lines: [
        { item_id: good.id, warehouse_id: historyWarehouse.id, pieces: 190, bucket: 'good' },
        { item_id: defectPre.id, warehouse_id: historyWarehouse.id, pieces: 10, bucket: 'defect' }
      ]
    });
    const sharedCondition = smart.runSmartReport({
      page: 'production', profileId: sharedConditionProfile.id, dateFrom: '2026-06-01', dateTo: '2026-06-30',
      warehouseIds: [historyWarehouse.id], closed: true
    });
    eq('combined history can baseline shared output without inventing condition rates', {
      combined: sharedCondition.rows[0].baselineMedian,
      newBaseline: sharedCondition.rows.find((row) => row.condition === 'new').baselineMedian,
      reworkedBaseline: sharedCondition.rows.find((row) => row.condition === 'reworked').baselineMedian
    }, { combined: 0.05, newBaseline: null, reworkedBaseline: null });
    const sharedStored = probe.prepare(
      'SELECT allocation_json FROM smart_periods WHERE profile_id=? AND date_from=? AND date_to=?'
    ).get(sharedConditionProfile.id, '2026-01-01', '2026-01-31');
    eq('shared-output periods without allocation keep a null allocation snapshot', sharedStored.allocation_json, null);

    const manualHistoryProfile = smart.saveSmartProfile({
      name: 'تاريخ بتوزيع يدوي', tolerance: 0,
      items: [
        { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
        { role: 'raw_reworked', item_id: rawRework.id, source_kind: 'prod_issue' },
        { role: 'good', item_id: good.id, source_kind: 'prod_receipt' },
        { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
        { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' }
      ]
    });
    const manualAllocation = { preNew: 4, preReworked: 6, postNew: 0, postReworked: 0 };
    for (const [dateFrom, dateTo] of [
      ['2027-01-01', '2027-01-31'], ['2027-02-01', '2027-02-28'],
      ['2027-03-01', '2027-03-31'], ['2027-04-01', '2027-04-30'], ['2027-05-01', '2027-05-31']
    ]) {
      db.saveDocument({
        kind: 'prod_issue', doc_date: dateFrom, warehouse_id: historyWarehouse.id,
        lines: [
          { item_id: rawNew.id, warehouse_id: historyWarehouse.id, pieces: 200 },
          { item_id: rawRework.id, warehouse_id: historyWarehouse.id, pieces: 200 }
        ]
      });
      db.saveDocument({
        kind: 'prod_receipt', doc_date: dateTo, warehouse_id: historyWarehouse.id,
        lines: [
          { item_id: good.id, warehouse_id: historyWarehouse.id, pieces: 380, bucket: 'good' },
          { item_id: defectPre.id, warehouse_id: historyWarehouse.id, pieces: 10, bucket: 'defect' }
        ]
      });
      smart.runSmartReport({
        page: 'production', profileId: manualHistoryProfile.id, dateFrom, dateTo,
        warehouseIds: [historyWarehouse.id], closed: true, defectAllocation: manualAllocation
      });
    }
    db.saveDocument({
      kind: 'prod_issue', doc_date: '2027-06-05', warehouse_id: historyWarehouse.id,
      lines: [
        { item_id: rawNew.id, warehouse_id: historyWarehouse.id, pieces: 200 },
        { item_id: rawRework.id, warehouse_id: historyWarehouse.id, pieces: 200 }
      ]
    });
    db.saveDocument({
      kind: 'prod_receipt', doc_date: '2027-06-20', warehouse_id: historyWarehouse.id,
      lines: [
        { item_id: good.id, warehouse_id: historyWarehouse.id, pieces: 380, bucket: 'good' },
        { item_id: defectPre.id, warehouse_id: historyWarehouse.id, pieces: 10, bucket: 'defect' }
      ]
    });
    const manualBaseline = smart.runSmartReport({
      page: 'production', profileId: manualHistoryProfile.id, dateFrom: '2027-06-01', dateTo: '2027-06-30',
      warehouseIds: [historyWarehouse.id], closed: true, defectAllocation: manualAllocation
    });
    eq('stored manual allocations reproduce condition-specific historical baselines', {
      newMedian: manualBaseline.rows.find((row) => row.condition === 'new').baselineMedian,
      reworkedMedian: manualBaseline.rows.find((row) => row.condition === 'reworked').baselineMedian,
      newP75: manualBaseline.rows.find((row) => row.condition === 'new').baselineP75,
      reworkedP75: manualBaseline.rows.find((row) => row.condition === 'reworked').baselineP75
    }, { newMedian: 0.02, reworkedMedian: 0.03, newP75: 0.02, reworkedP75: 0.03 });
    const manualStored = probe.prepare(
      'SELECT allocation_json FROM smart_periods WHERE profile_id=? AND date_from=? AND date_to=?'
    ).get(manualHistoryProfile.id, '2027-01-01', '2027-01-31');
    eq('manual allocation snapshots are persisted as JSON', JSON.parse(manualStored.allocation_json), manualAllocation);

    const ledgerProfile = smart.saveSmartProfile({
      name: 'دفتر مخزون', tolerance: 0,
      items: [
        { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
        { role: 'good', item_id: good.id, source_kind: 'prod_receipt' },
        { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
        { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' }
      ]
    });
    db.saveDocument({
      kind: 'prod_issue', doc_date: '2026-11-15', warehouse_id: ledgerWarehouse.id,
      lines: [{ item_id: rawNew.id, warehouse_id: ledgerWarehouse.id, pieces: 100 }]
    });
    const ledgerReceipt = db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-11-16', warehouse_id: ledgerWarehouse.id,
      lines: [{ item_id: good.id, warehouse_id: ledgerWarehouse.id, pieces: 90, bucket: 'good' }]
    });
    writer.prepare("UPDATE stock_moves SET piece_delta=89 WHERE doc_id=? AND doc_type='prod_receipt'").run(ledgerReceipt.id);

    let productionBusinessSnapshot = businessSnapshot();
    let productionStockSnapshot = stockSnapshot();
    beforeBusinessWrites = productionBusinessSnapshot;
    const productionFilter = {
      page: 'production', profileId: p.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [warehouse.id], closed: true
    };
    const r = smart.runSmartReport(productionFilter);
    eq('production result has the exact public contract keys', Object.keys(r), [
      'page', 'title', 'subtitle', 'generatedAt', 'filters', 'summary', 'rows', 'totals', 'charts', 'quality', 'provenance'
    ]);
    eq('production result identifies its page', r.page, 'production');
    eq('production rows start with the combined reconciliation', r.rows.map((row) => row.condition), ['combined', 'new', 'reworked']);
    eq('production row has the exact contract fields', Object.keys(r.rows[0]), [
      'profileId', 'profileName', 'condition', 'unit', 'issued', 'good', 'defectPre', 'defectPost', 'rawReturn',
      'accounted', 'difference', 'status', 'attribution', 'yieldRate', 'defectRate', 'baselineMedian', 'baselineP75', 'target',
      'defectStatus', 'rawCost', 'productionValue', 'margin', 'estimated'
    ]);
    eq('new and reworked raw both enter issued quantity', r.rows[0].issued, 21600);
    eq('raw returns are accounted but are not good output', {
      good: r.rows[0].good, rawReturn: r.rows[0].rawReturn, accounted: r.rows[0].accounted
    }, { good: 14600, rawReturn: 500, accounted: 17600 });
    eq('closed production difference is issued minus all accounted output', r.rows[0].difference, 4000);
    eq('closed positive difference beyond tolerance is shortage', r.rows[0].status, 'shortage');
    check('production yield uses all issued raw', Math.abs(r.rows[0].yieldRate - 14600 / 21600) < 1e-9, r.rows[0].yieldRate);
    check('production defect rate includes pre and post defects', Math.abs(r.rows[0].defectRate - 2500 / 21600) < 1e-9, r.rows[0].defectRate);
    eq('condition rows preserve the raw input split', [r.rows[1].issued, r.rows[2].issued], [10800, 10800]);
    eq('combined attribution is explicitly combined', r.rows[0].attribution, 'combined');
    eq('two issued raw conditions without allocation have no attributed defects', r.rows.slice(1).map((row) => ({
      defectPre: row.defectPre, defectPost: row.defectPost, defectRate: row.defectRate, attribution: row.attribution
    })), [
      { defectPre: null, defectPost: null, defectRate: null, attribution: 'unavailable' },
      { defectPre: null, defectPost: null, defectRate: null, attribution: 'unavailable' }
    ]);
    const allocated = smart.runSmartReport({
      ...productionFilter,
      defectAllocation: { preNew: 200, preReworked: 400, postNew: 900, postReworked: 1000 }
    });
    eq('a complete manual allocation attributes pre and post defects by raw condition', allocated.rows.slice(1).map((row) => ({
      defectPre: row.defectPre, defectPost: row.defectPost, attribution: row.attribution
    })), [
      { defectPre: 200, defectPost: 900, attribution: 'manual' },
      { defectPre: 400, defectPost: 1000, attribution: 'manual' }
    ]);
    check('manual allocation calculates the new-condition defect rate',
      Math.abs(allocated.rows[1].defectRate - 1100 / 10800) < 1e-9, allocated.rows[1].defectRate);
    check('manual allocation calculates the reworked-condition defect rate',
      Math.abs(allocated.rows[2].defectRate - 1400 / 10800) < 1e-9, allocated.rows[2].defectRate);
    for (const [label, defectAllocation, expected] of [
      ['missing field', { preNew: 200, preReworked: 400, postNew: 900 }, /أدخل كميات توزيع التالف الأربع كاملة/],
      ['wrong pre sum', { preNew: 201, preReworked: 400, postNew: 900, postReworked: 1000 }, /مجموع تالف قبل الإنتاج/],
      ['wrong post sum', { preNew: 200, preReworked: 400, postNew: 900, postReworked: 1001 }, /مجموع تالف بعد الإنتاج/],
      ['negative quantity', { preNew: -1, preReworked: 601, postNew: 900, postReworked: 1000 }, /أرقاماً غير سالبة/]
    ]) {
      rejectsMessage(`manual allocation with ${label} returns a specific Arabic error`,
        () => smart.runSmartReport({ ...productionFilter, defectAllocation }), expected);
    }
    const storedPeriod = probe.prepare(
      'SELECT * FROM smart_periods WHERE profile_id=? AND date_from=? AND date_to=?'
    ).get(p.id, productionFilter.dateFrom, productionFilter.dateTo);
    const storedMapping = typeof storedPeriod.mapping_json === 'string' ? JSON.parse(storedPeriod.mapping_json) : null;
    eq('the first run stores the active mapping snapshot in its smart period', storedMapping?.map((row) => row.role).sort(), [
      'defect_post', 'defect_pre', 'good', 'raw_new', 'raw_reworked'
    ]);
    eq('rerunning an existing unallocated period does not replace its allocation snapshot', storedPeriod.allocation_json, null);
    eq('batch-linked documents are excluded even without customer-flagged moves', r.rows[0].issued, 21600);
    eq('customer-flagged ledger documents are excluded without a batch', r.rows[0].good, 14600);
    eq('ready-made receipts never enter production output', r.rows[0].good, 14600);
    check('matching production documents and ledger are reported as quality ok', r.quality.some((entry) =>
      entry.level === 'ok' && entry.code === 'ledger_consistent'));
    eq('missing prices leave raw cost and margin null', {
      rawCost: r.rows[0].rawCost, productionValue: r.rows[0].productionValue, margin: r.rows[0].margin,
      estimated: r.rows[0].estimated
    }, { rawCost: null, productionValue: null, margin: null, estimated: false });
    check('missing prices are reported as a quality warning', r.quality.some((entry) => entry.level === 'warn' && entry.code === 'prices_missing'));
    check('customer raw exclusion is reported as a quality rule', r.quality.some((entry) => entry.code === 'customer_raw_excluded'));
    check('summary entries have the exact contract fields', r.summary.every((entry) =>
      ['key', 'label', 'value', 'unit', 'tone'].every((key) => Object.hasOwn(entry, key))));
    eq('production totals mirror the combined row', {
      issued: r.totals.issued, good: r.totals.good, defectPre: r.totals.defectPre,
      defectPost: r.totals.defectPost, rawReturn: r.totals.rawReturn,
      accounted: r.totals.accounted, difference: r.totals.difference
    }, { issued: 21600, good: 14600, defectPre: 600, defectPost: 1900, rawReturn: 500, accounted: 17600, difference: 4000 });
    const stack = r.charts.find((chart) => chart.type === 'stack');
    check('production includes a stacked reconciliation chart', !!stack);
    if (stack) {
      eq('stack chart has the exact contract fields', Object.keys(stack), ['type', 'key', 'title', 'total', 'segments']);
      eq('stack segments reconcile to issued raw', stack.segments.reduce((sum, segment) => sum + segment.value, 0), 21600);
      check('stack segments have the exact contract fields', stack.segments.every((segment) =>
        ['key', 'label', 'value', 'color'].every((key) => Object.hasOwn(segment, key))));
    }
    const bars = r.charts.find((chart) => chart.type === 'bars');
    check('production includes new versus reworked defect bars', !!bars);
    if (bars) {
      eq('bar chart has the exact contract fields', Object.keys(bars), ['type', 'key', 'title', 'labels', 'series']);
      check('bar series have the exact contract fields', bars.series.every((series) =>
        ['key', 'label', 'color', 'values'].every((key) => Object.hasOwn(series, key))));
    }
    check('quality entries have the exact contract fields', r.quality.every((entry) =>
      ['level', 'code', 'text'].every((key) => Object.hasOwn(entry, key))));
    check('provenance records source and rules', typeof r.provenance.source === 'string' && Array.isArray(r.provenance.rules));

    const open = smart.runSmartReport({ ...productionFilter, closed: false });
    eq('open positive difference is WIP rather than shortage', open.rows[0].status, 'wip');
    eq('open period state is stored for the selected range only', probe.prepare(
      'SELECT is_closed FROM smart_periods WHERE profile_id=? AND date_from=? AND date_to=?'
    ).get(p.id, '2026-11-01', '2026-11-30'), { is_closed: 0 });
    eq('running production creates no extra period rows', probe.prepare(
      'SELECT COUNT(*) AS count FROM smart_periods WHERE profile_id=?'
    ).get(p.id).count, 1);

    const rawNewPrice = smart.saveSmartPrice({
      profile_id: p.id, role: 'raw_new_cost', amount: 2, valid_from: '2026-11-01'
    });
    const rawReworkPrice = smart.saveSmartPrice({
      profile_id: p.id, role: 'raw_reworked_cost', amount: 3, valid_from: '2026-11-01'
    });
    const goodPrice = smart.saveSmartPrice({
      profile_id: p.id, role: 'good_sale_price', amount: 5, valid_from: '2026-11-30'
    });
    const priced = smart.runSmartReport(productionFilter);
    eq('valid dateTo prices calculate raw cost, production value, and margin', {
      rawCost: priced.rows[0].rawCost, productionValue: priced.rows[0].productionValue,
      margin: priced.rows[0].margin, estimated: priced.rows[0].estimated
    }, { rawCost: 54000, productionValue: 73000, margin: 19000, estimated: false });
    for (const price of [rawNewPrice, rawReworkPrice, goodPrice]) {
      smart.saveSmartPrice({
        id: price.id, profile_id: p.id, role: price.role, amount: price.amount, valid_from: '2026-12-01'
      });
    }
    const noCurrentPrice = smart.runSmartReport(productionFilter);
    eq('future-only prices are not silently applied to a historical period', {
      rawCost: noCurrentPrice.rows[0].rawCost, productionValue: noCurrentPrice.rows[0].productionValue,
      margin: noCurrentPrice.rows[0].margin, estimated: noCurrentPrice.rows[0].estimated
    }, { rawCost: null, productionValue: null, margin: null, estimated: false });
    const fallback = smart.runSmartReport({ ...productionFilter, allowCurrentPriceFallback: true });
    eq('future-only prices are not used as current-price fallback', {
      rawCost: fallback.rows[0].rawCost, productionValue: fallback.rows[0].productionValue,
      margin: fallback.rows[0].margin, estimated: fallback.rows[0].estimated
    }, { rawCost: null, productionValue: null, margin: null, estimated: false });
    check('future-only fallback is not reported as estimated', !fallback.quality.some((entry) => entry.code === 'prices_estimated'));

    const fallbackWarehouse = db.addWarehouse({ code: 'W-PRICE-FALLBACK', name: 'مخزن السعر الحالي', location: 'صنعاء' });
    const fallbackProfile = smart.saveSmartProfile({
      name: 'سعر حالي صالح', tolerance: 0,
      items: [
        { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
        { role: 'good', item_id: good.id, source_kind: 'prod_receipt' },
        { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
        { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' }
      ]
    });
    db.saveDocument({
      kind: 'prod_issue', doc_date: '2026-09-05', warehouse_id: fallbackWarehouse.id,
      lines: [{ item_id: rawNew.id, warehouse_id: fallbackWarehouse.id, pieces: 100 }]
    });
    db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-09-20', warehouse_id: fallbackWarehouse.id,
      lines: [{ item_id: good.id, warehouse_id: fallbackWarehouse.id, pieces: 90, bucket: 'good' }]
    });
    const today = new Date();
    const localToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    smart.saveSmartPrice({ profile_id: fallbackProfile.id, role: 'raw_new_cost', amount: 99, valid_from: '2026-01-01', valid_to: '2026-08-31' });
    smart.saveSmartPrice({ profile_id: fallbackProfile.id, role: 'raw_new_cost', amount: 88, valid_from: '2099-01-01' });
    smart.saveSmartPrice({ profile_id: fallbackProfile.id, role: 'raw_new_cost', amount: 2, valid_from: localToday });
    smart.saveSmartPrice({ profile_id: fallbackProfile.id, role: 'good_sale_price', amount: 5, valid_from: localToday });
    const validCurrentFallback = smart.runSmartReport({
      page: 'production', profileId: fallbackProfile.id, dateFrom: '2026-09-01', dateTo: '2026-09-30',
      warehouseIds: [fallbackWarehouse.id], allowCurrentPriceFallback: true
    });
    eq('current-price fallback chooses the row valid today and marks it estimated', {
      rawCost: validCurrentFallback.rows[0].rawCost, productionValue: validCurrentFallback.rows[0].productionValue,
      margin: validCurrentFallback.rows[0].margin, estimated: validCurrentFallback.rows[0].estimated
    }, { rawCost: 200, productionValue: 450, margin: 250, estimated: true });
    check('valid current fallback is reported as a quality warning', validCurrentFallback.quality.some((entry) => entry.code === 'prices_estimated'));
    const openEndedPrice = smart.runSmartReport({
      page: 'production', profileId: fallbackProfile.id, warehouseIds: [fallbackWarehouse.id]
    });
    eq('open-ended and all-period valuations mark today price as estimated', {
      rawCost: openEndedPrice.rows[0].rawCost, productionValue: openEndedPrice.rows[0].productionValue,
      margin: openEndedPrice.rows[0].margin, estimated: openEndedPrice.rows[0].estimated
    }, { rawCost: 200, productionValue: 450, margin: 250, estimated: true });
    check('open-ended estimated pricing is disclosed even without fallback opt-in',
      openEndedPrice.quality.some((entry) => entry.code === 'prices_estimated'));

    productionBusinessSnapshot = businessSnapshot();
    productionStockSnapshot = stockSnapshot();
    const oneWarehouse = smart.runSmartReport({
      ...productionFilter, dateFrom: '2026-11-30', dateTo: '2026-11-30', warehouseIds: [otherWarehouse.id]
    });
    eq('date boundaries and one warehouse filter are applied to direct rows', {
      issued: oneWarehouse.rows[0].issued, good: oneWarehouse.rows[0].good, difference: oneWarehouse.rows[0].difference
    }, { issued: 1200, good: 300, difference: 900 });
    eq('one issued raw condition attributes defects automatically', {
      condition: oneWarehouse.rows[1].condition, defectRate: oneWarehouse.rows[1].defectRate,
      attribution: oneWarehouse.rows[1].attribution
    }, { condition: 'new', defectRate: 0, attribution: 'automatic' });
    eq('a mapped but unissued raw condition has no attributed defect rate', {
      defectRate: oneWarehouse.rows[2].defectRate, attribution: oneWarehouse.rows[2].attribution
    }, { defectRate: null, attribution: 'unavailable' });
    const blankAllocation = smart.runSmartReport({
      ...productionFilter, dateFrom: '2026-11-30', dateTo: '2026-11-30', warehouseIds: [otherWarehouse.id],
      defectAllocation: { preNew: null, preReworked: null, postNew: null, postReworked: null }
    });
    eq('blank allocation inputs mean no manual allocation and keep automatic attribution',
      { attribution: blankAllocation.rows[1].attribution, defectRate: blankAllocation.rows[1].defectRate },
      { attribution: 'automatic', defectRate: 0 });
    const twoWarehouses = smart.runSmartReport({ ...productionFilter, warehouseIds: [warehouse.id, otherWarehouse.id] });
    eq('multiple warehouse filters include both selected warehouses', {
      issued: twoWarehouses.rows[0].issued, accounted: twoWarehouses.rows[0].accounted
    }, { issued: 22800, accounted: 17900 });

    const incompatible = smart.runSmartReport({
      page: 'production', profileId: unitProfile.id, dateFrom: '2026-12-01', dateTo: '2026-12-31',
      warehouseIds: [unitWarehouse.id], closed: true
    });
    eq('bag versus ampoule units are incompatible', incompatible.rows[0].status, 'incompatible');
    eq('incompatible units never produce mixed-unit accounted or difference totals', {
      accounted: incompatible.rows[0].accounted, difference: incompatible.rows[0].difference,
      yieldRate: incompatible.rows[0].yieldRate, defectRate: incompatible.rows[0].defectRate
    }, { accounted: null, difference: null, yieldRate: null, defectRate: null });
    check('incompatible units are reported as bad quality data', incompatible.quality.some((entry) =>
      entry.level === 'bad' && entry.code === 'units_incompatible'));
    writer.prepare('UPDATE items SET base_unit=? WHERE id=?').run(' أمبول ', bagRaw.id);
    const normalized = smart.runSmartReport({
      page: 'production', profileId: unitProfile.id, dateFrom: '2026-12-01', dateTo: '2026-12-31',
      warehouseIds: [unitWarehouse.id], closed: true
    });
    eq('normalized Arabic ampoule and box units compare one to one', {
      unit: normalized.rows[0].unit, issued: normalized.rows[0].issued,
      accounted: normalized.rows[0].accounted, difference: normalized.rows[0].difference, status: normalized.rows[0].status
    }, { unit: 'أمبول / علبة (1:1)', issued: 1000, accounted: 600, difference: 400, status: 'shortage' });

    const missingRoleProfile = smart.saveSmartProfile({
      name: 'ربط ناقص', tolerance: 0,
      items: [
        { role: 'raw_new', item_id: bagRaw.id, source_kind: 'prod_issue' },
        { role: 'good', item_id: good.id, source_kind: 'prod_receipt' },
        { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' }
      ]
    });
    const missingRole = smart.runSmartReport({
      page: 'production', profileId: missingRoleProfile.id, dateFrom: '2026-12-01', dateTo: '2026-12-31',
      warehouseIds: [unitWarehouse.id], closed: true
    }).rows[0];
    eq('a missing required production role makes reconciliation incomplete', {
      status: missingRole.status, accounted: missingRole.accounted, difference: missingRole.difference
    }, { status: 'incomplete', accounted: null, difference: null });
    const unknownProduction = db.addItem({ code: 'UNMAPPED-PRODUCTION', name: 'إنتاج غير مرتبط بأي قالب', base_unit: 'علبة', category: 'منتج تام' });
    db.saveDocument({
      kind: 'prod_receipt', doc_date: '2026-11-24', warehouse_id: warehouse.id,
      lines: [{ item_id: unknownProduction.id, warehouse_id: warehouse.id, pieces: 7, bucket: 'good' }]
    });
    productionBusinessSnapshot = businessSnapshot();
    productionStockSnapshot = stockSnapshot();
    const unmappedProfile = smart.saveSmartProfile({
      name: 'سطر غير مصنف', tolerance: 0,
      items: [
        { role: 'raw_new', item_id: rawNew.id, source_kind: 'prod_issue' },
        { role: 'raw_reworked', item_id: rawRework.id, source_kind: 'prod_issue' },
        { role: 'good', item_id: good.id, source_kind: 'prod_receipt' },
        { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
        { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' }
      ]
    });
    const unmapped = smart.runSmartReport({
      page: 'production', profileId: unmappedProfile.id, dateFrom: '2026-11-24', dateTo: '2026-11-24',
      warehouseIds: [warehouse.id], closed: true
    });
    eq('any unmapped production line nulls reconciliation totals', {
      status: unmapped.rows[0].status, accounted: unmapped.rows[0].accounted, difference: unmapped.rows[0].difference
    }, { status: 'incomplete', accounted: null, difference: null });
    check('unmapped production lines are reported as a quality warning', unmapped.quality.some((entry) =>
      entry.code === 'unmapped_production_lines'));
    const mixedMappedUnmapped = smart.runSmartReport({
      page: 'production', profileId: unmappedProfile.id, dateFrom: '2026-11-20', dateTo: '2026-11-24',
      warehouseIds: [warehouse.id], closed: true
    });
    eq('a wholly unmapped document invalidates an otherwise mapped reconciliation', {
      status: mixedMappedUnmapped.rows[0].status, accounted: mixedMappedUnmapped.rows[0].accounted,
      difference: mixedMappedUnmapped.rows[0].difference
    }, { status: 'incomplete', accounted: null, difference: null });

    const priorPeriods = probe.prepare(
      'SELECT * FROM smart_periods WHERE profile_id=? AND date_to<? ORDER BY id'
    ).all(historyProfile.id, '2026-11-01');
    smart.runSmartReport({
      page: 'production', profileId: historyProfile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [historyWarehouse.id], closed: true
    });
    const immutablePeriodBefore = probe.prepare(
      'SELECT mapping_json,allocation_json FROM smart_periods WHERE profile_id=? AND date_from=? AND date_to=?'
    ).get(historyProfile.id, '2026-11-01', '2026-11-30');
    const alternateGood = db.addItem({ code: 'HIST-GOOD-ALT', name: 'سليم بديل', base_unit: 'علبة', category: 'منتج تام' });
    smart.saveSmartProfile({
      id: historyProfile.id, name: 'تاريخ كافٍ', tolerance: 0,
      items: historyItems.map((mapping) => mapping.role === 'good' ? { ...mapping, item_id: alternateGood.id } : mapping)
    });
    const changedMapping = smart.runSmartReport({
      page: 'production', profileId: historyProfile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [historyWarehouse.id], closed: true, operationalNote: 'ملاحظة إعادة التشغيل'
    });
    const immutablePeriodAfter = probe.prepare(
      'SELECT mapping_json,allocation_json,is_closed,note FROM smart_periods WHERE profile_id=? AND date_from=? AND date_to=?'
    ).get(historyProfile.id, '2026-11-01', '2026-11-30');
    eq('same-period rerun after profile edit preserves both immutable snapshots', {
      mapping_json: immutablePeriodAfter.mapping_json,
      allocation_json: immutablePeriodAfter.allocation_json
    }, immutablePeriodBefore);
    eq('same-period rerun updates closure and operational note only', {
      is_closed: immutablePeriodAfter.is_closed, note: immutablePeriodAfter.note
    }, { is_closed: 1, note: 'ملاحظة إعادة التشغيل' });
    eq('operational note is returned in report filter metadata', changedMapping.filters.operationalNote, 'ملاحظة إعادة التشغيل');
    eq('current mapping changes cannot rewrite historical baseline snapshots', {
      status: changedMapping.rows[0].status,
      baselineMedian: changedMapping.rows.find((row) => row.condition === 'new').baselineMedian,
      baselineP75: changedMapping.rows.find((row) => row.condition === 'new').baselineP75
    }, { status: 'shortage', baselineMedian: 0.06, baselineP75: 0.08 });
    eq('historical recomputation never mutates prior closed periods', probe.prepare(
      'SELECT * FROM smart_periods WHERE profile_id=? AND date_to<? ORDER BY id'
    ).all(historyProfile.id, '2026-11-01'), priorPeriods);
    smart.saveSmartProfile({ id: historyProfile.id, name: 'تاريخ كافٍ', tolerance: 0, items: historyItems });
    const historical = smart.runSmartReport({
      page: 'production', profileId: historyProfile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [historyWarehouse.id], closed: true
    });
    const historicalNew = historical.rows.find((row) => row.condition === 'new');
    eq('five complete prior periods totaling 1000 issued units form a baseline', {
      baselineMedian: historicalNew.baselineMedian, baselineP75: historicalNew.baselineP75,
      target: historicalNew.target, defectStatus: historicalNew.defectStatus
    }, { baselineMedian: 0.06, baselineP75: 0.08, target: 0.05, defectStatus: 'above_target' });
    const boundedHistory = smart.runSmartReport({
      page: 'production', profileId: historyProfile.id, dateTo: '2026-10-31',
      warehouseIds: [historyWarehouse.id], closed: true
    }).rows.find((row) => row.condition === 'new');
    eq('a historical end date excludes later saved periods from the baseline', {
      baselineMedian: boundedHistory.baselineMedian, baselineP75: boundedHistory.baselineP75
    }, { baselineMedian: 0.06, baselineP75: 0.08 });
    const withoutHistory = smart.runSmartReport({
      page: 'production', profileId: historyProfile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [historyWarehouse.id], closed: true, compareHistory: false
    });
    eq('compareHistory false removes baseline fields and chart series', {
      median: withoutHistory.rows.find((row) => row.condition === 'new').baselineMedian,
      p75: withoutHistory.rows.find((row) => row.condition === 'new').baselineP75,
      series: withoutHistory.charts.find((chart) => chart.key === 'defects_by_condition').series.map((series) => series.key),
      flag: withoutHistory.filters.compareHistory
    }, { median: null, p75: null, series: ['defect_rate', 'target'], flag: false });
    const withoutTargets = smart.runSmartReport({
      page: 'production', profileId: historyProfile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [historyWarehouse.id], closed: true, compareTargets: false
    });
    eq('compareTargets false removes target fields and chart series', {
      target: withoutTargets.rows.find((row) => row.condition === 'new').target,
      series: withoutTargets.charts.find((chart) => chart.key === 'defects_by_condition').series.map((series) => series.key),
      flag: withoutTargets.filters.compareTargets
    }, { target: null, series: ['defect_rate', 'baseline_median', 'baseline_p75'], flag: false });
    const alternateCurrency = smart.runSmartReport({
      page: 'production', profileId: p.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [warehouse.id], currency: 'دولار'
    });
    eq('selected currency reaches production KPI units and metadata', {
      currency: alternateCurrency.filters.currency,
      moneyUnits: alternateCurrency.summary.filter((entry) => ['raw_cost', 'production_value', 'margin'].includes(entry.key)).map((entry) => entry.unit)
    }, { currency: 'دولار', moneyUnits: ['دولار', 'دولار', 'دولار'] });
    const historyItemTarget = smart.saveSmartTarget({
      profile_id: historyProfile.id, item_id: historyRaw.id, condition: 'new', defect_rate: 0.09,
      valid_from: '2026-11-01'
    });
    smart.saveSmartTarget({
      id: historyTarget.id, profile_id: historyProfile.id, condition: 'new', defect_rate: 0.10,
      valid_from: '2026-11-30'
    });
    const itemTargetPreferred = smart.runSmartReport({
      page: 'production', profileId: historyProfile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [historyWarehouse.id], closed: true
    }).rows.find((row) => row.condition === 'new');
    eq('a valid item-specific target wins over a newer profile-wide target', {
      target: itemTargetPreferred.target, defectStatus: itemTargetPreferred.defectStatus
    }, { target: 0.09, defectStatus: 'normal' });
    smart.saveSmartTarget({
      id: historyItemTarget.id, profile_id: historyProfile.id, item_id: historyRaw.id, condition: 'new',
      defect_rate: 0.09, valid_from: '2026-11-01', valid_to: '2026-11-29'
    });
    smart.saveSmartTarget({
      id: historyTarget.id, profile_id: historyProfile.id, condition: 'new', defect_rate: 0.09,
      valid_from: '2026-11-30'
    });
    const withinTarget = smart.runSmartReport({
      page: 'production', profileId: historyProfile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [historyWarehouse.id], closed: true
    }).rows.find((row) => row.condition === 'new');
    eq('actual defect rate at or below a valid dateTo target is normal', withinTarget.defectStatus, 'normal');
    smart.saveSmartTarget({
      id: historyTarget.id, profile_id: historyProfile.id, condition: 'new', defect_rate: 0.05,
      valid_from: '2026-11-01', valid_to: '2026-11-29'
    });
    const expiredTarget = smart.runSmartReport({
      page: 'production', profileId: historyProfile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [historyWarehouse.id], closed: true
    }).rows.find((row) => row.condition === 'new');
    eq('expired manual targets are not applied at dateTo', expiredTarget.target, null);
    smart.saveSmartTarget({
      id: historyTarget.id, profile_id: historyProfile.id, condition: 'new', defect_rate: 0.05,
      valid_from: '2026-11-01'
    });
    const incompleteHistory = smart.runSmartReport({
      page: 'production', profileId: incompleteHistoryProfile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [historyWarehouse.id], closed: true
    });
    const incompleteNew = incompleteHistory.rows.find((row) => row.condition === 'new');
    eq('four closed periods plus one open period do not form a baseline', {
      baselineMedian: incompleteNew.baselineMedian, baselineP75: incompleteNew.baselineP75,
      target: incompleteNew.target, defectStatus: incompleteNew.defectStatus
    }, { baselineMedian: null, baselineP75: null, target: 0.05, defectStatus: 'target_only' });
    check('insufficient baseline explicitly says compare with target only', incompleteHistory.quality.some((entry) =>
      entry.code === 'baseline_insufficient' && entry.text.includes('قارن بالهدف فقط')));
    const lowVolume = smart.runSmartReport({
      page: 'production', profileId: lowProfile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30',
      warehouseIds: [historyWarehouse.id], closed: true
    }).rows.find((row) => row.condition === 'new');
    eq('five complete periods below 1000 issued units do not form a baseline', {
      baselineMedian: lowVolume.baselineMedian, baselineP75: lowVolume.baselineP75
    }, { baselineMedian: null, baselineP75: null });
    const high = smart.runSmartReport({
      page: 'production', profileId: historyProfile.id, dateFrom: '2026-12-01', dateTo: '2026-12-31',
      warehouseIds: [historyWarehouse.id], closed: true
    }).rows.find((row) => row.condition === 'new');
    eq('actual defect rate above historical P75 is high', high.defectStatus, 'high');

    eq('all production runs leave documents untouched', businessSnapshot().documents, productionBusinessSnapshot.documents);
    eq('all production runs leave document lines untouched', businessSnapshot().doc_lines, productionBusinessSnapshot.doc_lines);
    eq('all production runs leave stock moves untouched', businessSnapshot().stock_moves, productionBusinessSnapshot.stock_moves);
    eq('all production runs preserve document/line/move counts and piece sum', stockSnapshot(), productionStockSnapshot);

    /* Task 3 uses an isolated sales warehouse and literal, hand-calculated
       fixtures so production history cannot leak into customer analytics. */
    const salesReport = (name, payload) => {
      const before = stockSnapshot();
      try { return smart.runSmartReport(payload); }
      catch (error) {
        check(name, false, { message: error && error.message ? error.message : String(error) });
        return null;
      } finally {
        eq(`${name} preserves document/line/move counts and piece sum`, stockSnapshot(), before);
      }
    };
    const salesWarehouse = db.addWarehouse({ code: 'W-SALES', name: 'مخزن المبيعات', location: 'صنعاء' });
    const salesWarehouseTwo = db.addWarehouse({ code: 'W-SALES-2', name: 'مخزن المبيعات الثاني', location: 'عدن' });
    const salesOther = db.addItem({ code: 'SALES-OTHER', name: 'منتج آخر', base_unit: 'علبة', category: 'منتج تام' });
    const salesBag = db.addItem({ code: 'SALES-BAG', name: 'منتج أكياس', base_unit: 'كيس', category: 'تغليف' });
    const salesUnsold = db.addItem({ code: 'SALES-UNSOLD', name: 'منتج لم يباع', base_unit: 'علبة', category: 'منتج تام' });
    const salesReturnOnly = db.addItem({ code: 'SALES-RETURN-ONLY', name: 'مرتجع فقط', base_unit: 'علبة', category: 'منتج تام' });
    const salesNegative = db.addItem({ code: 'SALES-NEGATIVE', name: 'منتج صافي سالب', base_unit: 'علبة', category: 'منتج تام' });
    const readyUnpriced = db.addItem({ code: 'READY-UNPRICED', name: 'جاهز بلا سعر', base_unit: 'علبة', category: 'منتج تام' });
    const readyInactive = db.addItem({ code: 'READY-INACTIVE', name: 'جاهز برابط غير نشط', base_unit: 'علبة', category: 'منتج تام' });
    const c1 = db.addParty({ name: 'عميل الأول', type: 'customer' });
    const c2 = db.addParty({ name: 'عميل الثاني', type: 'customer' });
    const c3 = db.addParty({ name: 'عميل الثالث', type: 'customer' });
    const cMixed = db.addParty({ name: 'عميل أجور النفخ', type: 'customer' });
    const cMissing = db.addParty({ name: 'عميل قيمة ناقصة', type: 'customer' });
    const cOld = db.addParty({ name: 'عميل قديم', type: 'customer' });
    const cReturn = db.addParty({ name: 'عميل مرتجع فقط', type: 'customer' });
    const cReturnMissing = db.addParty({ name: 'عميل مرتجع ناقص القيمة', type: 'customer' });
    const cBatch = db.addParty({ name: 'عميل دفعة مستبعدة', type: 'customer' });
    const cOwned = db.addParty({ name: 'عميل مملوك مستبعد', type: 'customer' });
    const cMulti = db.addParty({ name: 'عميل وحدات مختلفة', type: 'customer' });
    const cArabic = db.addParty({ name: 'عميل أرقام عربية', type: 'customer' });
    const cNeg = db.addParty({ name: 'عميل صافي سالب', type: 'customer' });
    const cUnpriced = db.addParty({ name: 'عميل جاهز بلا سعر', type: 'customer' });
    const cFilter = db.addParty({ name: 'عميل المخزن الثاني', type: 'customer' });

    const currentProductionProfile = smart.listSmartProfiles().find((entry) => entry.id === p.id);
    smart.saveSmartProfile({
      id: p.id, name: 'كبير', tolerance: 0,
      items: currentProductionProfile.items.map((entry) => ({
        role: entry.role, item_id: entry.item_id, source_kind: entry.source_kind
      }))
    });
    smart.saveSmartPrice({ profile_id: p.id, role: 'ready_cost', amount: 12, valid_from: '2026-11-01' });
    smart.saveSmartPrice({ profile_id: p.id, role: 'ready_sale_price', amount: 25, valid_from: '2026-11-01' });
    smart.saveSmartProfile({
      name: 'قالب جاهز بلا أسعار', items: [{ role: 'ready_made', item_id: readyUnpriced.id, source_kind: 'sale' }]
    });
    const inactiveReadyProfile = smart.saveSmartProfile({
      name: 'قالب جاهز غير نشط', items: [{ role: 'ready_made', item_id: readyInactive.id, source_kind: 'sale' }]
    });
    writer.prepare('UPDATE smart_profile_items SET active=0 WHERE profile_id=?').run(inactiveReadyProfile.id);

    db.saveDocument({
      kind: 'sale', doc_date: '2026-10-15', party_id: cOld.id, warehouse_id: salesWarehouse.id,
      invoice_value: '70,000', lines: [{ item_id: good.id, warehouse_id: salesWarehouse.id, pieces: 10 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-10-20', party_id: cReturn.id, warehouse_id: salesWarehouse.id,
      invoice_value: '9,000', lines: [{ item_id: salesOther.id, warehouse_id: salesWarehouse.id, pieces: 5 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-10-22', party_id: cReturn.id, warehouse_id: salesWarehouse.id,
      invoice_value: '3,000', lines: [{ item_id: salesReturnOnly.id, warehouse_id: salesWarehouse.id, pieces: 5 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-10-25', party_id: cReturnMissing.id, warehouse_id: salesWarehouse.id,
      invoice_value: '1,000', lines: [{ item_id: salesOther.id, warehouse_id: salesWarehouse.id, pieces: 1 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-10', party_id: c1.id, warehouse_id: salesWarehouse.id,
      invoice_value: '412,500',
      lines: [
        { item_id: good.id, warehouse_id: salesWarehouse.id, pieces: 1000 },
        { item_id: ready.id, warehouse_id: salesWarehouse.id, pieces: 500 }
      ]
    });
    db.saveDocument({
      kind: 'sale_return', doc_date: '2026-11-12', party_id: c1.id, warehouse_id: salesWarehouse.id,
      invoice_value: '12,500', lines: [{ item_id: good.id, warehouse_id: salesWarehouse.id, pieces: 100 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-05', party_id: c2.id, warehouse_id: salesWarehouse.id,
      invoice_value: '250,000',
      lines: [
        { item_id: good.id, warehouse_id: salesWarehouse.id, pieces: 500 },
        { item_id: salesOther.id, warehouse_id: salesWarehouse.id, pieces: 100 }
      ]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-06', party_id: c3.id, warehouse_id: salesWarehouse.id,
      invoice_value: '50,000', lines: [{ item_id: salesOther.id, warehouse_id: salesWarehouse.id, pieces: 50 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-07', party_id: cMissing.id, warehouse_id: salesWarehouse.id,
      lines: [{ item_id: good.id, warehouse_id: salesWarehouse.id, pieces: 25 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-08', party_id: cMixed.id, warehouse_id: salesWarehouse.id,
      invoice_value: '100,000', blowing_fee: '5,000',
      lines: [{ item_id: ready.id, warehouse_id: salesWarehouse.id, pieces: 10 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-09', party_id: cMulti.id, warehouse_id: salesWarehouse.id,
      invoice_value: '20,000', lines: [{ item_id: salesBag.id, warehouse_id: salesWarehouse.id, pieces: 20 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-11', party_id: cArabic.id, warehouse_id: salesWarehouse.id,
      invoice_value: '٤٠٬٠٠٠',
      lines: [
        { item_id: good.id, warehouse_id: salesWarehouse.id, pieces: 2 },
        { item_id: salesOther.id, warehouse_id: salesWarehouse.id, pieces: 2 }
      ]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-13', party_id: cNeg.id, warehouse_id: salesWarehouse.id,
      invoice_value: '5,000', lines: [{ item_id: salesNegative.id, warehouse_id: salesWarehouse.id, pieces: 10 }]
    });
    db.saveDocument({
      kind: 'sale_return', doc_date: '2026-11-14', party_id: cNeg.id, warehouse_id: salesWarehouse.id,
      invoice_value: '7,000', lines: [{ item_id: salesNegative.id, warehouse_id: salesWarehouse.id, pieces: 20 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-15', party_id: cUnpriced.id, warehouse_id: salesWarehouse.id,
      invoice_value: '1,000', lines: [{ item_id: readyUnpriced.id, warehouse_id: salesWarehouse.id, pieces: 2 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-16', party_id: cFilter.id, warehouse_id: salesWarehouseTwo.id,
      invoice_value: '30,000', lines: [{ item_id: good.id, warehouse_id: salesWarehouseTwo.id, pieces: 3 }]
    });
    db.saveDocument({
      kind: 'sale_return', doc_date: '2026-11-09', party_id: cReturn.id, warehouse_id: salesWarehouse.id,
      invoice_value: '1,000', lines: [{ item_id: salesOther.id, warehouse_id: salesWarehouse.id, pieces: 5 }]
    });
    db.saveDocument({
      kind: 'sale_return', doc_date: '2026-11-17', party_id: cReturn.id, warehouse_id: salesWarehouse.id,
      invoice_value: '2,000', lines: [{ item_id: salesReturnOnly.id, warehouse_id: salesWarehouse.id, pieces: 7 }]
    });
    db.saveDocument({
      kind: 'sale_return', doc_date: '2026-11-18', party_id: cReturnMissing.id, warehouse_id: salesWarehouse.id,
      lines: [{ item_id: salesOther.id, warehouse_id: salesWarehouse.id, pieces: 1 }]
    });
    const batchSale = db.saveDocument({
      kind: 'sale', doc_date: '2026-11-18', party_id: cBatch.id, warehouse_id: salesWarehouse.id,
      batch_id: customerBatch.id, invoice_value: '999,000',
      lines: [{ item_id: good.id, warehouse_id: salesWarehouse.id, pieces: 1000 }]
    });
    writer.prepare("UPDATE stock_moves SET is_customer=0 WHERE doc_id=? AND doc_type='sale'").run(batchSale.id);
    const ownedSale = db.saveDocument({
      kind: 'sale', doc_date: '2026-11-19', party_id: cOwned.id, warehouse_id: salesWarehouse.id,
      invoice_value: '900,000', lines: [{ item_id: salesBag.id, warehouse_id: salesWarehouse.id, pieces: 1000 }]
    });
    writer.prepare("UPDATE stock_moves SET is_customer=1 WHERE doc_id=? AND doc_type='sale'").run(ownedSale.id);
    db.saveDocument({
      kind: 'gate_out', doc_date: '2026-11-20', party_id: c1.id, warehouse_id: salesWarehouse.id,
      invoice_value: '888,000', lines: [{ item_id: good.id, warehouse_id: salesWarehouse.id, pieces: 777 }]
    });
    db.saveDocument({
      kind: 'transfer', doc_date: '2026-11-21', party_id: c1.id, warehouse_id: salesWarehouse.id,
      dest_warehouse_id: salesWarehouseTwo.id, invoice_value: '777,000',
      lines: [{ item_id: good.id, warehouse_id: salesWarehouse.id, dest_warehouse_id: salesWarehouseTwo.id, pieces: 777 }]
    });
    db.saveDocument({
      kind: 'adjustment', doc_date: '2026-11-22', party_id: c1.id, warehouse_id: salesWarehouse.id,
      invoice_value: '666,000', lines: [{ item_id: good.id, warehouse_id: salesWarehouse.id, pieces: 666, sign: -1 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-12-01', party_id: c1.id, warehouse_id: salesWarehouse.id,
      invoice_value: '10,000', lines: [{ item_id: good.id, warehouse_id: salesWarehouse.id, pieces: 100 }]
    });
    for (let index = 1; index <= 12; index += 1) {
      const party = db.addParty({ name: `عميل تشارك ${index}`, type: 'customer' });
      db.saveDocument({
        kind: 'sale', doc_date: '2027-01-15', party_id: party.id, warehouse_id: salesWarehouse.id,
        invoice_value: String(index * 1000),
        lines: [{ item_id: salesOther.id, warehouse_id: salesWarehouse.id, pieces: index }]
      });
    }

    const salesBusinessSnapshot = businessSnapshot();
    const salesStockSnapshot = stockSnapshot();
    beforeBusinessWrites = salesBusinessSnapshot;
    const salesFilter = { page: 'customers', dateFrom: '2026-11-01', dateTo: '2026-11-30' };
    const customers = salesReport('customers page executes', salesFilter);
    if (customers) {
      eq('sales result has the exact public contract keys', Object.keys(customers), [
        'page', 'title', 'subtitle', 'generatedAt', 'filters', 'summary', 'rows', 'totals', 'charts', 'quality', 'provenance'
      ]);
      eq('customers result identifies its page', customers.page, 'customers');
      const valueChart = customers.charts.find((chart) => chart.key === 'sales_over_time');
      eq('complete invoice days retain their values in the sales time chart', {
        sale: valueChart.series.find((series) => series.key === 'sale').values[valueChart.labels.indexOf('2026-11-10')],
        returned: valueChart.series.find((series) => series.key === 'sale_return').values[valueChart.labels.indexOf('2026-11-12')]
      }, { sale: 412500, returned: 12500 });
      check('sales time chart omits incomplete invoice days and their labels', [
        '2026-11-07', '2026-11-08', '2026-11-18'
      ].every((date) => !valueChart.labels.includes(date)));
      check('sales time chart series are aligned finite numeric arrays', valueChart.series.every((series) =>
        series.values.length === valueChart.labels.length
        && series.values.every((value) => typeof value === 'number' && Number.isFinite(value))));
      const unavailableSalesChart = smart.runSmartReport({ ...salesFilter, partyIds: [cMissing.id] })
        .charts.find((chart) => chart.key === 'sales_over_time');
      eq('sales time chart omits entirely unavailable series and labels', {
        labels: unavailableSalesChart.labels, series: unavailableSalesChart.series.map((series) => series.key)
      }, { labels: [], series: [] });
      const firstCustomer = customers.rows.find((row) => row.partyId === c1.id);
      eq('formatted multi-item sale less return has exact customer and basket shape', firstCustomer, {
        partyId: c1.id, partyName: 'عميل الأول', invoices: 2, distinctItems: 2, netValue: 400000,
        missingValueDocs: 0, share: null, lastPurchase: '2026-11-10', topItemName: 'منتج سليم',
        basket: [
          { itemId: good.id, itemName: 'منتج سليم', unit: 'علبة', netQty: 900 },
          { itemId: ready.id, itemName: 'منتج جاهز', unit: 'علبة', netQty: 500 }
        ]
      });
      const buyerRows = customers.rows.filter((row) => row.lastPurchase !== null);
      eq('multi-item customer rate uses actual buyers as its denominator',
        customers.summary.find((entry) => entry.key === 'multi_item_rate').value,
        buyerRows.filter((row) => row.distinctItems > 1).length / buyerRows.length);
      eq('Arabic formatted invoice text is parsed once for a multi-line document',
        customers.rows.find((row) => row.partyId === cArabic.id).netValue, 40000);
      eq('missing invoice value makes customer revenue and share incomplete',
        customers.rows.find((row) => row.partyId === cMissing.id), {
          partyId: cMissing.id, partyName: 'عميل قيمة ناقصة', invoices: 1, distinctItems: 1, netValue: null,
          missingValueDocs: 1, share: null, lastPurchase: '2026-11-07', topItemName: 'منتج سليم',
          basket: [{ itemId: good.id, itemName: 'منتج سليم', unit: 'علبة', netQty: 25 }]
        });
      const mixedCustomer = customers.rows.find((row) => row.partyId === cMixed.id);
      eq('blowing-fee document keeps product quantity but flags value as incomplete', {
        netValue: mixedCustomer.netValue, missingValueDocs: mixedCustomer.missingValueDocs,
        readyQty: mixedCustomer.basket.find((row) => row.itemId === ready.id).netQty
      }, { netValue: null, missingValueDocs: 0, readyQty: 10 });
      check('batch-linked and customer-owned sales are absent from customer rows',
        !customers.rows.some((row) => row.partyId === cBatch.id || row.partyId === cOwned.id));
      check('gate withdrawals, transfers, adjustments, and out-of-period sales do not inflate customer invoices',
        firstCustomer.invoices === 2 && firstCustomer.netValue === 400000);
      eq('incomplete invoice inputs null the page revenue total', {
        netValue: customers.totals.netValue, missingValueDocs: customers.totals.missingValueDocs,
        possiblyMixedValueDocs: customers.totals.possiblyMixedValueDocs
      }, { netValue: null, missingValueDocs: 2, possiblyMixedValueDocs: 1 });
      check('missing and possibly mixed invoice values have explicit quality warnings',
        customers.quality.some((row) => row.code === 'invoice_values_missing')
        && customers.quality.some((row) => row.code === 'invoice_values_mixed'));
      const shareCustomers = smart.runSmartReport({ ...salesFilter, partyIds: [c1.id, c2.id, c3.id] });
      check('complete customer shares use net invoice value once per customer',
        Math.abs(shareCustomers.rows.find((row) => row.partyId === c1.id).share - 4 / 7) < 1e-12);
      const itemFiltered = smart.runSmartReport({ ...salesFilter, partyIds: [c1.id], itemIds: [ready.id] });
      eq('item filter keeps the matching document value once and filters the basket', {
        invoices: itemFiltered.rows[0].invoices, netValue: itemFiltered.rows[0].netValue,
        basket: itemFiltered.rows[0].basket
      }, { invoices: 1, netValue: 412500, basket: [{ itemId: ready.id, itemName: 'منتج جاهز', unit: 'علبة', netQty: 500 }] });
      eq('warehouse filter applies to document lines', smart.runSmartReport({
        ...salesFilter, warehouseIds: [salesWarehouseTwo.id]
      }).rows.map((row) => row.partyId), [cFilter.id]);
      eq('party filter applies to customer rows', smart.runSmartReport({
        ...salesFilter, partyIds: [c2.id]
      }).rows.map((row) => row.partyId), [c2.id]);
      eq('category filter applies without admitting customer-owned material', smart.runSmartReport({
        ...salesFilter, category: 'تغليف'
      }).rows.map((row) => row.partyId), [cMulti.id]);
    }

    const ranking = salesReport('ranking page executes', { page: 'ranking', dateFrom: '2026-11-01', dateTo: '2026-11-30' });
    if (ranking) {
      eq('ranking totals expose separate product and customer sections', Object.keys(ranking.totals), [
        'productsByUnit', 'topCustomers', 'bottomCustomers', 'inactiveCustomers', 'incompleteCustomers',
        'returnOnlyProducts', 'zeroSaleProducts', 'concentration'
      ]);
      const topIds = ranking.totals.topCustomers.map((row) => row.id);
      check('top five and top ten customer concentration use complete buyers only', (() => {
        const concentration = ranking.totals.concentration;
        return concentration && Math.abs(concentration.top5 - 770 / 789) < 1e-12
          && Math.abs(concentration.top10 - 1) < 1e-12;
      })(), ranking.totals.concentration);
      check('zero-sale products are listed separately from actual-sale rankings',
        ranking.totals.zeroSaleProducts.some((row) => row.id === salesUnsold.id && row.section === 'zero_sale_products')
        && !ranking.totals.zeroSaleProducts.some((row) => row.id === good.id));
      eq('ranking buyers KPI counts only customers with sale documents',
        ranking.summary.find((entry) => entry.key === 'buyers').value, 10);
      eq('top customers rank actual complete buyers by net value', topIds.slice(0, 3), [c1.id, c2.id, c3.id]);
      check('top and bottom customer lists exclude incomplete, return-only, and tolling parties',
        ![...ranking.totals.topCustomers, ...ranking.totals.bottomCustomers].some((row) =>
          [cMixed.id, cMissing.id, cReturn.id, cBatch.id, cOwned.id].includes(row.id)));
      eq('bottom customers include an actual buyer with negative net value first',
        ranking.totals.bottomCustomers[0].id, cNeg.id);
      eq('incomplete customers are separate and never falsely zero-ranked',
        ranking.totals.incompleteCustomers.map((row) => ({ id: row.id, rank: row.rank, netValue: row.netValue, share: row.share })), [
          { id: cMissing.id, rank: null, netValue: null, share: null },
          { id: cReturnMissing.id, rank: null, netValue: null, share: null },
          { id: cMixed.id, rank: null, netValue: null, share: null }
        ]);
      check('inactive and incomplete customer sections do not overlap',
        !ranking.totals.inactiveCustomers.some((row) => ranking.totals.incompleteCustomers.some((other) => other.id === row.id)));
      const inactiveOld = ranking.totals.inactiveCustomers.find((row) => row.id === cOld.id);
      eq('inactive customers retain their all-time last sale date', {
        id: inactiveOld.id, invoices: inactiveOld.invoices, lastPurchase: inactiveOld.lastPurchase
      }, { id: cOld.id, invoices: 0, lastPurchase: '2026-10-15' });
      check('return-only customers stay out of bottom customers',
        !ranking.totals.bottomCustomers.some((row) => row.id === cReturn.id));
      const boxProducts = ranking.totals.productsByUnit.find((group) => group.unit === 'علبة');
      eq('products rank by net quantity inside one unit', {
        top: boxProducts.top[0].id, topQty: boxProducts.top[0].netQty,
        bottom: boxProducts.bottom[0].id, bottomQty: boxProducts.bottom[0].netQty
      }, { top: good.id, topQty: 1430, bottom: salesNegative.id, bottomQty: -10 });
      const bagProducts = ranking.totals.productsByUnit.find((group) => group.unit === 'كيس');
      eq('mixed units form independent product groups', {
        units: bagProducts.top.map((row) => row.id), quantities: bagProducts.top.map((row) => row.netQty)
      }, { units: [salesBag.id], quantities: [20] });
      const productRows = ranking.rows.filter((row) => row.entityType === 'item'
        && ['top_products', 'bottom_products'].includes(row.section));
      check('product ranking rows use an empty basket array', productRows.every((row) =>
        Array.isArray(row.basket) && row.basket.length === 0));
      check('unsold products stay in the zero-sale list while return-only products keep their negative net quantity',
        !productRows.some((row) => row.id === salesUnsold.id || row.id === salesReturnOnly.id)
        && ranking.totals.zeroSaleProducts.some((row) => row.id === salesUnsold.id)
        && !ranking.totals.zeroSaleProducts.some((row) => row.id === salesReturnOnly.id));
      eq('return-only products are labeled separately with their real net returns',
        ranking.totals.returnOnlyProducts.map((row) => ({ id: row.id, section: row.section, netQty: row.netQty, invoices: row.invoices })),
        [{ id: salesReturnOnly.id, section: 'return_only_products', netQty: -7, invoices: 1 }]);
      check('ready-made items enter ordinary product rankings', productRows.some((row) => row.id === ready.id));
      eq('ranking row has the exact flattened contract fields', Object.keys(ranking.rows[0]), [
        'section', 'rank', 'entityType', 'id', 'name', 'unit', 'netQty', 'netValue', 'invoices',
        'distinctItems', 'share', 'lastPurchase', 'basket'
      ]);
      eq('ranking rows use every contract section', [...new Set(ranking.rows.map((row) => row.section))], [
        'top_products', 'bottom_products', 'top_customers', 'bottom_customers', 'inactive_customers',
        'incomplete_customers', 'return_only_products', 'zero_sale_products'
      ]);
      check('ranking chart series are aligned finite numeric arrays', ranking.charts.every((chart) =>
        chart.series.every((series) => series.values.length === chart.labels.length
          && series.values.every((value) => typeof value === 'number' && Number.isFinite(value)))));
      const incompleteRanking = smart.runSmartReport({
        page: 'ranking', dateFrom: '2026-11-01', dateTo: '2026-11-30', partyIds: [cMissing.id]
      });
      check('ranking omits the customer value chart when no complete buyers exist',
        !incompleteRanking.charts.some((chart) => chart.key === 'top_customers_value'));
    }

    const manyCustomers = salesReport('many customer shares execute', {
      page: 'customers', dateFrom: '2027-01-01', dateTo: '2027-01-31'
    });
    if (manyCustomers) {
      const shareChart = manyCustomers.charts.find((chart) => chart.key === 'customer_share');
      eq('large customer share charts keep ten named customers and aggregate the rest',
        shareChart.segments.length, 11);
      eq('the aggregated customer chart remains labeled', shareChart.segments.at(-1).label, 'عملاء آخرون');
      check('capped customer shares still sum to one',
        Math.abs(shareChart.segments.reduce((sum, segment) => sum + segment.value, 0) - 1) < 1e-12);
    }

    const readyReport = salesReport('ready page executes', { page: 'ready', dateFrom: '2026-11-01', dateTo: '2026-11-30' });
    if (readyReport) {
      eq('ready result identifies its page', readyReport.page, 'ready');
      const readyRow = readyReport.rows.find((row) => row.itemId === ready.id);
      eq('ready-made row has exact net quantity, price, cost, and profit shape', readyRow, {
        itemId: ready.id, itemName: 'منتج جاهز', unit: 'علبة', netQty: 510, cost: 12, salePrice: 25,
        estimatedRevenue: 12750, estimatedCost: 6120, estimatedProfit: 6630, estimated: false
      });
      eq('missing ready prices stay null rather than becoming zero', readyReport.rows.find((row) => row.itemId === readyUnpriced.id), {
        itemId: readyUnpriced.id, itemName: 'جاهز بلا سعر', unit: 'علبة', netQty: 2, cost: null, salePrice: null,
        estimatedRevenue: null, estimatedCost: null, estimatedProfit: null, estimated: false
      });
      check('inactive ready-made mappings never create ready rows',
        !readyReport.rows.some((row) => row.itemId === readyInactive.id));
      eq('one missing ready price makes aggregate estimated profit incomplete', {
        revenue: readyReport.totals.estimatedRevenue, cost: readyReport.totals.estimatedCost,
        profit: readyReport.totals.estimatedProfit, pricesMissing: readyReport.totals.pricesMissing
      }, { revenue: null, cost: null, profit: null, pricesMissing: true });
      check('missing ready prices are reported as a quality warning',
        readyReport.quality.some((row) => row.code === 'ready_prices_missing'));
      const readyChart = readyReport.charts.find((chart) => chart.key === 'ready_value');
      eq('ready chart omits unpriced rows instead of emitting null values', {
        labels: readyChart.labels,
        revenue: readyChart.series.find((series) => series.key === 'revenue').values,
        cost: readyChart.series.find((series) => series.key === 'cost').values,
        profit: readyChart.series.find((series) => series.key === 'profit').values
      }, { labels: ['منتج جاهز'], revenue: [12750], cost: [6120], profit: [6630] });
      const unpricedReadyChart = smart.runSmartReport({ ...salesFilter, page: 'ready', itemIds: [readyUnpriced.id] })
        .charts.find((chart) => chart.key === 'ready_value');
      eq('ready chart omits entirely unavailable estimate series and labels', {
        labels: unpricedReadyChart.labels, series: unpricedReadyChart.series.map((series) => series.key)
      }, { labels: [], series: [] });
      const openReady = salesReport('open-ended ready valuations execute', {
        page: 'ready', warehouseIds: [salesWarehouse.id]
      });
      if (openReady) {
        check('open-ended ready valuations mark current prices as estimates',
          openReady.rows.find((row) => row.itemId === ready.id).estimated === true);
        check('open-ended ready estimates are explicitly disclosed',
          openReady.quality.some((row) => row.code === 'ready_prices_estimated'));
      }
    }

    rejects('sales analytics reject invalid warehouse IDs', () => smart.runSmartReport({
      page: 'customers', dateFrom: '2026-11-01', dateTo: '2026-11-30', warehouseIds: [0]
    }));
    rejects('sales analytics reject invalid party IDs', () => smart.runSmartReport({
      page: 'customers', dateFrom: '2026-11-01', dateTo: '2026-11-30', partyIds: [0]
    }));
    rejects('sales analytics reject invalid item IDs', () => smart.runSmartReport({
      page: 'customers', dateFrom: '2026-11-01', dateTo: '2026-11-30', itemIds: [0]
    }));
    eq('all customer, ranking, and ready runs leave documents untouched', businessSnapshot().documents, salesBusinessSnapshot.documents);
    eq('all customer, ranking, and ready runs leave document lines untouched', businessSnapshot().doc_lines, salesBusinessSnapshot.doc_lines);
    eq('all customer, ranking, and ready runs leave stock moves untouched', businessSnapshot().stock_moves, salesBusinessSnapshot.stock_moves);
    eq('all customer, ranking, and ready runs preserve document/line/move counts and piece sum', stockSnapshot(), salesStockSnapshot);

    /* Task 4 fixtures are created only after the Task 3 assertions so their
       deliberately dense history cannot change customer/ranking baselines. */
    const planWarehouse = db.addWarehouse({ code: 'W-PLANS', name: 'مخزن الخطط', location: 'صنعاء' });
    const planConstant = db.addItem({ code: 'PLAN-CONSTANT', name: 'صنف ثابت للخطة', base_unit: 'علبة', category: 'منتج تام' });
    const planBag = db.addItem({ code: 'PLAN-BAG', name: 'كيس ثابت للخطة', base_unit: 'كيس', category: 'تغليف' });
    const planHigh = db.addItem({ code: 'PLAN-HIGH', name: 'صنف WAPE عالي الدقة', base_unit: 'علبة', category: 'منتج تام' });
    const planMedium = db.addItem({ code: 'PLAN-MEDIUM', name: 'صنف WAPE متوسط الدقة', base_unit: 'علبة', category: 'منتج تام' });
    const planLow = db.addItem({ code: 'PLAN-LOW', name: 'صنف WAPE منخفض الدقة', base_unit: 'علبة', category: 'منتج تام' });
    const planReturn = db.addItem({ code: 'PLAN-RETURN', name: 'صنف صافي المرتجعات', base_unit: 'علبة', category: 'منتج تام' });
    const planSlow = db.addItem({ code: 'PLAN-SLOW', name: 'صنف بطيء للخطة', base_unit: 'علبة', category: 'منتج تام' });
    const planBoundary = db.addItem({ code: 'PLAN-BOUNDARY', name: 'صنف حد الثلاثين يوماً', base_unit: 'علبة', category: 'منتج تام' });
    const cPlanStale = db.addParty({ name: 'عميل متوقف تسعين يوماً', type: 'customer' });
    const cPlanBoundary = db.addParty({ name: 'عميل حد ثلاثين يوماً', type: 'customer' });

    /* Exactly 120 calendar days ending 2026-11-28. Four 30-day blocks make
       rolling WAPE hand-checkable: each prediction is the prior block sum. */
    for (let i = 0; i < 120; i++) {
      const date = new Date(Date.UTC(2026, 7, 1 + i)).toISOString().slice(0, 10);
      const block = Math.floor(i / 30);
      const within = i % 30;
      const highQty = block === 0 ? (within < 20 ? 2 : 0) : (within < 10 ? 10 : 0);
      const mediumQty = block === 0 ? (within < 10 ? 1 : 0) : (within < 10 ? 10 : 0);
      const lowQty = block === 0 ? (within < 10 ? 1 : 0)
        : block === 1 ? (within < 10 ? 2 : 0)
          : block === 2 ? (within < 10 ? 1 : 0) : (within < 10 ? 3 : 0);
      const lines = [
        { item_id: planConstant.id, warehouse_id: planWarehouse.id, pieces: 10 },
        { item_id: planBag.id, warehouse_id: planWarehouse.id, pieces: 2 },
        { item_id: planReturn.id, warehouse_id: planWarehouse.id, pieces: 1 }
      ];
      if (highQty) lines.push({ item_id: planHigh.id, warehouse_id: planWarehouse.id, pieces: highQty });
      if (mediumQty) lines.push({ item_id: planMedium.id, warehouse_id: planWarehouse.id, pieces: mediumQty });
      if (lowQty) lines.push({ item_id: planLow.id, warehouse_id: planWarehouse.id, pieces: lowQty });
      db.saveDocument({
        kind: 'sale', doc_date: date, party_id: c1.id, warehouse_id: planWarehouse.id,
        invoice_value: '1,000', lines
      });
    }
    db.saveDocument({
      kind: 'sale', doc_date: '2026-08-30', party_id: cPlanStale.id, warehouse_id: planWarehouse.id,
      invoice_value: '1,000', lines: [{ item_id: planSlow.id, warehouse_id: planWarehouse.id, pieces: 5 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-10-29', party_id: cPlanBoundary.id, warehouse_id: planWarehouse.id,
      invoice_value: '1,000', lines: [{ item_id: planBoundary.id, warehouse_id: planWarehouse.id, pieces: 7 }]
    });
    db.saveDocument({
      kind: 'sale_return', doc_date: '2026-11-28', party_id: c2.id, warehouse_id: planWarehouse.id,
      invoice_value: '1,000', lines: [{ item_id: planReturn.id, warehouse_id: planWarehouse.id, pieces: 10 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-28', party_id: cBatch.id, warehouse_id: planWarehouse.id,
      batch_id: customerBatch.id, invoice_value: '999,000',
      lines: [{ item_id: planReturn.id, warehouse_id: planWarehouse.id, pieces: 1000 }]
    });
    const planOwnedSale = db.saveDocument({
      kind: 'sale', doc_date: '2026-11-28', party_id: cOwned.id, warehouse_id: planWarehouse.id,
      invoice_value: '999,000',
      lines: [{ item_id: planReturn.id, warehouse_id: planWarehouse.id, pieces: 1000 }]
    });
    writer.prepare("UPDATE stock_moves SET is_customer=1 WHERE doc_id=? AND doc_type='sale'").run(planOwnedSale.id);
    db.saveDocument({
      kind: 'sale', doc_date: '2026-11-28', party_id: cFilter.id, warehouse_id: salesWarehouseTwo.id,
      invoice_value: '10,000',
      lines: [{ item_id: planReturn.id, warehouse_id: salesWarehouseTwo.id, pieces: 100 }]
    });
    db.saveDocument({
      kind: 'sale', doc_date: '2026-12-01', party_id: c1.id, warehouse_id: planWarehouse.id,
      invoice_value: '10,000',
      lines: [{ item_id: planReturn.id, warehouse_id: planWarehouse.id, pieces: 1000 }]
    });

    const plansBusinessSnapshot = businessSnapshot();
    const plansStockSnapshot = stockSnapshot();
    beforeBusinessWrites = plansBusinessSnapshot;
    const planReport = (name, payload) => {
      const before = stockSnapshot();
      try { return smart.runSmartReport(payload); }
      catch (error) {
        check(name, false, { message: error && error.message ? error.message : String(error) });
        return null;
      } finally {
        eq(`${name} preserves document/line/move counts and piece sum`, stockSnapshot(), before);
      }
    };
    const planFilter = {
      page: 'plans', dateTo: '2026-11-28', horizonDays: 30,
      warehouseIds: [planWarehouse.id], itemIds: [planConstant.id]
    };
    const p30 = planReport('30-day sufficient plan executes', planFilter);
    if (p30) {
      eq('30-day plan has the exact forecast row contract', p30.rows[0], {
        horizonDays: 30, itemId: planConstant.id, itemName: 'صنف ثابت للخطة', unit: 'علبة',
        historyDays: 120, meanDaily: 10, forecast: 300, conservative: 270, optimistic: 330,
        wape: 0, dataSufficient: true, backtestSufficient: true, confidence: 'high'
      });
      eq('30-day page and totals mirror measured status', {
        page: p30.page, dataSufficient: p30.dataSufficient, historyDays: p30.historyDays, wape: p30.wape,
        totalDataSufficient: p30.totals.dataSufficient, totalHistoryDays: p30.totals.historyDays,
        totalWape: p30.totals.wape, totalBacktestSufficient: p30.totals.backtestSufficient,
        totalConfidence: p30.totals.confidence
      }, {
        page: 'plans', dataSufficient: true, historyDays: 120, wape: 0,
        totalDataSufficient: true, totalHistoryDays: 120, totalWape: 0,
        totalBacktestSufficient: true, totalConfidence: 'high'
      });
      eq('plan scenarios apply exact 0.9/1.0/1.1 factors within each unit', p30.scenarios, [
        { key: 'conservative', label: 'محافظ', factor: 0.9, byUnit: [{ unit: 'علبة', quantity: 270 }] },
        { key: 'base', label: 'أساسي', factor: 1, byUnit: [{ unit: 'علبة', quantity: 300 }] },
        { key: 'optimistic', label: 'متفائل', factor: 1.1, byUnit: [{ unit: 'علبة', quantity: 330 }] }
      ]);
      check('plan result keeps standard metadata and compatibility aliases',
        ['title', 'subtitle', 'generatedAt', 'filters', 'summary', 'totals', 'charts', 'quality', 'provenance']
          .every((key) => Object.prototype.hasOwnProperty.call(p30, key))
        && JSON.stringify(p30.forecastRows) === JSON.stringify(p30.rows)
        && JSON.stringify(p30.actions) === JSON.stringify(p30.totals.actions));
      const availability = p30.actions.find((action) => action.type === 'protect_availability');
      eq('availability action exposes the conservative-to-optimistic range', availability && {
        kpi: availability.kpi, expectedRange: availability.expectedRange, confidence: availability.confidence
      }, { kpi: 'forecast', expectedRange: '270 — 330 علبة', confidence: 'high' });
      check('every action has only the shared action contract fields',
        p30.actions.every((action) => JSON.stringify(Object.keys(action)) === JSON.stringify([
          'type', 'title', 'reason', 'horizonDays', 'kpi', 'expectedRange', 'confidence'
        ])));
      const repeated = planReport('repeated plan run executes', planFilter);
      eq('plan actions are deterministic across runs', repeated && repeated.actions, p30.actions);
    }

    const mixedHistory30 = planReport('mixed long and short 30-day histories execute', {
      ...planFilter, itemIds: [planConstant.id, planBoundary.id]
    });
    if (mixedHistory30) {
      eq('30-day sufficiency and backtest eligibility use each item own first sale', {
        rows: mixedHistory30.rows.map((row) => ({
          itemId: row.itemId, historyDays: row.historyDays, forecast: row.forecast,
          dataSufficient: row.dataSufficient, wape: row.wape,
          backtestSufficient: row.backtestSufficient, confidence: row.confidence
        })),
        totals: {
          historyDays: mixedHistory30.totals.historyDays,
          dataSufficient: mixedHistory30.totals.dataSufficient,
          backtestSufficient: mixedHistory30.totals.backtestSufficient
        }
      }, {
        rows: [
          { itemId: planConstant.id, historyDays: 120, forecast: 300, dataSufficient: true, wape: 0, backtestSufficient: true, confidence: 'high' },
          { itemId: planBoundary.id, historyDays: 31, forecast: 0, dataSufficient: true, wape: null, backtestSufficient: false, confidence: 'unmeasured' }
        ],
        totals: { historyDays: 120, dataSufficient: true, backtestSufficient: false }
      });
    }
    const mixedHistory90 = planReport('mixed long and short 90-day histories execute', {
      ...planFilter, horizonDays: 90, itemIds: [planConstant.id, planBoundary.id]
    });
    if (mixedHistory90) {
      eq('90-day history sufficiency never borrows another item longer history', {
        rows: mixedHistory90.rows.map((row) => ({
          itemId: row.itemId, historyDays: row.historyDays, forecast: row.forecast,
          dataSufficient: row.dataSufficient, backtestSufficient: row.backtestSufficient
        })),
        dataSufficient: mixedHistory90.totals.dataSufficient,
        backtestSufficient: mixedHistory90.totals.backtestSufficient
      }, {
        rows: [
          { itemId: planConstant.id, historyDays: 120, forecast: 900, dataSufficient: true, backtestSufficient: false },
          { itemId: planBoundary.id, historyDays: 31, forecast: null, dataSufficient: false, backtestSufficient: false }
        ],
        dataSufficient: false,
        backtestSufficient: false
      });
    }

    if (mixedHistory30 && mixedHistory90) {
      check('mixed-item history quality distinguishes sufficient and insufficient rows',
        mixedHistory30.quality.some((entry) => entry.code === 'plan_backtest_insufficient' && entry.text.includes('بعض الأصناف'))
        && mixedHistory90.quality.some((entry) => entry.code === 'plan_history_insufficient' && entry.text.includes('بعض الأصناف')));
    }

    const p90 = planReport('90-day sufficient plan executes', { ...planFilter, horizonDays: 90 });
    if (p90) {
      eq('90-day forecast uses all last 90 calendar days', {
        forecast: p90.rows[0].forecast, meanDaily: p90.rows[0].meanDaily,
        dataSufficient: p90.dataSufficient, historyDays: p90.historyDays
      }, { forecast: 900, meanDaily: 10, dataSufficient: true, historyDays: 120 });
      eq('90-day history cannot claim a four-horizon backtest', {
        wape: p90.wape, backtestSufficient: p90.totals.backtestSufficient,
        confidence: p90.totals.confidence, rowWape: p90.rows[0].wape,
        rowBacktestSufficient: p90.rows[0].backtestSufficient, rowConfidence: p90.rows[0].confidence
      }, {
        wape: null, backtestSufficient: false, confidence: 'unmeasured',
        rowWape: null, rowBacktestSufficient: false, rowConfidence: 'unmeasured'
      });
    }

    const p365 = planReport('365-day insufficient plan executes', { ...planFilter, horizonDays: 365 });
    if (p365) {
      eq('365-day insufficient plan keeps every forecast number null', p365.rows[0], {
        horizonDays: 365, itemId: planConstant.id, itemName: 'صنف ثابت للخطة', unit: 'علبة',
        historyDays: 120, meanDaily: null, forecast: null, conservative: null, optimistic: null,
        wape: null, dataSufficient: false, backtestSufficient: false, confidence: 'unmeasured'
      });
      eq('365-day insufficient status mirrors page totals', {
        dataSufficient: p365.dataSufficient, historyDays: p365.historyDays, wape: p365.wape,
        totalDataSufficient: p365.totals.dataSufficient, totalHistoryDays: p365.totals.historyDays,
        totalWape: p365.totals.wape, totalBacktestSufficient: p365.totals.backtestSufficient,
        totalConfidence: p365.totals.confidence
      }, {
        dataSufficient: false, historyDays: 120, wape: null,
        totalDataSufficient: false, totalHistoryDays: 120, totalWape: null,
        totalBacktestSufficient: false, totalConfidence: 'unmeasured'
      });
      check('365-day insufficiency is explained in quality output',
        p365.quality.some((entry) => entry.level === 'warn' && entry.text.includes('365')));
      check('insufficient scenarios remain null rather than fake zero',
        p365.scenarios.every((scenario) => scenario.byUnit.every((entry) => entry.quantity === null)));
    }

    for (const fixture of [
      { item: planHigh, name: 'high', forecast: 100, wape: 0.2, confidence: 'high' },
      { item: planMedium, name: 'medium', forecast: 100, wape: 0.3, confidence: 'medium' },
      { item: planLow, name: 'low', forecast: 30, wape: 40 / 60, confidence: 'low' }
    ]) {
      const report = planReport(`${fixture.name} WAPE plan executes`, { ...planFilter, itemIds: [fixture.item.id] });
      if (report) {
        eq(`${fixture.name} WAPE uses three rolling non-overlapping test windows`, {
          forecast: report.rows[0].forecast, meanDaily: report.rows[0].meanDaily,
          wape: report.rows[0].wape, pageWape: report.wape,
          backtestSufficient: report.rows[0].backtestSufficient, confidence: report.rows[0].confidence
        }, {
          forecast: fixture.forecast, meanDaily: fixture.forecast / 30,
          wape: fixture.wape, pageWape: fixture.wape,
          backtestSufficient: true, confidence: fixture.confidence
        });
      }
    }

    const mixedUnitAccuracy = planReport('mixed-unit WAPE roll-up executes', {
      ...planFilter, itemIds: [planHigh.id, planBag.id]
    });
    if (mixedUnitAccuracy) {
      eq('mixed-unit WAPE keeps rows unit-safe and refuses a pooled page value', {
        rows: mixedUnitAccuracy.rows.map((row) => ({
          itemId: row.itemId, unit: row.unit, wape: row.wape, confidence: row.confidence
        })),
        totals: {
          wape: mixedUnitAccuracy.totals.wape,
          confidence: mixedUnitAccuracy.totals.confidence,
          wapeByUnit: mixedUnitAccuracy.totals.wapeByUnit
        }
      }, {
        rows: [
          { itemId: planHigh.id, unit: 'علبة', wape: 0.2, confidence: 'high' },
          { itemId: planBag.id, unit: 'كيس', wape: 0, confidence: 'high' }
        ],
        totals: {
          wape: null,
          confidence: 'unmeasured',
          wapeByUnit: [{ unit: 'علبة', wape: 0.2 }, { unit: 'كيس', wape: 0 }]
        }
      });
      check('mixed-unit WAPE emits an Arabic quality warning',
        mixedUnitAccuracy.quality.some((entry) => entry.level === 'warn'
          && entry.code === 'plan_wape_mixed_units' && entry.text.includes('وحدات') && entry.text.includes('WAPE')));
    }

    const mixedConfidenceActions = planReport('mixed-item availability actions execute', {
      ...planFilter, itemIds: [planHigh.id, planMedium.id]
    });
    if (mixedConfidenceActions) {
      const selected = mixedConfidenceActions.rows.find((row) => row.itemId === planHigh.id);
      const availability = mixedConfidenceActions.actions.find((action) => action.type === 'protect_availability');
      eq('availability action uses the selected forecast row confidence, not page confidence', {
        selected: selected && selected.confidence,
        page: mixedConfidenceActions.totals.confidence,
        action: availability && availability.confidence,
        selectedItem: !!availability && availability.title.includes(planHigh.name)
      }, { selected: 'high', page: 'medium', action: 'high', selectedItem: true });
    }

    const pReturn = planReport('daily net return plan executes', { ...planFilter, itemIds: [planReturn.id] });
    if (pReturn) {
      eq('daily sales less returns drive the last-30-day forecast', {
        meanDaily: pReturn.rows[0].meanDaily, forecast: pReturn.rows[0].forecast,
        conservative: pReturn.rows[0].conservative, optimistic: pReturn.rows[0].optimistic
      }, { meanDaily: 20 / 30, forecast: 20, conservative: 18, optimistic: 22 });
    }
    const pReturnAllWarehouses = planReport('cross-warehouse net return plan executes', {
      page: 'plans', dateTo: '2026-11-28', horizonDays: 30, itemIds: [planReturn.id]
    });
    if (pReturnAllWarehouses) {
      eq('warehouse filter isolates quantities while customer-owned and future sales stay excluded',
        pReturnAllWarehouses.rows[0].forecast, 120);
    }
    const pBag = planReport('separate-unit plan executes', { ...planFilter, itemIds: [planBag.id] });
    if (pBag) {
      eq('plans never mix a bag unit with box quantities', {
        unit: pBag.rows[0].unit, forecast: pBag.rows[0].forecast
      }, { unit: 'كيس', forecast: 60 });
    }

    const actions30 = planReport('30-day explainable actions execute', {
      page: 'plans', dateTo: '2026-11-28', horizonDays: 30, warehouseIds: [planWarehouse.id]
    });
    if (actions30) {
      const reactivate30 = actions30.actions.find((action) => action.type === 'reactivate_customers');
      check('30-day reactivation includes the exact 30/90-day inactivity boundaries',
        !!reactivate30 && reactivate30.reason.includes('2') && reactivate30.reason.includes(cPlanStale.name)
        && reactivate30.reason.includes(cPlanBoundary.name) && !reactivate30.reason.includes(c1.name));
      const protect = actions30.actions.filter((action) => action.type === 'protect_availability');
      eq('top forecast availability is protected separately per unit', protect.map((action) => action.expectedRange), [
        '270 — 330 علبة', '54 — 66 كيس'
      ]);
      const slow30 = actions30.actions.find((action) => action.type === 'review_slow_items');
      check('slow-item review names items with no sale in the threshold window',
        !!slow30 && slow30.reason.includes(planSlow.name) && slow30.reason.includes(planBoundary.name));
      const concentration = actions30.actions.find((action) => action.type === 'reduce_customer_concentration');
      check('customer concentration action explains the observed dominant customer',
        !!concentration && concentration.reason.includes(c1.name) && concentration.reason.includes('%'),
        { concentration: concentration || null, actions: actions30.actions });
    }
    const actions90 = planReport('90-day explainable actions execute', {
      page: 'plans', dateTo: '2026-11-28', horizonDays: 90, warehouseIds: [planWarehouse.id]
    });
    if (actions90) {
      const reactivate90 = actions90.actions.find((action) => action.type === 'reactivate_customers');
      const slow90 = actions90.actions.find((action) => action.type === 'review_slow_items');
      check('90-day actions use the 90-day boundary rather than the 30-day list',
        !!reactivate90 && reactivate90.reason.includes(cPlanStale.name)
        && !reactivate90.reason.includes(cPlanBoundary.name)
        && !!slow90 && slow90.reason.includes(planSlow.name) && !slow90.reason.includes(planBoundary.name));
    }

    for (const horizonDays of [0, 31, 60, 366, 30.5, 'invalid']) {
      rejects(`plans reject unsupported horizon ${horizonDays}`, () => smart.runSmartReport({
        page: 'plans', dateTo: '2026-11-28', horizonDays
      }));
    }
    rejects('plans reject invalid warehouse IDs', () => smart.runSmartReport({
      page: 'plans', dateTo: '2026-11-28', horizonDays: 30, warehouseIds: [0]
    }));
    eq('all plan runs leave documents untouched', businessSnapshot().documents, plansBusinessSnapshot.documents);
    eq('all plan runs leave document lines untouched', businessSnapshot().doc_lines, plansBusinessSnapshot.doc_lines);
    eq('all plan runs leave stock moves untouched', businessSnapshot().stock_moves, plansBusinessSnapshot.stock_moves);
    eq('all plan runs preserve document/line/move counts and piece sum', stockSnapshot(), plansStockSnapshot);

    const allTimeWarehouse = db.addWarehouse({ code: 'W-ALL-TIME', name: 'مخزن كل الفترات', location: 'صنعاء' });
    const allTimeRaw = db.addItem({ code: 'ALL-TIME-RAW', name: 'خام كل الفترات', base_unit: 'أمبول', category: 'خام' });
    const allTimeGood = db.addItem({ code: 'ALL-TIME-GOOD', name: 'سليم كل الفترات', base_unit: 'علبة', category: 'منتج تام' });
    const allTimeProfile = smart.saveSmartProfile({
      name: 'كل الفترات', tolerance: 0,
      items: [
        { role: 'raw_new', item_id: allTimeRaw.id, source_kind: 'prod_issue' },
        { role: 'good', item_id: allTimeGood.id, source_kind: 'prod_receipt' },
        { role: 'defect_pre', item_id: defectPre.id, source_kind: 'prod_receipt' },
        { role: 'defect_post', item_id: defectPost.id, source_kind: 'prod_receipt' }
      ]
    });
    for (const [date, issued, goodPieces] of [['2025-12-31', 100, 30], ['2026-01-01', 200, 40]]) {
      db.saveDocument({
        kind: 'prod_issue', doc_date: date, warehouse_id: allTimeWarehouse.id,
        lines: [{ item_id: allTimeRaw.id, warehouse_id: allTimeWarehouse.id, pieces: issued }]
      });
      db.saveDocument({
        kind: 'prod_receipt', doc_date: date, warehouse_id: allTimeWarehouse.id,
        lines: [{ item_id: allTimeGood.id, warehouse_id: allTimeWarehouse.id, pieces: goodPieces, bucket: 'good' }]
      });
    }
    const allTimeProduction = smart.runSmartReport({
      page: 'production', profileId: allTimeProfile.id, dateFrom: '', dateTo: '',
      warehouseIds: [allTimeWarehouse.id], closed: true
    });
    eq('blank production dates query all dates across month and year boundaries', {
      issued: allTimeProduction.rows[0].issued, good: allTimeProduction.rows[0].good,
      dateFrom: allTimeProduction.filters.dateFrom, dateTo: allTimeProduction.filters.dateTo
    }, { issued: 300, good: 70, dateFrom: null, dateTo: null });

    const allTimeSaleItem = db.addItem({ code: 'ALL-TIME-SALE', name: 'مبيعات كل الفترات', base_unit: 'علبة', category: 'منتج تام' });
    const allTimeReady = db.addItem({ code: 'ALL-TIME-READY', name: 'جاهز كل الفترات', base_unit: 'علبة', category: 'منتج جاهز' });
    const allTimeParty = db.addParty({ name: 'عميل كل الفترات', type: 'customer' });
    smart.saveSmartProfile({
      name: 'جاهز كل الفترات', items: [{ role: 'ready_made', item_id: allTimeReady.id, source_kind: 'sale' }]
    });
    for (const [date, value] of [['2025-12-31', '100'], ['2026-01-01', '200']]) {
      db.saveDocument({
        kind: 'sale', doc_date: date, party_id: allTimeParty.id, warehouse_id: allTimeWarehouse.id,
        invoice_value: value,
        lines: [
          { item_id: allTimeSaleItem.id, warehouse_id: allTimeWarehouse.id, pieces: Number(value) },
          { item_id: allTimeReady.id, warehouse_id: allTimeWarehouse.id, pieces: Number(value) }
        ]
      });
    }
    const allTimeCustomers = smart.runSmartReport({
      page: 'customers', dateFrom: '', dateTo: '', warehouseIds: [allTimeWarehouse.id], currency: 'دولار'
    });
    eq('blank customer dates query all dates and keep selected currency metadata', {
      netValue: allTimeCustomers.rows[0].netValue,
      dateFrom: allTimeCustomers.filters.dateFrom, dateTo: allTimeCustomers.filters.dateTo,
      currency: allTimeCustomers.filters.currency,
      moneyUnit: allTimeCustomers.summary.find((entry) => entry.key === 'net_value').unit
    }, { netValue: 300, dateFrom: null, dateTo: null, currency: 'دولار', moneyUnit: 'دولار' });
    const allTimeRanking = smart.runSmartReport({
      page: 'ranking', dateFrom: '', dateTo: '', warehouseIds: [allTimeWarehouse.id]
    });
    check('blank ranking dates include cross-year products and customers',
      allTimeRanking.totals.topCustomers.some((row) => row.id === allTimeParty.id)
      && allTimeRanking.totals.productsByUnit.some((group) => group.top.some((row) => row.id === allTimeSaleItem.id)));
    const allTimeReadyReport = smart.runSmartReport({
      page: 'ready', dateFrom: '', dateTo: '', warehouseIds: [allTimeWarehouse.id], itemIds: [allTimeReady.id]
    });
    eq('blank ready dates query all dates across the year boundary', {
      netQty: allTimeReadyReport.rows[0].netQty,
      dateFrom: allTimeReadyReport.filters.dateFrom, dateTo: allTimeReadyReport.filters.dateTo
    }, { netQty: 300, dateFrom: null, dateTo: null });

    rejects('production rejects an unsupported page', () => smart.runSmartReport({ page: 'unsupported' }));
    rejects('production rejects reversed dates', () => smart.runSmartReport({
      page: 'production', profileId: p.id, dateFrom: '2026-11-30', dateTo: '2026-11-01'
    }));
    rejects('production rejects invalid warehouse IDs', () => smart.runSmartReport({
      page: 'production', profileId: p.id, dateFrom: '2026-11-01', dateTo: '2026-11-30', warehouseIds: [0]
    }));
  }

  beforeBusinessWrites = businessSnapshot();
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

  /* Task 2 exercises the real report engine through IPC. The callable remains
     only as the Task 1 RED-compatible permission fixture when it is absent. */
  const originalRun = smart.runSmartReport;
  if (!hasProductionEngine) smart.runSmartReport = () => ({ page: 'production' });
  try {
    const allowed = await invoke(null, 'smartReportRun', {
      page: 'production', profileId: profile.id, dateFrom: '2026-11-01', dateTo: '2026-11-30', closed: true
    });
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

  /* Task 8: migrate a consistent backup of the populated temporary database,
     never the customer file. The SQLite backup API includes committed WAL data. */
  const migrationBusiness = businessSnapshot();
  const migrationStock = stockSnapshot();
  const migrationItemStock = itemStockSnapshot();
  const copyDir = path.join(DATA, 'migration-copy');
  const copyFile = path.join(copyDir, 'sam.db');
  fs.mkdirSync(copyDir, { recursive: true });
  await probe.backup(copyFile);
  try { writer.close(); } catch (error) { /* cleanup only */ }
  writer = null;
  try { probe.close(); } catch (error) { /* cleanup only */ }
  probe = null;
  db.close();
  const copyInfo = db.init(copyDir);
  eq('migration check opens only its temporary database copy', copyInfo.path, copyFile);
  probe = new Database(copyFile, { readonly: true });
  eq('migrated temporary copy passes integrity_check', probe.pragma('integrity_check', { simple: true }), 'ok');
  eq('migrated temporary copy has no foreign-key violations', probe.pragma('foreign_key_check'), []);
  eq('migration preserves every document, line, and stock-move row', businessSnapshot(), migrationBusiness);
  eq('migration preserves document/line/move counts and piece sum', stockSnapshot(), migrationStock);
  eq('migration preserves every per-item stock sum', itemStockSnapshot(), migrationItemStock);
}

run().catch((error) => {
  console.log('FATAL: ' + (error && error.stack ? error.stack : error));
  fail += 1;
}).finally(() => {
  try { if (probe) probe.close(); } catch (error) { /* ignore cleanup errors */ }
  try { if (writer) writer.close(); } catch (error) { /* ignore cleanup errors */ }
  try { if (db) db.close(); } catch (error) { /* ignore cleanup errors */ }
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (error) { /* ignore cleanup errors */ }
  console.log(`\n==== ${pass} passed, ${fail} failed ====`);
  app.exit(fail ? 1 : 0);
});
