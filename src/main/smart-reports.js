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
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(profile_id, date_from, date_to)
);
CREATE TABLE IF NOT EXISTS smart_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES smart_profiles(id) ON DELETE CASCADE,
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

function initSmart(dbHandle) {
  if (!dbHandle || typeof dbHandle.exec !== 'function' || typeof dbHandle.prepare !== 'function') {
    throw new Error('قاعدة بيانات التقارير الذكية غير صالحة');
  }
  dbHandle.exec(SMART_SCHEMA);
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
    'SELECT id,profile_id,condition,defect_rate,valid_from,valid_to,note FROM smart_targets WHERE id=?'
  ).get(id);
}

function listSmartTargets(profileId) {
  database();
  const id = positiveId(profileId, 'معرّف القالب');
  return db.prepare(
    `SELECT id,profile_id,condition,defect_rate,valid_from,valid_to,note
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
  if (id && !targetById(id)) throw new Error('هدف التالف غير موجود');

  const save = db.transaction(() => {
    let targetId = id;
    if (targetId) {
      db.prepare(
        `UPDATE smart_targets SET profile_id=?,condition=?,defect_rate=?,valid_from=?,valid_to=?,note=?,
          updated_at=datetime('now','localtime') WHERE id=?`
      ).run(profileId, condition, defectRate, validFrom, validTo, note, targetId);
    } else {
      const info = db.prepare(
        'INSERT INTO smart_targets(profile_id,condition,defect_rate,valid_from,valid_to,note) VALUES(?,?,?,?,?,?)'
      ).run(profileId, condition, defectRate, validFrom, validTo, note);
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

module.exports = {
  initSmart,
  smartReferences,
  listSmartProfiles,
  saveSmartProfile,
  listSmartPrices,
  saveSmartPrice,
  listSmartTargets,
  saveSmartTarget
};
