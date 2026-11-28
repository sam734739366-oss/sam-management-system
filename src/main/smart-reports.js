'use strict';

/**
 * src/main/smart-reports.js — additive smart-report schema and configuration.
 *
 * The handle is supplied by db.js through initSmart so this module never
 * opens a database path of its own. Business tables are read only here; all
 * writes are confined to the smart_* configuration tables.
 */
let db = null;

const SMART_SCHEMA = `
CREATE TABLE IF NOT EXISTS smart_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  size_label TEXT,
  tolerance INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS smart_profile_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES smart_profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('raw_new','raw_reworked','raw_return','good','defect_pre','defect_post','ready_made','excluded')),
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  source_kind TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(profile_id, role, item_id, source_kind)
);
CREATE TABLE IF NOT EXISTS smart_prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES smart_profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('raw_new_cost','raw_reworked_cost','good_sale_price','ready_cost','ready_sale_price')),
  amount REAL NOT NULL CHECK (amount >= 0),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS smart_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES smart_profiles(id) ON DELETE CASCADE,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  is_closed INTEGER NOT NULL DEFAULT 0,
  mapping_json TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(profile_id, date_from, date_to)
);
CREATE TABLE IF NOT EXISTS smart_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES smart_profiles(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES items(id) ON DELETE RESTRICT,
  condition TEXT NOT NULL CHECK (condition IN ('new','reworked')),
  defect_rate REAL NOT NULL CHECK (defect_rate >= 0 AND defect_rate <= 1),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);`;

const PROFILE_ROLES = new Set([
  'raw_new', 'raw_reworked', 'raw_return', 'good', 'defect_pre', 'defect_post', 'ready_made', 'excluded'
]);
const SOURCE_KINDS = new Set(['prod_issue', 'prod_receipt', 'sale', 'sale_return']);
const PRICE_ROLES = new Set(['raw_new_cost', 'raw_reworked_cost', 'good_sale_price', 'ready_cost', 'ready_sale_price']);
const TARGET_CONDITIONS = new Set(['new', 'reworked']);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function database() {
  if (!db || db.open === false) throw new Error('قاعدة بيانات التقارير الذكية غير مهيأة');
  return db;
}

function ensureSmartColumn(dbHandle, table, column, definition) {
  const columns = dbHandle.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((row) => row.name === column)) {
    dbHandle.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function initSmart(dbHandle) {
  if (!dbHandle || typeof dbHandle.exec !== 'function' || typeof dbHandle.prepare !== 'function') {
    throw new Error('قاعدة بيانات التقارير الذكية غير صالحة');
  }
  dbHandle.exec(SMART_SCHEMA);
  ensureSmartColumn(dbHandle, 'smart_periods', 'mapping_json', 'TEXT');
  ensureSmartColumn(dbHandle, 'smart_targets', 'item_id', 'INTEGER REFERENCES items(id) ON DELETE RESTRICT');
  db = dbHandle;
}

function text(value) {
  return String(value == null ? '' : value).trim();
}

function optionalText(value) {
  return text(value) || null;
}

function positiveId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`${label} غير صالح`);
  return id;
}

function optionalId(value, label) {
  if (value == null || text(value) === '') return null;
  return positiveId(value, label);
}

function finiteNumber(value, label, min, max, integer = false) {
  if (value == null || text(value) === '') throw new Error(`${label} مطلوب`);
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || (max != null && number > max) || (integer && !Number.isInteger(number))) {
    throw new Error(`${label} غير صالح`);
  }
  return number;
}

function calendarDate(value, label, required = false) {
  const date = text(value);
  if (!date) {
    if (required) throw new Error(`${label} مطلوب`);
    return null;
  }
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!DATE_PATTERN.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`${label} يجب أن يكون تاريخاً بصيغة YYYY-MM-DD`);
  }
  return date;
}

function validity(payload) {
  const validFrom = calendarDate(payload.valid_from, 'تاريخ بداية الصلاحية', true);
  const validTo = calendarDate(payload.valid_to, 'تاريخ نهاية الصلاحية');
  if (validTo && validTo < validFrom) throw new Error('تاريخ نهاية الصلاحية لا يمكن أن يسبق بدايته');
  return { validFrom, validTo };
}

function requireProfile(profileId) {
  const profile = db.prepare('SELECT id FROM smart_profiles WHERE id=?').get(profileId);
  if (!profile) throw new Error('قالب التقارير الذكية غير موجود');
}

function profileById(profileId) {
  const profile = db.prepare(
    'SELECT id,name,size_label,tolerance,active FROM smart_profiles WHERE id=?'
  ).get(profileId);
  if (!profile) return null;
  const items = db.prepare(
    `SELECT m.role,m.item_id,m.source_kind,i.name AS itemName,i.base_unit AS baseUnit
     FROM smart_profile_items m
     JOIN items i ON i.id=m.item_id
     WHERE m.profile_id=? AND m.active=1
     ORDER BY m.id`
  ).all(profileId);
  return { ...profile, items };
}

function listSmartProfiles() {
  database();
  return db.prepare('SELECT id FROM smart_profiles ORDER BY id').all().map((row) => profileById(row.id));
}

/* A raw item may also be the item returned to stock. Every other pair of
   distinct roles is conflicting: the same item cannot be both input/output,
   good/defect/ready, or included/excluded in one profile. */
function rolesConflict(left, right) {
  if (left === right) return false;
  if (left === 'raw_return') return right !== 'raw_new' && right !== 'raw_reworked';
  if (right === 'raw_return') return left !== 'raw_new' && left !== 'raw_reworked';
  return true;
}

