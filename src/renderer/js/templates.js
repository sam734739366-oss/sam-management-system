'use strict';

(function () {
  const { esc, toast, printPreview } = SamUI;
  const state = { templates: [], editingId: null };
  const byId = (id) => document.getElementById(id);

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

  async function load() {
    try {
      state.templates = await SamDB.call('printTemplatesList');
      paintList();
      syncActions();
    } catch (error) {
      toast(`تعذّر تحميل قوالب الطباعة: ${error.message}`, 'bad');
    }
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

  window.SamTemplates = { load, newTemplate: reset };
})();
