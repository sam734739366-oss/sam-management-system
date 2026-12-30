'use strict';

/**
 * src/main/db.js — SQLite layer (better-sqlite3).
 *
 * Design rules that every later phase depends on:
 *  - The PIECE (الحبة) is the unit of truth. Cartons/bags are informational.
 *  - ONE warehouse holds the stock. The rows in `warehouses` are hangars /
 *    locations inside it, so every balance is the sum over all locations and
 *    a per-location split is only ever an optional view.
 *  - stock_moves is the single ledger; on-hand balances are derived from it,
 *    never stored twice.
 *  - Documents are HARD-DELETED: removing a move (or a document) simply
 *    removes rows, and the derived balance reverts immediately.
 *  - Short stock never blocks a save: it is reported back as a warning so the
 *    user can confirm and continue.
 */

const path = require('path');
const fs = require('fs');

const BUCKETS = ['good', 'defect'];
/* 'held' existed in V2/V3 as «محرز» — good product that was set aside and
   therefore never available to sell. V4 removes that field from the whole
   app, so every leftover «محرز» quantity is folded into «سليم»: the piece
   stays physically sound and the warehouse totals do not change, only the
   extra bucket disappears. The key stays here purely as a defensive
   fallback for a row that somehow survived the migration. */
const AR_BUCKET = { good: 'سليم', defect: 'تالف', held: 'سليم' };

let db = null;
let dbPath = null;

/* ------------------------------------------------------------------ *
 * schema
 * ------------------------------------------------------------------ */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS print_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  columns_json TEXT NOT NULL,
  row_count INTEGER NOT NULL DEFAULT 8,
  landscape INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS ready_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  name TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  landscape INTEGER NOT NULL DEFAULT 0,
  head_json TEXT NOT NULL DEFAULT '[]',
  columns_json TEXT NOT NULL DEFAULT '[]',
  rows_json TEXT NOT NULL DEFAULT '[]',
  totals_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  signatures_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS fiscal_years (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0,1)),
  opening_mode TEXT NOT NULL DEFAULT 'carry',
  party_mode TEXT NOT NULL DEFAULT 'carry',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  CHECK (start_date <= end_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fiscal_year_active
  ON fiscal_years(is_active) WHERE is_active=1;

/* V10 — every rollover leaves a signed record: which year opened, from
   which year, and the exact opening picture at the moment it opened.
   The live balances are still recomputed from the ledger, so a later
   correction to an old document is reflected; this row is the audit. */
CREATE TABLE IF NOT EXISTS fiscal_rollovers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year_id INTEGER NOT NULL UNIQUE,
  source_year_id INTEGER,
  year_name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  party_count INTEGER NOT NULL DEFAULT 0,
  total_pieces REAL NOT NULL DEFAULT 0,
  opening_json TEXT NOT NULL DEFAULT '[]',
  party_mode TEXT NOT NULL DEFAULT 'carry',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS warehouses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('main','sub')),
  location TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  base_unit TEXT NOT NULL DEFAULT 'حبة',
  category TEXT,
  pieces_per_carton INTEGER NOT NULL DEFAULT 0,
  pieces_per_bag INTEGER NOT NULL DEFAULT 0,
  unit_label TEXT,
  unit_pieces INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  min_good_alert INTEGER NOT NULL DEFAULT 0,
  max_defect_alert INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS parties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  type TEXT NOT NULL DEFAULT 'customer' CHECK (type IN ('customer','supplier','both')),
  notes TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS stock_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  bucket TEXT NOT NULL CHECK (bucket IN ('good','defect')),
  piece_delta INTEGER NOT NULL,
  carton_qty INTEGER NOT NULL DEFAULT 0,
  bag_qty INTEGER NOT NULL DEFAULT 0,
  doc_type TEXT NOT NULL DEFAULT 'opening',
  doc_id INTEGER,
  doc_no TEXT,
  party_id INTEGER REFERENCES parties(id) ON DELETE RESTRICT,
  is_customer INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  move_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('purchase','sale','sale_return','purchase_return','transfer','prod_receipt','prod_issue','gate_in','gate_out','adjustment')),
  doc_no TEXT NOT NULL,
  external_no TEXT,
  doc_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  party_id INTEGER REFERENCES parties(id) ON DELETE RESTRICT,
  warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE RESTRICT,
  dest_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE RESTRICT,
  invoice_value TEXT,
  blowing_fee TEXT,
  batch_id INTEGER REFERENCES tolling_orders(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS doc_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  warehouse_id INTEGER REFERENCES warehouses(id),
  dest_warehouse_id INTEGER REFERENCES warehouses(id),
  bucket TEXT NOT NULL DEFAULT 'good' CHECK (bucket IN ('good','defect')),
  pieces INTEGER NOT NULL DEFAULT 0,
  cartons INTEGER NOT NULL DEFAULT 0,
  bags INTEGER NOT NULL DEFAULT 0,
  cartons_part INTEGER NOT NULL DEFAULT 0,
  bags_part INTEGER NOT NULL DEFAULT 0,
  unit_count INTEGER NOT NULL DEFAULT 0,
  unit_part INTEGER NOT NULL DEFAULT 0,
  note TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  is_active INTEGER NOT NULL DEFAULT 1,
  screens TEXT,
  perms TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  last_login TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prod_issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  doc_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  cartons INTEGER NOT NULL DEFAULT 0,
  pieces INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS prod_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  doc_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  issue_id INTEGER REFERENCES prod_issues(id) ON DELETE SET NULL,
  raw_item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  carton_no TEXT,
  carton_pieces INTEGER NOT NULL DEFAULT 0,
  bags_used INTEGER NOT NULL DEFAULT 0,
  produced_total INTEGER NOT NULL DEFAULT 0,
  shortage INTEGER NOT NULL DEFAULT 0,
  surplus INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS prod_receipt_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_id INTEGER NOT NULL REFERENCES prod_receipts(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  good INTEGER NOT NULL DEFAULT 0,
  defect_cans INTEGER NOT NULL DEFAULT 0,
  defect_ampoules INTEGER NOT NULL DEFAULT 0,
  bags_used INTEGER NOT NULL DEFAULT 0,
  breaks INTEGER NOT NULL DEFAULT 0,
  note TEXT
);

/* ------------------------------------------------------------------ *
 * V2 — single warehouse: prod_receipts rows flagged as archived carry
 * no stock movements at all, they are a written record only.
 * ------------------------------------------------------------------ */
CREATE TABLE IF NOT EXISTS prod_archive (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  doc_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  shift TEXT,
  machine TEXT,
  raw_item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
  product_item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
  cartons INTEGER NOT NULL DEFAULT 0,
  bags INTEGER NOT NULL DEFAULT 0,
  good INTEGER NOT NULL DEFAULT 0,
  defect INTEGER NOT NULL DEFAULT 0,
  pieces INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

/* ------------------------------------------------------------------ *
 * V2 — tolling (النفخ للغير): the material belongs to the customer.
 * Good output leaves to the customer, defects are recorded as scrap that
 * is explicitly owned by them (is_customer = 1).
 * ------------------------------------------------------------------ */
CREATE TABLE IF NOT EXISTS tolling_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_no TEXT NOT NULL UNIQUE,
  doc_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  party_id INTEGER NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
  raw_item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
  pieces_in INTEGER NOT NULL DEFAULT 0,
  bags_in INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS tolling_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES tolling_orders(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  good INTEGER NOT NULL DEFAULT 0,
  defect INTEGER NOT NULL DEFAULT 0,
  bags INTEGER NOT NULL DEFAULT 0,
  note TEXT
);

CREATE TABLE IF NOT EXISTS scrap_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL DEFAULT 'tolling' CHECK (source IN ('tolling','production','internal')),
  is_customer INTEGER NOT NULL DEFAULT 0,
  party_id INTEGER REFERENCES parties(id) ON DELETE SET NULL,
  item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
  warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
  pieces INTEGER NOT NULL DEFAULT 0,
  bucket TEXT NOT NULL DEFAULT 'defect' CHECK (bucket IN ('good','defect')),
  doc_type TEXT,
  doc_id INTEGER,
  doc_no TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE INDEX IF NOT EXISTS idx_moves_item ON stock_moves(item_id, warehouse_id, bucket);
CREATE INDEX IF NOT EXISTS idx_moves_doc ON stock_moves(doc_type, doc_id);
CREATE INDEX IF NOT EXISTS idx_moves_created ON stock_moves(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_parties_name ON parties(name);
CREATE INDEX IF NOT EXISTS idx_scrap_party ON scrap_movements(party_id, is_customer);
CREATE INDEX IF NOT EXISTS idx_scrap_doc ON scrap_movements(doc_type, doc_id);
`;

/** add columns that later phases rely on, for databases created earlier */
function migrate() {
  const cols = db.prepare('PRAGMA table_info(stock_moves)').all().map((c) => c.name);
  if (!cols.includes('party_id')) db.exec('ALTER TABLE stock_moves ADD COLUMN party_id INTEGER REFERENCES parties(id) ON DELETE RESTRICT');
  if (!cols.includes('is_customer')) db.exec('ALTER TABLE stock_moves ADD COLUMN is_customer INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('move_date')) {
    // SQLite refuses a non-constant default in ALTER TABLE — add it empty,
    // then fill every row from the business date of its source document.
    db.exec("ALTER TABLE stock_moves ADD COLUMN move_date TEXT NOT NULL DEFAULT ''");
    db.exec(`
      UPDATE stock_moves SET move_date = COALESCE(
        (SELECT d.doc_date FROM documents d WHERE d.id = stock_moves.doc_id AND d.kind = stock_moves.doc_type),
        (SELECT pi.doc_date FROM prod_issues pi WHERE pi.id = stock_moves.doc_id AND stock_moves.doc_type='issue'),
        (SELECT pr.doc_date FROM prod_receipts pr WHERE pr.id = stock_moves.doc_id AND stock_moves.doc_type IN ('receipt','bags')),
        (SELECT t.doc_date FROM tolling_orders t WHERE t.id = stock_moves.doc_id AND stock_moves.doc_type IN ('tolling_in','tolling_out','scrap')),
        substr(stock_moves.created_at,1,10)
      )
    `);
    db.exec("UPDATE stock_moves SET move_date = date('now','localtime') WHERE move_date IS NULL OR move_date=''");
  }
  // the index can only be built once the column exists (old databases)
  db.exec('CREATE INDEX IF NOT EXISTS idx_moves_date ON stock_moves(move_date)');
  const whCols = db.prepare('PRAGMA table_info(warehouses)').all().map((c) => c.name);
  if (!whCols.includes('location')) db.exec('ALTER TABLE warehouses ADD COLUMN location TEXT');
  // V3: every warehouse is equal — normalize any legacy 'main' rows.
  // The V2 model had exactly ONE 'main' warehouse: the auto-seeded one, and
  // the seed called it «المخزن الرئيسي». ONLY that legacy row is renamed.
  // A warehouse the user named «المخزن الرئيسي» himself in V3 (where every
  // warehouse is 'sub') keeps its name — renaming user data inside a
  // migration is a silent way of losing what the customer typed.
  const legacyMain = db.prepare(
    "SELECT id FROM warehouses WHERE kind='main' AND name='المخزن الرئيسي' ORDER BY id LIMIT 1"
  ).get();
  if (legacyMain) {
    db.prepare("UPDATE warehouses SET name='المخزن 1', location='' WHERE id=?").run(legacyMain.id);
  }
  db.exec("UPDATE warehouses SET kind='sub' WHERE kind<>'sub'");
  const rlCols = db.prepare('PRAGMA table_info(prod_receipt_lines)').all().map((c) => c.name);
  if (!rlCols.includes('breaks')) db.exec('ALTER TABLE prod_receipt_lines ADD COLUMN breaks INTEGER NOT NULL DEFAULT 0');
  // V4: a stock-adjustment line carries its own direction (+1 surplus / -1 shortage)
  const dlCols = db.prepare('PRAGMA table_info(doc_lines)').all().map((c) => c.name);
  if (!dlCols.includes('sign')) db.exec('ALTER TABLE doc_lines ADD COLUMN sign INTEGER NOT NULL DEFAULT 1');

  /* V5 — the moment of the last edit. The creation date never changes
     (created_at), but every record that is edited again carries the time
     of that edit, so the history stays honest. */
  const editable = ['documents', 'prod_issues', 'prod_receipts', 'prod_archive', 'tolling_orders'];
  editable.forEach((t) => {
    const c = db.prepare(`PRAGMA table_info(${t})`).all().map((x) => x.name);
    if (!c.includes('updated_at')) db.exec(`ALTER TABLE ${t} ADD COLUMN updated_at TEXT`);
  });

  // V4 — widen the document kinds and retire the «محرز» bucket
  widenDocumentKinds();
  mergeHeldBucket();
  // V6 — two numbers per document (ours + the user's) and the new kind
  widenDocumentsV6();
  // V7 — the tolling batch and the blowing fee
  widenDocumentsV7();
  // V7 — the pack units of an item and the photo of the item
  widenItemsV7();
  // V8 — the old production records become ordinary documents
  migrateLegacyProduction();
  fixConvertedDocumentNumbers();
  // V9 — the kind «استلام خام عميل» and the batches that become documents
  widenDocumentKindsV9();
  migrateBatchesToDocuments();
}

/**
 * V7 — two columns on the documents table:
 *   · batch_id    — the tolling batch this document belongs to (the
 *                   customer's raw material that went through the plant).
 *                   NULL for every other document.
 *   · blowing_fee — what the customer owes for the blowing, written by the
 *                   user in the invoice header. Free text, because the
 *                   amount is always in YER and never in pieces.
 *
 * Both are added with ALTER TABLE, so an old database keeps its rows and
 * its ids — `doc_lines` and `stock_moves` keep pointing at the right row.
 */
function widenDocumentsV7() {
  const cols = db.prepare('PRAGMA table_info(documents)').all().map((c) => c.name);
  if (!cols.includes('blowing_fee')) {
    db.exec('ALTER TABLE documents ADD COLUMN blowing_fee TEXT');
  }
  if (!cols.includes('batch_id')) {
    db.exec('ALTER TABLE documents ADD COLUMN batch_id INTEGER REFERENCES tolling_orders(id) ON DELETE SET NULL');
  }
}

/**
 * V7 — the pack units of an item and the photo of the item.
 *
 * · items.unit_label / items.unit_pieces — a unit of its own, beside the
 *   carton and the bag (a «كيس كبير» or a « Arteson » of its own).
 * · items.image — the name of the photo file inside the data folder.
 * · doc_lines.*_part — the pieces of the INCOMPLETE unit: a carton that is
 *   not whole is 12 pieces of a 24, not a half.
 */
function widenItemsV7() {
  const cols = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
  if (!cols.includes('unit_label')) db.exec('ALTER TABLE items ADD COLUMN unit_label TEXT');
  if (!cols.includes('unit_pieces')) db.exec('ALTER TABLE items ADD COLUMN unit_pieces INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('image')) db.exec('ALTER TABLE items ADD COLUMN image TEXT');
  const dl = db.prepare('PRAGMA table_info(doc_lines)').all().map((c) => c.name);
  if (!dl.includes('cartons_part')) db.exec('ALTER TABLE doc_lines ADD COLUMN cartons_part INTEGER NOT NULL DEFAULT 0');
  if (!dl.includes('bags_part')) db.exec('ALTER TABLE doc_lines ADD COLUMN bags_part INTEGER NOT NULL DEFAULT 0');
  if (!dl.includes('unit_count')) db.exec('ALTER TABLE doc_lines ADD COLUMN unit_count INTEGER NOT NULL DEFAULT 0');
  if (!dl.includes('unit_part')) db.exec('ALTER TABLE doc_lines ADD COLUMN unit_part INTEGER NOT NULL DEFAULT 0');
}

/**
 * V6 — every document carries TWO numbers:
 *   · doc_no      — the system's own number: `PREFIX-0001`, generated, and
 *                   never repeated (not even after a document is deleted).
 *   · external_no — the number of the paper that came from another system
 *                   (the customer's invoice number). This is the only number
 *                   the user types, and it may repeat — it belongs to them.
 *
 * Until now there was ONE column, and the number the user typed was stored
 * in it — which is exactly how two documents ended up with the same number.
 * SQLite cannot ALTER a CHECK constraint, so the table is rebuilt the
 * documented way: every row is copied WITH ITS ID (so `doc_lines` and
 * `stock_moves` keep pointing at the right row), every legacy number moves
 * to `external_no`, and each document receives a fresh internal number. The
 * ledger rows follow, so the movements report shows the same number as the
 * document it belongs to.
 */
function widenDocumentsV6() {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='documents'").get();
  if (!sql) return;
  const cols = db.prepare('PRAGMA table_info(documents)').all().map((c) => c.name);
  const hasExternal = cols.includes('external_no');
  const hasKind = sql.sql.includes("'prod_issue'");
  if (hasExternal && hasKind) return; // already done

  const old = db.prepare('SELECT * FROM documents ORDER BY id').all();

  /* the plan: which number is ours, which one belongs to the user */
  const maxes = {};
  old.forEach((r) => {
    const n = internalSuffix(r.doc_no, r.kind);
    if (n > (maxes[r.kind] || 0)) maxes[r.kind] = n;
  });
  const counters = {};
  const plan = old.map((r) => {
    const meta = DOC_KINDS[r.kind] || DOC_KINDS.adjustment;
    const own = internalSuffix(r.doc_no, r.kind) > 0;
    let no;
    if (own) {
      no = String(r.doc_no).trim();
    } else {
      if (counters[r.kind] == null) counters[r.kind] = (maxes[r.kind] || 0) + 1;
      no = `${meta.prefix}-${String(counters[r.kind]).padStart(4, '0')}`;
      counters[r.kind] += 1;
    }
    return {
      id: r.id,
      kind: r.kind,
      doc_no: no,
      external_no: own ? (r.external_no || null) : (String(r.doc_no || '').trim() || null),
      changed: no !== String(r.doc_no || '').trim()
    };
  });

  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  try {
    db.exec(`
      CREATE TABLE documents_v6 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('purchase','sale','sale_return','purchase_return','transfer','prod_receipt','prod_issue','gate_in','gate_out','adjustment')),
        doc_no TEXT NOT NULL,
        external_no TEXT,
        doc_date TEXT NOT NULL DEFAULT (date('now','localtime')),
        party_id INTEGER REFERENCES parties(id) ON DELETE RESTRICT,
        warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE RESTRICT,
        dest_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE RESTRICT,
        invoice_value TEXT,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT
      );
    `);
    const ins = db.prepare(
      `INSERT INTO documents_v6 (id,kind,doc_no,external_no,doc_date,party_id,warehouse_id,
        dest_warehouse_id,invoice_value,notes,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    const byId = new Map(plan.map((p) => [p.id, p]));
    old.forEach((r) => {
      const p = byId.get(r.id);
      ins.run(r.id, r.kind, p.doc_no, p.external_no, r.doc_date, r.party_id, r.warehouse_id,
        r.dest_warehouse_id, r.invoice_value, r.notes, r.created_at, r.updated_at != null ? r.updated_at : null);
    });
    db.exec('DROP TABLE documents; ALTER TABLE documents_v6 RENAME TO documents;');
  } finally {
    db.pragma('legacy_alter_table = OFF');
    db.pragma('foreign_keys = ON');
  }

  /* the ledger must carry the very same number as its document */
  const upd = db.prepare('UPDATE stock_moves SET doc_no=? WHERE doc_id=? AND doc_type=?');
  plan.forEach((p) => {
    if (p.changed) upd.run(p.doc_no, p.id, p.kind);
    rememberDocNo(p.kind, p.doc_no);
  });

  const broken = db.pragma('foreign_key_check');
  if (broken && broken.length) throw new Error('فشل تحديث أرقام المستندات: ' + JSON.stringify(broken));
}

/**
 * The numeric part of OUR number (`SAL-0007` → 7), or 0 when the number is
 * not one of ours (the user's own invoice number, for instance).
 */
function internalSuffix(no, kind) {
  const parts = internalNoParts(no, kind);
  return parts ? parts.sequence : 0;
}

function internalNoParts(no, kind) {
  const meta = DOC_KINDS[kind];
  if (!meta) return null;
  const s = String(no == null ? '' : no).trim();
  const head = meta.prefix + '-';
  if (!s.startsWith(head)) return null;
  const tail = s.slice(head.length);
  if (/^\d{4,}$/.test(tail)) return { year: null, sequence: Number(tail) };
  const match = /^(\d{4}|\d{8})-(\d{4,})$/.exec(tail);
  return match ? { year: match[1], sequence: Number(match[2]) } : null;
}

/** is this number one of ours? (the user's own numbers never are) */
function isInternalNo(no, kind) {
  return internalSuffix(no, kind) > 0;
}

/**
 * V4 — the `documents.kind` CHECK only allowed the five trade kinds.
 * SQLite cannot ALTER a CHECK constraint, so the table is rebuilt the
 * documented way: foreign keys off, copy every row WITH ITS ID (so
 * `doc_lines` and `stock_moves` keep pointing at the right row), swap the
 * table, foreign keys back on.
 */
function widenDocumentKinds() {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='documents'").get();
  if (!sql) return;
  if (sql.sql.includes("'gate_out'")) return; // already widened

  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  try {
    db.exec(`
      CREATE TABLE documents_v4 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('purchase','sale','sale_return','purchase_return','transfer','prod_receipt','gate_in','gate_out','adjustment')),
        doc_no TEXT NOT NULL,
        doc_date TEXT NOT NULL DEFAULT (date('now','localtime')),
        party_id INTEGER REFERENCES parties(id) ON DELETE RESTRICT,
        warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE RESTRICT,
        dest_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE RESTRICT,
        invoice_value TEXT,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      INSERT INTO documents_v4 (id, kind, doc_no, doc_date, party_id, warehouse_id, dest_warehouse_id, invoice_value, notes, created_at)
        SELECT id, kind, doc_no, doc_date, party_id, warehouse_id, dest_warehouse_id, invoice_value, notes, created_at FROM documents;
      DROP TABLE documents;
      ALTER TABLE documents_v4 RENAME TO documents;
    `);
  } finally {
    db.pragma('legacy_alter_table = OFF');
    db.pragma('foreign_keys = ON');
  }
  const broken = db.pragma('foreign_key_check');
  if (broken && broken.length) throw new Error('فشل توسيع أنواع المستندات: ' + JSON.stringify(broken));
}

/**
 * V4 — the «محرز» (held) bucket is gone from the whole app. Any quantity
 * that was sitting in it is folded into «سليم» exactly once (guarded by a
 * meta flag) so no piece of stock ever becomes invisible, and the moved
 * amount is recorded for the settings screen to disclose.
 */
