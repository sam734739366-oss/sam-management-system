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
  allocation_json TEXT,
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
const ROLE_SOURCES = {
  raw_new: new Set(['prod_issue']),
  raw_reworked: new Set(['prod_issue']),
  raw_return: new Set(['prod_issue', 'prod_receipt']),
  good: new Set(['prod_receipt']),
  defect_pre: new Set(['prod_receipt']),
  defect_post: new Set(['prod_receipt']),
  ready_made: new Set(['sale', 'sale_return']),
  excluded: SOURCE_KINDS
};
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
  ensureSmartColumn(dbHandle, 'smart_periods', 'allocation_json', 'TEXT');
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
  const rolesByItemSource = new Map();
  const normalized = [];
  for (const mapping of items) {
    const role = text(mapping && mapping.role);
    const sourceKind = text(mapping && mapping.source_kind);
    if (!PROFILE_ROLES.has(role)) throw new Error('دور الصنف في القالب غير صالح');
    if (!SOURCE_KINDS.has(sourceKind)) throw new Error('نوع مستند الربط غير صالح');
    if (!ROLE_SOURCES[role].has(sourceKind)) throw new Error('نوع مستند الربط غير متوافق مع دور الصنف');
    const itemId = positiveId(mapping && mapping.item_id, 'الصنف');
    const item = db.prepare('SELECT id FROM items WHERE id=?').get(itemId);
    if (!item) throw new Error('الصنف المرتبط بالقالب غير موجود');

    const itemRoles = rolesByItem.get(itemId) || new Set();
    if ([...itemRoles].some((previousRole) => rolesConflict(previousRole, role))) {
      throw new Error('لا يمكن ربط الصنف نفسه بأدوار متناقضة داخل القالب');
    }
    itemRoles.add(role);
    rolesByItem.set(itemId, itemRoles);

    const sourceKey = JSON.stringify([itemId, sourceKind]);
    const sourceRoles = rolesByItemSource.get(sourceKey) || new Set();
    if (sourceRoles.size && !sourceRoles.has(role)) {
      throw new Error('لا يمكن ربط الصنف نفسه ونوع المستند نفسه بأدوار مختلفة داخل القالب.');
    }
    sourceRoles.add(role);
    rolesByItemSource.set(sourceKey, sourceRoles);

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
    items: db.prepare(
      'SELECT id,code,name,base_unit,pieces_per_carton,pieces_per_bag,unit_label,unit_pieces,category,is_active FROM items ORDER BY code'
    ).all(),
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
  const dateFrom = calendarDate(input.dateFrom, 'تاريخ بداية التقرير');
  const dateTo = calendarDate(input.dateTo, 'تاريخ نهاية التقرير');
  if (dateFrom && dateTo && dateFrom > dateTo) throw new Error('تاريخ بداية التقرير لا يمكن أن يسبق تاريخ نهايته');
  return { dateFrom, dateTo };
}

function periodSubtitle(dateFrom, dateTo) {
  if (!dateFrom && !dateTo) return 'كل الفترات';
  if (!dateFrom) return `حتى ${dateTo}`;
  if (!dateTo) return `من ${dateFrom}`;
  return `${dateFrom} — ${dateTo}`;
}

