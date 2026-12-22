/**
 * tools/v31-warehouse-sound-shine-check.js — V31:
 *   1. the warehouse rule in EVERY document: ONE active warehouse is the
 *      default everywhere; TWO or more → boxes start empty and the choice
 *      is mandatory (save refuses, the missing box glows red);
 *   2. the long document title with a light beam that sweeps its letters
 *      non-stop (editor, view window, production forms);
 *   3. the richer, louder click / sounds and the volume slider in Settings.
 *
 * Run: .\node_modules\.bin\electron.cmd tools/v31-warehouse-sound-shine-check.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v31-check-${process.pid}`);
const RENDERER = path.join(ROOT, 'src', 'renderer');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.env.SAM_DATA_DIR = DATA;

let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}
process.on('unhandledRejection', (error) => {
  console.log('UNHANDLED: ' + (error && error.stack ? error.stack : error));
  console.log('\n==== ' + pass + ' passed, ' + (fail + 1) + ' failed ====');
  app.exit(1);
});

const PER_LINE = ['prod_receipt', 'prod_issue', 'gate_in', 'gate_out', 'adjustment'];
const KINDS = ['purchase', 'sale', 'sale_return', 'purchase_return', 'transfer', 'prod_receipt', 'prod_issue', 'tolling_in', 'gate_in', 'gate_out', 'adjustment'];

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
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    fs.mkdirSync(DATA, { recursive: true });
    db = require(path.join(ROOT, 'src', 'main', 'db.js'));
    const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
    db.init(DATA);
    session.ensureSeed();

    /* exactly ONE active warehouse to begin with: our own W1 */
    db.listWarehouses().forEach((w) => {
      if (w.is_active) db.updateWarehouse(w.id, { ...w, is_active: false });
    });
    const W1 = db.addWarehouse({ code: 'W-A', name: 'مخزن المصنع', location: '' }).id;
    const W2 = db.addWarehouse({ code: 'W-B', name: 'مخزن الصابون', location: '', is_active: false }).id;
    const stock = [{ warehouseId: W1, good: 1000000 }, { warehouseId: W2, good: 1000000 }];
    const mk = (code, name, base, extra) => db.addItem({ code, name, base_unit: base, category: 'تام', ...extra }, stock);
    mk('T-BAG', 'علبة الحلوة 650 مل', 'علبة', { pieces_per_bag: 150 });
    mk('T-CRT', 'غطاء الواحة 5500', 'غطاء', { pieces_per_carton: 5500 });
    mk('T-RAW', 'خامة بلاستيك اختبار', 'كيلو', { pieces_per_carton: 10 });
    const bagId = db.listItems('T-BAG')[0].id;
    const rawId = db.listItems('T-RAW')[0].id;
    const customer = db.addParty({ name: 'عميل اختبار V31', phone: '0500', type: 'customer' });

    /* backend guards: no document may be saved without its warehouse */
    let dbSaleErr = '', dbIssueErr = '';
    try {
      db.saveDocument({ kind: 'sale', external_no: 'NO-WH', doc_date: '2026-02-01', party_id: customer.id, warehouse_id: null,
        lines: [{ item_id: bagId, warehouse_id: null, bucket: 'good', pieces: 5 }] });
    } catch (e) { dbSaleErr = e.message; }
    try {
      db.saveIssue({ item_id: rawId, warehouse_id: null, pieces: 5, cartons: 0 });
    } catch (e) { dbIssueErr = e.message; }
    check('الخادم يرفض مستند مبيعات بلا مخزن', /المخزن/.test(dbSaleErr), dbSaleErr);
    check('الخادم يرفض صرف خام بلا مخزن', /المخزن/.test(dbIssueErr), dbIssueErr);

    require(path.join(ROOT, 'src', 'main', 'ipc-db'))();
    require(path.join(ROOT, 'src', 'main', 'ipc-auth'))(() => win);
    require(path.join(ROOT, 'src', 'main', 'ipc'))(() => win);
    win = new BrowserWindow({ width: 1440, height: 900, show: false,
      webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false } });
    win.webContents.on('console-message', (...args) => {
      const d = typeof args[0] === 'object' && args[0] ? args[0] : { level: args[1], message: args[2] };
      const level = typeof d.level === 'string' ? ({ error: 3, warning: 2 })[d.level] ?? 0 : d.level;
      if (level >= 3) errors.push(String(d.message || ''));
    });
    const js = (code) => win.webContents.executeJavaScript(code, true);
    await win.loadFile(path.join(RENDERER, 'login.html'));
    await sleep(800);
    await js(`sam.auth.login('admin','admin123')`);
    await sleep(1900);

    /* ---------------- 1. the sounds (before any navigation sound) ---------------- */
    const snd = await js(`(async () => {
      const AC = window.AudioContext || window.webkitAudioContext;
      const proto = AC.prototype;
      const gainParams = new WeakSet();
      const peaks = [];
      const origRamp = AudioParam.prototype.exponentialRampToValueAtTime;
      AudioParam.prototype.exponentialRampToValueAtTime = function (v, t) {
        if (gainParams.has(this)) peaks.push(v);
        return origRamp.call(this, v, t);
      };
      let comps = 0, gains = 0;
      const origComp = proto.createDynamicsCompressor;
      proto.createDynamicsCompressor = function () { comps++; return origComp.call(this); };
      const origGain = proto.createGain;
      proto.createGain = function () { const g = origGain.call(this); gains++; gainParams.add(g.gain); return g; };
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const out = {};
      try {
        localStorage.removeItem('sam.ui.sound.level');
        out.defaultVol = SamSound.volume;
        SamSound.volume = 1; peaks.length = 0; SamSound.click(); await wait(40);
        out.fullPeak = Math.max(0, ...peaks); out.fullLayers = peaks.length;
        out.comps = comps; out.gains = gains;
        peaks.length = 0; SamSound.volume = 0.25; SamSound.click(); await wait(40);
        out.lowPeak = Math.max(0, ...peaks);
        peaks.length = 0; SamSound.volume = 0; SamSound.click(); await wait(40);
        out.zeroPeak = Math.max(0, ...peaks);
        peaks.length = 0; SamSound.volume = 1; SamSound.open('sale'); await wait(40);
        out.openPeak = Math.max(0, ...peaks);
        peaks.length = 0; SamSound.ok(); await wait(40);
        out.okPeak = Math.max(0, ...peaks);
        peaks.length = 0; SamSound.page('settings'); await wait(40);
        out.pagePeak = Math.max(0, ...peaks);
        return out;
      } finally {
        AudioParam.prototype.exponentialRampToValueAtTime = origRamp;
        proto.createDynamicsCompressor = origComp;
        proto.createGain = origGain;
      }
    })()`);
    check('الأصوات: المستوى الافتراضي هو أقصى ارتفاع', snd && snd.defaultVol === 1, snd && { defaultVol: snd.defaultVol });
    check('الأصوات: النقرة الجديدة أعلى بكثير من القديمة (0.03)', snd && snd.fullPeak >= 0.35 && snd.fullLayers >= 8, snd && { peak: snd.fullPeak, layers: snd.fullLayers });
    check('الأصوات: تمر عبر ضاغط/محدد الصوت (بلا تشويش)', snd && snd.comps >= 1 && snd.gains >= 8, snd && { comps: snd.comps, gains: snd.gains });
    check('الأصوات: خفض الشريط إلى 25% يخفض النقرة فعلياً إلى الربع', snd && Math.abs(snd.lowPeak / snd.fullPeak - 0.25) < 0.03, snd && { full: snd.fullPeak, low: snd.lowPeak });
    check('الأصوات: الشريط عند 0% يكتم الصوت تماماً', snd && snd.zeroPeak <= 0.001, snd && { zero: snd.zeroPeak });
    check('الأصوات: صوت فتح المستند والنجاح والتنقل مرتفعة', snd && snd.openPeak >= 0.2 && snd.okPeak >= 0.2 && snd.pagePeak >= 0.08, snd && { open: snd.openPeak, ok: snd.okPeak, page: snd.pagePeak });

    await js(`window.__v31 = {
      pick(comboEl, text) {
        const input = comboEl.querySelector('.combo-input');
        document.querySelectorAll('.combo-pop').forEach((p) => { p.style.display = 'none'; });
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const pop = [...document.querySelectorAll('.combo-pop')].find((p) => p.style.display !== 'none');
        const opt = pop && pop.querySelector('.combo-opt');
        if (!opt) return 'no option';
        opt.click();
        return 'ok';
      },
      esc() { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1; },
      nav(view) { document.querySelector('.nav-item[data-view=' + view + ']').click(); return 1; },
      editorInfo() {
        const m = document.querySelector('.modal.editor');
        if (!m) return null;
        const q = (s) => m.querySelector(s);
        const row = q('.lines-tbl tbody tr');
        const cell = q('.wh-default');
        return {
          whDefault: q('.wh-default .combo-value') ? q('.wh-default .combo-value').value : null,
          whDefaultHidden: cell ? getComputedStyle(cell).display === 'none' : null,
          whHint: (q('.wh-default .hint-txt') || {}).textContent || '',
          destHint: (q('.dest-cell .hint-txt') || {}).textContent || '',
          whLine: row && row.querySelector('.wh-c .combo-value') ? row.querySelector('.wh-c .combo-value').value : null,
          destLine: row && row.querySelector('.dest-col .combo-value') ? row.querySelector('.dest-col .combo-value').value : null,
          rows: m.querySelectorAll('.lines-tbl tbody tr').length
        };
      },
      shine(sel) {
        const el = document.querySelector(sel);
        if (!el) return null;
        const cs = getComputedStyle(el);
        const anims = el.getAnimations().map((a) => ({ state: a.playState, iter: a.effect && a.effect.getTiming ? String(a.effect.getTiming().iterations) : '',
          frames: a.effect && a.effect.getKeyframes ? a.effect.getKeyframes().map((k) => k.backgroundPosition || k.backgroundPositionX || '') : [] }));
        return { text: el.textContent, anim: cs.animationName, dur: cs.animationDuration, iter: cs.animationIterationCount,
          clip: cs.webkitBackgroundClip || cs.backgroundClip, fill: cs.webkitTextFillColor, pos: cs.backgroundPositionX, anims,
          timeline: document.timeline.currentTime, animTime: el.getAnimations()[0] ? el.getAnimations()[0].currentTime : null };
      },
      seek(sel, ms) {
        const el = document.querySelector(sel);
        const a = el && el.getAnimations()[0];
        if (!a) return null;
        a.currentTime = ms;
        const cs = getComputedStyle(el);
        return { pos: cs.backgroundPositionX, full: cs.backgroundPosition, state: a.playState, at: a.currentTime };
      },
      formInfo() {
        const m = document.querySelector('.overlay .modal');
        if (!m) return null;
        const vals = [...m.querySelectorAll('.combo-value')].map((i) => i.value);
        const hints = [...m.querySelectorAll('.hint-txt')].map((i) => i.textContent);
        const sh = m.querySelector('h3 .doc-shine');
        return { vals, hints, shineText: sh ? sh.textContent : '', shineAnim: sh ? getComputedStyle(sh).animationName : '' };
      }
    }; true;`);

    /* ---------------- 2. ONE active warehouse → default everywhere ---------------- */
    await js(`__v31.nav('transactions')`);
    await sleep(1300);
    for (const kind of KINDS) {
      await js(`SamDocs.openEditor(null, ${JSON.stringify(kind)}); null`);
      await sleep(560);
      const info = await js(`__v31.editorInfo()`);
      const perLine = PER_LINE.includes(kind);
      const isTransfer = kind === 'transfer';
      check(`مخزن نشط واحد · ${kind}: المخزن مملوء تلقائياً في الافتراضي والسطر`,
        info && info.rows === 1 && info.whDefault === String(W1) && info.whLine === String(W1) && (perLine ? info.whDefaultHidden === true : info.whDefaultHidden === false),
        info);
      check(`مخزن نشط واحد · ${kind}: التنبيه يشرح القاعدة`,
        info && /مُختار تلقائياً/.test(info.whHint) && (!isTransfer || /مخزنين/.test(info.destHint)),
        info && { whHint: info.whHint, destHint: info.destHint });
      if (isTransfer) {
        check('مخزن نشط واحد · النقل: الوجهة لا تُملأ بنفس المخزن ويظهر تنبيه', info && info.destLine === '' && /مخزنين/.test(info.destHint), info && { destLine: info.destLine, destHint: info.destHint });
      }
      if (kind === 'sale') {
        const sh = await js(`__v31.shine('.modal.editor .ed-title .ed-name-shine')`);
        const s0 = await js(`__v31.seek('.modal.editor .ed-title .ed-name-shine', 0)`);
        const s1 = await js(`__v31.seek('.modal.editor .ed-title .ed-name-shine', 600)`);
        const s2 = await js(`__v31.seek('.modal.editor .ed-title .ed-name-shine', 1800)`);
        check('عنوان المستند طويل وواضح («إنشاء مستند مبيعات»)', sh && sh.text === 'إنشاء مستند مبيعات', sh && { text: sh.text });
        check('الضوء يلمع على العنوان بلا توقف (infinite + يعمل)', sh && sh.anim === 'docNameShine' && sh.iter === 'infinite' && sh.anims.some((a) => a.state === 'running') && sh.anims.some((a) => a.iter === 'Infinity'), sh && { anim: sh.anim, iter: sh.iter, anims: sh.anims });
        check('الضوء يتحرك فعلياً عبر الحروف مع الوقت (0% ← 25% ← 75% ← 100%)',
          s0 && s1 && s2 && /^0%/.test(s0.pos) && /^25%/.test(s1.pos) && /^75%/.test(s2.pos) && sh.anims[0].frames.join('|') === '0%|100%',
          { s0, s1, s2, frames: sh && sh.anims[0].frames });
        check('اللمعان يُرسم على شكل الحروف نفسها (background-clip: text)', sh && /text/.test(sh.clip || '') && /rgba\(0, 0, 0, 0\)|transparent/.test(sh.fill || ''), sh && { clip: sh.clip, fill: sh.fill });
      }
      await js(`__v31.esc()`);
      await sleep(220);
    }

    /* ---------------- 3. production forms · one active warehouse ---------------- */
    await js(`__v31.nav('production')`);
    await sleep(1400);
    await js(`SamProd.openIssueForm(null); null`);
    await sleep(500);
    const issue1 = await js(`__v31.formInfo()`);
    check('مخزن نشط واحد · صرف مواد خام: المخزن مملوء تلقائياً + عنوان طويل يلمع',
      issue1 && issue1.vals[1] === String(W1) && /مُختار تلقائياً/.test(issue1.hints.join(' ')) && issue1.shineText === 'إنشاء مستند صرف مواد خام للمنتج' && issue1.shineAnim === 'docNameShine', issue1);
    await js(`__v31.esc()`); await sleep(250);
    await js(`SamProd.openTollingForm(null); null`);
    await sleep(600);
    const tol1 = await js(`__v31.formInfo()`);
    check('مخزن نشط واحد · استلام خام عميل: مخزن الاستلام مملوء تلقائياً',
      tol1 && tol1.vals[2] === String(W1) && /مُختار تلقائياً/.test(tol1.hints.join(' ')) && tol1.shineAnim === 'docNameShine', tol1);
    await js(`__v31.esc()`); await sleep(250);

    /* ---------------- 4. the volume slider in Settings ---------------- */
    await js(`__v31.nav('settings')`);
    await sleep(700);
    const slider = await js(`(async () => {
      const el = document.getElementById('uiSoundVol');
      const val = document.getElementById('uiSoundVal');
      if (!el) return null;
      const w = el.getBoundingClientRect().width;
      const set = (v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); };
      set(80);
      const a = { vol: SamSound.volume, label: val ? val.textContent : '', stored: localStorage.getItem('sam.ui.sound.level') };
      set(15);
      const b = { vol: SamSound.volume, label: val ? val.textContent : '' };
      set(100);
      const c = { vol: SamSound.volume, label: val ? val.textContent : '' };
      const r = el.getBoundingClientRect();
      return { min: el.min, max: el.max, width: Math.round(w), inView: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
        a, b, c, hasToggle: !!document.getElementById('btnToggleUiSound') };
    })()`);
    check('الإعدادات: شريط مستوى الصوت ظاهر وواسع وبنسبة مئوية',
      slider && slider.min === '0' && slider.max === '100' && slider.width >= 150 && slider.inView && slider.hasToggle, slider && { width: slider.width, inView: slider.inView });
    check('الإعدادات: تحريك الشريط يخفض ويرفع مستوى الأصوات ويحدّث النسبة',
      slider && slider.a.vol === 0.8 && slider.a.label === '80%' && slider.b.vol === 0.15 && slider.b.label === '15%' && slider.c.vol === 1 && slider.c.label === '100%' && slider.a.stored === '0.8', slider && { a: slider.a, b: slider.b, c: slider.c });

    /* guide carries the three explanations */
    const guideSrc = fs.readFileSync(path.join(RENDERER, 'js', 'guide.js'), 'utf8');
    check('دليل الاستخدام يشرح القاعدة الجديدة والألوان والأصوات',
      guideSrc.includes('المخزن الافتراضي') && guideSrc.includes('شريط مستوى الصوت') && guideSrc.includes('اسم المستند ولمعان الضوء') && guideSrc.includes('key: \'defaults\''));

    /* ---------------- 5. TWO active warehouses → empty + mandatory ---------------- */
    db.updateWarehouse(W2, { ...db.listWarehouses().find((w) => w.id === W2), is_active: true });
    await js(`__v31.nav('dashboard')`);
    await sleep(450);
    await js(`__v31.nav('transactions')`);
    await sleep(1300);

    await js(`SamDocs.openEditor(null, 'sale'); null`);
    await sleep(620);
    const two = await js(`__v31.editorInfo()`);
    check('مخزنان نشطان · مبيعات: الخانات فارغة والاختيار إلزامي',
      two && two.whDefault === '' && two.whLine === '' && /إلزامي/.test(two.whHint), two);

    /* fill everything except the warehouse, then press save */
    await js(`(() => {
      const m = document.querySelector('.modal.editor');
      const ext = m.querySelector('.extno-cell input'); ext.value = 'V31-1'; ext.dispatchEvent(new Event('input', { bubbles: true }));
      __v31.pick(m.querySelector('.party-cell .combo'), 'عميل اختبار V31');
      const tr = m.querySelector('.lines-tbl tbody tr');
      __v31.pick(tr.querySelector('.item-c .combo'), 'T-BAG');
      return 1;
    })()`);
    await sleep(420);
    await js(`(() => {
      const tr = document.querySelector('.modal.editor .lines-tbl tbody tr');
      const qty = tr.querySelector('.qty-c input'); qty.value = '10'; qty.dispatchEvent(new Event('input', { bubbles: true }));
      return 1;
    })()`);
    await sleep(300);
    await js(`document.querySelector('.modal.editor .modal-foot [data-act="save"]').click()`);
    await sleep(500);
    const refused = await js(`(() => {
      const m = document.querySelector('.modal.editor');
      if (!m) return { open: false };
      const tr = m.querySelector('.lines-tbl tbody tr');
      return { open: true, err: (m.querySelector('.form-err') || {}).textContent || '',
        needWh: tr.querySelectorAll('.wh-c .combo.need').length,
        stillEmpty: tr.querySelector('.wh-c .combo-value').value === '' };
    })()`);
    check('مخزنان نشطان · الحفظ بلا اختيار مخزن مرفوض برسالة واضحة',
      refused.open && /المخزن في السطر 1/.test(refused.err) && refused.stillEmpty, refused);
    check('مخزنان نشطان · خانة المخزن الناقصة تُضاء بالأحمر', refused.needWh === 1, refused);

    /* pick the warehouse in the row → highlight goes, save succeeds */
    const pickWh = await js(`(() => {
      const tr = document.querySelector('.modal.editor .lines-tbl tbody tr');
      return __v31.pick(tr.querySelector('.wh-c .combo'), 'مخزن المصنع');
    })()`);
    await sleep(350);
    const afterPick = await js(`(() => {
      const tr = document.querySelector('.modal.editor .lines-tbl tbody tr');
      return { need: tr.querySelectorAll('.wh-c .combo.need').length, val: tr.querySelector('.wh-c .combo-value').value };
    })()`);
    check('مخزنان نشطان · بعد اختيار المخزن يدوياً تختفي العلامة الحمراء', pickWh === 'ok' && afterPick.need === 0 && afterPick.val === String(W1), { pickWh, afterPick });
    await js(`document.querySelector('.modal.editor .modal-foot [data-act="save"]').click()`);
    await sleep(1100);
    const stillOpen = await js(`!!document.querySelector('.modal.editor')`);
    const savedSale = db.listDocuments({ kind: 'sale', search: 'V31-1' })[0];
    check('مخزنان نشطان · بعد اختيار المخزن يدوياً يُحفظ المستند بنجاح',
      !stillOpen && !!savedSale && Number(savedSale.totalPieces) === 10, { stillOpen, doc: savedSale && { id: savedSale.id, no: savedSale.doc_no, wh: savedSale.warehouseName, pieces: savedSale.totalPieces } });

    /* transfer with two active warehouses: all boxes empty, no warning */
    await js(`SamDocs.openEditor(null, 'transfer'); null`);
    await sleep(620);
    const twoTr = await js(`__v31.editorInfo()`);
    check('مخزنان نشطان · النقل: المصدر والوجهة فارغان والاختيار إلزامي',
      twoTr && twoTr.whDefault === '' && twoTr.whLine === '' && twoTr.destLine === '' && /إلزامي/.test(twoTr.whHint) && twoTr.destHint === '', twoTr);
    await js(`__v31.esc()`); await sleep(250);

    /* view window of the saved document: long title + continuous shine */
    if (savedSale) {
      await js(`SamDocs.viewDoc(${savedSale.id}); null`);
      await sleep(950);
      const viewShine = await js(`(() => {
        const m = document.querySelector('.overlay .modal'); if (!m) return null;
        const t = m.querySelector('h3 .doc-shine');
        const h = m.querySelector('.doc-view-head .doc-shine');
        const st = (el) => el ? { text: el.textContent, anim: getComputedStyle(el).animationName, iter: getComputedStyle(el).animationIterationCount,
          running: el.getAnimations().some((a) => a.playState === 'running'), pos: getComputedStyle(el).backgroundPositionX } : null;
        return { title: st(t), head: st(h) };
      })()`);
      check('نافذة عرض المستند: العنوان يلمع باستمرار في العنوان والترويسة',
        viewShine && viewShine.title && viewShine.head && viewShine.title.running && viewShine.head.running &&
        viewShine.title.iter === 'infinite' && viewShine.head.iter === 'infinite' && /مستند مبيعات/.test(viewShine.head.text),
        viewShine);
      await js(`__v31.esc()`); await sleep(250);
    }

    /* production forms with two active warehouses: empty + mandatory error */
    await js(`__v31.nav('production')`);
    await sleep(1400);
    await js(`SamProd.openIssueForm(null); null`);
    await sleep(500);
    const issue2 = await js(`__v31.formInfo()`);
    check('مخزنان نشطان · صرف مواد خام: مخزن المصدر فارغ والاختيار إلزامي',
      issue2 && issue2.vals[1] === '' && /إلزامي/.test(issue2.hints.join(' ')), issue2);
    /* fill the item only, press save → error about the warehouse + red box */
    await js(`(() => {
      const m = document.querySelector('.overlay .modal');
      __v31.pick(m.querySelectorAll('.combo')[0], 'خامة بلاستيك');
      return 1;
    })()`);
    await sleep(300);
    await js(`(() => {
      const m = document.querySelector('.overlay .modal');
      const nums = [...m.querySelectorAll('input[inputmode], input[type=text]')];
      const piece = [...m.querySelectorAll('.field')].find((f) => /الكمية بالوحدة/.test(f.textContent));
      const inp = piece && piece.querySelector('input'); if (inp) { inp.value = '12'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      m.querySelector('.modal-foot .btn-primary').click();
      return 1;
    })()`);
    await sleep(500);
    const issueErr = await js(`(() => {
      const m = document.querySelector('.overlay .modal'); if (!m) return null;
      return { err: (m.querySelector('.form-err') || {}).textContent || '', need: m.querySelectorAll('.combo.need').length };
    })()`);
    check('مخزنان نشطان · صرف مواد خام بلا مخزن: رسالة إلزامية وتمييز الخانة',
      issueErr && /اختر مخزن المصدر/.test(issueErr.err) && issueErr.need === 1, issueErr);
    await js(`__v31.esc()`); await sleep(250);
    await js(`SamProd.openTollingForm(null); null`);
    await sleep(600);
    const tol2 = await js(`__v31.formInfo()`);
    check('مخزنان نشطان · استلام خام عميل: مخزن الاستلام فارغ والاختيار إلزامي',
      tol2 && tol2.vals[2] === '' && /إلزامي/.test(tol2.hints.join(' ')), tol2);
    await js(`__v31.esc()`); await sleep(250);

    /* ---------------- 6. back to ONE active warehouse → default returns ---------------- */
    db.updateWarehouse(W2, { ...db.listWarehouses().find((w) => w.id === W2), is_active: false });
    await js(`__v31.nav('dashboard')`);
    await sleep(450);
    await js(`__v31.nav('transactions')`);
    await sleep(1300);
    await js(`SamDocs.openEditor(null, 'purchase'); null`);
    await sleep(600);
    const back = await js(`__v31.editorInfo()`);
    check('العودة إلى مخزن نشط واحد: المشتريات تستعيد الاختيار التلقائي', back && back.whDefault === String(W1) && back.whLine === String(W1), back);
    await js(`__v31.esc()`); await sleep(220);

    check('لا أخطاء في وحدة التحكم', errors.length === 0, errors);
    await shutdown(fail ? 1 : 0);
  } catch (error) {
    console.log('FATAL: ' + (error && error.stack ? error.stack : error));
    await shutdown(1);
  }
});