function validateProfileItems(items) {
  const seen = new Set();
  const rolesByItem = new Map();
  const normalized = [];
  for (const mapping of items) {
    const role = text(mapping && mapping.role);
    const sourceKind = text(mapping && mapping.source_kind);
    if (!PROFILE_ROLES.has(role)) throw new Error('دور الصنف في القالب غير صالح');
    if (!SOURCE_KINDS.has(sourceKind)) throw new Error('نوع مستند الربط غير صالح');
    const itemId = positiveId(mapping && mapping.item_id, 'الصنف');
    const item = db.prepare('SELECT id FROM items WHERE id=?').get(itemId);
    if (!item) throw new Error('الصنف المرتبط بالقالب غير موجود');

    const itemRoles = rolesByItem.get(itemId) || new Set();
    if ([...itemRoles].some((previousRole) => rolesConflict(previousRole, role))) {
      throw new Error('لا يمكن ربط الصنف نفسه بأدوار متناقضة داخل القالب');
    }
    itemRoles.add(role);
    rolesByItem.set(itemId, itemRoles);

    const key = JSON.stringify([role, itemId, sourceKind]);
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({ role, item_id: itemId, source_kind: sourceKind });
  }
  return normalized;
}

function saveSmartProfile(payload = {}) {
  database();
  const input = payload || {};
  const name = text(input.name);
  if (!name) throw new Error('اسم قالب التقارير الذكية مطلوب');
  const sizeLabel = optionalText(input.size_label);
  const tolerance = input.tolerance == null || text(input.tolerance) === ''
    ? 0 : finiteNumber(input.tolerance, 'سماحية الفرق', 0, null, true);
  const items = input.items == null ? [] : input.items;
  if (!Array.isArray(items)) throw new Error('روابط أصناف القالب يجب أن تكون قائمة');
  const mappings = validateProfileItems(items);
  const id = optionalId(input.id, 'معرّف القالب');
  if (id) requireProfile(id);

  const save = db.transaction(() => {
    let profileId = id;
    if (profileId) {
      db.prepare(
        "UPDATE smart_profiles SET name=?,size_label=?,tolerance=?,updated_at=datetime('now','localtime') WHERE id=?"
      ).run(name, sizeLabel, tolerance, profileId);
    } else {
      const info = db.prepare('INSERT INTO smart_profiles(name,size_label,tolerance) VALUES(?,?,?)')
        .run(name, sizeLabel, tolerance);
      profileId = info.lastInsertRowid;
    }

    /* Keep every historical row. Current keys are upserted back to active;
       keys omitted from this save remain stored with active=0. */
    db.prepare('UPDATE smart_profile_items SET active=0 WHERE profile_id=?').run(profileId);
    const upsert = db.prepare(
      `INSERT INTO smart_profile_items(profile_id,role,item_id,source_kind,active)
       VALUES(?,?,?,?,1)
       ON CONFLICT(profile_id,role,item_id,source_kind) DO UPDATE SET active=1`
    );
    for (const mapping of mappings) {
      upsert.run(profileId, mapping.role, mapping.item_id, mapping.source_kind);
    }
    return profileById(profileId);
  });
  return save();
}

function priceById(id) {
  return db.prepare(
    'SELECT id,profile_id,role,amount,valid_from,valid_to,note FROM smart_prices WHERE id=?'
  ).get(id);
}

function listSmartPrices(profileId) {
  database();
  const id = positiveId(profileId, 'معرّف القالب');
  return db.prepare(
    `SELECT id,profile_id,role,amount,valid_from,valid_to,note
     FROM smart_prices WHERE profile_id=? ORDER BY valid_from DESC,id DESC`
  ).all(id);
}

function saveSmartPrice(payload = {}) {
  database();
  const input = payload || {};
  const profileId = positiveId(input.profile_id, 'القالب');
  requireProfile(profileId);
  const role = text(input.role);
  if (!PRICE_ROLES.has(role)) throw new Error('دور السعر غير صالح');
  const amount = finiteNumber(input.amount, 'السعر', 0);
  const { validFrom, validTo } = validity(input);
  const note = optionalText(input.note);
  const id = optionalId(input.id, 'معرّف السعر');
  if (id && !priceById(id)) throw new Error('السعر غير موجود');

  const save = db.transaction(() => {
    let priceId = id;
    if (priceId) {
      db.prepare(
        `UPDATE smart_prices SET profile_id=?,role=?,amount=?,valid_from=?,valid_to=?,note=?,
          updated_at=datetime('now','localtime') WHERE id=?`
      ).run(profileId, role, amount, validFrom, validTo, note, priceId);
    } else {
      const info = db.prepare(
        'INSERT INTO smart_prices(profile_id,role,amount,valid_from,valid_to,note) VALUES(?,?,?,?,?,?)'
      ).run(profileId, role, amount, validFrom, validTo, note);
      priceId = info.lastInsertRowid;
    }
    return priceById(priceId);
  });
  return save();
}

function targetById(id) {
  return db.prepare(
    'SELECT id,profile_id,item_id,condition,defect_rate,valid_from,valid_to,note FROM smart_targets WHERE id=?'
  ).get(id);
}

function listSmartTargets(profileId) {
  database();
  const id = positiveId(profileId, 'معرّف القالب');
  return db.prepare(
    `SELECT id,profile_id,item_id,condition,defect_rate,valid_from,valid_to,note
     FROM smart_targets WHERE profile_id=? ORDER BY valid_from DESC,id DESC`
  ).all(id);
}

