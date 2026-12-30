'use strict';

/* =====================================================================
   التقرير اليومي — V4
     · صنف × مخزن: دخل اليوم والمتبقي، وإجمالي كل المخازن
     · the screen shows the live table; «فتح في نافذة» gives the same
       report inside the report window (Excel · Print · PDF)
     · one painting path serves both surfaces
   ===================================================================== */
(function () {
  const { el, icon, esc, toast, combo, printPreview, emptyState, toggleEmpty } = SamUI;

  const BUCKETS = [
    { key: 'good', label: 'سليم', on: true },
    { key: 'defect', label: 'تالف', on: false }
  ];

  /* =====================================================================
     الكراتين والأكياس — the packs of an item, for READING only:
     the accounting stays on the piece, the packs are only another way
     to say the same quantity («12 كيس + 12 حبة»). The switch lives in
     the same key the reports centre uses, so the customer finds it the
     same way on every screen — and it is remembered between openings.
     ===================================================================== */
  const PACKS_KEY = 'sam.packs.v1';
  const OPTIONS_KEY = 'sam.daily.options.v2';

  /** the customer's choice: on (the default) or off */
  function readPacks() {
    try {
      const v = window.localStorage.getItem(PACKS_KEY);
      return v === null ? true : v !== '0';
    } catch (e) { return true; }
  }
  function writePacks(on) {
    try { window.localStorage.setItem(PACKS_KEY, on ? '1' : '0'); }
    catch (e) { /* a blocked storage never breaks the report */ }
  }

  /** Display choices only: the backend always receives the complete report. */
  function readDailyOptions() {
    /* V13 — the default is the GRAND TOTAL ONLY: incoming/outgoing columns
       (and with them the per-unit breakdown) appear only when the customer
       ticks them. */
    const fallback = { showIncoming: false, showOutgoing: false, warehouseMode: 'detail', showOpening: true };
    try {
      const saved = JSON.parse(window.localStorage.getItem(OPTIONS_KEY) || 'null');
      if (!saved || typeof saved !== 'object') return fallback;
      return {
        showIncoming: saved.showIncoming === true,
        showOutgoing: saved.showOutgoing === true,
        showOpening: saved.showOpening !== false,
        warehouseMode: saved.warehouseMode === 'aggregate' || (!saved.warehouseMode && saved.itemTotalOnly === true)
          ? 'aggregate' : 'detail'
      };
    } catch (e) { return fallback; }
  }
  function writeDailyOptions() {
    try {
      window.localStorage.setItem(OPTIONS_KEY, JSON.stringify({
        showIncoming: state.showIncoming,
        showOutgoing: state.showOutgoing,
        showOpening: state.showOpening,
        warehouseMode: state.warehouseMode
      }));
    } catch (e) { /* a blocked storage never breaks the report */ }
  }

  const initialOptions = readDailyOptions();
  const state = {
    res: null,
    ran: false,
    whFilter: null,      // null = every warehouse
    showAll: false,      // show items with no movement and no balance
    includeCustomer: false,
    packs: readPacks(),  // show the cartons/bags columns (remembered)
    showGrand: true,     // the total of ALL the warehouses beside them
    showIncoming: initialOptions.showIncoming,
    showOutgoing: initialOptions.showOutgoing,
    showOpening: initialOptions.showOpening,
    warehouseMode: initialOptions.warehouseMode,
    from: SamUI.today(),
    to: SamUI.today(),
    fiscalYear: null,
    /* V9 — the new filters. Each holds SEVERAL choices; empty means «الكل» */
    kind: [],
    partyId: [],
    itemId: [],
    category: [],
    includeOpening: false,
    period: 'today',
    stockTotals: null,   // V35 — the shared وارد/صادر/متبقي payload
    win: null
  };

  /** Old callers used itemTotalOnly; keep it as a live alias, not a second truth. */
  Object.defineProperty(state, 'itemTotalOnly', {
    enumerable: true,
    get() { return state.warehouseMode === 'aggregate'; },
    set(on) { setWarehouseMode(on ? 'aggregate' : 'detail'); }
  });

  const MOVEMENTS = [
    { key: 'inQty', stateKey: 'showIncoming', label: 'وارد الفترة', totalLabel: 'وارد' },
    { key: 'outQty', stateKey: 'showOutgoing', label: 'صادر الفترة', totalLabel: 'صادر' },
    { key: 'balance', stateKey: null, label: 'المتبقي', totalLabel: 'المتبقي' }
  ];

  let whCombo = null;    // the screen's warehouse combo
  let winCombo = null;   // the window's warehouse combo
  let winNodes = null;   // the nodes of the window panel
  let winGen = 0;        // رقم النافذة الحالية — يمنع نافذة قديمة من تدمير حديثة
  const whRef = { items: [] }; // every known choice, even when the result is filtered

  /* ---------------- the items (the pack sizes live on them) ---------------- */
  const ref = { items: [], byId: {}, loaded: false };

  async function loadItems() {
    try {
      const items = await SamDB.call('listItems', '');
      ref.items = items || [];
      ref.byId = {};
      ref.items.forEach((i) => { ref.byId[i.id] = i; });
      ref.loaded = true;
    } catch (e) {
      /* a user without the items screen simply gets no packs — the report
         itself must not complain about it */
      if (!(e && e.denied)) toast(e && e.message ? e.message : String(e), 'bad');
    }
    /* the folder of the pictures — the item column carries them */
    await imagesDir();
    return ref;
  }

  /** the item of a row — its packs (how many pieces in a bag / carton) */
  function itemOf(id) { return ref.byId[id] || null; }

  /* =====================================================================
     The picture of the item — «الصورة بجانب اسم الصنف بدل الكود»:
       · the file lives in the data folder (with the database)
       · the renderer asks the main process for the folder and for the
         file link — exactly the way the items screen does it
       · an item WITHOUT a picture shows its name alone: no empty box,
         no broken image, nothing but the name
     ===================================================================== */
  const PIC_SCREEN = 13;   /* the picture in the report on the screen */
  const PIC_PRINT = 17;    /* the picture on the paper — a little bigger */
  const picState = { dir: '' };

  /** the folder of the pictures — known only after the first call */
  async function imagesDir() {
    if (picState.dir) return picState.dir;
    /* the shared helper of the app knows the folder too */
    try {
      const P = window.SamItemPic;
      if (P && typeof P.ensure === 'function') {
        const d = await P.ensure();
        if (d) { picState.dir = d; return picState.dir; }
      }
    } catch (e) { /* the shared helper is only a shortcut */ }
    const a = (window.sam && window.sam.app) ? window.sam.app : null;
    if (!a || !a.imagesDir) return '';
    try {
      const r = await a.imagesDir();
      picState.dir = (r && r.ok && r.dir) ? r.dir : '';
    } catch (e) { picState.dir = ''; }
    return picState.dir;
  }

  /** the link of the picture of an item ('' when the item has no picture) */
  function pictureUrl(item) {
    if (!item) return '';
    const name = String(item.image || '').trim();
    if (!name) return '';
    /* the items screen may already know the folder — take its answer */
    try {
      if (window.SamItems && typeof window.SamItems.pictureUrl === 'function') {
        const u = window.SamItems.pictureUrl(item);
        if (u) return u;
      }
    } catch (e) { /* the helper of the items screen is only a shortcut */ }
    if (!picState.dir) return '';
    const a = window.sam && window.sam.app;
    if (!a || !a.fileUrl) return '';
    try { return a.fileUrl(picState.dir + '/' + name); } catch (e) { return ''; }
  }

  /** the tiny picture that sits beside the name — nothing without a picture */
  function thumbHtml(item, size, print) {
    /* the shared helper of the app draws the same picture */
    try {
      const P = window.SamItemPic;
      if (P && typeof P.thumbHtml === 'function' && P.has(item)) {
        const html = P.thumbHtml(item, size, print);
        if (html) return html;
      }
    } catch (e) { /* the shared helper is only a shortcut */ }
    const url = pictureUrl(item);
    if (!url) return '';
    const px = Number(size) || PIC_SCREEN;
    const frame = print
      ? 'border:1px solid #cfd6e0;box-shadow:none;'
      : 'border:1px solid var(--line);box-shadow:0 1px 3px rgba(15,23,42,.14);';
    return `<img class="sam-pic" src="${esc(url)}" alt="" title="${esc(item.name || '')}"`
      + ` style="width:${px}px;height:${px}px;object-fit:contain;border-radius:6px;${frame}`
      + 'background:#f1f5f9;flex:none;align-self:center;vertical-align:middle;">';
  }

  /**
   * The cell of the item: the picture BESIDE the name, and the name DARK
   * and bold («اسم الصنف مميز وداكن»). The code is no longer a column of
   * its own — it stays as a small quiet hint beside the picture, so the
   * number is never lost.
   */
  function itemCellHtml(row, size, print) {
    const it = itemOf(row.itemId);
    const pic = it ? thumbHtml(it, size, print) : '';
    const code = row.itemCode
      ? `<span class="sam-item-code" style="font-size:${print ? '8pt' : '11px'};color:${print ? '#475467' : '#94a3b8'};font-weight:600;white-space:nowrap">${esc(row.itemCode)}</span>`
      : '';
    const ink = print ? '#101828' : 'var(--ink)';
    const pack = window.SamUnits && SamUnits.packBadge ? SamUnits.packBadge(it || row, print) : '';
    return `<span class="sam-item" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">`
      + code + pic
      + `<span class="sam-item-name" style="font-weight:800;color:${ink}">${esc(row.itemName || '')}</span>${pack}`
      + `</span>`;
  }

  /* ---------------- the packs (كراتين وأكياس) ---------------- */

  /** the kinds of packs, in the order they are shown */
  const PACK_KINDS = [
    { key: 'cartons', label: 'كرتون' },
    { key: 'bags', label: 'كيس' },
    { key: 'unit', label: 'وحدة الصنف' }
  ];

  /** the pack kinds this report really needs — only the ones the items use */
  function packKinds() {
    const res = state.res;
    if (!res) return [];
    const used = {};
    (res.rows || []).forEach((r) => {
      const it = itemOf(r.itemId);
      if (!it) return;
      SamUnits.unitsOf(it).forEach((u) => {
        if (!used[u.key]) used[u.key] = new Set();
        used[u.key].add(u.label);
      });
    });
    return PACK_KINDS.filter((k) => used[k.key]).map((k) => {
      const labels = [...used[k.key]];
      return { key: k.key, label: labels.length === 1 ? labels[0] : k.label };
    });
  }

  /** the packs of a quantity, written the way the customer counts them */
  function packText(item, key, pieces) {
    if (!item) return '';
    const u = SamUnits.unitsOf(item).find((x) => x.key === key);
    if (!u) return '';
    const q = Math.max(0, Math.round(SamDB.n(pieces)));
    const s = SamUnits.split(item, key, q);
    return SamUnits.describe(item, key, s.count, s.part);
  }

  /* ---------------- filters ---------------- */
  function activeBuckets() {
    return BUCKETS.filter((b) => b.on).map((b) => b.key);
  }

  /** the checkbox group (the screen's or the window's) */
  function paintBuckets(host) {
    if (!host) return;
    host.innerHTML = '';
    BUCKETS.forEach((b) => {
      const box = el('label', 'col-check bucket');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = b.on;
      cb.addEventListener('change', () => {
        b.on = cb.checked;
        run();
      });
      box.append(cb, el('span', '', esc(b.label)));
      host.appendChild(box);
    });
  }

  /** a plain switch row with a remembered choice */
  function optionRow(id, label, get, set) {
    const row = el('div', 'check-row');
    row.style.marginTop = '6px';
    const cb = el('input');
    cb.type = 'checkbox';
    cb.id = id;
    cb.checked = !!get();
    cb.addEventListener('change', () => { set(cb.checked); paint(); });
    row.append(cb, el('span', '', label));
    return row;
  }

  function movementOptionRows(prefix) {
    return [
      optionRow(`${prefix}Incoming`, 'إظهار الوارد',
        () => state.showIncoming, (v) => setMovement('showIncoming', v)),
      optionRow(`${prefix}Outgoing`, 'إظهار الصادر',
        () => state.showOutgoing, (v) => setMovement('showOutgoing', v))
    ];
  }

  /** The same explicit two-way choice on the main screen and report window. */
  function warehouseModeControl(id) {
    const wrap = el('div', 'daily-mode');
    wrap.style.marginTop = '10px';
    const label = el('div', '', 'طريقة عرض المخازن');
    label.style.fontSize = '12.5px';
    label.style.fontWeight = '800';
    label.style.color = 'var(--label-fg)';
    const seg = el('div', 'dr-seg');
    seg.id = id;
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'طريقة عرض المخازن');
    [
      { key: 'detail', label: 'تفصيل كل مخزن' },
      { key: 'aggregate', label: 'إجمالي المخازن' }
    ].forEach((mode) => {
      const button = el('button', '', mode.label);
      button.type = 'button';
      button.dataset.mode = mode.key;
      button.addEventListener('click', () => setWarehouseMode(mode.key));
      seg.appendChild(button);
    });
    const hint = el('div', 'dim');
    hint.dataset.modeHint = '1';
    hint.style.fontSize = '11.5px';
    hint.style.fontWeight = '600';
    hint.style.marginTop = '5px';
    wrap.append(label, seg, hint);
    return wrap;
  }

  function setMovement(key, on) {
    if (key !== 'showIncoming' && key !== 'showOutgoing') return;
    state[key] = !!on;
    writeDailyOptions();
    syncOptionInputs();
    paint();
  }

  function setWarehouseMode(mode) {
    state.warehouseMode = mode === 'aggregate' ? 'aggregate' : 'detail';
    writeDailyOptions();
    syncOptionInputs();
    paint();
  }

  function effectiveWarehouseMode() {
    return shownWarehouses().length > 1 ? state.warehouseMode : 'detail';
  }

  function syncOptionInputs() {
    ['dIncoming', 'dwIncoming'].forEach((id) => {
      const node = document.getElementById(id);
      if (node) node.checked = state.showIncoming;
    });
    ['dOutgoing', 'dwOutgoing'].forEach((id) => {
      const node = document.getElementById(id);
      if (node) node.checked = state.showOutgoing;
    });
    const multiple = shownWarehouses().length > 1;
    const mode = effectiveWarehouseMode();
    ['dWarehouseMode', 'dwWarehouseMode'].forEach((id) => {
      const host = document.getElementById(id);
      if (!host) return;
      host.querySelectorAll('[data-mode]').forEach((button) => {
        const on = button.dataset.mode === mode;
        button.classList.toggle('on', on);
        button.setAttribute('aria-pressed', on ? 'true' : 'false');
        button.disabled = !multiple;
      });
      const hint = host.parentElement && host.parentElement.querySelector('[data-mode-hint]');
      if (hint) hint.textContent = !multiple
        ? 'وضع الإجمالي متاح عند اختيار أكثر من مخزن — المخزن واحد يظهر بالتفصيل.'
        : mode === 'aggregate'
          ? `كل صنف يظهر مرة واحدة بإجمالي ${warehouseScopeLabel()}.`
          : 'كل مخزن تظهر كمياته في مجموعة مستقلة.';
    });
    ['dGrand', 'dwGrand'].forEach((id) => {
      const node = document.getElementById(id);
      if (!node) return;
      node.disabled = mode !== 'detail';
      node.checked = mode === 'detail' ? state.showGrand : true;
    });
  }

  /** the switch row — «إظهار الكراتين والأكياس» */
  function packsRow(id) {
    const row = el('div', 'check-row');
    row.style.marginTop = '6px';
    const cb = el('input');
    cb.type = 'checkbox';
    cb.id = id;
    cb.checked = state.packs;
    cb.addEventListener('change', () => setPacks(cb.checked));
    row.append(cb, el('span', '', 'إظهار الكراتين والأكياس'));
    return row;
  }

  /** the switch on every surface (the screen and the window) */
  function syncPacksInputs() {
    ['dPacks', 'dwPacks'].forEach((id) => {
      const n = document.getElementById(id);
      if (n) n.checked = state.packs;
    });
  }

  /** turn the packs on / off — the choice is remembered and shared */
  function setPacks(on) {
    state.packs = !!on;
    writePacks(state.packs);
    try { window.dispatchEvent(new CustomEvent('sam-packs-change', { detail: { on: state.packs } })); }
    catch (e) { /* an old runtime without the event still works */ }
    syncPacksInputs();
    paint();
  }

  /* =====================================================================
     V9 — more options, the same truth.
     The daily report takes the same filters as the document reports, every
     one of them with a visible «الكل», and the opening balance stays OUT
     of the period's movements until the customer asks for it.
     ===================================================================== */
  const D_PERIODS = [
    { key: 'today', label: 'اليوم' },
    { key: 'd7', label: 'آخر ٧ أيام' },
    { key: 'd30', label: 'آخر ٣٠ يوم' },
    { key: 'month', label: 'هذا الشهر' },
    { key: 'fiscal', label: 'السنة المالية' },
    { key: 'all', label: 'كل الفترات' }
  ];
  let dCombos = null;

  function isoDate(x) {
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  }
  function applyDailyPeriod(key) {
    if (key === 'fiscal' && !state.fiscalYear) {
      toast('أنشئ أو فعّل سنة مالية أولاً من شاشة السنوات المالية', 'warn');
      key = 'all';
    }
    state.period = key;
    const t = SamUI.today();
    const d = new Date();
    if (key === 'today') { state.from = t; state.to = t; }
    else if (key === 'd7') { d.setDate(d.getDate() - 6); state.from = isoDate(d); state.to = t; }
    else if (key === 'd30') { d.setDate(d.getDate() - 29); state.from = isoDate(d); state.to = t; }
    else if (key === 'month') { state.from = `${t.slice(0, 7)}-01`; state.to = t; }
    else if (key === 'fiscal') { state.from = state.fiscalYear.startDate; state.to = state.fiscalYear.endDate; }
    else { state.from = ''; state.to = ''; }
    const f = document.getElementById('dFrom'); const o = document.getElementById('dTo');
    if (f) f.value = state.from;
    if (o) o.value = state.to;
    paintDailyPeriods();
  }
  function paintDailyPeriods() {
    const host = document.getElementById('dPeriods');
    if (!host) return;
    host.innerHTML = '';
    D_PERIODS.filter((period) => period.key !== 'fiscal' || state.fiscalYear).forEach((p) => {
      const b = el('button', `dr-chip ${state.period === p.key ? 'on' : ''}`, esc(p.label));
      b.type = 'button';
      b.addEventListener('click', () => { applyDailyPeriod(p.key); run(); });
      host.appendChild(b);
    });
  }

  function initExtraFilters() {
    if (dCombos) return;
    const ALL = 'الكل';
    const mk = (id, key) => {
      const host = document.getElementById(id);
      if (!host) return null;
      const c = combo(host, {
        placeholder: 'الكل…', allLabel: ALL, multi: true, emptyText: 'لا توجد خيارات',
        onChange: (v) => { state[key] = v; run(); }
      });
      c.setValue(state[key] || null, false);
      return c;
    };
    dCombos = {
      kind: mk('dKind', 'kind'),
      party: mk('dParty', 'partyId'),
      item: mk('dItem', 'itemId'),
      category: mk('dCategory', 'category')
    };
    fillExtraCombos();
  }

  async function fillExtraCombos() {
    if (!dCombos) return;
    if (dCombos.kind && !dCombos.kind.items.length) {
      try {
        const kinds = await SamDB.call('DOC_KINDS');
        const opts = Object.entries(kinds || {}).map(([id, v]) => ({ id, label: (v && v.ar) || id }));
        opts.push({ id: 'opening', label: 'رصيد افتتاحي' });
        dCombos.kind.setItems(opts);
        dCombos.kind.setValue(state.kind || null, false);
      } catch (e) { /* a user without the permission still gets the report */ }
    }
    if (dCombos.party && !dCombos.party.items.length) {
      try {
        const ps = (await SamDB.call('listParties', '')) || [];
        dCombos.party.setItems(ps.map((p) => ({ id: p.id, label: p.name, code: p.phone || '' })));
        dCombos.party.setValue(state.partyId || null, false);
      } catch (e) { /* ignore */ }
    }
    if (dCombos.item) {
      dCombos.item.setItems(ref.items.map((i) => ({ id: i.id, label: i.name, code: i.code, sub: i.base_unit })));
      dCombos.item.setValue(state.itemId || null, false);
    }
    if (dCombos.category) {
      const cats = new Set();
      ref.items.forEach((i) => { const c = String(i.category || '').trim(); if (c) cats.add(c); });
      dCombos.category.setItems([...cats].sort((a, b) => a.localeCompare(b, 'ar')).map((c) => ({ id: c, label: c })));
      dCombos.category.setValue(state.category || null, false);
    }
  }

  /** V35 — the shared وارد/صادر/متبقي box: every unit AND every packing,
      always all three figures. «رصيد <date>» is the stock at the end of
      the chosen period; «المتبقي الحالي» is today. */
  function paintUnitTotals(host, layout) {
    if (!host) return;
    const view = layout || reportLayout();
    if (!view || !state.stockTotals || !window.SamReportTotals) {
      if (host) host.innerHTML = '';
      return;
    }
    host.innerHTML = SamReportTotals.cardsHtml(state.stockTotals, {
      title: 'الإجماليات — وارد · صادر · متبقي لكل وحدة',
      balanceHead: view.showAsOf ? view.asOfLabel : 'رصيد الفترة',
      showCurrent: true,
      showOpening: state.showOpening !== false,
      canToggle: true
    });
  }

  function initUi() {
    if (!whCombo) {
      whCombo = combo(document.getElementById('dWh'), {
        placeholder: 'كل المخازن…',
        allLabel: 'الكل',
        multi: true,
        emptyText: 'لا توجد مخازن',
        onChange: (v) => {
          state.whFilter = v;
          run();
        }
      });
      whCombo.setValue(null, false);
    }
    paintBuckets(document.getElementById('dBuckets'));
    /* the period: two dates, and either one runs the report again */
    const fromEl = document.getElementById('dFrom');
    const toEl = document.getElementById('dTo');
    if (fromEl) {
      if (!fromEl.value) fromEl.value = state.from;
      fromEl.addEventListener('change', () => {
        state.from = fromEl.value || state.from;
        state.period = 'custom';
        paintDailyPeriods();
        run();
      });
    }
    if (toEl) {
      if (!toEl.value) toEl.value = state.to;
      toEl.addEventListener('change', () => {
        state.to = toEl.value || state.to;
        state.period = 'custom';
        paintDailyPeriods();
        run();
      });
    }
    const allEl = document.getElementById('dAllItems');
    if (allEl) allEl.checked = state.showAll;
    const custEl = document.getElementById('dIncludeCustomer');
    if (custEl) custEl.checked = state.includeCustomer;
    /* the packs switch — the options card is part of the page, so the row
       is built here in the app's own look (the same check-row) */
    if (!document.getElementById('dPacks')) {
      const row = packsRow('dPacks');
      const opt = el('div');
      opt.append(
        optionRow('dGrand', 'إظهار إجمالي كل المخازن (حتى عند اختيار مخزن واحد)',
          () => state.showGrand, (v) => { state.showGrand = !!v; }),
        ...movementOptionRows('d'),
        warehouseModeControl('dWarehouseMode')
      );
      const cust = document.getElementById('dIncludeCustomer');
      const anchor = (cust && cust.parentElement) ? cust.parentElement : null;
      if (anchor) { anchor.insertAdjacentElement('afterend', row); row.insertAdjacentElement('afterend', opt); }
      else {
        const host = document.getElementById('dBuckets');
        if (host && host.parentElement) { host.parentElement.appendChild(row); host.parentElement.appendChild(opt); }
      }
    }
    syncPacksInputs();
    syncOptionInputs();
    /* V9 — the opening switch, the period chips and the new filters */
    const openEl = document.getElementById('dOpening');
    if (openEl) {
      openEl.checked = state.includeOpening;
      if (!openEl.dataset.wired) {
        openEl.dataset.wired = '1';
        openEl.addEventListener('change', () => { state.includeOpening = openEl.checked; run(); });
      }
    }
    paintDailyPeriods();
    initExtraFilters();
  }

  /* ---------------- run ---------------- */
  async function run() {
    const buckets = activeBuckets();
    if (!buckets.length) return toast('حدّد حالة واحدة على الأقل (سليم / تالف)', 'warn');
    /* the folder of the pictures — it is read in the background, so the
       report itself is never delayed by it */
    const picsReady = picState.dir ? null : imagesDir();
    /* the pack sizes live on the items — they are read in the background, so
       the report itself is never delayed by them */
    const needsItems = !ref.loaded;
    const itemsReady = needsItems ? loadItems() : null;
    const allPeriods = state.period === 'all' && !state.from && !state.to;
    /* V35 — the same وارد/صادر/متبقي box the document reports carry, read
       from the ledger with the daily report's own filters */
    const kindList = Array.isArray(state.kind) ? state.kind : (state.kind ? [state.kind] : []);
    const totalsFilters = {
      dateFrom: allPeriods ? '' : state.from,
      dateTo: allPeriods ? '' : state.to,
      buckets,
      includeCustomer: state.includeCustomer,
      docTypes: kindList,
      partyId: state.partyId || [],
      itemId: state.itemId || [],
      category: state.category || [],
      warehouseId: state.whFilter || [],
      includeOpening: state.includeOpening
    };
    let res;
    let stockTotals = null;
    try {
      [res, stockTotals] = await Promise.all([
        SamDB.call('dailyReport', {
          dateFrom: state.from,
          dateTo: state.to,
          allPeriods,
          buckets,
          includeCustomer: state.includeCustomer,
          /* V9 — the same filters as the document reports, and the opening
             stays out of the period's movements unless it is asked for */
          kind: state.kind || [],
          partyId: state.partyId || [],
          itemId: state.itemId || [],
          category: state.category || [],
          warehouseId: state.whFilter || [],
          includeOpening: state.includeOpening
        }),
        SamDB.call('stockTotals', totalsFilters).catch(() => null)
      ]);
    } catch (e) { return toast(e.message, 'bad'); }
    state.stockTotals = stockTotals;

    state.res = res;
    state.ran = true;

    // Keep every known warehouse in the picker. A filtered dailyReport only
    // returns the selected warehouses; replacing the list with that subset
    // makes it impossible to add a second warehouse afterwards.
    const whs = (res.warehouses || []).map((w) => ({ id: w.id, label: w.name, code: w.code }));
    const byId = new Map(whRef.items.map((w) => [w.id, w]));
    whs.forEach((w) => byId.set(w.id, w));
    whRef.items = [...byId.values()];
    if (whCombo) {
      whCombo.setItems(whRef.items);
      whCombo.setValue(state.whFilter, false);
    }
    if (winCombo) {
      winCombo.setItems(whRef.items);
      winCombo.setValue(state.whFilter, false);
    }

    paint();
    fillExtraCombos();
    /* when the items arrive, the packs of the items join the table */
    if (itemsReady) {
      itemsReady.then(() => {
        if (state.res === res) { paint(); fillExtraCombos(); }
      });
    }
    /* when the folder of the pictures arrives, the pictures join the table */
    if (picsReady) {
      picsReady.then(() => {
        if (state.res === res) paint();
      });
    }
    toast(`تقرير ${periodLabel(res)}: ${SamDB.fmt(visibleRows().length)} صنف · المتبقي ${grandWarehouseLabel()} ${SamDB.fmt(res.grand.balance)}`, 'ok');
  }

  /** the period in one line: «2026-11-01 → 2026-11-13» or just the day */
  function periodLabel(res) {
    if (!res) return '';
    if (res.period === 'all') return 'كل الفترات';
    const from = res.from || res.date;
    const to = res.to || res.date;
    return from === to ? from : `${from} → ${to}`;
  }

  /** the warehouses this report shows (all of them, or the one picked) */
  function shownWarehouses() {
    const res = state.res;
    if (!res) return [];
    const all = res.warehouses || [];
    const sel = Array.isArray(state.whFilter) ? state.whFilter : (state.whFilter ? [state.whFilter] : []);
    if (!sel.length) return all;
    return all.filter((w) => sel.includes(w.id));
  }

  function warehouseScopeLabel() {
    const sel = Array.isArray(state.whFilter) ? state.whFilter : (state.whFilter ? [state.whFilter] : []);
    const count = new Set(sel).size;
    if (!count) return 'كل المخازن';
    return count === 1 ? 'المخزن المختار' : `المخازن المحددة (${count})`;
  }
  function grandWarehouseLabel() {
    return `إجمالي ${warehouseScopeLabel()}`;
  }

  /** rows worth showing: an item that MOVED in the period.
      V9 — the customer asked for it in so many words: «ولا اريد اي صنف يظهر
      اذا لم يتحرك في الفتره المحددة». A balance alone is not a movement, so
      an item that only sits in the warehouse stays out until he ticks
      «إظهار كل الأصناف» — the choice is his, and it is remembered. */
  function visibleRows() {
    const res = state.res;
    if (!res) return [];
    const whs = shownWarehouses();
    if (state.showAll) return res.rows;
    return res.rows.filter((r) => whs.some((w) => {
      const c = r.cells[w.id] || {};
      return SamDB.n(c.inQty) || SamDB.n(c.outQty);
    }));
  }

  /* ---------------- painting (one path for both surfaces) ---------------- */
  function activeMovements() {
    return MOVEMENTS.filter((m) => !m.stateKey || state[m.stateKey]);
  }

  /** One projection feeds the screen, paper, direct PDF and Excel. */
  function reportLayout() {
    const res = state.res;
    if (!res) return null;
    const whs = shownWarehouses();
    const totals = { inQty: 0, outQty: 0, balance: 0, balanceAtDate: 0, opening: 0 };
    whs.forEach((w) => {
      const values = res.warehouseTotals[w.id] || {};
      MOVEMENTS.forEach((m) => { totals[m.key] += SamDB.n(values[m.key]); });
      totals.balanceAtDate += SamDB.n(values.balanceAtDate);
      totals.opening += SamDB.n(values.opening);
    });
    const perWarehouse = effectiveWarehouseMode() === 'detail';
    const kinds = packKinds();
    const asOfDate = res.asOfDate || '';
    const asOf = asOfDate || res.to || res.date;
    return {
      res,
      whs,
      rows: visibleRows(),
      kinds,
      packsOn: state.packs && kinds.length > 0,
      perWarehouse,
      withGrand: perWarehouse ? state.showGrand : true,
      grandLabel: grandWarehouseLabel(),
      scopeLabel: warehouseScopeLabel(),
      showAsOf: !!asOfDate,
      asOfLabel: asOfDate ? `رصيد ${asOfDate}` : 'الرصيد حتى الآن',
      movements: activeMovements(),
      totals
    };
  }

  /** The as-of-date balance sits immediately BEFORE the current «المتبقي». */
  function asOfCell(values, print, bold) {
    const v = SamDB.n(values.balanceAtDate);
    const num = SamDB.fmt(v);
    return `<td class="num qty${v < 0 ? ' minus' : ''}">${bold && !print ? `<b>${num}</b>` : num}</td>`;
  }
  function movementHeadCells(layout, total, print) {
    return layout.movements.map((m) => {
      const width = print ? '' : ` style="width:${total ? 104 : 96}px"`;
      const th = `<th${width}>${total ? m.totalLabel : m.label}</th>`;
      return total && m.key === 'balance' && layout.showAsOf
        ? `<th${width}>${esc(layout.asOfLabel)}</th>${th}` : th;
    }).join('');
  }

  function movementCells(values, layout, print, grand, withAsOf) {
    return layout.movements.map((m) => {
      const value = SamDB.n(values[m.key]);
      if (m.key === 'balance') {
        const number = SamDB.fmt(value);
        return ((grand || withAsOf) && layout.showAsOf ? asOfCell(values, print, false) : '')
          + `<td class="num qty${value < 0 ? ' minus' : ''}">${grand && !print ? `<b>${number}</b>` : number}</td>`;
      }
      const tone = m.key === 'inQty' ? 'plus' : 'minus';
      return `<td class="num ${value ? `qty ${tone}` : 'dim'}">${!print && !value ? '—' : SamDB.fmt(value)}</td>`;
    }).join('');
  }

  function packCells(item, pieces, layout) {
    if (!layout.packsOn) return '';
    return layout.kinds.map((k) => {
      const text = packText(item, k.key, pieces);
      return `<td class="pack">${text ? esc(text) : '—'}</td>`;
    }).join('');
  }

  function tableHead(layout, print) {
    const packCols = layout.packsOn ? layout.kinds.length : 0;
    const whSpan = layout.movements.length + packCols;
    const grandExtra = layout.showAsOf && layout.movements.some((m) => m.key === 'balance') ? 1 : 0;
    const itemStyle = print ? ' style="width:132px"' : ' style="min-width:170px"';
    const unitStyle = print ? '' : ' style="width:74px"';
    const head1 = `<th rowspan="2"${itemStyle}>الصنف</th><th rowspan="2"${unitStyle}>الوحدة</th>`
      + (layout.perWarehouse ? layout.whs.map((w) => `<th colspan="${whSpan}" class="grp">${esc(w.name)}${!print && w.location ? ` — ${esc(w.location)}` : ''}</th>`).join('') : '')
      + (layout.withGrand ? `<th colspan="${layout.movements.length + grandExtra}" class="grp">${esc(layout.grandLabel)}</th>` : '')
      + (layout.packsOn ? `<th colspan="${layout.kinds.length}" class="grp">الكراتين والأكياس</th>` : '');
    const packsHead = () => layout.packsOn ? layout.kinds.map((k) => `<th${print ? '' : ' style="width:118px"'}>${esc(k.label)}</th>`).join('') : '';
    const head2 = (layout.perWarehouse ? layout.whs.map(() => movementHeadCells(layout, false, print) + packsHead()).join('') : '')
      + (layout.withGrand ? movementHeadCells(layout, true, print) : '') + packsHead();
    return { head1, head2 };
  }

  function tableBody(layout, print) {
    return layout.rows.map((r) => {
      const item = itemOf(r.itemId);
      const cells = layout.perWarehouse ? layout.whs.map((w) => {
        const values = r.cells[w.id] || {};
        return movementCells(values, layout, print, false) + packCells(item, values.balance, layout);
      }).join('') : '';
      const grandValues = { inQty: r.totalIn, outQty: r.totalOut, balance: r.totalBalance, balanceAtDate: r.totalBalanceAtDate };
      const grand = layout.withGrand ? movementCells(grandValues, layout, print, true) : '';
      const unit = print ? esc(r.baseUnit) : `<span class="unit-chip">${esc(r.baseUnit)}</span>`;
      return `<tr><td class="sam-item-cell">${itemCellHtml(r, print ? PIC_PRINT : PIC_SCREEN, print)}</td>`
        + `<td${print ? '' : ' class="center"'}>${unit}</td>${cells}${grand}${packCells(item, r.totalBalance, layout)}</tr>`;
    }).join('');
  }

  function summaryTable(layout, print) {
    const sums = layout.perWarehouse ? layout.whs.map((w) => {
      const values = resValues(layout.res, w.id);
      return `<tr><td><b>${esc(w.name)}</b>${!print && w.location ? ` <span class="dim">— ${esc(w.location)}</span>` : ''}</td>`
        + movementCells(values, layout, print, false, true) + '</tr>';
    }).join('') : '';
    const grand = `<tr class="tot-row"><td><b>${esc(layout.grandLabel)}</b></td>`
      + movementCells(layout.totals, layout, print, true) + '</tr>';
    return `<thead><tr><th>${layout.perWarehouse ? 'المخزن' : 'الإجمالي'}</th>`
      + movementHeadCells(layout, true, print) + '</tr></thead>'
      + `<tbody>${sums}${grand}</tbody>`;
  }

  function resValues(res, warehouseId) {
    return res.warehouseTotals[warehouseId] || {};
  }

  function emptyHint(layout) {
    const parts = ['غيّر الفترة أو أظهر كل الأصناف. «المتبقي» يحسب من كل الحركات'];
    if (layout && layout.showAsOf) parts.push(`و«${layout.asOfLabel}» من الحركات حتى نهاية التاريخ المختار`);
    if (state.showIncoming) parts.push('و«وارد الفترة» من حركات الفترة فقط');
    if (state.showOutgoing) parts.push('و«صادر الفترة» من حركات الفترة فقط');
    return parts.join('، ') + '.';
  }

  function paintStaticLabels(layout) {
    const labels = activeMovements().map((m) => m.totalLabel).join(' و');
    const scope = layout && layout.perWarehouse ? 'كل مخزن' : 'لكل صنف';
    const summary = `${labels} ${scope}${layout ? ` — ${periodLabel(layout.res)}` : ''}`;
    const subtitle = document.querySelector('#v-daily .view-head .sub');
    if (subtitle) subtitle.textContent = summary;
    const windowSubtitle = state.win && state.win.overlay && state.win.overlay.querySelector('.rw-sub');
    if (windowSubtitle) windowSubtitle.textContent = summary;
    const badge = document.querySelector('#dailyTbl')?.closest('.card')?.querySelector('.badge');
    if (badge) badge.textContent = activeMovements().map((m) => m.totalLabel).join(' · ');
    const tableTitle = document.querySelector('#dailyTbl')?.closest('.card')?.querySelector('h3');
    if (tableTitle) tableTitle.textContent = layout && !layout.perWarehouse ? 'الصنف × إجمالي المخازن' : 'الصنف × المخزن';
    const summaryTitle = document.querySelector('#dailySumTbl')?.closest('.card')?.querySelector('h3');
    if (summaryTitle) summaryTitle.textContent = layout && !layout.perWarehouse ? 'إجمالي المخازن' : 'ملخص المخازن وإجماليها';
    const note = document.querySelector('#v-daily > .foot-note');
    if (note) {
      const parts = [layout && layout.showAsOf
        ? `«${layout.asOfLabel}» هو إجمالي ما كان متبقياً في المخازن حتى نهاية التاريخ المختار، و«المتبقي» هو الرصيد الحالي بعد كل الحركات`
        : '«المتبقي» رصيد الصنف بعد كل الحركات'];
      if (state.showIncoming) parts.push('«وارد الفترة» من حركات الفترة فقط');
      if (state.showOutgoing) parts.push('«صادر الفترة» من حركات الفترة فقط');
      parts.push(layout && layout.perWarehouse ? `المجموع في أسفل كل مخزن، والصف الأخير هو ${layout.grandLabel}` : `كل صنف يظهر مرة واحدة بإجمالي ${warehouseScopeLabel()}`);
      note.textContent = parts.join('، ') + '.';
    }
  }

  function paint() {
    syncOptionInputs();
    const layout = reportLayout();
    paintStaticLabels(layout);
    if (!layout) return;
    const screen = {
      kpis: document.getElementById('dailyKpis'),
      tbl: document.getElementById('dailyTbl'),
      sumTbl: document.getElementById('dailySumTbl'),
      foot: document.getElementById('dailyFoot'),
      units: document.getElementById('dUnitTotals'),
      empty: document.getElementById('dailyEmpty')
    };
    paintInto(screen, layout);
    if (winNodes) paintInto(winNodes, layout);
  }

  function paintInto(t, layout) {
    const { res, rows, totals } = layout;
    if (!t.tbl) return;
    const head = tableHead(layout, false);
    t.tbl.innerHTML = `<thead><tr>${head.head1}</tr><tr>${head.head2}</tr></thead>`
      + `<tbody>${tableBody(layout, false)}</tbody>`;
    if (t.sumTbl) t.sumTbl.innerHTML = summaryTable(layout, false);

    if (t.kpis) {
      const balance = `<div class="kpi gold tone-produce"><span class="t3d tone-produce"><svg class="ic"><use href="#i-archive-box"/></svg></span>
        <span class="k-top">إجمالي المتبقي في ${esc(layout.scopeLabel)}</span><span class="k-val">${SamDB.fmt(totals.balance)}</span>
        <span class="k-note">${layout.showAsOf ? `${esc(layout.asOfLabel)}: ${SamDB.fmt(totals.balanceAtDate)} · ` : ''}المتبقي الحالي ${SamDB.fmt(totals.balance)}</span></div>`;
      const incoming = state.showIncoming ? `<div class="kpi tone-gin"><span class="t3d tone-gin"><svg class="ic"><use href="#i-in"/></svg></span>
        <span class="k-top">وارد الفترة</span><span class="k-val">${SamDB.fmt(totals.inQty)}</span>
        <span class="k-note">وارد من ${esc(periodLabel(res))}</span></div>` : '';
      const outgoing = state.showOutgoing ? `<div class="kpi tone-gout"><span class="t3d tone-gout"><svg class="ic"><use href="#i-out"/></svg></span>
        <span class="k-top">صادر الفترة</span><span class="k-val">${SamDB.fmt(totals.outQty)}</span>
        <span class="k-note">خروج من ${esc(periodLabel(res))}</span></div>` : '';
      const items = `<div class="kpi tone-move"><span class="t3d tone-move"><svg class="ic"><use href="#i-box"/></svg></span>
        <span class="k-top">الأصناف</span><span class="k-val">${SamDB.fmt(rows.length)}</span>
        <span class="k-note">${esc((res.bucketLabels || []).join(' + '))}</span></div>`;
      t.kpis.innerHTML = balance + incoming + outgoing + items;
    }

    if (t.foot) {
      t.foot.innerHTML = `<span>عدد الأصناف: <b>${SamDB.fmt(rows.length)}</b></span>`
        + (layout.showAsOf ? `<span>${esc(layout.asOfLabel)}: <b>${SamDB.fmt(totals.balanceAtDate)}</b></span>` : '')
        + `<span>إجمالي المتبقي الحالي: <b class="big">${SamDB.fmt(totals.balance)}</b></span>`
        + (state.showIncoming ? `<span>وارد الفترة: <b>${SamDB.fmt(totals.inQty)}</b></span>` : '')
        + (state.showOutgoing ? `<span>صادر الفترة: <b>${SamDB.fmt(totals.outQty)}</b></span>` : '')
        + `<span class="dim">الوحدة: ${esc([...new Set(rows.map((r) => r.baseUnit))].join(' / ') || '—')}</span>`
        + (layout.packsOn ? '<span class="dim">الكراتين والأكياس: قراءة فقط — الحسبة على الحبة</span>' : '');
    }
    paintUnitTotals(t.units, layout);

    const hasRows = rows.length > 0;
    emptyState(t.empty, {
      icon: 'i-chart',
      title: hasRows ? '' : 'لا توجد أصناف في هذا التقرير',
      hint: hasRows ? '' : emptyHint(layout)
    });
    toggleEmpty(t.empty, hasRows);
  }

  /* ---------------- the print sheet ---------------- */
  /** V35 — the same shared box on paper: units AND packings, وارد/صادر/
      رصيد-التاريخ/المتبقي-الحالي. Ampoules are never added to covers. */
  function unitTotalsBlock(layout) {
    if (!state.stockTotals || !window.SamReportTotals) return '';
    return SamReportTotals.tableHtml(state.stockTotals, {
      title: 'الإجماليات — وارد · صادر · متبقي لكل وحدة',
      balanceHead: layout && layout.showAsOf ? layout.asOfLabel : 'رصيد الفترة',
      showCurrent: true,
      showOpening: state.showOpening !== false
    });
  }

  function sheetOpts() {
    const layout = reportLayout();
    if (!layout) return null;
    const { res, rows, totals } = layout;
    const head = tableHead(layout, true);
    const labels = layout.movements.map((m) => m.totalLabel).join(' و');
    return {
      title: 'التقرير اليومي',
      subtitle: `${labels} ${layout.perWarehouse ? 'كل مخزن' : 'لكل صنف'} — ${periodLabel(res)}`,
      docRef: `DR-${res.period === 'all' ? 'all' : (res.from || res.date)}`,
      docRefLabel: 'رقم التقرير',
      head: [
        { k: 'الفترة', v: periodLabel(res) },
        { k: 'الحالات', v: (res.bucketLabels || []).join(' + ') },
        { k: 'عدد الأصناف', v: SamDB.fmt(rows.length) },
        ...(layout.showAsOf ? [{ k: layout.asOfLabel, v: SamDB.fmt(totals.balanceAtDate) }] : []),
        { k: 'إجمالي المتبقي الحالي', v: SamDB.fmt(totals.balance) }
      ],
      bodyHtml: `
        <table class="tbl" style="font-size:8.5pt;width:100%;table-layout:fixed">
          <thead><tr>${head.head1}</tr><tr>${head.head2}</tr></thead>
          <tbody>${tableBody(layout, true)}</tbody>
        </table>
        <div style="margin-top:5mm"><b>${layout.perWarehouse ? 'ملخص المخازن' : 'ملخص إجمالي المخازن'}</b>
          <table class="tbl" style="font-size:9pt">${summaryTable(layout, true)}</table>
        </div>${unitTotalsBlock(layout)}`,
      dense: true,
      landscape: true,
      footer: 'SAM Management System — التقرير اليومي (الكميات بالوحدة الأساسية لكل صنف)'
        + (layout.packsOn ? ' · الكراتين والأكياس قراءة فقط' : ''),
      /* a report is not a document — nobody signs a report */
      kind: 'report'
    };
  }

  function printDaily() {
    if (!state.res) return toast('شغّل التقرير أولاً', 'bad');
    printPreview(sheetOpts());
  }

  async function exportPdf() {
    if (!state.res) return toast('شغّل التقرير أولاً', 'bad');
    const node = SamUI.sheet(sheetOpts());
    const r = await SamUI.exportPdf(node, {
      landscape: true,
      fileName: `SAM-Daily-${state.res.period === 'all' ? 'all' : (state.res.from || state.res.date)}.pdf`
    });
    if (r && r.ok) toast(`تم حفظ الملف: ${r.path}`, 'ok', 5200);
    else if (r && !r.canceled) toast(r.error || 'تعذّر حفظ الملف', 'bad');
  }

  /* ---------------- real xlsx export ---------------- */

  /** the workbook of the daily report — the export and the checks share it */
  function excelSpec() {
    const layout = reportLayout();
    if (!layout) return null;
    const { res, rows, totals } = layout;
    const suffix = { inQty: 'in', outQty: 'out', balance: 'bal' };
    const totalKey = { inQty: 'allIn', outQty: 'allOut', balance: 'total' };
    const columns = [
      /* a cell of Excel cannot carry the picture — the CODE stays here,
         right beside the name */
      { header: 'كود الصنف', key: 'code' },
      { header: 'اسم الصنف', key: 'name', bold: true },
      { header: 'الوحدة', key: 'unit' }
    ];
    if (layout.perWarehouse) layout.whs.forEach((w) => {
      layout.movements.forEach((m) => columns.push({
        header: `${w.name} — ${m.label}`, key: `w${w.id}${suffix[m.key]}`, num: true, fmt: '#,##0'
      }));
      if (layout.packsOn) layout.kinds.forEach((k) => columns.push({
        header: `${w.name} — ${k.label}`, key: `w${w.id}pack_${k.key}`
      }));
    });
    if (layout.withGrand) layout.movements.forEach((m) => {
      if (m.key === 'balance' && layout.showAsOf) columns.push({
        header: `${layout.scopeLabel} — ${layout.asOfLabel}`, key: 'allBalanceAtDate', num: true, fmt: '#,##0'
      });
      columns.push({
        header: `${layout.scopeLabel} — ${m.totalLabel}`, key: totalKey[m.key], num: true, fmt: '#,##0'
      });
    });
    if (layout.packsOn) layout.kinds.forEach((k) => columns.push({
      header: `الكراتين والأكياس — ${k.label}`, key: `pack_${k.key}`
    }));

    const data = rows.map((r) => {
      const item = itemOf(r.itemId);
      const values = { code: r.itemCode, name: r.itemName, unit: r.baseUnit };
      if (layout.perWarehouse) layout.whs.forEach((w) => {
        const cell = r.cells[w.id] || {};
        layout.movements.forEach((m) => { values[`w${w.id}${suffix[m.key]}`] = SamDB.n(cell[m.key]); });
        if (layout.packsOn) layout.kinds.forEach((k) => {
          values[`w${w.id}pack_${k.key}`] = packText(item, k.key, cell.balance);
        });
      });
      if (layout.withGrand) layout.movements.forEach((m) => {
        if (m.key === 'balance') values.allBalanceAtDate = SamDB.n(r.totalBalanceAtDate);
        values[totalKey[m.key]] = SamDB.n(m.key === 'inQty' ? r.totalIn : m.key === 'outQty' ? r.totalOut : r.totalBalance);
      });
      if (layout.packsOn) layout.kinds.forEach((k) => {
        values[`pack_${k.key}`] = packText(item, k.key, r.totalBalance);
      });
      return values;
    });

    const excelTotals = [];
    if (layout.perWarehouse) layout.whs.forEach((w) => {
      const warehouse = resValues(res, w.id);
      layout.movements.forEach((m) => excelTotals.push({ key: `w${w.id}${suffix[m.key]}`, value: SamDB.n(warehouse[m.key]) }));
    });
    if (layout.withGrand) {
      if (layout.showAsOf) excelTotals.push({ key: 'allBalanceAtDate', value: totals.balanceAtDate });
      layout.movements.forEach((m) => {
        excelTotals.push({ key: totalKey[m.key], value: totals[m.key] });
      });
    }

    return {
      fileName: `SAM-Daily-${res.period === 'all' ? 'all' : (res.from || res.date)}.xlsx`,
      sheetName: 'التقرير اليومي',
      title: 'التقرير اليومي',
      subtitle: `SAM Management System — ${SamUI.WATERMARK}`,
      meta: [
        ['الفترة', periodLabel(res)],
        ['الحالات', (res.bucketLabels || []).join(' + ')],
        ['المخازن', layout.whs.map((w) => w.name).join(' · ')],
        ['طريقة العرض', layout.perWarehouse ? 'تفصيل كل مخزن' : 'إجمالي المخازن'],
        ['عدد الأصناف', SamDB.fmt(rows.length)],
        ...(layout.showAsOf ? [[`${layout.scopeLabel} — ${layout.asOfLabel}`, SamDB.fmt(totals.balanceAtDate)]] : []),
        [`إجمالي المتبقي الحالي في ${layout.scopeLabel}`, SamDB.fmt(totals.balance)],
        /* V9 — the same per-unit totals the screen and the paper carry */
        ...((res.totalsByUnit || []).map((u) => [`إجمالي ${u.unit} — متبقي`, SamDB.fmt(u.balance)])),
        /* V35 — plus every unit AND packing's وارد/صادر/متبقي */
        ...(window.SamReportTotals ? SamReportTotals.metaRows(state.stockTotals, { showCurrent: true, showOpening: state.showOpening !== false }) : [])
      ],
      columns,
      rows: data,
      totals: excelTotals
    };
  }

  async function exportExcel() {
    const spec = excelSpec();
    if (!spec) return toast('شغّل التقرير أولاً', 'bad');
    const out = await sam.app.saveXlsx(spec);
    if (out && out.ok) {
      toast(`تم حفظ ملف Excel: ${out.data.path} (${SamDB.fmt(out.data.rows)} سطر)`, 'ok', 5600);
      sam.app.openPath(out.data.path.replace(/[\\/][^\\/]+$/, ''));
    } else if (out && !out.canceled) {
      toast(out.error || 'تعذّر حفظ الملف', 'bad', 5200);
    }
  }
  /* ---------------- the report window ---------------- */
  function buildWindowPanel() {
    const wrap = el('div', 'rw-stack');

    /* --- filters --- */
    const panel = el('div', 'rw-panel');
    const r1 = el('div', 'rw-frow rw-f-period');
    r1.innerHTML = `<div class="rw-flabel">${SamUI.plate('rw-fic', 'i-calendar', null, 'xs')}<span>التاريخ</span></div>`;
    const b1 = el('div', 'rw-fbody rw-dates');
    b1.innerHTML = `<label class="field"><span>من تاريخ</span><input type="date" id="dwFrom" class="input" /></label>
      <label class="field"><span>إلى تاريخ</span><input type="date" id="dwTo" class="input" /></label>
      <div class="field"><span>المخزن</span><div id="dwWh"></div></div>`;
    r1.appendChild(b1);

    const r2 = el('div', 'rw-frow rw-f-state');
    r2.innerHTML = `<div class="rw-flabel">${SamUI.plate('rw-fic', 'i-box', null, 'xs')}<span>الحالة</span></div>`;
    const b2 = el('div', 'rw-fbody rw-state');
    b2.innerHTML = `<div class="rw-chips" id="dwBuckets"></div>
      <label class="col-check"><input type="checkbox" id="dwAll" /><span>إظهار كل الأصناف</span></label>
      <label class="col-check"><input type="checkbox" id="dwCust" /><span>ضمّ مادة العملاء</span></label>
      <label class="col-check"><input type="checkbox" id="dwPacks" /><span>إظهار الكراتين والأكياس</span></label>`;
    r2.appendChild(b2);

    const r3 = el('div', 'rw-frow');
    r3.innerHTML = `<div class="rw-flabel">${SamUI.plate('rw-fic', 'i-chart', null, 'xs')}<span>خيارات العرض</span></div>`;
    const b3 = el('div', 'rw-fbody');
    b3.style.flexDirection = 'column';
    b3.style.alignItems = 'stretch';
    b3.append(
      optionRow('dwGrand', 'إظهار إجمالي كل المخازن (حتى عند اختيار مخزن واحد)',
        () => state.showGrand, (v) => { state.showGrand = !!v; }),
      ...movementOptionRows('dw'),
      warehouseModeControl('dwWarehouseMode')
    );
    r3.appendChild(b3);
    panel.append(r1, r2, r3);
    wrap.appendChild(panel);

    /* --- KPIs --- */
    const kpis = el('div', 'kpi-row');
    kpis.id = 'dwKpis';
    wrap.appendChild(kpis);

    /* --- the table --- */
    const card = el('div', 'rw-pbody');
    card.innerHTML = `<div class="tbl-wrap tall"><table class="tbl" id="dwTbl"></table></div>
      <div class="empty" id="dwEmpty"></div>
      <div class="report-foot" id="dwFoot"></div>
      <div class="dr-totals" id="dwUnitTotals" style="margin-top:10px"></div>`;
    wrap.appendChild(card);

    /* --- the per-warehouse summary --- */
    const sum = el('div', 'rw-pbody');
    sum.innerHTML = `<div class="tbl-wrap"><table class="tbl" id="dwSumTbl"></table></div>`;
    wrap.appendChild(sum);

    const nodes = {
      node: wrap,
      kpis,
      tbl: card.querySelector('#dwTbl'),
      sumTbl: sum.querySelector('#dwSumTbl'),
      foot: card.querySelector('#dwFoot'),
      units: card.querySelector('#dwUnitTotals'),
      empty: card.querySelector('#dwEmpty')
    };
    winNodes = nodes;
    return nodes;
  }

  function openWindow() {
    const gen = ++winGen;
    const nodes = buildWindowPanel();

    state.win = SamReportWindow.open({
      title: 'التقرير اليومي',
      subtitle: 'ما دخل اليوم في كل مخزن وما هو المتبقي فيه',
      icon: 'i-day',
      render: () => nodes.node,
      actions: (api) => [
        { label: 'تصدير Excel', icon: 'i-archive', kind: 'btn-ghost', onClick: () => exportExcel() },
        { label: 'طباعة / معاينة', icon: 'i-print', kind: 'btn-ghost', onClick: () => printDaily() },
        { label: 'تصدير PDF', icon: 'i-clipboard', kind: 'btn-primary', onClick: () => exportPdf() },
        { label: 'إغلاق', icon: 'i-x', kind: 'btn-ghost', onClick: () => api.close() }
      ],
      onClose: () => {
        /* a window that was replaced by a newer one must not clean up the
           newer window's state */
        if (gen !== winGen) return;
        state.win = null;
        winNodes = null;
        winCombo = null;
      }
    });

    /* wire the window controls */
    const fromEl = nodes.node.querySelector('#dwFrom');
    const toEl = nodes.node.querySelector('#dwTo');
    if (fromEl) {
      fromEl.value = state.from;
      fromEl.addEventListener('change', () => {
        state.from = fromEl.value || SamUI.today();
        state.period = 'custom';
        run();
      });
    }
    if (toEl) {
      toEl.value = state.to;
      toEl.addEventListener('change', () => {
        state.to = toEl.value || SamUI.today();
        state.period = 'custom';
        run();
      });
    }
    winCombo = combo(nodes.node.querySelector('#dwWh'), {
      placeholder: 'كل المخازن…',
      allLabel: 'الكل',
      multi: true,
      emptyText: 'لا توجد مخازن',
      onChange: (v) => { state.whFilter = v; run(); }
    });
    winCombo.setItems(whRef.items);
    winCombo.setValue(state.whFilter, false);
    paintBuckets(nodes.node.querySelector('#dwBuckets'));

    const allEl = nodes.node.querySelector('#dwAll');
    allEl.checked = state.showAll;
    allEl.addEventListener('change', () => { state.showAll = allEl.checked; run(); });

    const custEl = nodes.node.querySelector('#dwCust');
    custEl.checked = state.includeCustomer;
    custEl.addEventListener('change', () => { state.includeCustomer = custEl.checked; run(); });

    const packsEl = nodes.node.querySelector('#dwPacks');
    packsEl.checked = state.packs;
    packsEl.addEventListener('change', () => setPacks(packsEl.checked));

    syncOptionInputs();
    if (state.res) paint();
    return state.win;
  }

  /* ---------------- wiring ---------------- */
  async function load() {
    try {
      state.fiscalYear = await SamDB.call('fiscalViewYear');
    } catch (error) {
      state.fiscalYear = null;
      toast(`تعذّر تحميل نطاق السنة المالية: ${error.message}`, 'warn');
    }
    initUi();
    /* V38 — the report opens on the viewed fiscal year, not on today: the
       new year starts clean and «اليوم» stays one chip away */
    if (state.fiscalYear) applyDailyPeriod('fiscal');
    else { if (!state.from) state.from = SamUI.today(); if (!state.to) state.to = SamUI.today(); }
    /* the pack sizes live on the items — they are read again every time the
       screen is opened, so a new bag size shows up at once */
    ref.loaded = false;
    await run();
  }

  document.getElementById('btnRunDaily').addEventListener('click', run);
  document.getElementById('btnPrintDaily').addEventListener('click', printDaily);
  document.getElementById('btnExcelDaily').addEventListener('click', exportExcel);
  document.getElementById('btnTodayDaily').addEventListener('click', async () => {
    state.from = SamUI.today();
    state.to = SamUI.today();
    state.period = 'today';
    const fromEl = document.getElementById('dFrom');
    const toEl = document.getElementById('dTo');
    if (fromEl) fromEl.value = state.from;
    if (toEl) toEl.value = state.to;
    paintDailyPeriods();
    await run();
  });
  document.getElementById('dAllItems').addEventListener('change', (e) => {
    state.showAll = e.target.checked;
    if (state.ran) paint();
  });
  document.getElementById('dIncludeCustomer').addEventListener('change', async (e) => {
    state.includeCustomer = e.target.checked;
    await run();
  });

  /* V35.1 — «إظهار الافتتاحي» inside the shared totals box, main view
     and report window alike (the choice is remembered) */
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (!t || !t.classList || !t.classList.contains('dr-stot-open')) return;
    if (!t.closest('#dUnitTotals, #dwUnitTotals')) return;
    state.showOpening = t.checked === true;
    writeDailyOptions();
    if (state.res) paint();
  });

  const btnWin = document.getElementById('btnDailyWindow');
  if (btnWin) btnWin.addEventListener('click', () => openWindow());

  /* the switch is shared with the reports centre — whoever turns it off,
     every surface follows (and the choice is remembered) */
  window.addEventListener('sam-packs-change', (e) => {
    const on = !!(e && e.detail && e.detail.on);
    if (on === state.packs) return;
    state.packs = on;
    syncPacksInputs();
    paint();
  });

  /* V38 — repaint the moment the viewed fiscal year changes, without
     leaving the screen */
  window.addEventListener('sam-year-changed', () => { load(); });

  window.SamDaily = {
    load, run, openWindow, printDaily, exportExcel, exportPdf, state,
    /* the sheet and the workbook of the report — the checks read them */
    sheetSpec: () => (state.res ? sheetOpts() : null),
    excelSpec: () => excelSpec(),
    setPacks,
    packKinds
  };
  SamUI.pushKeys({ refresh: () => run() });
})();
