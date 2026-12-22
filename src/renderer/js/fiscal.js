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
    if (byId('fiscalOpeningMode')) byId('fiscalOpeningMode').value = 'carry';
    byId('btnFiscalSave').textContent = 'حفظ وتفعيل السنة';
  }

  function openingModeValue() {
    const node = byId('fiscalOpeningMode');
    return node && node.value === 'zero' ? 'zero' : 'carry';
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
        + `<td>${year.rolledAt ? `<span class="chip tone-ok">مرحّلة</span> <span class="sub">${esc(String(year.rolloverItems || 0))} صنفاً</span>`
          + (year.openingMode === 'zero' ? ' <span class="chip tone-warn">بدون أرصدة</span>' : ' <span class="chip tone-info">بالأرصدة</span>') : '<span class="sub">—</span>'}</td>`
        + `<td class="fiscal-actions"><button type="button" class="btn btn-sm btn-ghost" data-fiscal-opening="${year.id}">الأرصدة الافتتاحية</button>`
        + (year.rolledAt && year.openingMode === 'zero' && canManage
          ? `<button type="button" class="btn btn-sm btn-primary" data-fiscal-stocktake="${year.id}">إدخال أرصدة الجرد</button>` : '')
        + `<button type="button" class="btn btn-sm btn-ghost" data-fiscal-export="${year.id}">تصدير الأرصدة</button>`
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
    if (byId('fiscalOpeningMode')) byId('fiscalOpeningMode').value = year.openingMode === 'zero' ? 'zero' : 'carry';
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
        isActive: byId('fiscalActive').checked,
        openingMode: openingModeValue()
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

    const startMode = openingModeValue();
    let pickedMode = startMode;
    const onModeChange = (event) => {
      if (event.target && event.target.name === 'rollOpeningMode') pickedMode = event.target.value === 'zero' ? 'zero' : 'carry';
    };
    document.addEventListener('change', onModeChange, true);
    const choice = (value, title, text) => `<label class="roll-mode${startMode === value ? ' on' : ''}" data-mode-card="${value}"
        style="display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1.5px solid var(--line);border-radius:12px;cursor:pointer;margin-bottom:8px">
        <input type="radio" name="rollOpeningMode" value="${value}" ${startMode === value ? 'checked' : ''} style="margin-top:3px" />
        <span><b style="display:block;margin-bottom:2px">${title}</b><span class="sub">${text}</span></span></label>`;
    const go = await modal({
      title: 'ترحيل وفتح سنة جديدة',
      body: `<div class="rollover-dialog">
        <p>سيتم فتح سنة <b>${esc(next.name)}</b> من <b>${esc(next.startDate)}</b> إلى <b>${esc(next.endDate)}</b>.</p>
        <div class="rollover-grid">
          <div><span>أصناف بأرصدة افتتاحية</span><b>${SamDB.fmt(preview.items)}</b></div>
          <div><span>عملاء وجهات</span><b>${SamDB.fmt(preview.parties)}</b></div>
          <div><span>أسطر افتتاحية</span><b>${SamDB.fmt(preview.rows)}</b></div>
        </div>
        <b style="display:block;margin:12px 0 6px">اختر طريقة فتح السنة الجديدة</b>
        ${choice('carry', 'بالأرصدة: ترحيل المتبقي كما هو',
          'كل صنف يبدأ السنة الجديدة بمتبقيه الحالي المحسوب من سجل الحركات، مثلما كان يحدث سابقاً.')}
        ${choice('zero', 'بدون أرصدة: بداية صفر ثم إدخال أرصدة الجرد',
          'تُفتح السنة الجديدة برصيد صفر مع بقاء الأصناف والعملاء والموردين. بعد الجرد تدخل الكميات من زر «إدخال أرصدة الجرد» في جدول السنوات المحفوظة.')}
        <ul class="rollover-list">
          <li>لا تُحذف ولا تُنقل أي حركة أو مستند من السنة السابقة.</li>
          <li>ترقيم المستندات الداخلية يبدأ من ١ في السنة الجديدة.</li>
          <li>تظل السنة السابقة كاملة وقابلة للاستعراض، ويمكن تصدير أرصدتها إلى Excel.</li>
        </ul>
        <p class="foot-note">ستُؤخذ نسخة احتياطية كاملة تلقائياً قبل الترحيل. إذا تعذّرت النسخة يتوقف الترحيل دون أي تغيير. ويُحفظ سجل ترحيل دائم.</p>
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
        sourceYearId: (state.viewYear || {}).id,
        name: next.name,
        startDate: next.startDate,
        endDate: next.endDate,
        openingMode
      });
      toast(openingMode === 'zero'
        ? `تم فتح سنة ${result.name} برصيد صفر: ${SamDB.fmt(result.itemCount)} صنفاً و${SamDB.fmt(result.partyCount)} جهة. أدخل الآن أرصدة الجرد من زر «إدخال أرصدة الجرد».`
        : `تم ترحيل سنة ${result.name}: ${SamDB.fmt(result.itemCount)} صنفاً و${SamDB.fmt(result.partyCount)} جهة برصيد افتتاحي — دون أي تغيير في حركات السنة السابقة.`,
        'ok', 6500);
      await load();
      SamUI.bus.emit();
    } catch (error) {
      toast(`تعذّر الترحيل: ${error.message}`, 'bad', 6000);
    }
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
    const activate = event.target.closest('[data-fiscal-activate]');
    const edit = event.target.closest('[data-fiscal-edit]');
    const view = event.target.closest('[data-fiscal-view]');
    const stocktake = event.target.closest('[data-fiscal-stocktake]');
    const exp = event.target.closest('[data-fiscal-export]');
    if (stocktake) await openStocktake(stocktake.dataset.fiscalStocktake);
    if (exp) await exportYearBalances(exp.dataset.fiscalExport);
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