function reportCurrency(value) {
  return optionalText(value) || 'ريال يمني';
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

function otherProfileProductionKeys(profileId) {
  const rows = db.prepare(
    `SELECT DISTINCT m.item_id,m.source_kind
       FROM smart_profile_items m
       JOIN smart_profiles p ON p.id=m.profile_id
      WHERE p.active=1 AND p.id<>? AND m.active=1
        AND m.role IN ('raw_new','raw_reworked','raw_return','good','defect_pre','defect_post','ready_made','excluded')`
  ).all(profileId);
  return new Set(rows.map((row) => `${row.item_id}|${row.source_kind}`));
}

function productionLines(profile, dateFrom, dateTo, warehouseIds) {
  const where = [
    "d.kind IN ('prod_issue','prod_receipt')",
    'd.batch_id IS NULL',
    `NOT EXISTS (
      SELECT 1 FROM stock_moves m
      WHERE m.doc_id=d.id AND m.doc_type=d.kind AND m.is_customer=1
    )`
  ];
  const params = [];
  if (dateFrom) {
    where.push('d.doc_date>=?');
    params.push(dateFrom);
  }
  if (dateTo) {
    where.push('d.doc_date<=?');
    params.push(dateTo);
  }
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
  const atDate = dateTo || localToday();
  const valid = db.prepare(
    `SELECT amount FROM smart_prices
     WHERE profile_id=? AND role=? AND valid_from<=? AND (valid_to IS NULL OR valid_to>=?)
     ORDER BY valid_from DESC,id DESC LIMIT 1`
  ).get(profileId, role, atDate, atDate);
  if (valid) return { amount: Number(valid.amount), estimated: !dateTo };
  if (!allowFallback) return null;
  const today = localToday();
  const current = db.prepare(
    `SELECT amount FROM smart_prices
     WHERE profile_id=? AND role=? AND valid_from<=? AND (valid_to IS NULL OR valid_to>=?)
     ORDER BY valid_from DESC,id DESC LIMIT 1`
  ).get(profileId, role, today, today);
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
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('بيانات توزيع التالف غير صالحة.');
  const keys = ['preNew', 'preReworked', 'postNew', 'postReworked'];
  const filled = (key) => value[key] != null && String(value[key]).trim() !== '';
  if (!keys.some(filled)) return null;
  if (!keys.every(filled)) throw new Error('أدخل كميات توزيع التالف الأربع كاملة.');
  const numbers = {};
  for (const key of keys) {
    const number = Number(value[key]);
    if (!Number.isFinite(number) || number < 0) throw new Error('كميات توزيع التالف يجب أن تكون أرقاماً غير سالبة.');
    numbers[key] = number;
  }
  if (numbers.preNew + numbers.preReworked !== quantities.defectPre) {
    throw new Error(`مجموع تالف قبل الإنتاج يجب أن يساوي ${quantities.defectPre}.`);
  }
  if (numbers.postNew + numbers.postReworked !== quantities.defectPost) {
    throw new Error(`مجموع تالف بعد الإنتاج يجب أن يساوي ${quantities.defectPost}.`);
  }
  return numbers;
}

function calculateProduction(profile, dateFrom, dateTo, warehouseIds, closed, allowFallback, includeCosts = true, defectAllocation = null) {
  const mapping = productionMappingTable(profile);
  const otherProfileKeys = otherProfileProductionKeys(profile.id);
  const lines = productionLines(profile, dateFrom, dateTo, warehouseIds);
  const quantities = { issuedNew: 0, issuedReworked: 0, good: 0, defectPre: 0, defectPost: 0, rawReturn: 0 };
  const documents = new Map();
  let unmappedLines = 0;
  let unmappedDocuments = 0;
  for (const line of lines) {
    const key = `${line.item_id}|${line.kind}`;
    const matched = mapping.resolved.get(key);
    const intentionallyIgnored = !matched && mapping.ignoredItems.has(line.item_id);
    const belongsToOtherProfile = !matched && !intentionallyIgnored && otherProfileKeys.has(key);
    const doc = documents.get(line.id) || { lines: 0, matched: 0, unmapped: 0 };
    doc.lines += 1;
    documents.set(line.id, doc);
    if (matched) doc.matched += 1;
    else if (!intentionallyIgnored && !belongsToOtherProfile) doc.unmapped += 1;
    if (!matched || intentionallyIgnored || belongsToOtherProfile) continue;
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
  const mappingComplete = mapping.complete && unmappedLines === 0 && unmappedDocuments === 0;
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
  const allocationSnapshot = allocation || (issuedConditions.length === 1 ? {
    preNew: issuedConditions[0] === 'new' ? quantities.defectPre : 0,
    preReworked: issuedConditions[0] === 'reworked' ? quantities.defectPre : 0,
    postNew: issuedConditions[0] === 'new' ? quantities.defectPost : 0,
    postReworked: issuedConditions[0] === 'reworked' ? quantities.defectPost : 0
  } : null);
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
    allocation: allocationSnapshot,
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
    if (!sample.allocation) return false;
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

function historicalProductionSamples(profile, dateFrom, dateTo, warehouseIds) {
  const where = [
    'profile_id=?', 'is_closed=1', "mapping_json IS NOT NULL AND TRIM(mapping_json)<>''"
  ];
  const params = [profile.id];
  if (dateFrom) {
    where.push('date_to<?');
    params.push(dateFrom);
  }
  if (dateTo) {
    where.push('date_to<=?');
    params.push(dateTo);
  }
  const periods = db.prepare(
    `SELECT date_from,date_to,mapping_json,allocation_json FROM smart_periods
     WHERE ${where.join(' AND ')}
     ORDER BY date_to,date_from,id`
  ).all(...params);
  const samples = [];
  for (const period of periods) {
    let snapshot = null;
    let allocation = null;
    try { snapshot = JSON.parse(period.mapping_json); } catch (e) { snapshot = null; }
    try { allocation = period.allocation_json ? JSON.parse(period.allocation_json) : null; } catch (e) { allocation = null; }
    if (!Array.isArray(snapshot) || !snapshot.length) continue;
    const snapshotProfile = { ...profile, items: snapshot };
    let calculation;
    try {
      calculation = calculateProduction(
        snapshotProfile, period.date_from, period.date_to, warehouseIds, true, false, false, allocation
      );
    } catch (error) {
      if (/توزيع التالف/.test(String(error && error.message || error))) continue;
      throw error;
    }
    if (!calculation.mappingComplete || !calculation.units.compatible || calculation.combined.defectRate === null) continue;
    samples.push({
      combined: calculation.combined, conditions: calculation.conditions,
      allocation: period.allocation_json ? allocation : null
    });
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

function productionSummary(row, closed, currency) {
  const rateTone = row.defectRate == null ? 'warn' : row.defectRate === 0 ? 'ok' : 'warn';
  const differenceTone = row.difference == null ? 'warn' : row.difference === 0 ? 'ok' : closed ? 'bad' : 'warn';
  return [
    { key: 'issued', label: 'الخام المصروف', value: row.issued, unit: row.unit, tone: 'info' },
    { key: 'accounted', label: 'الكمية المفسّرة', value: row.accounted, unit: row.unit, tone: row.accounted == null ? 'warn' : 'info' },
    { key: 'difference', label: closed ? 'الفرق غير المفسّر' : 'الخام قيد التشغيل', value: row.difference, unit: row.unit, tone: differenceTone },
    { key: 'good', label: 'الإنتاج السليم', value: row.good, unit: row.unit, tone: 'ok' },
    { key: 'defect_rate', label: 'نسبة التالف', value: row.defectRate, unit: 'نسبة', tone: rateTone },
    { key: 'raw_cost', label: 'تكلفة الخام', value: row.rawCost, unit: currency, tone: row.rawCost == null ? 'warn' : 'info' },
    { key: 'production_value', label: 'قيمة الإنتاج', value: row.productionValue, unit: currency, tone: row.productionValue == null ? 'warn' : 'info' },
    { key: 'margin', label: 'هامش الإنتاج التقديري', value: row.margin, unit: currency, tone: row.margin == null ? 'warn' : row.margin < 0 ? 'bad' : 'ok' }
  ];
}

function productionCharts(calculation, conditionRows, compareHistory, compareTargets) {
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
  const conditions = conditionRows.filter((entry) => entry.defectRate != null
    || (compareTargets && entry.target != null)
    || (compareHistory && (entry.baselineMedian != null || entry.baselineP75 != null)));
  const series = [{
    key: 'defect_rate', label: 'نسبة التالف', color: PRODUCTION_COLORS.defectPre,
    values: conditions.map((entry) => entry.defectRate)
  }];
  if (compareTargets && conditions.some((entry) => entry.target != null)) series.push({
    key: 'target', label: 'الهدف اليدوي', color: '#1d4ed8', values: conditions.map((entry) => entry.target)
  });
  if (compareHistory && conditions.some((entry) => entry.baselineMedian != null || entry.baselineP75 != null)) {
    series.push({
      key: 'baseline_median', label: 'الوسيط التاريخي', color: '#0891b2',
      values: conditions.map((entry) => entry.baselineMedian)
    });
    series.push({
      key: 'baseline_p75', label: 'P75 التاريخي', color: '#7c3aed',
      values: conditions.map((entry) => entry.baselineP75)
    });
  }
  return [
    { type: 'stack', key: 'production_reconciliation', title: 'مطابقة الخام والمخرجات', total, segments },
    {
      type: 'bars', key: 'defects_by_condition', title: 'مقارنة التالف: جديد ومحرز',
      labels: conditions.map((entry) => entry.condition === 'combined' ? 'الإجمالي' : entry.condition === 'new' ? 'خام جديد' : 'خام محرز'),
      series
    }
  ];
}

const SALES_PAGES = new Set(['customers', 'items', 'baskets', 'ranking', 'ready']);
const PLAN_HORIZONS = new Set([30, 90, 365]);
const PLAN_SCENARIOS = [
  { key: 'conservative', label: 'محافظ', factor: 0.9, field: 'conservative' },
  { key: 'base', label: 'أساسي', factor: 1, field: 'forecast' },
  { key: 'optimistic', label: 'متفائل', factor: 1.1, field: 'optimistic' }
];
const UNDEFINED_UNIT = 'وحدة غير محددة';

function salesIdList(value, label) {
  if (value == null || value === '') return [];
  if (!Array.isArray(value)) throw new Error(`${label} يجب أن تكون قائمة`);
  const ids = value.map((id) => positiveId(id, label));
  return [...new Set(ids)];
}

function salesFilters(payload) {
  const { dateFrom, dateTo } = productionDates(payload);
  return {
    dateFrom,
    dateTo,
    currency: reportCurrency(payload.currency),
    warehouseIds: productionWarehouses(payload.warehouseIds),
    partyIds: salesIdList(payload.partyIds, 'معرّفات العملاء'),
    itemIds: salesIdList(payload.itemIds, 'معرّفات الأصناف'),
    category: optionalText(payload.category)
  };
}

/* Invoice values are formatted text, not SQLite numbers. Arabic digits and
   separators are accepted; malformed or absent text remains null. */
function parseFormattedAmount(value) {
  let normalized = text(value)
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/٬/g, '')
    .replace(/٫/g, '.')
    .replace(/[,\u066c_\s\u2009\u202f]/g, '')
    .replace(/ريال|ر\.ي\.?|YER|﷼/gi, '');
  if (!normalized) return null;
  let negative = false;
  if (normalized.startsWith('(') && normalized.endsWith(')')) {
    negative = true;
    normalized = normalized.slice(1, -1);
  }
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const amount = Number(normalized);
  if (!Number.isFinite(amount)) return null;
  return negative ? -amount : amount;
}

function salesDocumentLines(filters) {
  const where = [
    "d.kind IN ('sale','sale_return')",
    'd.party_id IS NOT NULL',
    'd.batch_id IS NULL',
    `NOT EXISTS (
      SELECT 1 FROM stock_moves m
      WHERE m.doc_id=d.id AND m.doc_type=d.kind AND m.is_customer=1
    )`
  ];
  const params = [];
  if (filters.dateFrom) {
    where.push('d.doc_date>=?');
    params.push(filters.dateFrom);
  }
  if (filters.dateTo) {
    where.push('d.doc_date<=?');
    params.push(filters.dateTo);
  }
  if (filters.warehouseIds.length) {
    where.push(`l.warehouse_id IN (${filters.warehouseIds.map(() => '?').join(',')})`);
    params.push(...filters.warehouseIds);
  }
  if (filters.partyIds.length) {
    where.push(`d.party_id IN (${filters.partyIds.map(() => '?').join(',')})`);
    params.push(...filters.partyIds);
  }
  if (filters.itemIds.length) {
    where.push(`l.item_id IN (${filters.itemIds.map(() => '?').join(',')})`);
    params.push(...filters.itemIds);
  }
  if (filters.category) {
    where.push('i.category=?');
    params.push(filters.category);
  }
  return db.prepare(
    `SELECT d.id,d.kind,d.doc_date,d.doc_no,d.external_no,d.party_id,d.invoice_value,d.blowing_fee,d.batch_id,
       l.id AS line_id,l.item_id,l.warehouse_id,l.pieces,
       p.name AS party_name,p.type AS party_type,p.is_active AS party_active,
       i.name AS item_name,i.base_unit,i.category,i.is_active AS item_active
     FROM documents d
     JOIN doc_lines l ON l.document_id=d.id
     JOIN items i ON i.id=l.item_id
     JOIN parties p ON p.id=d.party_id
     WHERE ${where.join(' AND ')}
     ORDER BY d.doc_date,d.id,l.id`
  ).all(...params);
}

function emptySalesCustomer(line) {
  return {
    partyId: line.party_id,
    partyName: line.party_name || '—',
    partyType: line.party_type,
    invoices: 0,
    saleDocuments: 0,
    knownNetValue: 0,
    missingValueDocs: 0,
    mixedValueDocs: 0,
    valueIncomplete: false,
    lastPurchase: null,
    basket: new Map()
  };
}

function emptySalesProduct(line) {
  return {
    itemId: line.item_id,
    itemName: line.item_name || '—',
    unit: text(line.base_unit) || UNDEFINED_UNIT,
    grossQty: 0,
    returnQty: 0,
    netQty: 0,
    invoices: new Set(),
    firstPurchase: null,
    lastPurchase: null
  };
}

function aggregateSales(filters) {
  const lines = salesDocumentLines(filters);
  const documents = new Map();
  for (const line of lines) {
    const document = documents.get(line.id) || { ...line, lines: [] };
    document.lines.push(line);
    documents.set(line.id, document);
  }

  const customers = new Map();
  const products = new Map();
  const dailyByProduct = new Map();
  let invalidQuantityLines = 0;
  for (const document of documents.values()) {
    /* A document can have many lines and warehouses. Its header value is
       parsed exactly once and then signed by the document kind. */
    const amount = parseFormattedAmount(document.invoice_value);
    const blowingText = text(document.blowing_fee);
    const blowingAmount = blowingText ? parseFormattedAmount(blowingText) : 0;
    const possiblyMixed = blowingText !== '' && (blowingAmount === null || blowingAmount !== 0);
    const missingValue = amount === null;
    const valueUsable = !missingValue && !possiblyMixed;
    document.amount = amount;
    document.valueUsable = valueUsable;
    const sign = document.kind === 'sale' ? 1 : -1;

    let customer = customers.get(document.party_id);
    if (!customer) {
      customer = emptySalesCustomer(document);
      customers.set(document.party_id, customer);
    }
    customer.invoices += 1;
    if (document.kind === 'sale') {
      customer.saleDocuments += 1;
      if (!customer.lastPurchase || document.doc_date > customer.lastPurchase) customer.lastPurchase = document.doc_date;
    }
    if (missingValue) customer.missingValueDocs += 1;
    if (possiblyMixed) customer.mixedValueDocs += 1;
    if (!valueUsable) customer.valueIncomplete = true;
    else customer.knownNetValue += sign * amount;

    for (const line of document.lines) {
      const pieces = Number(line.pieces);
      if (!Number.isFinite(pieces)) {
        invalidQuantityLines += 1;
        continue;
      }
      const unit = text(line.base_unit) || UNDEFINED_UNIT;
      const productKey = JSON.stringify([line.item_id, unit]);
      let product = products.get(productKey);
      if (!product) {
        product = emptySalesProduct(line);
        products.set(productKey, product);
      }
      if (document.kind === 'sale') {
        product.grossQty += pieces;
        if (!product.firstPurchase || document.doc_date < product.firstPurchase) product.firstPurchase = document.doc_date;
        if (!product.lastPurchase || document.doc_date > product.lastPurchase) product.lastPurchase = document.doc_date;
      } else product.returnQty += pieces;
      product.netQty = product.grossQty - product.returnQty;
      product.invoices.add(document.id);

      let daily = dailyByProduct.get(productKey);
      if (!daily) {
        daily = new Map();
        dailyByProduct.set(productKey, daily);
      }
      daily.set(document.doc_date, (daily.get(document.doc_date) || 0) + sign * pieces);

      let basketLine = customer.basket.get(line.item_id);
      if (!basketLine) {
        basketLine = { itemId: line.item_id, itemName: line.item_name || '—', unit, netQty: 0 };
        customer.basket.set(line.item_id, basketLine);
      }
      basketLine.netQty += sign * pieces;
    }
  }
  return { documents, customers, products, dailyByProduct, invalidQuantityLines };
}

function customerOutput(customer, totalNetValue, revenueIncomplete) {
  const basket = [...customer.basket.values()].sort((left, right) =>
    left.unit.localeCompare(right.unit, 'ar') || right.netQty - left.netQty
    || left.itemName.localeCompare(right.itemName, 'ar') || left.itemId - right.itemId);
  const units = [...new Set(basket.map((row) => row.unit))];
  const topItemName = units.length === 1 ? basket[0]?.itemName || null : null;
  const netValue = customer.valueIncomplete ? null : customer.knownNetValue;
  const share = revenueIncomplete || netValue === null || totalNetValue === 0
    ? null : netValue / totalNetValue;
  return {
    partyId: customer.partyId,
    partyName: customer.partyName,
    invoices: customer.invoices,
    distinctItems: basket.length,
    netValue,
    missingValueDocs: customer.missingValueDocs,
    share,
    lastPurchase: customer.lastPurchase,
    topItemName,
    basket
  };
}

function sortedCustomerOutputs(aggregation) {
  const revenueIncomplete = [...aggregation.customers.values()].some((customer) => customer.valueIncomplete);
  const totalNetValue = revenueIncomplete
    ? null : [...aggregation.customers.values()].reduce((sum, customer) => sum + customer.knownNetValue, 0);
  const rows = [...aggregation.customers.values()].map((customer) => ({
    customer,
    row: customerOutput(customer, totalNetValue, revenueIncomplete)
  }));
  rows.sort((left, right) => {
    const leftIncomplete = left.row.netValue === null;
    const rightIncomplete = right.row.netValue === null;
    if (leftIncomplete !== rightIncomplete) return leftIncomplete ? 1 : -1;
    if (!leftIncomplete && left.row.netValue !== right.row.netValue) return right.row.netValue - left.row.netValue;
    if (left.customer.missingValueDocs !== right.customer.missingValueDocs) {
      return right.customer.missingValueDocs - left.customer.missingValueDocs;
    }
    return (right.row.lastPurchase || '').localeCompare(left.row.lastPurchase || '')
      || left.row.partyName.localeCompare(right.row.partyName, 'ar') || left.row.partyId - right.row.partyId;
  });
  return { rows: rows.map((entry) => entry.row), totalNetValue, revenueIncomplete };
}

function salesValueChart(documents) {
  const byDate = new Map();
  for (const document of documents.values()) {
    const day = byDate.get(document.doc_date) || { sale: 0, saleReturn: 0, saleIncomplete: false, returnIncomplete: false };
    const key = document.kind === 'sale' ? 'sale' : 'saleReturn';
    const incompleteKey = document.kind === 'sale' ? 'saleIncomplete' : 'returnIncomplete';
    if (!document.valueUsable) day[incompleteKey] = true;
    else day[key] += document.amount;
    byDate.set(document.doc_date, day);
  }
  const labels = [...byDate.keys()].filter((date) => {
    const day = byDate.get(date);
    return !day.saleIncomplete && !day.returnIncomplete;
  }).sort();
  const series = [
    { key: 'sale', label: 'المبيعات', color: '#1d4ed8', values: labels.map((date) => byDate.get(date).sale) },
    { key: 'sale_return', label: 'مرتجعات المبيعات', color: '#d97706', values: labels.map((date) => byDate.get(date).saleReturn) }
  ].filter((entry) => entry.values.length);
  return { type: 'line', key: 'sales_over_time', title: 'صافي المبيعات والمرتجعات عبر الزمن', labels, series };
}

function customerShareChart(customers) {
  const valued = customers.filter((row) => typeof row.share === 'number' && Number.isFinite(row.share) && row.share > 0)
    .sort((left, right) => right.share - left.share || left.partyId - right.partyId);
  const segments = valued.slice(0, 10).map((row) => ({
    key: String(row.partyId), label: row.partyName, value: row.share, color: '#1d4ed8'
  }));
  if (valued.length > 10) {
    segments.push({
      key: 'other_customers', label: 'عملاء آخرون',
      value: valued.slice(10).reduce((sum, row) => sum + row.share, 0),
      color: '#94a3b8'
    });
  }
  return { type: 'donut', key: 'customer_share', title: 'حصة العملاء من صافي المبيعات', segments };
}

function salesQuality(aggregation) {
  const missing = [...aggregation.customers.values()].reduce((sum, row) => sum + row.missingValueDocs, 0);
  const mixed = [...aggregation.customers.values()].reduce((sum, row) => sum + row.mixedValueDocs, 0);
  const quality = [
    { level: 'ok', code: 'customer_material_excluded', text: 'استُبعدت مستندات دفعات العملاء والحركات المملوكة للعملاء من المبيعات.' },
    { level: 'ok', code: 'sales_scope', text: 'المبيعات فقط ناقص مرتجعات المبيعات؛ لا تشمل السحب أو النقل أو التسويات.' },
    { level: 'ok', code: 'units_separated', text: 'ترتيب المنتجات والكميات داخل الوحدة نفسها فقط؛ لا تُجمع وحدات مختلفة.' }
  ];
  quality.push(missing
    ? { level: 'warn', code: 'invoice_values_missing', text: `توجد ${missing} مستندات بقيمة فاتورة ناقصة أو غير صالحة؛ الإيراد والحصص غير متاحة.` }
    : { level: 'ok', code: 'invoice_values_complete', text: 'قيم الفواتير المطلوبة مكتملة.' });
  if (mixed) quality.push({
    level: 'warn', code: 'invoice_values_mixed',
    text: `توجد ${mixed} مستندات أجور نفخ قد تحتوي قيمة منتجات وأجراً معاً؛ حُفظت الكميات وأصبحت قيمة الإيراد غير متاحة.`
  });
  if (aggregation.invalidQuantityLines) quality.push({
    level: 'warn', code: 'sales_quantities_invalid',
    text: `توجد ${aggregation.invalidQuantityLines} سطور بكميات غير صالحة؛ لم تدخل في الكميات.`
  });
  return quality;
}

const SALES_PROVENANCE = {
  rules: [
    'المبيعات فقط ناقص مرتجعات المبيعات، ولا تشمل السحب أو النقل أو التسويات.',
    'تُستبعد دفعات العملاء والحركات المملوكة للعملاء.',
    'قيمة الفاتورة النصية تُحلّل مرة واحدة لكل مستند.',
    'القيمة الناقصة أو القيمة المختلطة بأجر نفخ تجعل الإيراد والحصة غير متاحين، لا صفراً.',
    'تُرتّب المنتجات بالكمية الصافية داخل الوحدة نفسها فقط.',
    'المنتج الجاهز يحدد بربط ready_made النشط ولا يدخل الإنتاج.'
  ],
  source: 'documents/doc_lines/stock_moves/items/parties + smart_profiles/smart_profile_items/smart_prices'
};

function customerConcentration(rows) {
  const valued = rows.filter((row) => typeof row.netValue === 'number' && Number.isFinite(row.netValue))
    .sort((left, right) => right.netValue - left.netValue || left.partyId - right.partyId);
  const total = valued.reduce((sum, row) => sum + row.netValue, 0);
  if (total <= 0) return { top5: null, top10: null };
  const share = (count) => valued.slice(0, count).reduce((sum, row) => sum + row.netValue, 0) / total;
  return { top5: share(5), top10: share(10) };
}

function runCustomersReport(payload) {
  const filters = salesFilters(payload);
  const aggregation = aggregateSales(filters);
  const customerData = sortedCustomerOutputs(aggregation);
  const rows = customerData.rows;
  const missingValueDocs = rows.reduce((sum, row) => sum + row.missingValueDocs, 0);
  const possiblyMixedValueDocs = [...aggregation.customers.values()].reduce((sum, row) => sum + row.mixedValueDocs, 0);
  const incompleteCustomers = rows.filter((row) => row.netValue === null).length;
  const concentration = customerConcentration(rows);
  const activeCustomers = [...aggregation.customers.values()].filter((row) => row.saleDocuments > 0).length;
  const buyerRows = rows.filter((row) => aggregation.customers.get(row.partyId).saleDocuments > 0);
  const multiItemCustomers = buyerRows.filter((row) => row.distinctItems > 1).length;
  const invoices = rows.reduce((sum, row) => sum + row.invoices, 0);
  return {
    page: 'customers',
    title: 'العملاء والمبيعات',
    subtitle: periodSubtitle(filters.dateFrom, filters.dateTo),
    generatedAt: new Date().toISOString(),
    filters,
    summary: [
      { key: 'net_value', label: 'صافي قيمة المبيعات', value: customerData.totalNetValue, unit: filters.currency, tone: customerData.totalNetValue === null ? 'warn' : 'info' },
      { key: 'active_customers', label: 'العملاء المشترون', value: activeCustomers, unit: 'عميل', tone: 'info' },
      { key: 'invoices', label: 'الفواتير والمرتجعات', value: invoices, unit: 'مستند', tone: 'info' },
      { key: 'multi_item_rate', label: 'نسبة العملاء متعددي الأصناف', value: buyerRows.length ? multiItemCustomers / buyerRows.length : null, unit: 'نسبة', tone: 'info' },
      { key: 'top5_concentration', label: 'تركّز أكبر ٥ عملاء', value: concentration.top5, unit: 'نسبة', tone: 'info' },
      { key: 'top10_concentration', label: 'تركّز أكبر ١٠ عملاء', value: concentration.top10, unit: 'نسبة', tone: 'info' }
    ],
    rows,
    totals: {
      invoices,
      customers: rows.length,
      activeCustomers,
      netValue: customerData.totalNetValue,
      missingValueDocs,
      possiblyMixedValueDocs,
      incompleteCustomers,
      multiItemCustomers,
      concentration
    },
    charts: [salesValueChart(aggregation.documents), customerShareChart(rows)],
    quality: salesQuality(aggregation),
    provenance: SALES_PROVENANCE
  };
}

function customerRankingRow(section, rank, row) {
  return {
    section, rank, entityType: 'customer', id: row.partyId, name: row.partyName, unit: null,
    netQty: null, netValue: row.netValue, invoices: row.invoices, distinctItems: row.distinctItems,
    share: row.share, lastPurchase: row.lastPurchase, basket: row.basket
  };
}

function productRankingRow(section, rank, product, unitNetQty) {
  return {
    section, rank, entityType: 'item', id: product.itemId, name: product.itemName, unit: product.unit,
    netQty: product.netQty, netValue: null, invoices: product.invoices.size, distinctItems: 1,
    share: unitNetQty === 0 ? null : product.netQty / unitNetQty,
    lastPurchase: product.lastPurchase, basket: []
  };
}

function rankedProducts(aggregation) {
  const groups = new Map();
  for (const product of aggregation.products.values()) {
    if (product.grossQty <= 0) continue;
    const entries = groups.get(product.unit) || [];
    entries.push(product);
    groups.set(product.unit, entries);
  }
  return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right, 'ar')).map(([unit, products]) => {
    const totalNetQty = products.reduce((sum, product) => sum + product.netQty, 0);
    const byTop = [...products].sort((left, right) => right.netQty - left.netQty
      || left.itemName.localeCompare(right.itemName, 'ar') || left.itemId - right.itemId);
    const byBottom = [...products].sort((left, right) => left.netQty - right.netQty
      || left.itemName.localeCompare(right.itemName, 'ar') || left.itemId - right.itemId);
    return {
      unit,
      top: byTop.map((product, index) => productRankingRow('top_products', index + 1, product, totalNetQty)),
      bottom: byBottom.map((product, index) => productRankingRow('bottom_products', index + 1, product, totalNetQty))
    };
  });
}

function inactiveRankingRows(filters, buyerIds) {
  const parties = db.prepare("SELECT id,name FROM parties WHERE type IN ('customer','both') ORDER BY name,id").all()
    .filter((party) => !filters.partyIds.length || filters.partyIds.includes(party.id));
  if (!parties.length) return [];
  const lastSales = db.prepare(
    `SELECT d.party_id,MAX(d.doc_date) AS last_purchase
     FROM documents d
     WHERE d.kind='sale' AND d.party_id IS NOT NULL AND d.batch_id IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM stock_moves m
         WHERE m.doc_id=d.id AND m.doc_type=d.kind AND m.is_customer=1
       )
       ${filters.dateTo ? 'AND d.doc_date<=?' : ''}
     GROUP BY d.party_id`
  ).all(...(filters.dateTo ? [filters.dateTo] : []));
  const lastByParty = new Map(lastSales.map((row) => [row.party_id, row.last_purchase]));
  return parties.filter((party) => !buyerIds.has(party.id)).map((party) => ({
    section: 'inactive_customers', rank: null, entityType: 'customer', id: party.id, name: party.name, unit: null,
    netQty: null, netValue: null, invoices: 0, distinctItems: 0, share: null,
    lastPurchase: lastByParty.get(party.id) || null, basket: []
  }));
}

function zeroSaleProducts(filters, aggregation) {
  const soldIds = new Set([...aggregation.products.values()]
    .filter((product) => product.grossQty > 0 || product.returnQty > 0).map((product) => product.itemId));
  const where = ['i.is_active=1'];
  const params = [];
  if (filters.itemIds.length) {
    where.push(`i.id IN (${filters.itemIds.map(() => '?').join(',')})`);
    params.push(...filters.itemIds);
  }
  if (filters.category) {
    where.push('i.category=?');
    params.push(filters.category);
  }
  where.push(`NOT EXISTS (
    SELECT 1 FROM smart_profile_items m
    WHERE m.item_id=i.id AND m.active=1
      AND m.role IN ('raw_new','raw_reworked','raw_return','defect_pre','defect_post','excluded')
  )`);
  const items = db.prepare(
    `SELECT i.id,i.name,i.base_unit FROM items i
     WHERE ${where.join(' AND ')} ORDER BY i.name,i.id`
  ).all(...params);
  return items.filter((item) => !soldIds.has(item.id)).map((item) => productRankingRow(
    'zero_sale_products', null,
    {
      itemId: item.id, itemName: item.name || '—', unit: text(item.base_unit) || UNDEFINED_UNIT,
      netQty: 0, invoices: new Set(), lastPurchase: null
    },
    0
  ));
}

function returnOnlyProducts(aggregation) {
  return [...aggregation.products.values()]
    .filter((product) => product.grossQty <= 0 && product.returnQty > 0)
    .sort((left, right) => left.netQty - right.netQty
      || left.itemName.localeCompare(right.itemName, 'ar') || left.itemId - right.itemId)
    .map((product) => productRankingRow('return_only_products', null, product, 0));
}

function runRankingReport(payload) {
  const filters = salesFilters(payload);
  const aggregation = aggregateSales(filters);
  const customerData = sortedCustomerOutputs(aggregation);
  const productsByUnit = rankedProducts(aggregation);
  const completeBuyers = customerData.rows.filter((row) => row.netValue !== null
    && aggregation.customers.get(row.partyId).saleDocuments > 0);
  const incompleteCustomers = customerData.rows.filter((row) => row.netValue === null)
    .map((row) => customerRankingRow('incomplete_customers', null, row));
  const buyerIds = new Set([...aggregation.customers.values()].filter((row) => row.saleDocuments > 0).map((row) => row.partyId));
  const incompleteIds = new Set(incompleteCustomers.map((row) => row.id));
  const inactiveCustomers = inactiveRankingRows(filters, buyerIds)
    .filter((row) => !incompleteIds.has(row.id));
  const topCustomers = completeBuyers.map((row, index) => customerRankingRow('top_customers', index + 1, row));
  const bottomCustomers = [...completeBuyers].reverse().map((row, index) => customerRankingRow('bottom_customers', index + 1, row));
  const topProducts = productsByUnit.flatMap((group) => group.top);
  const bottomProducts = productsByUnit.flatMap((group) => group.bottom);
  const returnOnly = returnOnlyProducts(aggregation);
  const zeroSale = zeroSaleProducts(filters, aggregation);
  const concentration = customerConcentration(completeBuyers);
  const rows = [...topProducts, ...bottomProducts, ...topCustomers, ...bottomCustomers, ...inactiveCustomers, ...incompleteCustomers, ...returnOnly, ...zeroSale];
  const charts = productsByUnit.map((group) => ({
    type: 'bars', key: `top_products_${group.unit}`, title: `الأكثر مبيعاً — ${group.unit}`,
    labels: group.top.map((row) => row.name),
    series: [{ key: 'net_qty', label: 'الكمية الصافية', color: '#059669', values: group.top.map((row) => row.netQty) }]
  }));
  if (topCustomers.length) charts.push({
    type: 'bars', key: 'top_customers_value', title: 'العملاء الأكثر شراءً',
    labels: topCustomers.map((row) => row.name),
    series: [{ key: 'net_value', label: 'صافي قيمة المبيعات', color: '#1d4ed8', values: topCustomers.map((row) => row.netValue) }]
  });
  return {
    page: 'ranking',
    title: 'الأكثر والأقل مبيعاً',
    subtitle: periodSubtitle(filters.dateFrom, filters.dateTo),
    generatedAt: new Date().toISOString(),
    filters,
    summary: [
      { key: 'products', label: 'الأصناف المباعة', value: topProducts.length, unit: 'صنف', tone: 'info' },
      { key: 'buyers', label: 'العملاء المشترون', value: buyerIds.size, unit: 'عميل', tone: 'info' },
      { key: 'inactive', label: 'العملاء غير النشطين', value: inactiveCustomers.length, unit: 'عميل', tone: 'neutral' },
      { key: 'incomplete', label: 'إيرادات العملاء غير المكتملة', value: incompleteCustomers.length, unit: 'عميل', tone: incompleteCustomers.length ? 'warn' : 'ok' },
      { key: 'top5_concentration', label: 'تركّز أكبر ٥ عملاء', value: concentration.top5, unit: 'نسبة', tone: 'info' },
      { key: 'top10_concentration', label: 'تركّز أكبر ١٠ عملاء', value: concentration.top10, unit: 'نسبة', tone: 'info' }
    ],
    rows,
    totals: {
      productsByUnit, topCustomers, bottomCustomers, inactiveCustomers, incompleteCustomers,
      returnOnlyProducts: returnOnly, zeroSaleProducts: zeroSale, concentration
    },
    charts,
    quality: salesQuality(aggregation),
    provenance: SALES_PROVENANCE
  };
}

function activeReadyMappings(filters, profileId) {
  const where = ["m.role='ready_made'", 'm.active=1', 'sp.active=1'];
  const params = [];
  if (profileId) {
    where.push('m.profile_id=?');
    params.push(profileId);
  }
  if (filters.itemIds.length) {
    where.push(`m.item_id IN (${filters.itemIds.map(() => '?').join(',')})`);
    params.push(...filters.itemIds);
  }
  if (filters.category) {
    where.push('i.category=?');
    params.push(filters.category);
  }
  const rows = db.prepare(
    `SELECT m.profile_id,m.item_id,i.name AS item_name,i.base_unit
     FROM smart_profile_items m
     JOIN smart_profiles sp ON sp.id=m.profile_id
     JOIN items i ON i.id=m.item_id
     WHERE ${where.join(' AND ')}
     ORDER BY m.item_id,m.profile_id,m.id`
  ).all(...params);
  const mappings = new Map();
  let ambiguous = 0;
  for (const row of rows) {
    if (mappings.has(row.item_id)) {
      ambiguous += 1;
      continue;
    }
    mappings.set(row.item_id, {
      itemId: row.item_id, itemName: row.item_name || '—', unit: text(row.base_unit) || UNDEFINED_UNIT,
      profileId: row.profile_id
    });
  }
  return { mappings: [...mappings.values()], ambiguous };
}

function runReadyReport(payload) {
  const filters = salesFilters(payload);
  const profileId = optionalId(payload.profileId, 'معرّف القالب');
  const allowFallback = payload.allowCurrentPriceFallback === true;
  const aggregation = aggregateSales(filters);
  const ready = activeReadyMappings(filters, profileId);
  const productByItem = new Map([...aggregation.products.values()].map((product) => [product.itemId, product]));
  const priceCache = new Map();
  const priceFor = (mapping, role) => {
    const key = `${mapping.profileId}|${role}`;
    if (!priceCache.has(key)) priceCache.set(key, productionPrice(mapping.profileId, role, filters.dateTo, allowFallback));
    return priceCache.get(key);
  };
  const rows = ready.mappings.map((mapping) => {
    const product = productByItem.get(mapping.itemId);
    const netQty = product ? product.netQty : 0;
    const cost = priceFor(mapping, 'ready_cost');
    const salePrice = priceFor(mapping, 'ready_sale_price');
    const costValue = cost ? cost.amount : null;
    const salePriceValue = salePrice ? salePrice.amount : null;
    const estimatedRevenue = salePriceValue === null ? null : netQty * salePriceValue;
    const estimatedCost = costValue === null ? null : netQty * costValue;
    return {
      itemId: mapping.itemId,
      itemName: mapping.itemName,
      unit: mapping.unit,
      netQty,
      cost: costValue,
      salePrice: salePriceValue,
      estimatedRevenue,
      estimatedCost,
      estimatedProfit: estimatedRevenue === null || estimatedCost === null ? null : estimatedRevenue - estimatedCost,
      estimated: !!((cost && cost.estimated) || (salePrice && salePrice.estimated))
    };
  }).sort((left, right) => left.unit.localeCompare(right.unit, 'ar') || right.netQty - left.netQty
    || left.itemName.localeCompare(right.itemName, 'ar') || left.itemId - right.itemId);
  const quantitiesByUnit = new Map();
  for (const row of rows) quantitiesByUnit.set(row.unit, (quantitiesByUnit.get(row.unit) || 0) + row.netQty);
  const netQtyByUnit = [...quantitiesByUnit.entries()].sort(([left], [right]) => left.localeCompare(right, 'ar'))
    .map(([unit, netQty]) => ({ unit, netQty }));
  const pricesMissing = rows.some((row) => row.cost === null || row.salePrice === null);
  const pricesComplete = !pricesMissing;
  const sum = (key) => pricesComplete ? rows.reduce((total, row) => total + row[key], 0) : null;
  const quality = [
    { level: 'ok', code: 'ready_separate_from_production', text: 'المنتجات الجاهزة تدخل المبيعات والتكلفة والربح فقط ولا تدخل مطابقة الإنتاج.' },
    ready.mappings.length
      ? { level: 'ok', code: 'ready_mappings_active', text: 'الأصناف الجاهزة مأخوذة من روابط ready_made النشطة فقط.' }
      : { level: 'warn', code: 'ready_mappings_missing', text: 'لا توجد روابط منتجات جاهزة نشطة.' },
    pricesMissing
      ? { level: 'warn', code: 'ready_prices_missing', text: 'أسعار أو تكاليف بعض المنتجات الجاهزة غير متاحة؛ الإيراد والتكلفة والربح غير متاحة.' }
      : { level: 'ok', code: 'ready_prices_complete', text: 'أسعار وتكاليف المنتجات الجاهزة المطلوبة متاحة.' }
  ];
  if (rows.some((row) => row.estimated)) quality.push({
    level: 'warn', code: 'ready_prices_estimated',
    text: filters.dateTo
      ? 'استُخدم سعر حالٍ تقديرياً بموافقة المستخدم لبعض المنتجات الجاهزة.'
      : 'الفترة مفتوحة أو كل الفترات؛ استُخدم سعر تاريخ اليوم تقديرياً لبعض المنتجات الجاهزة.'
  });
  if (ready.ambiguous) quality.push({
    level: 'warn', code: 'ready_mapping_ambiguous',
    text: `يوجد ${ready.ambiguous} روابط جاهزة مكررة بين القوالب؛ استُخدم أول قالب نشط دون جمع الكميات.`
  });
  const quantity = netQtyByUnit.length === 1 ? netQtyByUnit[0].netQty : null;
  const chartRows = rows.filter((row) => [row.estimatedRevenue, row.estimatedCost, row.estimatedProfit]
    .every((value) => typeof value === 'number' && Number.isFinite(value)));
  return {
    page: 'ready',
    title: 'المنتجات الجاهزة',
    subtitle: periodSubtitle(filters.dateFrom, filters.dateTo),
    generatedAt: new Date().toISOString(),
    filters: { ...filters, profileId, allowCurrentPriceFallback: allowFallback },
    summary: [
      { key: 'ready_items', label: 'الأصناف الجاهزة', value: rows.length, unit: 'صنف', tone: 'info' },
      { key: 'net_qty', label: 'صافي الكمية', value: quantity, unit: netQtyByUnit.length === 1 ? netQtyByUnit[0].unit : 'وحدات متعددة', tone: 'info' },
      { key: 'estimated_revenue', label: 'الإيراد التقديري', value: sum('estimatedRevenue'), unit: filters.currency, tone: pricesComplete ? 'info' : 'warn' },
      { key: 'estimated_profit', label: 'الربح التقديري', value: sum('estimatedProfit'), unit: filters.currency, tone: pricesComplete ? 'info' : 'warn' }
    ],
    rows,
    totals: {
      netQtyByUnit,
      estimatedRevenue: sum('estimatedRevenue'),
      estimatedCost: sum('estimatedCost'),
      estimatedProfit: sum('estimatedProfit'),
      estimated: rows.some((row) => row.estimated),
      pricesMissing
    },
    charts: [{
      type: 'bars', key: 'ready_value', title: 'الإيراد والتكلفة والربح التقديري',
      labels: chartRows.map((row) => row.itemName),
      series: [
        { key: 'revenue', label: 'الإيراد', color: '#1d4ed8', values: chartRows.map((row) => row.estimatedRevenue) },
        { key: 'cost', label: 'التكلفة', color: '#d97706', values: chartRows.map((row) => row.estimatedCost) },
        { key: 'profit', label: 'الربح', color: '#059669', values: chartRows.map((row) => row.estimatedProfit) }
      ].filter((series) => series.values.length)
    }],
    quality,
    provenance: {
      rules: [
        'الأصناف الجاهزة من روابط ready_made النشطة في القوالب النشطة.',
        'الكمية صافي المبيعات ناقص المرتجعات، دون خلط وحدات مختلفة.',
        'الإيراد والتكلفة والربح تقديرية من الأسعار المؤرخة، وتصبح null عند نقص سعر أو تكلفة.',
        'المنتجات الجاهزة لا تدخل issued أو accounted أو مردود الإنتاج.'
      ],
      source: 'documents/doc_lines/stock_moves + smart_profiles/smart_profile_items/smart_prices'
    }
  };
}

function planDate(date, offset = 0) {
  const shifted = new Date(`${date}T00:00:00.000Z`);
  shifted.setUTCDate(shifted.getUTCDate() + offset);
  return shifted.toISOString().slice(0, 10);
}

function planDaysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86400000);
}