function mergeHeldBucket() {
  const flag = db.prepare("SELECT value FROM meta WHERE key='held_merged_v4'").get();
  if (flag) return;
  const moved = db.prepare("SELECT COALESCE(SUM(piece_delta),0) AS p FROM stock_moves WHERE bucket='held'").get().p;
  const tx = db.transaction(() => {
    db.exec("UPDATE stock_moves SET bucket='good' WHERE bucket='held'");
    db.exec("UPDATE doc_lines SET bucket='good' WHERE bucket='held'");
    db.exec("UPDATE scrap_movements SET bucket='good' WHERE bucket='held'");
    db.prepare("INSERT INTO meta(key,value) VALUES('held_merged_v4',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(String(moved));
  });
  tx();
}

/**
 * Distinct values already stored, used to power the <datalist> suggestions
 * on free-text master-data fields. Column names come from a fixed allow-list,
 * never from the caller, so nothing here is injectable.
 */
const DISTINCT_FIELDS = {
  base_unit: { table: 'items', column: 'base_unit' },
  category: { table: 'items', column: 'category' },
  wh_location: { table: 'warehouses', column: 'location' },
  wh_note: { table: 'warehouses', column: 'note' },
  party_phone: { table: 'parties', column: 'phone' },
  machine: { table: 'prod_archive', column: 'machine' },
  shift: { table: 'prod_archive', column: 'shift' }
};

function distinctValues(field) {
  const spec = DISTINCT_FIELDS[field];
  if (!spec) throw new Error('حقل غير معروف للاقتراحات');
  const rows = db.prepare(
    `SELECT DISTINCT ${spec.column} AS v FROM ${spec.table}
     WHERE ${spec.column} IS NOT NULL AND TRIM(${spec.column}) <> '' ORDER BY v`
  ).all();
  return rows.map((r) => r.v);
}

/* =====================================================================
   V8 — the old production records become ordinary documents
   =====================================================================
   The old raw-material issue (prod_issues) and the old production
   receipt (prod_receipts) were two tables of their own, so the customer
   saw TWO tabs for the same thing and could not edit the old records like
   the rest.

   So the old rows are CONVERTED into documents of the same kinds as the
   new ones (prod_issue / prod_receipt): their numbers, their dates, their
   items, their cartons and their pieces move into the documents table and
   their lines, and the ledger rows follow them. After that there is ONE
   record for every kind — and the quantities follow the cartons and the
   bags, the way the customer asked.
   ===================================================================== */

function migrateLegacyProduction() {
  if (getSetting('migrated.legacy_production') === '1') return { done: false };

  const oldIssues = db.prepare('SELECT * FROM prod_issues ORDER BY id').all();
  const oldReceipts = db.prepare('SELECT * FROM prod_receipts ORDER BY id').all();

  let issues = 0;
  let receipts = 0;

  const tx = db.transaction(() => {
    /* ---- the old raw-material issues → documents of kind prod_issue ---- */
    for (const r of oldIssues) {
      const docNo = String(r.doc_no || '').trim() || nextDocNo('prod_issue', r.doc_date);
      rememberDocNo('prod_issue', docNo);
      const info = db.prepare(
        `INSERT INTO documents(kind,doc_no,external_no,doc_date,party_id,warehouse_id,dest_warehouse_id,invoice_value,notes)
         VALUES('prod_issue',?,?,?,?,?,?,?,?)`
      ).run(docNo, null, r.doc_date || db.prepare("SELECT date('now','localtime') AS d").get().d, null, r.warehouse_id || null, null, null, r.note || null);
      const docId = info.lastInsertRowid;
      db.prepare(
        `INSERT INTO doc_lines(document_id,item_id,warehouse_id,dest_warehouse_id,bucket,pieces,cartons,bags,cartons_part,bags_part,unit_count,unit_part,note,sign)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(docId, r.item_id, r.warehouse_id || null, null, 'good',
        int(r.pieces), int(r.cartons), 0, 0, 0, 0, 0, null, -1);
      /* the ledger rows follow the document */
      db.prepare("UPDATE stock_moves SET doc_type='prod_issue', doc_id=?, doc_no=? WHERE doc_type='issue' AND doc_id=?")
        .run(docId, docNo, r.id);
      db.prepare('DELETE FROM prod_issues WHERE id=?').run(r.id);
      issues++;
    }

    /* ---- the old production receipts → documents of kind prod_receipt ---- */
    for (const r of oldReceipts) {
      const docNo = String(r.doc_no || '').trim() || nextDocNo('prod_receipt', r.doc_date);
      rememberDocNo('prod_receipt', docNo);
      const info = db.prepare(
        `INSERT INTO documents(kind,doc_no,external_no,doc_date,party_id,warehouse_id,dest_warehouse_id,invoice_value,notes)
         VALUES('prod_receipt',?,?,?,?,?,?,?,?)`
      ).run(docNo, null, r.doc_date || db.prepare("SELECT date('now','localtime') AS d").get().d, null, null, null, null, null, r.note || null);
      const docId = info.lastInsertRowId;
      const lines = db.prepare('SELECT * FROM prod_receipt_lines WHERE receipt_id=? ORDER BY id').all(r.id);
      lines.forEach((l) => {
        const good = int(l.good);
        const defect = int(l.defect_cans) + int(l.defect_ampoules);
        if (good > 0) {
          db.prepare(
            `INSERT INTO doc_lines(document_id,item_id,warehouse_id,dest_warehouse_id,bucket,pieces,cartons,bags,cartons_part,bags_part,unit_count,unit_part,note,sign)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
          ).run(docId, l.item_id, null, null, 'good', good, 0, int(l.bags_used), 0, 0, 0, 0, null, 1);
        }
        if (defect > 0) {
          db.prepare(
            `INSERT INTO doc_lines(document_id,item_id,warehouse_id,dest_warehouse_id,bucket,pieces,cartons,bags,cartons_part,bags_part,unit_count,unit_part,note,sign)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
          ).run(docId, l.item_id, null, null, 'defect', defect, 0, 0, 0, 0, 0, 0, null, 1);
        }
      });
      db.prepare("UPDATE stock_moves SET doc_type='prod_receipt', doc_id=?, doc_no=? WHERE doc_type='receipt' AND doc_id=?")
        .run(docId, docNo, r.id);
      db.prepare("UPDATE stock_moves SET doc_id=?, doc_no=? WHERE doc_type='bags' AND doc_id=?")
        .run(docId, docNo, r.id);
      db.prepare('DELETE FROM prod_receipt_lines WHERE receipt_id=?').run(r.id);
      db.prepare('DELETE FROM prod_receipts WHERE id=?').run(r.id);
      receipts++;
    }
  });
  tx();

  setSetting('migrated.legacy_production', '1');
  return { done: true, issues, receipts };
}


/**
 * V8 — the converted records get OUR number.
 *
 * The old raw-material rows were numbered plainly («1», «2», «3»), which
 * does not sit beside the other documents. They receive the program's own
 * number (PRI-YYYY-0001 …) and the old number stays as the EXTERNAL number, so
 * the customer still recognises his own papers.
 */
function fixConvertedDocumentNumbers() {
  ['prod_issue', 'prod_receipt'].forEach((kind) => {
    const meta = DOC_KINDS[kind];
    if (!meta) return;
    const rows = db.prepare(
      `SELECT id, doc_no, doc_date FROM documents WHERE kind=? AND doc_no NOT LIKE ?`
    ).all(kind, `${meta.prefix}-%`);
    rows.forEach((d) => {
      const no = nextDocNo(kind, d.doc_date);
      rememberDocNo(kind, no);
      db.prepare(
        `UPDATE documents SET doc_no=?, external_no=COALESCE(NULLIF(TRIM(external_no),''),?) WHERE id=?`
      ).run(no, String(d.doc_no || '').trim() || null, d.id);
      db.prepare('UPDATE stock_moves SET doc_no=? WHERE doc_type=? AND doc_id=?').run(no, kind, d.id);
    });
    return rows.length;
  });
}


/**
 * V9 — the documents table learns the new kind «استلام خام عميل».
 *
 * SQLite cannot change a CHECK constraint, so the table is rebuilt the
 * documented way (see widenDocumentsV6): every row is copied WITH ITS ID,
 * so `doc_lines` and `stock_moves` keep pointing at the right row, and
 * the new columns (blowing_fee, batch_id) travel with it.
 */
function widenDocumentKindsV9() {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='documents'").get();
  if (!sql) return;
  if (sql.sql.includes("'tolling_in'")) return;

  const old = db.prepare('SELECT * FROM documents ORDER BY id').all();
  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  try {
    db.exec(`
      CREATE TABLE documents_v9 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('purchase','sale','sale_return','purchase_return','transfer','prod_receipt','prod_issue','gate_in','gate_out','adjustment','tolling_in')),
        doc_no TEXT NOT NULL,
        external_no TEXT,
        doc_date TEXT NOT NULL DEFAULT (date('now','localtime')),
        party_id INTEGER REFERENCES parties(id) ON DELETE RESTRICT,
        warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE RESTRICT,
        dest_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE RESTRICT,
        invoice_value TEXT,
        blowing_fee TEXT,
        batch_id INTEGER REFERENCES tolling_orders(id) ON DELETE SET NULL,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT
      );
    `);
    const ins = db.prepare(
      `INSERT INTO documents_v9 (id,kind,doc_no,external_no,doc_date,party_id,warehouse_id,
        dest_warehouse_id,invoice_value,blowing_fee,batch_id,notes,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    old.forEach((r) => ins.run(
      r.id, r.kind, r.doc_no, r.external_no, r.doc_date, r.party_id, r.warehouse_id,
      r.dest_warehouse_id, r.invoice_value, r.blowing_fee || null, r.batch_id || null,
      r.notes, r.created_at, r.updated_at != null ? r.updated_at : null
    ));
    db.exec('DROP TABLE documents; ALTER TABLE documents_v9 RENAME TO documents;');
  } finally {
    db.pragma('legacy_alter_table = OFF');
    db.pragma('foreign_keys = ON');
  }
  const broken = db.pragma('foreign_key_check');
  if (broken && broken.length) throw new Error('فشل توسيع أنواع المستندات: ' + JSON.stringify(broken));
}


/**
 * V9 — every batch becomes a document of the kind «استلام خام عميل».
 *
 * The batches used to live in a table of their own, with a form of their
 * own — that is why the customer could not edit them like the other
 * documents. Now each batch has a document in front of it: the same
 * editor, the same colours, the same lines with their bags and cartons.
 * Nothing is lost — the batch keeps its own row, and the document points
 * at it, so the other documents (the issue, the receipt, the invoice)
 * keep their link to the batch.
 */
function migrateBatchesToDocuments() {
  if (getSetting('migrated.batches_to_documents') === '1') return { done: false };
  const batches = db.prepare('SELECT * FROM tolling_orders ORDER BY id').all();
  let made = 0;

  const tx = db.transaction(() => {
    for (const b of batches) {
      const exists = db.prepare("SELECT id FROM documents WHERE kind='tolling_in' AND batch_id=?").get(b.id);
      if (exists) continue;
      const docNo = String(b.doc_no || '').trim() || nextDocNo('tolling_in', b.doc_date);
      const docDate = b.doc_date || db.prepare("SELECT date('now','localtime') AS d").get().d;
      rememberDocNo('tolling_in', docNo);
      const info = db.prepare(
        `INSERT INTO documents(kind,doc_no,external_no,doc_date,party_id,warehouse_id,dest_warehouse_id,invoice_value,blowing_fee,batch_id,notes)
         VALUES('tolling_in',?,?,?,?,?,?,?,?,?,?)`
      ).run(docNo, null, docDate,
        b.party_id, b.warehouse_id || null, null, null, null, b.id, b.note || null);
      const docId = info.lastInsertRowid;
      db.prepare(
        `INSERT INTO doc_lines(document_id,item_id,warehouse_id,dest_warehouse_id,bucket,pieces,cartons,bags,cartons_part,bags_part,unit_count,unit_part,note,sign)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(docId, b.raw_item_id, b.warehouse_id || null, null, 'good',
        int(b.pieces_in), 0, int(b.bags_in), 0, 0, 0, 0, null, 1);
      /* the ledger row of the batch follows its document */
      db.prepare("UPDATE stock_moves SET doc_type='tolling_in', doc_id=?, doc_no=? WHERE doc_type='tolling_in' AND doc_id=?")
        .run(docId, docNo, b.id);
      made++;
    }
  });
  tx();
  setSetting('migrated.batches_to_documents', '1');
  return { done: true, made };
}

function init(userDataDir) {
  const Database = require('better-sqlite3');
  fs.mkdirSync(userDataDir, { recursive: true });
  dbPath = path.join(userDataDir, 'sam.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  migrate();
  require('./smart-reports').initSmart(db);

  const version = Number(db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value || 0);
  if (version < 1) {
    db.prepare("INSERT INTO meta(key,value) VALUES('schema_version','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  }
  seedDefaults();
  ensureReadyTemplates();
  ensureFiscalOpeningMode();
  ensureFiscalPartyMode();
  ensureCurrentFiscalYear();
  return { path: dbPath };
}

/**
 * V13 — a year may open in one of two ways:
 *   carry → the opening balances come from the ledger (the old behaviour);
 *   zero  → the year starts at zero and the customer enters the stocktake.
 * An old database gains the column with the safe default.
 */
function ensureFiscalOpeningMode() {
  const cols = db.prepare('PRAGMA table_info(fiscal_years)').all().map((c) => c.name);
  if (!cols.includes('opening_mode')) {
    db.exec("ALTER TABLE fiscal_years ADD COLUMN opening_mode TEXT NOT NULL DEFAULT 'carry'");
  }
  const rollCols = db.prepare('PRAGMA table_info(fiscal_rollovers)').all().map((c) => c.name);
  if (!rollCols.includes('opening_mode')) {
    db.exec("ALTER TABLE fiscal_rollovers ADD COLUMN opening_mode TEXT NOT NULL DEFAULT 'carry'");
  }
}

/**
 * V34 — customer material may be carried into the new year independently
 * of the company's own stock: party_mode carry keeps it, zero resets it.
 * Old databases gain the column; rows created by an old rollover followed
 * opening_mode, so existing rows are backfilled from opening_mode.
 */
function ensureFiscalPartyMode() {
  const cols = db.prepare('PRAGMA table_info(fiscal_years)').all().map((c) => c.name);
  if (!cols.includes('party_mode')) {
    db.exec("ALTER TABLE fiscal_years ADD COLUMN party_mode TEXT NOT NULL DEFAULT 'carry'");
    db.exec("UPDATE fiscal_years SET party_mode=opening_mode WHERE opening_mode IN ('carry','zero')");
  }
  const rollCols = db.prepare('PRAGMA table_info(fiscal_rollovers)').all().map((c) => c.name);
  if (!rollCols.includes('party_mode')) {
    db.exec("ALTER TABLE fiscal_rollovers ADD COLUMN party_mode TEXT NOT NULL DEFAULT 'carry'");
    db.exec("UPDATE fiscal_rollovers SET party_mode=opening_mode WHERE opening_mode IN ('carry','zero')");
  }
}

/**
 * V10 — a new installation, or a profile created before fiscal years
 * existed, opens on a real current year instead of an empty page. It only
 * writes ONE row when there is no year at all — never overwrites a choice.
 */
function ensureCurrentFiscalYear() {
  const active = db.prepare('SELECT COUNT(*) AS n FROM fiscal_years WHERE is_active=1').get().n;
  if (active) return false;
  const latest = db.prepare('SELECT id FROM fiscal_years ORDER BY start_date DESC, id DESC LIMIT 1').get();
  if (latest) {
    db.prepare('UPDATE fiscal_years SET is_active=1 WHERE id=?').run(latest.id);
    return true;
  }
  const today = db.prepare("SELECT date('now','localtime') AS d").get().d;
  const year = today.slice(0, 4);
  db.prepare('INSERT INTO fiscal_years(name,start_date,end_date,is_active) VALUES(?,?,?,1)')
    .run(year, `${year}-01-01`, `${year}-12-31`);
  return true;
}

/** first run: one plain default warehouse so the opening-balance flow works.
 *  All warehouses are equal — the user adds/renames/deletes them freely. */
function seedDefaults() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM warehouses').get().c;
  if (count === 0) {
    db.prepare("INSERT INTO warehouses(code,name,kind,location,note) VALUES('W01','المخزن 1','sub','','مخزن افتراضي — لا يوجد مخزن رئيسي: سمّه أو احذفه وأضف مخازنك من شاشة المخازن')").run();
  }
}

/**
 * Release the file handle. Windows keeps a locked .db (and its -wal / -shm
 * siblings) until every connection is closed, so anything that wants to
 * delete or replace the data directory must call this first.
 */
function close() {
  if (!db) return false;
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch (e) { /* journal may already be gone */ }
  try {
    db.close();
  } catch (e) {
    console.warn('db close:', e.message);
    return false;
  }
  db = null;
  return true;
}

/**
 * Online backup via the SQLite backup API — safe to call while the app is
 * running, no need to close the connection first.
 *
 * V9 — the copy is FOLDED before it is handed over. The live database
 * works in WAL mode, and the backup API copies that mode into the new
 * file: the result says «wal» in its header, so SQLite expects a -wal
 * file beside it. The copy is therefore switched to the plain journal
 * mode, which makes it ONE self-contained file that opens anywhere — on a
 * USB stick, on the other computer, even on a read-only medium — without
 * needing a second file next to it.
 */
async function backupTo(filePath) {
  if (!db) throw new Error('قاعدة البيانات غير مفتوحة');
  try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch (e) { /* ignore */ }
  await db.backup(filePath);
  try {
    const Database = require('better-sqlite3');
    const copy = new Database(filePath);
    try { copy.pragma('journal_mode = DELETE'); } catch (e) { /* ignore */ }
    try { copy.close(); } catch (e) { /* ignore */ }
  } catch (e) { /* the file is written; the mode is a nicety */ }
  /* the copy must never carry the read-only mark to the other machine */
  try { require('./writable').unlockFile(filePath); } catch (e) { /* ignore */ }
  return { path: filePath, size: fs.statSync(filePath).size };
}

function dataDir() {
  return dbPath ? path.dirname(dbPath) : null;
}

function dbFile() {
  return dbPath;
}

/* ------------------------------------------------------------------ *
 * warehouses
 * ------------------------------------------------------------------ */

function listWarehouses() {
  return db.prepare(`
    SELECT w.*,
      (SELECT COUNT(DISTINCT m.item_id) FROM stock_moves m WHERE m.warehouse_id = w.id) AS item_count,
      (SELECT COALESCE(SUM(m.piece_delta),0) FROM stock_moves m WHERE m.warehouse_id = w.id) AS total_pieces
    FROM warehouses w
    ORDER BY w.id
  `).all();
}

/** compatibility helper: the first active warehouse. There is no "main"
 *  warehouse anymore — every warehouse is equal; this only gives callers a
 *  sensible default id. */
function getMainWarehouse() {
  return db.prepare('SELECT * FROM warehouses WHERE is_active=1 ORDER BY id LIMIT 1').get() || null;
}

function addWarehouse(w) {
  validateWarehouse(w);
  const info = db
    .prepare('INSERT INTO warehouses(code,name,kind,location,note,is_active) VALUES(?,?,?,?,?,?)')
    .run(w.code.trim(), w.name.trim(), 'sub', str(w.location), w.note || null, w.is_active === false ? 0 : 1);
  return getWarehouse(info.lastInsertRowid);
}

function updateWarehouse(id, w) {
  validateWarehouse(w);
  const current = getWarehouse(id);
  if (!current) throw new Error('المخزن غير موجود');
  db.prepare('UPDATE warehouses SET code=?, name=?, kind=?, location=?, note=?, is_active=? WHERE id=?').run(
    w.code.trim(), w.name.trim(), 'sub', str(w.location), w.note || null, w.is_active === false ? 0 : 1, id
  );
  return getWarehouse(id);
}

function getWarehouse(id) {
  return db.prepare('SELECT * FROM warehouses WHERE id=?').get(id) || null;
}

function warehouseImpact(id) {
  const moves = db.prepare('SELECT COUNT(*) AS c FROM stock_moves WHERE warehouse_id=?').get(id).c;
  const pieces = db.prepare('SELECT COALESCE(SUM(ABS(piece_delta)),0) AS p FROM stock_moves WHERE warehouse_id=?').get(id).p;
  return { moves, pieces };
}

function deleteWarehouse(id) {
  const impact = warehouseImpact(id);
  if (impact.moves > 0) {
    throw new Error(
      `لا يمكن حذف المخزن: لديه ${impact.moves} حركة مخزون بإجمالي ${impact.pieces} حبة عبر كل السنوات. ` +
      'المخزن كيان عام تتشاركه كل السنوات المالية — حركاتها السابقة تحتاجه في تقاريرها ولا يمكن فصله عنها. ' +
      'اتركه «موقوفاً» فلن يظهر في أي مستند أو شاشة جديدة.'
    );
  }
  db.prepare('DELETE FROM warehouses WHERE id=?').run(id);
  return true;
}

function validateWarehouse(w) {
  if (!w || !String(w.code || '').trim()) throw new Error('كود المخزن مطلوب');
  if (!String(w.name || '').trim()) throw new Error('اسم المخزن مطلوب');
}

/* ------------------------------------------------------------------ *
 * items
 * ------------------------------------------------------------------ */

const STOCK_SQL = `
  SELECT m.warehouse_id AS warehouseId, m.bucket AS bucket,
         COALESCE(SUM(m.piece_delta),0) AS pieces
  FROM stock_moves m
  WHERE m.item_id = ?
  GROUP BY m.warehouse_id, m.bucket
`;

const emptyBucket = () => ({ good: 0, defect: 0, total: 0 });

/** V4 has two buckets only — a legacy «held» row folds into «سليم» */
const normBucket = (b) => (b === 'held' ? 'good' : b);

/**
 * One warehouse, many hangars: the balance shown everywhere is the sum over
 * every location. `stockByWarehouse` is kept only for the optional breakdown.
 */
function attachStock(item) {
  const rows = db.prepare(STOCK_SQL).all(item.id);
  const byWh = {};
  const all = emptyBucket();
  for (const r of rows) {
    const bucket = normBucket(r.bucket);
    byWh[r.warehouseId] = byWh[r.warehouseId] || emptyBucket();
    byWh[r.warehouseId][bucket] = (byWh[r.warehouseId][bucket] || 0) + r.pieces;
    byWh[r.warehouseId].total += r.pieces;
    all[bucket] = (all[bucket] || 0) + r.pieces;
    all.total += r.pieces;
  }
  const alerts = [];
  if (all.good < item.min_good_alert) alerts.push('low-good');
  if (item.max_defect_alert > 0 && all.defect > item.max_defect_alert) alerts.push('high-defect');
  return {
    ...item,
    stockByWarehouse: byWh,
    mainStock: all,
    stock: all,
    totalPieces: all.total,
    alertLowGood: alerts.includes('low-good'),
    alertHighDefect: alerts.includes('high-defect')
  };
}

function listItems(search = '') {
  const like = `%${String(search).trim()}%`;
  const rows = db.prepare(
    `SELECT * FROM items
     WHERE (?='' OR code LIKE ? OR name LIKE ? OR IFNULL(category,'') LIKE ?)
     ORDER BY code`
  ).all(String(search).trim(), like, like, like);
  return rows.map(attachStock);
}

function getItem(id) {
  const row = db.prepare('SELECT * FROM items WHERE id=?').get(id);
  return row ? attachStock(row) : null;
}

function itemStock(id) {
  const item = getItem(id);
  if (!item) return null;
  const whs = listWarehouses();
  const rows = whs.map((w) => ({
    warehouseId: w.id,
    code: w.code,
    name: w.name,
    kind: w.kind,
    good: item.stockByWarehouse[w.id]?.good || 0,
    defect: item.stockByWarehouse[w.id]?.defect || 0
  }));
  return rows.filter((r) => r.good || r.defect);
}

/**
 * Create an item together with its opening balances.
 * balances = [{ warehouseId, good, defect, held }]
 */
function addItem(item, balances = []) {
  validateItem(item);
  const tx = db.transaction(() => {
    const info = db.prepare(
      `INSERT INTO items(code,name,base_unit,category,pieces_per_carton,pieces_per_bag,unit_label,unit_pieces,image,min_good_alert,max_defect_alert,is_active)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      item.code.trim(), item.name.trim(), item.base_unit?.trim() || 'حبة', item.category?.trim() || null,
      int(item.pieces_per_carton), int(item.pieces_per_bag),
      str(item.unit_label) || null, int(item.unit_pieces), str(item.image) || null,
      int(item.min_good_alert), int(item.max_defect_alert),
      item.is_active === false ? 0 : 1
    );
    const id = info.lastInsertRowid;
    rewriteYearOpening(id, balances);
    return id;
  });
  const id = tx();
  return getItem(id);
}

function updateItem(id, item, balances = null) {
  validateItem(item);
  const existing = db.prepare('SELECT id FROM items WHERE id=?').get(id);
  if (!existing) throw new Error('الصنف غير موجود');
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE items SET code=?, name=?, base_unit=?, category=?, pieces_per_carton=?, pieces_per_bag=?,
        unit_label=?, unit_pieces=?, image=?,
        min_good_alert=?, max_defect_alert=?, is_active=?, updated_at=datetime('now','localtime')
       WHERE id=?`
    ).run(
      item.code.trim(), item.name.trim(), item.base_unit?.trim() || 'حبة', item.category?.trim() || null,
      int(item.pieces_per_carton), int(item.pieces_per_bag),
      str(item.unit_label) || null, int(item.unit_pieces), str(item.image) || null,
      int(item.min_good_alert), int(item.max_defect_alert),
      item.is_active === false ? 0 : 1, id
    );
    if (balances) {
      // opening balances are re-stated as a set — inside the viewed year only
      rewriteYearOpening(id, balances);
    }
  });
  tx();
  return getItem(id);
}

function localToday() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * V38 — opening balances belong to ONE fiscal year, the viewed one:
 *   · the year's stocktake rows (dated on its first day) are the counted
 *     opening of a «بدون أرصدة» year and are NEVER touched here;
 *   · the editable part is written as «opening» rows dated inside the
 *     year, holding (entered − stocktake) so the year's opening equals
 *     exactly what the form showed.
 * Without fiscal years the legacy behaviour stays: every opening row of
 * the item is replaced.
 */
function rewriteYearOpening(itemId, balances) {
  const scope = viewYearScope();
  if (!scope) {
    db.prepare("DELETE FROM stock_moves WHERE item_id=? AND doc_type='opening'").run(itemId);
    writeOpening(itemId, balances);
    return;
  }
  const today = localToday();
  const moveDate = today < scope.from ? scope.from : (today > scope.to ? scope.to : today);
  const stocktake = db.prepare(
    `SELECT warehouse_id AS w, bucket, SUM(piece_delta) AS q
     FROM stock_moves WHERE item_id=? AND doc_type='stocktake' AND move_date=?
     GROUP BY warehouse_id, bucket`
  ).all(itemId, scope.from);
  const stMap = {};
  stocktake.forEach((r) => { (stMap[r.w] = stMap[r.w] || {})[r.bucket] = int(r.q); });
  const want = {};
  (balances || []).forEach((b) => {
    const w = int(b.warehouseId);
    if (!w) return;
    BUCKETS.forEach((k) => { const v = int(b[k]); if (v) (want[w] = want[w] || {})[k] = v; });
  });
  const whIds = new Set([...Object.keys(stMap).map(Number), ...Object.keys(want).map(Number)]);
  const deltas = [];
  whIds.forEach((w) => {
    const row = { warehouseId: w, good: 0, defect: 0 };
    let any = false;
    BUCKETS.forEach((k) => {
      const d = ((want[w] && want[w][k]) || 0) - ((stMap[w] && stMap[w][k]) || 0);
      row[k] = d;
      if (d) any = true;
    });
    if (any) deltas.push(row);
  });
  db.prepare("DELETE FROM stock_moves WHERE item_id=? AND doc_type='opening' AND move_date BETWEEN ? AND ?")
    .run(itemId, scope.from, scope.to);
  writeOpening(itemId, deltas, moveDate);
}

function writeOpening(itemId, balances, moveDate) {
  const ins = db.prepare(
    `INSERT INTO stock_moves(item_id,warehouse_id,bucket,piece_delta,carton_qty,bag_qty,doc_type,doc_no,note,move_date)
     VALUES(?,?,?,0,0,0,'opening',?,?,COALESCE(?,date('now','localtime')))`
  );
  const upd = db.prepare('UPDATE stock_moves SET piece_delta=? WHERE id=?');
  for (const b of balances || []) {
    const whId = int(b.warehouseId);
    if (!whId) continue;
    for (const bucket of BUCKETS) {
      const qty = int(b[bucket]);
      if (qty === 0) continue;
      const info = ins.run(itemId, whId, bucket, 'افتتاحي', 'رصيد افتتاحي', moveDate || null);
      upd.run(qty, info.lastInsertRowid);
    }
  }
}

/**
 * opening balances of the VIEWED fiscal year, keyed by warehouse id:
 * the year's stocktake rows (its counted opening) plus every «opening»
 * row dated inside it. Older years' openings stay in their own year.
 */
function openingBalances(itemId, opts) {
  const scope = viewYearScope(opts);
  const where = ["item_id=?", "doc_type IN ('opening','stocktake')"];
  const params = [itemId];
  if (scope) { where.push('move_date BETWEEN ? AND ?'); params.push(scope.from, scope.to); }
  const rows = db.prepare(
    `SELECT warehouse_id AS warehouseId, bucket, SUM(piece_delta) AS qty
     FROM stock_moves WHERE ${where.join(' AND ')}
     GROUP BY warehouse_id, bucket`
  ).all(...params);
  const map = {};
  for (const r of rows) {
    map[r.warehouseId] = map[r.warehouseId] || { good: 0, defect: 0 };
    map[r.warehouseId][r.bucket] = r.qty;
  }
  return map;
}

function deleteItemImpact(id) {
  const item = getItem(id);
  if (!item) return null;
  const moves = db.prepare('SELECT COUNT(*) AS c FROM stock_moves WHERE item_id=?').get(id).c;
  const lines = [];
  for (const [whId, s] of Object.entries(item.stockByWarehouse)) {
    const wh = getWarehouse(Number(whId));
    for (const bucket of BUCKETS) {
      if (s[bucket]) {
        lines.push({
          item: `${item.code} - ${item.name}`,
          wh: wh ? `${wh.name}` : '?',
          dir: s[bucket] > 0 ? 'خصم (عكس زيادة)' : 'إضافة (عكس خصم)',
          qty: `${s[bucket]} ${AR_BUCKET[bucket]}`
        });
      }
    }
  }
  return { item, moves, totalPieces: item.totalPieces, lines };
}

function deleteItem(id) {
  const impact = deleteItemImpact(id);
  if (!impact) throw new Error('الصنف غير موجود');
  db.prepare('DELETE FROM items WHERE id=?').run(id); // cascades to stock_moves
  return impact;
}

function validateItem(item) {
  if (!item || !String(item.code || '').trim()) throw new Error('كود الصنف مطلوب');
  if (!String(item.name || '').trim()) throw new Error('اسم الصنف مطلوب');
  for (const k of ['pieces_per_carton', 'pieces_per_bag', 'min_good_alert', 'max_defect_alert']) {
    const v = int(item[k]);
    if (v < 0) throw new Error('القيم الرقمية يجب أن تكون صفر أو أكبر');
  }
}

/* ------------------------------------------------------------------ *
 * parties — العملاء والموردون (جدول مستقل يُستخدم كقائمة منسدلة)
 * ------------------------------------------------------------------ */

const PARTY_TYPES = { customer: 'عميل', supplier: 'مورد', both: 'عميل ومورد' };

function listParties(search = '', type = '') {
  const like = `%${String(search).trim()}%`;
  return db.prepare(
    `SELECT p.*,
            (SELECT COUNT(DISTINCT m.doc_type || '-' || m.doc_id) FROM stock_moves m
              WHERE m.party_id = p.id AND m.doc_type NOT IN ('opening','reset','stocktake')) AS doc_count
     FROM parties p
     WHERE (?='' OR p.name LIKE ? OR IFNULL(p.phone,'') LIKE ? OR IFNULL(p.notes,'') LIKE ?)
       AND (?='' OR p.type = ? OR p.type = 'both')
     ORDER BY p.name`
  ).all(String(search).trim(), like, like, like, type || '', type || '');
}

function getParty(id) {
  return db.prepare('SELECT * FROM parties WHERE id=?').get(id) || null;
}

function addParty(p) {
  validateParty(p);
  const info = db.prepare('INSERT INTO parties(name,phone,type,notes,is_active) VALUES(?,?,?,?,?)')
    .run(p.name.trim(), str(p.phone), p.type, str(p.notes), p.is_active === false ? 0 : 1);
  return getParty(info.lastInsertRowid);
}

function updateParty(id, p) {
  validateParty(p);
  if (!getParty(id)) throw new Error('الطرف غير موجود');
  db.prepare(`UPDATE parties SET name=?, phone=?, type=?, notes=?, is_active=?,
              updated_at=datetime('now','localtime') WHERE id=?`)
    .run(p.name.trim(), str(p.phone), p.type, str(p.notes), p.is_active === false ? 0 : 1, id);
  return getParty(id);
}

function partyImpact(id) {
  const docs = db.prepare("SELECT COUNT(*) AS c FROM stock_moves WHERE party_id=? AND doc_type NOT IN ('opening','reset','stocktake')").get(id).c;
  return { party: getParty(id), docs };
}

function deleteParty(id) {
  const impact = partyImpact(id);
  if (!impact.party) throw new Error('الطرف غير موجود');
  if (impact.docs > 0) {
    throw new Error(
      `لا يمكن حذف «${impact.party.name}»: مرتبط بـ ${impact.docs} مستند عبر كل السنوات. ` +
      'الطرف كيان عام تتشاركه كل السنوات المالية — مستندات سنواتها السابقة تحتاجه في تقاريرها. ' +
      'اتركه «موقوفاً» فلن يظهر في أي منتقي جديد.'
    );
  }
  db.prepare('DELETE FROM parties WHERE id=?').run(id);
  return true;
}

function validateParty(p) {
  if (!p || !String(p.name || '').trim()) throw new Error('اسم العميل / المورد مطلوب');
  if (!PARTY_TYPES[p.type]) throw new Error('اختر نوعاً صحيحاً: عميل أو مورد أو كلاهما');
}

function str(v) {
  const s = String(v == null ? '' : v).trim();
  return s || null;
}

/* ------------------------------------------------------------------ *
 * moves
 * ------------------------------------------------------------------ */

function listRecentMoves(limit = 20, opts = {}) {
  const scope = viewYearScope(opts);
  return db.prepare(
    `SELECT m.*, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
            w.name AS warehouseName, w.kind AS warehouseKind
     FROM stock_moves m
     JOIN items i ON i.id = m.item_id
     JOIN warehouses w ON w.id = m.warehouse_id
     WHERE (? IS NULL OR m.move_date IS NULL OR m.move_date BETWEEN ? AND ?)
     ORDER BY m.id DESC LIMIT ?`
  ).all(scope ? scope.from : null, scope ? scope.from : null, scope ? scope.to : null, limit);
}

function moveDetail(id) {
  return db.prepare(
    `SELECT m.*, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
            w.name AS warehouseName
     FROM stock_moves m JOIN items i ON i.id=m.item_id JOIN warehouses w ON w.id=m.warehouse_id
     WHERE m.id=?`
  ).get(id) || null;
}

function deleteMove(id) {
  const m = moveDetail(id);
  if (!m) throw new Error('الحركة غير موجودة');
  db.prepare('DELETE FROM stock_moves WHERE id=?').run(id);
  return m;
}

/* ------------------------------------------------------------------ *
 * documents — المشتريات / المبيعات / المرتجعات / التحويلات
 * Every line writes stock_moves rows, so balances are always derived
 * from the ledger and a hard delete simply removes those rows again.
 *
 * V4 adds the movement documents that a real warehouse needs and that
 * were missing: the production receipt (inbound from the factory, with
 * an exit permit because the factory sits OUTSIDE the warehouse), the
 * gate notes (goods in / goods out of the site) and the stock
 * adjustment (the difference found while counting).
 * ------------------------------------------------------------------ */

const DOC_KINDS = {
  purchase: { ar: 'مشتريات', sign: 1, prefix: 'PUR', group: 'تجاري' },
  sale: { ar: 'مبيعات', sign: -1, prefix: 'SAL', group: 'تجاري' },
  sale_return: { ar: 'مرتجع مبيعات', sign: 1, prefix: 'SRT', group: 'تجاري' },
  purchase_return: { ar: 'مرتجع مشتريات', sign: -1, prefix: 'PRT', group: 'تجاري' },
  transfer: { ar: 'نقل بين المخازن', sign: 0, prefix: 'TRF', group: 'مستودع' },
  prod_receipt: { ar: 'استلام المنتج التام', sign: 1, prefix: 'PRC', group: 'مستودع' },
  prod_issue: { ar: 'صرف خام إلى الإنتاج', sign: -1, prefix: 'PRI', group: 'مستودع' },
  gate_in: { ar: 'إذن إدخال', sign: 1, prefix: 'GIN', group: 'بوابة' },
  gate_out: { ar: 'إذن خروج', sign: -1, prefix: 'GOT', group: 'بوابة' },
  adjustment: { ar: 'تسوية جرد', sign: 0, prefix: 'ADJ', group: 'مستودع' },
  tolling_in: { ar: 'استلام خام عميل', sign: 1, prefix: 'TOL', group: 'مستودع' }
};

/** kinds whose lines need a warehouse of their own (one warehouse per line) */
const DOC_PER_LINE_WH = ['prod_receipt', 'prod_issue', 'gate_in', 'gate_out', 'adjustment'];

/** every doc_type that can appear in stock_moves, including production rows */
const DOC_LABELS_ALL = {
  ...Object.fromEntries(Object.entries(DOC_KINDS).map(([k, v]) => [k, v.ar])),
  opening: 'رصيد افتتاحي',
  reset: 'تصفير بداية سنة',
  stocktake: 'رصيد جرد',
  issue: 'صرف إنتاج (سجل قديم)',
  receipt: 'استلام إنتاج (سجل قديم)',
  bags: 'أكياس مستخدمة',
  tolling_in: 'استلام نفخ للغير',
  tolling_out: 'إصدار نفخ للغير',
  scrap: 'هدر نفخ للغير'
};

/**
 * The highest number this kind received in the requested period. A deleted document never
 * frees its number: the paper of the warehouse and the ledger must never
 * disagree about which number belongs to what. The number is therefore
 * remembered in `meta`, not only read from the rows that still exist.
 */
function docNoMax(kind, year) {
  const meta = DOC_KINDS[kind];
  if (!meta) return 0;
  const targetYear = String(year || new Date().getFullYear());
  let max = 0;
  const rows = db.prepare('SELECT doc_no FROM documents WHERE kind=?').all(kind);
  if (kind === 'tolling_in') rows.push(...db.prepare('SELECT doc_no FROM tolling_orders').all());
  rows.forEach((r) => {
    const parts = internalNoParts(r.doc_no, kind);
    const n = parts && parts.year === targetYear ? parts.sequence : 0;
    if (n > max) max = n;
  });
  const remembered = Number(
    (db.prepare('SELECT value FROM meta WHERE key=?').get(`docno_max:${kind}:${targetYear}`) || {}).value || 0
  );
  return Math.max(max, remembered || 0);
}

/** remember that this number has been issued, so it is never issued twice */
function rememberDocNo(kind, no) {
  const parts = internalNoParts(no, kind);
  if (!parts || !parts.sequence) return;
  const key = parts.year ? `docno_max:${kind}:${parts.year}` : `docno_max:${kind}`;
  const n = parts.sequence;
  const cur = Number((db.prepare('SELECT value FROM meta WHERE key=?').get(key) || {}).value || 0);
  if (n <= cur) return;
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(n));
}

/**
 * The next number of this kind and period. Calendar years use YYYY; a
 * non-calendar fiscal year uses its start date as YYYYMMDD.
 *
 * The number comes from the HIGHEST sequence ever used by this kind and
 * period, never from the number of rows: deleting a document must not make
 * its number available again.
 */
function nextDocNo(kind, docDate) {
  const meta = DOC_KINDS[kind];
  if (!meta) throw new Error('نوع المستند غير صالح');
  const date = validIsoDate(docDate) ? docDate : db.prepare("SELECT date('now','localtime') AS d").get().d;
  const fiscal = db.prepare('SELECT start_date,end_date FROM fiscal_years WHERE start_date<=? AND end_date>=?').get(date, date);
  const calendarYear = date.slice(0, 4);
  const calendarPeriod = fiscal && fiscal.start_date === `${calendarYear}-01-01` && fiscal.end_date === `${calendarYear}-12-31`;
  const year = fiscal && !calendarPeriod ? fiscal.start_date.replace(/-/g, '') : calendarYear;
  let n = docNoMax(kind, year) + 1;
  const exists = kind === 'tolling_in'
    ? db.prepare('SELECT 1 FROM documents WHERE doc_no=? UNION ALL SELECT 1 FROM tolling_orders WHERE doc_no=? LIMIT 1')
    : db.prepare('SELECT 1 FROM documents WHERE doc_no=?');
  let candidate = `${meta.prefix}-${year}-${String(n).padStart(4, '0')}`;
  while (kind === 'tolling_in' ? exists.get(candidate, candidate) : exists.get(candidate)) {
    n += 1;
    candidate = `${meta.prefix}-${year}-${String(n).padStart(4, '0')}`;
  }
  return candidate;
}

/**
 * Available pieces of an item in ONE bucket, summed over every hangar — that
 * is the real balance, because the system has a single warehouse.
 * Optionally ignores one document so an edit sees the pre-edit state.
 */
function availablePieces(itemId, bucket, ignoreDocId) {
  const row = db.prepare(
    `SELECT COALESCE(SUM(piece_delta),0) AS p FROM stock_moves
     WHERE item_id=? AND bucket=? AND (? IS NULL OR NOT (doc_type<>'opening' AND doc_id=?))`
  ).get(itemId, bucket, ignoreDocId || null, ignoreDocId || null);
  return row.p;
}

/** same number, split per hangar — the optional breakdown */
function availableByLocation(itemId, bucket, ignoreDocId) {
  return db.prepare(
    `SELECT m.warehouse_id AS warehouseId, w.name AS warehouseName, w.code AS warehouseCode,
            w.kind AS warehouseKind, COALESCE(SUM(m.piece_delta),0) AS pieces
     FROM stock_moves m JOIN warehouses w ON w.id = m.warehouse_id
     WHERE m.item_id=? AND m.bucket=? AND (? IS NULL OR NOT (m.doc_type<>'opening' AND m.doc_id=?))
     GROUP BY m.warehouse_id, w.name, w.code, w.kind
     ORDER BY w.name`
  ).all(itemId, bucket, ignoreDocId || null, ignoreDocId || null);
}

function validateDocument(payload) {
  const meta = DOC_KINDS[payload.kind];
  if (!meta) throw new Error('نوع المستند غير صالح');
  if (!payload.doc_date) throw new Error('تاريخ المستند مطلوب');
  if (payload.kind === 'transfer') {
    if (!payload.warehouse_id || !payload.dest_warehouse_id) throw new Error('اختر مخزن المصدر ومخزن الوجهة');
    if (Number(payload.warehouse_id) === Number(payload.dest_warehouse_id)) throw new Error('لا يمكن النقل إلى نفس المخزن');
  } else {
    if (payload.kind === 'sale' || payload.kind === 'purchase') {
      if (!payload.party_id) throw new Error('اختر العميل / المورد من القائمة');
    }
  }
  // blank rows are allowed in the grid but never saved
  const raw = payload.lines || [];
  const filled = raw.filter((l) => l.item_id || int(l.pieces) > 0);
  if (!filled.length) throw new Error('أضف سطراً واحداً على الأقل (صنف + كمية)');
  for (const l of filled) {
    const at = raw.indexOf(l) + 1;
    if (!l.item_id) throw new Error(`اختر الصنف في السطر ${at}`);
    if (int(l.pieces) <= 0) throw new Error(`كمية الحبة في السطر ${at} يجب أن تكون أكبر من صفر`);
    if (!BUCKETS.includes(l.bucket || 'good')) throw new Error(`حالة غير صالحة في السطر ${at}`);
    if (payload.kind === 'adjustment' && int(l.sign) !== 1 && int(l.sign) !== -1) {
      throw new Error(`حدد اتجاه السطر ${at}: زيادة (1) أو عجز (-1)`);
    }
  }
  payload.lines = filled;
  return meta;
}

/**
 * The two numbers of a document:
 *   · doc_no      — ours. Generated, unique, and it never changes once the
 *                   document exists (an edit keeps the number it was given).
 *   · external_no — the user's own number, from the paper that came from
 *                   another system. It may repeat: it belongs to them.
 *
 * An old caller that still sends its number in `doc_no` is not broken: the
 * number is kept as the external one, and the document receives a fresh
 * internal number.
 */
function resolveDocNumbers(payload, id) {
  const given = String(payload.doc_no == null ? '' : payload.doc_no).trim();
  const givenExt = String(payload.external_no == null ? '' : payload.external_no).trim();

  if (id) {
    const cur = db.prepare('SELECT doc_no, external_no FROM documents WHERE id=?').get(id);
    const docNo = cur ? cur.doc_no : nextDocNo(payload.kind, payload.doc_date);
    const externalNo = payload.external_no === undefined
      ? (cur ? cur.external_no : null)
      : (givenExt || null);
    return { docNo, externalNo };
  }

  const free = db.prepare('SELECT 1 FROM documents WHERE doc_no=?');
  if (given && isInternalNo(given, payload.kind) && !free.get(given)) {
    return { docNo: given, externalNo: givenExt || null };
  }
  return { docNo: nextDocNo(payload.kind, payload.doc_date), externalNo: givenExt || given || null };
}

/**
 * Create or update a document.
 * payload = { id?, kind, doc_no, external_no, doc_date, party_id, warehouse_id,
 *             dest_warehouse_id, invoice_value, notes,
 *             lines:[{ item_id, bucket, pieces, cartons, bags, note }] }
 *
 * `doc_no` is OUR number: generated here, never repeated, and it never
 * changes once the document exists. `external_no` is the number of the
 * paper that came from another system — the only one the user types.
 */
function saveDocument(payload) {
  payload = { ...(payload || {}) };
  const id = int(payload.id) || null;
  const current = id ? db.prepare('SELECT doc_date FROM documents WHERE id=?').get(id) : null;
  if (id && !current) throw new Error('المستند غير موجود');
  if (id && (payload.doc_date == null || String(payload.doc_date).trim() === '')) {
    payload.doc_date = current.doc_date;
  }
  const meta = validateDocument(payload);
  const savedWarnings = {};

  /* V7 — the tolling batch this document belongs to. A document that
     carries a batch is about the customer's material, so its movements
     belong to that customer (is_customer = 1) and the stock stays
     flagged as the customer's until it is delivered. */
  let batchId = int(payload.batch_id) || null;
  if (batchId && !getTollingBatch(batchId)) throw new Error('دفعة العميل غير موجودة');

  /* V9 — the document «استلام خام عميل» carries its batch: the batch is
     created BEFORE the movements, so the material of the customer is marked
     as HIS (is_customer = 1) from the very first line */
  if (payload.kind === 'tolling_in' && !batchId) {
    const first = (payload.lines || [])[0] || {};
    const bInfo = db.prepare(
      `INSERT INTO tolling_orders(doc_no,doc_date,party_id,raw_item_id,warehouse_id,pieces_in,bags_in,note)
       VALUES(?,?,?,?,?,?,?,?)`
    ).run(String(payload.doc_no || '').trim() || nextDocNo('tolling_in', payload.doc_date), payload.doc_date,
      int(payload.party_id) || null, int(first.item_id) || null, int(first.warehouse_id) || null,
      int(first.pieces) || 0, int(first.bags) || 0, str(payload.notes) || null);
    batchId = bInfo.lastInsertRowid;
  }
  const batch = batchId ? getTollingBatch(batchId) : null;

  const tx = db.transaction(() => {
    if (id) {
      // drop the old ledger rows first so availability checks see the pre-edit state
      db.prepare("DELETE FROM stock_moves WHERE doc_id=? AND doc_type<>'opening'").run(id);
      db.prepare("DELETE FROM scrap_movements WHERE doc_id=? AND doc_type='prod_receipt'").run(id);
      db.prepare('DELETE FROM doc_lines WHERE document_id=?').run(id);
    }

    /* the numbers are decided ONCE — computing them again after the insert
       would hand the ledger rows a different number than the document */
    const numbers = resolveDocNumbers(payload, id);
    rememberDocNo(payload.kind, numbers.docNo);

    let docId = id;
    if (docId) {
      db.prepare(
        `UPDATE documents SET kind=?, doc_no=?, external_no=?, doc_date=?, party_id=?, warehouse_id=?, dest_warehouse_id=?,
         invoice_value=?, blowing_fee=?, batch_id=?, notes=?, updated_at=datetime('now','localtime') WHERE id=?`
      ).run(
        payload.kind, numbers.docNo, numbers.externalNo, payload.doc_date,
        int(payload.party_id) || null, int(payload.warehouse_id) || null, int(payload.dest_warehouse_id) || null,
        (payload.invoice_value == null ? '' : String(payload.invoice_value)).trim() || null,
        (payload.blowing_fee == null ? '' : String(payload.blowing_fee)).trim() || null,
        batchId,
        (payload.notes || '').trim() || null, docId
      );
    } else {
      const info = db.prepare(
        `INSERT INTO documents(kind,doc_no,external_no,doc_date,party_id,warehouse_id,dest_warehouse_id,invoice_value,blowing_fee,batch_id,notes)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        payload.kind, numbers.docNo, numbers.externalNo, payload.doc_date,
        int(payload.party_id) || null, int(payload.warehouse_id) || null, int(payload.dest_warehouse_id) || null,
        (payload.invoice_value == null ? '' : String(payload.invoice_value)).trim() || null,
        (payload.blowing_fee == null ? '' : String(payload.blowing_fee)).trim() || null,
        batchId,
        (payload.notes || '').trim() || null
      );
      docId = info.lastInsertRowid;
    }

    const insLine = db.prepare(
      `INSERT INTO doc_lines(document_id,item_id,warehouse_id,dest_warehouse_id,bucket,pieces,cartons,bags,
        cartons_part,bags_part,unit_count,unit_part,note,sign)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    const warnings = [];
    const insMove = db.prepare(
      `INSERT INTO stock_moves(item_id,warehouse_id,bucket,piece_delta,carton_qty,bag_qty,doc_type,doc_id,doc_no,party_id,is_customer,note,move_date)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    /* a document of a batch carries the customer's name — the material is
       ours to store, but it belongs to the customer */
    const moveParty = batch ? batch.party_id : (int(payload.party_id) || null);
    const moveCustomer = batch ? 1 : 0;

    for (const l of payload.lines) {
      const itemId = int(l.item_id);
      const bucket = l.bucket || 'good';
      const pieces = int(l.pieces);
      const cartons = int(l.cartons);
      const bags = int(l.bags);
      const item = db.prepare('SELECT code,name,base_unit FROM items WHERE id=?').get(itemId);
      if (!item) throw new Error('أحد الأصناف غير موجود');

      if (payload.kind === 'transfer') {
        const src = int(l.warehouse_id || payload.warehouse_id);
        const dst = int(l.dest_warehouse_id || payload.dest_warehouse_id);
        const here = availableInLocation(itemId, src, bucket, docId);
        if (pieces > here) {
          warnings.push(`«${item.name}» في ${whName(src)} ${here} ${item.base_unit} فقط، والمخزن سيتجاوز الحد إلى ${here - pieces}.`);
        }
        insLine.run(docId, itemId, src, dst, bucket, pieces, cartons, bags,
          int(l.cartons_part), int(l.bags_part), int(l.unit_count), int(l.unit_part), l.note || null, -1);
        insMove.run(itemId, src, bucket, -pieces, cartons, bags, payload.kind, docId, numbers.docNo, moveParty, moveCustomer, l.note || 'نقل صادر', payload.doc_date);
        insMove.run(itemId, dst, bucket, pieces, cartons, bags, payload.kind, docId, numbers.docNo, moveParty, moveCustomer, l.note || 'نقل وارد', payload.doc_date);
      } else {
        const wh = int(l.warehouse_id || payload.warehouse_id) || null;
        if (!wh) throw new Error(`اختر المخزن للسطر ${payload.lines.indexOf(l) + 1}`);
        // the movement documents always carry their own warehouse per line —
        // there is no header-level default to fall back on
        if (DOC_PER_LINE_WH.includes(payload.kind) && !int(l.warehouse_id)) {
          throw new Error(`اختر مخزن السطر ${payload.lines.indexOf(l) + 1} — كل سطر يذهب إلى مخزنه`);
        }
        // a stock adjustment carries its own direction per line (surplus / shortage)
        const sign = payload.kind === 'adjustment' ? int(l.sign) : meta.sign;
        if (sign < 0) {
          const avail = availableInLocation(itemId, wh, bucket, docId);
          if (pieces > avail) {
            warnings.push(`رصيد «${item.name}» في ${whName(wh)} ${avail} ${item.base_unit} فقط والإصدار ${pieces} — الرصيد بعد الحفظ ${avail - pieces}.`);
          }
        }
        insLine.run(docId, itemId, wh, null, bucket, pieces, cartons, bags,
          int(l.cartons_part), int(l.bags_part), int(l.unit_count), int(l.unit_part), l.note || null, sign);
        insMove.run(itemId, wh, bucket, sign * pieces, cartons, bags, payload.kind, docId, numbers.docNo,
          moveParty, moveCustomer, l.note || null, payload.doc_date);
      }
    }
    /* the batch follows its document — the pieces, the warehouse and the
       customer of the document are the batch's */
    if (payload.kind === 'tolling_in' && batchId) {
      const first = payload.lines[0] || {};
      db.prepare(
        `UPDATE tolling_orders SET doc_no=?, doc_date=?, party_id=?, raw_item_id=?, warehouse_id=?,
         pieces_in=?, bags_in=?, note=?, updated_at=datetime('now','localtime') WHERE id=?`
      ).run(numbers.docNo, payload.doc_date, int(payload.party_id) || null,
        int(first.item_id) || null, int(first.warehouse_id) || null,
        int(first.pieces) || 0, int(first.bags) || 0, str(payload.notes) || null, batchId);
    }
    if (payload.kind === 'prod_receipt' && batchId) {
      for (const l of payload.lines) {
        if ((l.bucket || 'good') !== 'defect' || int(l.pieces) <= 0) continue;
        db.prepare(
          `INSERT INTO scrap_movements(source,is_customer,party_id,item_id,warehouse_id,pieces,bucket,doc_type,doc_id,doc_no,note)
           VALUES('tolling',1,?,?,?,?,?,'prod_receipt',?,?,?)`
        ).run(batch.party_id, int(l.item_id), int(l.warehouse_id || payload.warehouse_id) || null,
          int(l.pieces), 'defect', docId, numbers.docNo, str(l.note) || 'تالف نفخ للغير');
      }
    }
    savedWarnings[docId] = warnings;
    return docId;
  });

  const newId = tx();
  const doc = getDocument(newId);
  const warnings = savedWarnings[newId] || [];
  delete savedWarnings[newId];
  if (warnings.length) doc.warnings = warnings;
  return doc;
}

/** balance of one bucket inside one hangar (used for the optional breakdown) */
function availableInLocation(itemId, warehouseId, bucket, ignoreDocId) {
  const row = db.prepare(
    `SELECT COALESCE(SUM(piece_delta),0) AS p FROM stock_moves
     WHERE item_id=? AND warehouse_id=? AND bucket=? AND (? IS NULL OR NOT (doc_type<>'opening' AND doc_id=?))`
  ).get(itemId, warehouseId, bucket, ignoreDocId || null, ignoreDocId || null);
  return row.p;
}

function getDocument(id) {
  const head = db.prepare(
    `SELECT d.*, p.name AS partyName, p.type AS partyType,
            w.name AS warehouseName, w.code AS warehouseCode,
            dw.name AS destWarehouseName
     FROM documents d
     LEFT JOIN parties p ON p.id = d.party_id
     LEFT JOIN warehouses w ON w.id = d.warehouse_id
     LEFT JOIN warehouses dw ON dw.id = d.dest_warehouse_id
     WHERE d.id=?`
  ).get(id);
  if (!head) return null;
  head.kindAr = DOC_KINDS[head.kind] ? DOC_KINDS[head.kind].ar : head.kind;
  const lines = db.prepare(
    `SELECT l.*, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
            i.pieces_per_carton AS perCarton, i.pieces_per_bag AS perBag,
            i.unit_label AS unitLabel, i.unit_pieces AS perUnit, i.image AS itemImage,
            w.name AS warehouseName, w.code AS warehouseCode, w.location AS warehouseLocation,
            dw.name AS destWarehouseName, dw.code AS destWarehouseCode, dw.location AS destWarehouseLocation
     FROM doc_lines l
     JOIN items i ON i.id = l.item_id
     LEFT JOIN warehouses w ON w.id = l.warehouse_id
     LEFT JOIN warehouses dw ON dw.id = l.dest_warehouse_id
     WHERE l.document_id=? ORDER BY l.id`
  ).all(id);
  return { ...head, lines, totalPieces: lines.reduce((a, l) => a + int(l.pieces), 0) };
}

function listDocuments(filter = {}) {
  const kind = filter.kind || '';
  const search = `%${String(filter.search || '').trim()}%`;
  /* V38 — scoped to the viewed fiscal year: a rolled year shows only its own
     documents; pass allYears/yearId to look outside it */
  const scope = viewYearScope(filter);
  const rows = db.prepare(
    `SELECT d.*, p.name AS partyName, w.name AS warehouseName, dw.name AS destWarehouseName,
            (SELECT GROUP_CONCAT(DISTINCT iw.name)
               FROM doc_lines l JOIN warehouses iw ON iw.id = l.warehouse_id
              WHERE l.document_id = d.id) AS warehouseNames,
            (SELECT GROUP_CONCAT(DISTINCT idw.name)
               FROM doc_lines l JOIN warehouses idw ON idw.id = l.dest_warehouse_id
              WHERE l.document_id = d.id) AS destWarehouseNames,
            (SELECT COALESCE(SUM(l.pieces),0) FROM doc_lines l WHERE l.document_id=d.id) AS totalPieces,
            (SELECT COUNT(*) FROM doc_lines l WHERE l.document_id=d.id) AS lineCount
     FROM documents d
     LEFT JOIN parties p ON p.id=d.party_id
     LEFT JOIN warehouses w ON w.id=d.warehouse_id
     LEFT JOIN warehouses dw ON dw.id=d.dest_warehouse_id
     WHERE (?='' OR d.kind=?)
       AND (?='' OR d.doc_no LIKE ? OR IFNULL(d.external_no,'') LIKE ? OR IFNULL(p.name,'') LIKE ? OR IFNULL(d.invoice_value,'') LIKE ?)
       AND (? IS NULL OR (d.doc_date IS NULL OR d.doc_date BETWEEN ? AND ?))
     ORDER BY COALESCE(NULLIF(TRIM(d.external_no),''), d.doc_no) COLLATE NOCASE, d.doc_date, d.id
     LIMIT ?`
  ).all(kind, kind, search.slice(1), search, search, search, search,
    scope ? scope.from : null, scope ? scope.from : null, scope ? scope.to : null,
    int(filter.limit) || 300);
  return rows.map((r) => ({ ...r, kindAr: DOC_KINDS[r.kind] ? DOC_KINDS[r.kind].ar : r.kind }));
}

/**
 * سندات استلام الإنتاج — the production receipts as documents.
 * The production screen lists them next to the documentation reports, so
 * the user sees both halves of the same story: what entered the stock and
 * what was only written down.
 */
function listProdReceipts(limit = 200, opts = {}) {
  return listDocuments({ kind: 'prod_receipt', limit: int(limit) || 200, ...opts });
}

/** the vouchers that handed goods over to the factory — the mirror image
    of «سند استلام الإنتاج»: they take the pieces OUT of the warehouse */
function listProdIssues(limit = 200, opts = {}) {
  return listDocuments({ kind: 'prod_issue', limit: int(limit) || 200, ...opts });
}

/** how many documents of each kind — the launcher on the operations screen
    puts the number beside every kind, so the user sees where the work is */
function documentKindCounts(filter = {}) {
  const scope = viewYearScope(filter);
  const rows = db.prepare(
    `SELECT kind, COUNT(*) AS n FROM documents
     WHERE (? IS NULL OR doc_date IS NULL OR doc_date BETWEEN ? AND ?)
     GROUP BY kind`
  ).all(scope ? scope.from : null, scope ? scope.from : null, scope ? scope.to : null);
  const out = {};
  rows.forEach((r) => { out[r.kind] = Number(r.n) || 0; });
  return out;
}

/** what will be reverted if this document is hard-deleted */
function documentImpact(id) {
  const doc = getDocument(id);
  if (!doc) return null;
  const kindMeta = DOC_KINDS[doc.kind] || { sign: 0 };
  // the ledger rows carry the real direction, so an adjustment (whose
  // direction differs per line) is described exactly as it will be undone
  const moves = db.prepare(
    `SELECT m.item_id AS itemId, i.code AS itemCode, i.name AS itemName,
            m.warehouse_id AS warehouseId, w.name AS warehouseName,
            m.bucket AS bucket, m.piece_delta AS delta, m.note AS note
     FROM stock_moves m
     JOIN items i ON i.id = m.item_id
     LEFT JOIN warehouses w ON w.id = m.warehouse_id
     WHERE m.doc_id=? AND m.doc_type=? ORDER BY m.id`
  ).all(id, doc.kind);

  if (moves.length) {
    const lines = moves.map((m) => ({
      item: `${m.itemCode} — ${m.itemName}`,
      wh: m.warehouseName || '—',
      dir: m.delta < 0 ? 'إضافة (عكس الخصم)' : 'خصم (عكس الزيادة)',
      qty: `${Math.abs(m.delta)} ${AR_BUCKET[m.bucket] || m.bucket}`
    }));
    return { doc, lines, totalPieces: doc.totalPieces };
  }

  const lines = doc.lines.map((l) => {
    const out = kindMeta.sign < 0;
    if (doc.kind === 'transfer') {
      return { item: `${l.itemCode} — ${l.itemName}`, wh: l.warehouseName, dir: 'إضافة (عكس الصادر)', qty: `${l.pieces} ${AR_BUCKET[l.bucket]}`, extra: l.destWarehouseName };
    }
    return {
      item: `${l.itemCode} — ${l.itemName}`,
      wh: l.warehouseName,
      dir: out ? 'إضافة (عكس الخصم)' : 'خصم (عكس الإضافة)',
      qty: `${l.pieces} ${AR_BUCKET[l.bucket]}`
    };
  });
  return { doc, lines, totalPieces: doc.totalPieces };
}

function deleteDocument(id) {
  const impact = documentImpact(id);
  if (!impact) throw new Error('المستند غير موجود');
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM scrap_movements WHERE doc_id=? AND doc_type='prod_receipt'").run(id);
    db.prepare("DELETE FROM stock_moves WHERE doc_id=? AND doc_type<>'opening'").run(id);
    db.prepare('DELETE FROM doc_lines WHERE document_id=?').run(id);
    db.prepare('DELETE FROM documents WHERE id=?').run(id);
  });
  tx();
  return impact;
}