function saveSmartTarget(payload = {}) {
  database();
  const input = payload || {};
  const profileId = positiveId(input.profile_id, 'القالب');
  requireProfile(profileId);
  const condition = text(input.condition);
  if (!TARGET_CONDITIONS.has(condition)) throw new Error('حالة الخام المستهدفة غير صالحة');
  const defectRate = finiteNumber(input.defect_rate, 'نسبة التالف', 0, 1);
  const { validFrom, validTo } = validity(input);
  const note = optionalText(input.note);
  const id = optionalId(input.id, 'معرّف الهدف');
  const existing = id ? targetById(id) : null;
  if (id && !existing) throw new Error('هدف التالف غير موجود');
  const itemId = Object.prototype.hasOwnProperty.call(input, 'item_id')
    ? optionalId(input.item_id, 'الصنف المستهدف') : existing?.item_id ?? null;
  if (itemId && !db.prepare('SELECT id FROM items WHERE id=?').get(itemId)) {
    throw new Error('الصنف المستهدف غير موجود');
  }

  const save = db.transaction(() => {
    let targetId = id;
    if (targetId) {
      db.prepare(
        `UPDATE smart_targets SET profile_id=?,item_id=?,condition=?,defect_rate=?,valid_from=?,valid_to=?,note=?,
          updated_at=datetime('now','localtime') WHERE id=?`
      ).run(profileId, itemId, condition, defectRate, validFrom, validTo, note, targetId);
    } else {
      const info = db.prepare(
        'INSERT INTO smart_targets(profile_id,item_id,condition,defect_rate,valid_from,valid_to,note) VALUES(?,?,?,?,?,?,?)'
      ).run(profileId, itemId, condition, defectRate, validFrom, validTo, note);
      targetId = info.lastInsertRowid;
    }
    return targetById(targetId);
  });
  return save();
}

function smartReferences() {
  database();
  return {
    items: db.prepare('SELECT id,code,name,base_unit,category,is_active FROM items ORDER BY code').all(),
    parties: db.prepare('SELECT id,name,phone,type,is_active FROM parties ORDER BY name').all(),
    warehouses: db.prepare('SELECT id,code,name,kind,location,is_active FROM warehouses ORDER BY id').all(),
    profiles: listSmartProfiles()
  };
}

const PRODUCTION_ROLES = new Set(['raw_new', 'raw_reworked', 'raw_return', 'good', 'defect_pre', 'defect_post']);
const RAW_CONDITION_ROLES = { new: 'raw_new', reworked: 'raw_reworked' };
const PRODUCTION_COLORS = {
  good: '#059669', defectPre: '#dc2626', defectPost: '#d97706', rawReturn: '#1d4ed8', difference: '#7c3aed'
};

/* Production reconciliation is deliberately a separate, read-only path over
   documents/doc_lines. The only write is the selected smart_periods state. */
function localToday() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function productionDates(input) {
  const today = localToday();
  const dateTo = calendarDate(input.dateTo, 'تاريخ نهاية التقرير') || today;
  const dateFrom = calendarDate(input.dateFrom, 'تاريخ بداية التقرير') || `${dateTo.slice(0, 7)}-01`;
  if (dateFrom > dateTo) throw new Error('تاريخ بداية التقرير لا يمكن أن يسبق تاريخ نهايته');
  return { dateFrom, dateTo };
}

function productionWarehouses(value) {
  if (value == null || value === '') return [];
  if (!Array.isArray(value)) throw new Error('معرّفات المخازن يجب أن تكون قائمة');
  const ids = value.map((id) => positiveId(id, 'معرّف المخزن'));
  return [...new Set(ids)];
}

function normalizeArabicUnit(value) {
  return text(value).toLowerCase().replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/[\u0640\s]/g, '');
}

function sameProductionUnit(left, right) {
  const a = normalizeArabicUnit(left);
  const b = normalizeArabicUnit(right);
  if (!a || !b) return false;
  return a === b || (a === 'امبول' && b === 'علبه') || (a === 'علبه' && b === 'امبول');
}

function productionUnitInfo(mappings) {
  const units = mappings.map((mapping) => text(mapping.baseUnit)).filter(Boolean);
  const normalized = [...new Set(units.map(normalizeArabicUnit).filter(Boolean))];
  if (!normalized.length) return { compatible: false, label: 'وحدة غير محددة' };
  const compatible = normalized.every((unit) => sameProductionUnit(unit, normalized[0]));
  if (!compatible) return { compatible: false, label: `${units.join(' / ')} (وحدات غير متوافقة)` };
  const ampouleBox = normalized.length === 2 && normalized.every((unit) => unit === 'امبول' || unit === 'علبه');
  if (ampouleBox) return { compatible: true, label: 'أمبول / علبة (1:1)' };
  const label = normalized[0] === 'امبول' ? 'أمبول' : normalized[0] === 'علبه' ? 'علبة' : units[0];
  return { compatible: true, label };
}