function planRange(dateTo, endOffset, length) {
  return { start: planDate(dateTo, -endOffset - length + 1), end: planDate(dateTo, -endOffset) };
}

function planSumRange(daily, range) {
  let total = 0;
  for (const date = new Date(`${range.start}T00:00:00.000Z`); date.toISOString().slice(0, 10) <= range.end;
    date.setUTCDate(date.getUTCDate() + 1)) {
    total += daily.get(date.toISOString().slice(0, 10)) || 0;
  }
  return total;
}

function planConfidence(wape) {
  if (wape === null) return 'unmeasured';
  return wape <= 0.20 ? 'high' : wape <= 0.35 ? 'medium' : 'low';
}

function planBacktest(daily, dateTo, horizonDays, historyDays) {
  if (historyDays < horizonDays * 4) {
    return { sufficient: false, wape: null, confidence: 'unmeasured', absErrors: 0, actual: 0 };
  }
  let absErrors = 0;
  let actual = 0;
  for (let index = 0; index < 3; index += 1) {
    const testEndOffset = (2 - index) * horizonDays;
    const training = planRange(dateTo, testEndOffset + horizonDays, horizonDays);
    const test = planRange(dateTo, testEndOffset, horizonDays);
    const predicted = planSumRange(daily, training);
    const observed = planSumRange(daily, test);
    absErrors += Math.abs(predicted - observed);
    actual += observed;
  }
  const wape = actual > 0 ? absErrors / actual : null;
  return { sufficient: true, wape, confidence: planConfidence(wape), absErrors, actual };
}

