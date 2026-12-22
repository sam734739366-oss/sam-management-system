/**
 * tools/v26-ready-templates-check.js — V11 ready document templates,
 * the central error card, the per-document sounds and the V11 stylesheet.
 *
 * It runs the real renderer on a temporary database and checks that the
 * seeded templates cover every document, that editing/duplicating a
 * template never touches documents or stock, and that the UI pieces are
 * actually wired.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE npx electron tools/v26-ready-templates-check.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v26-ready-${process.pid}`);
const OUT = path.join(ROOT, '.tmp', 'shots26');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.env.SAM_DATA_DIR = DATA;

let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}

app.whenReady().then(async () => {
  let win, db;
  let cleaned = false;
  const errors = [];
  async function shutdown(code = 0) {
    if (cleaned) return;
    cleaned = true;
    try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) {}
    try { if (db) db.close(); } catch (e) {}
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
    console.log('\n==== ' + pass + ' passed, ' + fail + ' failed ====');
    app.exit(code);
  }

  try {
    fs.rmSync(DATA, { recursive: true, force: true });
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(DATA, { recursive: true });
    db = require(path.join(ROOT, 'src', 'main', 'db.js'));
    const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
    db.init(DATA);
    session.ensureSeed();
    require(path.join(ROOT, 'src', 'main', 'ipc-db'))();
    require(path.join(ROOT, 'src', 'main', 'ipc-auth'))(() => win);
    require(path.join(ROOT, 'src', 'main', 'ipc.js'))(() => win);

    /* ---------- the seeded templates ---------- */
    const templates = db.readyTemplatesList();
    check('قوالب المستندات الجاهزة وُلدت تلقائياً', templates.length === 16, templates.length);
    const expectedKinds = ['purchase', 'sale', 'sale_return', 'purchase_return', 'transfer',
      'prod_receipt', 'prod_issue', 'tolling_in', 'gate_in', 'gate_out', 'adjustment',
      'exit_permit', 'tolling_permit', 'production_report', 'waste_report', 'customer_raw'];
    const kinds = templates.map((t) => t.kind);
    const missingKinds = expectedKinds.filter((k) => !kinds.includes(k));
    check('كل أنواع المستندات لها قالب (بما فيها تصاريح البوابة والتقارير)', missingKinds.length === 0, missingKinds);
    const malformed = templates.filter((t) =>
      !t.name || !t.title || !t.head.length || !t.columns.length ||
      t.rows.some((row) => row.length !== t.columns.length));
    check('لكل قالب ترويسة وأعمدة وأسطر متساوية الخانات', malformed.length === 0, malformed.map((t) => t.name));
    check('العنوان التجريبي للقالب الأول موجود', templates[0].title.length > 0, templates[0].title);

    /* ---------- editing / duplication / deletion is isolated ---------- */
    const before = db.summary();
    const first = templates[0];
    db.readyTemplateSave({
      id: first.id,
      kind: first.kind,
      name: first.name,
      title: 'عنوان تجريبي — V11',
      subtitle: first.subtitle,
      landscape: first.landscape,
      head: first.head,
      columns: first.columns,
      rows: first.rows,
      totals: first.totals,
      notes: first.notes,
      signatures: first.signatures
    });
    const edited = db.readyTemplatesList().find((t) => t.id === first.id);
    check('حفظ القالب يعدّل كل الخانات فعلياً', edited.title === 'عنوان تجريبي — V11', edited.title);

    const dupId = db.readyTemplateDuplicate(first.id);
    const afterDup = db.readyTemplatesList();
    check('نسخ القالب ينشئ نسخة مستقلة', afterDup.length === 17 && afterDup.some((t) => t.id === dupId), afterDup.length);
    db.readyTemplateDelete(dupId);
    check('حذف القالب يعيد العدد إلى ما كان', db.readyTemplatesList().length === 16);

    const after = db.summary();
    check('القالب لا ينشئ مستنداً', before.documents === after.documents, { before: before.documents, after: after.documents });
    check('القالب لا يحرّك المخزون', before.moves === after.moves, { before: before.moves, after: after.moves });

    /* ---------- the real UI ---------- */
    win = new BrowserWindow({
      width: 1440, height: 900, show: false, frame: false, backgroundColor: '#f4f7fb',
      webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
    });
    win.webContents.on('console-message', (...args) => {
      const d = typeof args[0] === 'object' && args[0] ? args[0] : { level: args[1], message: args[2] };
      const level = typeof d.level === 'string' ? ({ error: 3, warning: 2 })[d.level] ?? 0 : d.level;
      if (level >= 2) errors.push(String(d.message || ''));
    });
    const js = (code) => win.webContents.executeJavaScript(code, true);
    await win.loadFile(path.join(RENDERER, 'login.html'));
    await sleep(700);
    await js(`sam.auth.login('admin','admin123')`);
    await sleep(1800);
    win.show();
    win.focus();
    await sleep(200);

    await js(`document.querySelector('.nav-item[data-view="templates"]').click()`);
    await sleep(900);

    const view = await js(`({
      active: document.querySelector('#v-templates').classList.contains('active'),
      cards: document.querySelectorAll('#readyTplList .ready-card').length,
      count: document.getElementById('readyTplCount').textContent.trim(),
      filters: document.querySelectorAll('#readyTplFilters .ready-chip').length,
      css: Array.from(document.styleSheets).some((s) => String(s.href || '').includes('v11.css')),
      cssV12: Array.from(document.styleSheets).some((s) => String(s.href || '').includes('v12.css')),
      emerge: getComputedStyle(document.getElementById('v-templates')).animationName,
      stagger: Array.from(document.getElementById('v-templates').children).every((c) => c.style.getPropertyValue('--i') !== '')
    })`);
    check('شاشة قوالب الطباعة تُفتح', view.active === true);
    check('كل القوالب تظهر كبطاقات', view.cards === 16, view.cards);
    check('عدّاد القوالب يقرأ العدد نفسه', view.count === '16', view.count);
    check('مرشّحات أنواع المستندات موجودة', view.filters >= 10, view.filters);
    check('ملف مظهر V11 محمّل', view.css === true);
    check('ملف مظهر V12 «الجوهرة الحيّة» محمّل', view.cssV12 === true);
    check('الشاشة تنبثق بحركة V12', String(view.emerge).includes('pageEmergeV12'), view.emerge);
    check('كتل الشاشة تظهر بتتابع', view.stagger === true);

    await js(`document.querySelector('[data-ready-print]').click()`);
    await sleep(650);
    const pv = await js(`({
      open: !!document.querySelector('.pv'),
      title: (document.querySelector('.pv .doc-title h1') || {}).textContent || '',
      rows: document.querySelectorAll('.pv .tpl-sheet-table tbody tr').length,
      meta: document.querySelectorAll('.pv .doc-meta .m-item').length,
      sigs: document.querySelectorAll('.pv .sig-band .sig').length,
      onlyNote: !!document.querySelector('.pv .tpl-only-note')
    })`);
    check('معاينة القالب الجاهز تُفتح كورقة حقيقية', pv.open === true && pv.rows === 8, pv);
    check('الورقة تحمل حقول الترويسة والتذييل', pv.meta >= 6 && pv.sigs >= 2, pv);
    check('الورقة تعلن أنها قالب فقط بلا أثر', pv.onlyNote === true);
    await js(`[...document.querySelectorAll('.pv-bar .btn')].find((b) => b.textContent.includes('إغلاق')).click()`);
    await sleep(300);

    await js(`document.querySelector('[data-ready-edit]').click()`);
    await sleep(500);
    const editor = await js(`({
      open: !!document.querySelector('.tpl-editor'),
      headFields: document.querySelectorAll('.tpl-editor .tpl-head-row').length,
      cells: document.querySelectorAll('.tpl-editor .tpl-cell').length,
      hasPreview: !!document.querySelector('.tpl-editor [data-preview]'),
      hasSave: !!document.querySelector('.tpl-editor [data-save]')
    })`);
    check('محرّر القالب يفتح بكل الخانات', editor.open && editor.headFields >= 3 && editor.cells >= 24, editor);
    check('محرّر القالب فيه معاينة وحفظ', editor.hasPreview && editor.hasSave);

    /* save through the real editor button, then read the row back */
    await js(`(() => {
      const box = document.querySelector('.tpl-editor');
      box.querySelector('[data-f=title]').value = 'عنوان من الواجهة V11';
      box.querySelector('[data-save]').click();
      return true;
    })()`);
    await sleep(900);
    const uiSaved = await js(`(async () => {
      const list = await SamDB.call('readyTemplatesList');
      const row = list.find((t) => t.kind === 'purchase');
      return { title: row ? row.title : '', editorClosed: !document.querySelector('.tpl-editor') };
    })()`);
    check('الحفظ من محرّر الواجهة يكتب في القاعدة', uiSaved.title === 'عنوان من الواجهة V11', uiSaved);
    check('المحرّر يُغلق بعد الحفظ', uiSaved.editorClosed === true);

    /* ---------- the central error card ---------- */
    await js(`SamUI.toast('رقم الفاتورة مطلوب — اكتب الرقم ثم أعد المحاولة', 'bad')`);
    await sleep(250);
    const err = await js(`(() => {
      const card = document.querySelector('#errPop .err-card');
      const rect = card ? card.getBoundingClientRect() : null;
      return {
        open: !!document.querySelector('#errPop'),
        text: (document.querySelector('#errPop .err-body') || {}).textContent || '',
        title: (document.querySelector('#errPop h3') || {}).textContent || '',
        centered: rect ? Math.abs((rect.left + rect.width / 2) - innerWidth / 2) < 3 &&
          Math.abs((rect.top + rect.height / 2) - innerHeight / 2) < 3 : false,
        sound: !!window.SamSound
      };
    })()`);
    check('الخطأ يظهر كبطاقة في وسط البرنامج', err.open === true && err.centered === true, err);
    check('البطاقة تشرح سبب الخطأ نفسه', err.text.includes('رقم الفاتورة مطلوب'), err.text);
    check('البطاقة تعرض عنواناً واضحاً', err.title.includes('تعذّر'), err.title);
    const errShot = await win.webContents.capturePage();
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'v11-error-card.png'), errShot.toPNG());
    console.log('shot -> v11-error-card.png');
    await js(`document.querySelector('#errPop .err-ok').click()`);
    await sleep(200);
    const errClosed = await js(`!document.querySelector('#errPop')`);
    check('البطاقة تُغلق بزر «فهمت»', errClosed === true);

    /* ---------- the sound system ---------- */
    const sound = await js(`(() => {
      try {
        SamSound.click(); SamSound.page('templates'); SamSound.open('purchase'); SamSound.open('gate_out'); SamSound.open('transfer');
        SamSound.ok(); SamSound.error();
        return { on: SamSound.on, volume: SamSound.volume, hasOpen: typeof SamSound.open === 'function', hasPage: typeof SamSound.page === 'function' };
      } catch (e) { return { error: e.message }; }
    })()`);
    check('أصوات النقر والمستندات تعمل بلا استثناء', !sound.error && sound.hasOpen, sound);
    check('لكل شاشة نغمة وصول', sound.hasPage === true, sound);
    check('مستوى الصوت ومفتاح الكتم متاحان', typeof sound.volume === 'number' && typeof sound.on === 'boolean', sound);
    check('مستوى الصوت الافتراضي في أقصى ارتفاع (100%)', Math.abs(sound.volume - 1) < 0.001, sound.volume);

    const shot = await win.webContents.capturePage();
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'v11-templates.png'), shot.toPNG());
    console.log('shot -> v11-templates.png');

    check('لا أخطاء في وحدة التحكم', errors.length === 0, errors);
    await shutdown(fail ? 1 : 0);
  } catch (error) {
    console.log('FATAL: ' + (error && error.stack ? error.stack : error));
    await shutdown(1);
  }
});