function productionMappingTable(profile) {
  const grouped = new Map();
  const invalid = [];
  const ignoredItems = new Set(profile.items.filter((mapping) =>
    mapping.role === 'excluded' || mapping.role === 'ready_made').map((mapping) => mapping.item_id));
  for (const mapping of profile.items) {
    if (!PRODUCTION_ROLES.has(mapping.role)) continue;
    const rawRole = mapping.role === 'raw_new' || mapping.role === 'raw_reworked';
    const outputRole = mapping.role === 'good' || mapping.role === 'defect_pre' || mapping.role === 'defect_post';
    const supported = (rawRole && mapping.source_kind === 'prod_issue')
      || (outputRole && mapping.source_kind === 'prod_receipt')
      || (mapping.role === 'raw_return' && ['prod_issue', 'prod_receipt'].includes(mapping.source_kind));
    if (!supported) {
      invalid.push(mapping);
      continue;
    }
    const key = `${mapping.item_id}|${mapping.source_kind}`;
    const entries = grouped.get(key) || [];
    entries.push(mapping);
    grouped.set(key, entries);
  }
  const resolved = new Map();
  let ambiguous = 0;
  for (const [key, entries] of grouped) {
    if (entries.length === 1) resolved.set(key, entries[0]);
    else ambiguous += 1;
  }
  const roles = new Set([...resolved.values()].map((mapping) => mapping.role));
  const complete = invalid.length === 0 && ambiguous === 0
    && ['raw_new', 'raw_reworked'].some((role) => roles.has(role))
    && ['good', 'defect_pre', 'defect_post'].every((role) => roles.has(role));
  return { resolved, roles, ignoredItems, invalid, ambiguous, complete };
}

function productionLines(profile, dateFrom, dateTo, warehouseIds) {
  const where = [
    "d.kind IN ('prod_issue','prod_receipt')",
    'd.batch_id IS NULL',
    `NOT EXISTS (
      SELECT 1 FROM stock_moves m
      WHERE m.doc_id=d.id AND m.doc_type=d.kind AND m.is_customer=1
    )`,
    'd.doc_date>=?',
    'd.doc_date<=?'
  ];
  const params = [dateFrom, dateTo];
  if (warehouseIds.length) {
    where.push(`l.warehouse_id IN (${warehouseIds.map(() => '?').join(',')})`);
    params.push(...warehouseIds);
  }
  return db.prepare(
    `SELECT d.id,d.kind,d.doc_date,d.doc_no,d.external_no,d.batch_id,
       l.item_id,l.warehouse_id,l.bucket,l.pieces,
       i.name AS item_name,i.base_unit
     FROM documents d
     JOIN doc_lines l ON l.document_id=d.id
     JOIN items i ON i.id=l.item_id
     WHERE ${where.join(' AND ')}
     ORDER BY d.doc_date,d.id,l.id`
  ).all(...params);
}

function productionPrice(profileId, role, dateTo, allowFallback) {
  const valid = db.prepare(
    `SELECT amount FROM smart_prices
     WHERE profile_id=? AND role=? AND valid_from<=? AND (valid_to IS NULL OR valid_to>=?)
     ORDER BY valid_from DESC,id DESC LIMIT 1`
  ).get(profileId, role, dateTo, dateTo);
  if (valid) return { amount: Number(valid.amount), estimated: false };
  if (!allowFallback) return null;
  const current = db.prepare(
    'SELECT amount FROM smart_prices WHERE profile_id=? AND role=? ORDER BY valid_from DESC,id DESC LIMIT 1'
  ).get(profileId, role);
  return current ? { amount: Number(current.amount), estimated: true } : null;
}

function productionStatus(mappingComplete, unitsCompatible, closed, difference, tolerance) {
  if (!mappingComplete) return 'incomplete';
  if (!unitsCompatible) return 'incompatible';
  if (!closed) return difference > 0 ? 'wip' : difference < 0 ? 'overage' : 'matched';
  return difference > tolerance ? 'shortage' : difference < -tolerance ? 'overage' : 'matched';
}

function productionLedgerQuality(lines) {
  if (!lines.length) return { consistent: true, mismatches: 0 };
  const ids = [...new Set(lines.map((line) => line.id))];
  const placeholders = ids.map(() => '?').join(',');
  const moves = db.prepare(
    `SELECT doc_id,item_id,warehouse_id,bucket,piece_delta
     FROM stock_moves WHERE doc_type IN ('prod_issue','prod_receipt') AND doc_id IN (${placeholders})`
  ).all(...ids);
  const expected = new Map();
  const actual = new Map();
  const keyOf = (row) => `${row.doc_id}|${row.item_id}|${row.warehouse_id}|${row.bucket}`;
  for (const line of lines) {
    const key = keyOf({ doc_id: line.id, item_id: line.item_id, warehouse_id: line.warehouse_id, bucket: line.bucket });
    const delta = line.kind === 'prod_issue' ? -Number(line.pieces) : Number(line.pieces);
    expected.set(key, (expected.get(key) || 0) + delta);
  }
  for (const move of moves) {
    const key = keyOf(move);
    actual.set(key, (actual.get(key) || 0) + Number(move.piece_delta));
  }
  let mismatches = 0;
  for (const [key, value] of expected) {
    if ((actual.get(key) || 0) !== value) mismatches += 1;
  }
  for (const [key, value] of actual) {
    if (!expected.has(key) && value !== 0) mismatches += 1;
  }
  return { consistent: mismatches === 0, mismatches };
}

function normalizeDefectAllocation(value, quantities) {
  if (!value || typeof value !== 'object') return null;
  const keys = ['preNew', 'preReworked', 'postNew', 'postReworked'];
  if (!keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))) return null;
  const numbers = {};
  for (const key of keys) {
    const number = Number(value[key]);
    if (!Number.isFinite(number) || number < 0) return null;
    numbers[key] = number;
  }
  if (numbers.preNew + numbers.preReworked !== quantities.defectPre) return null;
  if (numbers.postNew + numbers.postReworked !== quantities.defectPost) return null;
  return numbers;
}