function planTextCompare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function planQuantityText(value) {
  if (value === null) return '—';
  return String(Number(value.toFixed(2)));
}

function planExpectedRange(row) {
  return `${planQuantityText(row.conservative)} — ${planQuantityText(row.optimistic)} ${row.unit}`;
}

function planAction(type, title, reason, horizonDays, kpi, expectedRange, confidence) {
  return { type, title, reason, horizonDays, kpi, expectedRange, confidence };
}

function planActions(aggregation, rows, dateTo, horizonDays, dataSufficient, confidence) {
  const actions = [];
  const inactivityDays = horizonDays === 30 ? 30 : 90;
  const inactiveCustomers = [...aggregation.customers.values()].filter((customer) =>
    ['customer', 'both'].includes(customer.partyType) && customer.saleDocuments > 0
    && customer.lastPurchase && planDaysBetween(customer.lastPurchase, dateTo) >= inactivityDays)
    .map((customer) => ({ customer, days: planDaysBetween(customer.lastPurchase, dateTo) }))
    .sort((left, right) => right.days - left.days
      || planTextCompare(left.customer.partyName, right.customer.partyName) || left.customer.partyId - right.customer.partyId);
  if (inactiveCustomers.length) {
    const names = inactiveCustomers.slice(0, 3).map((entry) => entry.customer.partyName).join('، ');
    const remainder = inactiveCustomers.length > 3 ? `، وغيرهم ${inactiveCustomers.length - 3}` : '';
    actions.push(planAction(
      'reactivate_customers', 'أعد تنشيط العملاء المتوقفين',
      `${inactiveCustomers.length} عملاء لم يشتروا خلال ${inactivityDays} يوماً حتى ${dateTo}: ${names}${remainder}. راجع التواصل وأسباب التوقف دون تنفيذ تلقائي.`,
      horizonDays, 'inactive_customers', 'غير محدد', confidence
    ));
  }

  if (dataSufficient) {
    const topByUnit = new Map();
    for (const row of rows) {
      if (row.forecast <= 0) continue;
      const current = topByUnit.get(row.unit);
      if (!current || row.forecast > current.forecast
        || (row.forecast === current.forecast && (planTextCompare(row.itemName, current.itemName) < 0
          || (row.itemName === current.itemName && row.itemId < current.itemId)))) {
        topByUnit.set(row.unit, row);
      }
    }
    for (const unit of [...topByUnit.keys()].sort(planTextCompare)) {
      const row = topByUnit.get(unit);
      actions.push(planAction(
        'protect_availability', `راجع توفر ${row.itemName}`,
        `هذا أعلى توقع في وحدة ${unit}: ${planQuantityText(row.forecast)} خلال ${horizonDays} يوماً. راجع المخزون والتوريد يدوياً؛ لا يُنشأ أمر شراء أو إنتاج تلقائي.`,
        horizonDays, 'forecast', planExpectedRange(row), row.confidence
      ));
    }
  }

  const slowItems = [...aggregation.products.values()].filter((product) =>
    product.grossQty > 0 && product.lastPurchase && planDaysBetween(product.lastPurchase, dateTo) >= inactivityDays)
    .map((product) => ({ product, days: planDaysBetween(product.lastPurchase, dateTo) }))
    .sort((left, right) => right.days - left.days || planTextCompare(left.product.unit, right.product.unit)
      || planTextCompare(left.product.itemName, right.product.itemName) || left.product.itemId - right.product.itemId);
  if (slowItems.length) {
    const names = slowItems.slice(0, 3).map((entry) => `${entry.product.itemName} (${entry.product.unit})`).join('، ');
    const remainder = slowItems.length > 3 ? `، وغيرهم ${slowItems.length - 3}` : '';
    actions.push(planAction(
      'review_slow_items', 'راجع الأصناف البطيئة',
      `${slowItems.length} أصناف بيعت سابقاً ولم تباع خلال ${inactivityDays} يوماً حتى ${dateTo}: ${names}${remainder}. راجع الحاجة والتكلفة قبل أي إجراء.`,
      horizonDays, 'days_since_sale', 'غير محدد', confidence
    ));
  }

  const customerData = sortedCustomerOutputs(aggregation);
  const topCustomer = customerData.rows[0];
  if (!customerData.revenueIncomplete && topCustomer && topCustomer.share !== null
    && customerData.totalNetValue > 0 && topCustomer.share >= 0.35) {
    actions.push(planAction(
      'reduce_customer_concentration', `قلل تركّز المبيعات على ${topCustomer.partyName}`,
      `يمثل العميل ${topCustomer.partyName} ${(topCustomer.share * 100).toFixed(1)}% من صافي قيمة المبيعات المتاحة حتى ${dateTo}. وسّع قاعدة العملاء لتقليل الاعتماد على عميل واحد.`,
      horizonDays, 'top_customer_share', 'غير محدد', confidence
    ));
  }
  return actions;
}