function gatePass(id) {
  const doc = getDocument(id);
  if (!doc) throw new Error('المستند غير موجود');
  return doc;
}

/* ------------------------------------------------------------------ *
 * users — admin (full) and user (restricted per screen + per action)
 * ------------------------------------------------------------------ */

const ALL_SCREENS = ['dashboard', 'items', 'warehouses', 'parties', 'transactions', 'production', 'reports', 'fiscal', 'settings'];
const ALL_PERMS = ['view', 'add', 'edit', 'delete'];

function rowToUser(r) {
  if (!r) return null;
  let screens = null;
  let perms = null;
  try { screens = r.screens ? JSON.parse(r.screens) : null; } catch (e) { screens = null; }
  try { perms = r.perms ? JSON.parse(r.perms) : null; } catch (e) { perms = null; }
  return {
    ...r,
    is_active: !!r.is_active,
    screens: screens || ALL_SCREENS.slice(),
    perms: perms || { view: true, add: true, edit: true, delete: true }
  };
}

function listUsers() {
  return db.prepare('SELECT * FROM users ORDER BY (role=\'admin\') DESC, username').all().map(rowToUser);
}

function getUser(id) {
  return rowToUser(db.prepare('SELECT * FROM users WHERE id=?').get(id));
}

function getUserByUsername(username) {
  return rowToUser(db.prepare('SELECT * FROM users WHERE username=?').get(String(username || '').trim().toLowerCase()));
}

function addUser(payload, credentials) {
  const username = String(payload.username || '').trim().toLowerCase();
  if (!username) throw new Error('اسم المستخدم مطلوب');
  if (!credentials || !credentials.hash) throw new Error('كلمة المرور مطلوبة');
  if (getUserByUsername(username)) throw new Error(`اسم المستخدم «${username}» مستخدم بالفعل`);
  const role = payload.role === 'admin' ? 'admin' : 'user';
  const info = db.prepare(
    `INSERT INTO users(username, full_name, salt, password_hash, role, is_active, screens, perms)
     VALUES(?,?,?,?,?,?,?,?)`
  ).run(username, str(payload.full_name), credentials.salt, credentials.hash, role,
    payload.is_active === false ? 0 : 1,
    JSON.stringify(role === 'admin' ? ALL_SCREENS : (payload.screens || [])),
    JSON.stringify(role === 'admin' ? { view: true, add: true, edit: true, delete: true } : (payload.perms || {})));
  return getUser(info.lastInsertRowid);
}

function updateUser(id, payload, credentials) {
  const existing = getUser(id);
  if (!existing) throw new Error('المستخدم غير موجود');
  const username = String(payload.username || existing.username).trim().toLowerCase();
  const clash = getUserByUsername(username);
  if (clash && clash.id !== id) throw new Error('اسم المستخدم مستخدم لشخص آخر');
  const role = payload.role === 'admin' ? 'admin' : 'user';
  db.prepare(
    `UPDATE users SET username=?, full_name=?, role=?, is_active=?, screens=?, perms=?,
     salt=COALESCE(?, salt), password_hash=COALESCE(?, password_hash) WHERE id=?`
  ).run(username, str(payload.full_name), role, payload.is_active === false ? 0 : 1,
    JSON.stringify(role === 'admin' ? ALL_SCREENS : (payload.screens || [])),
    JSON.stringify(role === 'admin' ? { view: true, add: true, edit: true, delete: true } : (payload.perms || {})),
    credentials ? credentials.salt : null, credentials ? credentials.hash : null, id);
  return getUser(id);
}

function deleteUser(id) {
  const u = getUser(id);
  if (!u) throw new Error('المستخدم غير موجود');
  const admins = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role='admin' AND is_active=1").get().c;
  if (u.role === 'admin' && admins <= 1) throw new Error('لا يمكن حذف آخر مدير نشط في النظام');
  db.prepare('DELETE FROM users WHERE id=?').run(id);
  return true;
}

function touchLogin(id) {
  db.prepare("UPDATE users SET last_login=datetime('now','localtime') WHERE id=?").run(id);
}

function userCount() {
  return db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
}

/* ------------------------------------------------------------------ *
 * settings + production routing
 * ------------------------------------------------------------------ */

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return row ? row.value : fallback;
}