function calculateProduction(profile, dateFrom, dateTo, warehouseIds, closed, allowFallback, includeCosts = true, defectAllocation = null) {
  const mapping = productionMappingTable(profile);
  const lines = productionLines(profile, dateFrom, dateTo, warehouseIds);
  const quantities = { issuedNew: 0, issuedReworked: 0, good: 0, defectPre: 0, defectPost: 0, rawReturn: 0 };
  const documents = new Map();
  let unmappedLines = 0;
  let unmappedDocuments = 0;
  for (const line of lines) {
    const key = `${line.item_id}|${line.kind}`;
    const matched = mapping.resolved.get(key);
    const intentionallyIgnored = !matched && mapping.ignoredItems.has(line.item_id);
    const doc = documents.get(line.id) || { lines: 0, matched: 0, unmapped: 0 };
    doc.lines += 1;
    documents.set(line.id, doc);
    if (matched) doc.matched += 1;
    else if (!intentionallyIgnored) doc.unmapped += 1;
    if (!matched || intentionallyIgnored) continue;
    const pieces = Number(line.pieces);
    if (!Number.isFinite(pieces)) continue;
    if (matched.role === 'raw_new') quantities.issuedNew += pieces;
    else if (matched.role === 'raw_reworked') quantities.issuedReworked += pieces;
    else if (matched.role === 'good') quantities.good += pieces;
    else if (matched.role === 'defect_pre') quantities.defectPre += pieces;
    else if (matched.role === 'defect_post') quantities.defectPost += pieces;
    else if (matched.role === 'raw_return') quantities.rawReturn += pieces;
  }
  const totalMatched = [...documents.values()].reduce((sum, doc) => sum + doc.matched, 0);
  const totalUnmapped = [...documents.values()].reduce((sum, doc) => sum + doc.unmapped, 0);
  if (totalMatched === 0) {
    unmappedLines = totalUnmapped;
    unmappedDocuments = totalUnmapped > 0 ? documents.size : 0;
  } else {
    for (const doc of documents.values()) {
      if (doc.matched > 0) unmappedLines += doc.unmapped;
      else if (doc.unmapped > 0) unmappedDocuments += 1;
    }
  }

  const relevantMappings = [...mapping.resolved.values()];
  const units = productionUnitInfo(relevantMappings);
  const mappingComplete = mapping.complete && unmappedLines === 0;
  const canReconcile = mappingComplete && units.compatible;
  const issued = quantities.issuedNew + quantities.issuedReworked;
  const accounted = canReconcile ? quantities.good + quantities.defectPre + quantities.defectPost + quantities.rawReturn : null;
  const difference = canReconcile ? issued - accounted : null;
  const yieldRate = canReconcile && issued > 0 ? quantities.good / issued : null;
  const defectRate = canReconcile && issued > 0 ? (quantities.defectPre + quantities.defectPost) / issued : null;
  const relevantLines = lines.filter((line) =>
    mapping.resolved.has(`${line.item_id}|${line.kind}`) || mapping.ignoredItems.has(line.item_id));
  const ledger = productionLedgerQuality(relevantLines);

  const priceCache = new Map();
  const priceFor = (role) => {
    if (!priceCache.has(role)) priceCache.set(role, productionPrice(profile.id, role, dateTo, allowFallback));
    return priceCache.get(role);
  };
  const rawCostFor = (issuedNew, issuedReworked) => {
    if (!includeCosts || !canReconcile || issuedNew + issuedReworked === 0) return { value: null, estimated: false };
    let value = 0;
    let estimated = false;
    for (const [role, quantity] of [['raw_new_cost', issuedNew], ['raw_reworked_cost', issuedReworked]]) {
      if (quantity === 0) continue;
      const price = priceFor(role);
      if (!price) return { value: null, estimated: false };
      value += quantity * price.amount;
      estimated = estimated || price.estimated;
    }
    return { value, estimated };
  };
  const combinedCost = rawCostFor(quantities.issuedNew, quantities.issuedReworked);
  let productionValue = null;
  let margin = null;
  let estimated = combinedCost.estimated;
  if (includeCosts && canReconcile) {
    if (quantities.good === 0) productionValue = 0;
    else {
      const salePrice = priceFor('good_sale_price');
      if (salePrice) {
        productionValue = quantities.good * salePrice.amount;
        estimated = estimated || salePrice.estimated;
      }
    }
    if (combinedCost.value !== null && productionValue !== null) margin = productionValue - combinedCost.value;
  }

  const activeConditions = Object.entries(RAW_CONDITION_ROLES)
    .filter(([, role]) => mapping.roles.has(role))
    .map(([condition]) => condition);
  const issuedConditions = activeConditions.filter((condition) =>
    (condition === 'new' ? quantities.issuedNew : quantities.issuedReworked) > 0);
  const allocation = normalizeDefectAllocation(defectAllocation, quantities);
  const baseRow = (condition, rowIssued) => {
    const cost = condition === 'combined'
      ? combinedCost
      : rawCostFor(condition === 'new' ? quantities.issuedNew : 0, condition === 'reworked' ? quantities.issuedReworked : 0);
    return {
      profileId: profile.id,
      profileName: profile.name,
      condition,
      unit: units.label,
      issued: rowIssued,
      good: null,
      defectPre: null,
      defectPost: null,
      rawReturn: null,
      accounted: null,
      difference: null,
      status: 'incomplete',
      attribution: 'unavailable',
      yieldRate: null,
      defectRate: null,
      baselineMedian: null,
      baselineP75: null,
      target: null,
      defectStatus: 'no_data',
      rawCost: cost.value,
      productionValue: null,
      margin: null,
      estimated: cost.estimated
    };
  };
  const combined = {
    ...baseRow('combined', issued),
    good: canReconcile ? quantities.good : null,
    defectPre: canReconcile ? quantities.defectPre : null,
    defectPost: canReconcile ? quantities.defectPost : null,
    rawReturn: canReconcile ? quantities.rawReturn : null,
    accounted,
    difference,
    status: productionStatus(mappingComplete, units.compatible, closed, difference, profile.tolerance),
    attribution: 'combined',
    yieldRate,
    defectRate,
    productionValue,
    margin,
    estimated
  };
  const conditions = activeConditions.map((condition) => {
    const rowIssued = condition === 'new' ? quantities.issuedNew : quantities.issuedReworked;
    const row = baseRow(condition, rowIssued);
    if (issuedConditions.length === 1 && rowIssued > 0) {
      return {
        ...row,
        good: canReconcile ? quantities.good : null,
        defectPre: canReconcile ? quantities.defectPre : null,
        defectPost: canReconcile ? quantities.defectPost : null,
        rawReturn: canReconcile ? quantities.rawReturn : null,
        accounted,
        difference,
        status: productionStatus(mappingComplete, units.compatible, closed, difference, profile.tolerance),
        attribution: 'automatic',
        yieldRate,
        defectRate
      };
    }
    if (issuedConditions.length > 1 && allocation && rowIssued > 0) {
      const pre = condition === 'new' ? allocation.preNew : allocation.preReworked;
      const post = condition === 'new' ? allocation.postNew : allocation.postReworked;
      return {
        ...row,
        defectPre: pre,
        defectPost: post,
        attribution: 'manual',
        defectRate: rowIssued > 0 ? (pre + post) / rowIssued : null
      };
    }
    return row;
  });
  return {
    combined,
    conditions,
    units,
    mapping,
    mappingComplete,
    quantities,
    unmappedLines,
    unmappedDocuments,
    ledger,
    pricesMissing: (issued > 0 && combinedCost.value === null) || (quantities.good > 0 && productionValue === null)
  };
}

