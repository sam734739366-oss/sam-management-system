'use strict';

/* =====================================================================
   السنوات المالية والترحيل — V10
   · opens the next period with an opening balance taken from the ledger;
   · never copies, deletes or rewrites a single stock movement;
   · keeps every closed year whole and reachable from the header selector;
   · leaves an audit row for every rollover.
   ===================================================================== */
(function () {
  const { el, esc, toast, modal, field, input, form } = SamUI;
  const state = { years: [], viewYear: null, opening: [], newestImpact: null };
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

  /* V34 — one active year, one rollover button. There is no period-edit
     form any more: the next year is opened only by the rollover wizard. */
  function reset() {
    state.opening = [];
    state.newestImpact = null;
  }

  function activeYear() {
    return state.years.find((year) => year.isActive) || null;
  }

  function syncPermissions() {
    const canManage = SamSession.can('settings', 'manage');
    ['btnFiscalRollover', 'btnFiscalRolloverMain'].forEach((id) => {
      const btn = byId(id);
      if (btn) btn.style.display = canManage ? '' : 'none';
    });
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
    const year = activeYear();
    byId('fiscalCurrentName').textContent = year ? year.name : '—';
    byId('fiscalCurrentRange').innerHTML = year
      ? `<span dir="ltr">${esc(year.startDate)}</span> إلى <span dir="ltr">${esc(year.endDate)}</span>`
      : '—';
    byId('fiscalStatItems').textContent = String(new Set(state.opening.map((r) => r.itemId)).size);
    byId('fiscalStatParties').textContent = String(new Set(state.opening.filter((r) => r.isCustomer).map((r) => r.partyId)).size);
    byId('fiscalStatRows').textContent = String(state.opening.length);
    if (!year) return;
    SamDB.call('fiscalRolloverInfo', year.id).then((info) => {
      const note = byId('fiscalRolloverNote');
      if (!note) return;
      note.textContent = info
        ? `آخر ترحيل: ${info.createdAt} — من سنة «${info.sourceYearId ? (state.years.find((y) => Number(y.id) === Number(info.sourceYearId)) || {}).name || '—' : 'البداية'}» بعدد ${info.itemCount} صنفاً و${info.partyCount} جهة.`
        : 'زر «فتح سنة جديدة بالترحيل» هو الطريق الوحيد للسنة التالية، ولا يمسّ أي حركة من السنة الحالية.';
    }).catch(() => {});
  }

  function paintYears() {
    const body = byId('fiscalYearsTbl').querySelector('tbody');
    const canManage = SamSession.can('settings', 'manage');
    body.innerHTML = '';
    byId('fiscalYearCount').textContent = String(state.years.length);
    byId('fiscalYearsEmpty').style.display = state.years.length ? 'none' : '';
    byId('fiscalYearsEmpty').textContent = state.years.length ? '' : 'لا توجد سنوات مالية محفوظة.';
    const newestId = state.years.length ? state.years[0].id : null;
    state.years.forEach((year) => {
      const tr = document.createElement('tr');
      const isView = state.viewYear && Number(state.viewYear.id) === Number(year.id);
      const modeText = !year.rolledAt
        ? '<span class="sub">سنة بداية</span>'
        : `<span class="chip ${year.openingMode === 'zero' ? 'tone-warn' : 'tone-ok'}">${year.openingMode === 'zero' ? 'بدون أرصدة' : 'بالأرصدة'}</span>`
          + (year.partyMode === 'zero' ? ' <span class="chip tone-warn">مواد عملاء مصفرة</span>' : '');
      const deletable = state.newestImpact && Number(state.newestImpact.year.id) === Number(year.id)
        && state.newestImpact.deletable;
      tr.innerHTML = `<td><b>${esc(year.name)}</b>${isView ? ' <span class="chip tone-info">المعروضة</span>' : ''}</td>`
        + `<td><span dir="ltr">${esc(year.startDate)}</span> ← <span dir="ltr">${esc(year.endDate)}</span></td>`
        + `<td>${year.isActive ? '<span class="chip tone-ok">نشطة</span>' : '<span class="chip">مغلقة للعرض</span>'}</td>`
        + `<td>${modeText}</td>`
        + `<td><div class="fiscal-actions"><button type="button" class="btn btn-sm btn-ghost" data-fiscal-opening="${year.id}">الأرصدة الافتتاحية</button>`
        + (year.rolledAt && year.openingMode === 'zero' && canManage
          ? `<button type="button" class="btn btn-sm btn-primary" data-fiscal-stocktake="${year.id}">إدخال أرصدة الجرد</button>` : '')
        + `<button type="button" class="btn btn-sm btn-ghost" data-fiscal-export="${year.id}">تصدير الأرصدة</button>`
        + (canManage ? `<button type="button" class="btn btn-sm btn-ghost" data-fiscal-edit="${year.id}">تعديل</button>` : '')
        + (isView ? '' : `<button type="button" class="btn btn-sm btn-ghost" data-fiscal-view="${year.id}">استعراض</button>`)
        + (canManage && Number(year.id) === Number(newestId)
          ? `<button type="button" class="btn btn-sm ${deletable ? 'btn-danger' : 'btn-ghost'}" data-fiscal-delete="${year.id}">حذف السنة</button>` : '')
        + '</div></td>';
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
    const year = state.years.find((y) => Number(y.id) === Number(id));
    try {
      const switched = window.SamRequestYearSwitch
        ? await window.SamRequestYearSwitch(Number(id), year ? year.name : '')
        : (await SamDB.call('setFiscalViewYear', Number(id)), true);
      if (!switched) return;
      await load();
      toast('تم تغيير السنة المعروضة. بيانات كل سنة محفوظة كما هي.', 'ok');
    } catch (error) {
      toast(`تعذّر تغيير السنة: ${error.message}`, 'bad');
    }
  }

  /* V38 — correcting a year (name + dates), e.g. a year opened as «2028»
     that should have been «2027». Nothing is deleted or rewritten: only
     the label and the range the scoped lists use. When the new range
     would hide or reveal rows, a confirmation spells out the counts. */
  async function editYear(year) {
    const name = input({ class: 'input', value: year.name, maxlength: '60' });
    const from = input({ class: 'input', type: 'date', value: year.startDate });
    const to = input({ class: 'input', type: 'date', value: year.endDate });
    const body = el('div');
    body.appendChild(field('اسم السنة', name));
    body.appendChild(field('من تاريخ', from));
    body.appendChild(field('إلى تاريخ', to));
    body.appendChild(el('p', 'foot-note', 'الاسم عنوان فقط — ما يحدد نطاق البيانات هو التاريخان. لا يُحذف ولا يُعدَّل أي مستند أو حركة؛ يتغير فقط ما تظهره القوائم والتقارير داخل النطاق.'));
    const result = await form({
      title: `تعديل السنة «${year.name}»`,
      body,
      submitLabel: 'حفظ السنة',
      onSubmit: async () => {
        const payload = {
          id: year.id, name: name.value.trim(), startDate: from.value, endDate: to.value,
          openingMode: year.openingMode, isActive: !!year.isActive
        };
        if (!payload.name) throw new Error('اسم السنة مطلوب');
        const impact = await SamDB.call('fiscalYearEditImpact', year.id, payload.startDate, payload.endDate);
        return { payload, impact };
      }
    });
    const save = async (payload, withRange) => {
      try {
        await SamDB.call('fiscalYearSave', payload);
        toast(withRange
          ? `تم تحديث السنة «${payload.name}» (${payload.startDate} ← ${payload.endDate}).`
          : `تم تحديث السنة «${payload.name}».`, 'ok');
        await load();
        SamUI.bus.emit();
      } catch (error) {
        toast(`تعذّر حفظ السنة: ${error.message}`, 'bad');
      }
    };
    if (result && result.payload) {
      const { payload, impact } = result;
      if (!impact.leaving && !impact.entering) { await save(payload, true); return; }
      const lines = [];
      if (impact.leaving) lines.push(`${SamDB.fmt(impact.leaving)} سجلًا داخل النطاق الحالي سيقع خارج النطاق الجديد ويختفي من القوائم والتقارير المقيّدة`);
      if (impact.entering) lines.push(`${SamDB.fmt(impact.entering)} سجلًا خارج النطاق الحالي سيظهر داخلها`);
      const sure = await modal({
        title: 'تأكيد تعديل نطاق السنة',
        info: true,
        body: `<p>السنة «${esc(year.name)}» ستصبح من <b>${esc(payload.startDate)}</b> إلى <b>${esc(payload.endDate)}</b>.</p>
          <ul class="rollover-list">${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
          <p class="foot-note">لا يُحذف ولا يُعدَّل أي مستند أو حركة — يتغير فقط ما تظهره القوائم والتقارير داخل نطاق السنة.</p>`,
        actions: [
          { label: 'حفظ التعديل', value: 'yes', kind: 'btn-primary' },
          { label: 'رجوع', value: 'cancel', kind: 'btn-ghost' }
        ]
      });
      if (sure === 'yes') await save(payload, true);
    }
  }

  async function load() {
    try {
      state.years = await SamDB.call('fiscalYearsList');
      state.viewYear = await SamDB.call('fiscalViewYear');
      if (!state.viewYear && state.years.length) state.viewYear = state.years[0];
      /* V34 — only the newest year can ever be deleted; ask once whether
         it is empty so the button can say so honestly. */
      state.newestImpact = null;
      if (state.years.length && SamSession.can('settings', 'manage')) {
        try { state.newestImpact = await SamDB.call('fiscalYearDeleteImpact', state.years[0].id); }
        catch (e) { state.newestImpact = null; }
      }
      paintYears();
      paintYearSelector();
      syncPermissions();
      const active = activeYear();
      if (active) await showOpening(active.id);
      else if (state.viewYear) await showOpening(state.viewYear.id);
      else { state.opening = []; paintOpening([], ''); paintHero(); }
    } catch (error) {
      toast(`تعذّر تحميل السنوات المالية: ${error.message}`, 'bad');
    }
  }

  function nextPeriod() {
    const active = state.years.find((year) => year.isActive) || state.viewYear;
    if (!active) return currentCalendarYear();
    const start = iso(new Date(`${active.endDate}T00:00:00.000Z`).getTime() + DAY);
    const end = iso(new Date(`${addYear(start, 1)}T00:00:00.000Z`).getTime() - DAY);
    const firstYear = start.slice(0, 4);
    const lastYear = end.slice(0, 4);
    return { name: firstYear === lastYear ? firstYear : `${firstYear}-${lastYear}`, startDate: start, endDate: end };
  }

  /* ---------------- V34 — the rollover wizard ---------------- */
  async function openRolloverWizard() {
    const active = activeYear();
    if (!active) { toast('لا توجد سنة نشطة للترحيل منها', 'bad'); return; }
    const next = nextPeriod();
    let opening = [];
    try { opening = await SamDB.call('fiscalOpeningAt', next.startDate); } catch (e) { opening = []; }
    const company = opening.filter((r) => !r.isCustomer);
    const customerRows = opening.filter((r) => r.isCustomer);
    const preview = {
      rows: opening.length,
      items: new Set(company.map((r) => r.itemId)).size,
      parties: new Set(customerRows.map((r) => r.partyId)).size,
      custRows: customerRows.length
    };

    let pickedMode = 'carry';
    let pickedPartyMode = 'carry';
    const onModeChange = (event) => {
      if (!event.target) return;
      if (event.target.name === 'rollOpeningMode') pickedMode = event.target.value === 'zero' ? 'zero' : 'carry';
      if (event.target.name === 'rollPartyMode') pickedPartyMode = event.target.value === 'zero' ? 'zero' : 'carry';
    };
    document.addEventListener('change', onModeChange, true);
    const choice = (group, value, title, text) => `<label class="roll-mode${value === 'carry' ? ' on' : ''}" data-mode-card="${group}-${value}"
        style="display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1.5px solid var(--line);border-radius:12px;cursor:pointer;margin-bottom:8px">
        <input type="radio" name="${group}" value="${value}" ${value === 'carry' ? 'checked' : ''} style="margin-top:3px" />
        <span><b style="display:block;margin-bottom:2px">${title}</b><span class="sub">${text}</span></span></label>`;
    const previewRows = opening.map((row) => `<tr><td><span class="mono">${esc(row.itemCode)}</span> ${esc(row.itemName)}</td>`
      + `<td>${esc(row.warehouseName)}</td>`
      + `<td>${row.isCustomer ? `مادة عميل — ${esc(row.partyName || 'غير محدد')}` : 'مخزون الشركة'}</td>`
      + `<td>${row.bucket === 'defect' ? 'تالف' : 'سليم'}</td>`
      + `<td class="num">${SamDB.fmt(row.pieces)} ${esc(row.unit)}</td></tr>`).join('');
    const go = await modal({
      title: 'فتح سنة جديدة بالترحيل',
      width: 'min(880px, calc(100vw - 24px))',
      body: `<div class="rollover-dialog">
        <p>سيتم إغلاق سنة <b>${esc(active.name)}</b> وفتح سنة <b>${esc(next.name)}</b> من <b>${esc(next.startDate)}</b> إلى <b>${esc(next.endDate)}</b> لتصبح النشطة.</p>
        <div class="rollover-grid">
          <div><span>أصناف الشركة بأرصدة</span><b>${SamDB.fmt(preview.items)}</b></div>
          <div><span>أسطر مخزون الشركة</span><b>${SamDB.fmt(company.length)}</b></div>
          <div><span>جهات بمواد عملاء</span><b>${SamDB.fmt(preview.parties)}</b></div>
          <div><span>أسطر مواد العملاء</span><b>${SamDB.fmt(preview.custRows)}</b></div>
        </div>
        ${opening.length ? `<b style="display:block;margin:12px 0 6px">معاينة الأرصدة المنقولة عند اختيار «بالأرصدة»</b>
        <div style="max-height:180px;overflow:auto;border:1px solid var(--line);border-radius:12px"><table class="tbl">
          <thead><tr><th>الصنف</th><th>المخزن</th><th>الملكية</th><th>الحالة</th><th>الرصيد</th></tr></thead>
          <tbody>${previewRows}</tbody>
        </table></div>` : '<p class="sub">لا توجد أرصدة غير صفرية في نهاية السنة الحالية.</p>'}
        <b style="display:block;margin:12px 0 6px">مخزون الشركة في السنة الجديدة</b>
        ${choice('rollOpeningMode', 'carry', 'بالأرصدة: ترحيل المتبقي كما هو',
          'كل صنف يبدأ السنة الجديدة بمتبقيه الحالي المحسوب من سجل الحركات.')}
        ${choice('rollOpeningMode', 'zero', 'بدون أرصدة: بداية صفر ثم إدخال أرصدة الجرد',
          'تُفتح السنة الجديدة برصيد صفر، ثم تُدخل الكميات المقروءة بعد الجرد. قبل التصفير يمكنك تصدير أرصدة السنة الحالية من جدول السنوات.')}
        <b style="display:block;margin:12px 0 6px">مواد العملاء في السنة الجديدة</b>
        ${choice('rollPartyMode', 'carry', 'بالأرصدة: ترحيل مواد العملاء كما هي',
          'تبقى مواد كل عميل باسمه كما هي في السنة الجديدة.')}
        ${choice('rollPartyMode', 'zero', 'تصفير مواد العملاء من بداية السنة',
          'تُصفَّر مواد العملاء من أول يوم في السنة الجديدة ولا تُدخل بالجرد. اخترها فقط إن كنت ستسلّمها أو تحاسب عليها خارجاً.')}
        <ul class="rollover-list">
          <li>لا تُحذف ولا تُنقل أي حركة أو مستند من السنة السابقة.</li>
          <li>ترقيم المستندات الداخلية يبدأ من ١ في السنة الجديدة.</li>
          <li>تظل السنة السابقة كاملة وقابلة للاستعراض والطباعة وتصدير أرصدتها إلى Excel.</li>
        </ul>
        <p class="foot-note">ستُؤخذ نسخة احتياطية كاملة تلقائياً قبل الترحيل. إذا تعذّرت النسخة يتوقف الترحيل دون أي تغيير.</p>
      </div>`,
      actions: [
        { label: 'ترحيل وفتح السنة', value: 'yes', kind: 'btn-primary', icon: 'i-calendar' },
        { label: 'إلغاء', value: 'cancel', kind: 'btn-ghost' }
      ]
    });
    document.removeEventListener('change', onModeChange, true);
    if (go !== 'yes') return;
    const openingMode = pickedMode;
    try {
      const result = await SamDB.call('fiscalYearRollover', {
        sourceYearId: active.id,
        name: next.name,
        startDate: next.startDate,
        endDate: next.endDate,
        openingMode,
        partyMode: pickedPartyMode
      });
      toast(openingMode === 'zero'
        ? `تم فتح سنة ${result.name} برصيد صفر للشركة. أدخل الآن أرصدة الجرد.`
        : `تم ترحيل سنة ${result.name} بأرصدة الشركة${pickedPartyMode === 'zero' ? ' مع تصفير مواد العملاء' : ''} — دون أي تغيير في حركات السنة السابقة.`,
        'ok', 6500);
      await load();
      SamUI.bus.emit();
      window.dispatchEvent(new CustomEvent('sam-year-changed'));
      if (openingMode === 'zero') await openStocktake(result.yearId);
    } catch (error) {
      toast(`تعذّر الترحيل: ${error.message}`, 'bad', 6000);
    }
  }
  ['btnFiscalRollover', 'btnFiscalRolloverMain'].forEach((id) => {
    const btn = byId(id);
    if (btn) btn.addEventListener('click', openRolloverWizard);
  });

  /* ---------------- V13 — stocktake entry for a zero-opening year ---------------- */
  function stocktakeModalBody(data) {
    const wrap = document.createElement('div');
    wrap.className = 'stocktake-modal';
    const head = data.warehouses.map((w) => `<th colspan="2" class="grp">${esc(w.name)}</th>`).join('');
    const sub = data.warehouses.map(() => '<th>سليم</th><th>تالف</th>').join('');
    const rows = data.items.map((it) => {
      const cells = data.warehouses.map((w) => ['good', 'defect'].map((b) => {
        const v = data.saved[`${it.id}:${w.id}:${b}`];
        return `<td><input class="input st-input" type="number" min="0" step="any" inputmode="decimal"
          data-item="${it.id}" data-wh="${w.id}" data-bucket="${b}" value="${v ? v : ''}" placeholder="0" /></td>`;
      }).join('')).join('');
      return `<tr data-name="${esc(`${it.name} ${it.code} ${it.category || ''}`.toLowerCase())}">
        <td class="st-name"><b>${esc(it.name)}</b> <span class="sub mono">${esc(it.code)}</span></td>
        <td class="center">${esc(it.unit || '')}</td>${cells}</tr>`;
    }).join('');
    wrap.innerHTML = `<p class="sub" style="margin:0 0 8px">أدخل الكميات المقروءة بعد الجرد لكل صنف ومخزن. الحفظ يسجّلها كأرصدة افتتاحية في أول يوم من السنة «${esc(data.year.name)}» (${esc(data.year.startDate)}) ولا يمسّ السنة السابقة. الخانة الفارغة تعني صفراً.</p>
      <div class="st-tools"><input class="input" id="stSearch" placeholder="بحث بالصنف أو الكود…" /><span class="sub" id="stShown"></span></div>
      <div class="tbl-wrap tall"><table class="tbl st-tbl">
        <thead><tr><th rowspan="2" style="width:26%">الصنف</th><th rowspan="2" style="width:7%">الوحدة</th>${head}</tr><tr>${sub}</tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`;
    return wrap;
  }

  async function openStocktake(yearId) {
    let data;
    try {
      data = await SamDB.call('fiscalStocktakeData', yearId);
    } catch (error) {
      toast(`تعذّر تحميل شاشة الجرد: ${error.message}`, 'bad');
      return;
    }
    if (!data.items.length) { toast('لا توجد أصناف نشطة لإدخال أرصدتها', 'warn'); return; }
    const body = stocktakeModalBody(data);
    const search = body.querySelector('#stSearch');
    const counter = body.querySelector('#stShown');
    const updateCount = () => {
      const shown = body.querySelectorAll('tbody tr').length - body.querySelectorAll('tbody tr.st-hide').length;
      counter.textContent = `${shown} من ${data.items.length} صنف`;
    };
    body.querySelectorAll('tbody tr').forEach((tr) => {
      Array.from(tr.querySelectorAll('.st-input')).forEach((inp) => {
        inp.addEventListener('input', () => {
          const trEl = inp.closest('tr');
          const any = Array.from(trEl.querySelectorAll('.st-input')).some((x) => Number(x.value) !== 0);
          trEl.classList.toggle('st-filled', any);
        });
        if (Number(inp.value) !== 0) inp.closest('tr').classList.add('st-filled');
      });
    });
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      body.querySelectorAll('tbody tr').forEach((tr) => {
        tr.classList.toggle('st-hide', !!q && !(tr.dataset.name || '').includes(q));
      });
      updateCount();
    });
    updateCount();
    const action = await modal({
      title: `إدخال أرصدة الجرد — ${data.year.name}`,
      body,
      width: 'min(1150px, calc(100vw - 24px))',
      actions: [
        { label: 'حفظ أرصدة الجرد', value: 'save', kind: 'btn-primary', icon: 'i-check' },
        { label: 'مسح الجرد المحفوظ', value: 'clear', kind: 'btn-ghost' },
        { label: 'إلغاء', value: 'cancel', kind: 'btn-ghost' }
      ]
    });
    if (action === 'save') {
      const entries = [];
      body.querySelectorAll('.st-input').forEach((inp) => {
        const n = Number(inp.value);
        if (Number.isFinite(n) && n !== 0) {
          entries.push({ itemId: Number(inp.dataset.item), warehouseId: Number(inp.dataset.wh), bucket: inp.dataset.bucket, pieces: n });
        }
      });
      try {
        const out = await SamDB.call('fiscalStocktakeSave', { yearId: Number(yearId), entries });
        toast(`تم حفظ أرصدة الجرد: ${SamDB.fmt(out.rows)} سطراً في أول يوم من السنة.`, 'ok', 5000);
        await load();
        SamUI.bus.emit();
      } catch (error) {
        toast(`تعذّر حفظ أرصدة الجرد: ${error.message}`, 'bad');
      }
    } else if (action === 'clear') {
      const sure = await modal({
        title: 'مسح الجرد المحفوظ',
        info: true,
        body: `<p>سيتم حذف كل أرصدة الجرد المسجّلة لسنة <b>${esc(data.year.name)}</b> فقط، ويعود رصيد بدايتها صفراً. لا تُمسّ المستندات ولا السنة السابقة.</p>`,
        actions: [
          { label: 'مسح', value: 'yes', kind: 'btn-danger' },
          { label: 'رجوع', value: 'cancel', kind: 'btn-ghost' }
        ]
      });
      if (sure !== 'yes') return;
      try {
        const out = await SamDB.call('fiscalStocktakeClear', { yearId: Number(yearId) });
        toast(`تم مسح ${SamDB.fmt(out.removed)} سطر جرد.`, 'ok');
        await load();
        SamUI.bus.emit();
      } catch (error) {
        toast(`تعذّر المسح: ${error.message}`, 'bad');
      }
    }
  }

  /* ---------------- V13 — export one year's closing balances ---------------- */
  async function exportYearBalances(yearId) {
    try {
      const res = await SamDB.call('fiscalYearBalancesExport', yearId);
      const spec = {
        fileName: `SAM-Balances-${res.year.name}.xlsx`,
        sheetName: 'أرصدة السنة',
        title: `أرصدة السنة المالية ${res.year.name}`,
        subtitle: 'SAM Management System',
        meta: [
          ['السنة', res.year.name],
          ['من', res.year.startDate],
          ['إلى', res.year.endDate],
          ['عدد الأسطر', res.rows.length]
        ],
        columns: [
          { header: 'كود الصنف', key: 'code' },
          { header: 'اسم الصنف', key: 'name', bold: true },
          { header: 'الوحدة', key: 'unit' },
          { header: 'المخزن', key: 'wh' },
          { header: 'الملكية', key: 'owner' },
          { header: 'الجهة', key: 'party' },
          { header: 'الحالة', key: 'bucket' },
          { header: 'الرصيد', key: 'pieces', num: true, fmt: '#,##0.####' }
        ],
        rows: res.rows.map((r) => ({
          code: r.itemCode, name: r.itemName, unit: r.unit, wh: r.warehouseName,
          owner: r.owner, party: r.partyName || '—', bucket: r.bucket, pieces: r.pieces
        }))
      };
      const out = await sam.app.saveXlsx(spec);
      if (out && out.ok) toast(`تم تصدير أرصدة السنة إلى Excel: ${out.data.path}`, 'ok', 6000);
      else if (out && out.canceled !== true) toast('لم يُحفظ الملف', 'warn');
    } catch (error) {
      toast(`تعذّر تصدير أرصدة السنة: ${error.message}`, 'bad');
    }
  }

  byId('fiscalYearsTbl').addEventListener('click', async (event) => {
    const opening = event.target.closest('[data-fiscal-opening]');
    const view = event.target.closest('[data-fiscal-view]');
    const stocktake = event.target.closest('[data-fiscal-stocktake]');
    const exp = event.target.closest('[data-fiscal-export]');
    const edit = event.target.closest('[data-fiscal-edit]');
    const del = event.target.closest('[data-fiscal-delete]');
    if (edit) {
      const y = state.years.find((x) => Number(x.id) === Number(edit.dataset.fiscalEdit));
      if (y) await editYear(y);
    }
    if (stocktake) await openStocktake(stocktake.dataset.fiscalStocktake);
    if (exp) await exportYearBalances(exp.dataset.fiscalExport);
    if (opening) await showOpening(opening.dataset.fiscalOpening);
    if (view) await viewYear(view.dataset.fiscalView);
    if (del) {
      const yearId = Number(del.dataset.fiscalDelete);
      let impact;
      try {
        impact = await SamDB.call('fiscalYearDeleteImpact', yearId);
      } catch (error) {
        toast(`تعذّر فحص السنة: ${error.message}`, 'bad');
        return;
      }
      if (!impact.deletable) {
        await modal({
          title: `لا يمكن حذف السنة «${impact.year.name}»`,
          info: true,
          body: `<p>هذه السنة ليست خالية بعد:</p><ul class="rollover-list">${impact.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
            <p class="foot-note">الحذف متاح فقط لأحدث سنة خالية تماماً من المستندات والحركات، كسنة مستقبلية فُتحت بالخطأ. السنوات ذات البيانات تبقى محفوظة دائماً.</p>`,
          actions: [{ label: 'فهمت', value: 'ok', kind: 'btn-primary' }]
        });
        return;
      }
      const sure = await modal({
        title: 'حذف السنة الخالية',
        body: `<p>سيتم حذف السنة <b>${esc(impact.year.name)}</b> نهائياً وإعادة السنة السابقة نشطة. لن يتغير أي رصيد ولن تُمس أي مستندات.</p>
          <p class="foot-note">ستُؤخذ نسخة احتياطية كاملة تلقائياً قبل الحذف، ولا حذف بدونها.</p>`,
        actions: [
          { label: 'حذف السنة', value: 'yes', kind: 'btn-danger' },
          { label: 'رجوع', value: 'cancel', kind: 'btn-ghost' }
        ]
      });
      if (sure !== 'yes') return;
      try {
        const out = await SamDB.call('fiscalYearDelete', yearId);
        toast(`حُذفت السنة ${out.deletedYear.name} وعادت «${out.restoredYear.name}» نشطة. أرصدتك كما هي.`, 'ok', 6000);
        await load();
        SamUI.bus.emit();
      } catch (error) {
        toast(`تعذّر حذف السنة: ${error.message}`, 'bad', 6000);
      }
    }
  });

  /* the title-bar selector is wired once in app.js — it calls SamFiscal.load
     after changing the year, so this file must not add a second handler. */

  reset();
  /* the stocktake screen reuses this editor — it is the same document,
     just reachable from its own nav page now */
  window.SamFiscal = { load, reset, openStocktake };
})();