function printTemplatesList() {
  return db.prepare('SELECT * FROM print_templates ORDER BY name COLLATE NOCASE').all().map((row) => ({
    id: row.id,
    name: row.name,
    title: row.title,
    subtitle: row.subtitle,
    columns: JSON.parse(row.columns_json),
    rowCount: row.row_count,
    landscape: !!row.landscape,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));
}

function printTemplateSave(payload) {
  const p = payload || {};
  const name = String(p.name || '').trim();
  const title = String(p.title || '').trim();
  const subtitle = String(p.subtitle || '').trim();
  const columns = Array.isArray(p.columns)
    ? p.columns.map((column) => String(column || '').trim()).filter(Boolean)
    : [];
  const rowCount = Number(p.rowCount);
  if (!name || name.length > 80) throw new Error('اسم القالب مطلوب وبحد أقصى 80 حرفاً');
  if (!title || title.length > 120) throw new Error('عنوان النموذج مطلوب وبحد أقصى 120 حرفاً');
  if (subtitle.length > 200) throw new Error('الوصف الإضافي يجب ألا يتجاوز 200 حرف');
  if (columns.length < 1 || columns.length > 14 || columns.some((column) => column.length > 60)) {
    throw new Error('أدخل من عمود إلى 14 عموداً، وبحد أقصى 60 حرفاً لاسم العمود');
  }
  if (!Number.isInteger(rowCount) || rowCount < 1 || rowCount > 40) {
    throw new Error('عدد الأسطر يجب أن يكون بين 1 و40');
  }
  const data = [name, title, subtitle, JSON.stringify(columns), rowCount, p.landscape ? 1 : 0];
  if (p.id == null || p.id === '') {
    const result = db.prepare(
      'INSERT INTO print_templates(name,title,subtitle,columns_json,row_count,landscape) VALUES(?,?,?,?,?,?)'
    ).run(...data);
    return Number(result.lastInsertRowid);
  }
  const id = Number(p.id);
  if (!Number.isInteger(id) || id < 1) throw new Error('معرّف القالب غير صالح');
  const result = db.prepare(
    "UPDATE print_templates SET name=?,title=?,subtitle=?,columns_json=?,row_count=?,landscape=?,updated_at=datetime('now','localtime') WHERE id=?"
  ).run(...data, id);
  if (!result.changes) throw new Error('القالب غير موجود');
  return id;
}

/* ------------------------------------------------------------------ *
 * V11 — ready-made document templates (نسخ قابلة للتعديل لكل مستند)
 *
 * They live in their own table, never touch documents, stock or money,
 * and every box of them is editable. One seeded copy per document kind
 * at first run; the user can edit, duplicate or delete them freely.
 * ------------------------------------------------------------------ */

const READY_TEMPLATE_KIND_AR = {
  purchase: 'مشتريات',
  sale: 'مبيعات',
  sale_return: 'مرتجع مبيعات',
  purchase_return: 'مرتجع مشتريات',
  transfer: 'نقل بين المخازن',
  prod_receipt: 'استلام المنتج التام',
  prod_issue: 'صرف خام إلى الإنتاج',
  tolling_in: 'استلام خام عميل',
  gate_in: 'إذن إدخال',
  gate_out: 'إذن خروج',
  adjustment: 'تسوية جرد',
  exit_permit: 'تصريح خروج للبوابة',
  tolling_permit: 'تصريح دخول خامة عميل',
  production_report: 'تقرير الإنتاج اليومي',
  waste_report: 'تقرير الهدر والتالف',
  customer_raw: 'تقرير متابعة خام العميل'
};

function readyTemplateDefaults() {
  const blank = (count, columns) => Array.from({ length: count }, () => columns.map(() => ''));
  const defs = [
    {
      kind: 'purchase', name: 'قالب فاتورة مشتريات', title: 'فاتورة مشتريات',
      subtitle: 'نموذج مطابق لفاتورة المشتريات — للطباعة والتعبئة فقط',
      head: [
        { k: 'المورد', v: '' }, { k: 'الرقم الخارجي', v: '' }, { k: 'الرقم الداخلي', v: '' },
        { k: 'التاريخ', v: '' }, { k: 'المخزن', v: '' }, { k: 'قيمة الفاتورة', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'السعر', 'الإجمالي', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية', value: '' }, { label: 'إجمالي الفاتورة', value: '' }],
      notes: 'توقيع المورد وأمين المخزن بعد المراجعة.',
      signatures: ['المورد', 'أمين المخزن', 'المدير']
    },
    {
      kind: 'sale', name: 'قالب فاتورة مبيعات', title: 'فاتورة مبيعات',
      subtitle: 'نموذج مطابق لفاتورة المبيعات — للطباعة والتعبئة فقط',
      head: [
        { k: 'العميل', v: '' }, { k: 'الرقم الخارجي', v: '' }, { k: 'الرقم الداخلي', v: '' },
        { k: 'التاريخ', v: '' }, { k: 'دفعة العميل', v: '' }, { k: 'أجور النفخ', v: '' },
        { k: 'قيمة الفاتورة', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'السعر', 'الإجمالي', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية', value: '' }, { label: 'إجمالي الفاتورة', value: '' }],
      notes: 'الأسعار بالريال اليمني، والكميات بالوحدة الأساسية.',
      signatures: ['العميل', 'أمين المخزن', 'المدير']
    },
    {
      kind: 'sale_return', name: 'قالب مرتجع مبيعات', title: 'مرتجع مبيعات',
      subtitle: 'نموذج مطابق لمرتجع العميل — للطباعة والتعبئة فقط',
      head: [
        { k: 'العميل', v: '' }, { k: 'رقم إرجاع العميل', v: '' }, { k: 'الرقم الداخلي', v: '' },
        { k: 'التاريخ', v: '' }, { k: 'المخزن', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'سبب الإرجاع', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية المرتجعة', value: '' }],
      notes: 'لا يُقبل المرتجع إلا بعد فحص الصنف وتوقيع أمين المخزن.',
      signatures: ['العميل', 'أمين المخزن', 'المراجع']
    },
    {
      kind: 'purchase_return', name: 'قالب مرتجع مشتريات', title: 'مرتجع مشتريات',
      subtitle: 'نموذج مطابق لمرتجع المورد — للطباعة والتعبئة فقط',
      head: [
        { k: 'المورد', v: '' }, { k: 'رقم إرجاع المورد', v: '' }, { k: 'الرقم الداخلي', v: '' },
        { k: 'التاريخ', v: '' }, { k: 'المخزن', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'سبب الإرجاع', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية المرتجعة', value: '' }],
      notes: 'يُراجع المرتجع مع المورد قبل الخروج من المخزن.',
      signatures: ['المورد', 'أمين المخزن', 'المدير']
    },
    {
      kind: 'transfer', name: 'قالب نقل بين المخازن', title: 'مستند نقل بين المخازن',
      subtitle: 'نموذج مطابق لمستند النقل الداخلي — للطباعة والتعبئة فقط',
      head: [
        { k: 'من مخزن', v: '' }, { k: 'إلى مخزن', v: '' }, { k: 'الرقم الداخلي', v: '' },
        { k: 'التاريخ', v: '' }, { k: 'وسيلة النقل', v: '' }, { k: 'اسم السائق', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'من مخزن', 'إلى مخزن', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية المنقولة', value: '' }],
      notes: 'تصريح انتقال كميات فقط — لا تظهر الأسعار.',
      signatures: ['أمين المخزن المصدر', 'أمين المخزن الوجهة', 'السائق']
    },
    {
      kind: 'prod_receipt', name: 'قالب استلام المنتج التام', title: 'سند استلام المنتج التام',
      subtitle: 'نموذج مطابق لسند استلام الإنتاج — للطباعة والتعبئة فقط',
      head: [
        { k: 'المخزن', v: '' }, { k: 'دفعة العميل', v: '' }, { k: 'الرقم الداخلي', v: '' },
        { k: 'التاريخ', v: '' }, { k: 'نوع المستند', v: 'استلام المنتج التام' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية المستلمة', value: '' }],
      notes: 'بعد الاستلام يُطبع تصريح خروج الإنتاج من المخزن.',
      signatures: ['أمين المخزن', 'مسؤول الإنتاج', 'المدير']
    },
    {
      kind: 'prod_issue', name: 'قالب صرف خام إلى الإنتاج', title: 'سند صرف خام إلى الإنتاج',
      subtitle: 'نموذج مطابق لسند الصرف إلى الإنتاج — للطباعة والتعبئة فقط',
      head: [
        { k: 'المخزن', v: '' }, { k: 'دفعة العميل', v: '' }, { k: 'الرقم الداخلي', v: '' },
        { k: 'التاريخ', v: '' }, { k: 'نوع المستند', v: 'صرف خام إلى الإنتاج' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية المصروفة', value: '' }],
      notes: 'الكميات تخرج من المخزن إلى خط الإنتاج — تصريح التوريد يُطبع بعد الحفظ.',
      signatures: ['أمين المخزن', 'مسؤول الإنتاج', 'المدير']
    },
    {
      kind: 'tolling_in', name: 'قالب استلام خام عميل', title: 'سند استلام خام عميل',
      subtitle: 'نموذج مطابق لاستلام خامة العميل — للطباعة والتعبئة فقط',
      head: [
        { k: 'العميل', v: '' }, { k: 'الرقم الداخلي', v: '' }, { k: 'التاريخ', v: '' },
        { k: 'المخزن', v: '' }, { k: 'نوع الخامة', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية المستلمة', value: '' }],
      notes: 'خامة العميل تُحفظ في مخزنها المميّز ولا تُخلط مع خام المصنع.',
      signatures: ['العميل', 'أمين المخزن', 'حارس البوابة']
    },
    {
      kind: 'gate_in', name: 'قالب إذن إدخال', title: 'إذن إدخال بضاعة',
      subtitle: 'نموذج مطابق لإذن الإدخال من البوابة — للطباعة والتعبئة فقط',
      head: [
        { k: 'المورد / الجهة', v: '' }, { k: 'رقم إذن الإدخال', v: '' }, { k: 'التاريخ', v: '' },
        { k: 'المخزن', v: '' }, { k: 'وسيلة النقل', v: '' }, { k: 'رقم اللوحة', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية الداخلة', value: '' }],
      notes: 'لا يُسمح بإدخال أي بضاعة غير مذكورة في هذا الإذن.',
      signatures: ['حارس البوابة', 'أمين المخزن', 'المستلم']
    },
    {
      kind: 'gate_out', name: 'قالب إذن خروج', title: 'إذن خروج بضاعة',
      subtitle: 'نموذج مطابق لإذن الخروج من البوابة — للطباعة والتعبئة فقط',
      head: [
        { k: 'الجهة', v: '' }, { k: 'رقم إذن الخروج', v: '' }, { k: 'التاريخ', v: '' },
        { k: 'المخزن', v: '' }, { k: 'وسيلة النقل', v: '' }, { k: 'اسم السائق', v: '' },
        { k: 'رقم اللوحة', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية الخارجة', value: '' }],
      notes: 'لا يُسمح بخروج أي بضاعة غير مذكورة في هذا الإذن، ولا تظهر الأسعار.',
      signatures: ['حارس البوابة', 'أمين المخزن', 'السائق']
    },
    {
      kind: 'adjustment', name: 'قالب تسوية جرد', title: 'محضر تسوية جرد',
      subtitle: 'نموذج مطابق لتسوية الجرد — للطباعة والتعبئة فقط',
      head: [
        { k: 'رقم محضر الجرد', v: '' }, { k: 'التاريخ', v: '' }, { k: 'المخزن', v: '' },
        { k: 'المسؤول', v: '' }, { k: 'الفترة', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'المخزن', 'الاتجاه', 'الوحدة', 'الكمية', 'سبب الفرق', 'ملاحظات'],
      totals: [{ label: 'إجمالي الزيادة', value: '' }, { label: 'إجمالي العجز', value: '' }],
      notes: 'كل سطر يحدد اتجاهه: زيادة أو عجز، ويُعتمد بعد توقيع لجنة الجرد.',
      signatures: ['لجنة الجرد', 'أمين المخزن', 'المدير']
    },
    {
      kind: 'exit_permit', name: 'قالب تصريح خروج للبوابة', title: 'تصريح خروج للبوابة',
      subtitle: 'كميات فقط — بلا أسعار. نموذج مطابق لتصريح الخروج',
      head: [
        { k: 'العميل / الجهة', v: '' }, { k: 'رقم التصريح', v: '' }, { k: 'التاريخ', v: '' },
        { k: 'المخزن', v: '' }, { k: 'نوع المستند', v: '' }, { k: 'وسيلة النقل', v: '' },
        { k: 'اسم السائق', v: '' }, { k: 'رقم اللوحة', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'ملاحظات'],
      totals: [{ label: 'إجمالي التصريح', value: '' }],
      notes: 'صرح بخروج الكميات المذكورة من هذا المخزن فقط، ويمنع الخروج بأي كمية غير مذكورة. لا تظهر الأسعار في التصريح.',
      signatures: ['حارس البوابة', 'أمين المخزن', 'السائق']
    },
    {
      kind: 'tolling_permit', name: 'قالب تصريح دخول خامة عميل', title: 'تصريح دخول خامة عميل',
      subtitle: 'خامة العميل — الكميات فقط. نموذج مطابق لتصريح الدخول',
      head: [
        { k: 'العميل', v: '' }, { k: 'رقم التصريح', v: '' }, { k: 'التاريخ', v: '' },
        { k: 'المخزن', v: '' }, { k: 'نوع الخامة', v: '' }, { k: 'وسيلة النقل', v: '' },
        { k: 'رقم اللوحة', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكراتين', 'الأكياس', 'الكمية', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية الداخلة', value: '' }],
      notes: 'صرح بدخول الكميات المذكورة إلى المخزن أعلاه، ويمنع إدخال أي بضاعة غير مذكورة.',
      signatures: ['حارس البوابة', 'أمين المخزن', 'السائق']
    },
    {
      kind: 'production_report', name: 'قالب تقرير إنتاج يومي', title: 'تقرير الإنتاج اليومي',
      subtitle: 'نموذج مطابق لتقرير الإنتاج — للطباعة والتعبئة فقط',
      head: [
        { k: 'الفترة', v: '' }, { k: 'المخزن', v: '' }, { k: 'الوردية', v: '' }, { k: 'المشرف', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكمية المنتجة', 'الهدر', 'الملاحظات'],
      totals: [{ label: 'إجمالي الإنتاج', value: '' }, { label: 'إجمالي الهدر', value: '' }],
      notes: 'تقرير توثيقي للاطلاع والتوقيع.',
      signatures: ['مسؤول الإنتاج', 'أمين المخزن', 'المدير']
    },
    {
      kind: 'waste_report', name: 'قالب تقرير الهدر والتالف', title: 'تقرير الهدر والتالف',
      subtitle: 'نموذج مطابق لتقرير الهدر — للطباعة والتعبئة فقط',
      head: [
        { k: 'الفترة', v: '' }, { k: 'المخزن', v: '' }, { k: 'المسؤول', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'المخزن', 'الوحدة', 'الكمية', 'السبب', 'ملاحظات'],
      totals: [{ label: 'إجمالي الكمية التالفة', value: '' }],
      notes: 'يُوثّق الهدر بعد المراجعة والتوقيع.',
      signatures: ['مسؤول الإنتاج', 'أمين المخزن', 'المدير']
    },
    {
      kind: 'customer_raw', name: 'قالب تقرير خام العميل', title: 'تقرير متابعة خام العميل',
      subtitle: 'نموذج مطابق لتقرير خام العميل — للطباعة والتعبئة فقط',
      head: [
        { k: 'العميل', v: '' }, { k: 'الفترة', v: '' }, { k: 'المخزن', v: '' }
      ],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الرصيد الافتتاحي', 'المستلم', 'المصروف', 'الرصيد المتبقي', 'ملاحظات'],
      totals: [{ label: 'إجمالي المتبقي', value: '' }],
      notes: 'رصيد خامة العميل بعد كل الحركات.',
      signatures: ['العميل', 'أمين المخزن', 'المدير']
    }
  ];
  return defs.map((d) => ({ ...d, rows: blank(d.kind === 'prod_receipt' || d.kind === 'prod_issue' ? 8 : 8, d.columns) }));
}

function ensureReadyTemplates() {
  if (getSetting('ready_templates.seeded.v1', '0') === '1') return false;
  const insert = db.prepare(`INSERT OR IGNORE INTO ready_templates
    (kind,name,title,subtitle,landscape,head_json,columns_json,rows_json,totals_json,notes,signatures_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const tx = db.transaction((defs) => {
    defs.forEach((d) => insert.run(
      d.kind, d.name, d.title, d.subtitle, d.landscape ? 1 : 0,
      JSON.stringify(d.head || []), JSON.stringify(d.columns || []),
      JSON.stringify(d.rows || []), JSON.stringify(d.totals || []),
      d.notes || '', JSON.stringify(d.signatures || [])
    ));
  });
  tx(readyTemplateDefaults());
  setSetting('ready_templates.seeded.v1', '1');
  return true;
}

function readyTemplateRow(row) {
  const parse = (raw, fallback) => {
    try { const v = JSON.parse(raw); return Array.isArray(v) ? v : fallback; } catch (e) { return fallback; }
  };
  return {
    id: row.id,
    kind: row.kind,
    kindAr: READY_TEMPLATE_KIND_AR[row.kind] || row.kind,
    name: row.name,
    title: row.title,
    subtitle: row.subtitle,
    landscape: !!row.landscape,
    head: parse(row.head_json, []),
    columns: parse(row.columns_json, []),
    rows: parse(row.rows_json, []),
    totals: parse(row.totals_json, []),
    notes: row.notes,
    signatures: parse(row.signatures_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function readyTemplatesList() {
  return db.prepare('SELECT * FROM ready_templates ORDER BY id').all().map(readyTemplateRow);
}

function readyTemplateSave(payload) {
  const p = payload || {};
  const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
  const kind = clean(p.kind, 40) || 'general';
  const name = clean(p.name, 80);
  const title = clean(p.title, 120);
  const subtitle = clean(p.subtitle, 200);
  if (!name) throw new Error('اسم القالب مطلوب — اكتب اسماً واضحاً للقالب');
  if (!title) throw new Error('عنوان الورقة مطلوب — هو العنوان الذي يظهر في أعلى ورقة الطباعة');
  const columns = (Array.isArray(p.columns) ? p.columns : [])
    .map((column) => clean(column, 60)).filter(Boolean);
  if (columns.length < 1 || columns.length > 14) throw new Error('أعمدة الجدول يجب أن تكون بين عمود واحد و14 عموداً');
  const head = (Array.isArray(p.head) ? p.head : [])
    .map((h) => ({ k: clean(h && h.k, 80), v: clean(h && h.v, 200) }))
    .filter((h) => h.k);
  if (head.length > 30) throw new Error('حقول الترويسة كثيرة — الحد 30 حقلاً');
  const totals = (Array.isArray(p.totals) ? p.totals : [])
    .map((t) => ({ label: clean(t && t.label, 80), value: clean(t && t.value, 120) }))
    .filter((t) => t.label);
  if (totals.length > 10) throw new Error('سطور الإجماليات كثيرة — الحد 10 سطور');
  const signatures = (Array.isArray(p.signatures) ? p.signatures : [])
    .map((s) => clean(s, 60)).filter(Boolean).slice(0, 12);
  const notes = clean(p.notes, 1000);
  const rows = (Array.isArray(p.rows) ? p.rows : []).slice(0, 80).map((row) => {
    const cells = Array.isArray(row) ? row : [];
    return columns.map((_, i) => clean(cells[i], 200));
  });
  if (!rows.length) rows.push(columns.map(() => ''));
  const data = [
    kind, name, title, subtitle, p.landscape ? 1 : 0,
    JSON.stringify(head), JSON.stringify(columns), JSON.stringify(rows),
    JSON.stringify(totals), notes, JSON.stringify(signatures)
  ];
  const duplicate = db.prepare('SELECT id FROM ready_templates WHERE name=? AND id<>?')
    .get(name, Number(p.id) || 0);
  if (duplicate) throw new Error('يوجد قالب آخر بالاسم نفسه — اختر اسماً مختلفاً');
  if (p.id == null || p.id === '') {
    const result = db.prepare(`INSERT INTO ready_templates
      (kind,name,title,subtitle,landscape,head_json,columns_json,rows_json,totals_json,notes,signatures_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(...data);
    return Number(result.lastInsertRowid);
  }
  const id = Number(p.id);
  if (!Number.isInteger(id) || id < 1) throw new Error('معرّف القالب غير صالح');
  const result = db.prepare(`UPDATE ready_templates SET kind=?,name=?,title=?,subtitle=?,landscape=?,
    head_json=?,columns_json=?,rows_json=?,totals_json=?,notes=?,signatures_json=?,
    updated_at=datetime('now','localtime') WHERE id=?`).run(...data, id);
  if (!result.changes) throw new Error('القالب غير موجود — ربما حُذف من نافذة أخرى');
  return id;
}

function readyTemplateDelete(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1) throw new Error('معرّف القالب غير صالح');
  const result = db.prepare('DELETE FROM ready_templates WHERE id=?').run(n);
  if (!result.changes) throw new Error('القالب غير موجود');
  return true;
}

function readyTemplateDuplicate(id) {
  const source = db.prepare('SELECT * FROM ready_templates WHERE id=?').get(Number(id));
  if (!source) throw new Error('القالب المطلوب غير موجود');
  let name = `${source.name} — نسخة`;
  let n = 2;
  while (db.prepare('SELECT 1 FROM ready_templates WHERE name=?').get(name)) {
    name = `${source.name} — نسخة ${n++}`;
  }
  const result = db.prepare(`INSERT INTO ready_templates
    (kind,name,title,subtitle,landscape,head_json,columns_json,rows_json,totals_json,notes,signatures_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    source.kind, name, source.title, source.subtitle, source.landscape,
    source.head_json, source.columns_json, source.rows_json, source.totals_json,
    source.notes, source.signatures_json
  );
  return Number(result.lastInsertRowid);
}

function validIsoDate(value) {
  const date = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function fiscalYearsList() {
  return db.prepare(`SELECT y.*, r.created_at AS rolled_at, r.item_count AS rolloverItems,
                            r.party_count AS rolloverParties
                     FROM fiscal_years y LEFT JOIN fiscal_rollovers r ON r.year_id=y.id
                     ORDER BY y.start_date DESC, y.id DESC`).all().map((row) => ({
    id: row.id,
    name: row.name,
    startDate: row.start_date,
    endDate: row.end_date,
    isActive: !!row.is_active,
    openingMode: row.opening_mode === 'zero' ? 'zero' : 'carry',
    partyMode: row.party_mode === 'zero' ? 'zero' : 'carry',
    rolledAt: row.rolled_at || null,
    rolloverItems: row.rolloverItems || 0,
    rolloverParties: row.rolloverParties || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));
}

function fiscalYearForReports() {
  const row = db.prepare('SELECT id,name,start_date,end_date FROM fiscal_years WHERE is_active=1').get();
  return row ? {
    id: row.id,
    name: row.name,
    startDate: row.start_date,
    endDate: row.end_date
  } : null;
}

function fiscalYearSave(payload) {
  const p = payload || {};
  const name = String(p.name || '').trim();
  const startDate = String(p.startDate || '');
  const endDate = String(p.endDate || '');
  const openingMode = p.openingMode === 'zero' ? 'zero' : 'carry';
  let id = p.id == null || p.id === '' ? null : Number(p.id);
  if (!name || name.length > 60) throw new Error('اسم السنة المالية مطلوب وبحد أقصى 60 حرفاً');
  if (!validIsoDate(startDate) || !validIsoDate(endDate) || startDate > endDate) {
    throw new Error('تحقق من تاريخ بداية السنة ونهايتها');
  }
  /* V10 — a year that already exists with EXACTLY these dates is updated,
     never duplicated. The current year is opened automatically on a new
     profile, so «حفظ 2026» must land on that same row. */
  if (id == null) {
    const same = db.prepare('SELECT id FROM fiscal_years WHERE start_date=? AND end_date=?').get(startDate, endDate);
    if (same) id = same.id;
  }
  if (id != null && (!Number.isInteger(id) || id < 1)) throw new Error('معرّف السنة المالية غير صالح');
  const overlap = db.prepare(
    'SELECT name FROM fiscal_years WHERE start_date<=? AND end_date>=? AND (? IS NULL OR id<>?) LIMIT 1'
  ).get(endDate, startDate, id, id);
  if (overlap) throw new Error(`الفترة تتداخل مع السنة المالية «${overlap.name}»`);

  const tx = db.transaction(() => {
    if (p.isActive) db.prepare('UPDATE fiscal_years SET is_active=0 WHERE is_active=1').run();
    if (id == null) {
      const result = db.prepare(
        'INSERT INTO fiscal_years(name,start_date,end_date,is_active,opening_mode) VALUES(?,?,?,?,?)'
      ).run(name, startDate, endDate, p.isActive ? 1 : 0, openingMode);
      const newId = Number(result.lastInsertRowid);
      if (p.isActive) setSetting('fiscal.view_year_id', String(newId));
      return newId;
    }
    const result = db.prepare(
      "UPDATE fiscal_years SET name=?,start_date=?,end_date=?,is_active=?,opening_mode=?,updated_at=datetime('now','localtime') WHERE id=?"
    ).run(name, startDate, endDate, p.isActive ? 1 : 0, openingMode, id);
    if (!result.changes) throw new Error('السنة المالية غير موجودة');
    if (p.isActive) setSetting('fiscal.view_year_id', String(id));
    return id;
  });
  return tx();
}

/**
 * V38 — what a year-date edit would hide or reveal: rows dated inside the
 * OLD range but outside the NEW one disappear from the scoped lists, and
 * rows inside the NEW range but outside the OLD one appear for the first
 * time. Both are counted so the edit form can warn before saving.
 */
function fiscalYearEditImpact(id, startDate, endDate) {
  const year = db.prepare('SELECT id,name,start_date,end_date FROM fiscal_years WHERE id=?').get(Number(id));
  if (!year) throw new Error('السنة المالية غير موجودة');
  const ns = String(startDate || ''), ne = String(endDate || '');
  if (!validIsoDate(ns) || !validIsoDate(ne) || ns > ne) throw new Error('تحقق من تاريخ بداية السنة ونهايتها');
  const move = (table, col) => db.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN date(${col}) BETWEEN date(?) AND date(?)
                          AND NOT (date(${col}) BETWEEN date(?) AND date(?)) THEN 1 ELSE 0 END),0) AS leaving,
       COALESCE(SUM(CASE WHEN date(${col}) BETWEEN date(?) AND date(?)
                          AND NOT (date(${col}) BETWEEN date(?) AND date(?)) THEN 1 ELSE 0 END),0) AS entering
     FROM ${table}`
  ).get(year.start_date, year.end_date, ns, ne, ns, ne, year.start_date, year.end_date);
  const tables = [
    ['documents', 'doc_date'], ['stock_moves', 'move_date'],
    ['prod_issues', 'doc_date'], ['prod_receipts', 'doc_date'], ['prod_archive', 'doc_date'],
    ['tolling_orders', 'doc_date'], ['scrap_movements', 'created_at']
  ];
  const counts = {};
  let leaving = 0, entering = 0;
  tables.forEach(([t, c]) => {
    const r = move(t, c);
    counts[t] = { leaving: Number(r.leaving), entering: Number(r.entering) };
    leaving += Number(r.leaving); entering += Number(r.entering);
  });
  return {
    year: { id: year.id, name: year.name, startDate: year.start_date, endDate: year.end_date },
    next: { startDate: ns, endDate: ne },
    counts, leaving, entering
  };
}

function fiscalYearActivate(id) {
  const yearId = Number(id);
  if (!Number.isInteger(yearId) || yearId < 1) throw new Error('معرّف السنة المالية غير صالح');
  const tx = db.transaction(() => {
    const year = db.prepare('SELECT id FROM fiscal_years WHERE id=?').get(yearId);
    if (!year) throw new Error('السنة المالية غير موجودة');
    db.prepare('UPDATE fiscal_years SET is_active=0 WHERE is_active=1').run();
    db.prepare("UPDATE fiscal_years SET is_active=1,updated_at=datetime('now','localtime') WHERE id=?").run(yearId);
    return true;
  });
  return tx();
}

function fiscalYearOpeningBalances(id) {
  const year = db.prepare('SELECT id,name,start_date,end_date FROM fiscal_years WHERE id=?').get(Number(id));
  if (!year) throw new Error('السنة المالية غير موجودة');
  return openingSnapshot(year.start_date).map((row) => ({ ...row, yearName: year.name }));
}

/** the opening picture for any date — used to preview a rollover before it runs */
function fiscalOpeningAt(startDate) {
  if (!validIsoDate(startDate)) throw new Error('تاريخ بداية غير صالح');
  return openingSnapshot(startDate);
}

/** the same opening picture for any start date (used by the rollover) */
function openingSnapshot(startDate) {
  return db.prepare(`
    SELECT m.item_id AS itemId, i.code AS itemCode, i.name AS itemName, i.base_unit AS unit,
           m.warehouse_id AS warehouseId, w.name AS warehouseName,
           m.bucket, m.is_customer AS isCustomer,
           CASE WHEN m.is_customer=1 THEN m.party_id END AS partyId,
           COALESCE(CASE WHEN m.is_customer=1 THEN p.name END,'') AS partyName,
           SUM(m.piece_delta) AS pieces
    FROM stock_moves m
    JOIN items i ON i.id=m.item_id
    JOIN warehouses w ON w.id=m.warehouse_id
    LEFT JOIN parties p ON p.id=m.party_id
    WHERE m.move_date < ?
    GROUP BY m.item_id,i.code,i.name,i.base_unit,m.warehouse_id,w.name,m.bucket,m.is_customer,
             CASE WHEN m.is_customer=1 THEN m.party_id END,
             CASE WHEN m.is_customer=1 THEN p.name END
    HAVING SUM(m.piece_delta)<>0
    ORDER BY i.name,w.name,m.is_customer DESC,p.name,m.bucket
  `).all(startDate).map((row) => ({ ...row, isCustomer: !!row.isCustomer }));
}

/**
 * V10 — «ترحيل وفتح سنة جديدة».
 *
 * It opens the next period and freezes the opening picture into an audit
 * row. The stock itself is NOT touched: no move is inserted and no
 * existing document changes, so nothing is ever counted twice. Before the
 * write it takes a consistent copy of the database file; if the copy
 * cannot be taken the rollover refuses to run.
 */
async function fiscalYearRollover(payload) {
  const p = payload || {};
  const name = String(p.name || '').trim();
  const startDate = String(p.startDate || '');
  const endDate = String(p.endDate || '');
  const openingMode = p.openingMode === 'zero' ? 'zero' : 'carry';
  /* V34 — customer material is chosen independently; when the caller does
     not say, customer rows follow the company choice (the old behaviour). */
  const partyMode = (p.partyMode === 'zero' || p.partyMode === 'carry') ? p.partyMode : openingMode;
  const sourceId = p.sourceYearId == null || p.sourceYearId === '' ? null : Number(p.sourceYearId);
  if (!name || name.length > 60) throw new Error('اسم السنة المالية مطلوب وبحد أقصى 60 حرفاً');
  if (!validIsoDate(startDate) || !validIsoDate(endDate) || startDate > endDate) {
    throw new Error('تحقق من تاريخ بداية السنة ونهايتها');
  }
  const overlap = db.prepare(
    'SELECT name FROM fiscal_years WHERE start_date<=? AND end_date>=? LIMIT 1'
  ).get(endDate, startDate);
  if (overlap) throw new Error(`الفترة تتداخل مع السنة المالية «${overlap.name}»`);

  const source = sourceId
    ? db.prepare('SELECT * FROM fiscal_years WHERE id=?').get(sourceId)
    : db.prepare('SELECT * FROM fiscal_years WHERE is_active=1').get();
  let opening = [];
  try { opening = openingSnapshot(startDate); } catch (e) { opening = []; }

  /* A rollover never runs without a verified copy beside the database. If
     the copy cannot be written the operation stops here — the customer's
     books are never touched on a hope. */
  let backup = null;
  if (dbPath) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupPath = path.join(path.dirname(dbPath), `sam-before-rollover-${stamp}.db`);
    try {
      backup = await backupTo(backupPath);
      if (!backup || !backup.size) throw new Error('النسخة فارغة');
    } catch (e) {
      throw new Error(`تعذّر أخذ نسخة احتياطية قبل الترحيل (${e.message}) — لم يُنفَّذ أي تغيير`);
    }
  }

  const parties = new Set(opening.filter((r) => r.isCustomer && r.partyId).map((r) => r.partyId));
  const items = new Set(opening.map((r) => r.itemId));
  const resetRow = (r) => (r.isCustomer ? partyMode === 'zero' : openingMode === 'zero');
  const retained = opening.filter((r) => !resetRow(r));
  const keptTotal = retained.reduce((sum, r) => sum + Number(r.pieces || 0), 0);

  const tx = db.transaction(() => {
    const inserted = db.prepare(
      'INSERT INTO fiscal_years(name,start_date,end_date,is_active,opening_mode,party_mode) VALUES(?,?,?,?,?,?)'
    ).run(name, startDate, endDate, 0, openingMode, partyMode);
    const yearId = Number(inserted.lastInsertRowid);
    db.prepare('UPDATE fiscal_years SET is_active=0 WHERE is_active=1').run();
    db.prepare('UPDATE fiscal_years SET is_active=1 WHERE id=?').run(yearId);
    /* «بدون أرصدة»: every carried balance is closed to zero on the first
       day of the new year with one reset row per item/warehouse/bucket.
       Nothing is deleted and the previous year is untouched; the customer
       then enters the stocktake on the same day, and the two rows cancel
       out to exactly the counted quantity. */
    if (opening.length) {
      const pad = db.prepare(`INSERT INTO stock_moves
        (item_id,warehouse_id,bucket,piece_delta,carton_qty,bag_qty,doc_type,doc_no,party_id,is_customer,note,move_date)
        VALUES(?,?,?,?,0,0,'reset',?,?,?,?,?)`);
      opening.forEach((row) => {
        if (!resetRow(row) || !Number(row.pieces)) return;
        pad.run(row.itemId, row.warehouseId, row.bucket, -Number(row.pieces),
          `RS-${startDate}`, row.isCustomer ? row.partyId : null, row.isCustomer ? 1 : 0,
          `تصفير بداية السنة — ${name}`, startDate);
      });
    }
    db.prepare(`INSERT INTO fiscal_rollovers
      (year_id,source_year_id,year_name,start_date,item_count,party_count,total_pieces,opening_json,opening_mode,party_mode)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
      yearId, source ? source.id : null, name, startDate,
      items.size, parties.size, keptTotal,
      JSON.stringify(retained), openingMode, partyMode
    );
    setSetting('fiscal.view_year_id', String(yearId));
    return yearId;
  });
  const yearId = tx();
  return {
    yearId, name, startDate, endDate, openingMode, partyMode,
    itemCount: items.size, partyCount: parties.size,
    rowCount: retained.length,
    totalPieces: keptTotal,
    sourceYear: source ? source.name : null,
    backupPath: backup ? backup.path : null,
    backupSize: backup ? backup.size : 0
  };
}

/* =====================================================================
   V13 — «أرصدة الجرد»: after a zero rollover the customer counts the
   warehouse and types the result. The counts are written as opening
   rows on the first day of the year, so they lift the balance from zero
   to the counted number without ever touching the flows of the period.
   ===================================================================== */
function fiscalStocktakeData(yearId) {
  const yearIdNum = Number(yearId);
  const year = db.prepare('SELECT id,name,start_date,end_date,opening_mode FROM fiscal_years WHERE id=?').get(yearIdNum);
  if (!year) throw new Error('السنة المالية غير موجودة');
  const warehouses = listWarehouses().map((w) => ({ id: w.id, name: w.name }));
  const items = db.prepare(
    "SELECT id, code, name, base_unit AS unit, IFNULL(category,'') AS category FROM items WHERE is_active=1 ORDER BY name"
  ).all();
  const saved = db.prepare(`SELECT item_id AS itemId, warehouse_id AS warehouseId, bucket, SUM(piece_delta) AS pieces
    FROM stock_moves WHERE doc_type='stocktake' AND move_date=? GROUP BY item_id,warehouse_id,bucket`).all(year.start_date);
  const map = {};
  saved.forEach((r) => {
    const key = `${r.itemId}:${r.warehouseId}:${r.bucket}`;
    map[key] = Number(r.pieces);
  });
  return {
    year: { id: year.id, name: year.name, startDate: year.start_date, endDate: year.end_date, openingMode: year.opening_mode || 'carry' },
    warehouses,
    items,
    saved: map
  };
}

function fiscalStocktakeSave(payload) {
  const p = payload || {};
  const yearId = Number(p.yearId);
  const year = db.prepare('SELECT id,name,start_date,opening_mode FROM fiscal_years WHERE id=?').get(yearId);
  if (!year) throw new Error('السنة المالية غير موجودة');
  const entries = Array.isArray(p.entries) ? p.entries : [];
  const clean = entries
    .map((e) => ({
      itemId: Number(e.itemId), warehouseId: Number(e.warehouseId),
      bucket: e.bucket === 'defect' ? 'defect' : 'good',
      pieces: Math.round((Number(e.pieces) || 0) * 10000) / 10000
    }))
    .filter((e) => e.itemId > 0 && e.warehouseId > 0 && e.pieces !== 0);
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM stock_moves WHERE doc_type='stocktake' AND move_date=? AND note LIKE 'جرد بداية السنة%'")
      .run(year.start_date);
    const ins = db.prepare(`INSERT INTO stock_moves
      (item_id,warehouse_id,bucket,piece_delta,carton_qty,bag_qty,doc_type,doc_no,note,move_date)
      VALUES(?,?,?,?,0,0,'stocktake',?,?,?)`);
    clean.forEach((e) => {
      ins.run(e.itemId, e.warehouseId, e.bucket, e.pieces, `ST-${year.start_date}`,
        `جرد بداية السنة — ${year.name}`, year.start_date);
    });
    return clean.length;
  });
  const count = tx();
  return { yearId, startDate: year.start_date, rows: count };
}

function fiscalStocktakeClear(payload) {
  const yearId = Number((payload || {}).yearId);
  const year = db.prepare('SELECT id,name,start_date FROM fiscal_years WHERE id=?').get(yearId);
  if (!year) throw new Error('السنة المالية غير موجودة');
  const n = db.prepare("DELETE FROM stock_moves WHERE doc_type='stocktake' AND move_date=? AND note LIKE 'جرد بداية السنة%'")
    .run(year.start_date).changes;
  return { yearId, removed: n };
}

/** closing balances of a year (every move inside the year included) */
function fiscalYearBalancesExport(yearId) {
  const year = db.prepare('SELECT id,name,start_date,end_date FROM fiscal_years WHERE id=?').get(Number(yearId));
  if (!year) throw new Error('السنة المالية غير موجودة');
  const rows = db.prepare(`
    SELECT m.item_id AS itemId, i.code AS itemCode, i.name AS itemName, i.base_unit AS unit,
           w.name AS warehouseName, m.bucket,
           CASE WHEN m.is_customer=1 THEN 'مادة عميل' ELSE 'مخزون الشركة' END AS owner,
           COALESCE(CASE WHEN m.is_customer=1 THEN p.name END,'') AS partyName,
           SUM(m.piece_delta) AS pieces
    FROM stock_moves m
    JOIN items i ON i.id=m.item_id
    JOIN warehouses w ON w.id=m.warehouse_id
    LEFT JOIN parties p ON p.id=m.party_id
    WHERE m.move_date <= ?
    GROUP BY m.item_id,i.code,i.name,i.base_unit,w.name,m.bucket,m.is_customer,
             CASE WHEN m.is_customer=1 THEN p.name END
    HAVING SUM(m.piece_delta)<>0
    ORDER BY i.name, w.name, m.bucket
  `).all(year.end_date).map((r) => ({ ...r, pieces: Number(r.pieces) || 0, bucket: r.bucket === 'defect' ? 'تالف' : 'سليم' }));
  return { year: { id: year.id, name: year.name, startDate: year.start_date, endDate: year.end_date }, rows };
}

function fiscalRolloverInfo(yearId) {
  const row = db.prepare('SELECT * FROM fiscal_rollovers WHERE year_id=?').get(Number(yearId));
  if (!row) return null;
  let opening = [];
  try { opening = JSON.parse(row.opening_json || '[]'); } catch (e) { opening = []; }
  return {
    yearId: row.year_id,
    sourceYearId: row.source_year_id,
    yearName: row.year_name,
    startDate: row.start_date,
    itemCount: row.item_count,
    partyCount: row.party_count,
    totalPieces: row.total_pieces,
    openingMode: row.opening_mode === 'zero' ? 'zero' : 'carry',
    partyMode: row.party_mode === 'zero' ? 'zero' : (row.opening_mode === 'zero' ? 'zero' : 'carry'),
    createdAt: row.created_at,
    opening
  };
}

function fiscalViewYear() {
  const wanted = int(getSetting('fiscal.view_year_id'));
  const row = wanted ? db.prepare('SELECT id,name,start_date,end_date FROM fiscal_years WHERE id=?').get(wanted) : null;
  if (row) return { id: row.id, name: row.name, startDate: row.start_date, endDate: row.end_date };
  return fiscalYearForReports();
}

function setFiscalViewYear(id) {
  const yearId = Number(id);
  const row = db.prepare('SELECT id,name FROM fiscal_years WHERE id=?').get(yearId);
  if (!row) throw new Error('السنة المالية غير موجودة');
  setSetting('fiscal.view_year_id', String(yearId));
  return { id: row.id, name: row.name };
}

/**
 * V38 — the date range every history list is scoped to: the year chosen in
 * the title bar (fiscal.view_year_id), so a freshly rolled year starts with
 * empty lists and the older year is one selector-switch away — never
 * deleted. Pass { allYears:true } or { yearId } to look outside it.
 */
function viewYearScope(opts) {
  opts = opts || {};
  if (opts.allYears) return null;
  const yearId = int(opts.yearId);
  if (yearId) {
    const y = db.prepare('SELECT start_date,end_date FROM fiscal_years WHERE id=?').get(yearId);
    return y ? { from: y.start_date, to: y.end_date } : null;
  }
  const v = fiscalViewYear();
  return v ? { from: v.startDate, to: v.endDate } : null;
}

/* =====================================================================
   V34 — deleting a year opened by mistake (a future/test year with
   nothing in it). Balances are derived from the one global ledger, so
   the only rows such a year can own are its own rollover «reset» rows,
   which are removed again — otherwise the stock would stay zeroed.
   Anything real in the range blocks the delete, only the newest year
   can go, and a verified copy is taken first, exactly like a rollover.
   ===================================================================== */
function fiscalYearDeleteImpact(id) {
  const yearId = Number(id);
  if (!Number.isInteger(yearId) || yearId < 1) throw new Error('معرّف السنة المالية غير صالح');
  const year = db.prepare('SELECT * FROM fiscal_years WHERE id=?').get(yearId);
  if (!year) throw new Error('السنة المالية غير موجودة');
  const inRange = (table, col) => db.prepare(
    `SELECT COUNT(*) AS n FROM ${table} WHERE date(${col}) BETWEEN date(?) AND date(?)`
  ).get(year.start_date, year.end_date).n;
  const counts = {
    documents: inRange('documents', 'doc_date'),
    stockMoves: db.prepare(
      `SELECT COUNT(*) AS n FROM stock_moves WHERE date(move_date) BETWEEN date(?) AND date(?)
       AND NOT (doc_type='reset' AND doc_no=?)`
    ).get(year.start_date, year.end_date, `RS-${year.start_date}`).n,
    prodIssues: inRange('prod_issues', 'doc_date'),
    prodReceipts: inRange('prod_receipts', 'doc_date'),
    prodArchive: inRange('prod_archive', 'doc_date'),
    tolling: inRange('tolling_orders', 'doc_date'),
    scrap: inRange('scrap_movements', 'created_at'),
    rolloverChildren: db.prepare('SELECT COUNT(*) AS n FROM fiscal_rollovers WHERE source_year_id=?').get(yearId).n
  };
  const reasons = [];
  const total = db.prepare('SELECT COUNT(*) AS n FROM fiscal_years').get().n;
  if (total <= 1) reasons.push('لا يمكن حذف السنة المالية الوحيدة المتبقية');
  const latest = db.prepare('SELECT id FROM fiscal_years ORDER BY start_date DESC, id DESC LIMIT 1').get();
  if (latest && latest.id !== yearId) reasons.push('يمكن حذف أحدث سنة فقط، والسنوات المحفوظة السابقة لا تحذف');
  const labels = [
    ['documents', 'مستندات'], ['stockMoves', 'حركات مخزون'], ['prodIssues', 'صرف إنتاج'],
    ['prodReceipts', 'استلام إنتاج'], ['prodArchive', 'أرشيف إنتاج'], ['tolling', 'أوامر نفخ للغير'],
    ['scrap', 'حركات هالك'], ['rolloverChildren', 'سنوات فُتحت بالترحيل من هذه السنة']
  ];
  labels.forEach(([key, label]) => {
    if (counts[key] > 0) reasons.push(`فيها ${label}: ${counts[key]}`);
  });
  return {
    year: {
      id: year.id, name: year.name, startDate: year.start_date, endDate: year.end_date,
      isActive: !!year.is_active
    },
    deletable: reasons.length === 0,
    reasons,
    counts
  };
}

async function fiscalYearDelete(id) {
  const impact = fiscalYearDeleteImpact(id);
  if (!impact.deletable) {
    throw new Error(`لا يمكن حذف السنة «${impact.year.name}» — ${impact.reasons.join('؛ ')}`);
  }
  let backup = null;
  if (dbPath) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupPath = path.join(path.dirname(dbPath), `sam-before-year-delete-${stamp}.db`);
    try {
      backup = await backupTo(backupPath);
      if (!backup || !backup.size) throw new Error('النسخة فارغة');
    } catch (e) {
      throw new Error(`تعذّر أخذ نسخة احتياطية قبل حذف السنة (${e.message}) — لم يُنفَّذ أي تغيير`);
    }
  }
  const startDate = impact.year.startDate;
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM stock_moves WHERE doc_type='reset' AND doc_no=? AND date(move_date)=date(?)")
      .run(`RS-${startDate}`, startDate);
    db.prepare('DELETE FROM fiscal_rollovers WHERE year_id=?').run(impact.year.id);
    db.prepare('DELETE FROM fiscal_years WHERE id=?').run(impact.year.id);
    const predecessor = db.prepare(
      'SELECT id,name,start_date,end_date FROM fiscal_years ORDER BY start_date DESC, id DESC LIMIT 1'
    ).get();
    if (!predecessor) throw new Error('لا توجد سنة سابقة لاستعادتها');
    db.prepare('UPDATE fiscal_years SET is_active=0 WHERE is_active=1').run();
    db.prepare("UPDATE fiscal_years SET is_active=1,updated_at=datetime('now','localtime') WHERE id=?").run(predecessor.id);
    setSetting('fiscal.view_year_id', String(predecessor.id));
    return predecessor;
  });
  const restored = tx();
  return {
    deletedYear: impact.year,
    restoredYear: { id: restored.id, name: restored.name, startDate: restored.start_date, endDate: restored.end_date },
    backupPath: backup ? backup.path : null,
    backupSize: backup ? backup.size : 0
  };
}

/** every setting of the program, as one map */
function listSettings() {
  const out = {};
  db.prepare('SELECT key, value FROM settings').all().forEach((r) => { out[r.key] = r.value; });
  return out;
}

function setSetting(key, value) {
  db.prepare(
    "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
  ).run(key, String(value == null ? '' : value));
  return value;
}

/** where production output is routed: good -> FG good, defect cans -> FG defect,
 *  defect ampoules -> raw material defect */
function prodRouting() {
  return {
    fgGoodWh: int(getSetting('prod.fg_good_wh')),
    fgDefectWh: int(getSetting('prod.fg_defect_wh')),
    rawDefectWh: int(getSetting('prod.raw_defect_wh')),
    bagItemId: int(getSetting('prod.bag_item_id')),
    bagWhId: int(getSetting('prod.bag_wh_id'))
  };
}

function setProdRouting(part) {
  const map = {
    fgGoodWh: 'prod.fg_good_wh',
    fgDefectWh: 'prod.fg_defect_wh',
    rawDefectWh: 'prod.raw_defect_wh',
    bagItemId: 'prod.bag_item_id',
    bagWhId: 'prod.bag_wh_id'
  };
  Object.entries(part || {}).forEach(([k, v]) => { if (map[k]) setSetting(map[k], int(v)); });
  return prodRouting();
}

function nextProdNo(table, prefix) {
  const used = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
  let n = used + 1;
  let candidate = `${prefix}-${String(n).padStart(4, '0')}`;
  const exists = db.prepare(`SELECT 1 FROM ${table} WHERE doc_no=?`);
  while (exists.get(candidate)) {
    n += 1;
    candidate = `${prefix}-${String(n).padStart(4, '0')}`;
  }
  return candidate;
}

/* ------------------------------------------------------------------ *
 * issue to production — deducts raw material cartons
 * ------------------------------------------------------------------ */

function listIssues(limit = 200, opts = {}) {
  const scope = viewYearScope(opts);
  return db.prepare(
    `SELECT i.*, it.code AS itemCode, it.name AS itemName, it.pieces_per_carton AS perCarton,
            w.name AS warehouseName
     FROM prod_issues i
     JOIN items it ON it.id = i.item_id
     JOIN warehouses w ON w.id = i.warehouse_id
     WHERE (? IS NULL OR i.doc_date IS NULL OR i.doc_date BETWEEN ? AND ?)
     ORDER BY i.doc_no COLLATE NOCASE, i.doc_date, i.id LIMIT ?`
  ).all(scope ? scope.from : null, scope ? scope.from : null, scope ? scope.to : null, limit);
}

function saveIssue(payload) {
  const itemId = int(payload.item_id);
  const whId = int(payload.warehouse_id);
  const cartons = int(payload.cartons);
  const pieces = int(payload.pieces);
  if (!itemId) throw new Error('اختر صنف المادة الخام');
  if (!whId) throw new Error('اختر المخزن المصدر');
  if (pieces <= 0) throw new Error('عدد الحبات يجب أن يكون أكبر من صفر');

  const item = db.prepare('SELECT code,name,base_unit FROM items WHERE id=?').get(itemId);
  if (!item) throw new Error('الصنف غير موجود');
  const id = int(payload.id) || null;
  const current = id ? db.prepare('SELECT doc_date FROM prod_issues WHERE id=?').get(id) : null;
  if (id && !current) throw new Error('سند الصرف غير موجود');
  const docDate = String(payload.doc_date || current && current.doc_date || '').trim();
  if (!docDate) throw new Error('تاريخ سند الصرف مطلوب');
  // never blocks: the ledger simply goes negative and the screen warns the user
  const availBefore = availablePieces(itemId, 'good', id);
  const warning = pieces > availBefore
    ? `رصيد «${item.name}» ${availBefore} ${item.base_unit} فقط والصرف ${pieces} — الرصيد بعد الحفظ ${availBefore - pieces}.`
    : null;

  const tx = db.transaction(() => {
    if (id) db.prepare("DELETE FROM stock_moves WHERE doc_id=? AND doc_type='issue'").run(id);
    let docId = id;
    if (id) {
      db.prepare("UPDATE prod_issues SET doc_no=?, doc_date=?, item_id=?, warehouse_id=?, cartons=?, pieces=?, note=?, updated_at=datetime('now','localtime') WHERE id=?")
        .run(payload.doc_no, docDate, itemId, whId, cartons, pieces, str(payload.note), id);
    } else {
      const info = db.prepare(
        'INSERT INTO prod_issues(doc_no,doc_date,item_id,warehouse_id,cartons,pieces,note) VALUES(?,?,?,?,?,?,?)'
      ).run(payload.doc_no || nextProdNo('prod_issues', 'ISS'), docDate, itemId, whId, cartons, pieces, str(payload.note));
      docId = info.lastInsertRowid;
    }
    const no = db.prepare('SELECT doc_no FROM prod_issues WHERE id=?').get(docId).doc_no;
    db.prepare(
      `INSERT INTO stock_moves(item_id,warehouse_id,bucket,piece_delta,carton_qty,bag_qty,doc_type,doc_id,doc_no,note,move_date)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`
    ).run(itemId, whId, 'good', -pieces, cartons, 0, 'issue', docId, no, str(payload.note) || 'صرف للمنتج', docDate);
    return docId;
  });

  const newId = tx();
  const row = db.prepare(
    `SELECT i.*, it.code AS itemCode, it.name AS itemName, w.name AS warehouseName
     FROM prod_issues i JOIN items it ON it.id=i.item_id JOIN warehouses w ON w.id=i.warehouse_id WHERE i.id=?`
  ).get(newId);
  if (warning) row.warning = warning;
  return row;
}

function issueImpact(id) {
  const row = db.prepare(
    `SELECT i.*, it.code AS itemCode, it.name AS itemName, w.name AS warehouseName
     FROM prod_issues i JOIN items it ON it.id=i.item_id JOIN warehouses w ON w.id=i.warehouse_id WHERE i.id=?`
  ).get(id);
  if (!row) return null;
  return {
    doc: row,
    lines: [{
      item: `${row.itemCode} — ${row.itemName}`,
      wh: row.warehouseName,
      dir: 'إضافة (عكس الخصم)',
      qty: `${row.pieces} سليم`
    }]
  };
}

function deleteIssue(id) {
  const impact = issueImpact(id);
  if (!impact) throw new Error('المستند غير موجود');
  db.transaction(() => {
    db.prepare("DELETE FROM stock_moves WHERE doc_id=? AND doc_type='issue'").run(id);
    db.prepare('DELETE FROM prod_issues WHERE id=?').run(id);
  })();
  return impact;
}

/* ------------------------------------------------------------------ *
 * receive production — the daily production report
 * ------------------------------------------------------------------ */

function listReceipts(limit = 200, opts = {}) {
  const scope = viewYearScope(opts);
  const rows = db.prepare(
    `SELECT r.*, raw.code AS rawCode, raw.name AS rawName, iss.doc_no AS issueNo
     FROM prod_receipts r
     JOIN items raw ON raw.id = r.raw_item_id
     LEFT JOIN prod_issues iss ON iss.id = r.issue_id
     WHERE (? IS NULL OR r.doc_date IS NULL OR r.doc_date BETWEEN ? AND ?)
     ORDER BY r.id DESC LIMIT ?`
  ).all(scope ? scope.from : null, scope ? scope.from : null, scope ? scope.to : null, limit);
  return rows.map((r) => ({ ...r, lines: receiptLines(r.id) }));
}

function receiptLines(receiptId) {
  return db.prepare(
    `SELECT l.*, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit
     FROM prod_receipt_lines l JOIN items i ON i.id = l.item_id
     WHERE l.receipt_id=? ORDER BY l.id`
  ).all(receiptId);
}

function getReceipt(id) {
  const r = db.prepare(
    `SELECT r.*, raw.code AS rawCode, raw.name AS rawName, iss.doc_no AS issueNo
     FROM prod_receipts r JOIN items raw ON raw.id=r.raw_item_id
     LEFT JOIN prod_issues iss ON iss.id=r.issue_id WHERE r.id=?`
  ).get(id);
  if (!r) return null;
  return { ...r, lines: receiptLines(id) };
}

/**
 * تقرير الإنتاج اليومي — a DOCUMENTATION record only.
 *
 * V4: it no longer writes any stock movement. Its whole purpose is to
 * record what came out of each carton (good / damaged / broken / bags)
 * so the shortage and damage can be known and reported. The stock effect
 * is carried by the separate «سند استلام الإنتاج» document.
 */
function saveReceipt(payload) {
  const rawItemId = int(payload.raw_item_id);
  const perBagOf = (id) => int(db.prepare('SELECT pieces_per_bag AS p FROM items WHERE id=?').get(id)?.p);
  const lines = (payload.lines || []).map((l) => {
    const itemId = int(l.item_id);
    const breaks = int(l.breaks);
    const bags = int(l.bags_used);
    // bag fractions: good pieces = bags × units-per-bag − breaks, unless typed in
    let good = l.good == null || l.good === '' ? null : int(l.good);
    if (good == null && bags > 0) good = Math.max(0, bags * perBagOf(itemId) - breaks);
    return {
      item_id: itemId,
      good: good || 0,
      defect_cans: int(l.defect_cans),
      defect_ampoules: int(l.defect_ampoules),
      bags_used: bags,
      breaks,
      note: l.note
    };
  }).filter((l) => l.item_id || l.good || l.defect_cans || l.defect_ampoules || l.bags_used || l.breaks);
  const cartonPieces = int(payload.carton_pieces);

  if (!rawItemId) throw new Error('اختر صنف المادة الخام في الترويسة');
  if (!payload.carton_no || !String(payload.carton_no).trim()) throw new Error('رقم الكرتونة مطلوب');
  if (cartonPieces <= 0) throw new Error('عدد حبات الكرتونة يجب أن يكون أكبر من صفر');
  if (!lines.length) throw new Error('أضف صفاً واحداً على الأقل للمنتجات التامة');
  lines.forEach((l, i) => {
    if (!l.item_id) throw new Error(`اختر المنتج التام في السطر ${i + 1}`);
    if (l.good + l.defect_cans + l.defect_ampoules <= 0) throw new Error(`أدخل كمية في السطر ${i + 1}`);
  });

  const produced = lines.reduce((a, l) => a + l.good + l.defect_cans + l.defect_ampoules, 0);
  const bagsTotal = int(payload.bags_used) || lines.reduce((a, l) => a + l.bags_used, 0);
  const shortage = Math.max(0, cartonPieces - produced);
  const surplus = Math.max(0, produced - cartonPieces);

  const id = int(payload.id) || null;
  const current = id ? db.prepare('SELECT doc_date FROM prod_receipts WHERE id=?').get(id) : null;
  if (id && !current) throw new Error('إيصال الإنتاج غير موجود');
  let newId = null;
  const docDate = String(payload.doc_date || current && current.doc_date || '').trim()
    || new Date().toISOString().slice(0, 10);
  const tx = db.transaction(() => {
    if (id) {
      db.prepare('DELETE FROM prod_receipt_lines WHERE receipt_id=?').run(id);
      db.prepare(
        `UPDATE prod_receipts SET doc_no=?, doc_date=?, issue_id=?, raw_item_id=?, carton_no=?, carton_pieces=?,
         bags_used=?, produced_total=?, shortage=?, surplus=?, note=?, updated_at=datetime('now','localtime') WHERE id=?`
      ).run(payload.doc_no, docDate, int(payload.issue_id) || null, rawItemId, String(payload.carton_no).trim(),
        cartonPieces, bagsTotal, produced, shortage, surplus, str(payload.note), id);
    } else {
      const info = db.prepare(
        `INSERT INTO prod_receipts(doc_no,doc_date,issue_id,raw_item_id,carton_no,carton_pieces,bags_used,produced_total,shortage,surplus,note)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`
      ).run(payload.doc_no || nextProdNo('prod_receipts', 'PRD'), docDate, int(payload.issue_id) || null,
        rawItemId, String(payload.carton_no).trim(), cartonPieces, bagsTotal, produced, shortage, surplus, str(payload.note));
      newId = info.lastInsertRowid;
    }
    const receiptId = id || newId;

    const insLine = db.prepare(
      'INSERT INTO prod_receipt_lines(receipt_id,item_id,good,defect_cans,defect_ampoules,bags_used,breaks,note) VALUES(?,?,?,?,?,?,?,?)'
    );

    for (const l of lines) {
      insLine.run(receiptId, l.item_id, l.good, l.defect_cans, l.defect_ampoules, l.bags_used, l.breaks, str(l.note));
    }
    return receiptId;
  });

  const savedId = tx();
  return getReceipt(savedId);
}

/**
 * What a daily production report touches. Since V4 it is a documentation
 * record only, so the answer is "nothing in the stock" — unless the report
 * was created before V4 and still carries legacy movements.
 */
function receiptImpact(id) {
  const r = getReceipt(id);
  if (!r) return null;
  const legacy = db.prepare(
    "SELECT COUNT(*) AS c FROM stock_moves WHERE doc_id=? AND doc_type IN ('receipt','bags')"
  ).get(id).c;
  return {
    doc: r,
    lines: [],
    legacyMoves: legacy,
    produced: r.produced_total,
    shortage: r.shortage,
    surplus: r.surplus,
    documentationOnly: true
  };
}

function whName(id) {
  const w = id ? getWarehouse(id) : null;
  return w ? w.name : 'غير محدد';
}

function deleteReceipt(id) {
  const impact = receiptImpact(id);
  if (!impact) throw new Error('التقرير غير موجود');
  db.transaction(() => {
    db.prepare("DELETE FROM stock_moves WHERE doc_id=? AND doc_type IN ('receipt','bags')").run(id);
    db.prepare('DELETE FROM prod_receipt_lines WHERE receipt_id=?').run(id);
    db.prepare('DELETE FROM prod_receipts WHERE id=?').run(id);
  })();
  return impact;
}

/** open issues, for the "linked issue" picker inside a receipt */
function listOpenIssues() {
  return db.prepare(
    `SELECT i.id, i.doc_no, i.pieces, i.cartons, it.code AS itemCode, it.name AS itemName, w.name AS warehouseName
     FROM prod_issues i JOIN items it ON it.id=i.item_id JOIN warehouses w ON w.id=i.warehouse_id
     ORDER BY i.id DESC LIMIT 100`
  ).all();
}

/* ------------------------------------------------------------------ *
 * V2 — tolling (النفخ للغير)
 * The customer hands us their own material. We blow it, return the good
 * pieces to them, and every defect stays on record as customer-owned scrap
 * in scrap_movements (is_customer = 1).
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * V7 — the tolling batch (دفعة العميل)
 *
 * The customer's raw material comes in as ONE batch and carries a number.
 * Every document that touches it points at that number:
 *   · «صرف خام إلى الإنتاج» → the material leaves the warehouse
 *   · «استلام المنتج التام»   → the boxes come back from the plant
 *   · «فاتورة مبيعات»        → the boxes go out to the customer
 *
 * The progress of the batch is READ from the ledger, never stored twice —
 * a counter that drifts away from the documents is worse than no counter.
 * ------------------------------------------------------------------ */

function tollingBatchRows() {
  return db.prepare(
    `SELECT t.*, p.name AS partyName, p.phone AS partyPhone,
            raw.code AS rawCode, raw.name AS rawName, raw.base_unit AS rawUnit,
            w.name AS warehouseName
     FROM tolling_orders t
     JOIN parties p ON p.id = t.party_id
     JOIN items raw ON raw.id = t.raw_item_id
     LEFT JOIN warehouses w ON w.id = t.warehouse_id
     ORDER BY t.id DESC`
  ).all();
}

/** the head of a batch — cheap, used by every document that points at it */
function getTollingBatch(id) {
  const r = db.prepare(
    `SELECT t.*, p.name AS partyName, p.phone AS partyPhone,
            raw.code AS rawCode, raw.name AS rawName, raw.base_unit AS rawUnit,
            raw.pieces_per_carton AS perCarton, raw.pieces_per_bag AS perBag,
            raw.unit_label AS unitLabel, raw.unit_pieces AS perUnit,
            w.name AS warehouseName
     FROM tolling_orders t
     JOIN parties p ON p.id = t.party_id
     JOIN items raw ON raw.id = t.raw_item_id
     LEFT JOIN warehouses w ON w.id = t.warehouse_id
     WHERE t.id=?`
  ).get(int(id) || 0);
  return r || null;
}

/** what really happened to this batch — read from the ledger */
function tollingProgress(batchId) {
  const r = db.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN d.kind='prod_issue' THEN -m.piece_delta ELSE 0 END),0) AS issued,
       COALESCE(SUM(CASE WHEN d.kind='prod_receipt' AND m.bucket='good' THEN m.piece_delta ELSE 0 END),0) AS produced_good,
       COALESCE(SUM(CASE WHEN d.kind='prod_receipt' AND m.bucket='defect' THEN m.piece_delta ELSE 0 END),0) AS produced_defect,
       COALESCE(SUM(CASE WHEN d.kind='sale' THEN -m.piece_delta ELSE 0 END),0) AS delivered
     FROM stock_moves m JOIN documents d ON d.id=m.doc_id AND d.kind=m.doc_type
     WHERE d.batch_id=?`
  ).get(int(batchId) || 0);
  return {
    issued: int(r.issued),
    producedGood: int(r.produced_good),
    producedDefect: int(r.produced_defect),
    delivered: int(r.delivered)
  };
}

/** the batches with their progress — the list the user sees */
function listTolling(limit = 200, opts = {}) {
  /* V38 — batches are scoped to the viewed year, but a batch that still has
     material in or products owed out stays visible: it is live work, not
     history, and hiding it would lose track of the customer's goods. */
  const scope = viewYearScope(opts);
  const inScope = (r) => {
    if (!scope) return true;
    const d = String(r.doc_date || '');
    return !d || (d >= scope.from && d <= scope.to);
  };
  const rows = tollingBatchRows().slice(0, int(limit) || 200);
  return rows.map((r) => {
    const p = tollingProgress(r.id);
    const remaining = int(r.pieces_in) - p.issued;
    const toDeliver = p.producedGood - p.delivered;
    const status = p.delivered > 0 && p.delivered >= p.producedGood
      ? 'delivered'
      : (p.producedGood > 0 ? 'ready' : (p.issued > 0 ? 'in-production' : 'received'));
    return { ...r, ...p, remaining, toDeliver, status };
  }).filter((r) => inScope(r) || r.remaining > 0 || r.toDeliver > 0 || r.status !== 'delivered');
}

/** one batch with its progress */
function getTolling(id) {
  const r = getTollingBatch(id);
  if (!r) return null;
  const p = tollingProgress(r.id);
  const remaining = int(r.pieces_in) - p.issued;
  const toDeliver = p.producedGood - p.delivered;
  const status = p.delivered > 0 && p.delivered >= p.producedGood
    ? 'delivered'
    : (p.producedGood > 0 ? 'ready' : (p.issued > 0 ? 'in-production' : 'received'));
  return { ...r, ...p, remaining, toDeliver, status };
}

/**
 * «استلام خام عميل» — the batch is created here. Only the INCOMING move is
 * written: the material is now in the warehouse, still owned by the customer.
 * The way out of the warehouse is the unified «صرف خام إلى الإنتاج», and the
 * way back in is «استلام المنتج التام».
 */
function saveTolling(payload) {
  const partyId = int(payload.party_id);
  const rawItemId = int(payload.raw_item_id);
  const piecesIn = int(payload.pieces_in);
  const whId = int(payload.warehouse_id) || (getMainWarehouse() || {}).id || null;
  const id = int(payload.id) || null;
  const current = id ? db.prepare('SELECT doc_date FROM tolling_orders WHERE id=?').get(id) : null;
  if (id && !current) throw new Error('دفعة النفخ غير موجودة');
  const docDate = String(payload.doc_date || current && current.doc_date || '').trim();

  if (!partyId) throw new Error('اختر العميل (صاحب الخامة) من القائمة');
  if (!rawItemId) throw new Error('اختر صنف المادة الخام المستلمة');
  if (piecesIn <= 0) throw new Error('عدد الحبات المستلمة يجب أن يكون أكبر من صفر');
  if (!whId) throw new Error('اختر المخزن الذي دخلت إليه خامة العميل');
  if (!docDate) throw new Error('تاريخ الدفعة مطلوب');
  const raw = db.prepare('SELECT code,name FROM items WHERE id=?').get(rawItemId);
  if (!raw) throw new Error('الصنف غير موجود');

  const tx = db.transaction(() => {
    const docNo = (payload.doc_no || '').trim() || nextProdNo('tolling_orders', 'TOL');
    let orderId = id;
    if (orderId) {
      db.prepare(
        `UPDATE tolling_orders SET doc_no=?, doc_date=?, party_id=?, raw_item_id=?, warehouse_id=?,
         pieces_in=?, bags_in=?, note=?, updated_at=datetime('now','localtime') WHERE id=?`
      ).run(docNo, docDate, partyId, rawItemId, whId, piecesIn,
        int(payload.bags_in), str(payload.note), orderId);
      /* the old incoming movement goes away with the old numbers — the
         ledger must show the batch as it is now, not as it was */
      db.prepare("DELETE FROM stock_moves WHERE doc_id=? AND doc_type='tolling_in'").run(orderId);
    } else {
      const info = db.prepare(
        `INSERT INTO tolling_orders(doc_no,doc_date,party_id,raw_item_id,warehouse_id,pieces_in,bags_in,note)
         VALUES(?,?,?,?,?,?,?,?)`
      ).run(docNo, docDate, partyId, rawItemId, whId, piecesIn,
        int(payload.bags_in), str(payload.note));
      orderId = info.lastInsertRowid;
    }
    const realNo = db.prepare('SELECT doc_no FROM tolling_orders WHERE id=?').get(orderId).doc_no;
    db.prepare(
      `INSERT INTO stock_moves(item_id,warehouse_id,bucket,piece_delta,carton_qty,bag_qty,doc_type,doc_id,doc_no,party_id,is_customer,note,move_date)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(rawItemId, whId, 'good', piecesIn, 0, int(payload.bags_in), 'tolling_in', orderId, realNo,
      partyId, 1, str(payload.note) || `استلام خامة العميل — ${raw.name}`, docDate);
    return orderId;
  });

  const savedId = tx();
  return getTolling(savedId);
}

/** every movement of this batch — the batch's own + the documents that use it */
function tollingImpact(id) {
  const doc = getTolling(id);
  if (!doc) return null;
  const moves = db.prepare(
    `SELECT m.bucket, m.piece_delta AS delta, i.code AS itemCode, i.name AS itemName,
            w.name AS warehouseName, m.doc_type, m.doc_no
     FROM stock_moves m
     JOIN items i ON i.id=m.item_id
     LEFT JOIN warehouses w ON w.id=m.warehouse_id
     WHERE (m.doc_type='tolling_in' AND m.doc_id=?)
        OR m.doc_id IN (SELECT id FROM documents WHERE batch_id=?)
     ORDER BY m.id`
  ).all(int(id) || 0, int(id) || 0);
  const lines = moves.map((m) => ({
    item: `${m.itemCode} — ${m.itemName}`,
    wh: m.warehouseName,
    dir: m.delta > 0 ? 'إضافة' : 'خصم',
    qty: `${Math.abs(m.delta)} ${AR_BUCKET[m.bucket]}`,
    doc: m.doc_no
  }));
  const docs = db.prepare(
    'SELECT id, kind, doc_no, doc_date FROM documents WHERE batch_id=? ORDER BY id'
  ).all(int(id) || 0);
  return { doc, lines, docs, totalGood: doc.producedGood, totalDefect: doc.producedDefect };
}

/**
 * The batch is deleted — but only when nothing uses it yet.
 *
 * A batch whose material already left for the plant cannot just vanish:
 * the documents that used it would keep their movements, and the ledger
 * would show a negative balance for a material that never came in. So the
 * batch is refused while a document points at it, and the message names
 * the documents that must go first.
 */
function deleteTolling(id) {
  const impact = tollingImpact(id);
  if (!impact) throw new Error('الدفعة غير موجودة');
  const used = db.prepare(
    'SELECT kind, doc_no FROM documents WHERE batch_id=? ORDER BY id'
  ).all(int(id) || 0);
  if (used.length) {
    const names = used.map((d) => `${d.doc_no}`).join('، ');
    throw new Error(`هذه الدفعة مستخدمة في ${used.length} مستند (${names}) — احذف المستندات أولاً ثم احذف الدفعة.`);
  }
  db.transaction(() => {
    db.prepare("DELETE FROM stock_moves WHERE doc_id=? AND doc_type='tolling_in'").run(int(id));
    db.prepare('DELETE FROM tolling_orders WHERE id=?').run(int(id));
  })();
  return impact;
}

/** customer-owned scrap register — is_customer = 1 rows only when asked for */
function listScrap(filters = {}) {
  const onlyCustomer = filters.onlyCustomer ? 1 : null;
  const itemId = int(filters.itemId) || null;
  const partyId = int(filters.partyId) || null;
  const scope = viewYearScope(filters);
  return db.prepare(
    `SELECT s.*, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
            p.name AS partyName, w.name AS warehouseName
     FROM scrap_movements s
     LEFT JOIN items i ON i.id = s.item_id
     LEFT JOIN parties p ON p.id = s.party_id
     LEFT JOIN warehouses w ON w.id = s.warehouse_id
     WHERE (? IS NULL OR s.is_customer = 1)
       AND (? IS NULL OR s.item_id = ?)
       AND (? IS NULL OR s.party_id = ?)
       AND (? IS NULL OR date(s.created_at) IS NULL OR date(s.created_at) BETWEEN ? AND ?)
     ORDER BY s.id DESC LIMIT ?`
  ).all(onlyCustomer, itemId, itemId, partyId, partyId,
    scope ? scope.from : null, scope ? scope.from : null, scope ? scope.to : null,
    int(filters.limit) || 300);
}

function deleteScrap(id) {
  const row = db.prepare('SELECT * FROM scrap_movements WHERE id=?').get(id);
  if (!row) throw new Error('سجل الهدر غير موجود');
  db.transaction(() => {
    if (row.doc_type === 'tolling_order') {
      db.prepare("DELETE FROM stock_moves WHERE doc_id=? AND doc_type='scrap' AND item_id=?").run(row.doc_id, row.item_id);
    }
    db.prepare('DELETE FROM scrap_movements WHERE id=?').run(id);
  })();
  return row;
}

/* ------------------------------------------------------------------ *
 * V2 — production archive: a written record, zero stock effect
 * ------------------------------------------------------------------ */

function listArchive(limit = 300, opts = {}) {
  const scope = viewYearScope(opts);
  return db.prepare(
    `SELECT a.*, raw.code AS rawCode, raw.name AS rawName,
            pr.code AS productCode, pr.name AS productName,
            a.good + a.defect AS processed
     FROM prod_archive a
     LEFT JOIN items raw ON raw.id = a.raw_item_id
     LEFT JOIN items pr ON pr.id = a.product_item_id
     WHERE (? IS NULL OR a.doc_date IS NULL OR a.doc_date BETWEEN ? AND ?)
     ORDER BY a.id DESC LIMIT ?`
  ).all(scope ? scope.from : null, scope ? scope.from : null, scope ? scope.to : null, limit);
}

function getArchive(id) {
  return db.prepare(
    `SELECT a.*, raw.code AS rawCode, raw.name AS rawName, pr.code AS productCode, pr.name AS productName
     FROM prod_archive a
     LEFT JOIN items raw ON raw.id = a.raw_item_id
     LEFT JOIN items pr ON pr.id = a.product_item_id
     WHERE a.id=?`
  ).get(id) || null;
}

/** archive rows never touch stock_moves — that is the whole point of the screen */
function saveArchive(payload) {
  const id = int(payload.id) || null;
  const current = id ? db.prepare('SELECT doc_date FROM prod_archive WHERE id=?').get(id) : null;
  if (id && !current) throw new Error('السجل غير موجود');
  const docDate = String(payload.doc_date || current && current.doc_date || '').trim();
  if (!docDate) throw new Error('تاريخ الأرشيف مطلوب');
  const row = {
    doc_no: (payload.doc_no || '').trim() || nextProdNo('prod_archive', 'ARC'),
    doc_date: docDate,
    shift: str(payload.shift),
    machine: str(payload.machine),
    raw_item_id: int(payload.raw_item_id) || null,
    product_item_id: int(payload.product_item_id) || null,
    cartons: int(payload.cartons),
    bags: int(payload.bags),
    good: int(payload.good),
    defect: int(payload.defect),
    pieces: int(payload.pieces) || int(payload.good) + int(payload.defect),
    note: str(payload.note)
  };
  if (id) {
    db.prepare(
      `UPDATE prod_archive SET doc_no=?, doc_date=?, shift=?, machine=?, raw_item_id=?, product_item_id=?,
       cartons=?, bags=?, good=?, defect=?, pieces=?, note=?, updated_at=datetime('now','localtime') WHERE id=?`
    ).run(row.doc_no, row.doc_date, row.shift, row.machine, row.raw_item_id, row.product_item_id,
      row.cartons, row.bags, row.good, row.defect, row.pieces, row.note, id);
    return getArchive(id);
  }
  const info = db.prepare(
    `INSERT INTO prod_archive(doc_no,doc_date,shift,machine,raw_item_id,product_item_id,cartons,bags,good,defect,pieces,note)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(row.doc_no, row.doc_date, row.shift, row.machine, row.raw_item_id, row.product_item_id,
    row.cartons, row.bags, row.good, row.defect, row.pieces, row.note);
  return getArchive(info.lastInsertRowid);
}

function deleteArchive(id) {
  const row = getArchive(id);
  if (!row) throw new Error('السجل غير موجود');
  db.prepare('DELETE FROM prod_archive WHERE id=?').run(id);
  return row;
}

/* ------------------------------------------------------------------ *
 * reports — one dynamic query used by the report center
 * ------------------------------------------------------------------ */

/**
 * Returns every ledger row matching the filters, with a per-item moving
 * balance computed over the whole filtered timeline, then trimmed to the
 * requested date range. Totals are returned separately so the UI never
 * re-adds a document's invoice value once per line.
 *
 * V2: `buckets` is an array (default: good only), IN/OUT are split into their
 * own columns, and `byLocation` adds the optional per-hangar breakdown.
 */
function reportQuery(filters = {}) {
  const whId = int(filters.warehouseId) || null;
  const itemId = int(filters.itemId) || null;
  const partyId = int(filters.partyId) || null;
  const kind = filters.kind || '';
  const from = (filters.dateFrom || '').trim();
  const to = (filters.dateTo || '').trim();
  const wanted = Array.isArray(filters.buckets) && filters.buckets.length
    ? filters.buckets.filter((b) => BUCKETS.includes(b))
    : (filters.bucket ? [filters.bucket] : ['good']);
  const buckets = wanted.length ? wanted : BUCKETS.slice();
  const includeCustomer = filters.includeCustomer === true;
  const onlyCustomer = filters.onlyCustomer === true;

  const where = [`m.bucket IN (${buckets.map(() => '?').join(',')})`];
  const params = buckets.slice();
  if (whId) { where.push('m.warehouse_id = ?'); params.push(whId); }
  if (itemId) { where.push('m.item_id = ?'); params.push(itemId); }
  if (partyId) { where.push('m.party_id = ?'); params.push(partyId); }
  if (kind) { where.push('m.doc_type = ?'); params.push(kind); }
  if (from) { where.push('m.move_date >= ?'); params.push(from); }
  if (to) { where.push('m.move_date <= ?'); params.push(to); }
  if (onlyCustomer) where.push('m.is_customer = 1');
  else if (!includeCustomer) where.push('m.is_customer = 0');

  const sql = `
    SELECT m.id, m.created_at AS createdAt, m.move_date AS moveDate, m.piece_delta AS delta, m.carton_qty AS cartons,
           m.bag_qty AS bags, m.bucket AS bucket, m.doc_type AS docType, m.doc_id AS docId,
           m.doc_no AS docNo, m.note AS note, m.party_id AS partyId, m.is_customer AS isCustomer,
           m.warehouse_id AS warehouseId,
           i.id AS itemId, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
           i.pieces_per_carton AS perCarton, i.pieces_per_bag AS perBag,
           w.name AS warehouseName, w.kind AS warehouseKind,
           p.name AS partyName,
           d.invoice_value AS invoiceValue, d.batch_id AS batchId
    FROM stock_moves m
    JOIN items i ON i.id = m.item_id
    JOIN warehouses w ON w.id = m.warehouse_id
    LEFT JOIN parties p ON p.id = m.party_id
    LEFT JOIN documents d ON d.id = m.doc_id AND d.kind = m.doc_type
    WHERE ${where.join(' AND ')}
    ORDER BY m.move_date, m.id`;

  const rows = db.prepare(sql).all(...params);

  // moving balance per item across the whole filtered timeline
  const running = {};
  const seenDoc = new Set();
  for (const r of rows) {
    running[r.itemId] = (running[r.itemId] || 0) + r.delta;
    r.movingBalance = running[r.itemId];
    r.inQty = r.delta > 0 ? r.delta : 0;
    r.outQty = r.delta < 0 ? -r.delta : 0;
    const key = `${r.docType}:${r.docId || r.id}`;
    r.docFirst = seenDoc.has(key) ? 0 : 1;
    seenDoc.add(key);
  }

  // date filtering now happens in SQL on move_date (the document's business date)
  const inRange = rows;

  // current balance per item, over every warehouse (all warehouses are equal)
  const mainBal = {};
  const mb = db.prepare(
    `SELECT item_id AS id,
            COALESCE(SUM(piece_delta),0) AS total,
            COALESCE(SUM(CASE WHEN bucket='good' THEN piece_delta ELSE 0 END),0) AS good,
            COALESCE(SUM(CASE WHEN bucket='defect' THEN piece_delta ELSE 0 END),0) AS defect
     FROM stock_moves GROUP BY item_id`
  ).all();
  mb.forEach((r) => (mainBal[r.id] = r));

  let qty = 0;
  let value = 0;
  let nonNumeric = 0;
  const byBucket = { good: 0, defect: 0 };
  const inByBucket = {};
  const outByBucket = {};
  buckets.forEach((b) => { inByBucket[b] = 0; outByBucket[b] = 0; });
  for (const r of inRange) {
    qty += r.delta;
    byBucket[r.bucket] = (byBucket[r.bucket] || 0) + r.delta;
    if (inByBucket[r.bucket] != null) inByBucket[r.bucket] += r.inQty;
    if (outByBucket[r.bucket] != null) outByBucket[r.bucket] += r.outQty;
    if (r.docFirst && r.invoiceValue) {
      const n = parseMoney(r.invoiceValue);
      if (n == null) nonNumeric += 1;
      else value += n;
    }
  }

  const locationTotals = {};
  if (filters.byLocation) {
    const loc = db.prepare(
      `SELECT m.warehouse_id AS id, w.name AS name, w.code AS code,
              COALESCE(SUM(CASE WHEN m.piece_delta>0 THEN m.piece_delta ELSE 0 END),0) AS inQty,
              COALESCE(SUM(CASE WHEN m.piece_delta<0 THEN -m.piece_delta ELSE 0 END),0) AS outQty,
              COALESCE(SUM(m.piece_delta),0) AS net
       FROM stock_moves m JOIN warehouses w ON w.id = m.warehouse_id
       WHERE m.bucket IN (${buckets.map(() => '?').join(',')})
       GROUP BY m.warehouse_id, w.name, w.code ORDER BY w.name`
    ).all(...buckets);
    loc.forEach((l) => (locationTotals[l.id] = l));
  }

  return {
    rows: inRange.map((r) => ({
      ...r,
      bucketAr: AR_BUCKET[r.bucket],
      docTypeAr: (DOC_LABELS_ALL[r.docType] || r.docType) + (r.batchId ? ' — خامة عميل' : ''),
      locationName: (filters.byLocation && locationTotals[r.warehouseId]) ? locationTotals[r.warehouseId].name : null,
      mainBalance: mainBal[r.itemId] ? mainBal[r.itemId].total : 0,
      mainGood: mainBal[r.itemId] ? mainBal[r.itemId].good : 0,
      mainDefect: mainBal[r.itemId] ? mainBal[r.itemId].defect : 0
    })),
    totals: {
      rows: inRange.length,
      qty,
      value,
      nonNumeric,
      byBucket,
      inByBucket,
      outByBucket,
      buckets,
      bucketLabels: buckets.map((b) => AR_BUCKET[b]),
      locations: filters.byLocation ? Object.values(locationTotals) : []
    },
    columns: [
      'createdAt', 'docNo', 'docType', 'partyName', 'itemCode', 'itemName',
      'warehouseName', 'bucketAr', 'cartons', 'bags', 'delta', 'mainBalance', 'movingBalance',
      'invoiceValue', 'note'
    ]
  };
}

function parseMoney(text) {
  const cleaned = String(text == null ? '' : text)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/,/g, '')
    .replace(/[^\d.\-]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '.') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/** distinct filter values for the report screen */
function reportFacets() {
  return {
    docTypes: db.prepare('SELECT DISTINCT doc_type AS v FROM stock_moves ORDER BY v').all().map((r) => r.v),
    warehouses: listWarehouses().map((w) => ({ id: w.id, name: w.name, kind: w.kind }))
  };
}

/* ------------------------------------------------------------------ *
 * dashboard / summary — one warehouse, so totals span every hangar
 * ------------------------------------------------------------------ */

function sumBucket(bucket) {
  const row = bucket
    ? db.prepare('SELECT COALESCE(SUM(piece_delta),0) AS p FROM stock_moves WHERE bucket=? AND is_customer=0').get(bucket)
    : db.prepare('SELECT COALESCE(SUM(piece_delta),0) AS p FROM stock_moves WHERE is_customer=0').get();
  return row.p;
}

function summary() {
  const items = db.prepare('SELECT COUNT(*) AS c FROM items WHERE is_active=1').get().c;
  const mainPieces = sumBucket(null);
  const mainGood = sumBucket('good');
  const mainDefect = sumBucket('defect');
  const customerPieces = db.prepare('SELECT COALESCE(SUM(piece_delta),0) AS p FROM stock_moves WHERE is_customer=1').get().p;
  const today = db.prepare("SELECT COUNT(*) AS c FROM stock_moves WHERE move_date=date('now','localtime')").get().c;
  /* V38 — document/move counters follow the viewed fiscal year; the stock
     balances above stay cumulative on purpose (they are the real ledger) */
  const scope = viewYearScope();
  const docs = db.prepare(
    'SELECT COUNT(*) AS c FROM documents WHERE (? IS NULL OR doc_date IS NULL OR doc_date BETWEEN ? AND ?)'
  ).get(scope ? scope.from : null, scope ? scope.from : null, scope ? scope.to : null).c;
  const todayDocs = db.prepare("SELECT COUNT(*) AS c FROM documents WHERE doc_date=date('now','localtime')").get().c;
  const all = listItems('');
  const alerts = all.filter((i) => i.alertLowGood || i.alertHighDefect).length;
  return {
    items,
    warehouses: db.prepare('SELECT COUNT(*) AS c FROM warehouses').get().c,
    hangars: 0,
    parties: db.prepare('SELECT COUNT(*) AS c FROM parties').get().c,
    documents: docs,
    todayDocs,
    moves: db.prepare(
      'SELECT COUNT(*) AS c FROM stock_moves WHERE (? IS NULL OR move_date IS NULL OR move_date BETWEEN ? AND ?)'
    ).get(scope ? scope.from : null, scope ? scope.from : null, scope ? scope.to : null).c,
    mainPieces, mainGood, mainDefect,
    customerPieces,
    todayMoves: today,
    alerts,
    dbPath,
    mainWarehouse: null
  };
}

function stats() {
  return summary();
}

function int(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/* Report aggregates keep fractions: carton/bag/custom conversions are derived
   numbers, not counts to truncate. */
function quantityNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Daily report: every active item × every warehouse, with what entered on the
 * chosen day (move_date) and the current remaining balance. Per-warehouse
 * subtotals plus a grand total across all warehouses. Quantities are in each
 * item's base unit; buckets default to good only.
 */
function dailyReport(filters = {}) {
  const today = db.prepare("SELECT date('now','localtime') AS d").get().d;
  /* V7 — the report takes a PERIOD, not a single day. The old single date
     still works: it becomes a period of one day. */
  /* V34.5 — «كل الفترات» is an explicit choice, not an empty date that
     silently becomes today. Old callers that omit both dates still get today. */
  const allPeriods = filters.allPeriods === true;
  let from = (filters.dateFrom || '').trim();
  let to = (filters.dateTo || '').trim();
  const one = (filters.date || '').trim();
  if (!allPeriods) {
    if (!from && !to) { from = one || today; to = one || today; }
    if (!from) from = to;
    if (!to) to = from;
  } else {
    from = '';
    to = '';
  }
  const wanted = Array.isArray(filters.buckets) && filters.buckets.length
    ? filters.buckets.filter((b) => BUCKETS.includes(b)) : ['good'];
  const buckets = wanted.length ? wanted : BUCKETS.slice();
  const ph = buckets.map(() => '?').join(',');
  const custWhere = filters.includeCustomer === true ? '' : 'AND m.is_customer = 0';

  /* V9 — the opening balance is NOT a movement of the period.
     It used to be counted as «وارد اليوم», so the first day of every item
     looked as if the warehouse had received its whole opening stock. The
     customer asked for it to disappear from the reports unless he asks for
     it. It stays in the BALANCE (that is the true stock) and it is reported
     as a number of its own so the screen can show it in a separate column. */
  /* V33 — the opening balance is NEVER a movement of the period. Even when
     the user ticks «إظهار الافتتاحي», the opening stays in its own column
     (openRows below) and is never mixed into «وارد / صادر» of the period. */
  const openWhere = "AND m.doc_type NOT IN ('opening','reset','stocktake')";

  /* V9 — the daily report takes the same filters as the document reports.
     An empty value means «الكل»: no constraint at all, not a match on ''. */
  const extra = [];
  const extraParams = [];
  const kinds = strList(filters.kind);
  if (kinds.length) { extra.push(`m.doc_type IN (${holes(kinds)})`); extraParams.push(...kinds); }
  const partyIds = idList(filters.partyId);
  if (partyIds.length) { extra.push(`m.party_id IN (${holes(partyIds)})`); extraParams.push(...partyIds); }
  const itemIds = idList(filters.itemId);
  if (itemIds.length) { extra.push(`m.item_id IN (${holes(itemIds)})`); extraParams.push(...itemIds); }
  const whIds = idList(filters.warehouseId);
  if (whIds.length) { extra.push(`m.warehouse_id IN (${holes(whIds)})`); extraParams.push(...whIds); }
  const cats = strList(filters.category);
  const catWhere = cats.length ? `AND IFNULL(i.category,'') IN (${holes(cats)})` : '';
  const catParams = cats.slice();
  const extraSql = extra.length ? 'AND ' + extra.join(' AND ') : '';

  const dateWhere = allPeriods ? '1=1' : 'm.move_date BETWEEN ? AND ?';
  const dateParams = allPeriods ? [] : [from, to];
  const moves = db.prepare(`
    SELECT m.item_id AS itemId, m.warehouse_id AS warehouseId,
           SUM(CASE WHEN m.piece_delta>0 THEN m.piece_delta ELSE 0 END) AS inQty,
           SUM(CASE WHEN m.piece_delta<0 THEN -m.piece_delta ELSE 0 END) AS outQty
    FROM stock_moves m JOIN items i ON i.id = m.item_id
    WHERE ${dateWhere} AND m.bucket IN (${ph}) ${custWhere} ${openWhere} ${extraSql} ${catWhere}
    GROUP BY m.item_id, m.warehouse_id
  `).all(...dateParams, ...buckets, ...extraParams, ...catParams);

  const bal = db.prepare(`
    SELECT m.item_id AS itemId, m.warehouse_id AS warehouseId,
           SUM(m.piece_delta) AS balance
    FROM stock_moves m JOIN items i ON i.id = m.item_id
    WHERE m.bucket IN (${ph}) ${custWhere} ${extraSql} ${catWhere}
    GROUP BY m.item_id, m.warehouse_id
  `).all(...buckets, ...extraParams, ...catParams);

  /* V34.5 — the balance AS IT STOOD at the end of the chosen date, kept
     beside the live current balance (`bal`). «كل الفترات» has no date cut,
     so its as-of balance is the live one and the extra column stays hidden. */
  const asOfDate = allPeriods ? '' : to;
  const balAtDate = db.prepare(`
    SELECT m.item_id AS itemId, m.warehouse_id AS warehouseId,
           SUM(m.piece_delta) AS balanceAtDate
    FROM stock_moves m JOIN items i ON i.id = m.item_id
    WHERE m.bucket IN (${ph}) ${custWhere} ${asOfDate ? 'AND m.move_date <= ?' : ''} ${extraSql} ${catWhere}
    GROUP BY m.item_id, m.warehouse_id
  `).all(...buckets, ...(asOfDate ? [asOfDate] : []), ...extraParams, ...catParams);

  /* the opening, kept apart so it can be shown on request without ever
     being mixed into the period's own movements */
  const openRows = db.prepare(`
    SELECT m.item_id AS itemId, m.warehouse_id AS warehouseId,
           SUM(m.piece_delta) AS opening
    FROM stock_moves m JOIN items i ON i.id = m.item_id
    WHERE m.doc_type='opening' AND m.bucket IN (${ph}) ${custWhere} ${extraSql} ${catWhere}
    GROUP BY m.item_id, m.warehouse_id
  `).all(...buckets, ...extraParams, ...catParams);

  const mvMap = {}; moves.forEach((r) => (mvMap[`${r.itemId}:${r.warehouseId}`] = r));
  const balMap = {}; bal.forEach((r) => (balMap[`${r.itemId}:${r.warehouseId}`] = r.balance));
  const balAtMap = {}; balAtDate.forEach((r) => (balAtMap[`${r.itemId}:${r.warehouseId}`] = r.balanceAtDate));
  const openMap = {}; openRows.forEach((r) => (openMap[`${r.itemId}:${r.warehouseId}`] = r.opening));

  const allWhs = listWarehouses().map((w) => ({ id: w.id, code: w.code, name: w.name, location: w.location || '' }));
  const whs = whIds.length ? allWhs.filter((w) => whIds.includes(w.id)) : allWhs;
  const items = db.prepare(
    `SELECT id, code, name, base_unit, IFNULL(category,'') AS category,
            pieces_per_carton AS perCarton, pieces_per_bag AS perBag,
            unit_label AS unitLabel, unit_pieces AS perUnit FROM items
     WHERE is_active=1 ${itemIds.length ? `AND id IN (${holes(itemIds)})` : ''} ${cats.length ? `AND IFNULL(category,'') IN (${holes(cats)})` : ''}
     ORDER BY code`
  ).all(...itemIds, ...catParams);

  const warehouseTotals = {}; whs.forEach((w) => (warehouseTotals[w.id] = { inQty: 0, outQty: 0, balance: 0, balanceAtDate: 0, opening: 0 }));
  const grand = { inQty: 0, outQty: 0, balance: 0, balanceAtDate: 0, opening: 0 };

  const rows = items.map((it) => {
    const cells = {}; let totalIn = 0, totalOut = 0, totalBalance = 0, totalBalanceAtDate = 0, totalOpening = 0;
    for (const w of whs) {
      const mv = mvMap[`${it.id}:${w.id}`] || { inQty: 0, outQty: 0 };
      const balance = balMap[`${it.id}:${w.id}`] || 0;
      const balanceAtDate = balAtMap[`${it.id}:${w.id}`] || 0;
      const opening = openMap[`${it.id}:${w.id}`] || 0;
      cells[w.id] = { inQty: mv.inQty, outQty: mv.outQty, balance, balanceAtDate, opening };
      totalIn += mv.inQty; totalOut += mv.outQty; totalBalance += balance; totalBalanceAtDate += balanceAtDate;
      totalOpening += opening;
      warehouseTotals[w.id].inQty += mv.inQty;
      warehouseTotals[w.id].outQty += mv.outQty;
      warehouseTotals[w.id].balance += balance;
      warehouseTotals[w.id].balanceAtDate += balanceAtDate;
      warehouseTotals[w.id].opening += opening;
    }
    grand.inQty += totalIn; grand.outQty += totalOut; grand.balance += totalBalance;
    grand.balanceAtDate += totalBalanceAtDate; grand.opening += totalOpening;
    return {
      itemId: it.id, itemCode: it.code, itemName: it.name, baseUnit: it.base_unit, category: it.category,
      perCarton: it.perCarton, perBag: it.perBag, unitLabel: it.unitLabel, perUnit: it.perUnit,
      cells, totalIn, totalOut, totalBalance, totalBalanceAtDate, totalOpening
    };
  });

  /* V9 — a total for every unit that appears, never one number that mixes
     ampoules with covers. Grouped by the unit text the user himself typed. */
  const unitMap = {};
  rows.forEach((r) => {
    const u = r.baseUnit || 'حبة';
    if (!unitMap[u]) unitMap[u] = { unit: u, inQty: 0, outQty: 0, balance: 0, balanceAtDate: 0, opening: 0, items: 0, itemDetails: [] };
    unitMap[u].inQty += r.totalIn; unitMap[u].outQty += r.totalOut;
    unitMap[u].balance += r.totalBalance; unitMap[u].balanceAtDate += r.totalBalanceAtDate;
    unitMap[u].opening += r.totalOpening;
    unitMap[u].items += 1;
    unitMap[u].itemDetails.push({
      itemId: r.itemId, itemName: r.itemName, baseUnit: u,
      perCarton: r.perCarton, perBag: r.perBag, unitLabel: r.unitLabel, perUnit: r.perUnit,
      inQty: r.totalIn, outQty: r.totalOut, balance: r.totalBalance,
      balanceAtDate: r.totalBalanceAtDate, opening: r.totalOpening
    });
  });
  const totalsByUnit = Object.values(unitMap);

  return {
    date: to || today, from, to, asOfDate,
    period: allPeriods ? 'all' : (from === to ? 'day' : 'range'),
    buckets, bucketLabels: buckets.map((b) => AR_BUCKET[b]), warehouses: whs,
    rows, warehouseTotals, grand, totalsByUnit,
    includeOpening: filters.includeOpening === true
  };
}

/* ------------------------------------------------------------------ *
 * V4 — ready-made reports.
 *
 * Every report shares ONE shape so the report window can render any of
 * them without special-casing:
 *   { report, title, columns:[{key,label,num?,money?}], rows:[], totals:{...} }
 * All of them honour the same period filter (from / to on move_date).
 * ------------------------------------------------------------------ */

/** the catalogue the report window renders as a ready-made list */
const REPORTS = [
  { key: 'movements', title: 'حركة المخزون', hint: 'كل حركات الدخول والخروج بالتفصيل', landscape: true },
  { key: 'stock_status', title: 'أرصدة الأصناف', hint: 'الرصيد الحالي لكل صنف في كل مخزن', landscape: false },
  { key: 'item_ledger', title: 'كشف حساب صنف', hint: 'حركة الصنف سطراً سطراً مع الرصيد الجاري', landscape: false },
  { key: 'warehouse_flow', title: 'حركة المخازن', hint: 'الداخل والخالص لكل مخزن خلال الفترة', landscape: false },
  { key: 'movement_summary', title: 'ملخص الحركات', hint: 'عدد وقيمة كل نوع مستند', landscape: false },
  { key: 'shortage', title: 'الأصناف الناقصة', hint: 'ما وصل حد التنبيه أو نفد من المخزون', landscape: false },
  { key: 'damage', title: 'التالف والهدر', hint: 'حركة التالف والهدر لكل صنف', landscape: false },
  { key: 'party_balance', title: 'حساب الأطراف', hint: 'ماذا دخل وماذا خرج لكل عميل أو مورد', landscape: false },
  { key: 'production_gap', title: 'عجز وتالف الإنتاج', hint: 'عجز الكراتين وتالفها — تقرير توثيقي بلا أثر على المخزون', landscape: true },
  { key: 'today_sales', title: 'مبيعات اليوم', hint: 'فواتير مبيعات اليوم — كل فاتورة بسطرها', landscape: false },
  { key: 'production_receipts', title: 'استلام الإنتاج', hint: 'ما استلمه المصنع من العلب — كل سند استلام بسطره', landscape: false },
  { key: 'customer_account', title: 'حساب العملاء', hint: 'ماذا دخل وماذا خرج لكل عميل', landscape: false },
  { key: 'supplier_account', title: 'حساب الموردين', hint: 'ماذا دخل وماذا خرج لكل مورد', landscape: false },
  { key: 'documents_report', title: 'تقرير المستندات', hint: 'كل مستند على سطر — مرتّب بالرقم الخارجي', landscape: true }
];

/**
 * V9 — the money the customer typed is stored as FORMATTED text.
 *
 * His own database holds «412,500» and «178,750», because the editor writes
 * the value with SamDB.money(). Number('412,500') is NaN, so every invoice
 * column showed 0 and every total was nonsense. The number must be read the
 * way the renderer's own parseNum reads it: take the digits, the point and
 * the sign, and leave the thousands separators behind.
 */
function moneyNum(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const x = Number(String(v).replace(/[^\d.\-]/g, ''));
  return Number.isFinite(x) ? x : 0;
}

/**
 * V9 — a filter carries ONE choice or SEVERAL. An empty list means «الكل»:
 * no constraint at all. The scalar form keeps working, so every old caller
 * (and every old check) is untouched.
 */
function idList(v) {
  const arr = Array.isArray(v) ? v : [v];
  return arr.map((x) => int(x)).filter((x) => x > 0);
}
function strList(v) {
  const arr = Array.isArray(v) ? v : [v];
  return arr.map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
}
const holes = (list) => list.map(() => '?').join(',');

function reportRange(filters) {
  const from = (filters.dateFrom || '').trim();
  const to = (filters.dateTo || '').trim();
  const where = [];
  const params = [];
  if (from) { where.push('m.move_date >= ?'); params.push(from); }
  if (to) { where.push('m.move_date <= ?'); params.push(to); }
  return { where, params };
}

/** أرصدة الأصناف: current balance of every item, split per warehouse */
function stockStatusReport(filters = {}) {
  const whId = int(filters.warehouseId) || null;
  const itemId = int(filters.itemId) || null;
  const where = ['m.is_customer = 0'];
  const params = [];
  if (whId) { where.push('m.warehouse_id = ?'); params.push(whId); }
  if (itemId) { where.push('m.item_id = ?'); params.push(itemId); }
  const rows = db.prepare(
    `SELECT i.id AS itemId, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
            i.min_good_alert AS minAlert, i.max_defect_alert AS maxDefect,
            w.id AS warehouseId, w.name AS warehouseName,
            COALESCE(SUM(CASE WHEN m.bucket='good' THEN m.piece_delta ELSE 0 END),0) AS good,
            COALESCE(SUM(CASE WHEN m.bucket='defect' THEN m.piece_delta ELSE 0 END),0) AS defect,
            COALESCE(SUM(m.piece_delta),0) AS total
     FROM stock_moves m
     JOIN items i ON i.id = m.item_id
     JOIN warehouses w ON w.id = m.warehouse_id
     WHERE ${where.join(' AND ')}
     GROUP BY i.id, w.id
     HAVING good <> 0 OR defect <> 0 OR total <> 0
     ORDER BY i.code, w.name`
  ).all(...params);

  /* V7 — the total of EVERY warehouse for each item, so the report can show
     one column that gathers them all (even when the report is filtered by
     one warehouse, the item's real total stays visible). */
  const allRows = db.prepare(
    `SELECT i.id AS itemId,
            COALESCE(SUM(CASE WHEN m.bucket='good' THEN m.piece_delta ELSE 0 END),0) AS allGood,
            COALESCE(SUM(CASE WHEN m.bucket='defect' THEN m.piece_delta ELSE 0 END),0) AS allDefect,
            COALESCE(SUM(m.piece_delta),0) AS allTotal
     FROM stock_moves m JOIN items i ON i.id = m.item_id
     WHERE m.is_customer = 0
     GROUP BY i.id`
  ).all();
  const allMap = new Map(allRows.map((r) => [r.itemId, r]));

  let good = 0, defect = 0, total = 0;
  const out = rows.map((r) => {
    good += r.good; defect += r.defect; total += r.total;
    const low = r.minAlert > 0 && r.good < r.minAlert;
    const high = r.maxDefect > 0 && r.defect > r.maxDefect;
    const a = allMap.get(r.itemId) || { allGood: 0, allDefect: 0, allTotal: 0 };
    return {
      ...r,
      allGood: a.allGood,
      allDefect: a.allDefect,
      allTotal: a.allTotal,
      alert: low ? 'سليم تحت الحد' : high ? 'تالف تجاوز الحد' : '',
      alertKind: low ? 'warn' : high ? 'bad' : ''
    };
  });
  return {
    report: 'stock_status',
    title: 'أرصدة الأصناف',
    columns: [
      { key: 'itemCode', label: 'كود الصنف' },
      { key: 'itemName', label: 'اسم الصنف' },
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'good', label: 'سليم', num: true },
      { key: 'defect', label: 'تالف', num: true },
      { key: 'total', label: 'إجمالي المخزن', num: true },
      { key: 'allTotal', label: 'إجمالي كل المخازن', num: true },
      { key: 'alert', label: 'التنبيه' }
    ],
    rows: out,
    totals: { rows: out.length, good, defect, total }
  };
}

/** Current physical stock for every active item, split by owner.
    Conversion columns are per item and are never added across different factors. */
function totalStockReport(filters = {}) {
  const where = ['i.is_active = 1'];
  const params = [];
  const items = idList(filters.itemId);
  if (items.length) { where.push(`i.id IN (${holes(items)})`); params.push(...items); }
  const cats = strList(filters.category);
  if (cats.length) { where.push(`IFNULL(i.category,'') IN (${holes(cats)})`); params.push(...cats); }
  const source = db.prepare(
    `SELECT i.id AS itemId, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
            i.pieces_per_carton AS perCarton, i.pieces_per_bag AS perBag,
            i.unit_label AS unitLabel, i.unit_pieces AS perUnit,
            COALESCE(SUM(CASE WHEN m.is_customer=0 AND m.bucket='good' THEN m.piece_delta ELSE 0 END),0) AS factoryGood,
            COALESCE(SUM(CASE WHEN m.is_customer=0 AND m.bucket='defect' THEN m.piece_delta ELSE 0 END),0) AS factoryDefect,
            COALESCE(SUM(CASE WHEN m.is_customer=1 AND m.bucket='good' THEN m.piece_delta ELSE 0 END),0) AS customerGood,
            COALESCE(SUM(CASE WHEN m.is_customer=1 AND m.bucket='defect' THEN m.piece_delta ELSE 0 END),0) AS customerDefect
     FROM items i
     LEFT JOIN stock_moves m ON m.item_id=i.id
     WHERE ${where.join(' AND ')}
     GROUP BY i.id
     ORDER BY i.code, i.id`
  ).all(...params);
  const includeZero = filters.includeZero === true;
  const rows = source.map((r) => {
    const factoryGood = quantityNum(r.factoryGood);
    const factoryDefect = quantityNum(r.factoryDefect);
    const customerGood = quantityNum(r.customerGood);
    const customerDefect = quantityNum(r.customerDefect);
    const good = factoryGood + customerGood;
    const defect = factoryDefect + customerDefect;
    const total = good + defect;
    const perCarton = quantityNum(r.perCarton), perBag = quantityNum(r.perBag), perUnit = quantityNum(r.perUnit);
    return {
      itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName, baseUnit: r.baseUnit || 'حبة',
      good, defect, total,
      factoryTotal: factoryGood + factoryDefect,
      customerTotal: customerGood + customerDefect,
      cartons: perCarton > 0 ? total / perCarton : null,
      bags: perBag > 0 ? total / perBag : null,
      unitCount: perUnit > 0 ? total / perUnit : null,
      unitLabel: String(r.unitLabel || '').trim() || null
    };
  }).filter((r) => includeZero || r.total !== 0);
  const unitMap = new Map();
  rows.forEach((r) => {
    if (!unitMap.has(r.baseUnit)) {
      unitMap.set(r.baseUnit, { unit: r.baseUnit, good: 0, defect: 0, total: 0, factoryTotal: 0, customerTotal: 0 });
    }
    const u = unitMap.get(r.baseUnit);
    u.good += r.good; u.defect += r.defect; u.total += r.total;
    u.factoryTotal += r.factoryTotal; u.customerTotal += r.customerTotal;
  });
  return {
    report: 'total_stock', kind: 'total_stock', mode: 'detail', title: 'متبقي المخزون الكلي',
    columns: [
      { key: 'itemName', label: 'الصنف', pic: true },
      { key: 'itemCode', label: 'كود الصنف' },
      { key: 'baseUnit', label: 'الوحدة' },
      { key: 'good', label: 'سليم', num: true, fraction: true },
      { key: 'defect', label: 'تالف', num: true, fraction: true },
      { key: 'factoryTotal', label: 'رصيد المصنع', num: true, fraction: true },
      { key: 'customerTotal', label: 'رصيد عميل النفخ', num: true, fraction: true },
      { key: 'total', label: 'الإجمالي', num: true, fraction: true },
      { key: 'unitPack', label: 'الكمية بالوحدة' }
    ],
    rows,
    totals: { rows: rows.length, byUnit: [...unitMap.values()] }
  };
}

/** كشف حساب صنف: every movement of one item with the running balance */
function itemLedgerReport(filters = {}) {
  const itemId = int(filters.itemId);
  if (!itemId) throw new Error('اختر الصنف لعرض كشف الحساب');
  const { where, params } = reportRange(filters);
  const rows = db.prepare(
    `SELECT m.id, m.move_date AS moveDate, m.doc_no AS docNo, m.doc_type AS docType,
            m.piece_delta AS delta, m.bucket AS bucket, m.note AS note,
            w.name AS warehouseName, p.name AS partyName
     FROM stock_moves m
     JOIN warehouses w ON w.id = m.warehouse_id
     LEFT JOIN parties p ON p.id = m.party_id
     WHERE m.item_id = ? ${where.length ? 'AND ' + where.join(' AND ') : ''}
     ORDER BY m.move_date, m.id`
  ).all(itemId, ...params);

  let bal = 0;
  const out = rows.map((r) => {
    bal += r.delta;
    return {
      ...r,
      docTypeAr: DOC_LABELS_ALL[r.docType] || r.docType,
      bucketAr: AR_BUCKET[r.bucket] || r.bucket,
      inQty: r.delta > 0 ? r.delta : 0,
      outQty: r.delta < 0 ? -r.delta : 0,
      balance: bal
    };
  });
  return {
    report: 'item_ledger',
    title: 'كشف حساب صنف',
    columns: [
      { key: 'moveDate', label: 'التاريخ' },
      { key: 'docNo', label: 'رقم المستند' },
      { key: 'docTypeAr', label: 'نوع الحركة' },
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'partyName', label: 'الطرف' },
      { key: 'inQty', label: 'وارد', num: true },
      { key: 'outQty', label: 'صادر', num: true },
      { key: 'balance', label: 'الرصيد الجاري', num: true },
      { key: 'note', label: 'ملاحظة' }
    ],
    rows: out,
    totals: { rows: out.length, inQty: out.reduce((a, r) => a + r.inQty, 0), outQty: out.reduce((a, r) => a + r.outQty, 0), balance: bal }
  };
}

/** حركة المخازن: what came in and what went out of each warehouse */
function warehouseFlowReport(filters = {}) {
  const { where, params } = reportRange(filters);
  const rows = db.prepare(
    `SELECT w.id AS warehouseId, w.name AS warehouseName, w.code AS warehouseCode,
            COALESCE(SUM(CASE WHEN m.piece_delta>0 THEN m.piece_delta ELSE 0 END),0) AS inQty,
            COALESCE(SUM(CASE WHEN m.piece_delta<0 THEN -m.piece_delta ELSE 0 END),0) AS outQty,
            COALESCE(SUM(m.piece_delta),0) AS net,
            COUNT(DISTINCT m.doc_type || '-' || m.doc_id) AS docCount
     FROM stock_moves m
     JOIN warehouses w ON w.id = m.warehouse_id
     WHERE m.is_customer = 0 ${where.length ? 'AND ' + where.join(' AND ') : ''}
     GROUP BY w.id
     ORDER BY w.name`
  ).all(...params);

  const balRows = db.prepare(
    `SELECT m.warehouse_id AS id, COALESCE(SUM(m.piece_delta),0) AS balance
     FROM stock_moves m WHERE m.is_customer = 0 GROUP BY m.warehouse_id`
  ).all();
  const balMap = {}; balRows.forEach((r) => (balMap[r.id] = r.balance));

  const out = rows.map((r) => ({ ...r, balance: balMap[r.warehouseId] || 0 }));
  return {
    report: 'warehouse_flow',
    title: 'حركة المخازن',
    columns: [
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'docCount', label: 'عدد المستندات', num: true },
      { key: 'inQty', label: 'الداخل', num: true },
      { key: 'outQty', label: 'الخارج', num: true },
      { key: 'net', label: 'الصافي', num: true, signed: true },
      { key: 'balance', label: 'الرصيد الحالي', num: true }
    ],
    rows: out,
    totals: {
      rows: out.length,
      inQty: out.reduce((a, r) => a + r.inQty, 0),
      outQty: out.reduce((a, r) => a + r.outQty, 0),
      net: out.reduce((a, r) => a + r.net, 0)
    }
  };
}

/** ملخص الحركات: one row per document type */
function movementSummaryReport(filters = {}) {
  const { where, params } = reportRange(filters);
  const rows = db.prepare(
    `SELECT m.doc_type AS docType, COUNT(*) AS moveCount,
            COUNT(DISTINCT m.doc_type || '-' || m.doc_id) AS docCount,
            COALESCE(SUM(CASE WHEN m.piece_delta>0 THEN m.piece_delta ELSE 0 END),0) AS inQty,
            COALESCE(SUM(CASE WHEN m.piece_delta<0 THEN -m.piece_delta ELSE 0 END),0) AS outQty,
            COALESCE(SUM(m.piece_delta),0) AS net
     FROM stock_moves m
     WHERE 1=1 ${where.length ? 'AND ' + where.join(' AND ') : ''}
     GROUP BY m.doc_type
     ORDER BY moveCount DESC`
  ).all(...params);
  const out = rows.map((r) => ({ ...r, docTypeAr: DOC_LABELS_ALL[r.docType] || r.docType }));
  return {
    report: 'movement_summary',
    title: 'ملخص الحركات',
    columns: [
      { key: 'docTypeAr', label: 'نوع المستند' },
      { key: 'docCount', label: 'عدد المستندات', num: true },
      { key: 'moveCount', label: 'عدد الحركات', num: true },
      { key: 'inQty', label: 'وارد', num: true },
      { key: 'outQty', label: 'صادر', num: true },
      { key: 'net', label: 'الصافي', num: true, signed: true }
    ],
    rows: out,
    totals: {
      rows: out.length,
      inQty: out.reduce((a, r) => a + r.inQty, 0),
      outQty: out.reduce((a, r) => a + r.outQty, 0),
      net: out.reduce((a, r) => a + r.net, 0)
    }
  };
}

/** الأصناف الناقصة: below the alert threshold or negative balance */
function shortageReport(filters = {}) {
  const whId = int(filters.warehouseId) || null;
  const params = [];
  const whWhere = whId ? 'AND m.warehouse_id = ?' : '';
  if (whId) params.push(whId);
  const rows = db.prepare(
    `SELECT i.id AS itemId, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
            i.min_good_alert AS minAlert, i.max_defect_alert AS maxDefect,
            w.name AS warehouseName,
            COALESCE(SUM(CASE WHEN m.bucket='good' THEN m.piece_delta ELSE 0 END),0) AS good,
            COALESCE(SUM(CASE WHEN m.bucket='defect' THEN m.piece_delta ELSE 0 END),0) AS defect
     FROM stock_moves m
     JOIN items i ON i.id = m.item_id
     JOIN warehouses w ON w.id = m.warehouse_id
     WHERE m.is_customer = 0 ${whWhere}
     GROUP BY i.id, w.id
     HAVING good < 0 OR (minAlert > 0 AND good < minAlert)
     ORDER BY good ASC, i.code`
  ).all(...params);
  const out = rows.map((r) => ({
    ...r,
    missing: r.minAlert > 0 ? Math.max(0, r.minAlert - r.good) : Math.max(0, -r.good),
    reason: r.good < 0 ? 'رصيد سالب' : 'تحت حد التنبيه'
  }));
  return {
    report: 'shortage',
    title: 'الأصناف الناقصة',
    columns: [
      { key: 'itemCode', label: 'كود الصنف' },
      { key: 'itemName', label: 'اسم الصنف' },
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'good', label: 'سليم', num: true },
      { key: 'minAlert', label: 'حد التنبيه', num: true },
      { key: 'missing', label: 'الناقص', num: true },
      { key: 'reason', label: 'السبب' }
    ],
    rows: out,
    totals: { rows: out.length, missing: out.reduce((a, r) => a + r.missing, 0) }
  };
}

/** التالف والهدر: every defect movement, per item */
function damageReport(filters = {}) {
  const { where, params } = reportRange(filters);
  const rows = db.prepare(
    `SELECT i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
            w.name AS warehouseName,
            COALESCE(SUM(CASE WHEN m.piece_delta<0 THEN -m.piece_delta ELSE 0 END),0) AS outQty,
            COALESCE(SUM(CASE WHEN m.piece_delta>0 THEN m.piece_delta ELSE 0 END),0) AS inQty,
            COUNT(*) AS moveCount,
            COALESCE(SUM(m.piece_delta),0) AS net
     FROM stock_moves m
     JOIN items i ON i.id = m.item_id
     JOIN warehouses w ON w.id = m.warehouse_id
     WHERE m.bucket = 'defect' ${where.length ? 'AND ' + where.join(' AND ') : ''}
     GROUP BY i.id, w.id
     ORDER BY outQty DESC, i.code`
  ).all(...params);
  return {
    report: 'damage',
    title: 'التالف والهدر',
    columns: [
      { key: 'itemCode', label: 'كود الصنف' },
      { key: 'itemName', label: 'اسم الصنف' },
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'moveCount', label: 'عدد الحركات', num: true },
      { key: 'inQty', label: 'وارد تالف', num: true },
      { key: 'outQty', label: 'صادر تالف', num: true },
      { key: 'net', label: 'صافي التالف', num: true, signed: true }
    ],
    rows,
    totals: { rows: rows.length, outQty: rows.reduce((a, r) => a + r.outQty, 0), inQty: rows.reduce((a, r) => a + r.inQty, 0) }
  };
}

/** حساب الأطراف: per customer / supplier, in and out */
function partyBalanceReport(filters = {}) {
  const { where, params } = reportRange(filters);
  const rows = db.prepare(
    `SELECT p.id AS partyId, p.name AS partyName, p.type AS partyType,
            COALESCE(SUM(CASE WHEN m.piece_delta>0 THEN m.piece_delta ELSE 0 END),0) AS inQty,
            COALESCE(SUM(CASE WHEN m.piece_delta<0 THEN -m.piece_delta ELSE 0 END),0) AS outQty,
            COALESCE(SUM(m.piece_delta),0) AS net,
            COUNT(DISTINCT m.doc_type || '-' || m.doc_id) AS docCount
     FROM stock_moves m
     JOIN parties p ON p.id = m.party_id
     WHERE 1=1 ${where.length ? 'AND ' + where.join(' AND ') : ''}
     GROUP BY p.id
     ORDER BY p.name`
  ).all(...params);
  const out = rows.map((r) => ({ ...r, partyTypeAr: PARTY_TYPES[r.partyType] || r.partyType }));
  return {
    report: 'party_balance',
    title: 'حساب الأطراف',
    columns: [
      { key: 'partyName', label: 'الطرف' },
      { key: 'partyTypeAr', label: 'النوع' },
      { key: 'docCount', label: 'عدد المستندات', num: true },
      { key: 'inQty', label: 'وارد', num: true },
      { key: 'outQty', label: 'صادر', num: true },
      { key: 'net', label: 'الصافي', num: true, signed: true }
    ],
    rows: out,
    totals: {
      rows: out.length,
      inQty: out.reduce((a, r) => a + r.inQty, 0),
      outQty: out.reduce((a, r) => a + r.outQty, 0),
      net: out.reduce((a, r) => a + r.net, 0)
    }
  };
}

/**
 * عجز وتالف الإنتاج — a documentation report: it reads the daily
 * production records and never touches the stock ledger.
 */
function productionGapReport(filters = {}) {
  const from = (filters.dateFrom || '').trim();
  const to = (filters.dateTo || '').trim();
  const where = [];
  const params = [];
  if (from) { where.push('r.doc_date >= ?'); params.push(from); }
  if (to) { where.push('r.doc_date <= ?'); params.push(to); }
  const receipts = db.prepare(
    `SELECT r.id, r.doc_no AS docNo, r.doc_date AS docDate, r.carton_no AS cartonNo,
            r.carton_pieces AS cartonPieces, r.produced_total AS produced, r.shortage AS shortage,
            r.surplus AS surplus, r.bags_used AS bagsUsed, r.note AS note,
            ri.code AS rawCode, ri.name AS rawName
     FROM prod_receipts r
     LEFT JOIN items ri ON ri.id = r.raw_item_id
     WHERE 1=1 ${where.length ? 'AND ' + where.join(' AND ') : ''}
     ORDER BY r.doc_date DESC, r.id DESC`
  ).all(...params);

  const rows = [];
  let shortage = 0, surplus = 0, defect = 0;
  for (const rec of receipts) {
    const lines = db.prepare(
      `SELECT l.good, l.defect_cans, l.defect_ampoules, l.bags_used, l.breaks, l.note,
              i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit
       FROM prod_receipt_lines l JOIN items i ON i.id = l.item_id
       WHERE l.receipt_id = ? ORDER BY l.id`
    ).all(rec.id);
    const d = lines.reduce((a, l) => a + l.defect_cans + l.defect_ampoules, 0);
    defect += d;
    shortage += rec.shortage;
    surplus += rec.surplus;
    rows.push({
      id: rec.id,
      docNo: rec.docNo,
      docDate: rec.docDate,
      cartonNo: rec.cartonNo,
      rawItem: rec.rawCode ? `${rec.rawCode} — ${rec.rawName}` : '—',
      cartonPieces: rec.cartonPieces,
      produced: rec.produced,
      shortage: rec.shortage,
      surplus: rec.surplus,
      defect: d,
      defectCans: lines.reduce((a, l) => a + l.defect_cans, 0),
      defectAmpoules: lines.reduce((a, l) => a + l.defect_ampoules, 0),
      breaks: lines.reduce((a, l) => a + l.breaks, 0),
      items: lines.map((l) => `${l.itemCode} — ${l.itemName}`).join(' · '),
      note: rec.note || ''
    });
  }
  return {
    report: 'production_gap',
    title: 'عجز وتالف الإنتاج',
    columns: [
      { key: 'docDate', label: 'التاريخ' },
      { key: 'docNo', label: 'رقم التقرير' },
      { key: 'cartonNo', label: 'رقم الكرتون' },
      { key: 'rawItem', label: 'المادة الخام' },
      { key: 'cartonPieces', label: 'حبات الكرتون', num: true },
      { key: 'produced', label: 'الإنتاج', num: true },
      { key: 'shortage', label: 'العجز', num: true },
      { key: 'surplus', label: 'الزيادة', num: true },
      { key: 'defect', label: 'التالف', num: true },
      { key: 'items', label: 'الأصناف' }
    ],
    rows,
    totals: { rows: rows.length, shortage, surplus, defect }
  };
}

/**
 * Run one of the ready-made reports. `filters.report` picks the report;
 * every report accepts the same period filter.
 */
/* =====================================================================
   The new reports — V7.4
   =====================================================================
   · مبيعات اليوم        — the sales of today, one row per document
   · استلام الإنتاج       — what the plant handed back, one row per receipt
   · حساب العملاء        — what each customer took and brought
   · حساب الموردين       — what each supplier brought and took
   · تقرير المستندات     — every document on its own row, in the order of
                            the customer's own number (the external one)
   ===================================================================== */

/** the documents of a period, one row each, with what they carried */
function documentsReport(filters = {}) {
  const { where, params } = reportRange(filters);
  const rows = db.prepare(
    `SELECT d.id AS docId, d.kind AS docKind, d.doc_no AS docNo, d.external_no AS externalNo,
            d.doc_date AS docDate, d.invoice_value AS invoiceValue,
            p.name AS partyName,
            w.name AS warehouseName,
            (SELECT COUNT(*) FROM doc_lines l WHERE l.document_id=d.id) AS lineCount,
            (SELECT COALESCE(SUM(l.pieces),0) FROM doc_lines l WHERE l.document_id=d.id) AS pieces,
            (SELECT COALESCE(SUM(l.cartons),0) FROM doc_lines l WHERE l.document_id=d.id) AS cartons,
            (SELECT COALESCE(SUM(l.bags),0) FROM doc_lines l WHERE l.document_id=d.id) AS bags,
            (SELECT COUNT(*) FROM doc_lines l WHERE l.document_id=d.id AND l.item_id IS NOT NULL) AS itemCount
     FROM documents d
     LEFT JOIN parties p ON p.id = d.party_id
     LEFT JOIN warehouses w ON w.id = d.warehouse_id
     WHERE 1=1 ${where.length ? 'AND ' + where.join(' AND ') : ''}
     ORDER BY COALESCE(NULLIF(TRIM(d.external_no),''), d.doc_no) COLLATE NOCASE, d.id`
  ).all(...params);
  const out = rows.map((r) => ({
    ...r,
    docKindAr: DOC_KINDS[r.docKind] ? DOC_KINDS[r.docKind].ar : r.docKind,
    partyName: r.partyName || '—'
  }));
  return {
    report: 'documents_report',
    title: 'تقرير المستندات',
    columns: [
      { key: 'externalNo', label: 'الرقم الخارجي' },
      { key: 'docNo', label: 'الرقم الداخلي' },
      { key: 'docKindAr', label: 'النوع' },
      { key: 'docDate', label: 'التاريخ' },
      { key: 'partyName', label: 'العميل / المورد' },
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'itemCount', label: 'عدد الأصناف', num: true },
      { key: 'pieces', label: 'الكمية (حبة)', num: true },
      { key: 'cartons', label: 'كراتين', num: true },
      { key: 'bags', label: 'أكياس', num: true }
    ],
    rows: out,
    totals: {
      rows: out.length,
      pieces: out.reduce((a, r) => a + r.pieces, 0),
      cartons: out.reduce((a, r) => a + r.cartons, 0),
      bags: out.reduce((a, r) => a + r.bags, 0)
    }
  };
}

/** the sales of today — one row per invoice */
function todaySalesReport(filters = {}) {
  const day = (filters.date || '').trim() || db.prepare("SELECT date('now','localtime') AS d").get().d;
  const rows = db.prepare(
    `SELECT d.id AS docId, d.doc_no AS docNo, d.external_no AS externalNo, d.doc_date AS docDate,
            d.invoice_value AS invoiceValue,
            p.name AS partyName,
            (SELECT COUNT(*) FROM doc_lines l WHERE l.document_id=d.id) AS lineCount,
            (SELECT COALESCE(SUM(l.pieces),0) FROM doc_lines l WHERE l.document_id=d.id) AS pieces
     FROM documents d
     LEFT JOIN parties p ON p.id = d.party_id
     WHERE d.kind IN ('sale','sale_return') AND d.doc_date=?
     ORDER BY COALESCE(NULLIF(TRIM(d.external_no),''), d.doc_no) COLLATE NOCASE, d.id`
  ).all(day);
  const out = rows.map((r) => ({ ...r, partyName: r.partyName || '—' }));
  const value = out.reduce((a, r) => a + moneyNum(r.invoiceValue), 0);
  return {
    report: 'today_sales',
    title: 'مبيعات اليوم',
    columns: [
      { key: 'externalNo', label: 'الرقم الخارجي' },
      { key: 'docNo', label: 'الرقم الداخلي' },
      { key: 'docDate', label: 'التاريخ' },
      { key: 'partyName', label: 'العميل' },
      { key: 'lineCount', label: 'عدد الأسطر', num: true },
      { key: 'pieces', label: 'الكمية (حبة)', num: true },
      { key: 'invoiceValue', label: 'قيمة الفاتورة', num: true, money: true }
    ],
    rows: out,
    totals: { rows: out.length, pieces: out.reduce((a, r) => a + r.pieces, 0), value }
  };
}

/** what the plant handed back — one row per production receipt */
function productionReceiptsReport(filters = {}) {
  const { where, params } = reportRange(filters);
  const rows = db.prepare(
    `SELECT d.id AS docId, d.doc_no AS docNo, d.external_no AS externalNo, d.doc_date AS docDate,
            p.name AS partyName,
            (SELECT COUNT(*) FROM doc_lines l WHERE l.document_id=d.id) AS lineCount,
            (SELECT COALESCE(SUM(l.pieces),0) FROM doc_lines l WHERE l.document_id=d.id
               AND l.bucket='good') AS goodPieces,
            (SELECT COALESCE(SUM(l.pieces),0) FROM doc_lines l WHERE l.document_id=d.id
               AND l.bucket='defect') AS defectPieces,
            (SELECT COALESCE(SUM(l.bags),0) FROM doc_lines l WHERE l.document_id=d.id) AS bags
     FROM documents d
     LEFT JOIN parties p ON p.id = d.party_id
     WHERE d.kind='prod_receipt' ${where.length ? 'AND ' + where.join(' AND ') : ''}
     ORDER BY COALESCE(NULLIF(TRIM(d.external_no),''), d.doc_no) COLLATE NOCASE, d.id`
  ).all(...params);
  const out = rows.map((r) => ({ ...r, partyName: r.partyName || '—' }));
  return {
    report: 'production_receipts',
    title: 'استلام الإنتاج',
    columns: [
      { key: 'externalNo', label: 'الرقم الخارجي' },
      { key: 'docNo', label: 'الرقم الداخلي' },
      { key: 'docDate', label: 'التاريخ' },
      { key: 'partyName', label: 'العميل' },
      { key: 'lineCount', label: 'عدد الأسطر', num: true },
      { key: 'goodPieces', label: 'سليم (حبة)', num: true },
      { key: 'defectPieces', label: 'تالف (حبة)', num: true },
      { key: 'bags', label: 'أكياس', num: true }
    ],
    rows: out,
    totals: {
      rows: out.length,
      goodPieces: out.reduce((a, r) => a + r.goodPieces, 0),
      defectPieces: out.reduce((a, r) => a + r.defectPieces, 0)
    }
  };
}

/** the account of the customers, and of the suppliers — one report each */
function partyAccountReport(filters = {}, type = 'customer') {
  const { where, params } = reportRange(filters);
  const rows = db.prepare(
    `SELECT p.id AS partyId, p.name AS partyName, p.phone AS partyPhone,
            COALESCE(SUM(CASE WHEN m.piece_delta>0 THEN m.piece_delta ELSE 0 END),0) AS inQty,
            COALESCE(SUM(CASE WHEN m.piece_delta<0 THEN -m.piece_delta ELSE 0 END),0) AS outQty,
            COALESCE(SUM(m.piece_delta),0) AS net,
            COUNT(DISTINCT m.doc_type || '-' || m.doc_id) AS docCount
     FROM stock_moves m
     JOIN parties p ON p.id = m.party_id
     WHERE p.type IN (?, 'both') ${where.length ? 'AND ' + where.join(' AND ') : ''}
     GROUP BY p.id
     ORDER BY COALESCE(NULLIF(TRIM(p.name),''), p.id) COLLATE NOCASE`
  ).all(type, ...params);
  const out = rows.map((r) => ({
    ...r,
    partyTypeAr: type === 'customer' ? 'عميل' : 'مورد',
    docCount: r.docCount
  }));
  return {
    report: type === 'customer' ? 'customer_account' : 'supplier_account',
    title: type === 'customer' ? 'حساب العملاء' : 'حساب الموردين',
    columns: [
      { key: 'partyName', label: type === 'customer' ? 'العميل' : 'المورد' },
      { key: 'partyPhone', label: 'الهاتف' },
      { key: 'docCount', label: 'عدد المستندات', num: true },
      { key: 'inQty', label: 'وارد', num: true },
      { key: 'outQty', label: 'صادر', num: true },
      { key: 'net', label: 'الصافي', num: true, signed: true }
    ],
    rows: out,
    totals: {
      rows: out.length,
      inQty: out.reduce((a, r) => a + r.inQty, 0),
      outQty: out.reduce((a, r) => a + r.outQty, 0),
      net: out.reduce((a, r) => a + r.net, 0)
    }
  };
}

/* =====================================================================
   V9 — تقرير المستندات: the report the customer actually reads.

   The old catalogue of fourteen reports annoyed him and told him nothing.
   This replaces it with ONE engine and the seven kinds he named. Two shapes
   of the same truth:
     · تفصيلي — a row per item line inside each document
     · ملخّص  — a row per document
   Both are built from the SAME filtered lines, so the summary can never
   disagree with the detail, and a filter on an item narrows both alike.

   The totals are per UNIT: 20,000 ريال beside 20,000 أمبول beside 20,000
   كرتون. Ampoules are never added to covers.
   ===================================================================== */

/** the document kinds and advanced reports, in the order shown on screen */
const DOC_REPORT_KINDS = [
  { key: 'sale', title: 'المبيعات', hint: 'ما تم بيعه خلال الفترة — كل فاتورة بأسطرهـا' },
  { key: 'purchase', title: 'المشتريات', hint: 'ما تم شراؤه خلال الفترة' },
  { key: 'prod_receipt', title: 'استلام الإنتاج التام', hint: 'ما استلمه المخزن من الإنتاج' },
  { key: 'prod_issue', title: 'صرف خام للإنتاج', hint: 'ما خرج من المخزن إلى الإنتاج' },
  { key: 'sale_return', title: 'مرتجع مبيعات', hint: 'ما رجعه العملاء' },
  { key: 'purchase_return', title: 'مرتجع مشتريات', hint: 'ما أُرجع إلى الموردين' },
  { key: 'tolling_in', title: 'استلام خام العميل', hint: 'مادة العميل التي استلمها المخزن' },
  { key: 'customer_raw', title: 'متابعة خام العميل', hint: 'كم سلّم · كم بقي في المخازن · كم ما زال في الإنتاج' },
  { key: 'warehouse_flow', title: 'حركة المخازن', hint: 'دخول وخروج كل مخزن خلال الفترة — تفصيل وإجمالي' },
  { key: 'category', title: 'تقرير الفئات', hint: 'وارد وصادر وصافي كل فئة بوحدتها' },
  { key: 'customer_statement', title: 'كشف حساب العميل', hint: 'مستندات العميل والقيمة والرصيد الجاري' },
  { key: 'supplier_statement', title: 'كشف حساب المورد', hint: 'مستندات المورد والقيمة والرصيد الجاري' },
  { key: 'item_report', title: 'تقرير الصنف', hint: 'افتتاحي · وارد · صادر · متبقي لكل صنف ومخزن' },
  { key: 'stock_totals', title: 'الإجماليات', hint: 'وارد · صادر · متبقي لكل صنف طوال الفترة' },
  { key: 'total_stock', title: 'متبقي المخزون الكلي', hint: 'رصيد الصنف الإجمالي في كل المخازن مع الكسور' }
];

const ALL_WAREHOUSES_LABEL = 'كل المخازن';

/* Aggregation is opt-in. A single explicitly selected warehouse already has
   the requested shape and must remain byte-for-byte compatible with detail. */
function warehouseAggregationEnabled(filters = {}) {
  return filters.warehouseMode === 'aggregate' && new Set(idList(filters.warehouseId)).size !== 1;
}

function warehouseAggregateLabel(filters = {}) {
  const count = new Set(idList(filters.warehouseId)).size;
  return count ? `المخازن المحددة (${count})` : ALL_WAREHOUSES_LABEL;
}

function sumReportRows(rows, keyOf, fields) {
  const groups = new Map();
  rows.forEach((r) => {
    const key = keyOf(r);
    if (!groups.has(key)) {
      const group = { ...r };
      fields.forEach((field) => { group[field] = quantityNum(r[field]); });
      groups.set(key, group);
      return;
    }
    const group = groups.get(key);
    fields.forEach((field) => { group[field] += quantityNum(r[field]); });
  });
  return [...groups.values()];
}

function uniqueReportNotes(notes) {
  return [...new Set(notes.map((note) => String(note || '').trim()).filter(Boolean))].join(' — ');
}

function groupedReportNotes(rows, keyOf) {
  const groups = new Map();
  rows.forEach((r) => {
    const key = keyOf(r);
    const notes = groups.get(key) || [];
    notes.push(r.note);
    groups.set(key, notes);
  });
  return new Map([...groups.entries()].map(([key, notes]) => [key, uniqueReportNotes(notes)]));
}

function combinedReportNote(lineNote, docNote, includeDocNote) {
  return uniqueReportNotes([lineNote, includeDocNote ? docNote : '']);
}

function docReport(filters = {}) {
  const mode = filters.mode === 'summary' ? 'summary' : 'detail';
  const aggregateDetail = mode === 'detail' && warehouseAggregationEnabled(filters);
  const kinds = strList(filters.kind);
  const kind = kinds.length === 1 ? kinds[0] : '';
  const title = kinds.length === 1 ? (DOC_KINDS[kind] ? DOC_KINDS[kind].ar : kind)
    : kinds.length > 1 ? kinds.map((k) => (DOC_KINDS[k] ? DOC_KINDS[k].ar : k)).join(' + ')
      : 'كل المستندات';

  /* document-level conditions. An empty value means «الكل» — no constraint
     at all, never a match against the empty string. */
  const dw = []; const dp = [];
  if (kinds.length) { dw.push(`d.kind IN (${holes(kinds)})`); dp.push(...kinds); }
  const from = String(filters.dateFrom || '').trim();
  const to = String(filters.dateTo || '').trim();
  if (from) { dw.push('d.doc_date >= ?'); dp.push(from); }
  if (to) { dw.push('d.doc_date <= ?'); dp.push(to); }
  const parties = idList(filters.partyId);
  if (parties.length) { dw.push(`d.party_id IN (${holes(parties)})`); dp.push(...parties); }
  const docIds = idList(filters.docIds);
  if (docIds.length) { dw.push(`d.id IN (${holes(docIds)})`); dp.push(...docIds); }

  /* line-level conditions — each of them may carry several choices */
  const lw = []; const lp = [];
  const items = idList(filters.itemId);
  if (items.length) { lw.push(`l.item_id IN (${holes(items)})`); lp.push(...items); }
  const cats = strList(filters.category);
  if (cats.length) { lw.push(`IFNULL(i.category,'') IN (${holes(cats)})`); lp.push(...cats); }
  const whs = idList(filters.warehouseId);
  if (whs.length) {
    lw.push(`(l.warehouse_id IN (${holes(whs)}) OR (l.warehouse_id IS NULL AND d.warehouse_id IN (${holes(whs)})))`);
    lp.push(...whs, ...whs);
  }
  const buckets = Array.isArray(filters.buckets) ? filters.buckets.filter((b) => BUCKETS.includes(b)) : [];
  if (buckets.length) { lw.push(`l.bucket IN (${holes(buckets)})`); lp.push(...buckets); }

  const dwSql = dw.length ? 'AND ' + dw.join(' AND ') : '';
  const lwSql = lw.length ? 'AND ' + lw.join(' AND ') : '';

  const lines = db.prepare(
    `SELECT d.id AS docId, d.kind AS docKind, d.doc_no AS docNo, d.external_no AS externalNo,
            d.doc_date AS docDate, d.invoice_value AS invoiceValue,
            p.name AS partyName, p.id AS partyId, p.type AS partyType,
            w.name AS warehouseName,
            l.id AS lineId, l.bucket, l.pieces, l.cartons, l.bags,
            l.unit_count AS unitCount, l.note AS note, d.notes AS docNote,
            i.id AS itemId, i.code AS itemCode, i.name AS itemName,
            i.base_unit AS baseUnit, IFNULL(i.category,'') AS category,
            i.pieces_per_carton AS perCarton, i.pieces_per_bag AS perBag,
            i.unit_label AS unitLabel, i.unit_pieces AS perUnit,
            lw.name AS lineWarehouseName
     FROM documents d
     JOIN doc_lines l ON l.document_id = d.id
     JOIN items i ON i.id = l.item_id
     LEFT JOIN parties p ON p.id = d.party_id
     LEFT JOIN warehouses w ON w.id = d.warehouse_id
     LEFT JOIN warehouses lw ON lw.id = l.warehouse_id
     WHERE 1=1 ${dwSql} ${lwSql}
     ORDER BY COALESCE(NULLIF(TRIM(d.external_no),''), d.doc_no) COLLATE NOCASE, d.id, l.id`
  ).all(...dp, ...lp);

  /* The detail rows — the invoice value is written ONCE per document so a
     three-line invoice is never counted as three invoices. The unaggregated
     detail remains the source for summary rows and totals. */
  const documentKey = (r) => JSON.stringify([r.docId, r.itemId, r.bucket, r.baseUnit || 'حبة']);
  const detailFor = (aggregate) => {
    let source = lines;
    if (aggregate) {
      const aggregateNotes = groupedReportNotes(lines, documentKey);
      source = sumReportRows(lines, documentKey, ['pieces', 'cartons', 'bags', 'unitCount']).map((r) => ({
        ...r,
        note: aggregateNotes.get(documentKey(r)) || '',
        warehouseName: warehouseAggregateLabel(filters),
        lineWarehouseName: warehouseAggregateLabel(filters)
      }));
    }
    const seen = new Set();
    return source.map((r) => {
      const first = !seen.has(r.docId);
      seen.add(r.docId);
      const docNote = aggregate ? (first ? String(r.docNote || '').trim() : '') : (r.docNote || '');
      return {
        docId: r.docId, docFirst: first,
        docKind: r.docKind, docKindAr: DOC_KINDS[r.docKind] ? DOC_KINDS[r.docKind].ar : r.docKind,
        docNo: r.docNo,
        externalNo: r.externalNo || r.docNo,
        hasExternal: !!String(r.externalNo || '').trim(),
        docDate: r.docDate,
        partyName: r.partyName || '—',
        partyId: r.partyId || null, partyType: r.partyType || '',
        warehouseName: r.lineWarehouseName || r.warehouseName || '—',
        itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName,
        baseUnit: r.baseUnit || 'حبة', category: r.category,
        perCarton: r.perCarton, perBag: r.perBag, unitLabel: r.unitLabel, perUnit: r.perUnit,
        bucket: r.bucket, bucketAr: AR_BUCKET[r.bucket] || r.bucket,
        pieces: r.pieces, cartons: r.cartons, bags: r.bags, unitCount: r.unitCount,
        totalQty: r.pieces,
        invoiceValue: first ? moneyNum(r.invoiceValue) : null,
        /* V9 — the customer writes his note on the DOCUMENT («محمد الفقيه /
           كيس بقي 50 علبة»), not on the line. Show the line's own note when it
           has one, else the document's note ONCE on its first line — the same
           rule as the invoice value, so nothing is repeated down the page. */
        docNote,
        note: aggregate ? combinedReportNote(r.note, docNote, first) : combinedReportNote(r.note, docNote, true)
      };
    });
  };
  const detail = detailFor(false);
  const aggregateRows = aggregateDetail ? detailFor(true) : detail;

  /* the summary rows — grouped from the very same lines */
  const byDoc = new Map();
  detail.forEach((r) => {
    if (!byDoc.has(r.docId)) {
      byDoc.set(r.docId, {
        docId: r.docId, docKind: r.docKind, docKindAr: r.docKindAr,
        docNo: r.docNo, externalNo: r.externalNo, hasExternal: r.hasExternal,
        docDate: r.docDate, partyName: r.partyName, partyId: r.partyId, partyType: r.partyType,
        warehouseName: r.warehouseName,
        itemCount: 0, pieces: 0, cartons: 0, bags: 0, invoiceValue: r.invoiceValue || 0,
        note: r.docNote || '', itemQuantities: {}
      });
    }
    const g = byDoc.get(r.docId);
    g.itemCount += 1; g.pieces += r.pieces; g.cartons += r.cartons; g.bags += r.bags;
    if (!g.itemQuantities[r.itemId]) {
      g.itemQuantities[r.itemId] = {
        itemId: r.itemId, itemName: r.itemName, baseUnit: r.baseUnit,
        perCarton: r.perCarton, perBag: r.perBag, unitLabel: r.unitLabel, perUnit: r.perUnit,
        pieces: 0
      };
    }
    g.itemQuantities[r.itemId].pieces += r.pieces;
  });
  const summary = [...byDoc.values()].map((r) => ({ ...r, totalQty: r.pieces, itemQuantities: Object.values(r.itemQuantities) }));

  /* a total for every unit that appears, in the words the user typed */
  const unitMap = {};
  detail.forEach((r) => {
    const u = r.baseUnit;
    if (!unitMap[u]) unitMap[u] = { unit: u, pieces: 0, good: 0, defect: 0, cartons: 0, bags: 0, lines: 0 };
    unitMap[u].pieces += r.pieces; unitMap[u].cartons += r.cartons;
    unitMap[u].bags += r.bags; unitMap[u].lines += 1;
    /* V13 — the sound/damaged split of every unit is available for the
       optional «الإجمالي مع التفصيل» view only; the default stays one number. */
    if (r.bucket === 'defect') unitMap[u].defect += r.pieces; else unitMap[u].good += r.pieces;
  });

  const rows = mode === 'summary' ? summary : aggregateRows;
  /* V33 — the owner's order: التاريخ first, الصنف second, then the
     conventional columns (number, party, unit, status, quantities, value). */
  const columns = mode === 'summary'
    ? [
      { key: 'docDate', label: 'التاريخ' },
      { key: 'externalNo', label: 'رقم المستند' },
      { key: 'docKindAr', label: 'النوع' },
      { key: 'partyName', label: 'العميل / المورد' },
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'itemCount', label: 'عدد الأسطر', num: true },
      { key: 'pieces', label: 'الكمية', num: true },
      { key: 'totalQty', label: 'الإجمالي', num: true },
      { key: 'cartons', label: 'كراتين', num: true },
      { key: 'bags', label: 'أكياس', num: true },
      { key: 'invoiceValue', label: 'قيمة الفاتورة', num: true, money: true },
      { key: 'note', label: 'ملاحظة' }
    ]
    : [
      { key: 'docDate', label: 'التاريخ' },
      { key: 'itemName', label: 'الصنف', pic: true },
      { key: 'externalNo', label: 'رقم المستند' },
      { key: 'partyName', label: 'العميل / المورد' },
      { key: 'baseUnit', label: 'الوحدة' },
      { key: 'bucketAr', label: 'الحالة' },
      { key: 'pieces', label: 'الكمية', num: true },
      { key: 'totalQty', label: 'الإجمالي', num: true },
      { key: 'cartons', label: 'كراتين', num: true },
      { key: 'bags', label: 'أكياس', num: true },
      ...(aggregateDetail ? [{ key: 'unitCount', label: 'وحدات', num: true }] : []),
      { key: 'invoiceValue', label: 'قيمة الفاتورة', num: true, money: true },
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'note', label: 'ملاحظة' }
    ];

  return {
    report: 'doc_report',
    kind, mode, title,
    columns,
    rows,
    totals: {
      rows: rows.length,
      documents: byDoc.size,
      pieces: detail.reduce((a, r) => a + r.pieces, 0),
      cartons: detail.reduce((a, r) => a + r.cartons, 0),
      bags: detail.reduce((a, r) => a + r.bags, 0),
      value: summary.reduce((a, r) => a + moneyNum(r.invoiceValue), 0),
      byUnit: Object.values(unitMap)
    }
  };
}

/* =====================================================================
   V11 — advanced reports inside the same screen.

   They reuse the document filters and the same {columns, rows, totals}
   contract. Nothing here writes to the database, and no quantity total is
   allowed to cross unit boundaries.
   ===================================================================== */
function advancedDocConditions(filters = {}) {
  const dw = []; const dp = []; const lw = []; const lp = [];
  const from = String(filters.dateFrom || '').trim();
  const to = String(filters.dateTo || '').trim();
  if (from) { dw.push('d.doc_date >= ?'); dp.push(from); }
  if (to) { dw.push('d.doc_date <= ?'); dp.push(to); }
  const parties = idList(filters.partyId);
  if (parties.length) { dw.push(`d.party_id IN (${holes(parties)})`); dp.push(...parties); }
  const docIds = idList(filters.docIds);
  if (docIds.length) { dw.push(`d.id IN (${holes(docIds)})`); dp.push(...docIds); }
  const items = idList(filters.itemId);
  if (items.length) { lw.push(`l.item_id IN (${holes(items)})`); lp.push(...items); }
  const cats = strList(filters.category);
  if (cats.length) { lw.push(`IFNULL(i.category,'') IN (${holes(cats)})`); lp.push(...cats); }
  const whs = idList(filters.warehouseId);
  if (whs.length) {
    lw.push(`(l.warehouse_id IN (${holes(whs)}) OR (l.warehouse_id IS NULL AND d.warehouse_id IN (${holes(whs)})))`);
    lp.push(...whs, ...whs);
  }
  const buckets = Array.isArray(filters.buckets) ? filters.buckets.filter((b) => BUCKETS.includes(b)) : [];
  if (buckets.length) { lw.push(`l.bucket IN (${holes(buckets)})`); lp.push(...buckets); }
  return { dw, dp, lw, lp, from, to };
}

/** V33 — تقرير الفئات: every category and unit with real «تفصيلي / ملخّص»
    shapes. Detail lists every document line (date, item, category, unit,
    in / out / net, value once per document); summary groups by category and
    unit. The optional split adds sound / damaged net columns. */
function categoryReport(filters = {}) {
  const mode = filters.mode === 'summary' ? 'summary' : 'detail';
  const split = ['split', 'goods', 'inout'].includes(filters.unitDetail);
  const c = advancedDocConditions(filters);
  const dwSql = c.dw.length ? 'AND ' + c.dw.join(' AND ') : '';
  const lwSql = c.lw.length ? 'AND ' + c.lw.join(' AND ') : '';
  const lines = db.prepare(
    `SELECT d.id AS docId, d.kind AS docKind, d.doc_no AS docNo, d.external_no AS externalNo,
            d.doc_date AS docDate, d.invoice_value AS invoiceValue, d.notes AS docNote,
            p.id AS partyId, p.name AS partyName, p.type AS partyType,
            w.name AS warehouseName, lw.name AS lineWarehouseName,
            l.id AS lineId, l.pieces, l.sign AS lineSign, l.bucket, l.note AS note,
            i.id AS itemId, i.code AS itemCode, i.name AS itemName, IFNULL(i.category,'') AS category,
            i.base_unit AS unit, i.pieces_per_carton AS perCarton, i.pieces_per_bag AS perBag,
            i.unit_label AS unitLabel, i.unit_pieces AS perUnit
     FROM documents d
     JOIN doc_lines l ON l.document_id=d.id
     JOIN items i ON i.id=l.item_id
     LEFT JOIN parties p ON p.id=d.party_id
     LEFT JOIN warehouses w ON w.id=d.warehouse_id
     LEFT JOIN warehouses lw ON lw.id=l.warehouse_id
     WHERE 1=1 ${dwSql} ${lwSql}
     ORDER BY d.doc_date, d.id, l.id`
  ).all(...c.dp, ...c.lp);

  const seenDocs = new Set();
  const detail = lines.map((r) => {
    const first = !seenDocs.has(r.docId);
    seenDocs.add(r.docId);
    const sign = r.docKind === 'adjustment' ? int(r.lineSign)
      : (DOC_KINDS[r.docKind] ? DOC_KINDS[r.docKind].sign : 0);
    const pieces = int(r.pieces);
    const inQty = sign > 0 ? pieces : 0;
    const outQty = sign < 0 ? pieces : 0;
    const net = sign * pieces;
    const defect = r.bucket === 'defect';
    return {
      docId: r.docId, docFirst: first, docKind: r.docKind,
      docKindAr: DOC_KINDS[r.docKind] ? DOC_KINDS[r.docKind].ar : r.docKind,
      docNo: r.docNo, externalNo: r.externalNo || r.docNo,
      hasExternal: !!String(r.externalNo || '').trim(),
      docDate: r.docDate,
      partyName: r.partyName || '—', partyId: r.partyId || null, partyType: r.partyType || '',
      warehouseName: r.lineWarehouseName || r.warehouseName || '—',
      itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName,
      baseUnit: r.unit || 'حبة', perCarton: r.perCarton, perBag: r.perBag,
      unitLabel: r.unitLabel, perUnit: r.perUnit,
      category: r.category || '—', unit: r.unit || 'حبة',
      bucket: r.bucket, bucketAr: AR_BUCKET[r.bucket] || r.bucket,
      pieces, inQty, outQty, net,
      good: defect ? 0 : net, defect: defect ? net : 0,
      invoiceValue: first ? moneyNum(r.invoiceValue) : null,
      note: combinedReportNote(r.note, r.docNote, first)
    };
  });

  const groups = new Map();
  detail.forEach((r) => {
    const key = `${r.category}\u0000${r.unit}`;
    if (!groups.has(key)) {
      groups.set(key, {
        category: r.category, unit: r.unit, docIds: new Set(), lines: 0,
        inQty: 0, outQty: 0, net: 0, good: 0, defect: 0, value: 0
      });
    }
    const g = groups.get(key);
    g.docIds.add(r.docId); g.lines += 1;
    g.inQty += r.inQty; g.outQty += r.outQty; g.net += r.net;
    g.good += r.good; g.defect += r.defect;
    if (r.invoiceValue != null) g.value += r.invoiceValue;
  });
  const summary = [...groups.values()].map((g) => ({ ...g, documents: g.docIds.size }))
    .sort((a, b) => a.category.localeCompare(b.category, 'ar') || a.unit.localeCompare(b.unit, 'ar'));

  const unitMap = new Map();
  detail.forEach((r) => {
    if (!unitMap.has(r.unit)) unitMap.set(r.unit, { unit: r.unit, inQty: 0, outQty: 0, net: 0, good: 0, defect: 0, value: 0, lines: 0, documents: 0 });
    const u = unitMap.get(r.unit);
    u.inQty += r.inQty; u.outQty += r.outQty; u.net += r.net;
    u.good += r.good; u.defect += r.defect; u.lines += 1;
    if (r.invoiceValue != null) u.value += r.invoiceValue;
  });
  summary.forEach((g) => { const u = unitMap.get(g.unit); if (u) u.documents += g.documents; });

  const splitCols = split ? [
    { key: 'good', label: 'سليم (صافي)', num: true, signed: true },
    { key: 'defect', label: 'تالف (صافي)', num: true, signed: true }
  ] : [];
  const columns = mode === 'summary'
    ? [
      { key: 'category', label: 'الفئة' },
      { key: 'unit', label: 'الوحدة' },
      { key: 'documents', label: 'عدد المستندات', num: true },
      { key: 'lines', label: 'عدد الأسطر', num: true },
      { key: 'inQty', label: 'وارد', num: true },
      { key: 'outQty', label: 'صادر', num: true },
      { key: 'net', label: 'الصافي', num: true, signed: true },
      ...splitCols,
      { key: 'value', label: 'قيمة الفواتير', money: true }
    ]
    : [
      { key: 'docDate', label: 'التاريخ' },
      { key: 'itemName', label: 'الصنف', pic: true },
      { key: 'externalNo', label: 'رقم المستند' },
      { key: 'docKindAr', label: 'النوع' },
      { key: 'partyName', label: 'العميل / المورد' },
      { key: 'category', label: 'الفئة' },
      { key: 'unit', label: 'الوحدة' },
      { key: 'bucketAr', label: 'الحالة' },
      { key: 'inQty', label: 'وارد', num: true },
      { key: 'outQty', label: 'صادر', num: true },
      { key: 'net', label: 'الصافي', num: true, signed: true },
      ...splitCols,
      { key: 'invoiceValue', label: 'قيمة الفاتورة', num: true, money: true },
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'note', label: 'ملاحظة' }
    ];
  const rows = mode === 'summary' ? summary : detail;
  const valueTotal = detail.reduce((a, r) => a + (r.invoiceValue || 0), 0);
  return {
    report: 'category', kind: 'category', mode, title: 'تقرير الفئات', columns, rows,
    totals: {
      rows: rows.length, documents: seenDocs.size, lines: detail.length,
      inQty: detail.reduce((a, r) => a + r.inQty, 0),
      outQty: detail.reduce((a, r) => a + r.outQty, 0),
      net: detail.reduce((a, r) => a + r.net, 0),
      good: detail.reduce((a, r) => a + r.good, 0),
      defect: detail.reduce((a, r) => a + r.defect, 0),
      value: valueTotal,
      byUnit: [...unitMap.values()]
    }
  };
}

/** كشف حساب عميل أو مورد: chronological document lines with a running
    monetary balance. The opening is derived from earlier documents; there is
    no invented cash-payment ledger. */
function partyStatementReport(filters = {}, type = filters.kind === 'supplier_statement' ? 'supplier' : 'customer') {
  const supplier = type === 'supplier';
  const kind = supplier ? 'supplier_statement' : 'customer_statement';
  const title = supplier ? 'كشف حساب المورد' : 'كشف حساب العميل';
  const c = advancedDocConditions(filters);
  c.dw.push(`p.type IN (?, 'both')`); c.dp.push(supplier ? 'supplier' : 'customer');
  const dwSql = c.dw.length ? 'AND ' + c.dw.join(' AND ') : '';
  const lwSql = c.lw.length ? 'AND ' + c.lw.join(' AND ') : '';
  const valueSign = (docKind) => supplier
    ? (docKind === 'purchase' ? 1 : docKind === 'purchase_return' ? -1 : 0)
    : (docKind === 'sale' ? 1 : docKind === 'sale_return' ? -1 : 0);

  const openingMap = new Map();
  if (c.from) {
    const oc = advancedDocConditions({ ...filters, dateFrom: '', dateTo: '' });
    oc.dw.push(`p.type IN (?, 'both')`); oc.dp.push(supplier ? 'supplier' : 'customer');
    oc.dw.push('d.doc_date < ?'); oc.dp.push(c.from);
    const odSql = oc.dw.length ? 'AND ' + oc.dw.join(' AND ') : '';
    const olSql = oc.lw.length ? 'AND ' + oc.lw.join(' AND ') : '';
    const prior = db.prepare(
      `SELECT d.id AS docId, d.kind AS docKind, d.invoice_value AS invoiceValue,
              d.party_id AS partyId
       FROM documents d
       JOIN doc_lines l ON l.document_id=d.id
       JOIN items i ON i.id=l.item_id
       LEFT JOIN parties p ON p.id=d.party_id
       WHERE 1=1 ${odSql} ${olSql}
       GROUP BY d.id`
    ).all(...oc.dp, ...oc.lp);
    prior.forEach((r) => {
      openingMap.set(r.partyId, (openingMap.get(r.partyId) || 0) + moneyNum(r.invoiceValue) * valueSign(r.docKind));
    });
  }

  const lines = db.prepare(
    `SELECT d.id AS docId, d.kind AS docKind, d.doc_no AS docNo, d.external_no AS externalNo,
            d.doc_date AS docDate, d.invoice_value AS invoiceValue, d.notes AS docNote,
            p.id AS partyId, p.name AS partyName, p.type AS partyType,
            l.id AS lineId, l.pieces, l.sign AS lineSign, l.note,
            i.id AS itemId, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
            lw.name AS warehouseName
     FROM documents d
     JOIN doc_lines l ON l.document_id=d.id
     JOIN items i ON i.id=l.item_id
     LEFT JOIN parties p ON p.id=d.party_id
     LEFT JOIN warehouses lw ON lw.id=l.warehouse_id
     WHERE 1=1 ${dwSql} ${lwSql}
     ORDER BY d.doc_date, d.id, l.id`
  ).all(...c.dp, ...c.lp);

  const seenDocs = new Set();
  const partiesSeen = new Set();
  const balances = new Map();
  const unitMap = new Map();
  let debit = 0, credit = 0;
  const detailRows = lines.map((r) => {
    const first = !seenDocs.has(r.docId);
    seenDocs.add(r.docId); partiesSeen.add(r.partyId);
    if (!balances.has(r.partyId)) balances.set(r.partyId, openingMap.get(r.partyId) || 0);
    const value = moneyNum(r.invoiceValue);
    const signed = value * valueSign(r.docKind);
    if (first) {
      balances.set(r.partyId, balances.get(r.partyId) + signed);
      if (signed > 0) debit += signed;
      else if (signed < 0) credit += -signed;
    }
    const sign = r.docKind === 'adjustment' ? int(r.lineSign)
      : (DOC_KINDS[r.docKind] ? DOC_KINDS[r.docKind].sign : 0);
    const unit = r.baseUnit || 'حبة';
    if (!unitMap.has(unit)) unitMap.set(unit, { unit, inQty: 0, outQty: 0, net: 0 });
    const u = unitMap.get(unit);
    if (sign > 0) u.inQty += int(r.pieces);
    else if (sign < 0) u.outQty += int(r.pieces);
    u.net += sign * int(r.pieces);
    return {
      docId: r.docId, docFirst: first, docKind: r.docKind,
      docKindAr: DOC_KINDS[r.docKind] ? DOC_KINDS[r.docKind].ar : r.docKind,
      docNo: r.docNo, externalNo: r.externalNo || r.docNo,
      hasExternal: !!String(r.externalNo || '').trim(), docDate: r.docDate,
      partyId: r.partyId, partyName: r.partyName || '—', partyType: r.partyType,
      itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName,
      baseUnit: unit, warehouseName: r.warehouseName || '—',
      inQty: sign > 0 ? int(r.pieces) : 0, outQty: sign < 0 ? int(r.pieces) : 0,
      totalQty: Math.abs(int(r.pieces)),
      invoiceValue: first ? value : null, signedValue: first ? signed : null,
      balance: first ? balances.get(r.partyId) : null,
      note: combinedReportNote(r.note, r.docNote, true)
    };
  });
  const statementKey = (r) => JSON.stringify([r.docId, r.itemId, r.baseUnit]);
  const statementLineKey = (r) => JSON.stringify([r.docId, r.itemId, r.baseUnit || 'حبة']);
  /* Keep line notes per item group, but append the document note once on the
     first aggregated row of each document. A line note must not hide it, and
     a two-item invoice must not print it twice. */
  const statementNoteParts = new Map();
  const statementDocNotes = new Map();
  lines.forEach((r) => {
    const key = statementLineKey(r);
    const notes = statementNoteParts.get(key) || [];
    notes.push(r.note);
    statementNoteParts.set(key, notes);
    if (!statementDocNotes.has(r.docId)) statementDocNotes.set(r.docId, r.docNote);
  });
  let rows = detailRows;
  if (warehouseAggregationEnabled(filters)) {
    const seenStatementDocs = new Set();
    rows = sumReportRows(detailRows, statementKey, ['inQty', 'outQty']).map((r) => {
      const first = !seenStatementDocs.has(r.docId);
      seenStatementDocs.add(r.docId);
      const notes = [...(statementNoteParts.get(statementKey(r)) || [])];
      if (first) notes.push(statementDocNotes.get(r.docId));
      return {
        ...r,
        note: uniqueReportNotes(notes),
        warehouseName: warehouseAggregateLabel(filters)
      };
    });
  }
  const opening = [...partiesSeen].reduce((a, id) => a + (openingMap.get(id) || 0), 0);
  const balance = [...partiesSeen].reduce((a, id) => a + (balances.get(id) || 0), 0);
  return {
    report: kind, kind, mode: 'detail', title,
    columns: [
      { key: 'docDate', label: 'التاريخ' },
      { key: 'itemName', label: 'الصنف', pic: true },
      { key: 'externalNo', label: 'رقم المستند' },
      { key: 'docKindAr', label: 'النوع' },
      { key: 'partyName', label: supplier ? 'المورد' : 'العميل' },
      { key: 'baseUnit', label: 'الوحدة' },
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'inQty', label: 'وارد', num: true },
      { key: 'outQty', label: 'صادر', num: true },
      { key: 'totalQty', label: 'الإجمالي', num: true },
      { key: 'invoiceValue', label: 'قيمة المستند', money: true },
      { key: 'balance', label: 'الرصيد الجاري', num: true, signed: true },
      { key: 'note', label: 'ملاحظة' }
    ],
    rows,
    totals: {
      rows: rows.length, documents: seenDocs.size, opening, debit, credit, balance,
      byUnit: [...unitMap.values()]
    }
  };
}

function itemMoveConditions(filters = {}, opening = false) {
  const where = []; const params = [];
  const from = String(filters.dateFrom || '').trim();
  const to = String(filters.dateTo || '').trim();
  if (opening) {
    /* V13 — «بدون أرصدة» closes the carried balance with reset rows and
       lifts it with the stocktake, both dated the first day of the year.
       For any period starting on/after that day they are the OPENING of
       the period, never an in/out movement.
       V38 — an «opening» row dated AFTER the period's end belongs to a
       later year: it is not this period's opening and must not leak
       backwards into earlier years' reports. */
    const openCond = to ? "(m.doc_type='opening' AND m.move_date <= ?)" : "m.doc_type='opening'";
    if (from) {
      where.push(`(${openCond} OR m.move_date < ? OR (m.doc_type IN ('reset','stocktake') AND m.move_date = ?))`);
      if (to) params.push(to);
      params.push(from, from);
    } else {
      where.push(openCond);
      if (to) params.push(to);
    }
  } else {
    where.push("m.doc_type NOT IN ('opening','reset','stocktake')");
    if (from) { where.push('m.move_date >= ?'); params.push(from); }
    if (to) { where.push('m.move_date <= ?'); params.push(to); }
    const docIds = idList(filters.docIds);
    if (docIds.length) { where.push(`m.doc_id IN (${holes(docIds)})`); params.push(...docIds); }
    const parties = idList(filters.partyId);
    if (parties.length) { where.push(`m.party_id IN (${holes(parties)})`); params.push(...parties); }
  }
  const whs = idList(filters.warehouseId);
  if (whs.length) { where.push(`m.warehouse_id IN (${holes(whs)})`); params.push(...whs); }
  const items = idList(filters.itemId);
  if (items.length) { where.push(`m.item_id IN (${holes(items)})`); params.push(...items); }
  const cats = strList(filters.category);
  if (cats.length) { where.push(`IFNULL(i.category,'') IN (${holes(cats)})`); params.push(...cats); }
  const buckets = Array.isArray(filters.buckets) ? filters.buckets.filter((b) => BUCKETS.includes(b)) : [];
  if (buckets.length) { where.push(`m.bucket IN (${holes(buckets)})`); params.push(...buckets); }
  if (filters.includeCustomer !== true) where.push('m.is_customer = 0');
  return { where, params };
}

/** تقرير الصنف: opening + period in/out + balance for each item/warehouse,
    or every movement with its running balance. Customer-owned stock stays
    out unless explicitly requested, like the warehouse reports. */
function itemReport(filters = {}) {
  const mode = filters.mode === 'summary' ? 'summary' : 'detail';
  const pc = itemMoveConditions(filters, false);
  const pSql = pc.where.length ? 'AND ' + pc.where.join(' AND ') : '';
  const period = db.prepare(
    `SELECT m.item_id AS itemId, m.warehouse_id AS warehouseId,
            i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
            w.name AS warehouseName,
            COALESCE(SUM(CASE WHEN m.piece_delta>0 THEN m.piece_delta ELSE 0 END),0) AS inQty,
            COALESCE(SUM(CASE WHEN m.piece_delta<0 THEN -m.piece_delta ELSE 0 END),0) AS outQty,
            COALESCE(SUM(m.piece_delta),0) AS net, COUNT(*) AS moves
     FROM stock_moves m
     JOIN items i ON i.id=m.item_id
     JOIN warehouses w ON w.id=m.warehouse_id
     WHERE 1=1 ${pSql}
     GROUP BY m.item_id, m.warehouse_id, i.base_unit
     ORDER BY i.code, w.name`
  ).all(...pc.params);
  const oc = itemMoveConditions(filters, true);
  const oSql = oc.where.length ? 'AND ' + oc.where.join(' AND ') : '';
  const openingRows = db.prepare(
    `SELECT m.item_id AS itemId, m.warehouse_id AS warehouseId, i.base_unit AS baseUnit,
            i.code AS itemCode, i.name AS itemName, w.name AS warehouseName,
            COALESCE(SUM(m.piece_delta),0) AS opening
     FROM stock_moves m
     JOIN items i ON i.id=m.item_id
     JOIN warehouses w ON w.id=m.warehouse_id
     WHERE 1=1 ${oSql}
     GROUP BY m.item_id, m.warehouse_id, i.base_unit`
  ).all(...oc.params);
  const openingMap = new Map(openingRows.map((r) => [`${r.itemId}:${r.warehouseId}:${r.baseUnit}`, int(r.opening)]));
  const periodSummary = period.map((r) => {
    const opening = openingMap.get(`${r.itemId}:${r.warehouseId}:${r.baseUnit}`) || 0;
    return { ...r, opening, balance: opening + int(r.net) };
  });
  const summary = [...periodSummary];
  if (mode === 'summary') {
    const seen = new Set(summary.map((r) => `${r.itemId}:${r.warehouseId}:${r.baseUnit}`));
    openingRows.forEach((r) => {
      const key = `${r.itemId}:${r.warehouseId}:${r.baseUnit}`;
      const opening = int(r.opening);
      if (seen.has(key) || opening === 0) return;
      seen.add(key);
      summary.push({
        itemId: r.itemId, warehouseId: r.warehouseId, itemCode: r.itemCode,
        itemName: r.itemName, baseUnit: r.baseUnit, warehouseName: r.warehouseName,
        opening, inQty: 0, outQty: 0, net: 0, moves: 0, balance: opening
      });
    });
    summary.sort((a, b) => String(a.itemCode).localeCompare(String(b.itemCode))
      || String(a.warehouseName).localeCompare(String(b.warehouseName)));
    summary.forEach((r) => { r.totalQty = r.balance; });
  }
  const summaryRows = mode === 'summary' && warehouseAggregationEnabled(filters)
    ? sumReportRows(summary, (r) => JSON.stringify([r.itemId, r.baseUnit]),
      ['opening', 'inQty', 'outQty', 'net', 'balance', 'moves'])
      .map((r) => ({ ...r, warehouseId: null, warehouseName: warehouseAggregateLabel(filters) }))
    : summary;
  const unitMap = new Map();
  (mode === 'summary' ? summaryRows : periodSummary).forEach((r) => {
    const unit = r.baseUnit || 'حبة';
    if (!unitMap.has(unit)) unitMap.set(unit, { unit, opening: 0, inQty: 0, outQty: 0, net: 0, balance: 0, moves: 0 });
    const u = unitMap.get(unit);
    u.opening += r.opening; u.inQty += r.inQty; u.outQty += r.outQty;
    u.net += r.net; u.balance += r.balance; u.moves += r.moves;
  });

  let rows = summaryRows;
  let columns = [
    { key: 'itemName', label: 'الصنف', pic: true },
    { key: 'itemCode', label: 'كود الصنف' },
    { key: 'baseUnit', label: 'الوحدة' },
    { key: 'warehouseName', label: 'المخزن' },
    { key: 'opening', label: 'افتتاحي', num: true },
    { key: 'inQty', label: 'وارد', num: true },
    { key: 'outQty', label: 'صادر', num: true },
    { key: 'balance', label: 'المتبقي', num: true, signed: true },
    { key: 'totalQty', label: 'الإجمالي', num: true }
  ];
  if (mode === 'detail') {
    const moves = db.prepare(
      `SELECT m.id AS moveId, m.move_date AS moveDate, m.doc_type AS docType, m.doc_id AS docId,
              m.doc_no AS docNo, d.external_no AS externalNo, m.piece_delta AS delta,
              m.bucket AS bucket, m.note, d.notes AS docNote,
              i.id AS itemId, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
              w.id AS warehouseId, w.name AS warehouseName, p.name AS partyName,
              p.id AS partyId, p.type AS partyType
       FROM stock_moves m
       JOIN items i ON i.id=m.item_id
       JOIN warehouses w ON w.id=m.warehouse_id
       LEFT JOIN parties p ON p.id=m.party_id
       LEFT JOIN documents d ON d.id=m.doc_id AND d.kind=m.doc_type
       WHERE 1=1 ${pSql}
       ORDER BY m.move_date, m.id`
    ).all(...pc.params);
    const running = new Map();
    const seenDocs = new Set();
    rows = moves.map((r) => {
      const key = `${r.itemId}:${r.warehouseId}:${r.baseUnit}`;
      if (!running.has(key)) running.set(key, openingMap.get(key) || 0);
      running.set(key, running.get(key) + int(r.delta));
      const docKey = `${r.docType}:${r.docId || r.moveId}`;
      const first = !seenDocs.has(docKey); seenDocs.add(docKey);
      return {
        moveId: r.moveId, docId: r.docId, docFirst: first, moveDate: r.moveDate,
        docType: r.docType, docTypeAr: DOC_LABELS_ALL[r.docType] || r.docType,
        docNo: r.docNo, externalNo: r.externalNo || r.docNo || '—',
        hasExternal: !!String(r.externalNo || '').trim(),
        partyName: r.partyName || '—', partyId: r.partyId || null, partyType: r.partyType || '',
        warehouseId: r.warehouseId, warehouseName: r.warehouseName || '—',
        itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName, baseUnit: r.baseUnit || 'حبة',
        bucket: r.bucket, bucketAr: AR_BUCKET[r.bucket] || r.bucket,
        inQty: r.delta > 0 ? r.delta : 0, outQty: r.delta < 0 ? -r.delta : 0,
        totalQty: Math.abs(int(r.delta)),
        balance: running.get(key), note: combinedReportNote(r.note, r.docNote, true)
      };
    });
    columns = [
      { key: 'moveDate', label: 'التاريخ' },
      { key: 'itemName', label: 'الصنف', pic: true },
      { key: 'externalNo', label: 'رقم المستند' },
      { key: 'docTypeAr', label: 'نوع الحركة' },
      { key: 'partyName', label: 'الطرف' },
      { key: 'baseUnit', label: 'الوحدة' },
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'inQty', label: 'وارد', num: true },
      { key: 'outQty', label: 'صادر', num: true },
      { key: 'balance', label: 'الرصيد الجاري', num: true, signed: true },
      { key: 'totalQty', label: 'الإجمالي', num: true },
      { key: 'note', label: 'ملاحظة' }
    ];
  }
  return {
    report: 'item_report', kind: 'item_report', mode, title: 'تقرير الصنف', columns, rows,
    totals: { rows: rows.length, moves: period.reduce((a, r) => a + r.moves, 0), byUnit: [...unitMap.values()] }
  };
}

/* =====================================================================
   V9 — حركة المخازن: the movement of the warehouses, in detail and in
   total, for the period the customer chose.

   The document reports answer «what did this paper carry». This one answers
   «what entered and what left, everywhere, between these two dates» — so it
   reads the LEDGER (stock_moves), not the documents, and it returns the
   same shape so the same screen paints it without a special case.
     · تفصيلي — every movement on its own row
     · ملخّص  — every warehouse on its own row, with its in / out / net
   ===================================================================== */
function stockFlowReport(filters = {}) {
  const mode = filters.mode === 'summary' ? 'summary' : 'detail';
  const aggregate = warehouseAggregationEnabled(filters);
  const where = []; const params = [];
  const from = String(filters.dateFrom || '').trim();
  const to = String(filters.dateTo || '').trim();
  if (from) { where.push('m.move_date >= ?'); params.push(from); }
  if (to) { where.push('m.move_date <= ?'); params.push(to); }
  /* the opening is not a movement of the period, and the material of the
     customers is not ours — both stay out until they are asked for */
  if (filters.includeOpening !== true) where.push("m.doc_type NOT IN ('opening','reset','stocktake')");
  if (filters.includeCustomer !== true) where.push('m.is_customer = 0');
  const whIds = idList(filters.warehouseId);
  if (whIds.length) { where.push(`m.warehouse_id IN (${holes(whIds)})`); params.push(...whIds); }
  const itemIds = idList(filters.itemId);
  if (itemIds.length) { where.push(`m.item_id IN (${holes(itemIds)})`); params.push(...itemIds); }
  const partyIds = idList(filters.partyId);
  if (partyIds.length) { where.push(`m.party_id IN (${holes(partyIds)})`); params.push(...partyIds); }
  const cats = strList(filters.category);
  if (cats.length) { where.push(`IFNULL(i.category,'') IN (${holes(cats)})`); params.push(...cats); }
  const buckets = Array.isArray(filters.buckets) ? filters.buckets.filter((b) => BUCKETS.includes(b)) : [];
  if (buckets.length) { where.push(`m.bucket IN (${buckets.map(() => '?').join(',')})`); params.push(...buckets); }
  const sql = where.length ? 'AND ' + where.join(' AND ') : '';

  const moves = db.prepare(
    `SELECT m.id AS moveId, m.move_date AS moveDate, m.doc_type AS docType, m.doc_id AS docId,
            m.doc_no AS docNo, d.external_no AS externalNo,
            m.piece_delta AS delta, m.carton_qty AS cartons, m.bag_qty AS bags,
            m.bucket AS bucket, m.note AS note, d.notes AS docNote,
            i.id AS itemId, i.code AS itemCode, i.name AS itemName, i.base_unit AS baseUnit,
            w.id AS warehouseId, w.name AS warehouseName, p.name AS partyName,
            p.id AS partyId, p.type AS partyType
     FROM stock_moves m
     JOIN items i ON i.id = m.item_id
     LEFT JOIN warehouses w ON w.id = m.warehouse_id
     LEFT JOIN parties p ON p.id = m.party_id
     LEFT JOIN documents d ON d.id = m.doc_id AND d.kind = m.doc_type
     WHERE 1=1 ${sql}
     ORDER BY m.move_date, m.id`
  ).all(...params);

  const detail = moves.map((r) => {
    const d = Number(r.delta) || 0;
    return {
      moveId: r.moveId, docId: r.docId, docFirst: true,
      moveDate: r.moveDate,
      docType: r.docType, docTypeAr: DOC_LABELS_ALL[r.docType] || r.docType,
      docNo: r.docNo,
      externalNo: r.externalNo || r.docNo || '—',
      hasExternal: !!String(r.externalNo || '').trim(),
      partyName: r.partyName || '—',
      partyId: r.partyId || null, partyType: r.partyType || '',
      warehouseId: r.warehouseId, warehouseName: r.warehouseName || '—',
      itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName,
      baseUnit: r.baseUnit || 'حبة',
      bucket: r.bucket, bucketAr: AR_BUCKET[r.bucket] || r.bucket,
      inQty: d > 0 ? d : 0, outQty: d < 0 ? -d : 0, delta: d, totalQty: Math.abs(d),
      cartons: Number(r.cartons) || 0, bags: Number(r.bags) || 0,
      note: combinedReportNote(r.note, r.docNote, true)
    };
  });

  const flowKey = (r) => JSON.stringify([r.docId, r.itemId, r.baseUnit, r.bucket]);
  const flowNotes = groupedReportNotes(detail, flowKey);
  const aggregateDetail = aggregate && mode === 'detail'
    ? sumReportRows(detail, flowKey, ['inQty', 'outQty', 'delta', 'cartons', 'bags'])
      .map((r) => ({
        ...r,
        note: flowNotes.get(flowKey(r)) || '',
        warehouseId: null,
        warehouseName: warehouseAggregateLabel(filters)
      }))
    : detail;

  /* the summary: one row per warehouse, with what entered and what left */
  const whMap = new Map();
  const overallByUnit = new Map();
  detail.forEach((r) => {
    const key = r.warehouseId == null ? '—' : r.warehouseId;
    if (!whMap.has(key)) {
      whMap.set(key, { warehouseName: r.warehouseName, itemCount: 0, moves: 0, inQty: 0, outQty: 0, net: 0, _items: new Set() });
    }
    const g = whMap.get(key);
    g.moves += 1; g.inQty += r.inQty; g.outQty += r.outQty; g.net += r.delta;
    g._items.add(r.itemId);

    /* «كل المخازن» is one row per UNIT, never one number that adds ampoules
       to boxes. The report's totals.byUnit follows the same grain. */
    const unit = r.baseUnit;
    if (!overallByUnit.has(unit)) {
      overallByUnit.set(unit, {
        warehouseName: warehouseAggregateLabel(filters), unit, itemCount: 0,
        moves: 0, inQty: 0, outQty: 0, net: 0, _items: new Set()
      });
    }
    const total = overallByUnit.get(unit);
    total.moves += 1; total.inQty += r.inQty; total.outQty += r.outQty; total.net += r.delta;
    total._items.add(r.itemId);
  });
  const warehouseSummary = [...whMap.values()].map((g) => {
    g.itemCount = g._items.size; delete g._items; return g;
  });
  const overallSummary = [...overallByUnit.values()].map((g) => {
    g.itemCount = g._items.size; delete g._items; return g;
  });
  const summary = aggregate && mode === 'summary'
    ? (overallSummary.length ? overallSummary : [{
      warehouseName: warehouseAggregateLabel(filters), unit: '—', itemCount: 0,
      moves: 0, inQty: 0, outQty: 0, net: 0
    }])
    : warehouseSummary;

  /* a total for every unit — ampoules are never added to covers */
  const unitMap = {};
  detail.forEach((r) => {
    const u = r.baseUnit;
    if (!unitMap[u]) unitMap[u] = { unit: u, inQty: 0, outQty: 0, net: 0, pieces: 0, cartons: 0, bags: 0, lines: 0 };
    unitMap[u].inQty += r.inQty; unitMap[u].outQty += r.outQty; unitMap[u].net += r.delta;
    unitMap[u].pieces += r.inQty; unitMap[u].cartons += r.cartons; unitMap[u].bags += r.bags;
    unitMap[u].lines += 1;
  });

  const rows = mode === 'summary' ? summary : aggregateDetail;
  const columns = mode === 'summary'
    ? [
      { key: 'warehouseName', label: 'المخزن' },
      ...(aggregate ? [{ key: 'unit', label: 'الوحدة' }] : []),
      { key: 'itemCount', label: 'عدد الأصناف', num: true },
      { key: 'moves', label: 'عدد الحركات', num: true },
      { key: 'inQty', label: 'وارد', num: true },
      { key: 'outQty', label: 'صادر', num: true }
    ]
    : [
      { key: 'moveDate', label: 'التاريخ' },
      { key: 'itemName', label: 'الصنف', pic: true },
      { key: 'externalNo', label: 'رقم المستند' },
      { key: 'docTypeAr', label: 'نوع الحركة' },
      { key: 'partyName', label: 'العميل / المورد' },
      { key: 'baseUnit', label: 'الوحدة' },
      { key: 'warehouseName', label: 'المخزن' },
      { key: 'bucketAr', label: 'الحالة' },
      { key: 'inQty', label: 'وارد', num: true },
      { key: 'outQty', label: 'صادر', num: true },
      { key: 'totalQty', label: 'الإجمالي', num: true },
      { key: 'note', label: 'ملاحظة' }
    ];

  const unitTotals = Object.values(unitMap);
  const mixedUnits = unitTotals.length > 1;
  const inQty = mixedUnits ? null : (unitTotals[0] ? unitTotals[0].inQty : 0);
  const outQty = mixedUnits ? null : (unitTotals[0] ? unitTotals[0].outQty : 0);
  const net = mixedUnits ? null : (unitTotals[0] ? unitTotals[0].net : 0);
  return {
    report: 'warehouse_flow',
    kind: 'warehouse_flow', mode,
    title: 'حركة المخازن',
    columns, rows,
    totals: {
      rows: rows.length,
      documents: new Set(detail.map((r) => r.docId).filter((x) => x != null)).size,
      moves: detail.length,
      inQty, outQty, net,
      pieces: inQty,
      cartons: detail.reduce((a, r) => a + r.cartons, 0),
      bags: detail.reduce((a, r) => a + r.bags, 0),
      byUnit: unitTotals
    }
  };
}

/* =====================================================================
   V35 — الإجماليات: one truth for «what entered, what left, what remains»
   per unit. Every report carries the same bottom box — a sale invoice and
   the warehouse flow never disagree about a number.

   · units — the item's OWN base unit (علبة، أمبول، غطاء، كيلو جرام…):
     quantities are pieces of that unit, never mixed across units.
   · packs — each packing the items actually use (كراتين، أكياس، the
     custom unit_label): in/out read the whole-pack counts the documents
     stored; balances convert pieces by that item's pack size.
   · balance is the stock at the END of the period (opening + everything
     up to «to»); current is the balance today. They differ only when the
     period ends before today.
   ===================================================================== */

/* Which ledger document types feed each report kind's totals box. Kinds
   missing here (warehouse_flow, category, item_report, stock_totals) read
   EVERY movement type — they are not about one paper. */
const STOCK_TOTALS_KIND_DOC_TYPES = {
  sale: ['sale'],
  purchase: ['purchase'],
  sale_return: ['sale_return'],
  purchase_return: ['purchase_return'],
  prod_receipt: ['prod_receipt'],
  prod_issue: ['prod_issue'],
  tolling_in: ['tolling_in'],
  customer_statement: ['sale', 'sale_return'],
  supplier_statement: ['purchase', 'purchase_return']
};

/* Two scopes over the same ledger:
   · 'flow'    — the period's in/out: no opening/reset/stocktake unless
                 asked, restricted to the report's document types, party
                 and chosen documents.
   · 'balance' — stock at the end of «to» plus today's stock: EVERY move
                 type up to that day (opening IS stock), and no party or
                 document filter — a balance belongs to the item. */
function stockTotalsScope(filters = {}, mode = 'flow') {
  const where = []; const params = [];
  const from = String(filters.dateFrom || '').trim();
  const to = String(filters.dateTo || '').trim();
  if (mode === 'flow') {
    const docTypes = strList(filters.docTypes);
    /* allMoves (تقرير «الإجماليات»): EVERY ledger row counts as وارد/صادر,
       opening and stocktake included — its «افتتاحي» column already holds
       what came before the period, so وارد−صادر=المتبقي always adds up. */
    if (filters.allMoves !== true) {
      const openingAllowed = filters.includeOpening === true || docTypes.includes('opening');
      where.push(openingAllowed
        ? "m.doc_type NOT IN ('reset','stocktake')"
        : "m.doc_type NOT IN ('opening','reset','stocktake')");
    }
    if (from) { where.push('m.move_date >= ?'); params.push(from); }
    if (to) { where.push('m.move_date <= ?'); params.push(to); }
    if (docTypes.length) { where.push(`m.doc_type IN (${holes(docTypes)})`); params.push(...docTypes); }
    const exclTypes = strList(filters.excludeDocTypes);
    if (exclTypes.length) { where.push(`m.doc_type NOT IN (${holes(exclTypes)})`); params.push(...exclTypes); }
    const docIds = idList(filters.docIds);
    if (docIds.length) { where.push(`m.doc_id IN (${holes(docIds)})`); params.push(...docIds); }
    const parties = idList(filters.partyId);
    if (parties.length) { where.push(`m.party_id IN (${holes(parties)})`); params.push(...parties); }
  }
  const whs = idList(filters.warehouseId);
  if (whs.length) { where.push(`m.warehouse_id IN (${holes(whs)})`); params.push(...whs); }
  const items = idList(filters.itemId);
  if (items.length) { where.push(`m.item_id IN (${holes(items)})`); params.push(...items); }
  const cats = strList(filters.category);
  if (cats.length) { where.push(`IFNULL(i.category,'') IN (${holes(cats)})`); params.push(...cats); }
  const buckets = Array.isArray(filters.buckets) ? filters.buckets.filter((b) => BUCKETS.includes(b)) : [];
  if (buckets.length) { where.push(`m.bucket IN (${holes(buckets)})`); params.push(...buckets); }
  if (filters.includeCustomer !== true) where.push('m.is_customer = 0');
  return { where, params, from, to };
}

/* Per-item facts: period in/out (pieces + whole packs), the opening before
   «from», the balance at «to» and today's balance — one pass per scope. */
function stockMoveFacts(filters = {}) {
  const flow = stockTotalsScope(filters, 'flow');
  const flowSql = flow.where.length ? 'AND ' + flow.where.join(' AND ') : '';
  const flowRows = db.prepare(
    `SELECT m.item_id AS itemId, i.code AS itemCode, i.name AS itemName, i.category AS category,
            i.base_unit AS baseUnit, i.pieces_per_carton AS perCarton, i.pieces_per_bag AS perBag,
            i.unit_label AS unitLabel, i.unit_pieces AS perUnit,
            COUNT(*) AS moves,
            COALESCE(SUM(CASE WHEN m.piece_delta>0 THEN m.piece_delta ELSE 0 END),0) AS inPieces,
            COALESCE(SUM(CASE WHEN m.piece_delta<0 THEN -m.piece_delta ELSE 0 END),0) AS outPieces,
            COALESCE(SUM(CASE WHEN m.piece_delta>0 THEN m.carton_qty ELSE 0 END),0) AS inCartons,
            COALESCE(SUM(CASE WHEN m.piece_delta<0 THEN m.carton_qty ELSE 0 END),0) AS outCartons,
            COALESCE(SUM(CASE WHEN m.piece_delta>0 THEN m.bag_qty ELSE 0 END),0) AS inBags,
            COALESCE(SUM(CASE WHEN m.piece_delta<0 THEN m.bag_qty ELSE 0 END),0) AS outBags
     FROM stock_moves m
     JOIN items i ON i.id = m.item_id
     WHERE 1=1 ${flowSql}
     GROUP BY m.item_id`
  ).all(...flow.params);

  const bal = stockTotalsScope(filters, 'balance');
  const balSql = bal.where.length ? 'AND ' + bal.where.join(' AND ') : '';
  const balRows = db.prepare(
    `SELECT m.item_id AS itemId, i.code AS itemCode, i.name AS itemName, i.category AS category,
            i.base_unit AS baseUnit, i.pieces_per_carton AS perCarton, i.pieces_per_bag AS perBag,
            i.unit_label AS unitLabel, i.unit_pieces AS perUnit,
            COALESCE(SUM(CASE WHEN m.move_date < ? THEN m.piece_delta ELSE 0 END),0) AS opening,
            COALESCE(SUM(CASE WHEN ? = '' OR m.move_date <= ? THEN m.piece_delta ELSE 0 END),0) AS balance,
            COALESCE(SUM(m.piece_delta),0) AS current
     FROM stock_moves m
     JOIN items i ON i.id = m.item_id
     WHERE 1=1 ${balSql}
     GROUP BY m.item_id`
  ).all(bal.from, bal.to, bal.to, ...bal.params);

  const facts = new Map();
  const fact = (id) => {
    if (!facts.has(id)) facts.set(id, {
      itemId: id, itemCode: '', itemName: '', category: '', baseUnit: 'حبة',
      perCarton: 0, perBag: 0, unitLabel: '', perUnit: 0,
      moves: 0, inP: 0, outP: 0, inC: 0, outC: 0, inB: 0, outB: 0,
      opening: 0, balance: 0, current: 0
    });
    return facts.get(id);
  };
  flowRows.forEach((r) => {
    const f = fact(r.itemId);
    f.itemCode = r.itemCode; f.itemName = r.itemName; f.category = r.category || '';
    f.baseUnit = r.baseUnit || 'حبة';
    f.perCarton = quantityNum(r.perCarton); f.perBag = quantityNum(r.perBag);
    f.unitLabel = String(r.unitLabel || '').trim(); f.perUnit = quantityNum(r.perUnit);
    f.moves = int(r.moves);
    f.inP = quantityNum(r.inPieces); f.outP = quantityNum(r.outPieces);
    f.inC = quantityNum(r.inCartons); f.outC = quantityNum(r.outCartons);
    f.inB = quantityNum(r.inBags); f.outB = quantityNum(r.outBags);
  });
  /* an item with a balance but no movement in the period still counts —
     «كم تبقى» is about stock, not only about what moved */
  balRows.forEach((r) => {
    const f = fact(r.itemId);
    f.itemCode = r.itemCode; f.itemName = r.itemName; f.category = r.category || '';
    f.baseUnit = r.baseUnit || 'حبة';
    f.perCarton = quantityNum(r.perCarton); f.perBag = quantityNum(r.perBag);
    f.unitLabel = String(r.unitLabel || '').trim(); f.perUnit = quantityNum(r.perUnit);
    f.opening = quantityNum(r.opening); f.balance = quantityNum(r.balance); f.current = quantityNum(r.current);
  });
  return [...facts.values()];
}

const q4 = (n) => Math.round(quantityNum(n) * 10000) / 10000;

/* Fold the per-item facts into per-unit totals. Units never mix: each base
   unit stands alone, and each packing gets its own row. */
function aggregateStockTotals(facts) {
  const units = new Map();
  const cartonItems = []; const bagItems = []; const unitGroups = new Map();
  facts.forEach((f) => {
    const u = f.baseUnit || 'حبة';
    if (!units.has(u)) units.set(u, { unit: u, opening: 0, inQty: 0, outQty: 0, balance: 0, current: 0 });
    const U = units.get(u);
    U.opening += f.opening || 0;
    U.inQty += f.inP; U.outQty += f.outP; U.balance += f.balance; U.current += f.current;
    if (f.perCarton > 0) cartonItems.push(f);
    if (f.perBag > 0) bagItems.push(f);
    if (f.unitLabel && f.perUnit > 0) {
      if (!unitGroups.has(f.unitLabel)) unitGroups.set(f.unitLabel, []);
      unitGroups.get(f.unitLabel).push(f);
    }
  });
  const unitList = [...units.values()].map((u) => ({
    unit: u.unit, opening: q4(u.opening),
    inQty: q4(u.inQty), outQty: q4(u.outQty),
    balance: q4(u.balance), current: q4(u.current)
  }));
  const packs = [];
  /* conv(f) returns every figure already expressed in that packing */
  const packRow = (key, label, list, conv) => {
    if (!list.length) return;
    const row = { key, label, opening: 0, inQty: 0, outQty: 0, balance: 0, current: 0 };
    list.forEach((f) => {
      const p = conv(f);
      row.opening += p.open; row.inQty += p.in; row.outQty += p.out;
      row.balance += p.bal; row.current += p.cur;
    });
    row.opening = q4(row.opening); row.inQty = q4(row.inQty); row.outQty = q4(row.outQty);
    row.balance = q4(row.balance); row.current = q4(row.current);
    packs.push(row);
  };
  packRow('cartons', 'كراتين', cartonItems,
    (f) => ({ open: (f.opening || 0) / f.perCarton, in: f.inC, out: f.outC, bal: f.balance / f.perCarton, cur: f.current / f.perCarton }));
  packRow('bags', 'أكياس', bagItems,
    (f) => ({ open: (f.opening || 0) / f.perBag, in: f.inB, out: f.outB, bal: f.balance / f.perBag, cur: f.current / f.perBag }));
  unitGroups.forEach((list, label) => {
    packRow(`unit:${label}`, label, list,
      (f) => ({ open: (f.opening || 0) / f.perUnit, in: f.inP / f.perUnit, out: f.outP / f.perUnit, bal: f.balance / f.perUnit, cur: f.current / f.perUnit }));
  });
  return { units: unitList, packs };
}

function stockTotals(filters = {}) {
  const facts = stockMoveFacts(filters);
  if (filters.creationOpening === true) {
    const openings = stockOpeningBalances(filters);
    facts.forEach((f) => { f.opening = openings.get(f.itemId) || 0; });
  }
  const agg = aggregateStockTotals(facts);
  const from = String(filters.dateFrom || '').trim();
  const to = String(filters.dateTo || '').trim();
  return {
    from, to,
    allPeriods: !from && !to,
    balanceOnly: filters.balanceOnly === true,
    items: facts.length,
    units: agg.units,
    packs: agg.packs
  };
}

/* The totals box a report kind carries: document reports count only their
   own papers, the movement reports count everything, customer_raw is left
   out because its units are deliberately incompatible. */
function reportStockTotals(kind, filters = {}) {
  if (kind === 'customer_raw') return null;
  if (kind === 'total_stock') {
    return stockTotals({ ...filters, balanceOnly: true, dateFrom: '', dateTo: '' });
  }
  /* «الإجماليات» counts every ledger row so its table and its totals box
     agree — opening rows live in the report's افتتاحي column instead */
  if (kind === 'stock_totals') {
    return stockTotals({ ...filters, allMoves: true, excludeDocTypes: ['opening'], creationOpening: true });
  }
  const docTypes = STOCK_TOTALS_KIND_DOC_TYPES[kind];
  return stockTotals(docTypes ? { ...filters, docTypes } : filters);
}

/* The opening balances the user typed when each item was created — the
   doc_type='opening' ledger rows. «الإجماليات» shows THESE in its افتتاحي
   column (not «balance before the period»), so وارد/صادر exclude opening
   moves and افتتاحي+وارد−صادر=المتبقي holds for «كل الفترات». */
function stockOpeningBalances(filters = {}) {
  const bal = stockTotalsScope(filters, 'balance');
  const sql = bal.where.length ? ' AND ' + bal.where.join(' AND ') : '';
  const rows = db.prepare(
    `SELECT m.item_id AS itemId, COALESCE(SUM(m.piece_delta),0) AS opening
     FROM stock_moves m
     JOIN items i ON i.id = m.item_id
     WHERE m.doc_type='opening'${sql}
     GROUP BY m.item_id`
  ).all(...bal.params);
  const map = new Map();
  rows.forEach((r) => map.set(r.itemId, quantityNum(r.opening)));
  return map;
}

/* «الإجماليات» — the new report: for every item, what entered, what left
   and what remains across the chosen period. «افتتاحي» is the balance the
   item was created with; وارد/صادر count every other ledger row in the
   period, so افتتاحي+وارد−صادر=المتبقي adds up over «كل الفترات». */
function stockTotalsReport(filters = {}) {
  const facts = stockMoveFacts({ ...filters, allMoves: true, excludeDocTypes: ['opening'] });
  const openings = stockOpeningBalances(filters);
  facts.forEach((f) => { f.opening = openings.get(f.itemId) || 0; });
  const rows = facts
    .filter((f) => f.moves || f.opening || f.balance || f.current)
    .map((f) => ({
      itemId: f.itemId, itemCode: f.itemCode, itemName: f.itemName,
      category: f.category || '', baseUnit: f.baseUnit || 'حبة',
      opening: q4(f.opening), inQty: q4(f.inP), outQty: q4(f.outP),
      balance: q4(f.balance), current: q4(f.current),
      perCarton: f.perCarton, perBag: f.perBag,
      unitLabel: f.unitLabel, perUnit: f.perUnit
    }))
    .sort((a, b) => String(a.itemCode).localeCompare(String(b.itemCode))
      || String(a.itemName).localeCompare(String(b.itemName), 'ar'));
  const agg = aggregateStockTotals(facts);
  return {
    report: 'stock_totals', kind: 'stock_totals', mode: 'detail', title: 'الإجماليات',
    columns: [
      { key: 'itemName', label: 'الصنف', pic: true },
      { key: 'itemCode', label: 'كود الصنف' },
      { key: 'category', label: 'الفئة' },
      { key: 'baseUnit', label: 'الوحدة' },
      { key: 'opening', label: 'افتتاحي', num: true },
      { key: 'inQty', label: 'وارد', num: true },
      { key: 'outQty', label: 'صادر', num: true },
      { key: 'balance', label: 'المتبقي', num: true, signed: true }
    ],
    rows,
    totals: {
      rows: rows.length,
      moves: facts.reduce((a, f) => a + f.moves, 0),
      byUnit: agg.units.map((u) => ({ unit: u.unit, inQty: u.inQty, outQty: u.outQty, balance: u.balance }))
    }
  };
}

/* =====================================================================
   V10 — متابعة خام العميل: one batch, one truth.

   The customer owns the material. The report follows the four papers linked
   by documents.batch_id and answers the three questions he asked:
     · كم سلّم للعميل؟
     · كم تبقّى له في المخازن؟
     · كم ما زال في الإنتاج؟

   الأمبول = العلبة 1:1. Quantities are therefore comparable inside that
   unit pair, while every other unit keeps its own total. Nothing is stored
   by this report: all numbers are read from the documents and the ledger.
   ===================================================================== */
function customerRawSimple(s) {
  return String(s || '').toLowerCase().replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/\s+/g, '');
}
function customerRawUnique(units) {
  return [...new Set((units || []).map((u) => String(u || '').trim()).filter(Boolean))];
}
function customerRawSameDimension(a, b) {
  const x = customerRawSimple(a), y = customerRawSimple(b);
  if (!x || !y) return false;
  return x === y || (x === 'امبول' && y === 'علبه') || (x === 'علبه' && y === 'امبول');
}
function customerRawUnitsFit(units, reference) {
  const list = customerRawUnique(units);
  if (!list.length) return true;
  const ref = reference || list[0];
  return list.every((u) => customerRawSameDimension(u, ref));
}
function customerRawDims(rawUnit, stages) {
  const raw = String(rawUnit || 'حبة').trim();
  const s = stages || {};
  const issued = customerRawUnique(s.issued);
  const produced = customerRawUnique(s.produced);
  const defect = customerRawUnique(s.defect);
  const sale = customerRawUnique(s.sale);
  const returned = customerRawUnique(s.returned);
  const issuedOk = customerRawUnitsFit(issued);
  const producedOk = customerRawUnitsFit(produced);
  const defectOk = customerRawUnitsFit(defect);
  const saleOk = customerRawUnitsFit(sale);
  const returnedOk = customerRawUnitsFit(returned);
  const deliveredOk = saleOk && returnedOk && customerRawUnitsFit([...sale, ...returned]);
  const issuedFitsRaw = issuedOk && customerRawUnitsFit(issued, raw);
  const producedFitsRaw = producedOk && customerRawUnitsFit(produced, raw);
  const defectFitsRaw = defectOk && customerRawUnitsFit(defect, raw);
  const deliveredFitsRaw = deliveredOk && customerRawUnitsFit([...sale, ...returned], raw);
  const compatible = issuedFitsRaw && producedFitsRaw && defectFitsRaw && deliveredFitsRaw;
  const allUnits = customerRawUnique([...issued, ...produced, ...defect, ...sale, ...returned]);
  const ampoule = customerRawSimple(raw) === 'امبول';
  const box = customerRawSimple(raw) === 'علبه';
  const hasCounterpart = allUnits.some((u) => (ampoule && customerRawSimple(u) === 'علبه')
    || (box && customerRawSimple(u) === 'امبول'));
  const otherUnits = allUnits.filter((u) => customerRawSimple(u) !== customerRawSimple(raw));
  const unitLabel = compatible
    ? ((ampoule || box) && hasCounterpart ? 'امبول / علبة (1:1)' : raw)
    : `${raw} → ${(otherUnits.length ? otherUnits : allUnits).join(' + ')} (وحدتان مختلفتان)`;
  return {
    compatible, unitLabel,
    unitKey: compatible
      ? (ampoule || box ? 'ampoule-box-1:1' : `unit:${customerRawSimple(raw)}`)
      : `incompatible:${customerRawSimple(raw)}:${allUnits.map(customerRawSimple).join('+')}`,
    finishedUnit: customerRawUnique([...produced, ...sale, ...returned])
      .filter((u) => customerRawSimple(u) !== customerRawSimple(raw)).join(' + '),
    rawBalanceOk: issuedFitsRaw,
    finishedBalanceOk: producedOk && deliveredOk && customerRawUnitsFit([...produced, ...sale, ...returned]),
    productionBalanceOk: issuedOk && producedOk && customerRawUnitsFit([...issued, ...produced])
  };
}

function customerRawReport(filters = {}) {
  const from = String(filters.dateFrom || '').trim();
  const to = String(filters.dateTo || '').trim();
  const where = ['1=1']; const params = [];
  /* A batch is in the period when its receipt OR any paper linked to it is in
     that period. The balances themselves are cumulative up to «to», so a
     report opened on the invoice day still tells the whole story of its batch. */
  if (from && to) {
    where.push(`(t.doc_date BETWEEN ? AND ? OR EXISTS (SELECT 1 FROM documents dx WHERE dx.batch_id=t.id AND dx.doc_date BETWEEN ? AND ?))`);
    params.push(from, to, from, to);
  } else if (from) {
    where.push(`(t.doc_date >= ? OR EXISTS (SELECT 1 FROM documents dx WHERE dx.batch_id=t.id AND dx.doc_date >= ?))`);
    params.push(from, from);
  } else if (to) {
    where.push(`(t.doc_date <= ? OR EXISTS (SELECT 1 FROM documents dx WHERE dx.batch_id=t.id AND dx.doc_date <= ?))`);
    params.push(to, to);
  }
  const parties = idList(filters.partyId);
  if (parties.length) { where.push(`t.party_id IN (${holes(parties)})`); params.push(...parties); }
  const batchIds = idList(filters.batchIds);
  if (batchIds.length) { where.push(`t.id IN (${holes(batchIds)})`); params.push(...batchIds); }
  const items = idList(filters.itemId);
  if (items.length) { where.push(`t.raw_item_id IN (${holes(items)})`); params.push(...items); }
  const cats = strList(filters.category);
  if (cats.length) { where.push(`IFNULL(raw.category,'') IN (${holes(cats)})`); params.push(...cats); }

  const batches = db.prepare(
    `SELECT t.id AS batchId, t.doc_no AS batchNo, t.doc_date AS docDate,
            t.party_id AS partyId, p.name AS partyName,
            t.raw_item_id AS itemId, raw.code AS itemCode, raw.name AS itemName,
            raw.base_unit AS rawUnit, raw.category AS category,
            t.pieces_in AS received, t.bags_in AS bagsIn, t.note AS note,
            w.name AS warehouseName,
            (SELECT MIN(d.id) FROM documents d WHERE d.kind='tolling_in' AND d.batch_id=t.id) AS docId
     FROM tolling_orders t
     JOIN parties p ON p.id=t.party_id
     JOIN items raw ON raw.id=t.raw_item_id
     LEFT JOIN warehouses w ON w.id=t.warehouse_id
     WHERE ${where.join(' AND ')}
     ORDER BY t.doc_date, t.id`
  ).all(...params);

  const progress = new Map();
  const stageUnits = new Map();
  if (batches.length) {
    const ids = batches.map((b) => b.batchId);
    const pw = [`d.batch_id IN (${holes(ids)})`]; const pp = [...ids];
    if (to) { pw.push('m.move_date <= ?'); pp.push(to); }
    const rows = db.prepare(
      `SELECT d.batch_id AS batchId,
              COALESCE(SUM(CASE WHEN d.kind='prod_issue' AND m.item_id=t.raw_item_id THEN -m.piece_delta ELSE 0 END),0) AS issued,
              COALESCE(SUM(CASE WHEN d.kind='prod_receipt' AND m.bucket='good' THEN m.piece_delta ELSE 0 END),0) AS producedGood,
              COALESCE(SUM(CASE WHEN d.kind='prod_receipt' AND m.bucket='defect' THEN m.piece_delta ELSE 0 END),0) AS producedDefect,
              COALESCE(SUM(CASE WHEN d.kind='sale' THEN -m.piece_delta ELSE 0 END),0) AS delivered,
              COALESCE(SUM(CASE WHEN d.kind='sale_return' THEN m.piece_delta ELSE 0 END),0) AS returned,
              GROUP_CONCAT(DISTINCT CASE WHEN d.kind='prod_issue' AND m.item_id=t.raw_item_id THEN i.base_unit END) AS issuedUnits,
              GROUP_CONCAT(DISTINCT CASE WHEN d.kind='prod_receipt' AND m.bucket='good' THEN i.base_unit END) AS producedUnits,
              GROUP_CONCAT(DISTINCT CASE WHEN d.kind='prod_receipt' AND m.bucket='defect' THEN i.base_unit END) AS defectUnits,
              GROUP_CONCAT(DISTINCT CASE WHEN d.kind='sale' THEN i.base_unit END) AS saleUnits,
              GROUP_CONCAT(DISTINCT CASE WHEN d.kind='sale_return' THEN i.base_unit END) AS returnedUnits
       FROM stock_moves m
       JOIN documents d ON d.id=m.doc_id AND d.kind=m.doc_type
       JOIN tolling_orders t ON t.id=d.batch_id
       JOIN items i ON i.id=m.item_id
       WHERE ${pw.join(' AND ')}
       GROUP BY d.batch_id`
    ).all(...pp);
    const splitUnits = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
    rows.forEach((r) => {
      progress.set(r.batchId, r);
      stageUnits.set(r.batchId, {
        issued: splitUnits(r.issuedUnits), produced: splitUnits(r.producedUnits),
        defect: splitUnits(r.defectUnits), sale: splitUnits(r.saleUnits), returned: splitUnits(r.returnedUnits)
      });
    });
  }

  const detail = batches.map((b) => {
    const p = progress.get(b.batchId) || {};
    const stages = stageUnits.get(b.batchId) || {};
    const issued = customerRawUnitsFit(stages.issued) ? int(p.issued) : null;
    const producedGood = customerRawUnitsFit(stages.produced) ? int(p.producedGood) : null;
    const producedDefect = customerRawUnitsFit(stages.defect) ? int(p.producedDefect) : null;
    const returned = customerRawUnitsFit(stages.returned) ? int(p.returned) : null;
    const delivered = customerRawUnitsFit(stages.sale) && returned !== null
      && customerRawUnitsFit([...(stages.sale || []), ...(stages.returned || [])])
      ? int(p.delivered) - returned : null;
    const received = !to || b.docDate <= to ? int(b.received) : 0;
    const dims = customerRawDims(b.rawUnit, stages);
    const rawInWarehouse = dims.rawBalanceOk && issued !== null ? received - issued : null;
    const finishedInWarehouse = dims.finishedBalanceOk && producedGood !== null && delivered !== null
      ? producedGood - delivered : null;
    const inWarehouse = dims.compatible && rawInWarehouse !== null && finishedInWarehouse !== null
      ? rawInWarehouse + finishedInWarehouse : null;
    const inProduction = dims.productionBalanceOk && issued !== null && producedGood !== null
      ? issued - producedGood : null;
    const unitLabel = dims.unitLabel;
    const status = !dims.compatible ? 'unit-mismatch'
      : delivered > 0 && delivered >= producedGood && inProduction <= 0
        ? 'delivered'
        : (producedGood > 0 ? 'ready' : (issued > 0 ? 'in-production' : 'received'));
    return {
      batchId: b.batchId, batchNo: b.batchNo, docId: b.docId || null,
      docFirst: true, docKind: 'tolling_in', docDate: b.docDate,
      partyId: b.partyId, partyName: b.partyName || '—',
      itemId: b.itemId, itemCode: b.itemCode, itemName: b.itemName,
      rawUnit: b.rawUnit || 'حبة', finishedUnit: dims.finishedUnit,
      unitLabel, unitKey: dims.unitKey, unitCompatible: dims.compatible,
      warehouseName: b.warehouseName || '—', category: b.category || '',
      received, issued, producedGood, producedDefect, delivered, returned,
      rawInWarehouse, finishedInWarehouse, inWarehouse, inProduction,
      bagsIn: int(b.bagsIn), note: b.note || '', status
    };
  });

  const unitMap = new Map();
  detail.forEach((r) => {
    if (!r.unitCompatible) return;
    if (!unitMap.has(r.unitKey)) {
      unitMap.set(r.unitKey, {
        unit: r.unitKey === 'ampoule-box-1:1' ? 'امبول / علبة (1:1)' : r.unitLabel,
        batches: 0, received: 0, issued: 0, producedGood: 0,
        producedDefect: 0, delivered: 0, returned: 0, rawInWarehouse: 0,
        finishedInWarehouse: 0, inWarehouse: 0, inProduction: 0
      });
    }
    const u = unitMap.get(r.unitKey);
    u.batches += 1;
    ['received', 'issued', 'producedGood', 'producedDefect', 'delivered', 'returned',
      'rawInWarehouse', 'finishedInWarehouse', 'inWarehouse', 'inProduction'].forEach((k) => { u[k] += r[k]; });
  });
  const byUnit = [...unitMap.values()];
  const incompatibleBatches = detail.filter((r) => !r.unitCompatible).length;
  const totals = { rows: detail.length, documents: detail.length, batches: detail.length, incompatibleBatches, byUnit };
  /* A bare grand total is safe only when every row uses compatible units.
     Incompatible batches stay visible row by row, but never enter a sum. */
  if (byUnit.length === 1 && !incompatibleBatches) Object.assign(totals, byUnit[0]);

  const columns = [
    { key: 'docDate', label: 'تاريخ الاستلام' },
    { key: 'itemName', label: 'الصنف', pic: true },
    { key: 'batchNo', label: 'دفعة العميل' },
    { key: 'partyName', label: 'العميل' },
    { key: 'unitLabel', label: 'الوحدة' },
    { key: 'received', label: 'خام مستلم', num: true },
    { key: 'issued', label: 'صرف للإنتاج', num: true },
    { key: 'producedGood', label: 'تام مستلم', num: true },
    { key: 'delivered', label: 'مسلّم للعميل', num: true },
    { key: 'inWarehouse', label: 'باقٍ بالمخازن', num: true, signed: true },
    { key: 'inProduction', label: 'ما زال بالإنتاج', num: true, signed: true },
    { key: 'rawInWarehouse', label: 'منها خام', num: true },
    { key: 'finishedInWarehouse', label: 'منها تام', num: true },
    { key: 'producedDefect', label: 'تالف مسجّل', num: true },
    { key: 'returned', label: 'مرتجع للعميل', num: true },
    { key: 'warehouseName', label: 'مخزن الاستلام' },
    { key: 'note', label: 'ملاحظة' }
  ];

  return {
    report: 'customer_raw', kind: 'customer_raw', mode: 'detail',
    title: 'متابعة خام العميل', columns, rows: detail, totals
  };
}

function customerRawArchive(filters = {}) {
  return customerRawReport(filters || {});
}

function runReport(filters = {}) {
  const key = filters.report || 'movements';
  switch (key) {
    case 'stock_status': return stockStatusReport(filters);
    case 'item_ledger': return itemLedgerReport(filters);
    case 'warehouse_flow': return warehouseFlowReport(filters);
    case 'movement_summary': return movementSummaryReport(filters);
    case 'shortage': return shortageReport(filters);
    case 'damage': return damageReport(filters);
    case 'party_balance': return partyBalanceReport(filters);
    case 'production_gap': return productionGapReport(filters);
    case 'today_sales': return todaySalesReport(filters);
    case 'production_receipts': return productionReceiptsReport(filters);
    case 'customer_account': return partyAccountReport(filters, 'customer');
    case 'supplier_account': return partyAccountReport(filters, 'supplier');
    case 'documents_report': return documentsReport(filters);
    case 'movements':
    default: {
      const q = reportQuery(filters);
      return {
        report: 'movements',
        title: 'حركة المخزون',
        columns: [
          { key: 'moveDate', label: 'التاريخ' },
          { key: 'docNo', label: 'رقم المستند' },
          { key: 'docTypeAr', label: 'نوع المستند' },
          { key: 'partyName', label: 'العميل / المورد' },
          { key: 'itemCode', label: 'كود الصنف' },
          { key: 'itemName', label: 'اسم الصنف' },
          { key: 'warehouseName', label: 'المخزن' },
          { key: 'bucketAr', label: 'الحالة' },
          { key: 'inQty', label: 'وارد', num: true },
          { key: 'outQty', label: 'صادر', num: true },
          { key: 'delta', label: 'صافي الحركة', num: true, signed: true },
          { key: 'movingBalance', label: 'الرصيد المتحرك', num: true },
          { key: 'mainBalance', label: 'الرصيد الحالي', num: true },
          { key: 'invoiceValue', label: 'قيمة الفاتورة', money: true },
          { key: 'note', label: 'ملاحظة' }
        ],
        rows: q.rows,
        totals: q.totals
      };
    }
  }
}

module.exports = {
  init,
  close,
  backupTo,
  dataDir,
  dbFile,
  BUCKETS,
  AR_BUCKET,
  listWarehouses,
  getWarehouse,
  getMainWarehouse,
  addWarehouse,
  updateWarehouse,
  deleteWarehouse,
  warehouseImpact,
  listItems,
  getItem,
  itemStock,
  openingBalances,
  addItem,
  updateItem,
  deleteItem,
  deleteItemImpact,
  PARTY_TYPES,
  listParties,
  getParty,
  addParty,
  updateParty,
  deleteParty,
  partyImpact,
  listRecentMoves,
  DOC_KINDS,
  DOC_LABELS_ALL,
  nextDocNo,
  saveDocument,
  getDocument,
  listDocuments,
  listProdReceipts,
  listProdIssues,
  documentKindCounts,
  documentImpact,
  deleteDocument,
  gatePass,
  availablePieces,
  availableInLocation,
  availableByLocation,
  getSetting,
  printTemplatesList,
  printTemplateSave,
  readyTemplatesList,
  readyTemplateSave,
  readyTemplateDelete,
  readyTemplateDuplicate,
  fiscalYearsList,
  fiscalYearForReports,
  fiscalYearSave,
  fiscalYearActivate,
  fiscalYearOpeningBalances,
  fiscalOpeningAt,
  fiscalYearRollover,
  fiscalRolloverInfo,
  fiscalStocktakeData,
  fiscalStocktakeSave,
  fiscalStocktakeClear,
  fiscalYearBalancesExport,
  fiscalViewYear,
  setFiscalViewYear,
  fiscalYearDeleteImpact,
  fiscalYearEditImpact,
  fiscalYearDelete,
  listSettings,
  migrateLegacyProduction,
  fixConvertedDocumentNumbers,
  migrateBatchesToDocuments,
  setSetting,
  prodRouting,
  setProdRouting,
  listIssues,
  saveIssue,
  issueImpact,
  deleteIssue,
  listOpenIssues,
  listReceipts,
  getReceipt,
  saveReceipt,
  receiptImpact,
  deleteReceipt,
  listTolling,
  getTolling,
  getTollingBatch,
  tollingProgress,
  saveTolling,
  tollingImpact,
  deleteTolling,
  listScrap,
  deleteScrap,
  listArchive,
  getArchive,
  saveArchive,
  deleteArchive,
  distinctValues,
  reportQuery,
  reportFacets,
  dailyReport,
  totalStockReport,
  docReport,
  categoryReport,
  partyStatementReport,
  itemReport,
  stockFlowReport,
  customerRawReport,
  customerRawArchive,
  stockTotals,
  reportStockTotals,
  stockTotalsReport,
  DOC_REPORT_KINDS,
  REPORTS,
  runReport,
  smartReferences: (f) => require('./smart-reports').smartReferences(f || {}),
  smartProfilesList: () => require('./smart-reports').listSmartProfiles(),
  smartProfileSave: (p) => require('./smart-reports').saveSmartProfile(p || {}),
  smartPricesList: (id) => require('./smart-reports').listSmartPrices(id),
  smartPriceSave: (p) => require('./smart-reports').saveSmartPrice(p || {}),
  smartTargetsList: (id) => require('./smart-reports').listSmartTargets(id),
  smartTargetSave: (p) => require('./smart-reports').saveSmartTarget(p || {}),
  smartReportRun: (f) => require('./smart-reports').runSmartReport(f || {}),
  productionGapReport,
  ALL_SCREENS,
  ALL_PERMS,
  listUsers,
  getUser,
  getUserByUsername,
  addUser,
  updateUser,
  deleteUser,
  touchLogin,
  userCount,
  moveDetail,
  deleteMove,
  summary
};
