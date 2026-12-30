/* =========================================================================
   Stocktake screen — the opening balances of the VIEWED fiscal year.

   · A «بدون أرصدة» year shows its counted stocktake rows and offers the
     editor (the same modal the fiscal screen uses) to change them — the
     stocktake document finally has a permanent home.
   · A carried year shows its opening balances read-only: they are derived
     from the ledger, not typed anywhere.
   · Follows the title-bar year selector like every other screen.
   ========================================================================= */
(function () {
  const { esc, toast } = SamUI;
  const state = { year: null, mode: '', rows: [] };
  const BUCKET_AR = { good: 'سليم', defect: 'تالف' };

  function paint() {
    const tb = document.querySelector('#stTbl tbody');
    if (!tb) return;
    tb.innerHTML = state.rows.map((r) => `<tr>
      <td><span class="mono">${esc(r.code)}</span> ${esc(r.name)}</td>
      <td>${esc(r.wh)}</td>
      <td>${esc(r.owner)}${r.party ? ` — ${esc(r.party)}` : ''}</td>
      <td>${esc(BUCKET_AR[r.bucket] || r.bucket)}</td>
      <td class="num qty"><bdi>${SamDB.fmt(r.qty)}</bdi> ${esc(r.unit || '')}</td>
    </tr>`).join('');
  }

  function setEmpty(html) {
    const node = document.getElementById('stEmpty');
    if (node) node.innerHTML = html || '';
    SamUI.toggleEmpty('stEmpty', !html);
  }

  async function load() {
    const sub = document.getElementById('stSub');
    const editBtn = document.getElementById('btnStEdit');
    const tb = document.querySelector('#stTbl tbody');
    if (tb) tb.innerHTML = '';
    state.rows = [];
    state.year = null;
    state.mode = '';
    try {
      const view = await SamDB.call('fiscalViewYear');
      const years = await SamDB.call('fiscalYearsList');
      const year = view && years.find((y) => Number(y.id) === Number(view.id));
      if (!year) {
        if (sub) sub.textContent = 'لا توجد سنة مالية بعد';
        if (editBtn) editBtn.style.display = 'none';
        setEmpty('لا توجد سنة مالية — أنشئها من شاشة «السنوات المالية» أولاً.');
        return;
      }
      state.year = year;

      if (year.openingMode === 'zero' && year.rolledAt) {
        /* «بدون أرصدة»: the counted stocktake IS the opening — editable */
        state.mode = 'stocktake';
        const data = await SamDB.call('fiscalStocktakeData', year.id);
        const itemMap = {};
        (data.items || []).forEach((i) => { itemMap[i.id] = i; });
        const whMap = {};
        (data.warehouses || []).forEach((w) => { whMap[w.id] = w; });
        state.rows = Object.keys(data.saved || {}).map((key) => {
          const [itemId, whId, bucket] = key.split(':').map(Number);
          const it = itemMap[itemId]; const wh = whMap[whId];
          return it && wh ? {
            code: it.code, name: it.name, unit: it.unit || '',
            wh: wh.name, bucket, qty: data.saved[key],
            owner: 'مخزون الشركة', party: ''
          } : null;
        }).filter(Boolean).sort((a, b) =>
          String(a.name).localeCompare(String(b.name), 'ar') || String(a.wh).localeCompare(String(b.wh), 'ar'));
        if (sub) sub.textContent = `سنة «${year.name}» (${year.startDate} ← ${year.endDate}) — أرصدة الجرد المدخلة في أول يوم منها`;
        if (editBtn) {
          editBtn.style.display = SamSession.can('fiscal', 'manage') ? '' : 'none';
          editBtn.dataset.year = String(year.id);
        }
        setEmpty(state.rows.length
          ? ''
          : 'لم تُدخل أرصدة جرد لهذه السنة بعد — اضغط «تعديل أرصدة الجرد» لإدخالها أو تعديلها.');
      } else {
        /* carried opening: derived from the ledger — read-only */
        state.mode = 'carry';
        const opening = await SamDB.call('fiscalYearOpeningBalances', year.id);
        state.rows = (opening || []).map((r) => ({
          code: r.itemCode, name: r.itemName, unit: r.unit || '',
          wh: r.warehouseName, bucket: r.bucket, qty: r.pieces,
          owner: r.isCustomer ? 'مادة عميل' : 'مخزون الشركة', party: r.partyName || ''
        }));
        if (sub) sub.textContent = `سنة «${year.name}» (${year.startDate} ← ${year.endDate}) — أرصدة افتتاحية منقولة («${year.openingMode === 'zero' ? 'بدون أرصدة' : 'بالأرصدة'}») للقراءة فقط`;
        if (editBtn) editBtn.style.display = 'none';
        setEmpty(state.rows.length ? '' : 'لا أرصدة افتتاحية لهذه السنة.');
      }
      paint();
    } catch (error) {
      toast(`تعذّر تحميل أرصدة الجرد: ${error.message}`, 'bad');
    }
  }

  document.getElementById('btnStEdit').addEventListener('click', async () => {
    if (!state.year || state.mode !== 'stocktake') return;
    /* the fiscal screen owns the editor — it prefills the saved counts,
       saves back into the same rows and offers «مسح» too */
    await window.SamFiscal.openStocktake(state.year.id);
    await load();
  });

  SamUI.bus.on(load);
  window.SamStocktake = { load };
})();
