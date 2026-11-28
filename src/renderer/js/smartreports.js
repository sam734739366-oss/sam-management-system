'use strict';

/* =====================================================================
   Smart reports — Task 5 workspace shell, references, and configuration.
   Task 6/7 replace the deliberately safe run/render/export stubs below.
   No function in this module writes documents, lines, receipts, issues, or
   stock moves. Configuration writes use only the smart_* APIs.
   ===================================================================== */
(function () {
  const { el, esc, toast, combo, modal, field, input, textarea, iconTile } = SamUI;
  const ALL = 'الكل';
  const STORE = 'sam.smartreports.v1';

  const TABS = [
    { key: 'production', label: 'مطابقة الإنتاج والتكاليف', icon: 'i-scale', tone: 'tone-info' },
    { key: 'customers', label: 'العملاء والمبيعات', icon: 'i-users', tone: 'tone-ok' },
    { key: 'ranking', label: 'الأكثر والأقل مبيعاً', icon: 'i-chart', tone: 'tone-adjust' },
    { key: 'plans', label: 'الخطط المستقبلية', icon: 'i-calendar', tone: 'tone-buy' },
    { key: 'ready', label: 'المنتجات الجاهزة', icon: 'i-box', tone: 'tone-produce' }
  ];

  const ROLE_DEFS = [
    { key: 'raw_new', label: 'خام جديد', source: 'prod_issue' },
    { key: 'raw_reworked', label: 'خام محرز', source: 'prod_issue' },
    { key: 'raw_return', label: 'خام مرتجع للمخزن', source: 'sale_return' },
    { key: 'good', label: 'منتج سليم', source: 'prod_receipt' },
    { key: 'defect_pre', label: 'تالف قبل الإنتاج', source: 'prod_receipt' },
    { key: 'defect_post', label: 'تالف بعد الإنتاج', source: 'prod_receipt' },
    { key: 'ready_made', label: 'منتج جاهز', source: 'sale' },
    { key: 'excluded', label: 'أصناف مستبعدة', source: 'sale' }
  ];

  const SOURCE_DEFS = [
    { key: 'prod_issue', label: 'صرف خام للإنتاج' },
    { key: 'prod_receipt', label: 'استلام الإنتاج التام' },
    { key: 'sale', label: 'فاتورة مبيعات' },
    { key: 'sale_return', label: 'مرتجع مبيعات' }
  ];

  const PRICE_DEFS = [
    { key: 'raw_new_cost', label: 'تكلفة الخام الجديد' },
    { key: 'raw_reworked_cost', label: 'تكلفة الخام المحرز' },
    { key: 'good_sale_price', label: 'سعر بيع السليم' },
    { key: 'ready_cost', label: 'تكلفة المنتج الجاهز' },
    { key: 'ready_sale_price', label: 'سعر بيع المنتج الجاهز' }
  ];

  const TARGET_DEFS = [
    { key: 'new', label: 'الخام الجديد' },
    { key: 'reworked', label: 'الخام المحرز' }
  ];

  const PERIODS = [
    { key: 'all', label: 'كل الفترات' },
    { key: 'today', label: 'اليوم' },
    { key: 'd7', label: 'آخر ٧ أيام' },
    { key: 'd30', label: 'آخر ٣٠ يوم' },
    { key: 'd90', label: 'آخر ٩٠ يوم' },
    { key: 'month', label: 'هذا الشهر' }
  ];

  const state = {
    tab: 'production',
    active: false,
    inputsCollapsed: false,
    loading: false,
    profileId: null,
    profiles: [],
    prices: [],
    savedTargets: [],
    period: 'all',
    dateFrom: '',
    dateTo: '',
    closed: true,
    warehouseIds: [],
    partyIds: [],
    itemIds: [],
    horizonDays: 30,
    currency: SamUI.CURRENCY || 'ريال يمني',
    excludeCustomerRaw: true,
    allowCurrentPriceFallback: false,
    compareHistory: true,
    compareTargets: true,
    showQuality: true,
    targets: { new: '', reworked: '' },
    defectAllocation: { preNew: '', preReworked: '', postNew: '', postReworked: '' },
    note: '',
    result: null
  };

  const ref = { items: [], parties: [], warehouses: [], profiles: [] };
  const ui = {};
  const combos = {};
  let wired = false;
  let loadToken = 0;
  let configToken = 0;

  /* ---------------- small shared helpers ---------------- */
  function localDate(offsetDays = 0) {
    const date = new Date();
    date.setDate(date.getDate() + offsetDays);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }

  function messageOf(error) {
    return error && error.message ? error.message : String(error || 'حدث خطأ غير متوقع');
  }

  function canManage() {
    return !!(window.SamSession && SamSession.can('settings', 'manage'));
  }

  function array(value) {
    return Array.isArray(value) ? value.slice() : [];
  }

  function activeProfiles() {
    return ref.profiles.filter((profile) => profile && profile.active !== 0);
  }

  function currentProfile() {
    return state.profiles.find((profile) => profile.id === state.profileId) || null;
  }

  function itemOptions() {
    return ref.items.map((item) => ({
      id: item.id,
      label: item.name,
      code: item.code || '',
      sub: item.base_unit || ''
    }));
  }

  function sectionTitle(icon, tone, label) {
    return `<h4 class="sr-section-title">${iconTile(icon, tone, 'xs')}<span>${esc(label)}</span></h4>`;
  }

  function percentText(rate) {
    if (rate == null || rate === '') return '';
    const value = Number(rate) * 100;
    return Number.isFinite(value) ? String(Number(value.toFixed(4))) : '';
  }

  function validAt(row, date) {
    if (!row) return false;
    const at = date || SamUI.today();
    return String(row.valid_from || '') <= at && (!row.valid_to || String(row.valid_to) >= at);
  }

  function priceFor(role) {
    const valid = state.prices.find((row) => row.role === role && validAt(row, state.dateTo));
    if (valid) return { ...valid, estimated: false };
    if (!state.allowCurrentPriceFallback) return null;
    const current = state.prices
      .filter((row) => row.role === role)
      .sort((left, right) => String(right.valid_from).localeCompare(String(left.valid_from)) || Number(right.id) - Number(left.id))[0];
    return current ? { ...current, estimated: true } : null;
  }

  function targetFor(condition) {
    return state.savedTargets.find((row) => row.condition === condition
      && (row.item_id == null || row.item_id === '')
      && validAt(row, state.dateTo)) || null;
  }

  function syncTargetInputs() {
    if (!ui.targetNew || !ui.targetReworked) return;
    ui.targetNew.value = percentText(targetFor('new')?.defect_rate);
    ui.targetReworked.value = percentText(targetFor('reworked')?.defect_rate);
    state.targets.new = ui.targetNew.value;
    state.targets.reworked = ui.targetReworked.value;
  }

  function readStore() {
    try {
      const raw = JSON.parse(window.localStorage.getItem(STORE) || '{}');
      if (!raw || typeof raw !== 'object') return;
      if (TABS.some((tab) => tab.key === raw.tab)) state.tab = raw.tab;
      if (PERIODS.some((period) => period.key === raw.period) || raw.period === 'custom') state.period = raw.period;
      if (typeof raw.closed === 'boolean') state.closed = raw.closed;
      if (typeof raw.currency === 'string' && raw.currency.trim()) state.currency = raw.currency.trim();
      if ([30, 90, 365].includes(Number(raw.horizonDays))) state.horizonDays = Number(raw.horizonDays);
      if (typeof raw.dateFrom === 'string') state.dateFrom = raw.dateFrom;
      if (typeof raw.dateTo === 'string') state.dateTo = raw.dateTo;
      state.warehouseIds = array(raw.warehouseIds);
      state.partyIds = array(raw.partyIds);
      state.itemIds = array(raw.itemIds);
      for (const key of ['excludeCustomerRaw', 'allowCurrentPriceFallback', 'compareHistory', 'compareTargets', 'showQuality']) {
        if (typeof raw[key] === 'boolean') state[key] = raw[key];
      }
      if (raw.excludeCustomerRaw === false) state.excludeCustomerRaw = true;
      if (typeof raw.note === 'string') state.note = raw.note;
    } catch (error) {
      /* Storage is only a preference cache; the workspace remains usable. */
    }
  }

  function writeStore() {
    try {
      window.localStorage.setItem(STORE, JSON.stringify({
        tab: state.tab,
        period: state.period,
        dateFrom: state.dateFrom,
        dateTo: state.dateTo,
        closed: state.closed,
        warehouseIds: state.warehouseIds,
        partyIds: state.partyIds,
        itemIds: state.itemIds,
        horizonDays: state.horizonDays,
        currency: state.currency,
        excludeCustomerRaw: state.excludeCustomerRaw,
        allowCurrentPriceFallback: state.allowCurrentPriceFallback,
        compareHistory: state.compareHistory,
        compareTargets: state.compareTargets,
        showQuality: state.showQuality,
        note: state.note
      }));
    } catch (error) {
      /* A blocked localStorage must not block a read-only report. */
    }
  }

  /* ---------------- shell and tab navigation ---------------- */
  async function show() {
    const view = document.getElementById('v-reports');
    const smart = document.getElementById('smartReports');
    const docs = document.getElementById('docReportsMain');
    if (!view || !smart || !docs) return { ok: false, message: 'مساحة التقارير الذكية غير موجودة' };
    state.active = true;
    view.classList.add('smart-active');
    docs.style.display = 'none';
    smart.style.display = '';
    const title = document.getElementById('tbTitle');
    if (title) title.textContent = 'التقارير الذكية';
    wire();
    renderOutputPlaceholder();
    const loaded = await load();
    return loaded.ok ? { ok: true } : loaded;
  }

  async function back() {
    const view = document.getElementById('v-reports');
    const smart = document.getElementById('smartReports');
    const docs = document.getElementById('docReportsMain');
    if (!view || !smart || !docs) return { ok: false, message: 'مساحة تقارير المستندات غير موجودة' };
    state.active = false;
    view.classList.remove('smart-active');
    smart.style.display = 'none';
    docs.style.display = '';
    const title = document.getElementById('tbTitle');
    if (title) title.textContent = 'تقارير المستندات';
    if (window.SamDocReports && typeof SamDocReports.load === 'function') {
      try { await SamDocReports.load(); }
      catch (error) { toast('تعذّر تحديث تقارير المستندات: ' + messageOf(error), 'bad'); }
    }
    return { ok: true };
  }

  function selectTab(key) {
    if (!TABS.some((tab) => tab.key === key)) return false;
    state.tab = key;
    state.result = null;
    paintTabs();
    paintContext();
    renderOutputPlaceholder();
    writeStore();
    return true;
  }

  function paintTabs() {
    if (!ui.tabs) return;
    [...ui.tabs.querySelectorAll('[data-sr-tab]')].forEach((button) => {
      const on = button.dataset.srTab === state.tab;
      button.classList.toggle('on', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
      button.setAttribute('aria-controls', 'srOutput');
      button.tabIndex = on ? 0 : -1;
    });
  }

  function toggleInputs() {
    state.inputsCollapsed = !state.inputsCollapsed;
    const smart = document.getElementById('smartReports');
    if (smart) smart.classList.toggle('sr-inputs-collapsed', state.inputsCollapsed);
    if (ui.inputsToggle) {
      ui.inputsToggle.setAttribute('aria-expanded', state.inputsCollapsed ? 'false' : 'true');
      const label = ui.inputsToggle.querySelector('.btn-txt');
      if (label) label.textContent = state.inputsCollapsed ? 'إظهار المدخلات' : 'إخفاء المدخلات';
    }
    if (ui.inputsReopen) {
      ui.inputsReopen.hidden = !state.inputsCollapsed;
      ui.inputsReopen.setAttribute('aria-expanded', state.inputsCollapsed ? 'false' : 'true');
    }
  }

  /* ---------------- input panel ---------------- */
  function ensureInputs() {
    if (!ui.inputBody || ui.inputBody.dataset.built === 'true') return;
    ui.inputBody.dataset.built = 'true';
    ui.inputBody.innerHTML = `
      <section class="sr-section" id="srProfileSection">
        ${sectionTitle('i-box', 'tone-info', 'قالب التقرير')}
        <label class="field"><span>قالب المنتج والحجم</span><div id="srProfileSelect"></div></label>
        <p class="sr-hint" id="srProfileMeta">اختر قالباً لعرض أدواره وأسعاره وأهدافه.</p>
      </section>

      <section class="sr-section" id="srPeriodSection">
        ${sectionTitle('i-calendar', 'tone-info', 'الفترة')}
        <div class="sr-periods" id="srPeriods" aria-label="اختصارات الفترة"></div>
        <div class="sr-field-grid">
          <label class="field"><span>من تاريخ</span><input type="date" id="srFrom" class="input" /></label>
          <label class="field"><span>إلى تاريخ</span><input type="date" id="srTo" class="input" /></label>
        </div>
        <p class="sr-date-error" id="srDateError" role="alert"></p>
        <div class="sr-segments" id="srClosed" aria-label="حالة الفترة">
          <button type="button" data-closed="true">فترة مغلقة</button>
          <button type="button" data-closed="false">يوجد خام تحت التشغيل</button>
        </div>
        <p class="sr-period-note" id="srPeriodNote"></p>
      </section>

      <section class="sr-section" id="srWarehouseSection">
        ${sectionTitle('i-warehouse', 'tone-move', 'المخازن')}
        <div id="srWarehouses"></div>
        <p class="sr-hint">متعدد الاختيار؛ «الكل» يعني عدم قصر التقرير على مخزن.</p>
      </section>

      <section class="sr-section" id="srPartySection" hidden>
        ${sectionTitle('i-users', 'tone-ok', 'العملاء')}
        <div id="srParties"></div>
        <p class="sr-hint">متعدد الاختيار؛ «الكل» يعني كل العملاء.</p>
      </section>

      <section class="sr-section" id="srItemSection" hidden>
        ${sectionTitle('i-box', 'tone-produce', 'الأصناف')}
        <div id="srItems"></div>
        <p class="sr-hint">متعدد الاختيار؛ «الكل» يعني كل الأصناف دون خلط الوحدات.</p>
      </section>

      <section class="sr-section" id="srHorizonSection" hidden>
        ${sectionTitle('i-calendar', 'tone-buy', 'أفق التخطيط')}
        <div class="sr-horizons" id="srHorizons">
          <button type="button" data-horizon="30">٣٠ يوم</button>
          <button type="button" data-horizon="90">٩٠ يوم</button>
          <button type="button" data-horizon="365">٣٦٥ يوم</button>
        </div>
        <p class="sr-hint">التوقع لا يعني طلباً تلقائياً أو نجاحاً مضموناً.</p>
      </section>

      <section class="sr-section" id="srRolesSection">
        ${sectionTitle('i-list', 'tone-info', 'أدوار الأصناف في القالب')}
        <ul class="sr-role-summary" id="srRoles"></ul>
      </section>

      <section class="sr-section" id="srPricesSection">
        ${sectionTitle('i-money', 'tone-ok', 'الأسعار والتكاليف')}
        <ul class="sr-price-summary" id="srPrices"></ul>
        <p class="sr-hint">السعر غير الموجود يظهر «—» ولا يُحسب منه ربح وهمي.</p>
      </section>

      <section class="sr-section" id="srTargetsSection">
        ${sectionTitle('i-scale', 'tone-adjust', 'أهداف التالف اليدوية')}
        <p class="sr-hint">أدخل النسبة المئوية من ٠ إلى ١٠٠. الحفظ يخص القالب المختار ولا يغيّر المخزون.</p>
        <div class="sr-field-grid">
          <label class="field"><span>هدف تالف الخام الجديد (%)</span><input type="number" id="srTargetNew" class="input" min="0" max="100" step="0.1" placeholder="اتركه فارغاً" /></label>
          <label class="field"><span>هدف تالف الخام المحرز (%)</span><input type="number" id="srTargetReworked" class="input" min="0" max="100" step="0.1" placeholder="اتركه فارغاً" /></label>
        </div>
        <button type="button" class="btn btn-sm btn-primary" id="srSaveTargets">حفظ الأهداف</button>
        <p class="sr-inline-error" id="srTargetError" role="alert"></p>
      </section>

      <section class="sr-section" id="srAllocationSection">
        ${sectionTitle('i-scale', 'tone-adjust', 'توزيع التالف بين الجديد والمحرز')}
        <p class="sr-hint" id="srAllocationNote">عند صرف الخام الجديد والمحرز معاً، لا يمكن استنتاج نصيب كل منهما من التالف دون ربط تشغيلة. أدخل التوزيع اليدوي إن كان معروفاً؛ اتركه فارغاً لإظهار النسب غير متاحة.</p>
        <div class="sr-field-grid">
          <label class="field"><span>تالف قبل الإنتاج — جديد</span><input type="number" id="srAllocPreNew" class="input" min="0" step="1" /></label>
          <label class="field"><span>تالف قبل الإنتاج — محرز</span><input type="number" id="srAllocPreReworked" class="input" min="0" step="1" /></label>
          <label class="field"><span>تالف بعد الإنتاج — جديد</span><input type="number" id="srAllocPostNew" class="input" min="0" step="1" /></label>
          <label class="field"><span>تالف بعد الإنتاج — محرز</span><input type="number" id="srAllocPostReworked" class="input" min="0" step="1" /></label>
        </div>
        <p class="sr-inline-error" id="srAllocationError" role="alert"></p>
      </section>

      <section class="sr-section" id="srOptionsSection">
        ${sectionTitle('i-gear', 'tone-plain', 'العملة وجودة البيانات')}
        <label class="field"><span>العملة</span><input type="text" id="srCurrency" class="input" value="ريال يمني" /></label>
        <div class="sr-check-grid">
          <label class="sr-check"><input type="checkbox" id="srExcludeCustomerRaw" checked disabled /><span>استبعاد خام العميل والدفعات المرتبطة به (ثابت ومفعّل).</span></label>
          <label class="sr-check"><input type="checkbox" id="srCurrentPrice" /><span>استخدام السعر الحالي تقديرياً عند غياب سعر صالح للفترة.</span></label>
          <label class="sr-check"><input type="checkbox" id="srCompareHistory" /><span>مقارنة التالف بالسجل التاريخي للمدد المغلقة.</span></label>
          <label class="sr-check"><input type="checkbox" id="srCompareTargets" /><span>مقارنة التالف بالهدف اليدوي لكل حالة.</span></label>
          <label class="sr-check"><input type="checkbox" id="srShowQuality" /><span>إظهار مؤشرات جودة البيانات والتحذيرات.</span></label>
        </div>
        <label class="field sr-span-2"><span>ملاحظة تشغيلية اختيارية</span><textarea id="srNote" class="input" rows="2" placeholder="ملاحظة لا تغيّر الأرقام…"></textarea></label>
      </section>`;

    ui.profileHost = document.getElementById('srProfileSelect');
    ui.profileMeta = document.getElementById('srProfileMeta');
    ui.periods = document.getElementById('srPeriods');
    ui.from = document.getElementById('srFrom');
    ui.to = document.getElementById('srTo');
    ui.dateError = document.getElementById('srDateError');
    ui.closed = document.getElementById('srClosed');
    ui.periodNote = document.getElementById('srPeriodNote');
    ui.warehouseHost = document.getElementById('srWarehouses');
    ui.partyHost = document.getElementById('srParties');
    ui.itemHost = document.getElementById('srItems');
    ui.horizons = document.getElementById('srHorizons');
    ui.roles = document.getElementById('srRoles');
    ui.prices = document.getElementById('srPrices');
    ui.targetNew = document.getElementById('srTargetNew');
    ui.targetReworked = document.getElementById('srTargetReworked');
    ui.saveTargets = document.getElementById('srSaveTargets');
    ui.targetError = document.getElementById('srTargetError');
    ui.allocation = {
      preNew: document.getElementById('srAllocPreNew'),
      preReworked: document.getElementById('srAllocPreReworked'),
      postNew: document.getElementById('srAllocPostNew'),
      postReworked: document.getElementById('srAllocPostReworked')
    };
    ui.allocationError = document.getElementById('srAllocationError');
    ui.currency = document.getElementById('srCurrency');
    ui.excludeCustomerRaw = document.getElementById('srExcludeCustomerRaw');
    ui.currentPrice = document.getElementById('srCurrentPrice');
    ui.compareHistory = document.getElementById('srCompareHistory');
    ui.compareTargets = document.getElementById('srCompareTargets');
    ui.showQuality = document.getElementById('srShowQuality');
    ui.note = document.getElementById('srNote');

    combos.profile = combo(ui.profileHost, {
      multi: false,
      allLabel: 'اختر قالباً',
      placeholder: 'اختر قالباً',
      emptyText: 'لا توجد قوالب محفوظة',
      onChange: (value) => { void selectProfile(value); }
    });
    combos.warehouses = combo(ui.warehouseHost, {
      multi: true, allLabel: ALL, placeholder: 'الكل…', emptyText: 'لا توجد مخازن',
      onChange: (value) => { state.warehouseIds = value; filtersChanged(); }
    });
    combos.parties = combo(ui.partyHost, {
      multi: true, allLabel: ALL, placeholder: 'الكل…', emptyText: 'لا توجد عملاء',
      onChange: (value) => { state.partyIds = value; filtersChanged(); }
    });
    combos.items = combo(ui.itemHost, {
      multi: true, allLabel: ALL, placeholder: 'الكل…', emptyText: 'لا توجد أصناف',
      onChange: (value) => { state.itemIds = value; filtersChanged(); }
    });

    ui.periods.addEventListener('click', (event) => {
      const button = event.target.closest('[data-period]');
      if (button) applyPeriod(button.dataset.period);
    });
    ui.closed.addEventListener('click', (event) => {
      const button = event.target.closest('[data-closed]');
      if (!button) return;
      state.closed = button.dataset.closed === 'true';
      filtersChanged();
      paintClosed();
      writeStore();
    });
    ui.horizons.addEventListener('click', (event) => {
      const button = event.target.closest('[data-horizon]');
      if (!button) return;
      state.horizonDays = Number(button.dataset.horizon);
      filtersChanged();
      paintHorizons();
      writeStore();
    });
    ui.from.addEventListener('change', () => setCustomDate('dateFrom', ui.from.value));
    ui.to.addEventListener('change', () => setCustomDate('dateTo', ui.to.value));
    ui.saveTargets.addEventListener('click', () => { void saveInlineTargets(); });

    ui.targetNew.addEventListener('input', () => { state.targets.new = ui.targetNew.value; ui.targetError.textContent = ''; });
    ui.targetReworked.addEventListener('input', () => { state.targets.reworked = ui.targetReworked.value; ui.targetError.textContent = ''; });
    for (const [key, input] of Object.entries(ui.allocation)) {
      if (!input) continue;
      input.addEventListener('input', () => {
        state.defectAllocation[key] = input.value;
        validateAllocation();
        state.result = null;
        renderOutputPlaceholder();
      });
    }
    ui.currency.addEventListener('change', () => {
      state.currency = ui.currency.value.trim() || 'ريال يمني';
      ui.currency.value = state.currency;
      filtersChanged();
      writeStore();
    });
    ui.excludeCustomerRaw.addEventListener('change', () => { state.excludeCustomerRaw = true; });
    ui.currentPrice.addEventListener('change', () => { state.allowCurrentPriceFallback = ui.currentPrice.checked; filtersChanged(); writeStore(); });
    ui.compareHistory.addEventListener('change', () => { state.compareHistory = ui.compareHistory.checked; filtersChanged(); writeStore(); });
    ui.compareTargets.addEventListener('change', () => { state.compareTargets = ui.compareTargets.checked; filtersChanged(); writeStore(); });
    ui.showQuality.addEventListener('change', () => { state.showQuality = ui.showQuality.checked; filtersChanged(); writeStore(); });
    ui.note.addEventListener('input', () => { state.note = ui.note.value; writeStore(); });
  }

  function fillCombos() {
    if (!combos.profile) return;
    combos.profile.setItems(state.profiles.map((profile) => ({
      id: profile.id,
      label: profile.name,
      code: profile.size_label || '',
      sub: `سماحية ${Number(profile.tolerance) || 0}`
    })));
    combos.profile.setValue(state.profileId, false);
    combos.warehouses.setItems(ref.warehouses.map((warehouse) => ({
      id: warehouse.id, label: warehouse.name, code: warehouse.code || '', sub: warehouse.location || ''
    })));
    combos.warehouses.setValue(state.warehouseIds, false);
    combos.parties.setItems(ref.parties.map((party) => ({
      id: party.id,
      label: party.name,
      code: party.phone || '',
      sub: party.type === 'supplier' ? 'مورد' : party.type === 'customer' ? 'عميل' : ''
    })));
    combos.parties.setValue(state.partyIds, false);
    combos.items.setItems(itemOptions());
    combos.items.setValue(state.itemIds, false);
  }

  function paintAll() {
    ensureInputs();
    paintTabs();
    paintPeriods();
    paintDates();
    paintClosed();
    paintHorizons();
    paintContext();
    fillCombos();
    paintProfile();
    paintRoles();
    paintPrices();
    paintManager();
    paintInputPermissions();
    if (!state.result) renderOutputPlaceholder();
  }

  function paintPeriods() {
    if (!ui.periods) return;
    ui.periods.innerHTML = '';
    for (const period of PERIODS) {
      const button = el('button', `sr-chip ${state.period === period.key ? 'on' : ''}`, esc(period.label));
      button.type = 'button';
      button.dataset.period = period.key;
      button.setAttribute('aria-pressed', state.period === period.key ? 'true' : 'false');
      ui.periods.appendChild(button);
    }
  }

  function paintDates() {
    if (!ui.from) return;
    ui.from.value = state.dateFrom;
    ui.to.value = state.dateTo;
    validateDates();
  }

  function paintClosed() {
    if (!ui.closed) return;
    [...ui.closed.querySelectorAll('[data-closed]')].forEach((button) => {
      const on = (button.dataset.closed === 'true') === state.closed;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (ui.periodNote) {
      ui.periodNote.classList.toggle('wip', !state.closed);
      ui.periodNote.textContent = state.closed
        ? 'فترة مغلقة: يُحسم الفرق بعد التحقق من اكتمال ربط الأصناف والوحدات والمستندات.'
        : 'يوجد خام تحت التشغيل: الفرق يظهر قيد التشغيل، ولا يُسمّى عجزاً قبل استلام الإنتاج.';
    }
  }

  function paintHorizons() {
    if (!ui.horizons) return;
    [...ui.horizons.querySelectorAll('[data-horizon]')].forEach((button) => {
      const on = Number(button.dataset.horizon) === state.horizonDays;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function paintContext() {
    if (!ui.inputBody) return;
    const production = state.tab === 'production';
    const sales = state.tab === 'customers' || state.tab === 'ranking';
    const plans = state.tab === 'plans';
    const ready = state.tab === 'ready';
    const hidden = {
      srProfileSection: !production,
      srClosed: !production,
      srPartySection: !sales,
      srItemSection: !(sales || ready),
      srHorizonSection: !plans,
      srRolesSection: !production,
      srPricesSection: !production,
      srTargetsSection: !production,
      srAllocationSection: !production
    };
    for (const [id, hide] of Object.entries(hidden)) {
      const node = document.getElementById(id);
      if (node) node.hidden = hide;
    }
  }

  function paintInputPermissions() {
    if (!ui.saveTargets) return;
    const disabled = !canManage() || !state.profileId;
    ui.saveTargets.disabled = disabled;
    ui.targetNew.disabled = disabled;
    ui.targetReworked.disabled = disabled;
  }

  function applyPeriod(key) {
    state.period = key;
    const today = localDate();
    if (key === 'all') {
      state.dateFrom = '';
      state.dateTo = '';
    } else if (key === 'today') {
      state.dateFrom = today;
      state.dateTo = today;
    } else if (key === 'month') {
      state.dateFrom = `${today.slice(0, 7)}-01`;
      state.dateTo = today;
    } else {
      const days = key === 'd7' ? 7 : key === 'd30' ? 30 : key === 'd90' ? 90 : null;
      if (days) {
        state.dateFrom = localDate(-(days - 1));
        state.dateTo = today;
      }
    }
    filtersChanged({ syncTargets: true });
    paintPeriods();
    paintDates();
    writeStore();
  }

  function setCustomDate(key, value) {
    state.period = 'custom';
    state[key] = value;
    filtersChanged({ syncTargets: true });
    paintPeriods();
    paintDates();
    writeStore();
  }

  function validateDates() {
    if (!ui.dateError) return true;
    let message = '';
    if (state.dateFrom && state.dateTo && state.dateFrom > state.dateTo) {
      message = 'تاريخ البداية يجب أن يكون قبل تاريخ النهاية أو مساوياً له.';
    } else if (state.period === 'custom' && (!state.dateFrom || !state.dateTo)) {
      message = 'أدخل تاريخي البداية والنهاية، أو اختر «كل الفترات».';
    }
    ui.dateError.textContent = message;
    return !message;
  }

  function validateAllocation() {
    if (!ui.allocationError) return true;
    let message = '';
    for (const [key, input] of Object.entries(ui.allocation)) {
      if (!input || String(input.value).trim() === '') continue;
      const value = Number(input.value);
      if (!Number.isFinite(value) || value < 0) {
        message = 'كميات توزيع التالف يجب أن تكون أرقاماً غير سالبة.';
        break;
      }
    }
    ui.allocationError.textContent = message;
    return !message;
  }

  function filtersChanged({ syncTargets = false } = {}) {
    state.result = null;
    paintPrices();
    paintManager();
    if (syncTargets) syncTargetInputs();
    renderOutputPlaceholder();
  }

  /* ---------------- references and selected profile ---------------- */
  async function load() {
    wire();
    ensureInputs();
    const previousError = document.getElementById('srLoadError');
    if (previousError) previousError.remove();
    readStore();
    const token = ++loadToken;
    state.loading = true;
    try {
      const data = await SamDB.call('smartReferences');
      if (token !== loadToken) return { ok: false, code: 'superseded', message: 'تم استبدال طلب تحميل المراجع بطلب أحدث' };
      ref.items = array(data && data.items);
      ref.parties = array(data && data.parties);
      ref.warehouses = array(data && data.warehouses);
      ref.profiles = array(data && data.profiles);
      state.profiles = activeProfiles();
      if (!state.profiles.some((profile) => profile.id === state.profileId)) {
        state.profileId = state.profiles.length ? state.profiles[0].id : null;
      }
      state.prices = [];
      state.savedTargets = [];
      state.targets = { new: '', reworked: '' };
      configToken += 1;
      paintAll();
      if (ui.targetNew) {
        ui.targetNew.value = '';
        ui.targetReworked.value = '';
      }
      if (state.profileId) await loadConfig();
      state.loading = false;
      return { ok: true };
    } catch (error) {
      state.loading = false;
      const message = 'تعذّر تحميل مراجع التقارير الذكية: ' + messageOf(error);
      toast(message, 'bad', 6500);
      if (ui.inputBody) {
        const errorNode = el('div', 'sr-inline-error', esc(message));
        errorNode.id = 'srLoadError';
        errorNode.setAttribute('role', 'alert');
        ui.inputBody.prepend(errorNode);
      }
      return { ok: false, code: 'load_failed', message };
    }
  }

  async function loadConfig() {
    const profileId = state.profileId;
    if (!profileId) return;
    const token = ++configToken;
    try {
      const [prices, targets] = await Promise.all([
        SamDB.call('smartPricesList', profileId),
        SamDB.call('smartTargetsList', profileId)
      ]);
      if (token !== configToken || profileId !== state.profileId) return;
      state.prices = array(prices);
      state.savedTargets = array(targets);
      syncTargetInputs();
      paintProfile();
      paintPrices();
      paintManager();
      paintInputPermissions();
    } catch (error) {
      const message = 'تعذّر تحميل أسعار القالب وأهدافه: ' + messageOf(error);
      toast(message, 'bad', 6500);
      if (ui.targetError) ui.targetError.textContent = message;
    }
  }

  async function selectProfile(value) {
    configToken += 1;
    state.profileId = value == null || value === '' ? null : value;
    state.prices = [];
    state.savedTargets = [];
    state.targets = { new: '', reworked: '' };
    state.result = null;
    if (ui.targetNew) {
      ui.targetNew.value = '';
      ui.targetReworked.value = '';
      ui.targetError.textContent = '';
    }
    paintProfile();
    paintRoles();
    paintPrices();
    paintManager();
    paintInputPermissions();
    renderOutputPlaceholder();
    if (state.profileId) await loadConfig();
    writeStore();
  }

  function paintProfile() {
    const profile = currentProfile();
    if (!ui.profileMeta) return;
    ui.profileMeta.textContent = profile
      ? `${profile.name} · الحجم: ${profile.size_label || 'غير محدد'} · سماحية الفرق: ${Number(profile.tolerance) || 0}`
      : 'لا يوجد قالب محفوظ. أضف قالباً من مدير القوالب؛ مستخدم التقارير فقط يرى القوالب المتاحة دون تعديلها.';
  }

  function paintRoles() {
    if (!ui.roles) return;
    const profile = currentProfile();
    if (!profile) {
      ui.roles.innerHTML = '<li class="sr-empty">اختر قالباً لعرض أدوار الأصناف. الروابط الناقصة تظهر في مؤشرات جودة البيانات.</li>';
      return;
    }
    ui.roles.innerHTML = ROLE_DEFS.map((role) => {
      const mappings = profile.items.filter((item) => item.role === role.key);
      const value = mappings.length
        ? mappings.map((item) => item.itemName).join(' + ')
        : 'غير مرتبط';
      return `<li class="sr-summary-row"><b>${esc(role.label)}</b><span>${esc(value)}</span></li>`;
    }).join('');
  }

  function paintPrices() {
    if (!ui.prices) return;
    ui.prices.innerHTML = PRICE_DEFS.map((role) => {
      const price = priceFor(role.key);
      const value = price ? `${Number(price.amount).toLocaleString('en-US')} ${esc(state.currency)}` : '—';
      const estimated = price && price.estimated ? ' <small class="sr-estimated">تقديري</small>' : '';
      return `<li class="sr-summary-row"><b>${esc(role.label)}</b><span>${value}${estimated}</span></li>`;
    }).join('');
  }

  /* ---------------- profile/price/target manager ---------------- */
  function paintManager() {
    if (!ui.manager) return;
    const manage = canManage();
    const profile = currentProfile();
    const disabled = !manage || !profile;
    const priceRows = state.prices.length ? state.prices.map((price) => {
      const label = PRICE_DEFS.find((role) => role.key === price.role)?.label || price.role;
      return `<li class="sr-config-row"><span><b>${esc(label)}</b> · ${esc(price.valid_from)}</span><span>${Number(price.amount).toLocaleString('en-US')} ${esc(state.currency)} <button type="button" class="btn btn-sm btn-ghost" data-sr-manager="edit-price" data-id="${price.id}" ${disabled ? 'disabled' : ''}>تعديل</button></span></li>`;
    }).join('') : '<li class="sr-empty">لا توجد أسعار محفوظة لهذا القالب.</li>';
    const targetRows = state.savedTargets.length ? state.savedTargets.map((target) => {
      const label = TARGET_DEFS.find((condition) => condition.key === target.condition)?.label || target.condition;
      return `<li class="sr-config-row"><span><b>هدف ${esc(label)}</b> · ${esc(target.valid_from)}</span><span>${percentText(target.defect_rate)}% <button type="button" class="btn btn-sm btn-ghost" data-sr-manager="edit-target" data-id="${target.id}" ${disabled ? 'disabled' : ''}>تعديل</button></span></li>`;
    }).join('') : '<li class="sr-empty">لا توجد أهداف تالف محفوظة لهذا القالب.</li>';

    ui.manager.innerHTML = `
      ${sectionTitle('i-gear', 'tone-info', 'مدير القوالب والأسعار والأهداف')}
      <p class="sr-manager-note">${manage ? 'الحفظ متاح بصلاحية إدارة الإعدادات، ولا يكتب أي حركة مخزون.' : 'عرض فقط: حفظ القوابات والأسعار والأهداف يحتاج صلاحية إدارة الإعدادات.'}</p>
      <div class="sr-manager-actions">
        <button type="button" class="btn btn-sm btn-primary" id="srAddProfile" ${manage ? '' : 'disabled'}>إضافة قالب</button>
        <button type="button" class="btn btn-sm btn-ghost" id="srEditProfile" ${disabled ? 'disabled' : ''}>تعديل القالب</button>
        <button type="button" class="btn btn-sm btn-ghost" id="srManagePrices" ${disabled ? 'disabled' : ''}>إدارة الأسعار</button>
        <button type="button" class="btn btn-sm btn-ghost" id="srManageTargets" ${disabled ? 'disabled' : ''}>إدارة الأهداف</button>
      </div>
      <ul class="sr-config-list" id="srManagerPrices">${priceRows}</ul>
      <ul class="sr-config-list" id="srManagerTargets">${targetRows}</ul>`;
  }

  function rolesConflict(left, right) {
    if (left === right) return false;
    if (left === 'raw_return') return right !== 'raw_new' && right !== 'raw_reworked';
    if (right === 'raw_return') return left !== 'raw_new' && left !== 'raw_reworked';
    return true;
  }

  function closeComboLists() {
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  }

  /* SamUI.modal owns the overlay and Escape/outside-click lifecycle. The
     async save button lives in its footer so validation/API failures keep
     the form open and show their Arabic message inline. */
  async function modalWithAsyncSave({ title, body, saveLabel, onSave, width = 'min(960px, 94vw)' }) {
    const error = el('div', 'sr-form-error');
    error.setAttribute('role', 'alert');
    body.appendChild(error);
    const progress = el('div', 'sr-save-progress', 'جارٍ الحفظ…');
    progress.hidden = true;
    progress.setAttribute('role', 'status');
    body.appendChild(progress);
    const promise = modal({
      title,
      body,
      width,
      actions: [{ label: 'إلغاء', value: 'cancel', kind: 'btn-ghost' }]
    });
    const box = [...document.querySelectorAll('.overlay .modal')].at(-1);
    if (box) box.classList.add('sr-modal');
    const foot = box && box.querySelector('.modal-foot');
    const cancel = foot && foot.querySelector('.btn-ghost');
    const save = el('button', 'btn btn-primary', `${iconTile('i-check', 'tone-ok', 'xs')}<span class="btn-txt">${esc(saveLabel)}</span>`);
    save.type = 'button';
    if (foot) foot.prepend(save);
    let saved = false;
    let saving = false;
    const blockClose = (event) => {
      if (!saving) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const startSaving = () => {
      saving = true;
      if (cancel) cancel.disabled = true;
      if (box) box.setAttribute('aria-busy', 'true');
      progress.hidden = false;
      window.addEventListener('keydown', blockClose, true);
      window.addEventListener('mousedown', blockClose, true);
    };
    const finishSaving = () => {
      saving = false;
      window.removeEventListener('keydown', blockClose, true);
      window.removeEventListener('mousedown', blockClose, true);
      if (box) box.setAttribute('aria-busy', 'false');
      if (cancel) cancel.disabled = false;
      progress.hidden = true;
    };
    save.addEventListener('click', async () => {
      if (save.disabled) return;
      error.textContent = '';
      error.classList.remove('show');
      save.disabled = true;
      const label = save.querySelector('.btn-txt');
      const original = label ? label.textContent : saveLabel;
      if (label) label.textContent = 'جارٍ الحفظ…';
      startSaving();
      try {
        await onSave();
        saved = true;
        finishSaving();
        closeComboLists();
        if (cancel) cancel.click();
      } catch (failure) {
        finishSaving();
        if (cancel) cancel.disabled = false;
        const message = messageOf(failure);
        error.textContent = message;
        error.classList.add('show');
        toast(message, 'bad', 6500);
      } finally {
        save.disabled = false;
        if (label) label.textContent = original;
      }
    });
    const value = await promise;
    finishSaving();
    return { value, saved };
  }

  async function openProfileModal(profile = null) {
    if (!canManage()) {
      toast('حفظ القوالب يحتاج صلاحية إدارة الإعدادات', 'bad');
      return { ok: false, code: 'denied' };
    }
    const body = el('div', 'sr-form');
    const grid = el('div', 'sr-form-grid');
    const name = input({ id: 'srProfileName', type: 'text', value: profile ? profile.name : '', placeholder: 'مثال: قالب كبير' });
    const size = input({ id: 'srProfileSize', type: 'text', value: profile ? profile.size_label || '' : '', placeholder: 'مثال: 1080 أمبول' });
    const tolerance = input({ id: 'srProfileTolerance', type: 'number', min: '0', step: '1', value: profile ? Number(profile.tolerance) || 0 : 0 });
    grid.append(field('اسم القالب', name), field('الحجم / عدد الأمبولات', size), field('سماحية الفرق', tolerance));
    body.appendChild(grid);

    const roleGrid = el('div', 'sr-role-grid');
    const roleCombos = {};
    const sourceSelects = {};
    for (const role of ROLE_DEFS) {
      const mappings = profile ? profile.items.filter((item) => item.role === role.key) : [];
      const host = el('div');
      host.dataset.srRole = role.key;
      roleCombos[role.key] = combo(host, {
        multi: true,
        allLabel: ALL,
        placeholder: 'الكل…',
        emptyText: 'لا توجد أصناف',
        items: itemOptions(),
        value: mappings.map((item) => item.item_id)
      });
      const source = el('select', 'input');
      source.id = `srSource_${role.key}`;
      for (const option of SOURCE_DEFS) {
        const node = el('option', '', esc(option.label));
        node.value = option.key;
        source.appendChild(node);
      }
      source.value = mappings[0]?.source_kind || role.source;
      sourceSelects[role.key] = source;
      const editor = el('div', 'sr-role-editor');
      editor.append(field(role.label, host), field('نوع المستند', source));
      roleGrid.appendChild(editor);
    }
    body.appendChild(roleGrid);
    body.appendChild(el('p', 'sr-form-note', 'لكل دور قائمة متعددة، و«الكل» تعني عدم ربط أصناف بهذا الدور. يمكن لخام المرتجع مشاركة صنف الخام الجديد أو المحرز، ولا يمكن للجاهز مشاركة دور إنتاجي.'));

    const result = await modalWithAsyncSave({
      title: profile ? `تعديل قالب: ${profile.name}` : 'إضافة قالب تقارير ذكية',
      body,
      saveLabel: 'حفظ القالب',
      onSave: async () => {
        const cleanName = name.value.trim();
        if (!cleanName) throw new Error('اسم القالب مطلوب');
        const cleanTolerance = tolerance.value.trim() === '' ? 0 : Number(tolerance.value);
        if (!Number.isFinite(cleanTolerance) || cleanTolerance < 0 || !Number.isInteger(cleanTolerance)) {
          throw new Error('سماحية الفرق يجب أن تكون عدداً صحيحاً غير سالب');
        }
        const mappings = [];
        const rolesByItem = new Map();
        for (const role of ROLE_DEFS) {
          for (const itemId of roleCombos[role.key].getValue()) {
            const roles = rolesByItem.get(itemId) || new Set();
            if ([...roles].some((previous) => rolesConflict(previous, role.key))) {
              throw new Error('لا يمكن ربط الصنف نفسه بأدوار متناقضة داخل القالب');
            }
            roles.add(role.key);
            rolesByItem.set(itemId, roles);
            mappings.push({ role: role.key, item_id: itemId, source_kind: sourceSelects[role.key].value });
          }
        }
        const saved = await SamDB.call('smartProfileSave', {
          id: profile ? profile.id : null,
          name: cleanName,
          size_label: size.value.trim() || null,
          tolerance: cleanTolerance,
          items: mappings
        });
        state.profileId = saved.id;
        return saved;
      }
    });
    if (!result.saved) return { ok: false, code: 'canceled' };
    await load();
    toast('تم حفظ قالب التقارير الذكية', 'ok');
    return { ok: true, profileId: state.profileId };
  }

  async function openPriceModal(price = null) {
    if (!canManage() || !state.profileId) {
      toast('إدارة الأسعار تحتاج قالباً وصلاحية إدارة الإعدادات', 'bad');
      return { ok: false, code: 'denied' };
    }
    const body = el('div', 'sr-form');
    const grid = el('div', 'sr-form-grid');
    const role = el('select', 'input');
    role.id = 'srPriceRole';
    for (const option of PRICE_DEFS) {
      const node = el('option', '', esc(option.label));
      node.value = option.key;
      role.appendChild(node);
    }
    role.value = price ? price.role : PRICE_DEFS[0].key;
    const amount = input({ id: 'srPriceAmount', type: 'number', min: '0', step: 'any', value: price ? price.amount : '', placeholder: '0' });
    const from = input({ id: 'srPriceFrom', type: 'date', value: price ? price.valid_from : state.dateTo || localDate() });
    const to = input({ id: 'srPriceTo', type: 'date', value: price ? price.valid_to || '' : '' });
    const note = textarea({ id: 'srPriceNote', rows: 2 });
    note.value = price ? price.note || '' : '';
    grid.append(field('دور السعر', role), field('السعر', amount), field('عملة العرض', el('span', 'sr-hint', esc(state.currency))));
    body.appendChild(grid);
    body.appendChild(el('div', 'sr-form-grid', ''));
    const dates = body.lastChild;
    dates.append(field('بداية الصلاحية', from), field('نهاية الصلاحية (اختياري)', to), field('ملاحظة', note));
    body.appendChild(el('p', 'sr-form-note', 'لا يُستخدم سعر لاحق تلقائياً للفترات السابقة؛ التقدير يحتاج خيار «استخدام السعر الحالي تقديرياً».'));

    const result = await modalWithAsyncSave({
      title: price ? 'تعديل سعر' : 'إضافة سعر أو تكلفة',
      body,
      saveLabel: 'حفظ السعر',
      onSave: async () => {
        if (amount.value.trim() === '') throw new Error('السعر مطلوب');
        const cleanAmount = Number(amount.value);
        if (!Number.isFinite(cleanAmount) || cleanAmount < 0) throw new Error('السعر يجب أن يكون رقماً غير سالب');
        if (!from.value) throw new Error('تاريخ بداية صلاحية السعر مطلوب');
        if (to.value && to.value < from.value) throw new Error('تاريخ نهاية صلاحية السعر لا يمكن أن يسبق بدايته');
        return SamDB.call('smartPriceSave', {
          id: price ? price.id : null,
          profile_id: state.profileId,
          role: role.value,
          amount: cleanAmount,
          valid_from: from.value,
          valid_to: to.value || null,
          note: note.value.trim() || null
        });
      }
    });
    if (!result.saved) return { ok: false, code: 'canceled' };
    await loadConfig();
    toast('تم حفظ السعر', 'ok');
    return { ok: true };
  }

  async function openTargetModal(target = null) {
    if (!canManage() || !state.profileId) {
      toast('إدارة الأهداف تحتاج قالباً وصلاحية إدارة الإعدادات', 'bad');
      return { ok: false, code: 'denied' };
    }
    const body = el('div', 'sr-form');
    const grid = el('div', 'sr-form-grid');
    const condition = el('select', 'input');
    condition.id = 'srTargetCondition';
    for (const option of TARGET_DEFS) {
      const node = el('option', '', esc(option.label));
      node.value = option.key;
      condition.appendChild(node);
    }
    condition.value = target ? target.condition : 'new';
    const item = el('select', 'input');
    item.id = 'srTargetItem';
    const general = el('option', '', 'هدف عام للقالب');
    general.value = '';
    item.appendChild(general);
    const seen = new Set();
    for (const mapping of (currentProfile()?.items || [])) {
      if (!['raw_new', 'raw_reworked'].includes(mapping.role) || seen.has(mapping.item_id)) continue;
      seen.add(mapping.item_id);
      const option = el('option', '', mapping.itemName || `صنف ${mapping.item_id}`);
      option.value = String(mapping.item_id);
      item.appendChild(option);
    }
    item.value = target && target.item_id != null ? String(target.item_id) : '';
    const rate = input({ id: 'srTargetRate', type: 'number', min: '0', max: '100', step: '0.1', value: target ? percentText(target.defect_rate) : '', placeholder: 'مثال: 2.5' });
    const from = input({ id: 'srTargetFrom', type: 'date', value: target ? target.valid_from : state.dateTo || localDate() });
    const to = input({ id: 'srTargetTo', type: 'date', value: target ? target.valid_to || '' : '' });
    const note = textarea({ id: 'srTargetNote', rows: 2 });
    note.value = target ? target.note || '' : '';
    grid.append(field('حالة الخام', condition), field('نسبة التالف (%)', rate), field('بداية الصلاحية', from));
    body.appendChild(grid);
    const lower = el('div', 'sr-form-grid');
    lower.append(field('نطاق الهدف', item), field('نهاية الصلاحية (اختياري)', to), field('ملاحظة', note));
    body.appendChild(lower);
    body.appendChild(el('p', 'sr-form-note', 'النسبة تُحفظ كقيمة بين ٠ و١؛ الشاشة تعرضها كنسبة مئوية. الخام الجديد والمحرز هدفان منفصلان.'));

    const result = await modalWithAsyncSave({
      title: target ? 'تعديل هدف التالف' : 'إضافة هدف تالف',
      body,
      saveLabel: 'حفظ الهدف',
      onSave: async () => {
        if (rate.value.trim() === '') throw new Error('نسبة التالف مطلوبة');
        const percent = Number(rate.value);
        if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error('نسبة التالف يجب أن تكون بين ٠ و١٠٠');
        if (!from.value) throw new Error('تاريخ بداية صلاحية الهدف مطلوب');
        if (to.value && to.value < from.value) throw new Error('تاريخ نهاية صلاحية الهدف لا يمكن أن يسبق بدايته');
        return SamDB.call('smartTargetSave', {
          id: target ? target.id : null,
          profile_id: state.profileId,
          item_id: item.value ? Number(item.value) : null,
          condition: condition.value,
          defect_rate: percent / 100,
          valid_from: from.value,
          valid_to: to.value || null,
          note: note.value.trim() || null
        });
      }
    });
    if (!result.saved) return { ok: false, code: 'canceled' };
    await loadConfig();
    toast('تم حفظ هدف التالف', 'ok');
    return { ok: true };
  }

  async function saveInlineTargets() {
    if (!canManage() || !state.profileId) {
      toast('حفظ الأهداف يحتاج قالباً وصلاحية إدارة الإعدادات', 'bad');
      return { ok: false, code: 'denied' };
    }
    if (ui.targetError) ui.targetError.textContent = '';
    if (!validateDates()) return { ok: false, code: 'invalid_dates' };
    state.targets.new = ui.targetNew.value;
    state.targets.reworked = ui.targetReworked.value;
    const entries = TARGET_DEFS
      .map((condition) => ({ condition: condition.key, text: state.targets[condition.key] }))
      .filter((entry) => String(entry.text || '').trim() !== '');
    if (!entries.length) {
      const message = 'أدخل هدفاً واحداً على الأقل قبل الحفظ';
      if (ui.targetError) ui.targetError.textContent = message;
      return { ok: false, code: 'validation', message };
    }
    ui.saveTargets.disabled = true;
    const label = ui.saveTargets.textContent;
    ui.saveTargets.textContent = 'جارٍ حفظ الأهداف…';
    try {
      for (const entry of entries) {
        const percent = Number(entry.text);
        if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
          throw new Error('نسبة التالف يجب أن تكون بين ٠ و١٠٠');
        }
        await SamDB.call('smartTargetSave', {
          id: targetFor(entry.condition)?.id || null,
          profile_id: state.profileId,
          condition: entry.condition,
          defect_rate: percent / 100,
          valid_from: state.dateTo || localDate(),
          valid_to: null,
          note: 'هدف يدوي من شاشة التقرير'
        });
      }
      await loadConfig();
      toast('تم حفظ أهداف التالف', 'ok');
      return { ok: true };
    } catch (error) {
      const message = 'تعذّر حفظ أهداف التالف: ' + messageOf(error);
      if (ui.targetError) ui.targetError.textContent = message;
      toast(message, 'bad', 6500);
      return { ok: false, code: 'save_failed', message };
    } finally {
      ui.saveTargets.disabled = !canManage() || !state.profileId;
      ui.saveTargets.textContent = label;
    }
  }

  /* ---------------- deliberately safe Task 5 stubs ---------------- */
  function renderOutputPlaceholder() {
    if (!ui.output) return;
    const tab = TABS.find((item) => item.key === state.tab) || TABS[0];
    ui.output.innerHTML = `
      <div class="sr-output-placeholder">
        ${iconTile(tab.icon, tab.tone, 'xl')}
        <h4>${esc(tab.label)}</h4>
        <p>المدخلات جاهزة. تنفيذ التقرير ورسم النتائج والتصدير تُستكمل في المرحلة التالية؛ لن تظهر أرقام أو رسالة نجاح قبل ذلك.</p>
      </div>`;
  }

  function pending(kind) {
    const labels = { run: 'تشغيل التقرير', print: 'الطباعة', pdf: 'تصدير PDF', excel: 'تصدير Excel' };
    const message = `${labels[kind]} غير متاح بعد في هذه المرحلة؛ لم تُنفّذ العملية ولم تُكتب أي نتيجة.`;
    toast(message, 'warn', 6500);
    if (kind === 'run' && ui.output) {
      ui.output.innerHTML = `<div class="sr-pending" role="status">${iconTile('i-info', 'tone-info', 'lg')}<h4>التنفيذ غير مكتمل</h4><p>${esc(message)}</p></div>`;
    }
    return { ok: false, code: 'pending', message };
  }

  function reportFilters() {
    const allocation = {};
    for (const key of ['preNew', 'preReworked', 'postNew', 'postReworked']) {
      const raw = state.defectAllocation[key];
      allocation[key] = String(raw == null ? '' : raw).trim() === '' ? null : Number(raw);
    }
    return {
      page: state.tab,
      profileId: state.profileId,
      dateFrom: state.dateFrom,
      dateTo: state.dateTo,
      warehouseIds: state.warehouseIds.slice(),
      partyIds: state.partyIds.slice(),
      itemIds: state.itemIds.slice(),
      closed: state.closed,
      allowCurrentPriceFallback: state.allowCurrentPriceFallback,
      horizonDays: state.horizonDays,
      defectAllocation: allocation
    };
  }

  function run() {
    state.result = null;
    return { ...pending('run'), filters: reportFilters() };
  }

  function print() {
    return pending('print');
  }

  function pdf() {
    return pending('pdf');
  }

  function excel() {
    return pending('excel');
  }

  function sheetNode() {
    return null;
  }

  /* ---------------- one-time wiring ---------------- */
  function wire() {
    if (wired) return;
    ui.tabs = document.getElementById('srTabs');
    ui.inputBody = document.getElementById('srInputBody');
    ui.output = document.getElementById('srOutput');
    ui.manager = document.getElementById('srProfileManager');
    ui.inputsToggle = document.getElementById('srInputsToggle');
    ui.inputsReopen = document.getElementById('srInputsReopen');
    if (!ui.tabs || !ui.inputBody || !ui.output || !ui.manager) return;
    wired = true;

    const smartButton = document.getElementById('btnSmartReports');
    if (smartButton) smartButton.addEventListener('click', () => { void show(); });
    const backButton = document.getElementById('btnBackDocReports');
    if (backButton) backButton.addEventListener('click', () => { void back(); });
    ui.tabs.addEventListener('click', (event) => {
      const button = event.target.closest('[data-sr-tab]');
      if (button) selectTab(button.dataset.srTab);
    });
    if (ui.inputsToggle) ui.inputsToggle.addEventListener('click', toggleInputs);
    if (ui.inputsReopen) ui.inputsReopen.addEventListener('click', toggleInputs);

    const actions = {
      btnSmartRun: run,
      btnSmartPrint: print,
      btnSmartPdf: pdf,
      btnSmartExcel: excel
    };
    for (const [id, action] of Object.entries(actions)) {
      const button = document.getElementById(id);
      if (button) button.addEventListener('click', action);
    }

    ui.manager.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      const id = Number(button.dataset.id);
      if (button.dataset.srManager === 'edit-price') {
        const price = state.prices.find((row) => row.id === id);
        if (price) void openPriceModal(price);
      } else if (button.dataset.srManager === 'edit-target') {
        const target = state.savedTargets.find((row) => row.id === id);
        if (target) void openTargetModal(target);
      } else if (button.id === 'srAddProfile') void openProfileModal(null);
      else if (button.id === 'srEditProfile') {
        const profile = currentProfile();
        if (profile) void openProfileModal(profile);
      } else if (button.id === 'srManagePrices') void openPriceModal(null);
      else if (button.id === 'srManageTargets') void openTargetModal(null);
    });
  }

  wire();
  window.SamSmartReports = { load, show, back, run, print, pdf, excel, sheetNode, state };
})();
