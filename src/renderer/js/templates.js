'use strict';

/* =====================================================================
   قوالب الطباعة — the print templates screen
   ---------------------------------------------------------------------
   · the rich «ready» templates — one editable copy of every document
     (invoices, returns, transfer, production, gate permits, reports).
     Every box of them is editable: the header fields, the table columns,
     every cell, the totals, the notes and the signature names. They are
     stored in their own table and never create a document, a stock move
     or a number — printing only.
   · the old generic column templates stay exactly as they were, below.
   ===================================================================== */

(function () {
  const { esc, toast, printPreview, modal, icon } = SamUI;
  const state = { templates: [], editingId: null, ready: [], readyKind: '', readySearch: '' };
  const byId = (id) => document.getElementById(id);
  const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  };
  const attr = (value) => esc(String(value == null ? '' : value)).replace(/"/g, '&quot;');

  /* ---------- the identity of every template kind ---------- */
  const KIND_META = {
    purchase: { ar: 'مشتريات', icon: 'i-cart', tone: 'buy' },
    sale: { ar: 'مبيعات', icon: 'i-box', tone: 'sell' },
    sale_return: { ar: 'مرتجع مبيعات', icon: 'i-return', tone: 'sreturn' },
    purchase_return: { ar: 'مرتجع مشتريات', icon: 'i-return', tone: 'pretn' },
    transfer: { ar: 'نقل بين المخازن', icon: 'i-truck', tone: 'move' },
    prod_receipt: { ar: 'استلام المنتج التام', icon: 'i-factory', tone: 'produce' },
    prod_issue: { ar: 'صرف خام إلى الإنتاج', icon: 'i-issue', tone: 'issue' },
    tolling_in: { ar: 'استلام خام عميل', icon: 'i-tolling', tone: 'produce' },
    gate_in: { ar: 'إذن إدخال', icon: 'i-gate-in', tone: 'gin' },
    gate_out: { ar: 'إذن خروج', icon: 'i-gate-out', tone: 'gout' },
    adjustment: { ar: 'تسوية جرد', icon: 'i-scale', tone: 'adjust' },
    exit_permit: { ar: 'تصريح خروج', icon: 'i-gate-out', tone: 'gout' },
    tolling_permit: { ar: 'تصريح دخول خامة', icon: 'i-tolling', tone: 'produce' },
    production_report: { ar: 'تقرير إنتاج', icon: 'i-factory', tone: 'produce' },
    waste_report: { ar: 'هدر وتالف', icon: 'i-alert', tone: 'warn' },
    customer_raw: { ar: 'خام العميل', icon: 'i-tolling', tone: 'info' },
    general: { ar: 'عام', icon: 'i-clipboard', tone: 'plain' }
  };
  const metaOf = (kind) => KIND_META[kind] || KIND_META.general;
  const toneOf = (kind) => metaOf(kind).tone;
  const iconOf = (kind) => metaOf(kind).icon;

  /* ==================================================================
     the old generic templates — unchanged behaviour
     ================================================================== */
  function columnsFromInput() {
    return byId('templateColumns').value.split(/[,\u060c\n]/).map((value) => value.trim()).filter(Boolean);
  }

  function draft() {
    return {
      id: state.editingId,
      name: byId('templateName').value.trim(),
      title: byId('templateTitle').value.trim(),
      subtitle: byId('templateSubtitle').value.trim(),
      columns: columnsFromInput(),
      rowCount: Number(byId('templateRows').value),
      landscape: byId('templateLandscape').checked
    };
  }

  function syncActions() {
    const canAdd = SamSession.can('reports', 'add');
    const canEdit = SamSession.can('reports', 'edit');
    byId('btnTemplateNew').style.display = canAdd ? '' : 'none';
    byId('btnTemplateSave').style.display = (state.editingId ? canEdit : canAdd) ? '' : 'none';
  }

  function reset() {
    state.editingId = null;
    byId('templateName').value = '';
    byId('templateTitle').value = '';
    byId('templateSubtitle').value = '';
    byId('templateColumns').value = 'م, البيان, الوحدة, الكمية, ملاحظات';
    byId('templateRows').value = '8';
    byId('templateLandscape').checked = false;
    byId('btnTemplateSave').querySelector('.btn-txt').textContent = 'حفظ القالب';
    syncActions();
  }

  function paintList() {
    const host = byId('templateList');
    byId('templateCount').textContent = String(state.templates.length);
    byId('templateEmpty').style.display = state.templates.length ? 'none' : '';
    byId('templateEmpty').textContent = state.templates.length ? '' : 'لا توجد قوالب محفوظة. أنشئ قالباً جديداً من إعداد النموذج.';
    host.innerHTML = state.templates.map((template) => `
      <article class="template-card">
        <div class="template-card-copy">
          <strong>${esc(template.name)}</strong>
          <span>${esc(template.title)} · ${template.columns.length} أعمدة · ${template.rowCount} أسطر</span>
        </div>
        <div class="template-card-actions">
          <button type="button" class="btn btn-sm btn-ghost" data-template-edit="${template.id}">تعديل</button>
          <button type="button" class="btn btn-sm btn-primary" data-template-print="${template.id}">طباعة</button>
        </div>
      </article>
    `).join('');
  }

  function openTemplate(id) {
    const template = state.templates.find((entry) => entry.id === Number(id));
    if (!template) return toast('القالب المطلوب غير موجود في الأرشيف', 'bad');
    state.editingId = template.id;
    byId('templateName').value = template.name;
    byId('templateTitle').value = template.title;
    byId('templateSubtitle').value = template.subtitle;
    byId('templateColumns').value = template.columns.join('، ');
    byId('templateRows').value = String(template.rowCount);
    byId('templateLandscape').checked = template.landscape;
    byId('btnTemplateSave').querySelector('.btn-txt').textContent = 'حفظ التعديلات';
    syncActions();
  }

  function makePrintable(template) {
    const columns = template.columns;
    if (!template.name || !template.title || !columns.length) {
      throw new Error('أدخل اسم القالب والعنوان وعموداً واحداً على الأقل');
    }
    if (!Number.isInteger(template.rowCount) || template.rowCount < 1 || template.rowCount > 40) {
      throw new Error('عدد الأسطر يجب أن يكون بين 1 و40');
    }
    const headers = columns.map((column) => `<th>${esc(column)}</th>`).join('');
    const rows = Array.from({ length: template.rowCount }, () => `<tr>${columns.map(() => '<td>&nbsp;</td>').join('')}</tr>`).join('');
    const bodyHtml = `<div class="template-print-fields"><span>الطرف: ....................................</span><span>الرقم: ........................</span><span>التاريخ: .... / .... / ........</span></div>`
      + `<table class="tbl template-print-table"><thead><tr>${headers}</tr></thead><tbody>${rows}</tbody></table>`
      + (template.subtitle ? `<p class="template-print-note">${esc(template.subtitle)}</p>` : '');
    printPreview({
      title: template.title,
      docRefLabel: 'رقم القالب',
      docRef: '',
      landscape: template.landscape,
      signatures: [],
      bodyHtml,
      dense: true
    });
  }

  /* ==================================================================
     the ready templates — one copy of every document
     ================================================================== */
  function blankReady(kind) {
    const meta = metaOf(kind);
    return {
      id: null,
      kind: kind || 'general',
      name: `قالب ${meta.ar}`,
      title: meta.ar,
      subtitle: 'قالب طباعة قابل للتعديل — بلا أثر على المخزون',
      landscape: false,
      head: [{ k: 'الرقم', v: '' }, { k: 'التاريخ', v: '' }, { k: 'الجهة', v: '' }],
      columns: ['م', 'اسم الصنف', 'الوحدة', 'الكمية', 'ملاحظات'],
      rows: [['', '', '', '', ''], ['', '', '', '', '']],
      totals: [{ label: 'الإجمالي', value: '' }],
      notes: '',
      signatures: ['أمين المخزن', 'المدير']
    };
  }

  function readyFiltered() {
    const term = state.readySearch.trim().toLowerCase();
    return state.ready.filter((t) => {
      if (state.readyKind && t.kind !== state.readyKind) return false;
      if (!term) return true;
      return `${t.name} ${t.title} ${t.kindAr}`.toLowerCase().includes(term);
    });
  }

  function paintReadyFilters() {
    const host = byId('readyTplFilters');
    if (!host) return;
    const counts = {};
    state.ready.forEach((t) => { counts[t.kind] = (counts[t.kind] || 0) + 1; });
    const kinds = [...new Set(state.ready.map((t) => t.kind))];
    host.innerHTML = [
      `<button type="button" class="ready-chip${state.readyKind ? '' : ' active'}" data-ready-kind="">الكل <b>${state.ready.length}</b></button>`,
      ...kinds.map((kind) => `<button type="button" class="ready-chip${state.readyKind === kind ? ' active' : ''}" data-ready-kind="${attr(kind)}">${esc(metaOf(kind).ar)} <b>${counts[kind]}</b></button>`)
    ].join('');
  }

  function paintReady() {
    const host = byId('readyTplList');
    if (!host) return;
    const list = readyFiltered();
    byId('readyTplCount').textContent = String(state.ready.length);
    byId('readyTplEmpty').style.display = list.length ? 'none' : '';
    byId('readyTplEmpty').textContent = list.length ? '' : 'لا توجد قوالب بهذا التصنيف — جرّب «الكل» أو غيّر البحث.';
    host.innerHTML = list.map((t) => {
      const meta = metaOf(t.kind);
      return `
        <article class="ready-card tone-${meta.tone}" data-ready-id="${t.id}">
          <div class="ready-card-top">
            <span class="t3d tone-${meta.tone}">${icon(meta.icon)}</span>
            <div class="ready-card-copy">
              <strong>${esc(t.name)}</strong>
              <span>${esc(t.kindAr)} · ${t.head.filter((h) => h && h.k).length} حقول · ${t.columns.length} أعمدة · ${t.rows.length} أسطر</span>
            </div>
            <span class="ready-badge">قالب فقط</span>
          </div>
          <div class="ready-card-actions">
            <button type="button" class="btn btn-sm btn-primary" data-ready-edit="${t.id}">تحرير كل الخانات</button>
            <button type="button" class="btn btn-sm btn-ghost" data-ready-print="${t.id}">معاينة</button>
            <button type="button" class="btn btn-sm btn-ghost" data-ready-dup="${t.id}">نسخة</button>
            <button type="button" class="btn btn-sm btn-danger" data-ready-del="${t.id}">حذف</button>
          </div>
        </article>`;
    }).join('');
  }

  function makeReadyPrintable(t) {
    const columns = (t.columns || []).map((label, i) => ({ key: `c${i}`, label }));
    if (!columns.length) throw new Error('أضف عموداً واحداً على الأقل لجدول القالب');
    const rows = (t.rows || []).map((row) => {
      const out = {};
      columns.forEach((c, i) => { out[c.key] = (row && row[i]) || ''; });
      return out;
    });
    const table = `<table class="tbl tpl-sheet-table"><thead><tr>${columns.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${columns.map((c) => `<td>${r[c.key] ? esc(r[c.key]) : '&nbsp;'}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    const totals = (t.totals || []).filter((x) => x && x.label);
    const totalsHtml = totals.length
      ? `<table class="tbl tpl-totals"><tbody>${totals.map((x) => `<tr><th>${esc(x.label)}</th><td>${esc(x.value || '')}</td></tr>`).join('')}</tbody></table>`
      : '';
    const notes = t.notes ? `<p class="doc-note"><b>ملاحظات:</b> ${esc(t.notes).replace(/\n/g, '<br>')}</p>` : '';
    const stamp = '<p class="tpl-only-note">قالب طباعة فقط — لا ينشئ مستنداً ولا يغيّر المخزون أو الأرقام</p>';
    if (window.SamSound) window.SamSound.open(t.kind);
    printPreview({
      title: t.title,
      subtitle: t.subtitle,
      docRefLabel: 'نوع القالب',
      docRef: t.kindAr || metaOf(t.kind).ar,
      head: (t.head || []).filter((h) => h && h.k).map((h) => ({ k: h.k, v: h.v || '' })),
      bodyHtml: table + totalsHtml + notes + stamp,
      landscape: !!t.landscape,
      signatures: t.signatures || [],
      kind: 'report',
      footer: 'SAM Management System — قالب طباعة فقط (غير مؤثر)',
      dense: true
    });
  }

  /* ---------- the full editor of one ready template ---------- */
  function openReadyEditor(id) {
    const source = id ? state.ready.find((t) => t.id === Number(id)) : null;
    const draftData = source ? JSON.parse(JSON.stringify(source)) : blankReady('general');
    const meta = metaOf(draftData.kind);
    const ov = el('div', 'overlay tpl-ed-ov');
    const box = el('div', 'modal tpl-editor');

    box.innerHTML = `
      <div class="tpl-ed-head tone-${meta.tone}">
        <span class="tpl-ed-icon t3d tone-${meta.tone}">${icon(meta.icon)}</span>
        <div class="tpl-ed-title">
          <h3>${source ? `تحرير ${esc(source.name)}` : 'قالب جاهز جديد'}</h3>
          <span>${esc(meta.ar)} — كل خانة قابلة للتعديل، والقالب لا يمسّ أي بيانات</span>
        </div>
        <button type="button" class="tpl-ed-x" data-close="1" title="إغلاق">✕</button>
      </div>
      <div class="tpl-ed-body">
        <div class="tpl-ed-meta">
          <label class="field"><span>اسم القالب</span><input class="input" data-f="name" maxlength="80" /></label>
          <label class="field"><span>عنوان الورقة</span><input class="input" data-f="title" maxlength="120" /></label>
          <label class="field"><span>وصف إضافي</span><input class="input" data-f="subtitle" maxlength="200" /></label>
          <label class="check-row tpl-land"><input type="checkbox" data-f="landscape" /><span>طباعة أفقية</span></label>
        </div>

        <section class="tpl-ed-sec">
          <div class="tpl-ed-sec-head"><h4>حقول الترويسة</h4><button type="button" class="btn btn-sm btn-ghost" data-add-head>+ إضافة حقل</button></div>
          <div class="tpl-head-list"></div>
        </section>

        <section class="tpl-ed-sec">
          <div class="tpl-ed-sec-head"><h4>أعمدة الجدول</h4><span class="hint-txt">افصل بين الأعمدة بفاصلة</span></div>
          <textarea class="input tpl-cols" rows="2" maxlength="900"></textarea>
        </section>

        <section class="tpl-ed-sec">
          <div class="tpl-ed-sec-head"><h4>أسطر الجدول — كل خانة قابلة للكتابة</h4>
            <span class="row-btns"><button type="button" class="btn btn-sm btn-ghost" data-add-row>+ سطر</button>
            <button type="button" class="btn btn-sm btn-ghost" data-clear-rows>تفريغ الأسطر</button></span>
          </div>
          <div class="tpl-rows-wrap"></div>
        </section>

        <section class="tpl-ed-sec">
          <div class="tpl-ed-sec-head"><h4>الإجماليات</h4><button type="button" class="btn btn-sm btn-ghost" data-add-total>+ إجمالي</button></div>
          <div class="tpl-total-list"></div>
        </section>

        <section class="tpl-ed-sec">
          <div class="tpl-ed-sec-head"><h4>الملاحظات والتذييل</h4></div>
          <label class="field"><span>ملاحظات تظهر أسفل الجدول</span><textarea class="input tpl-notes" rows="3" maxlength="1000"></textarea></label>
          <label class="field" style="margin-top:10px"><span>أسماء التوقيع — افصل بينها بفاصلة</span><input class="input tpl-sigs" maxlength="700" /></label>
        </section>
      </div>
      <div class="tpl-ed-foot">
        <button type="button" class="btn btn-primary" data-save="1"><span class="btn-txt">حفظ القالب</span></button>
        <button type="button" class="btn btn-gold" data-preview="1"><span class="btn-txt">معاينة وطباعة</span></button>
        <button type="button" class="btn btn-ghost" data-copy="1"><span class="btn-txt">حفظ كنسخة جديدة</span></button>
        <button type="button" class="btn btn-ghost" data-close="1">إغلاق</button>
      </div>`;

    const q = (sel) => box.querySelector(sel);
    const qa = (sel) => [...box.querySelectorAll(sel)];
    q('[data-f=name]').value = draftData.name;
    q('[data-f=title]').value = draftData.title;
    q('[data-f=subtitle]').value = draftData.subtitle;
    q('[data-f=landscape]').checked = !!draftData.landscape;
    q('.tpl-cols').value = (draftData.columns || []).join('، ');
    q('.tpl-notes').value = draftData.notes || '';
    q('.tpl-sigs').value = (draftData.signatures || []).join('، ');

    const columnsNow = () => q('.tpl-cols').value.split(/[,\u060c\n]/).map((x) => x.trim()).filter(Boolean);

    function paintHead() {
      const host = q('.tpl-head-list');
      host.innerHTML = '';
      draftData.head.forEach((h, i) => {
        const row = el('div', 'tpl-head-row');
        row.innerHTML = `<input class="input" data-hk="${i}" placeholder="اسم الحقل" value="${attr(h.k || '')}" />
          <input class="input" data-hv="${i}" placeholder="القيمة / النص" value="${attr(h.v || '')}" />
          <button type="button" class="tpl-del" data-del-head="${i}" title="حذف الحقل">✕</button>`;
        host.appendChild(row);
      });
    }

    function readCells() {
      const cols = columnsNow();
      const rows = draftData.rows.map((row) => cols.map((_, ci) => (row && row[ci]) || ''));
      qa('[data-r]').forEach((input) => {
        const ri = Number(input.dataset.r);
        const ci = Number(input.dataset.c);
        if (rows[ri]) rows[ri][ci] = input.value;
      });
      draftData.rows = rows;
      draftData.columns = cols;
    }

    function paintRows() {
      const cols = columnsNow();
      if (!cols.length) {
        q('.tpl-rows-wrap').innerHTML = '<p class="foot-note">أضف عموداً واحداً على الأقل أولاً.</p>';
        return;
      }
      draftData.rows = draftData.rows.map((row) => cols.map((_, ci) => (row && row[ci]) || ''));
      const head = `<tr><th class="tpl-rn">#</th>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}<th></th></tr>`;
      const body = draftData.rows.map((row, ri) => `<tr><td class="tpl-rn">${ri + 1}</td>${cols.map((_, ci) => `<td><input class="input tpl-cell" data-r="${ri}" data-c="${ci}" value="${attr(row[ci] || '')}" /></td>`).join('')}<td><button type="button" class="tpl-del" data-del-row="${ri}" title="حذف السطر">✕</button></td></tr>`).join('');
      q('.tpl-rows-wrap').innerHTML = `<table class="tpl-rows"><thead>${head}</thead><tbody>${body}</tbody></table>`;
    }

    function paintTotals() {
      const host = q('.tpl-total-list');
      host.innerHTML = '';
      draftData.totals.forEach((t, i) => {
        const row = el('div', 'tpl-head-row');
        row.innerHTML = `<input class="input" data-tl="${i}" placeholder="اسم الإجمالي" value="${attr(t.label || '')}" />
          <input class="input" data-tv="${i}" placeholder="القيمة" value="${attr(t.value || '')}" />
          <button type="button" class="tpl-del" data-del-total="${i}" title="حذف الإجمالي">✕</button>`;
        host.appendChild(row);
      });
    }

    function syncAll() {
      draftData.name = q('[data-f=name]').value;
      draftData.title = q('[data-f=title]').value;
      draftData.subtitle = q('[data-f=subtitle]').value;
      draftData.landscape = q('[data-f=landscape]').checked;
      draftData.notes = q('.tpl-notes').value;
      draftData.signatures = q('.tpl-sigs').value.split(/[,\u060c\n]/).map((x) => x.trim()).filter(Boolean);
      qa('[data-hk]').forEach((input) => {
        const i = Number(input.dataset.hk);
        if (draftData.head[i]) draftData.head[i].k = input.value;
      });
      qa('[data-hv]').forEach((input) => {
        const i = Number(input.dataset.hv);
        if (draftData.head[i]) draftData.head[i].v = input.value;
      });
      qa('[data-tl]').forEach((input) => {
        const i = Number(input.dataset.tl);
        if (draftData.totals[i]) draftData.totals[i].label = input.value;
      });
      qa('[data-tv]').forEach((input) => {
        const i = Number(input.dataset.tv);
        if (draftData.totals[i]) draftData.totals[i].value = input.value;
      });
      readCells();
    }

    function collect() {
      syncAll();
      return {
        id: draftData.id,
        kind: draftData.kind,
        name: draftData.name,
        title: draftData.title,
        subtitle: draftData.subtitle,
        landscape: draftData.landscape,
        head: draftData.head,
        columns: draftData.columns,
        rows: draftData.rows,
        totals: draftData.totals,
        notes: draftData.notes,
        signatures: draftData.signatures
      };
    }

    paintHead();
    paintRows();
    paintTotals();

    q('.tpl-cols').addEventListener('input', () => {
      readCells();
      paintRows();
    });

    box.addEventListener('click', async (event) => {
      const target = event.target.closest('button');
      if (!target || !box.contains(target)) return;
      if (target.dataset.close) return close();
      if (target.dataset.addHead) {
        syncAll();
        draftData.head.push({ k: '', v: '' });
        return paintHead();
      }
      if (target.dataset.delHead) {
        syncAll();
        draftData.head.splice(Number(target.dataset.delHead), 1);
        return paintHead();
      }
      if (target.dataset.addRow) {
        syncAll();
        draftData.rows.push(columnsNow().map(() => ''));
        return paintRows();
      }
      if (target.dataset.delRow) {
        syncAll();
        draftData.rows.splice(Number(target.dataset.delRow), 1);
        return paintRows();
      }
      if (target.dataset.clearRows) {
        syncAll();
        draftData.rows = draftData.rows.map((row) => row.map(() => ''));
        return paintRows();
      }
      if (target.dataset.addTotal) {
        syncAll();
        draftData.totals.push({ label: '', value: '' });
        return paintTotals();
      }
      if (target.dataset.delTotal) {
        syncAll();
        draftData.totals.splice(Number(target.dataset.delTotal), 1);
        return paintTotals();
      }
      if (target.dataset.preview) {
        try { makeReadyPrintable(collect()); } catch (e) { toast(e.message, 'bad'); }
        return;
      }
      if (target.dataset.save || target.dataset.copy) {
        const payload = collect();
        if (target.dataset.copy) {
          payload.id = null;
          payload.name = `${payload.name} — نسخة`;
        }
        if (!payload.name.trim()) return toast('اكتب اسماً للقالب أولاً', 'warn');
        if (!payload.title.trim()) return toast('اكتب عنوان الورقة أولاً', 'warn');
        try {
          const saved = await SamDB.call('readyTemplateSave', payload);
          if (payload.id == null) {
            const savedRow = await SamDB.call('readyTemplatesList');
            state.ready = savedRow;
            paintReadyFilters();
            paintReady();
            toast('تم حفظ نسخة القالب — لا ينشئ مستنداً ولا يغيّر المخزون', 'ok');
            // reopen the new copy so the user keeps editing it
            close();
            openReadyEditor(saved);
            return;
          }
          draftData.id = saved;
          await load();
          toast('تم حفظ تعديلات القالب دون أي أثر على المخزون أو المستندات', 'ok');
          close();
          return;
        } catch (e) {
          return toast(e.message, 'bad');
        }
      }
    });

    function close() {
      ov.remove();
    }

    ov.addEventListener('mousedown', (event) => { if (event.target === ov) close(); });
    document.addEventListener('keydown', function onEsc(event) {
      if (!document.body.contains(ov)) return document.removeEventListener('keydown', onEsc, true);
      if (event.key === 'Escape' && SamUI.win.isTop(ov)) { event.stopPropagation(); close(); }
    }, true);

    ov.appendChild(box);
    document.body.appendChild(ov);
    if (window.SamSound) window.SamSound.open(draftData.kind);
    setTimeout(() => { const first = q('[data-f=name]'); if (first) first.focus(); }, 40);
  }

  /* ---------- loading, filters and the list events ---------- */
  async function load() {
    try {
      const [generic, ready] = await Promise.all([
        SamDB.call('printTemplatesList'),
        SamDB.call('readyTemplatesList')
      ]);
      state.templates = generic;
      state.ready = ready;
      paintList();
      paintReadyFilters();
      paintReady();
      syncActions();
    } catch (error) {
      toast(`تعذّر تحميل قوالب الطباعة: ${error.message}`, 'bad');
    }
  }

  function readyById(id) {
    return state.ready.find((t) => t.id === Number(id)) || null;
  }

  /* ==================================================================
     wiring — the old generic form + the new ready templates
     ================================================================== */
  byId('btnTemplateNew').addEventListener('click', reset);
  byId('btnTemplateSave').addEventListener('click', async () => {
    try {
      const id = await SamDB.call('printTemplateSave', draft());
      state.editingId = id;
      byId('btnTemplateSave').querySelector('.btn-txt').textContent = 'حفظ التعديلات';
      toast('تم حفظ القالب دون إنشاء مستند أو حركة مخزون', 'ok');
      await load();
    } catch (error) {
      toast(`تعذّر حفظ القالب: ${error.message}`, 'bad');
    }
  });
  byId('btnTemplatePrint').addEventListener('click', () => {
    try { makePrintable(draft()); } catch (error) { toast(error.message, 'warn'); }
  });
  byId('templateList').addEventListener('click', (event) => {
    const edit = event.target.closest('[data-template-edit]');
    const print = event.target.closest('[data-template-print]');
    if (edit) openTemplate(edit.dataset.templateEdit);
    if (print) {
      const template = state.templates.find((entry) => entry.id === Number(print.dataset.templatePrint));
      if (!template) return toast('القالب المطلوب غير موجود في الأرشيف', 'bad');
      try { makePrintable(template); } catch (error) { toast(error.message, 'bad'); }
    }
  });

  const readyHost = byId('readyTplList');
  if (readyHost) {
    readyHost.addEventListener('click', async (event) => {
      const edit = event.target.closest('[data-ready-edit]');
      const print = event.target.closest('[data-ready-print]');
      const dup = event.target.closest('[data-ready-dup]');
      const del = event.target.closest('[data-ready-del]');
      if (edit) return openReadyEditor(edit.dataset.readyEdit);
      if (print) {
        const t = readyById(print.dataset.readyPrint);
        if (!t) return toast('القالب المطلوب غير موجود', 'bad');
        try { makeReadyPrintable(t); } catch (e) { toast(e.message, 'bad'); }
      }
      if (dup) {
        try {
          const newId = await SamDB.call('readyTemplateDuplicate', Number(dup.dataset.readyDup));
          await load();
          toast('تم إنشاء نسخة جديدة من القالب — عدّلها كما تريد', 'ok');
          openReadyEditor(newId);
        } catch (e) { toast(e.message, 'bad'); }
      }
      if (del) {
        const t = readyById(del.dataset.readyDel);
        if (!t) return;
        const answer = await modal({
          title: 'حذف قالب الطباعة',
          danger: true,
          body: `<p>سيُحذف القالب <b>${esc(t.name)}</b> من الأرشيف نهائياً.</p><p class="foot-note" style="margin-top:8px">الحذف لا يمسّ أي مستند أو حركة مخزون — القوالب معزولة تماماً.</p>`,
          actions: [{ label: 'حذف القالب', value: 'yes', kind: 'btn-danger' }, { label: 'إلغاء', value: 'no', kind: 'btn-ghost' }]
        });
        if (answer !== 'yes') return;
        try {
          await SamDB.call('readyTemplateDelete', Number(t.id));
          await load();
          toast('تم حذف القالب — بقيت المستندات والمخزون كما هي', 'ok');
        } catch (e) { toast(e.message, 'bad'); }
      }
    });
  }

  const filtersHost = byId('readyTplFilters');
  if (filtersHost) {
    filtersHost.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-ready-kind]');
      if (!chip) return;
      state.readyKind = chip.dataset.readyKind || '';
      paintReadyFilters();
      paintReady();
    });
  }
  const search = byId('readyTplSearch');
  if (search) {
    search.addEventListener('input', () => {
      state.readySearch = search.value || '';
      paintReady();
    });
  }
  const newReady = byId('btnReadyNew');
  if (newReady) newReady.addEventListener('click', () => openReadyEditor(null));

  window.SamTemplates = { load, newTemplate: reset };
})();