function quantile(sorted, position) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * position;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

function productionBaseline(samples, condition) {
  const eligible = samples.filter((sample) => {
    if (condition === 'combined') return sample.combined.defectRate !== null;
    const row = sample.conditions.find((entry) => entry.condition === condition);
    return !!row && row.issued > 0 && row.defectRate !== null;
  });
  const issued = eligible.reduce((sum, sample) => {
    if (condition === 'combined') return sum + sample.combined.issued;
    return sum + (sample.conditions.find((entry) => entry.condition === condition)?.issued || 0);
  }, 0);
  if (eligible.length < 5 || issued < 1000) return null;
  const rates = eligible.map((sample) => condition === 'combined'
    ? sample.combined.defectRate
    : sample.conditions.find((entry) => entry.condition === condition).defectRate).sort((a, b) => a - b);
  return { median: quantile(rates, 0.5), p75: quantile(rates, 0.75), periods: eligible.length, issued };
}

function historicalProductionSamples(profile, dateFrom, warehouseIds) {
  const periods = db.prepare(
    `SELECT date_from,date_to,mapping_json FROM smart_periods
     WHERE profile_id=? AND is_closed=1 AND date_to<? AND mapping_json IS NOT NULL AND TRIM(mapping_json)<>''
     ORDER BY date_to,date_from,id`
  ).all(profile.id, dateFrom);
  const samples = [];
  for (const period of periods) {
    let snapshot = null;
    try { snapshot = JSON.parse(period.mapping_json); } catch (e) { snapshot = null; }
    if (!Array.isArray(snapshot) || !snapshot.length) continue;
    const snapshotProfile = { ...profile, items: snapshot };
    const calculation = calculateProduction(
      snapshotProfile, period.date_from, period.date_to, warehouseIds, true, false, false
    );
    if (!calculation.mappingComplete || !calculation.units.compatible || calculation.combined.defectRate === null) continue;
    samples.push({ combined: calculation.combined, conditions: calculation.conditions });
  }
  return samples;
}

function productionTarget(profileId, condition, dateTo) {
  const role = condition === 'new' ? 'raw_new' : 'raw_reworked';
  const itemRow = db.prepare(
    `SELECT defect_rate FROM smart_targets
     WHERE profile_id=? AND condition=? AND item_id IS NOT NULL
       AND valid_from<=? AND (valid_to IS NULL OR valid_to>=?)
       AND item_id IN (
         SELECT item_id FROM smart_profile_items
         WHERE profile_id=? AND role=? AND active=1
       )
     ORDER BY valid_from DESC,id DESC LIMIT 1`
  ).get(profileId, condition, dateTo, dateTo, profileId, role);
  if (itemRow) return Number(itemRow.defect_rate);
  const row = db.prepare(
    `SELECT defect_rate FROM smart_targets
     WHERE profile_id=? AND condition=? AND item_id IS NULL
       AND valid_from<=? AND (valid_to IS NULL OR valid_to>=?)
     ORDER BY valid_from DESC,id DESC LIMIT 1`
  ).get(profileId, condition, dateTo, dateTo);
  return row ? Number(row.defect_rate) : null;
}

function productionDefectStatus(actual, target, baseline) {
  if (actual === null) return 'no_data';
  if (target !== null && actual <= target) return 'normal';
  if (baseline) return actual <= baseline.p75 ? 'above_target' : 'high';
  return target !== null ? 'target_only' : 'no_data';
}