function runPlansReport(payload) {
  const rawHorizon = payload.horizonDays;
  const horizonDays = finiteNumber(rawHorizon == null || text(rawHorizon) === '' ? 30 : rawHorizon,
    'أفق التخطيط', 1, null, true);
  if (!PLAN_HORIZONS.has(horizonDays)) throw new Error('أفق التخطيط يجب أن يكون 30 أو 90 أو 365 يوماً');
  const dateTo = calendarDate(payload.dateTo, 'تاريخ نهاية التقرير') || localToday();
  const salesScope = salesFilters({ ...payload, dateFrom: '0001-01-01', dateTo });
  const aggregation = aggregateSales(salesScope);
  const calculations = [...aggregation.products.values()].map((product) => {
    const productKey = JSON.stringify([product.itemId, product.unit]);
    const daily = aggregation.dailyByProduct.get(productKey) || new Map();
    const historyDays = product.firstPurchase ? planDaysBetween(product.firstPurchase, dateTo) + 1 : 0;
    const dataSufficient = historyDays >= horizonDays;
    const recentTotal = dataSufficient ? planSumRange(daily, planRange(dateTo, 0, horizonDays)) : null;
    const meanDaily = recentTotal === null ? null : recentTotal / horizonDays;
    const forecast = meanDaily === null ? null : meanDaily * horizonDays;
    const backtest = planBacktest(daily, dateTo, horizonDays, historyDays);
    const row = {
      horizonDays,
      itemId: product.itemId,
      itemName: product.itemName,
      unit: product.unit,
      historyDays,
      meanDaily,
      forecast,
      conservative: forecast === null ? null : forecast * 0.9,
      optimistic: forecast === null ? null : forecast * 1.1,
      wape: backtest.wape,
      dataSufficient,
      backtestSufficient: backtest.sufficient,
      confidence: backtest.confidence
    };
    return { row, absErrors: backtest.absErrors, actual: backtest.actual };
  }).sort((left, right) => planTextCompare(left.row.unit, right.row.unit)
    || (right.row.forecast ?? -Infinity) - (left.row.forecast ?? -Infinity)
    || planTextCompare(left.row.itemName, right.row.itemName) || left.row.itemId - right.row.itemId);
  const rows = calculations.map((entry) => entry.row);
  const historyDays = rows.reduce((maximum, row) => Math.max(maximum, row.historyDays), 0);
  const dataSufficient = rows.length > 0 && rows.every((row) => row.dataSufficient);
  const backtestSufficient = rows.length > 0 && rows.every((row) => row.backtestSufficient);
  const insufficientHistoryRows = rows.filter((row) => !row.dataSufficient).length;
  const insufficientBacktestRows = rows.filter((row) => !row.backtestSufficient).length;
  const wapeByUnitCalculation = new Map();
  for (const entry of calculations) {
    let total = wapeByUnitCalculation.get(entry.row.unit);
    if (!total) {
      total = { unit: entry.row.unit, absErrors: 0, actual: 0, eligible: false };
      wapeByUnitCalculation.set(entry.row.unit, total);
    }
    total.absErrors += entry.absErrors;
    total.actual += entry.actual;
    total.eligible = total.eligible || entry.row.backtestSufficient;
  }
  const wapeUnmeasurableUnits = [...wapeByUnitCalculation.values()]
    .filter((total) => total.eligible && total.actual <= 0).map((total) => total.unit).sort(planTextCompare);
  const wapeByUnit = [...wapeByUnitCalculation.values()].sort((left, right) => planTextCompare(left.unit, right.unit))
    .map((total) => ({ unit: total.unit, wape: total.eligible && total.actual > 0 ? total.absErrors / total.actual : null }));
  const wape = wapeByUnit.length === 1 ? wapeByUnit[0].wape : null;
  const confidence = planConfidence(wape);

  const unitTotals = new Map();
  for (const row of rows) {
    let total = unitTotals.get(row.unit);
    if (!total) {
      total = { unit: row.unit, forecast: 0, conservative: 0, optimistic: 0 };
      unitTotals.set(row.unit, total);
    }
    if (dataSufficient) {
      total.forecast += row.forecast;
      total.conservative += row.conservative;
      total.optimistic += row.optimistic;
    }
  }
  const forecastByUnit = [...unitTotals.values()].sort((left, right) => planTextCompare(left.unit, right.unit))
    .map((total) => dataSufficient ? total : { ...total, forecast: null, conservative: null, optimistic: null });
  const scenarios = PLAN_SCENARIOS.map((scenario) => ({
    key: scenario.key,
    label: scenario.label,
    factor: scenario.factor,
    byUnit: forecastByUnit.map((total) => ({ unit: total.unit, quantity: total[scenario.field] }))
  }));
  const actions = planActions(aggregation, rows, dateTo, horizonDays, rows.some((row) => row.dataSufficient), confidence);

  const quality = [
    dataSufficient
      ? { level: 'ok', code: 'plan_history_sufficient', text: `التاريخ المتاح ${historyDays} يوماً يكفي لخطة ${horizonDays} يوماً.` }
      : insufficientHistoryRows < rows.length
        ? { level: 'warn', code: 'plan_history_insufficient', text: `بعض الأصناف (${insufficientHistoryRows}) لا يتوفر لها تاريخ كافٍ للخطة ${horizonDays} يوماً؛ كفاية التاريخ محسوبة لكل صنف ووحدة على حدة.` }
        : { level: 'warn', code: 'plan_history_insufficient', text: `لا يوجد تاريخ كافٍ للخطة ${horizonDays} يوماً؛ المتاح ${historyDays} يوماً والتوقع العددي غير متاح.` },
    backtestSufficient
      ? { level: 'ok', code: 'plan_backtest_sufficient', text: `يتوفر تاريخ ${historyDays} يوماً لثلاثة اختبارات غير متداخلة بعد ${horizonDays * 4} يوماً.` }
      : insufficientBacktestRows < rows.length
        ? { level: 'warn', code: 'plan_backtest_insufficient', text: `بعض الأصناف (${insufficientBacktestRows}) لا يتوفر لها ${horizonDays * 4} يوماً لاختبار WAPE؛ لم تُحسب لها WAPE وثقتها غير مقاسة.` }
        : { level: 'warn', code: 'plan_backtest_insufficient', text: `اختبار WAPE يحتاج ${horizonDays * 4} يوماً؛ المتاح ${historyDays} يوماً، لذلك الثقة غير مقاسة.` },
    ...salesQuality(aggregation)
  ];
  if (!rows.length) quality.push({ level: 'warn', code: 'plan_no_sales', text: 'لا توجد مبيعات مملوكة للمصنع ضمن الفلاتر المحددة.' });
  if (wapeByUnit.length > 1) {
    quality.push({ level: 'warn', code: 'plan_wape_mixed_units', text: 'توجد وحدات متعددة؛ لا يُجمع WAPE بين وحدات غير متوافقة، ويُعرض WAPE لكل وحدة على حدة.' });
  }
  if (wapeUnmeasurableUnits.length) {
    quality.push({ level: 'warn', code: 'plan_wape_unmeasurable', text: `مجموع الكميات الفعلية في اختبارات التوقع غير موجب للوحدات: ${wapeUnmeasurableUnits.join('، ')}؛ WAPE غير متاح ولا يُعرض صفراً بديلاً.` });
  }

  const confidenceLabels = { high: 'مرتفع', medium: 'متوسط', low: 'منخفض', unmeasured: 'غير مقاس' };
  const confidenceTones = { high: 'ok', medium: 'warn', low: 'bad', unmeasured: 'warn' };
  const charts = dataSufficient ? [...unitTotals.keys()].sort(planTextCompare).map((unit, index) => {
    const unitRows = rows.filter((row) => row.unit === unit);
    return {
      type: 'bars', key: `plan_forecast_${index}`, title: `توقع الكميات — ${unit}`,
      labels: unitRows.map((row) => row.itemName),
      series: PLAN_SCENARIOS.map((scenario) => ({
        key: scenario.key, label: scenario.label,
        color: scenario.key === 'conservative' ? '#d97706' : scenario.key === 'base' ? '#1d4ed8' : '#059669',
        values: unitRows.map((row) => row[scenario.field])
      }))
    };
  }) : [];
  const filters = {
    dateTo, horizonDays, currency: salesScope.currency,
    warehouseIds: salesScope.warehouseIds,
    partyIds: salesScope.partyIds, itemIds: salesScope.itemIds, category: salesScope.category
  };
  return {
    page: 'plans',
    title: 'الخطط المستقبلية',
    subtitle: `توقع ${horizonDays} يوماً حتى ${dateTo} · التاريخ المتاح ${historyDays} يوماً`,
    generatedAt: new Date().toISOString(),
    filters,
    summary: [
      { key: 'horizon_days', label: 'أفق التخطيط', value: horizonDays, unit: 'يوم', tone: 'info' },
      { key: 'history_days', label: 'أيام التاريخ', value: historyDays, unit: 'يوم', tone: dataSufficient ? 'ok' : 'warn' },
      { key: 'forecast_items', label: 'أصناف التوقع', value: rows.length, unit: 'صنف', tone: 'info' },
      { key: 'wape', label: 'خطأ التوقع WAPE', value: wape, unit: 'نسبة', tone: wape === null ? 'warn' : confidenceTones[confidence] },
      { key: 'confidence', label: 'مستوى الثقة', value: confidenceLabels[confidence], unit: '', tone: confidenceTones[confidence] }
    ],
    rows,
    totals: {
      horizonDays, dataSufficient, historyDays, wape, backtestSufficient, confidence,
      forecastByUnit, wapeByUnit, actions
    },
    charts,
    quality,
    provenance: {
      rules: [
        'المبيعات المملوكة للمصنع فقط ناقص مرتجعات المبيعات؛ تُستبعد دفعات العملاء والحركات المملوكة للعملاء.',
        'التاريخ تقويمي محسوب لكل صنف ووحدة من أول بيع له حتى تاريخ النهاية، وأيام عدم البيع تدخل بصفر.',
        'التوقع هو متوسط صافي الكمية اليومية في آخر H يوماً مضروباً في H، لكل صنف ووحدة.',
        'عند توفر 4H يوماً للصنف تُستخدم ثلاثة اختبارات H غير متداخلة، ويتوقع كل اختبار من متوسط H السابق.',
        'WAPE مجموع القيم المطلقة للأخطاء مقسوماً على مجموع الكميات الفعلية داخل الوحدة نفسها؛ لا يُجمع بين وحدات مختلفة، ومرتفع حتى 20%، متوسط حتى 35%، ومنخفض بعدها.',
        'السيناريوهات 0.9/1.0/1.1 من التوقع، والنطاق من المحافظ إلى المتفائل وليس وعداً بالنتيجة.',
        'الإجراءات اقتراحات قابلة للتفسير فقط؛ لا أوامر شراء أو إنتاج تلقائية ولا نسبة نجاح مضمونة.'
      ],
      source: 'documents/doc_lines/stock_moves/items/parties'
    },
    dataSufficient,
    historyDays,
    wape,
    forecastRows: rows,
    scenarios,
    actions
  };
}

