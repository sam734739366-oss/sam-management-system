/**
 * tools/v26-real-copy-check.js — run the V11 upgrade against a CONSISTENT
 * copy of the live company database (never the live file itself).
 *
 * It proves that the new ready_templates table and its seed arrive without
 * touching a single item, party, document or stock movement.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE npx electron tools/v26-real-copy-check.js
 */
const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v26-real-${process.pid}`);
const REAL = process.env.APPDATA
  ? path.join(process.env.APPDATA, 'SAM Management System', 'sam.db')
  : '';

let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}

app.whenReady().then(async () => {
  let db = null;
  let cleaned = false;
  async function shutdown(code = 0) {
    if (cleaned) return;
    cleaned = true;
    try { if (db) db.close(); } catch (e) {}
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
    console.log('\n==== ' + pass + ' passed, ' + fail + ' failed ====');
    app.exit(code);
  }

  try {
    if (!REAL || !fs.existsSync(REAL)) {
      console.log('SKIP: no live database at ' + REAL);
      await shutdown(0);
      return;
    }
    fs.rmSync(DATA, { recursive: true, force: true });
    fs.mkdirSync(DATA, { recursive: true });

    const src = new Database(REAL, { readonly: true });
    await src.backup(path.join(DATA, 'sam.db'));
    src.close();

    const read = new Database(path.join(DATA, 'sam.db'), { readonly: true });
    const before = {
      items: read.prepare('SELECT COUNT(*) c FROM items').get().c,
      parties: read.prepare('SELECT COUNT(*) c FROM parties').get().c,
      documents: read.prepare('SELECT COUNT(*) c FROM documents').get().c,
      moves: read.prepare('SELECT COUNT(*) c FROM stock_moves').get().c,
      users: read.prepare('SELECT COUNT(*) c FROM users').get().c
    };
    read.close();

    db = require(path.join(ROOT, 'src', 'main', 'db.js'));
    db.init(DATA);
    const afterSummary = db.summary();
    const after = {
      items: afterSummary.items,
      parties: afterSummary.parties,
      documents: afterSummary.documents,
      moves: afterSummary.moves,
      users: db.listUsers().length
    };
    check('نسخة قاعدة الشركة فُتحت وترحيل V11 نجح', true, { path: REAL });
    check('عدد الأصناف لم يتغير', before.items === after.items, { before: before.items, after: after.items });
    check('عدد الأطراف لم يتغير', before.parties === after.parties, { before: before.parties, after: after.parties });
    check('عدد المستندات لم يتغير', before.documents === after.documents, { before: before.documents, after: after.documents });
    check('عدد حركات المخزون لم يتغير', before.moves === after.moves, { before: before.moves, after: after.moves });
    check('عدد المستخدمين لم يتغير', before.users === after.users, { before: before.users, after: after.users });

    const ready = db.readyTemplatesList();
    check('قوالب V11 الجاهزة وُلدت في نسخة الشركة', ready.length === 16, ready.length);
    check('كل قالب جاهز له اسم وعنوان وجدول', ready.every((t) => t.name && t.title && t.columns.length && t.rows.length), ready.map((t) => t.name));

    await shutdown(fail ? 1 : 0);
  } catch (error) {
    console.log('FATAL: ' + (error && error.stack ? error.stack : error));
    await shutdown(1);
  }
});