function productionSummary(row, closed) {
  const rateTone = row.defectRate == null ? 'warn' : row.defectRate === 0 ? 'ok' : 'warn';
  const differenceTone = row.difference == null ? 'warn' : row.difference === 0 ? 'ok' : closed ? 'bad' : 'warn';
  return [
    { key: 'issued', label: 'الخام المصروف', value: row.issued, unit: row.unit, tone: 'info' },
    { key: 'accounted', label: 'الكمية المفسّرة', value: row.accounted, unit: row.unit, tone: row.accounted == null ? 'warn' : 'info' },
    { key: 'difference', label: closed ? 'الفرق غير المفسّر' : 'الخام قيد التشغيل', value: row.difference, unit: row.unit, tone: differenceTone },
    { key: 'good', label: 'الإنتاج السليم', value: row.good, unit: row.unit, tone: 'ok' },
    { key: 'defect_rate', label: 'نسبة التالف', value: row.defectRate, unit: 'نسبة', tone: rateTone },
    { key: 'raw_cost', label: 'تكلفة الخام', value: row.rawCost, unit: 'ريال', tone: row.rawCost == null ? 'warn' : 'info' },
    { key: 'production_value', label: 'قيمة الإنتاج', value: row.productionValue, unit: 'ريال', tone: row.productionValue == null ? 'warn' : 'info' },
    { key: 'margin', label: 'هامش الإنتاج التقديري', value: row.margin, unit: 'ريال', tone: row.margin == null ? 'warn' : row.margin < 0 ? 'bad' : 'ok' }
  ];
}

function productionCharts(calculation) {
  const row = calculation.combined;
  const segments = row.accounted == null ? [] : [
    { key: 'good', label: 'سليم', value: row.good, color: PRODUCTION_COLORS.good },
    { key: 'defect_pre', label: 'تالف قبل الإنتاج', value: row.defectPre, color: PRODUCTION_COLORS.defectPre },
    { key: 'defect_post', label: 'تالف بعد الإنتاج', value: row.defectPost, color: PRODUCTION_COLORS.defectPost },
    { key: 'raw_return', label: 'خام مرتجع', value: row.rawReturn, color: PRODUCTION_COLORS.rawReturn }
  ];
  if (row.difference != null && row.difference > 0) {
    segments.push({ key: 'difference', label: 'فرق غير مفسّر / قيد التشغيل', value: row.difference, color: PRODUCTION_COLORS.difference });
  }
  const total = row.accounted == null ? null : row.difference != null && row.difference >= 0 ? row.issued : row.accounted;
  const conditions = calculation.conditions.filter((entry) => entry.defectRate != null);
  return [
    { type: 'stack', key: 'production_reconciliation', title: 'مطابقة الخام والمخرجات', total, segments },
    {
      type: 'bars', key: 'defects_by_condition', title: 'مقارنة التالف: جديد ومحرز',
      labels: conditions.map((entry) => entry.condition === 'new' ? 'خام جديد' : 'خام محرز'),
      series: [{ key: 'defect_rate', label: 'نسبة التالف', color: PRODUCTION_COLORS.defectPre, values: conditions.map((entry) => entry.defectRate) }]
    }
  ];
}

