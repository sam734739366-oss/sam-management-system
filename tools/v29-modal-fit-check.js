/**
 * tools/v29-modal-fit-check.js — V30: every popup fits every screen.
 *
 * The customer asked: «المستندات المنبثقة كلها تكون بحجم مناسب لكل الشاشات
 * بحيث لا تتحرك يمين وشمال لرؤية المربعات المخفية» and «كل المربعات مرئية
 * بتنسيق مناسب لكل أحجام الشاشات».
 *
 * What this checks on a real renderer (real CSS, real editor):
 *   · the document editor (sale / transfer / adjustment) with 1, 2 and 3
 *     distinct pack units fits 1440, 1366, 1280 and 1120 wide windows:
 *     no horizontal scroll in the page, the modal, the body, the form grid
 *     or the lines table — every cell and every box inside it;
 *   · the header and the row always show the same number of columns;
 *   · the text of the buttons (سليم/تالف، زيادة/عجز) is never clipped;
 *   · the kind picker, the document view and the stocktake popup fit too.
 *
 * Run: .\node_modules\.bin\electron.cmd tools/v29-modal-fit-check.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v29-modal-fit-${process.pid}`);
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

    const W1 = db.addWarehouse({ code: 'W-A', name: 'مخزن المصنع', location: '' }).id;
    const W2 = db.addWarehouse({ code: 'W-B', name: 'مخزن الصابون', location: '' }).id;
    const stock = [{ warehouseId: W1, good: 1000000 }, { warehouseId: W2, good: 1000000 }];
    const mk = (code, name, base, extra) => db.addItem({ code, name, base_unit: base, category: 'تام', ...extra }, stock);
    mk('T-BAG', 'علبة الحلوة 650 مل', 'علبة', { pieces_per_bag: 150 });
    mk('T-CRT', 'غطاء الواحة 5500', 'غطاء', { pieces_per_carton: 5500 });
    mk('T-UNT', 'أمبول مفروز كيلو', 'أمبول', { unit_label: 'كيلو جرام', unit_pieces: 31 });
    mk('T-BOTH', 'صنف كيس وكرتون', 'حبة', { pieces_per_carton: 100, pieces_per_bag: 10 });
    const customer = db.addParty({ name: 'عميل اختبار الشاشات', phone: '0500', type: 'customer' });

    /* a saved sale with the three pack kinds — for the view popup */
    const savedSale = db.saveDocument({
      kind: 'sale', external_no: 'FIT-1', doc_date: '2026-02-01', invoice_value: '1500',
      party_id: customer.id, warehouse_id: W1,
      lines: [
        { item_id: db.listItems('T-BAG')[0].id, warehouse_id: W1, bucket: 'good', pieces: 450 },
        { item_id: db.listItems('T-CRT')[0].id, warehouse_id: W1, bucket: 'good', pieces: 11000 },
        { item_id: db.listItems('T-UNT')[0].id, warehouse_id: W1, bucket: 'good', pieces: 93 }
      ]
    });

    /* a new fiscal year with zero opening — so the stocktake popup has data */
    const active0 = db.fiscalYearsList().find((y) => y.isActive);
    const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    await db.fiscalYearRollover({
      sourceYearId: active0.id, name: 'سنة اختبار الشاشات',
      startDate: addDays(active0.endDate, 1), endDate: addDays(active0.endDate, 365), openingMode: 'zero'
    });

    require(path.join(ROOT, 'src', 'main', 'ipc-db'))();
    require(path.join(ROOT, 'src', 'main', 'ipc-auth'))(() => win);
    require(path.join(ROOT, 'src', 'main', 'ipc'))(() => win);
    win = new BrowserWindow({ width: 1440, height: 900, show: false,
      webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
    win.webContents.on('console-message', (...args) => {
      const d = typeof args[0] === 'object' && args[0] ? args[0] : { level: args[1], message: args[2] };
      const level = typeof d.level === 'string' ? ({ error: 3, warning: 2 })[d.level] ?? 0 : d.level;
      if (level >= 3) errors.push(String(d.message || ''));
    });
    const js = (code) => win.webContents.executeJavaScript(code, true);
    await win.loadFile(path.join(RENDERER, 'login.html'));
    await sleep(800);
    await js(`sam.auth.login('admin','admin123')`);
    await sleep(1600);
    await js(`document.querySelector('.nav-item[data-view=transactions]').click()`);
    await sleep(1200);

    /* the page helpers: pick a combo option, add rows, close the top popup */
    await js(`window.__fit = {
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
      addLines(n) {
        for (let i = 0; i < n; i++) {
          const b = [...document.querySelectorAll('.modal.editor button')].find((x) => /إضافة سطر/.test(x.textContent || ''));
          if (b) b.click();
        }
        return document.querySelectorAll('.modal.editor .lines-tbl tbody tr').length;
      },
      pickRow(i, code) {
        const tr = document.querySelectorAll('.modal.editor .lines-tbl tbody tr')[i];
        return tr ? this.pick(tr.querySelector('.item-c .combo'), code) : 'no row';
      },
      esc() { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1; }
    }; true;`);

    const measureEditor = `(() => {
      const m = document.querySelector('.modal.editor');
      if (!m) return null;
      const de = document.documentElement;
      const body = m.querySelector('.ed-body');
      const wrap = m.querySelector('.lines-wrap');
      const tbl = m.querySelector('.lines-tbl');
      const grid = m.querySelector('.ed-grid');
      const r = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; };
      const mr = r(m), wr = wrap ? r(wrap) : null;
      const heads = tbl ? [...tbl.querySelectorAll('thead th')].filter((x) => getComputedStyle(x).display !== 'none') : [];
      const rows = tbl ? [...tbl.querySelectorAll('tbody tr')] : [];
      let spill = 0, clip = 0, minCell = 1e9, minItem = 1e9; const spillWhat = [], clipWhat = [];
      rows.forEach((tr) => {
        [...tr.children].forEach((td) => {
          if (getComputedStyle(td).display === 'none') return;
          const cr = r(td);
          minCell = Math.min(minCell, cr.w);
          if (cr.l < wr.l - 1 || cr.r > wr.r + 1) spill++;
          td.querySelectorAll('input, button, .combo, .unit-chip, .bucket-seg, .sign-seg, .avail').forEach((el) => {
            const er = r(el);
            if (er.w === 0 && er.h === 0) return; /* hidden helper nodes */
            if (er.l < cr.l - 1 || er.r > cr.r + 1) { spill++; if (spillWhat.length < 6) spillWhat.push({ c: td.className, el: el.className || el.tagName, l: Math.round(er.l), r: Math.round(er.r), cl: Math.round(cr.l), cr: Math.round(cr.r), cw: Math.round(cr.w) }); }
            if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') { clip++; if (clipWhat.length < 6) clipWhat.push({ c: td.className, el: el.className || el.tagName, sw: el.scrollWidth, cw: el.clientWidth, txt: (el.textContent || el.value || '').trim().slice(0, 20) }); }
          });
          if (td.classList.contains('item-c')) minItem = Math.min(minItem, cr.w);
        });
      });
      /* the buttons of الحالة / الاتجاه: their own text must fit inside them */
      let btnClip = 0;
      tbl.querySelectorAll('.b-btn, .s-btn').forEach((b) => { if (b.scrollWidth > b.clientWidth + 1) btnClip++; });
      const foot = r(m.querySelector('.modal-foot'));
      return {
        vw: innerWidth, vh: innerHeight,
        docOver: de.scrollWidth - de.clientWidth,
        modalOver: m.scrollWidth - m.clientWidth,
        modalInView: mr.l >= -0.5 && mr.r <= innerWidth + 0.5 && mr.t >= -0.5 && mr.b <= innerHeight + 0.5,
        bodyOver: body.scrollWidth - body.clientWidth,
        gridOver: grid.scrollWidth - grid.clientWidth,
        wrapOver: wrap ? wrap.scrollWidth - wrap.clientWidth : -1,
        wrapInModal: wr ? (wr.l >= mr.l - 1 && wr.r <= mr.r + 1) : false,
        headCount: heads.length,
        rowCells: rows.length ? [...rows[0].children].reduce((n, c) => n + (getComputedStyle(c).display === 'none' ? 0 : (c.colSpan || 1)), 0) : 0,
        labels: heads.map((h) => h.textContent.trim()),
        widths: heads.map((h) => Math.round(h.getBoundingClientRect().width)),
        minItem: Math.round(minItem), minCell: Math.round(minCell),
        spill, clip, btnClip, spillWhat, clipWhat,
        footInView: foot.b <= innerHeight + 1 && foot.t >= 0,
        rows: rows.length
      };
    })()`;

    async function openEditorWith(kind, codes) {
      await js(`SamDocs.openEditor(null, ${JSON.stringify(kind)}); null`);
      await sleep(650);
      if (codes.length > 1) await js(`__fit.addLines(${codes.length - 1})`);
      for (let i = 0; i < codes.length; i++) {
        await js(`__fit.pickRow(${i}, ${JSON.stringify(codes[i])})`);
        await sleep(180);
      }
      await sleep(250);
    }
    async function closeTop() {
      await js(`__fit.esc()`);
      await sleep(250);
    }

    const scenarios = [
      { label: 'مبيعات · وحدة واحدة', kind: 'sale', codes: ['T-BAG'], units: 1 },
      { label: 'مبيعات · وحدتان', kind: 'sale', codes: ['T-BAG', 'T-CRT'], units: 2 },
      { label: 'مبيعات · ثلاث وحدات', kind: 'sale', codes: ['T-BAG', 'T-CRT', 'T-UNT'], units: 3 },
      { label: 'نقل · ثلاث وحدات', kind: 'transfer', codes: ['T-BAG', 'T-CRT', 'T-UNT'], units: 3 },
      { label: 'تسوية · ثلاث وحدات', kind: 'adjustment', codes: ['T-BAG', 'T-CRT', 'T-UNT'], units: 3 }
    ];
    const sizes = (process.env.FIT_SIZES || '1440x900,1366x768,1280x720,1120x680').split(',').map((s) => s.split('x').map(Number));

    for (const [w, h] of sizes) {
      win.setSize(w, h);
      await sleep(350);
      for (const sc of scenarios) {
        const label = `${w}×${h} ${sc.label}`;
        await openEditorWith(sc.kind, sc.codes);
        const m = await js(measureEditor);
        const wantCols = 7 + (sc.kind === 'transfer' || sc.kind === 'adjustment' ? 1 : 0) + sc.units * 2;
        const packCols = m ? m.headCount - wantCols + sc.units * 2 : 0;
        check(`${label}: النافذة والمحتوى بلا تجاوز أفقي`,
          m && m.docOver <= 1 && m.modalOver <= 1 && m.bodyOver <= 1 && m.gridOver <= 1 && m.wrapOver <= 1,
          m && { docOver: m.docOver, modalOver: m.modalOver, bodyOver: m.bodyOver, gridOver: m.gridOver, wrapOver: m.wrapOver });
        check(`${label}: النافذة داخل الشاشة وأزرارها ظاهرة`,
          m && m.modalInView && m.wrapInModal && m.footInView,
          m && { vw: m.vw, vh: m.vh, inView: m.modalInView, wrapInModal: m.wrapInModal, foot: m.footInView });
        check(`${label}: الترويسة والصف بنفس عدد الأعمدة`,
          m && m.rows === sc.codes.length && m.headCount === m.rowCells && packCols === sc.units * 2,
          m && { rows: m.rows, head: m.headCount, row: m.rowCells, packCols, labels: m.labels });
        check(`${label}: كل المربعات داخل خاناتها ونص الأزرار كامل`,
          m && m.spill === 0 && m.clip === 0 && m.btnClip === 0,
          m && { spill: m.spill, clip: m.clip, btnClip: m.btnClip, what: m.spillWhat, clipped: m.clipWhat });
        check(`${label}: عمود الصنف يبقى مقروءاً`,
          m && m.minItem >= 150,
          m && { minItem: m.minItem, minCell: m.minCell, widths: m.widths });
        await closeTop();
      }
    }

    /* ---------------- the kind picker popup ---------------- */
    win.setSize(1120, 680);
    await sleep(350);
    await js(`SamDocs.openKindPicker(null); null`);
    await sleep(500);
    const picker = await js(`(() => {
      const m = document.querySelector('.modal.picker'); if (!m) return null;
      const b = m.querySelector('.pk-body'); const r = m.getBoundingClientRect(); const br = b.getBoundingClientRect();
      const cards = [...b.querySelectorAll('.kind-card')];
      const outside = cards.filter((c) => { const cr = c.getBoundingClientRect(); return cr.l < br.l - 1 || cr.r > br.r + 1; }).length;
      return { vw: innerWidth, inView: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
        bodyOver: b.scrollWidth - b.clientWidth, modalOver: m.scrollWidth - m.clientWidth, cards: cards.length, outside };
    })()`);
    check('نافذة اختيار نوع المستند تلائم شاشة 1120 وكل بطاقاتها ظاهرة',
      picker && picker.inView && picker.bodyOver <= 1 && picker.modalOver <= 1 && picker.cards > 0 && picker.outside === 0, picker);
    await closeTop();

    /* ---------------- the view popup of a saved sale ---------------- */
    await js(`SamDocs.viewDoc(${savedSale.id}); null`);
    await sleep(900);
    const view = await js(`(() => {
      const m = document.querySelector('.overlay .modal'); if (!m) return null;
      const b = m.querySelector('.modal-body'); const r = m.getBoundingClientRect(); const br = b.getBoundingClientRect();
      const tbl = b.querySelector('.tbl');
      let spill = 0;
      if (tbl) [...tbl.querySelectorAll('tbody td')].forEach((td) => { const cr = td.getBoundingClientRect(); if (cr.l < br.l - 1 || cr.r > br.r + 1) spill++; });
      return { vw: innerWidth, inView: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
        bodyOver: b.scrollWidth - b.clientWidth, modalOver: m.scrollWidth - m.clientWidth,
        tableOver: tbl ? tbl.scrollWidth - b.clientWidth : 0, spill };
    })()`);
    check('نافذة عرض المستند تلائم شاشة 1120 وجدولها لا يخرج عنها',
      view && view.inView && view.bodyOver <= 1 && view.modalOver <= 1 && view.spill === 0, view);
    await closeTop();

    /* ---------------- the stocktake popup (إدخال أرصدة الجرد) ---------------- */
    await js(`document.querySelector('.nav-item[data-view=fiscal]').click()`);
    await sleep(1400);
    const hasBtn = await js(`!!document.querySelector('[data-fiscal-stocktake]')`);
    if (hasBtn) {
      await js(`document.querySelector('[data-fiscal-stocktake]').click()`);
      await sleep(1200);
      const st = await js(`(() => {
        const m = document.querySelector('.overlay .modal'); if (!m) return null;
        const b = m.querySelector('.modal-body'); const r = m.getBoundingClientRect();
        const wrap = m.querySelector('.tbl-wrap'); const tbl = m.querySelector('.st-tbl');
        const br = wrap ? wrap.getBoundingClientRect() : null;
        let spill = 0;
        if (tbl) [...tbl.querySelectorAll('tbody td')].forEach((td) => { const cr = td.getBoundingClientRect(); if (br && (cr.l < br.l - 1 || cr.r > br.r + 1)) spill++; });
        let inputSpill = 0;
        if (tbl) [...tbl.querySelectorAll('.st-input')].forEach((inp) => { const ir = inp.getBoundingClientRect(); const cr = inp.closest('td').getBoundingClientRect(); if (ir.l < cr.l - 1 || ir.r > cr.r + 1) inputSpill++; });
        return { vw: innerWidth, inView: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
          modalOver: m.scrollWidth - m.clientWidth, bodyOver: b.scrollWidth - b.clientWidth,
          wrapOver: wrap ? wrap.scrollWidth - wrap.clientWidth : -1, spill, inputSpill,
          cols: tbl ? [...tbl.querySelectorAll('thead tr:first-child th')].length : 0 };
      })()`);
      check('نافذة إدخال أرصدة الجرد تلائم شاشة 1120 وكل خانات المخازن ظاهرة',
        st && st.inView && st.modalOver <= 1 && st.bodyOver <= 1 && st.wrapOver <= 1 && st.spill === 0 && st.inputSpill === 0, st);
      await closeTop();
    } else {
      check('زر إدخال أرصدة الجرد موجود لاختبار نافذته', false);
    }

    check('لا أخطاء في وحدة التحكم', errors.length === 0, errors);
    await shutdown(fail ? 1 : 0);
  } catch (error) {
    console.log('FATAL: ' + (error && error.stack ? error.stack : error));
    await shutdown(1);
  }
});