function runProductionReport(input = {}) {
  database();
  const payload = input || {};
  const { dateFrom, dateTo } = productionDates(payload);
  const warehouseIds = productionWarehouses(payload.warehouseIds);
  const closed = payload.closed == null ? true : payload.closed !== false;
  const allowFallback = payload.allowCurrentPriceFallback === true;
  const compareHistory = payload.compareHistory !== false;
  const compareTargets = payload.compareTargets !== false;
  const currency = reportCurrency(payload.currency);
  const operationalNote = optionalText(payload.operationalNote ?? payload.note);
  let profileId = optionalId(payload.profileId, 'معرّف القالب');
  if (!profileId) {
    const first = db.prepare('SELECT id FROM smart_profiles WHERE active=1 ORDER BY id LIMIT 1').get();
    if (!first) throw new Error('لا يوجد قالب تقارير ذكية');
    profileId = first.id;
  }
  const profile = profileById(profileId);
  if (!profile) throw new Error('قالب التقارير الذكية غير موجود');

  const calculation = calculateProduction(profile, dateFrom, dateTo, warehouseIds, closed, allowFallback, true, payload.defectAllocation || null);
  const samples = compareHistory ? historicalProductionSamples(profile, dateFrom, dateTo, warehouseIds) : [];
  const baselines = new Map();
  for (const condition of ['combined', 'new', 'reworked']) {
    baselines.set(condition, compareHistory ? productionBaseline(samples, condition) : null);
  }
  const rows = [calculation.combined, ...calculation.conditions].map((row) => {
    const baseline = baselines.get(row.condition);
    const target = compareTargets && row.condition !== 'combined'
      ? productionTarget(profile.id, row.condition, dateTo || localToday()) : null;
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
      ? { level: 'warn', code: 'prices_estimated', text: dateTo
        ? 'استُخدم سعر حالٍ تقديرياً بموافقة المستخدم.'
        : 'الفترة مفتوحة أو كل الفترات؛ استُخدم سعر تاريخ اليوم تقديرياً وقد يختلف عن أسعار أيام المستندات.' }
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
  if (compareHistory && calculation.conditions.some((row) => !baselines.get(row.condition))) {
    quality.push({ level: 'warn', code: 'baseline_insufficient', text: compareTargets
      ? 'لا يوجد خط أساس كافٍ؛ قارن بالهدف فقط عند توفره.'
      : 'لا يوجد خط أساس كافٍ؛ مقارنة السجل التاريخي غير متاحة.' });
  }

  const mappingSnapshot = JSON.stringify(profile.items.map((item) => ({
    role: item.role, item_id: item.item_id, source_kind: item.source_kind, baseUnit: item.baseUnit || ''
  })));
  const allocationSnapshot = calculation.allocation ? JSON.stringify(calculation.allocation) : null;
  if (dateFrom && dateTo) {
    db.prepare(
      `INSERT INTO smart_periods(profile_id,date_from,date_to,is_closed,mapping_json,allocation_json,note)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(profile_id,date_from,date_to) DO UPDATE SET
         is_closed=excluded.is_closed,note=excluded.note,updated_at=datetime('now','localtime')`
    ).run(profile.id, dateFrom, dateTo, closed ? 1 : 0, mappingSnapshot, allocationSnapshot, operationalNote);
  }

  const row = calculation.combined;
  return {
    page: 'production',
    title: 'مطابقة الإنتاج والتكاليف',
    subtitle: `${profile.name} · ${periodSubtitle(dateFrom, dateTo)}`,
    generatedAt: new Date().toISOString(),
    filters: {
      profileId: profile.id, dateFrom, dateTo, warehouseIds, closed,
      allowCurrentPriceFallback: allowFallback, compareHistory, compareTargets,
      currency, operationalNote, defectAllocation: payload.defectAllocation || null
    },
    summary: productionSummary(row, closed, currency),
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
    charts: productionCharts(calculation, rows, compareHistory, compareTargets),
    quality,
    provenance: {
      rules: [
        'الخام الجديد والمحرز يدخلان في الكمية المصروفة.',
        'السليم والتالف قبل وبعد الإنتاج والخام المرتجع يدخلون في الكمية المفسّرة.',
        'الأمبول يساوي العلبة 1:1 فقط؛ لا تُجمع وحدات مختلفة.',
        'تُستبعد دفعات العملاء والحركات المملوكة للعملاء.',
        'الفترة المفتوحة تعني خاماً تحت التشغيل وليس عجزاً.',
        'لقطات الربط وتوزيع التالف للفترة التاريخية ثابتة ولا تُستبدل عند إعادة التشغيل.',
        'الأسعار صالحة عند تاريخ النهاية، وأي سعر حالي بديل موسوم تقديرياً.'
      ],
      source: 'documents/doc_lines/stock_moves + smart_profiles/smart_prices/smart_targets/smart_periods'
    }
  };
}

/* V39 — items motion report: best/worst sellers inside the chosen period,
   plus every active item that did not move AT ALL during it. */
function stagnantItems(filters) {
  const where = ['i.is_active=1'];
  const params = [];
  if (filters.itemIds.length) {
    where.push(`i.id IN (${filters.itemIds.map(() => '?').join(',')})`);
    params.push(...filters.itemIds);
  }
  if (filters.category) {
    where.push('i.category=?');
    params.push(filters.category);
  }
  const moveConds = [];
  if (filters.dateFrom) { moveConds.push('m.move_date>=?'); params.push(filters.dateFrom); }
  if (filters.dateTo) { moveConds.push('m.move_date<=?'); params.push(filters.dateTo); }
  if (filters.warehouseIds.length) {
    moveConds.push(`m.warehouse_id IN (${filters.warehouseIds.map(() => '?').join(',')})`);
    params.push(...filters.warehouseIds);
  }
  const moved = `EXISTS (SELECT 1 FROM stock_moves m WHERE m.item_id=i.id${moveConds.length ? ` AND ${moveConds.join(' AND ')}` : ''})`;
  const items = db.prepare(
    `SELECT i.id,i.name,i.base_unit FROM items i
     WHERE ${where.join(' AND ')} AND NOT ${moved}
     ORDER BY i.name,i.id`
  ).all(...params);
  return items.map((item) => productRankingRow('stagnant_products', null, {
    itemId: item.id, itemName: item.name || '—', unit: text(item.base_unit) || UNDEFINED_UNIT,
    netQty: 0, invoices: new Set(), lastPurchase: null
  }, 0));
}

function runItemsReport(payload) {
  const filters = salesFilters(payload);
  const aggregation = aggregateSales(filters);
  const productsByUnit = rankedProducts(aggregation);
  const rows = [
    ...productsByUnit.flatMap((group) => group.top),
    ...productsByUnit.flatMap((group) => group.bottom),
    ...stagnantItems(filters)
  ];
  const charts = productsByUnit.map((group) => ({
    type: 'bars', key: `top_items_${group.unit}`, title: `الأكثر مبيعاً — ${group.unit}`,
    labels: group.top.map((row) => row.name),
    series: [{ key: 'net_qty', label: 'الكمية الصافية', color: '#059669', values: group.top.map((row) => row.netQty) }]
  }));
  const stagnantCount = rows.filter((row) => row.section === 'stagnant_products').length;
  return {
    page: 'items',
    title: 'حركة الأصناف',
    subtitle: periodSubtitle(filters.dateFrom, filters.dateTo),
    generatedAt: new Date().toISOString(),
    filters,
    summary: [
      { key: 'top_items', label: 'الأصناف الأكثر مبيعاً', value: productsByUnit.reduce((sum, group) => sum + group.top.length, 0), unit: 'صنف', tone: 'ok' },
      { key: 'bottom_items', label: 'الأصناف الأقل مبيعاً', value: productsByUnit.reduce((sum, group) => sum + group.bottom.length, 0), unit: 'صنف', tone: 'warn' },
      { key: 'stagnant', label: 'أصناف لم تتحرك في الفترة', value: stagnantCount, unit: 'صنف', tone: stagnantCount ? 'warn' : 'info' }
    ],
    rows,
    totals: { productsByUnit, stagnantCount },
    charts,
    quality: salesQuality(aggregation),
    provenance: SALES_PROVENANCE
  };
}

/* V39 — the all-time customer basket: every customer's purchased items across
   ALL periods (dates are deliberately ignored). */
function runBasketsReport(payload) {
  const filters = salesFilters({ ...payload, dateFrom: '', dateTo: '' });
  filters.dateFrom = null;
  filters.dateTo = null;
  const aggregation = aggregateSales(filters);
  const customerData = sortedCustomerOutputs(aggregation);
  const rows = customerData.rows;
  const buyers = rows.filter((row) => aggregation.customers.get(row.partyId).saleDocuments > 0);
  return {
    page: 'baskets',
    title: 'سلة مشتريات العملاء',
    subtitle: 'كل الفترات',
    generatedAt: new Date().toISOString(),
    filters,
    summary: [
      { key: 'customers', label: 'العملاء المسجّلون', value: rows.length, unit: 'عميل', tone: 'info' },
      { key: 'buyers', label: 'العملاء المشترون', value: buyers.length, unit: 'عميل', tone: 'ok' },
      { key: 'items', label: 'إجمالي الأصناف المباعة', value: aggregation.products.size, unit: 'صنف', tone: 'info' }
    ],
    rows,
    totals: { customers: rows.length, buyers: buyers.length },
    charts: customerShareChart(rows),
    quality: salesQuality(aggregation),
    provenance: SALES_PROVENANCE
  };
}

function runSmartReport(input = {}) {
  database();
  const payload = input || {};
  const page = text(payload.page);
  if (page === 'production') return runProductionReport(payload);
  if (page === 'plans') return runPlansReport(payload);
  if (SALES_PAGES.has(page)) {
    if (page === 'customers') return runCustomersReport(payload);
    if (page === 'items') return runItemsReport(payload);
    if (page === 'baskets') return runBasketsReport(payload);
    if (page === 'ranking') return runRankingReport(payload);
    return runReadyReport(payload);
  }
  throw new Error('صفحة التقرير الذكي غير مدعومة');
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