function runSmartReport(input = {}) {
  database();
  const payload = input || {};
  if (text(payload.page) !== 'production') throw new Error('صفحة التقرير الذكي غير مدعومة');
  const { dateFrom, dateTo } = productionDates(payload);
  const warehouseIds = productionWarehouses(payload.warehouseIds);
  const closed = payload.closed == null ? true : payload.closed !== false;
  const allowFallback = payload.allowCurrentPriceFallback === true;
  let profileId = optionalId(payload.profileId, 'معرّف القالب');
  if (!profileId) {
    const first = db.prepare('SELECT id FROM smart_profiles WHERE active=1 ORDER BY id LIMIT 1').get();
    if (!first) throw new Error('لا يوجد قالب تقارير ذكية');
    profileId = first.id;
  }
  const profile = profileById(profileId);
  if (!profile) throw new Error('قالب التقارير الذكية غير موجود');

  const calculation = calculateProduction(profile, dateFrom, dateTo, warehouseIds, closed, allowFallback, true, payload.defectAllocation || null);
  const samples = historicalProductionSamples(profile, dateFrom, warehouseIds);
  const baselines = new Map();
  for (const condition of ['combined', 'new', 'reworked']) {
    baselines.set(condition, productionBaseline(samples, condition));
  }
  const rows = [calculation.combined, ...calculation.conditions].map((row) => {
    const baseline = baselines.get(row.condition);
    const target = row.condition === 'combined' ? null : productionTarget(profile.id, row.condition, dateTo);
    return {
      ...row,
      baselineMedian: baseline ? baseline.median : null,
      baselineP75: baseline ? baseline.p75 : null,
      target,
      defectStatus: productionDefectStatus(row.defectRate, target, baseline)
    };
  });

  const quality = [
    calculation.mappingComplete
      ? { level: 'ok', code: 'mappings_complete', text: 'روابط أصناف الإنتاج الأساسية مكتملة وكل سطور الإنتاج مصنفة.' }
      : { level: 'bad', code: 'mappings_incomplete', text: 'روابط أصناف الإنتاج الأساسية ناقصة أو متناقضة؛ لا يمكن الحكم على المطابقة.' },
    calculation.units.compatible
      ? { level: 'ok', code: 'units_compatible', text: 'الوحدات متوافقة؛ الأمبول يساوي العلبة 1:1 فقط.' }
      : { level: 'bad', code: 'units_incompatible', text: 'توجد وحدات غير متوافقة؛ لم تُجمع كميات مختلفة الوحدات.' },
    closed
      ? { level: 'ok', code: 'period_closed', text: 'الفترة مغلقة؛ الفرق الموجب يُعد عجزاً غير مفسّر.' }
      : { level: 'warn', code: 'period_wip', text: 'الفترة مفتوحة؛ الفرق الموجب خام تحت التشغيل وليس عجزاً.' },
    { level: 'ok', code: 'customer_raw_excluded', text: 'استُبعدت مستندات دفعات العملاء والحركات المملوكة للعملاء.' },
    calculation.ledger.consistent
      ? { level: 'ok', code: 'ledger_consistent', text: 'كميات مستندات الإنتاج مطابقة لحركات دفتر المخزون.' }
      : { level: 'bad', code: 'ledger_mismatch', text: `يوجد ${calculation.ledger.mismatches} اختلافات بين مستندات الإنتاج ودفتر المخزون؛ راجع البيانات قبل الحكم.` },
    calculation.combined.estimated
      ? { level: 'warn', code: 'prices_estimated', text: 'استُخدم سعر حالٍ تقديرياً بموافقة المستخدم.' }
      : calculation.pricesMissing
        ? { level: 'warn', code: 'prices_missing', text: 'أسعار مطلوبة غير صالحة عند تاريخ نهاية الفترة؛ التكلفة والهامش غير متاحين.' }
        : { level: 'ok', code: 'prices_complete', text: 'الأسعار المطلوبة صالحة عند تاريخ نهاية الفترة.' }
  ];
  if (calculation.conditions.length > 1) {
    const manual = calculation.conditions.some((row) => row.attribution === 'manual');
    const unavailable = calculation.conditions.some((row) => row.attribution === 'unavailable');
    quality.push(manual
      ? { level: 'warn', code: 'condition_allocation_manual', text: 'تم توزيع تالف الجديد والمحرز يدوياً؛ الإسناد ليس تلقائياً لعدم وجود ربط تشغيلة.' }
      : unavailable
        ? { level: 'warn', code: 'condition_outputs_shared', text: 'صُرف الجديد والمحرز معاً؛ أدخل توزيع التالف اليدوي للحصول على نسبة لكل حالة، وإلا تظهر النسب غير متاحة.' }
        : { level: 'ok', code: 'condition_outputs_single', text: 'حالة خام واحدة فقط صُرفت في الفترة؛ أُسند إليها تالف الفترة تلقائياً.' });
  }
  if (calculation.unmappedLines || calculation.unmappedDocuments || calculation.mapping.invalid.length || calculation.mapping.ambiguous) {
    quality.push({
      level: 'warn', code: 'unmapped_production_lines',
      text: `توجد ${calculation.unmappedLines} سطور أو ${calculation.unmappedDocuments} مستندات إنتاج غير مصنفة في القالب.`
    });
  }
  if (calculation.conditions.some((row) => !baselines.get(row.condition))) {
    quality.push({ level: 'warn', code: 'baseline_insufficient', text: 'لا يوجد خط أساس كافٍ؛ قارن بالهدف فقط عند توفره.' });
  }

  const mappingSnapshot = JSON.stringify(profile.items.map((item) => ({
    role: item.role, item_id: item.item_id, source_kind: item.source_kind, baseUnit: item.baseUnit || ''
  })));
  db.prepare(
    `INSERT INTO smart_periods(profile_id,date_from,date_to,is_closed,mapping_json) VALUES(?,?,?,?,?)
     ON CONFLICT(profile_id,date_from,date_to) DO UPDATE SET
       is_closed=excluded.is_closed,mapping_json=excluded.mapping_json,updated_at=datetime('now','localtime')`
  ).run(profile.id, dateFrom, dateTo, closed ? 1 : 0, mappingSnapshot);

  const row = calculation.combined;
  return {
    page: 'production',
    title: 'مطابقة الإنتاج والتكاليف',
    subtitle: `${profile.name} · ${dateFrom} — ${dateTo}`,
    generatedAt: new Date().toISOString(),
    filters: { profileId: profile.id, dateFrom, dateTo, warehouseIds, closed, allowCurrentPriceFallback: allowFallback, defectAllocation: payload.defectAllocation || null },
    summary: productionSummary(row, closed),
    rows,
    totals: {
      issued: row.issued,
      good: row.good,
      defectPre: row.defectPre,
      defectPost: row.defectPost,
      rawReturn: row.rawReturn,
      accounted: row.accounted,
      difference: row.difference,
      yieldRate: row.yieldRate,
      defectRate: row.defectRate,
      rawCost: row.rawCost,
      productionValue: row.productionValue,
      margin: row.margin,
      estimated: row.estimated,
      unitsCompatible: calculation.units.compatible,
      mappingsComplete: calculation.mappingComplete,
      closed
    },
    charts: productionCharts(calculation),
    quality,
    provenance: {
      rules: [
        'الخام الجديد والمحرز يدخلان في الكمية المصروفة.',
        'السليم والتالف قبل وبعد الإنتاج والخام المرتجع يدخلون في الكمية المفسّرة.',
        'الأمبول يساوي العلبة 1:1 فقط؛ لا تُجمع وحدات مختلفة.',
        'تُستبعد دفعات العملاء والحركات المملوكة للعملاء.',
        'الفترة المفتوحة تعني خاماً تحت التشغيل وليس عجزاً.',
        'الأسعار صالحة عند تاريخ النهاية، وأي سعر حالي بديل موسوم تقديرياً.'
      ],
      source: 'documents/doc_lines/stock_moves + smart_profiles/smart_prices/smart_targets/smart_periods'
    }
  };
}

module.exports = {
  initSmart,
  smartReferences,
  listSmartProfiles,
  saveSmartProfile,
  listSmartPrices,
  saveSmartPrice,
  listSmartTargets,
  saveSmartTarget,
  runSmartReport
};
