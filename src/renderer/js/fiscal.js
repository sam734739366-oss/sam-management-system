'use strict';

/* =====================================================================
   السنوات المالية والترحيل — V10
   · opens the next period with an opening balance taken from the ledger;
   · never copies, deletes or rewrites a single stock movement;
   · keeps every closed year whole and reachable from the header selector;
   · leaves an audit row for every rollover.
   ===================================================================== */
(function () {
  const { esc, toast, modal } = SamUI;
  const state = { years: [], editingId: null, viewYear: null, opening: [] };
  const byId = (id) => document.getElementById(id);
  const DAY = 24 * 60 * 60 * 1000;

  function iso(date) {
    return new Date(date).toISOString().slice(0, 10);
  }

  function addYear(value, amount) {
    const [year, month, day] = value.split('-').map(Number);
    const nextYear = year + amount;
    const lastDay = new Date(Date.UTC(nextYear, month, 0)).getUTCDate();
    return `${nextYear}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
  }

  function currentCalendarYear() {
    const year = new Date().getFullYear();
    return { startDate: `${year}-01-01`, endDate: `${year}-12-31`, name: String(year) };
  }

  function reset() {
    state.editingId = null;
    const year = currentCalendarYear();
    byId('fiscalName').value = year.name;
    byId('fiscalStart').value = year.startDate;
    byId('fiscalEnd').value = year.endDate;
    byId('fiscalActive').checked = true;
    byId('btnFiscalSave').textContent = 'حفظ وتفعيل السنة';
  }

  function syncPermissions() {
    const canManage = SamSession.can('settings', 'manage');
    byId('btnFiscalSave').style.display = canManage ? '' : 'none';
    byId('btnFiscalNext').style.display = canManage ? '' : 'none';
    const roll = byId('btnFiscalRollover');
    if (roll) roll.style.display = canManage ? '' : 'none';
  }

  /* the year selector in the title bar, shared with every screen */
  function paintYearSelector() {
    const sel = byId('tbFiscalYear');
    if (!sel) return;
    sel.innerHTML = '';
    state.years.forEach((year) => {
      const opt = document.createElement('option');
      opt.value = String(year.id);
      opt.textContent = year.name;
      if (state.viewYear && Number(state.viewYear.id) === Number(year.id)) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function paintHero() {
    const year = state.viewYear;
    byId('fiscalCurrentName').textContent = year ? year.name : '—';
    byId('fiscalCurrentRange').textContent = year ? `${year.startDate} ← ${year.endDate}` : '—';
    byId('fiscalStatItems').textContent = String(new Set(state.opening.map((r) => r.itemId)).size);
    byId('fiscalStatParties').textContent = String(new Set(state.opening.filter((r) => r.isCustomer).map((r) => r.partyId)).size);
    byId('fiscalStatRows').textContent = String(state.opening.length);
    if (!year) return;
    SamDB.call('fiscalRolloverInfo', year.id).then((info) => {
      const note = byId('fiscalRolloverNote');
      if (!note) return;
      note.textContent = info
        ? `آخر ترحيل: ${info.createdAt} — من سنة «${info.sourceYearId ? (state.years.find((y) => Number(y.id) === Number(info.sourceYearId)) || {}).name || '—' : 'البداية'}» بعدد ${info.itemCount} صنفاً و${info.partyCount} جهة.`
        : 'هذه السنة لم تُنشأ بترحيل بعد. الترحيل يفتح سنة جديدة فقط، ولا يمسّ حركة واحدة من السنة السابقة.';
    }).catch(() => {});
  }

  function paintYears() {
    const body = byId('fiscalYearsTbl').querySelector('tbody');
    const canManage = SamSession.can('settings', 'manage');
    body.innerHTML = '';
    byId('fiscalYearCount').textContent = String(state.years.length);
    byId('fiscalYearsEmpty').style.display = state.years.length ? 'none' : '';
    byId('fiscalYearsEmpty').textContent = state.years.length ? '' : 'لا توجد سنوات مالية محفوظة. أنشئ السنة الحالية.';
    state.years.forEach((year) => {
      const tr = document.createElement('tr');
      const isView = state.viewYear && Number(state.viewYear.id) === Number(year.id);
      tr.innerHTML = `<td><b>${esc(year.name)}</b>${isView ? ' <span class="chip tone-info">المعروضة</span>' : ''}</td>`
        + `<td>${esc(year.startDate)}</td><td>${esc(year.endDate)}</td>`
        + `<td>${year.isActive ? '<span class="chip tone-ok">نشطة للترقيم</span>' : '<span class="chip">مغلقة</span>'}</td>`
        + `<td>${year.rolledAt ? `<span class="chip tone-ok">مرحّلة</span> <span class="sub">${esc(String(year.rolloverItems || 0))} صنفاً</span>` : '<span class="sub">—</span>'}</td>`
        + `<td class="fiscal-actions"><button type="button" class="btn btn-sm btn-ghost" data-fiscal-opening="${year.id}">الأرصدة الافتتاحية</button>`
        + (isView ? '' : `<button type="button" class="btn btn-sm btn-ghost" data-fiscal-view="${year.id}">استعراض</button>`)
        + (canManage && !year.isActive ? `<button type="button" class="btn btn-sm btn-ghost" data-fiscal-activate="${year.id}">تفعيل للترقيم</button>` : '')
        + (canManage ? `<button type="button" class="btn btn-sm btn-ghost" data-fiscal-edit="${year.id}">تعديل</button>` : '')
        + '</td>';
      body.appendChild(tr);
    });
  }

  function paintOpening(rows, yearName) {
    const body = byId('fiscalOpeningTbl').querySelector('tbody');
    body.innerHTML = '';
    byId('fiscalOpeningYear').textContent = yearName || '—';
    byId('fiscalOpeningCount').textContent = String(rows.length);
    byId('fiscalOpeningEmpty').style.display = rows.length ? 'none' : '';
    byId('fiscalOpeningEmpty').textContent = rows.length ? '' : yearName
      ? `لا يوجد رصيد سابق غير صفري في بداية «${yearName}».`
      : 'أنشئ أو اختر سنة مالية لعرض أرصدتها الافتتاحية.';
    rows.forEach((row) => {
      const tr = document.createElement('tr');
      const owner = row.isCustomer ? `مادة عميل — ${row.partyName || 'غير محدد'}` : 'مخزون الشركة';
      const bucket = row.bucket === 'defect' ? 'تالف' : 'سليم';
      tr.innerHTML = `<td><span class="mono">${esc(row.itemCode)}</span> ${esc(row.itemName)}</td>`
        + `<td>${esc(row.warehouseName)}</td><td>${esc(owner)}</td><td>${bucket}</td>`
        + `<td class="num">${SamDB.fmt(row.pieces)} ${esc(row.unit)}</td>`;
      body.appendChild(tr);
    });
  }

  async function showOpening(id) {
    const year = state.years.find((entry) => entry.id === Number(id));
    if (!year) return toast('السنة المالية المطلوبة غير موجودة', 'bad');
    try {
      const rows = await SamDB.call('fiscalYearOpeningBalances', year.id);
      state.opening = rows;
      paintOpening(rows, year.name);
      paintHero();
    } catch (error) {
      toast(`تعذّر حساب الأرصدة الافتتاحية: ${error.message}`, 'bad');
    }
  }

  async function viewYear(id) {
    try {
      await SamDB.call('setFiscalViewYear', Number(id));
      await load();
      SamUI.bus.emit();
      toast('تم تغيير السنة المعروضة. بيانات كل سنة محفوظة كما هي.', 'ok');
    } catch (error) {
      toast(`تعذّر تغيير السنة: ${error.message}`, 'bad');
    }
  }

  function editYear(id) {
    const year = state.years.find((entry) => entry.id === Number(id));
    if (!year) return toast('السنة المالية المطلوبة غير موجودة', 'bad');
    state.editingId = year.id;
    byId('fiscalName').value = year.name;
    byId('fiscalStart').value = year.startDate;
    byId('fiscalEnd').value = year.endDate;
    byId('fiscalActive').checked = year.isActive;
    byId('btnFiscalSave').textContent = 'حفظ التعديلات';
  }

  async function load() {
    try {
      state.years = await SamDB.call('fiscalYearsList');
      state.viewYear = await SamDB.call('fiscalViewYear');
      if (!state.viewYear && state.years.length) state.viewYear = state.years[0];
      paintYears();
      paintYearSelector();
      syncPermissions();
      if (state.viewYear) await showOpening(state.viewYear.id);
      else { state.opening = []; paintOpening([], ''); paintHero(); }
    } catch (error) {
      toast(`تعذّر تحميل السنوات المالية: ${error.message}`, 'bad');
    }
  }

  byId('btnFiscalSave').addEventListener('click', async () => {
    try {
      const id = await SamDB.call('fiscalYearSave', {
        id: state.editingId,
        name: byId('fiscalName').value.trim(),
        startDate: byId('fiscalStart').value,
        endDate: byId('fiscalEnd').value,
        isActive: byId('fiscalActive').checked
      });
      state.editingId = id;
      toast('تم حفظ الفترة المالية. الأرصدة الافتتاحية تُحسب من سجل الحركات دون إنشاء حركات جديدة.', 'ok');
      await load();
    } catch (error) {
      toast(`تعذّر حفظ السنة المالية: ${error.message}`, 'bad');
    }
  });

  function nextPeriod() {
    const active = state.years.find((year) => year.isActive) || state.viewYear;
    if (!active) return currentCalendarYear();
    const start = iso(new Date(`${active.endDate}T00:00:00.000Z`).getTime() + DAY);
    const end = iso(new Date(`${addYear(start, 1)}T00:00:00.000Z`).getTime() - DAY);
    const firstYear = start.slice(0, 4);
    const lastYear = end.slice(0, 4);
    return { name: firstYear === lastYear ? firstYear : `${firstYear}-${lastYear}`, startDate: start, endDate: end };
  }

  byId('btnFiscalNext').addEventListener('click', () => {
    const next = nextPeriod();
    state.editingId = null;
    byId('fiscalName').value = next.name;
    byId('fiscalStart').value = next.startDate;
    byId('fiscalEnd').value = next.endDate;
    byId('fiscalActive').checked = true;
    byId('btnFiscalSave').textContent = 'إنشاء وتفعيل السنة التالية';
  });

  /* ---------------- the rollover itself ---------------- */
  byId('btnFiscalRollover').addEventListener('click', async () => {
    const next = nextPeriod();
    byId('fiscalName').value = next.name;
    byId('fiscalStart').value = next.startDate;
    byId('fiscalEnd').value = next.endDate;
    byId('fiscalActive').checked = true;

    let preview = { rows: 0, items: 0, parties: 0 };
    try {
      const opening = await SamDB.call('fiscalOpeningAt', next.startDate);
      preview = {
        rows: opening.length,
        items: new Set(opening.map((r) => r.itemId)).size,
        parties: new Set(opening.filter((r) => r.isCustomer).map((r) => r.partyId)).size
      };
    } catch (e) { /* preview only */ }

    const go = await modal({
      title: 'ترحيل وفتح سنة جديدة',
      body: `<div class="rollover-dialog">
        <p>سيتم فتح سنة <b>${esc(next.name)}</b> من <b>${esc(next.startDate)}</b> إلى <b>${esc(next.endDate)}</b>.</p>
        <div class="rollover-grid">
          <div><span>أصناف بأرصدة افتتاحية</span><b>${SamDB.fmt(preview.items)}</b></div>
          <div><span>عملاء وجهات</span><b>${SamDB.fmt(preview.parties)}</b></div>
          <div><span>أسطر افتتاحية</span><b>${SamDB.fmt(preview.rows)}</b></div>
        </div>
        <ul class="rollover-list">
          <li>لا تُحذف ولا تُنقل أي حركة أو مستند من السنة السابقة.</li>
          <li>الرصيد الافتتاحي يُحسب من حركة المخزون قبل تاريخ البداية.</li>
          <li>ترقيم المستندات الداخلية يبدأ من ١ في السنة الجديدة.</li>
          <li>تظل السنة السابقة كاملة وقابلة للاستعراض والتعديل.</li>
        </ul>
        <p class="foot-note">ستُؤخذ نسخة احتياطية كاملة تلقائياً قبل الترحيل. إذا تعذّرت النسخة يتوقف الترحيل دون أي تغيير. ويُحفظ سجل ترحيل دائم.</p>
      </div>`,
      actions: [
        { label: 'ترحيل وفتح السنة', value: 'yes', kind: 'btn-primary', icon: 'i-calendar' },
        { label: 'إلغاء', value: 'cancel', kind: 'btn-ghost' }
      ]
    });
    if (go !== 'yes') return;
    try {
      const result = await SamDB.call('fiscalYearRollover', {
        sourceYearId: (state.viewYear || {}).id,
        name: next.name,
        startDate: next.startDate,
        endDate: next.endDate
      });
      toast(`تم ترحيل سنة ${result.name}: ${SamDB.fmt(result.itemCount)} صنفاً و${SamDB.fmt(result.partyCount)} جهة برصيد افتتاحي — دون أي تغيير في حركات السنة السابقة.`, 'ok', 6000);
      await load();
      SamUI.bus.emit();
    } catch (error) {
      toast(`تعذّر الترحيل: ${error.message}`, 'bad', 6000);
    }
  });

  byId('fiscalYearsTbl').addEventListener('click', async (event) => {
    const opening = event.target.closest('[data-fiscal-opening]');
    const activate = event.target.closest('[data-fiscal-activate]');
    const edit = event.target.closest('[data-fiscal-edit]');
    const view = event.target.closest('[data-fiscal-view]');
    if (opening) await showOpening(opening.dataset.fiscalOpening);
    if (edit) editYear(edit.dataset.fiscalEdit);
    if (view) await viewYear(view.dataset.fiscalView);
    if (activate) {
      try {
        await SamDB.call('fiscalYearActivate', Number(activate.dataset.fiscalActivate));
        toast('تم تفعيل السنة المالية للترقيم. السجلات السابقة باقية ويمكن تعديلها.', 'ok');
        await load();
      } catch (error) {
        toast(`تعذّر تفعيل السنة المالية: ${error.message}`, 'bad');
      }
    }
  });

  /* the title-bar selector is wired once in app.js — it calls SamFiscal.load
     after changing the year, so this file must not add a second handler. */

  reset();
  window.SamFiscal = { load, reset };
})();
