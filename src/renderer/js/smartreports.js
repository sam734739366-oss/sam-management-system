'use strict';

/* =====================================================================
   Smart reports — workspace, read-only execution, result pages, SVG charts,
   and print/PDF/Excel adapters over one immutable result snapshot.
   No function here writes documents, lines, receipts, issues, or stock
   moves. Configuration writes use only the smart_* APIs.
   ===================================================================== */
(function () {
  const { el, esc, toast, combo, modal, field, input, textarea, iconTile } = SamUI;
  const ALL = 'الكل';
  const STORE = 'sam.smartreports.v1';

  const TABS = [
    { key: 'items', label: 'حركة الأصناف', icon: 'i-box', tone: 'tone-produce' },
    { key: 'customers', label: 'العملاء والمبيعات', icon: 'i-users', tone: 'tone-ok' },
    { key: 'baskets', label: 'سلة العملاء', icon: 'i-cart', tone: 'tone-buy' }
  ];
  /* legacy pages still render/export correctly even though their tabs are
     hidden — kept for stored results and the export pipeline */
  const KNOWN_PAGES = new Set([...TABS.map((tab) => tab.key), 'production', 'ranking', 'ready', 'plans']);

  const ROLE_DEFS = [
    { key: 'raw_new', label: 'خام جديد', source: 'prod_issue' },
    { key: 'raw_reworked', label: 'خام محرز', source: 'prod_issue' },
    { key: 'raw_return', label: 'خام مرتجع للمخزن', source: 'prod_issue' },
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

  const ROLE_SOURCE_KEYS = {
    raw_new: ['prod_issue'],
    raw_reworked: ['prod_issue'],
    raw_return: ['prod_issue', 'prod_receipt'],
    good: ['prod_receipt'],
    defect_pre: ['prod_receipt'],
    defect_post: ['prod_receipt'],
    ready_made: ['sale', 'sale_return'],
    excluded: ['prod_issue', 'prod_receipt', 'sale', 'sale_return']
  };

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
    { key: 'fiscal', label: 'السنة المالية' },
    { key: 'all', label: 'كل الفترات' },
    { key: 'today', label: 'اليوم' },
    { key: 'd7', label: 'آخر ٧ أيام' },
    { key: 'd30', label: 'آخر ٣٠ يوم' },
    { key: 'd90', label: 'آخر ٩٠ يوم' },
    { key: 'month', label: 'هذا الشهر' }
  ];

  const state = {
    tab: 'items',
    active: false,
    inputsCollapsed: false,
    loading: false,
    profileId: null,
    profiles: [],
    prices: [],
    savedTargets: [],
    period: 'fiscal',
    fiscalYear: null,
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
    running: false,
    result: null,
    exportSheets: Object.freeze([])
  };

  const ref = { items: [], parties: [], warehouses: [], profiles: [] };
  const ui = {};
  const combos = {};
  let wired = false;
  let loadToken = 0;
  let configToken = 0;
  let runToken = 0;
  let exportBusy = false;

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

  function clearResult(cancelRun = true) {
    if (cancelRun) {
      runToken += 1;
      state.running = false;
    }
    state.result = null;
    state.exportSheets = Object.freeze([]);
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

  /* V17 — the item name wears its packing badge in a different colour */
  function itemNameWithPack(itemId, name) {
    const item = ref.items.find((x) => Number(x.id) === Number(itemId));
    const pack = item && window.SamUnits && SamUnits.packBadge ? SamUnits.packBadge(item) : '';
    return `<b>${esc(name)}</b>${pack}`;
  }

  function itemQuantityBreakdown(itemId, quantities, values) {
    const item = ref.items.find((candidate) => Number(candidate.id) === Number(itemId));
    if (!item || !SamUnits.unitsOf(item).length) return '';
    return quantities.map(([key, label]) => {
      const amount = Number(values[key]);
      return Number.isInteger(amount) && amount !== 0
        ? `${label ? `${label}: ` : ''}${SamUnits.describeQuantity(item, amount)}`
        : '';
    }).filter(Boolean).join(' · ');
  }

  function addItemQuantityDetails(result) {
    const quantities = result.page === 'plans'
      ? [['forecast', 'التوقع'], ['conservative', 'محافظ'], ['optimistic', 'متفائل']]
      : [['netQty', 'صافي الكمية']];
    const rows = array(result.rows).map((row) => {
      const itemId = row.entityType === 'item' ? row.id : row.itemId;
      const unitBreakdown = itemQuantityBreakdown(itemId, quantities, row);
      const basket = array(row.basket).map((entry) => {
        const detail = itemQuantityBreakdown(entry.itemId, [['netQty', '']], entry);
        return detail ? { ...entry, unitBreakdown: detail } : entry;
      });
      return {
        ...row,
        ...(unitBreakdown ? { unitBreakdown } : {}),
        ...(Array.isArray(row.basket) ? { basket } : {})
      };
    });
    return { ...result, rows };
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
    if (valid) return { ...valid, estimated: !state.dateTo };
    if (!state.allowCurrentPriceFallback) return null;
    const current = state.prices
      .filter((row) => row.role === role && validAt(row, SamUI.today()))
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
    clearResult();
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
          <div class="sr-check sr-check-fixed" id="srExcludeCustomerRaw"><span class="sr-fixed-badge">ثابت</span><span>استبعاد خام العميل والدفعات المرتبطة به — قاعدة محاسبية مفعّلة دائماً في التقارير الذكية.</span></div>
          <label class="sr-check" id="srChkCurrentPrice"><input type="checkbox" id="srCurrentPrice" /><span>استخدام السعر الحالي تقديرياً عند غياب سعر صالح للفترة.</span></label>
          <label class="sr-check" id="srChkCompareHistory"><input type="checkbox" id="srCompareHistory" /><span>مقارنة التالف بالسجل التاريخي للمدد المغلقة.</span></label>
          <label class="sr-check" id="srChkCompareTargets"><input type="checkbox" id="srCompareTargets" /><span>مقارنة التالف بالهدف اليدوي لكل حالة.</span></label>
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
        clearResult();
        renderOutputPlaceholder();
      });
    }
    ui.currency.addEventListener('change', () => {
      state.currency = ui.currency.value.trim() || 'ريال يمني';
      ui.currency.value = state.currency;
      filtersChanged();
      writeStore();
    });
    ui.currentPrice.addEventListener('change', () => { state.allowCurrentPriceFallback = ui.currentPrice.checked; filtersChanged(); writeStore(); });
    ui.compareHistory.addEventListener('change', () => { state.compareHistory = ui.compareHistory.checked; filtersChanged(); writeStore(); });
    ui.compareTargets.addEventListener('change', () => { state.compareTargets = ui.compareTargets.checked; filtersChanged(); writeStore(); });
    ui.showQuality.addEventListener('change', () => {
      state.showQuality = ui.showQuality.checked;
      if (state.result) renderResult(state.result);
      writeStore();
    });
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
    paintPreferences();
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
      if (period.key === 'fiscal' && !state.fiscalYear) continue;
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

  function paintPreferences() {
    if (!ui.currency) return;
    ui.currency.value = state.currency;
    ui.currentPrice.checked = state.allowCurrentPriceFallback;
    ui.compareHistory.checked = state.compareHistory;
    ui.compareTargets.checked = state.compareTargets;
    ui.showQuality.checked = state.showQuality;
    ui.note.value = state.note;
  }

  function paintContext() {
    if (!ui.inputBody) return;
    const sales = true;
    const plans = false;
    const ready = false;
    const production = false;
    const baskets = state.tab === 'baskets';
    const hidden = {
      srProfileSection: !production,
      srClosed: !production,
      /* sales tabs keep it lean: the period and warehouses only matter for
         items/customers; baskets always spans every period and party */
      srPeriodSection: baskets,
      srWarehouseSection: baskets,
      srPartySection: state.tab !== 'customers',
      srItemSection: state.tab !== 'items',
      srHorizonSection: !plans,
      srRolesSection: !production,
      srPricesSection: !production,
      srTargetsSection: !production,
      srAllocationSection: !production,
      /* production-only toggles stay out of the sales reports */
      srChkCurrentPrice: !production,
      srChkCompareHistory: !production,
      srChkCompareTargets: !production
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
    if (key === 'fiscal' && !state.fiscalYear) key = 'all';
    state.period = key;
    const today = localDate();
    if (key === 'fiscal') {
      state.dateFrom = state.fiscalYear.startDate;
      state.dateTo = state.fiscalYear.endDate;
    } else if (key === 'all') {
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
    clearResult();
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
    /* V38 — reports open on the viewed fiscal year; the older periods stay
       one chip away, and «كل الفترات» remains for a deliberate look back */
    try { state.fiscalYear = await SamDB.call('fiscalViewYear'); }
    catch (error) { state.fiscalYear = null; }
    if (state.period === 'fiscal') {
      if (state.fiscalYear) { state.dateFrom = state.fiscalYear.startDate; state.dateTo = state.fiscalYear.endDate; }
      else { state.period = 'all'; state.dateFrom = ''; state.dateTo = ''; }
    }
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
    clearResult();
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
  async function modalWithAsyncSave({ title, body, saveLabel, onSave, width = 'min(960px, calc(100vw - 24px))' }) {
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
      const allowedSources = ROLE_SOURCE_KEYS[role.key];
      for (const option of SOURCE_DEFS) {
        if (!allowedSources.includes(option.key)) continue;
        const node = el('option', '', esc(option.label));
        node.value = option.key;
        source.appendChild(node);
      }
      const storedSource = mappings[0]?.source_kind;
      source.value = allowedSources.includes(storedSource) ? storedSource : role.source;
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

  /* ---------------- result formatting and shared building blocks ---------------- */
  const CONDITION_LABELS = { combined: 'إجمالي', new: 'خام جديد', reworked: 'خام محرز' };
  const STATUS_LABELS = {
    matched: 'مطابق', shortage: 'عجز غير مفسّر', overage: 'زيادة غير مفسّرة',
    wip: 'قيد التشغيل', incompatible: 'وحدات غير متوافقة', incomplete: 'غير مكتمل'
  };
  const ATTRIBUTION_LABELS = { automatic: 'تلقائي', manual: 'يدوي', unavailable: 'غير متاح', combined: 'مجمّع' };
  const DEFECT_LABELS = {
    normal: 'ضمن الهدف', above_target: 'فوق الهدف', high: 'مرتفع',
    target_only: 'مقارنة بالهدف فقط', no_data: 'لا توجد بيانات'
  };
  const CONFIDENCE_LABELS = { high: 'مرتفع', medium: 'متوسط', low: 'منخفض', unmeasured: 'غير مقاسة' };
  const SECTION_META = {
    top_products: { title: 'الأصناف الأكثر مبيعاً', icon: 'i-chart', tone: 'tone-ok' },
    bottom_products: { title: 'الأصناف الأقل مبيعاً', icon: 'i-chart', tone: 'tone-warn' },
    top_customers: { title: 'العملاء الأكثر شراءً', icon: 'i-users', tone: 'tone-info' },
    bottom_customers: { title: 'العملاء الأقل شراءً', icon: 'i-users', tone: 'tone-adjust' },
    inactive_customers: { title: 'العملاء غير النشطين', icon: 'i-user', tone: 'tone-plain' },
    incomplete_customers: { title: 'عملاء ببيانات ناقصة', icon: 'i-info', tone: 'tone-warn' },
    return_only_products: { title: 'أصناف بمرتجعات صافية فقط', icon: 'i-return', tone: 'tone-warn' },
    zero_sale_products: { title: 'أصناف لم تُباع خلال الفترة', icon: 'i-box', tone: 'tone-plain' },
    stagnant_products: { title: 'أصناف لم تتحرك في الفترة', icon: 'i-box', tone: 'tone-warn' }
  };
  const PERCENT_KEYS = new Set([
    'defect_rate', 'defectRate', 'yieldRate', 'baselineMedian', 'baselineP75', 'baseline_median', 'baseline_p75', 'target',
    'share', 'wape', 'multi_item_rate', 'top5_concentration', 'top10_concentration'
  ]);
  const MONEY_KEYS = new Set([
    'rawCost', 'raw_cost', 'productionValue', 'production_value', 'margin',
    'netValue', 'net_value', 'cost', 'salePrice', 'sale_price',
    'estimatedRevenue', 'estimated_revenue', 'estimatedCost', 'estimated_cost', 'estimatedProfit', 'estimated_profit'
  ]);
  const CHART_COLORS = ['#1d4ed8', '#059669', '#d97706', '#dc2626', '#7c3aed', '#0891b2'];
  const QUALITY_LABELS = {
    baseline_insufficient: 'سجل تاريخي غير كافٍ',
    condition_allocation_manual: 'توزيع التالف يدوي',
    condition_outputs_shared: 'مخرجات مشتركة بين الحالتين',
    condition_outputs_single: 'مخرجات حالة واحدة',
    customer_material_excluded: 'استبعاد مواد العملاء',
    customer_raw_excluded: 'استبعاد خام العملاء',
    invoice_values_complete: 'قيم الفواتير مكتملة',
    invoice_values_missing: 'قيم فواتير ناقصة',
    invoice_values_mixed: 'قيم فواتير مختلطة',
    ledger_consistent: 'السجلات متوافقة',
    ledger_mismatch: 'اختلاف في السجلات',
    mappings_complete: 'روابط الإنتاج مكتملة',
    mappings_incomplete: 'روابط الإنتاج ناقصة',
    period_closed: 'الفترة مغلقة',
    period_wip: 'الفترة مفتوحة',
    plan_backtest_insufficient: 'اختبار تاريخي غير كافٍ',
    plan_backtest_sufficient: 'اختبار تاريخي كافٍ',
    plan_history_insufficient: 'تاريخ غير كافٍ',
    plan_history_sufficient: 'تاريخ كافٍ',
    plan_no_sales: 'لا توجد مبيعات',
    plan_wape_mixed_units: 'وحدات متعددة',
    plan_wape_unmeasurable: 'WAPE غير قابل للقياس',
    prices_complete: 'الأسعار مكتملة',
    prices_estimated: 'أسعار تقديرية',
    prices_missing: 'أسعار ناقصة',
    ready_mapping_ambiguous: 'ربط الأصناف الجاهزة ملتبس',
    ready_mappings_active: 'روابط المنتجات الجاهزة نشطة',
    ready_mappings_missing: 'روابط المنتجات الجاهزة ناقصة',
    ready_prices_complete: 'أسعار المنتجات الجاهزة مكتملة',
    ready_prices_estimated: 'أسعار المنتجات الجاهزة تقديرية',
    ready_prices_missing: 'أسعار المنتجات الجاهزة ناقصة',
    ready_separate_from_production: 'الجاهز منفصل عن الإنتاج',
    sales_quantities_invalid: 'كميات مبيعات غير صالحة',
    sales_scope: 'نطاق المبيعات',
    units_compatible: 'الوحدات متوافقة',
    units_incompatible: 'وحدات غير متوافقة',
    units_separated: 'الوحدات منفصلة',
    unmapped_production_lines: 'سطور إنتاج غير مربوطة'
  };
  const ENTITY_LABELS = { customer: 'عميل', item: 'صنف' };
  const CHART_TYPE_LABELS = { stack: 'مكدس', bars: 'أعمدة', line: 'خطوط', donut: 'حلقي' };
  const LEVEL_LABELS = { ok: 'سليم', warn: 'تحذير', bad: 'خلل' };
  const SOURCE_LABELS = {
    'documents/doc_lines/stock_moves/items/parties + smart_profiles/smart_profile_items/smart_prices': 'مستندات المخزون والحركات والأصناف والعملاء + إعدادات القوالب والأسعار',
    'documents/doc_lines/stock_moves + smart_profiles/smart_profile_items/smart_prices': 'مستندات المخزون والحركات + إعدادات القوالب والأسعار',
    'documents/doc_lines/stock_moves/items/parties': 'مستندات المخزون والحركات والأصناف والعملاء',
    'documents/doc_lines/stock_moves + smart_profiles/smart_prices/smart_targets/smart_periods': 'مستندات المخزون والحركات + إعدادات القوالب والأسعار والأهداف والفترات'
  };

  function sourceText(source) {
    if (missing(source)) return '—';
    const raw = String(source);
    return SOURCE_LABELS[raw] || raw;
  }

  function missing(value) {
    return value == null || value === '' || (typeof value === 'number' && !Number.isFinite(value));
  }

  function numberText(value, digits = 2) {
    return Number(value).toLocaleString('en-US', { maximumFractionDigits: digits });
  }

  function valueText(value, key = '', unit = '') {
    if (missing(value)) return '—';
    if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
    if (typeof value === 'number') {
      if (PERCENT_KEYS.has(key) || unit === 'نسبة') return `${numberText(value * 100)}%`;
      return numberText(value);
    }
    if (key === 'confidence' && CONFIDENCE_LABELS[value]) return CONFIDENCE_LABELS[value];
    return String(value);
  }

  function dateText(value) {
    if (missing(value)) return '—';
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value);
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString('ar-EG-u-nu-latn', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    });
  }

  function toneClass(tone) {
    return ({ info: 'tone-info', ok: 'tone-ok', warn: 'tone-warn', bad: 'tone-adjust', neutral: 'tone-plain' })[tone]
      || 'tone-info';
  }

  function iconFor(key) {
    if (MONEY_KEYS.has(key)) return 'i-money';
    if (PERCENT_KEYS.has(key)) return 'i-scale';
    if (['customers', 'partyName', 'invoices', 'distinctItems'].includes(key)) return 'i-users';
    if (['horizonDays', 'horizon_days', 'historyDays', 'history_days', 'lastPurchase'].includes(key)) return 'i-calendar';
    if (['issued', 'good', 'accounted', 'difference', 'netQty', 'net_qty', 'forecast'].includes(key)) return 'i-box';
    return 'i-chart';
  }

  function clonePlain(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function deepFreeze(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    for (const child of Object.values(value)) deepFreeze(child);
    return Object.freeze(value);
  }

  function safeColor(value, fallback = '#1d4ed8') {
    const color = String(value || '');
    return /^#[0-9a-f]{3,8}$/i.test(color) || /^rgba?\([\d\s.,%]+\)$/i.test(color) ? color : fallback;
  }

  function badge(text, tone = 'neutral') {
    return `<span class="sr-badge ${toneClass(tone)}">${esc(text)}</span>`;
  }

  function unitSuffix(item) {
    return item.unit && item.unit !== 'نسبة' ? ` ${item.unit}` : '';
  }

  function summaryConclusion(result) {
    const items = array(result.summary);
    if (!items.length) return '';
    const byKey = new Map(items.map((item) => [item.key, item]));
    const priorities = {
      production: ['issued', 'good', 'defect_rate', 'production_value', 'margin'],
      customers: ['net_value', 'active_customers', 'invoices', 'top5_concentration'],
      ranking: ['products', 'buyers', 'inactive', 'top5_concentration'],
      ready: ['ready_items', 'net_qty', 'estimated_revenue', 'estimated_profit'],
      plans: ['horizon_days', 'forecast_items', 'confidence', 'wape']
    };
    const keys = priorities[result.page] || items.map((item) => item.key);
    const chosen = keys.map((key) => byKey.get(key)).filter((item) => item && !missing(item.value));
    const parts = (chosen.length ? chosen : items.filter((item) => !missing(item.value))).slice(0, 3)
      .map((item) => `${item.label} ${valueText(item.value, item.key, item.unit)}${unitSuffix(item)}`);
    if (!parts.length) return '';
    const lead = result.page === 'plans' ? 'خطة التوقع: ' : 'خلال الفترة، ';
    return `${lead}${parts.join('، ')}.`;
  }

  function summaryAlerts(result) {
    const alerts = [];
    const add = (level, textValue) => {
      const cleaned = String(textValue == null ? '' : textValue).trim();
      if (cleaned && !alerts.some((item) => item.text === cleaned)) alerts.push({ level, text: cleaned });
    };
    const totals = result.totals && typeof result.totals === 'object' ? result.totals : {};
    const rows = array(result.rows);
    const page = result.page;
    if (page === 'production') {
      if (totals.unitsCompatible === false) add('bad', 'وحدات القياس غير متوافقة؛ لا تُجمع الكميات.');
      if (totals.mappingsComplete === false) add('warn', 'روابط الإنتاج غير مكتملة.');
      if (totals.closed === false) add('warn', 'الفترة مفتوحة: الفرق يمثل خاماً قيد التشغيل.');
      if (totals.closed !== false && Number(totals.difference) > 0) {
        const unit = (array(result.summary).find((item) => item.key === 'issued') || {}).unit || '';
        add('bad', `فرق غير مفسّر: ${numberText(totals.difference)}${unit ? ` ${unit}` : ''}.`);
      }
      if (rows.some((row) => row.defectStatus === 'high')) add('warn', 'نسبة التالف مرتفعة في بعض الحالات.');
      if (Number(totals.margin) < 0) add('bad', 'هامش الإنتاج التقديري سالب.');
    } else if (page === 'customers') {
      if (Number(totals.missingValueDocs) > 0) add('warn', `${numberText(totals.missingValueDocs)} فاتورة بلا قيمة صالحة؛ الإيراد والحصص غير مكتملة.`);
      if (Number(totals.possiblyMixedValueDocs) > 0) add('warn', `${numberText(totals.possiblyMixedValueDocs)} مستند بأجر نفخ مختلط؛ القيمة غير محتسبة.`);
    } else if (page === 'ranking') {
      if (array(totals.incompleteCustomers).length) add('warn', `${numberText(array(totals.incompleteCustomers).length)} عملاء ببيانات ناقصة.`);
      if (array(totals.inactiveCustomers).length) add('info', `${numberText(array(totals.inactiveCustomers).length)} عملاء غير نشطين خلال الفترة.`);
    } else if (page === 'ready') {
      if (Number(totals.pricesMissing) > 0) add('warn', `${numberText(totals.pricesMissing)} أصناف بلا تكلفة أو سعر بيع؛ الربح غير محتسب لها.`);
      if (totals.estimated === true) add('warn', 'تشمل القيم صفوفاً تقديرية لاستخدام سعر حالي بديل.');
    } else if (page === 'plans') {
      if (totals.dataSufficient === false) add('warn', 'التاريخ غير كافٍ لبعض الأصناف؛ التوقعات أقل موثوقية.');
      if (totals.backtestSufficient === false) add('warn', 'الاختبار التاريخي غير كافٍ؛ WAPE والثقة غير مقاسة.');
      if (missing(totals.wape) && totals.dataSufficient !== false) add('warn', 'WAPE غير متاح؛ الثقة غير مقاسة.');
    }
    for (const item of array(result.quality)) {
      if ((item.level === 'warn' || item.level === 'bad') && alerts.length < 4) add(item.level, item.text);
    }
    if (!alerts.length) add('ok', 'لا توجد تنبيهات جوهرية؛ البيانات مكتملة ضمن النطاق المحدد.');
    return alerts.slice(0, 4);
  }

  function summaryColumns(count) {
    if (count <= 5) return Math.max(1, count);
    if (count <= 10) return Math.ceil(count / 2);
    return Math.ceil(count / Math.ceil(count / 5));
  }

  function summaryHtml(result) {
    const items = array(result.summary);
    if (!items.length) return '';
    const conclusion = summaryConclusion(result);
    const alerts = summaryAlerts(result);
    return `<section class="sr-exec" aria-label="الملخص التنفيذي">
      <header class="sr-exec-head">
        <div class="sr-exec-title">${iconTile('i-list', 'tone-info', 'sm')}<div><h3>الملخص التنفيذي</h3><p>أهم الأرقام والاستنتاجات وتنبيهات الجودة</p></div></div>
      </header>
      <div class="sr-kpi-grid" style="--sr-kpi-cols:${summaryColumns(items.length)}">${items.map((item) => `
        <article class="sr-kpi ${toneClass(item.tone)}" data-sr-key="${esc(item.key)}">
          ${iconTile(iconFor(item.key), toneClass(item.tone), 'md')}
          <div class="sr-kpi-copy">
            <span class="sr-kpi-label">${esc(item.label)}</span>
            <strong class="sr-kpi-value">${esc(valueText(item.value, item.key, item.unit))}</strong>
            ${item.unit && item.unit !== 'نسبة' ? `<small class="sr-kpi-unit">${esc(item.unit)}</small>` : ''}
          </div>
        </article>`).join('')}</div>
      ${conclusion ? `<div class="sr-exec-conclusion">${iconTile('i-info', 'tone-info', 'xs')}<p>${esc(conclusion)}</p></div>` : ''}
      ${alerts.length ? `<div class="sr-exec-alerts" aria-label="تنبيهات قصيرة">${alerts.map((alert) => `<span class="sr-alert ${toneClass(alert.level === 'ok' ? 'ok' : alert.level === 'bad' ? 'bad' : alert.level === 'info' ? 'info' : 'warn')}">${esc(alert.text)}</span>`).join('')}</div>` : ''}
    </section>`;
  }

  function htmlTable({ columns, rows, empty = 'لا توجد بيانات.', className = '', rowAttrs = null }) {
    const body = rows.length ? rows.map((row, index) => `
      <tr ${rowAttrs ? rowAttrs(row, index) : ''}>${columns.map((column) => `
        <td data-sr-field="${esc(column.key)}" class="${column.align === 'end' ? 'sr-num' : ''}">${column.render ? column.render(row) : esc(valueText(row[column.key], column.key))}</td>`).join('')}</tr>`).join('')
      : `<tr><td colspan="${columns.length}" class="sr-table-empty">${esc(empty)}</td></tr>`;
    return `<div class="sr-table-wrap"><table class="sr-table ${className}">
      <thead><tr>${columns.map((column) => `<th class="${column.align === 'end' ? 'sr-num' : ''}">${esc(column.label)}</th>`).join('')}</tr></thead>
      <tbody>${body}</tbody>
    </table></div>`;
  }

  function resultHeader(result) {
    const tab = TABS.find((item) => item.key === result.page) || TABS[0];
    return `<header class="sr-result-head">
      <div class="sr-result-title">${iconTile(tab.icon, tab.tone, 'lg')}
        <div><h2>${esc(result.title || tab.label)}</h2><p>${esc(result.subtitle || '')}</p></div>
      </div>
      <div class="sr-result-stamp"><span>وقت الإنشاء</span><b>${esc(dateText(result.generatedAt))}</b></div>
    </header>`;
  }

  function qualityHtml(result) {
    if (!state.showQuality || !array(result.quality).length) return '';
    return `<section class="sr-quality" aria-label="مؤشرات جودة البيانات">
      ${sectionTitle('i-info', 'tone-info', 'مؤشرات جودة البيانات')}
      <div class="sr-quality-list">${array(result.quality).map((item) => `
        <article class="sr-quality-item ${toneClass(item.level)}" data-sr-quality="${esc(item.level)}">
          ${badge(LEVEL_LABELS[item.level] || item.level, item.level)}
          <div><b>${esc(QUALITY_LABELS[item.code] || item.code)}</b><p>${esc(item.text)}</p></div>
        </article>`).join('')}</div>
    </section>`;
  }

  function provenanceHtml(result) {
    const provenance = result.provenance || {};
    return `<details class="sr-provenance"><summary>مصدر البيانات وقواعد الحساب</summary>
      <p><b>المصدر:</b> ${esc(sourceText(provenance.source))}</p>
      ${array(provenance.rules).length ? `<ul>${array(provenance.rules).map((rule) => `<li>${esc(rule)}</li>`).join('')}</ul>` : ''}
    </details>`;
  }

  /* ---------------- dependency-free inline SVG charts ---------------- */
  function svgFrame(key, title, width, height, content, description) {
    const id = `sr-chart-${String(key || 'chart').replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    return `<svg class="sr-svg" style="display:block;width:100%;height:auto;background:#fff" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"
      role="img" aria-labelledby="${id}-title ${id}-desc">
      <title id="${id}-title">${esc(title)}</title><desc id="${id}-desc">${esc(description || title)}</desc>${content}</svg>`;
  }

  function emptyChart(key, title, message = 'لا توجد بيانات متاحة للرسم.') {
    return svgFrame(key, title, 720, 190, `
      <rect x="1" y="1" width="718" height="188" rx="14" fill="#f8fafc" stroke="#d7e1ee"/>
      <text x="360" y="102" text-anchor="middle" direction="rtl" font-size="16" fill="#526176">${esc(message)}</text>`);
  }

  function svgStack(chart) {
    const segments = array(chart.segments).filter((segment) => Number.isFinite(Number(segment.value)) && Number(segment.value) >= 0);
    const total = Number(chart.total);
    if (!segments.length || !Number.isFinite(total) || total <= 0) return emptyChart(chart.key, chart.title);
    const sum = segments.reduce((acc, segment) => acc + Number(segment.value), 0);
    const denominator = sum > total ? sum : total;
    let x = 42;
    const shapes = segments.map((segment, index) => {
      const value = Number(segment.value);
      const width = 636 * value / denominator;
      const current = x;
      x += width;
      if (width <= 0) return '';
      const percent = total > 0 ? value / total * 100 : 0;
      const percentLabel = `${numberText(percent)}%`;
      const withLabel = `${segment.label} ${percentLabel}`;
      const fullWidth = String(withLabel).length * 6.8 + 16;
      const inside = width >= fullWidth ? withLabel : width >= 54 ? percentLabel : '';
      return `<g><rect x="${current.toFixed(2)}" y="58" width="${width.toFixed(2)}" height="48" rx="4"
        fill="${safeColor(segment.color, CHART_COLORS[index % CHART_COLORS.length])}">
        <title>${esc(segment.label)}: ${esc(valueText(value))} (${esc(numberText(percent))}%)</title></rect>
        ${inside ? `<text x="${(current + width / 2).toFixed(2)}" y="88" text-anchor="middle" direction="rtl" font-size="12.5" font-weight="700" fill="#ffffff">${esc(inside)}</text>` : ''}</g>`;
    }).join('');
    return svgFrame(chart.key, chart.title, 720, 190, `
      <text x="678" y="30" text-anchor="start" direction="rtl" font-size="13" fill="#526176">الإجمالي: ${esc(valueText(chart.total))}</text>
      <rect x="42" y="58" width="636" height="48" rx="7" fill="#eef3f9"/>
      ${shapes}
      <line x1="42" y1="122" x2="678" y2="122" stroke="#cbd5e1"/>
      <text x="42" y="146" text-anchor="start" direction="rtl" font-size="12" fill="#526176">٠٪</text>
      <text x="360" y="146" text-anchor="middle" direction="rtl" font-size="12" fill="#526176">٥٠٪</text>
      <text x="678" y="146" text-anchor="start" direction="rtl" font-size="12" fill="#526176">١٠٠٪</text>`,
    'أعمدة مكدسة توضح نسبة كل مخرج من الإجمالي.');
  }

  function svgBars(chart) {
    const labels = array(chart.labels).map((label) => String(label));
    const series = array(chart.series);
    const values = series.flatMap((item) => array(item.values)).filter((value) => Number.isFinite(Number(value)));
    if (!labels.length || !series.length || !values.length) return emptyChart(chart.key, chart.title);
    const numbers = values.map(Number);
    let min = Math.min(0, ...numbers);
    let max = Math.max(0, ...numbers);
    if (min === max) max = min + 1;
    const percentAxis = series.length > 0 && series.every((item) => PERCENT_KEYS.has(item.key));
    const left = 58, top = 42, width = 626, height = 174, bottom = top + height;
    const yOf = (value) => top + (max - value) / (max - min) * height;
    const zero = yOf(0);
    const grid = Array.from({ length: 5 }, (_, index) => {
      const value = min + (max - min) * index / 4;
      const y = yOf(value);
      return `<line x1="${left}" y1="${y.toFixed(2)}" x2="${left + width}" y2="${y.toFixed(2)}" stroke="#e2e8f0"/>
        <text x="${left - 8}" y="${(y + 4).toFixed(2)}" text-anchor="end" direction="ltr" font-size="11" fill="#64748b">${esc(percentAxis ? `${numberText(value * 100)}%` : numberText(value))}</text>`;
    }).join('');
    const groupWidth = width / labels.length;
    const slot = Math.max(10, (groupWidth - 12) / Math.max(1, series.length));
    const barWidth = Math.min(36, slot * 0.68);
    const showValues = slot >= 40 && labels.length * series.length <= 24;
    const labelSize = labels.length > 8 ? 10.5 : 11.5;
    const bars = labels.map((label, labelIndex) => {
      const center = left + groupWidth * labelIndex + groupWidth / 2;
      const cells = series.map((item, seriesIndex) => {
        const raw = array(item.values)[labelIndex];
        const x = center + (seriesIndex - (series.length - 1) / 2) * slot - barWidth / 2;
        if (missing(raw) || !Number.isFinite(Number(raw))) {
          return `<text x="${x + barWidth / 2}" y="${zero - 7}" text-anchor="middle" direction="ltr" font-size="12" fill="#64748b">—</text>`;
        }
        const value = Number(raw);
        const y = value >= 0 ? yOf(value) : zero;
        const barHeight = Math.max(1, Math.abs(yOf(value) - zero));
        return `<g><rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barWidth.toFixed(2)}" height="${barHeight.toFixed(2)}" rx="4"
          fill="${safeColor(item.color, CHART_COLORS[seriesIndex % CHART_COLORS.length])}"><title>${esc(label)} — ${esc(item.label)}: ${esc(valueText(value, item.key))}</title></rect>
          ${showValues ? `<text x="${(x + barWidth / 2).toFixed(2)}" y="${(value >= 0 ? y - 6 : y + barHeight + 14).toFixed(2)}" text-anchor="middle" direction="ltr" font-size="10.5" fill="#334155">${esc(valueText(value, item.key))}</text>` : ''}</g>`;
      }).join('');
      const shortLabel = label.length > 13 ? `${label.slice(0, 12)}…` : label;
      return `${cells}<text x="${center.toFixed(2)}" y="${bottom + 25}" text-anchor="middle" direction="rtl" font-size="${labelSize}" fill="#334155">${esc(shortLabel)}</text>`;
    }).join('');
    return svgFrame(chart.key, chart.title, 720, 280, `${grid}
      <line x1="${left}" y1="${zero.toFixed(2)}" x2="${left + width}" y2="${zero.toFixed(2)}" stroke="#94a3b8"/>
      ${bars}`, 'أعمدة مجمعة تقارن القيم بين الفئات والسلاسل.');
  }

  function svgLine(chart) {
    const labels = array(chart.labels).map((label) => String(label));
    const series = array(chart.series);
    const values = series.flatMap((item) => array(item.values)).filter((value) => Number.isFinite(Number(value)));
    if (!labels.length || !series.length || !values.length) return emptyChart(chart.key, chart.title);
    const numbers = values.map(Number);
    let min = Math.min(0, ...numbers);
    let max = Math.max(0, ...numbers);
    if (min === max) max = min + 1;
    const left = 62, top = 42, width = 620, height = 174, bottom = top + height;
    const xOf = (index) => labels.length === 1 ? left + width / 2 : left + width * index / (labels.length - 1);
    const yOf = (value) => top + (max - value) / (max - min) * height;
    const grid = Array.from({ length: 5 }, (_, index) => {
      const value = min + (max - min) * index / 4;
      const y = yOf(value);
      return `<line x1="${left}" y1="${y.toFixed(2)}" x2="${left + width}" y2="${y.toFixed(2)}" stroke="#e2e8f0"/>
        <text x="${left - 8}" y="${(y + 4).toFixed(2)}" text-anchor="end" direction="ltr" font-size="11" fill="#64748b">${esc(numberText(value))}</text>`;
    }).join('');
    const lines = series.map((item, seriesIndex) => {
      const rawValues = array(item.values);
      const color = safeColor(item.color, CHART_COLORS[seriesIndex % CHART_COLORS.length]);
      const runs = [];
      let run = [];
      rawValues.forEach((raw, index) => {
        if (missing(raw) || !Number.isFinite(Number(raw))) {
          if (run.length) runs.push(run);
          run = [];
          return;
        }
        run.push({ x: xOf(index), y: yOf(Number(raw)), value: Number(raw), index });
      });
      if (run.length) runs.push(run);
      const paths = runs.map((points) => `<polyline points="${points.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ')}"
        fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`).join('');
      const dots = runs.flatMap((points) => points.map((point) => `<circle cx="${point.x.toFixed(2)}" cy="${point.y.toFixed(2)}" r="4" fill="#ffffff" stroke="${color}" stroke-width="2.5">
        <title>${esc(labels[point.index])} — ${esc(item.label)}: ${esc(valueText(point.value, item.key))}</title></circle>`)).join('');
      const gaps = labels.map((label, index) => missing(rawValues[index]) || !Number.isFinite(Number(rawValues[index]))
        ? `<text x="${xOf(index).toFixed(2)}" y="${top + 16}" text-anchor="middle" direction="rtl" font-size="12" fill="#64748b">—</text>` : '').join('');
      return `${paths}${dots}${gaps}`;
    }).join('');
    const xLabels = labels.map((label, index) => `<text x="${xOf(index).toFixed(2)}" y="${bottom + 25}" text-anchor="middle" direction="rtl" font-size="${labels.length > 8 ? 10.5 : 12}" fill="#334155">${esc(label.length > 12 ? `${label.slice(0, 11)}…` : label)}</text>`).join('');
    return svgFrame(chart.key, chart.title, 720, 280, `${grid}${lines}${xLabels}`, 'خطوط زمنية تقارن السيناريوهات عبر فترات التوقع.');
  }

  function svgDonut(chart) {
    const segments = array(chart.segments);
    if (!segments.length) return emptyChart(chart.key, chart.title);
    const valid = (segment) => !missing(segment.value) && Number.isFinite(Number(segment.value)) && Number(segment.value) >= 0;
    const valued = segments.filter(valid);
    const total = valued.reduce((sum, segment) => sum + Number(segment.value), 0);
    const height = Math.max(260, 90 + (segments.length - 1) * 34);
    let offset = 0;
    const rings = total > 0 ? segments.map((segment, index) => {
      if (!valid(segment)) return '';
      const value = Number(segment.value);
      const percent = value / total * 100;
      const current = offset;
      offset += percent;
      return `<circle cx="190" cy="130" r="82" fill="none" pathLength="100"
        stroke="${safeColor(segment.color, CHART_COLORS[index % CHART_COLORS.length])}" stroke-width="34"
        stroke-dasharray="${percent.toFixed(4)} ${(100 - percent).toFixed(4)}" stroke-dashoffset="${(-current).toFixed(4)}"
        transform="rotate(-90 190 130)"><title>${esc(segment.label)}: ${esc(valueText(value))} (${esc(numberText(percent))}%)</title></circle>`;
    }).join('') : '';
    const legend = segments.map((segment, index) => {
      const y = 62 + index * 34;
      const available = valid(segment);
      const color = available ? safeColor(segment.color, CHART_COLORS[index % CHART_COLORS.length]) : '#cbd5e1';
      const percent = available && total > 0 ? `${numberText(Number(segment.value) / total * 100)}%` : '—';
      const rawLabel = String(segment.label == null ? '' : segment.label);
      const shortLabel = rawLabel.length > 22 ? `${rawLabel.slice(0, 21)}…` : rawLabel;
      return `<rect x="356" y="${y - 11}" width="13" height="13" rx="3" fill="${color}"/>
        <text x="382" y="${y}" text-anchor="end" direction="rtl" font-size="13" fill="#334155">${esc(shortLabel)}</text>
        <text x="676" y="${y}" text-anchor="end" direction="ltr" font-size="13" font-weight="700" fill="#13233d">${esc(available ? `${valueText(segment.value)} · ${percent}` : '— · —')}</text>`;
    }).join('');
    return svgFrame(chart.key, chart.title, 720, height, `
      <circle cx="190" cy="130" r="82" fill="none" stroke="#eef3f9" stroke-width="34"/>${rings}
      <text x="190" y="124" text-anchor="middle" direction="rtl" font-size="13" fill="#526176">الإجمالي</text>
      <text x="190" y="150" text-anchor="middle" direction="ltr" font-size="22" font-weight="800" fill="#13233d">${esc(valued.length ? valueText(total) : '—')}</text>${legend}`,
    'حلقة دائمية توضح حصة كل جزء من الإجمالي.');
  }

  function chartSvg(chart) {
    if (chart.type === 'stack') return svgStack(chart);
    if (chart.type === 'bars') return svgBars(chart);
    if (chart.type === 'line') return svgLine(chart);
    if (chart.type === 'donut') return svgDonut(chart);
    return emptyChart(chart.key, chart.title, 'نوع الرسم غير مدعوم.');
  }

  function chartLegend(chart) {
    if (chart.type === 'donut') return '';
    const entries = chart.type === 'stack'
      ? array(chart.segments).map((segment) => ({ label: segment.label, color: segment.color }))
      : array(chart.series).map((series) => ({ label: series.label, color: series.color }));
    return entries.length ? `<div class="sr-chart-legend">${entries.map((entry, index) => `
      <span><i style="--sr-swatch:${safeColor(entry.color, CHART_COLORS[index % CHART_COLORS.length])}"></i>${esc(entry.label)}</span>`).join('')}</div>` : '';
  }

  function rankingBasketCharts(result) {
    let customers = array(result.rows).filter((row) => row.section === 'top_customers' && array(row.basket).length);
    if (!customers.length) customers = array(result.totals?.topCustomers).filter((row) => array(row.basket).length);
    const charts = [];
    for (const customer of customers) {
      const units = new Map();
      for (const entry of array(customer.basket)) {
        if (missing(entry.netQty) || !Number.isFinite(Number(entry.netQty)) || Number(entry.netQty) < 0) continue;
        const unit = entry.unit || customer.unit || 'وحدة غير محددة';
        if (!units.has(unit)) units.set(unit, []);
        units.get(unit).push(entry);
      }
      for (const [unit, entries] of [...units.entries()].sort(([left], [right]) => left.localeCompare(right, 'ar'))) {
        const segments = entries.map((entry, index) => ({
          key: `customer_${customer.partyId ?? customer.id}_item_${entry.itemId ?? entry.itemName}`,
          label: entry.itemName || `صنف ${entry.itemId}`,
          value: Number(entry.netQty),
          color: CHART_COLORS[index % CHART_COLORS.length]
        })).sort((left, right) => right.value - left.value || String(left.label).localeCompare(String(right.label), 'ar'));
        if (!segments.length) continue;
        charts.push({
          type: 'stack', key: `customer_basket_${customer.partyId ?? customer.id}_${unit}`,
          title: `سلة ${customer.partyName || customer.name || 'عميل'} — ${unit}`,
          total: segments.reduce((sum, segment) => sum + segment.value, 0), segments
        });
      }
    }
    return charts;
  }

  function chartsForResult(result) {
    const charts = array(result.charts).map((chart) => ({ ...chart }));
    if (result.page === 'ranking') {
      array(result.totals?.productsByUnit).forEach((group, index) => {
        const top = array(group.top);
        const bottom = array(group.bottom);
        if (!top.length && !bottom.length) return;
        const labels = [...top, ...bottom].map((row) => row.name || row.itemName || '—');
        const topValues = Array(labels.length).fill(null);
        const bottomValues = Array(labels.length).fill(null);
        top.forEach((row, rowIndex) => { topValues[rowIndex] = row.netQty ?? row.value ?? row.qty ?? null; });
        bottom.forEach((row, rowIndex) => { bottomValues[top.length + rowIndex] = row.netQty ?? row.value ?? row.qty ?? null; });
        charts.push({
          type: 'bars', key: `products_by_unit_${index}`, title: `الأكثر والأقل مبيعاً — ${group.unit || 'وحدة غير محددة'}`,
          labels,
          series: [
            { key: 'top', label: 'الأكثر مبيعاً', color: '#059669', values: topValues },
            { key: 'bottom', label: 'الأقل مبيعاً', color: '#d97706', values: bottomValues }
          ]
        });
      });
      charts.push(...rankingBasketCharts(result));
    }
    return charts;
  }

  function chartsHtml(result) {
    const charts = chartsForResult(result);
    if (!charts.length) return '';
    return `<section class="sr-chart-grid" aria-label="الرسوم البيانية">${charts.map((chart) => `
      <figure class="sr-chart sr-chart-${esc(chart.type)}">
        <figcaption>${esc(chart.title || '')}</figcaption>${chartSvg(chart)}${chartLegend(chart)}
      </figure>`).join('')}</section>`;
  }

  function printChartsHtml(result) {
    const charts = array(result.charts).slice(0, 1);
    if (!charts.length) return '';
    return `<section class="sr-print-charts" aria-label="الرسم البياني الرئيسي">${charts.map((chart) => `
      <figure class="sr-chart sr-chart-${esc(chart.type)}">
        <figcaption>${esc(chart.title || '')}</figcaption>${chartSvg(chart)}${chartLegend(chart)}
      </figure>`).join('')}</section>`;
  }

  /* ---------------- five SmartReportResult page renderers ---------------- */
  function defectRateCell(row) {
    if (missing(row.defectRate)) return '<span class="sr-unavailable">غير متاحة</span>';
    return `<span>${esc(valueText(row.defectRate, 'defectRate'))}</span> ${badge(DEFECT_LABELS[row.defectStatus] || 'لا توجد بيانات', row.defectStatus === 'normal' ? 'ok' : row.defectStatus === 'high' ? 'bad' : row.defectStatus === 'above_target' ? 'warn' : 'neutral')}`;
  }

  function renderProduction(result) {
    const rows = array(result.rows);
    const columns = [
      { key: 'profileName', label: 'القالب', render: (row) => esc(row.profileName) },
      { key: 'condition', label: 'الحالة', render: (row) => esc(CONDITION_LABELS[row.condition] || row.condition) },
      { key: 'unit', label: 'الوحدة' },
      { key: 'issued', label: 'المصروف', align: 'end' },
      { key: 'good', label: 'السليم', align: 'end' },
      { key: 'defectPre', label: 'تالف قبل', align: 'end' },
      { key: 'defectPost', label: 'تالف بعد', align: 'end' },
      { key: 'rawReturn', label: 'مرتجع خام', align: 'end' },
      { key: 'accounted', label: 'المفسّر', align: 'end' },
      { key: 'difference', label: 'الفرق', align: 'end' },
      { key: 'status', label: 'حالة المطابقة', render: (row) => badge(STATUS_LABELS[row.status] || row.status, row.status === 'matched' ? 'ok' : row.status === 'shortage' || row.status === 'incompatible' ? 'bad' : row.status === 'wip' ? 'warn' : 'neutral') },
      { key: 'attribution', label: 'إسناد التالف', render: (row) => esc(ATTRIBUTION_LABELS[row.attribution] || row.attribution) },
      { key: 'defectRate', label: 'نسبة التالف', render: defectRateCell },
      { key: 'target', label: 'الهدف', align: 'end', render: (row) => esc(valueText(row.target, 'target')) },
      { key: 'baselineMedian', label: 'الوسيط التاريخي', align: 'end', render: (row) => esc(valueText(row.baselineMedian, 'baselineMedian')) },
      { key: 'baselineP75', label: 'P75', align: 'end', render: (row) => esc(valueText(row.baselineP75, 'baselineP75')) },
      { key: 'rawCost', label: `تكلفة الخام (${state.currency})`, align: 'end' },
      { key: 'productionValue', label: `قيمة الإنتاج (${state.currency})`, align: 'end' },
      { key: 'margin', label: `الهامش (${state.currency})`, align: 'end' }
    ];
    return `${summaryHtml(result)}${chartsHtml(result)}
      <section class="sr-result-section">
        ${sectionTitle('i-scale', 'tone-info', 'مطابقة الخام والمخرجات حسب القالب والحالة')}
        ${htmlTable({ columns, rows, className: 'sr-production-table', rowAttrs: (row) => `data-sr-production-condition="${esc(row.condition)}"` })}
      </section>`;
  }

  function basketDetails(row, attribute = 'data-sr-basket') {
    const basket = array(row.basket);
    const id = row.partyId ?? row.id ?? '';
    const columns = [
      { key: 'itemName', label: 'الصنف' },
      { key: 'unit', label: 'الوحدة' },
      { key: 'netQty', label: 'صافي الكمية', align: 'end' },
      ...(basket.some((entry) => entry.unitBreakdown)
        ? [{ key: 'unitBreakdown', label: 'تفصيل الكمية بالوحدات' }]
        : [])
    ];
    return `<details class="sr-basket" ${attribute}="${esc(id)}">
      <summary>عرض السلة (${basket.length})</summary>
      ${basket.length ? htmlTable({
        columns,
        rows: basket, className: 'sr-basket-table', empty: 'لا توجد أصناف في السلة.'
      }) : '<p class="sr-muted">لا توجد أصناف في السلة.</p>'}
    </details>`;
  }

  function renderCustomers(result) {
    const rows = array(result.rows);
    const columns = [
      { key: 'partyName', label: 'العميل', render: (row) => `<b>${esc(row.partyName)}</b>` },
      { key: 'invoices', label: 'الفواتير', align: 'end' },
      { key: 'distinctItems', label: 'الأصناف', align: 'end' },
      { key: 'netValue', label: `صافي القيمة (${state.currency})`, align: 'end' },
      { key: 'missingValueDocs', label: 'قيم ناقصة', align: 'end', render: (row) => Number(row.missingValueDocs) > 0 ? badge(numberText(row.missingValueDocs), 'warn') : esc(valueText(row.missingValueDocs)) },
      { key: 'share', label: 'الحصة', align: 'end', render: (row) => esc(valueText(row.share, 'share')) },
      { key: 'lastPurchase', label: 'آخر شراء' },
      { key: 'topItemName', label: 'الصنف الأول' },
      { key: 'basket', label: 'السلة', render: (row) => basketDetails(row) }
    ];
    return `${summaryHtml(result)}${chartsHtml(result)}
      <section class="sr-result-section">
        ${sectionTitle('i-users', 'tone-ok', 'العملاء وسلال المشتريات')}
        ${htmlTable({ columns, rows, className: 'sr-customers-table' })}
      </section>`;
  }

  function rankingProductTables(rows) {
    const groups = new Map();
    for (const row of rows) {
      const unit = row.unit || 'وحدة غير محددة';
      if (!groups.has(unit)) groups.set(unit, []);
      groups.get(unit).push(row);
    }
    return [...groups.entries()].map(([unit, group]) => `
      <h5 class="sr-unit-title">${esc(unit)}</h5>${htmlTable({
        columns: [
          { key: 'rank', label: 'الترتيب', align: 'end' },
          { key: 'name', label: 'الصنف', render: (row) => itemNameWithPack(row.itemId, row.name) },
          { key: 'netQty', label: 'صافي الكمية', align: 'end' },
          ...(group.some((row) => row.unitBreakdown)
            ? [{ key: 'unitBreakdown', label: 'تفصيل الكمية بالوحدات' }]
            : []),
          { key: 'netValue', label: `صافي القيمة (${state.currency})`, align: 'end' },
          { key: 'invoices', label: 'الفواتير', align: 'end' },
          { key: 'share', label: 'الحصة', align: 'end', render: (row) => esc(valueText(row.share, 'share')) }
        ], rows: group, className: 'sr-ranking-table'
      })}`).join('');
  }

  function rankingCustomerTable(rows) {
    return htmlTable({
      columns: [
        { key: 'rank', label: 'الترتيب', align: 'end' },
        { key: 'name', label: 'العميل', render: (row) => `<b>${esc(row.name)}</b>` },
        { key: 'netValue', label: `صافي القيمة (${state.currency})`, align: 'end' },
        { key: 'invoices', label: 'الفواتير', align: 'end' },
        { key: 'distinctItems', label: 'الأصناف', align: 'end' },
        { key: 'share', label: 'الحصة', align: 'end', render: (row) => esc(valueText(row.share, 'share')) },
        { key: 'lastPurchase', label: 'آخر شراء' },
        { key: 'basket', label: 'السلة', render: (row) => basketDetails(row, 'data-sr-ranking-basket') }
      ], rows, className: 'sr-ranking-table'
    });
  }

  function renderRanking(result) {
    const rows = array(result.rows);
    const sections = Object.keys(SECTION_META).map((key) => {
      const group = rows.filter((row) => row.section === key);
      if (!group.length && result.page !== 'ranking') return '';
      const meta = SECTION_META[key];
      let content;
      if (key === 'top_products' || key === 'bottom_products' || key === 'return_only_products' || key === 'zero_sale_products' || key === 'stagnant_products') content = rankingProductTables(group);
      else if (key === 'top_customers' || key === 'bottom_customers') content = rankingCustomerTable(group);
      else content = `<ul class="sr-ranking-list">${group.length ? group.map((row) => `
        <li><b>${esc(row.name)}</b><span>آخر شراء: ${esc(dateText(row.lastPurchase))}</span>
          <span>صافي القيمة: ${esc(valueText(row.netValue, 'netValue'))} ${esc(state.currency)}</span>
          ${row.section === 'incomplete_customers' || Number(row.missingValueDocs) > 0 ? badge('بيانات ناقصة', 'warn') : ''}</li>`).join('') : '<li class="sr-empty">لا توجد بيانات.</li>'}</ul>`;
      return `<section class="sr-result-section" data-sr-ranking-section="${key}">
        ${sectionTitle(meta.icon, meta.tone, meta.title)}${content}</section>`;
    }).join('');
    return `${summaryHtml(result)}${chartsHtml(result)}${sections}`;
  }

  function renderReady(result) {
    const rows = array(result.rows);
    const columns = [
      { key: 'itemName', label: 'الصنف', render: (row) => itemNameWithPack(row.itemId, row.itemName) },
      { key: 'unit', label: 'الوحدة' },
      { key: 'netQty', label: 'صافي الكمية', align: 'end' },
      ...(rows.some((row) => row.unitBreakdown)
        ? [{ key: 'unitBreakdown', label: 'تفصيل الكمية بالوحدات' }]
        : []),
      { key: 'cost', label: `التكلفة (${state.currency})`, align: 'end' },
      { key: 'salePrice', label: `سعر البيع (${state.currency})`, align: 'end' },
      { key: 'estimatedRevenue', label: `الإيراد التقديري (${state.currency})`, align: 'end' },
      { key: 'estimatedCost', label: `التكلفة التقديرية (${state.currency})`, align: 'end' },
      { key: 'estimatedProfit', label: `الربح التقديري (${state.currency})`, align: 'end' },
      { key: 'estimated', label: 'التقدير', render: (row) => row.estimated ? badge('تقديري', 'warn') : badge('فعلي', 'ok') }
    ];
    return `${summaryHtml(result)}${chartsHtml(result)}
      <section class="sr-result-section">
        ${sectionTitle('i-box', 'tone-produce', 'مبيعات المنتجات الجاهزة وتكلفتها وربحها')}
        <p class="sr-hint">عند غياب التكلفة أو سعر البيع تظهر «—» ولا يُحسب ربح وهمي.</p>
        ${htmlTable({ columns, rows, className: 'sr-ready-table', rowAttrs: (row) => `data-sr-ready-item="${esc(row.itemId)}"` })}
      </section>`;
  }

  function horizonCards(result) {
    const horizons = [...new Set(array(result.rows).map((row) => Number(row.horizonDays)).filter((days) => [30, 90, 365].includes(days)))].sort((a, b) => a - b);
    return horizons.length ? `<section class="sr-horizon-grid" aria-label="آفاق التخطيط">${horizons.map((days) => {
      const rows = array(result.rows).filter((row) => Number(row.horizonDays) === days);
      const confidence = result.totals?.confidence || rows[0]?.confidence || 'unmeasured';
      return `<article class="sr-horizon-card" data-sr-horizon="${days}">
        ${iconTile('i-calendar', 'tone-buy', 'md')}<div><span>أفق التخطيط</span><strong>${days} يوم</strong>
          <small>${rows.length} خطط · الثقة: ${esc(CONFIDENCE_LABELS[confidence] || confidence)}</small></div>
      </article>`;
    }).join('')}</section>` : '';
  }

  function renderPlans(result) {
    const rows = array(result.rows);
    const columns = [
      { key: 'horizonDays', label: 'الأفق (يوم)', align: 'end' },
      { key: 'itemName', label: 'الصنف', render: (row) => itemNameWithPack(row.itemId, row.itemName) },
      { key: 'unit', label: 'الوحدة' },
      { key: 'historyDays', label: 'أيام التاريخ', align: 'end' },
      { key: 'meanDaily', label: 'المتوسط اليومي', align: 'end' },
      { key: 'forecast', label: 'التوقع الأساسي', align: 'end' },
      { key: 'conservative', label: 'محافظ', align: 'end' },
      { key: 'optimistic', label: 'متفائل', align: 'end' },
      ...(rows.some((row) => row.unitBreakdown)
        ? [{ key: 'unitBreakdown', label: 'تفصيل الكميات بالوحدات' }]
        : []),
      { key: 'wape', label: 'WAPE', align: 'end', render: (row) => esc(valueText(row.wape, 'wape')) },
      { key: 'dataSufficient', label: 'البيانات', render: (row) => badge(row.dataSufficient ? 'كافية' : 'غير كافية', row.dataSufficient ? 'ok' : 'warn') },
      { key: 'backtestSufficient', label: 'الاختبار التاريخي', render: (row) => badge(row.backtestSufficient ? 'كافٍ' : 'غير كافٍ', row.backtestSufficient ? 'ok' : 'warn') },
      { key: 'confidence', label: 'الثقة', render: (row) => badge(CONFIDENCE_LABELS[row.confidence] || row.confidence, row.confidence === 'high' ? 'ok' : row.confidence === 'low' ? 'bad' : 'warn') }
    ];
    const actions = array(result.totals?.actions);
    return `${summaryHtml(result)}${horizonCards(result)}
      <section class="sr-scenario-grid" aria-label="سيناريوهات التوقع">
        <article>${iconTile('i-scale', 'tone-warn', 'md')}<div><b>السيناريو المحافظ</b><p>الحد الأدنى للتوقع.</p></div></article>
        <article>${iconTile('i-chart', 'tone-info', 'md')}<div><b>السيناريو الأساسي</b><p>التوقع المركزي.</p></div></article>
        <article>${iconTile('i-chart', 'tone-ok', 'md')}<div><b>السيناريو المتفائل</b><p>الحد الأعلى للتوقع.</p></div></article>
      </section>
      ${chartsHtml(result)}
      <section class="sr-result-section">
        ${sectionTitle('i-calendar', 'tone-buy', 'جدول التوقعات حسب الأفق')}
        ${htmlTable({ columns, rows, className: 'sr-plans-table' })}
      </section>
      <section class="sr-result-section">
        ${sectionTitle('i-list', 'tone-info', 'الإجراءات المقترحة')}
        ${actions.length ? `<div class="sr-action-list">${actions.map((action) => `<article class="sr-action-card">
          <div><b>${esc(valueText(action.title))}</b>${badge(missing(action.horizonDays) ? '—' : `${valueText(action.horizonDays)} يوم`, 'info')}</div>
          <p>${esc(valueText(action.reason))}</p><small>المؤشر: ${esc(valueText(action.kpi))} · النطاق: ${esc(valueText(action.expectedRange))} · الثقة: ${esc(missing(action.confidence) ? '—' : CONFIDENCE_LABELS[action.confidence] || action.confidence)}</small>
        </article>`).join('')}</div>` : '<p class="sr-empty">لا توجد إجراءات مقترحة.</p>'}
      </section>`;
  }

  function renderBaskets(result) {
    const rows = array(result.rows);
    const columns = [
      { key: 'partyName', label: 'العميل', render: (row) => `<b>${esc(row.partyName)}</b>` },
      { key: 'invoices', label: 'الفواتير', align: 'end' },
      { key: 'distinctItems', label: 'عدد الأصناف', align: 'end' },
      { key: 'netValue', label: `صافي القيمة (${state.currency})`, align: 'end' },
      { key: 'share', label: 'الحصة', align: 'end', render: (row) => esc(valueText(row.share, 'share')) },
      { key: 'lastPurchase', label: 'آخر شراء' },
      { key: 'basket', label: 'السلة', render: (row) => basketDetails(row) }
    ];
    return `${summaryHtml(result)}${chartsHtml(result)}
      <section class="sr-result-section">
        ${sectionTitle('i-cart', 'tone-buy', 'سلة مشتريات كل عميل — كل الفترات')}
        <p class="sr-hint">هذا التقرير يتجاهل 기간 التاريخ: يعرض كل ما اشتراه كل عميل منذ بداية السجلات.</p>
        ${htmlTable({ columns, rows, className: 'sr-customers-table' })}
      </section>`;
  }

  function renderResult(result) {
    if (!ui.output) return;
    if (!result || typeof result !== 'object' || !KNOWN_PAGES.has(result.page)) {
      ui.output.innerHTML = `<div class="sr-run-error" role="alert">${iconTile('i-info', 'tone-warn', 'lg')}<h3>نتيجة التقرير غير صالحة</h3><p>تعذّر عرض نتيجة التقرير بالشكل المطلوب.</p></div>`;
      return;
    }
    const renderers = {
      customers: renderCustomers, items: renderRanking, baskets: renderBaskets,
      production: renderProduction, ranking: renderRanking,
      ready: renderReady, plans: renderPlans
    };
    ui.output.innerHTML = `<article class="sr-result" data-sr-page="${esc(result.page)}">
      ${resultHeader(result)}${renderers[result.page](result)}${qualityHtml(result)}${provenanceHtml(result)}
    </article>`;
    ui.output.setAttribute('aria-busy', 'false');
  }

  /* ---------------- immutable Task 7 export-sheet adapter ---------------- */
  const ROW_KEYS = {
    production: ['profileId', 'profileName', 'condition', 'unit', 'issued', 'good', 'defectPre', 'defectPost', 'rawReturn', 'accounted', 'difference', 'status', 'attribution', 'yieldRate', 'defectRate', 'baselineMedian', 'baselineP75', 'target', 'defectStatus', 'rawCost', 'productionValue', 'margin', 'estimated'],
    customers: ['partyId', 'partyName', 'invoices', 'distinctItems', 'netValue', 'missingValueDocs', 'share', 'lastPurchase', 'topItemName', 'basket'],
    ranking: ['section', 'rank', 'entityType', 'id', 'name', 'unit', 'netQty', 'netValue', 'invoices', 'distinctItems', 'share', 'lastPurchase', 'basket'],
    items: ['section', 'rank', 'entityType', 'id', 'name', 'unit', 'netQty', 'netValue', 'invoices', 'distinctItems', 'share', 'lastPurchase', 'basket'],
    baskets: ['partyId', 'partyName', 'invoices', 'distinctItems', 'netValue', 'missingValueDocs', 'share', 'lastPurchase', 'topItemName', 'basket'],
    ready: ['itemId', 'itemName', 'unit', 'netQty', 'cost', 'salePrice', 'estimatedRevenue', 'estimatedCost', 'estimatedProfit', 'estimated'],
    plans: ['horizonDays', 'itemId', 'itemName', 'unit', 'historyDays', 'meanDaily', 'forecast', 'conservative', 'optimistic', 'wape', 'dataSufficient', 'backtestSufficient', 'confidence']
  };
  const FIELD_META = {
    profileId: { header: 'معرّف القالب', num: true, print: false },
    profileName: { header: 'القالب', width: 17 }, condition: { header: 'حالة الخام', width: 10 }, unit: { header: 'الوحدة', width: 9 },
    issued: { header: 'الخام المصروف', num: true, width: 10 }, good: { header: 'الإنتاج السليم', num: true, width: 10 },
    defectPre: { header: 'تالف قبل الإنتاج', num: true, width: 9 }, defectPost: { header: 'تالف بعد الإنتاج', num: true, width: 9 },
    rawReturn: { header: 'خام مرتجع', num: true, width: 9 }, accounted: { header: 'الكمية المفسّرة', num: true, width: 10 }, difference: { header: 'الفرق', num: true, width: 9 },
    status: { header: 'حالة المطابقة', width: 15 }, attribution: { header: 'إسناد التالف', width: 14, print: false },
    yieldRate: { header: 'نسبة السليم', num: true, pct: true, width: 12 }, defectRate: { header: 'نسبة التالف', num: true, pct: true, width: 13 },
    baselineMedian: { header: 'الوسيط التاريخي', num: true, pct: true, print: false }, baselineP75: { header: 'P75', num: true, pct: true, print: false },
    target: { header: 'هدف التالف', num: true, pct: true, width: 11 }, defectStatus: { header: 'حالة التالف', width: 16, print: false },
    rawCost: { header: 'تكلفة الخام', num: true, money: true, width: 14 }, productionValue: { header: 'قيمة الإنتاج', num: true, money: true, width: 14 }, margin: { header: 'هامش الإنتاج', num: true, money: true, width: 14 },
    estimated: { header: 'تقديري', width: 10, print: false },
    partyId: { header: 'معرّف العميل', num: true, print: false }, partyName: { header: 'العميل', width: 26 },
    invoices: { header: 'الفواتير', num: true }, distinctItems: { header: 'الأصناف', num: true }, netValue: { header: 'صافي القيمة', num: true, money: true },
    missingValueDocs: { header: 'مستندات بقيمة ناقصة', num: true }, share: { header: 'الحصة', num: true, pct: true },
    lastPurchase: { header: 'آخر شراء', width: 18 }, topItemName: { header: 'الصنف الأول', width: 22 }, basket: { header: 'السلة', width: 48, print: false },
    section: { header: 'القسم', width: 22 }, rank: { header: 'الترتيب', num: true }, entityType: { header: 'نوع الكيان', width: 14 },
    id: { header: 'المعرّف', num: true, print: false }, name: { header: 'الاسم', width: 28 }, netQty: { header: 'صافي الكمية', num: true },
    itemId: { header: 'معرّف الصنف', num: true, print: false }, itemName: { header: 'الصنف', width: 28 },
    cost: { header: 'التكلفة', num: true, money: true }, salePrice: { header: 'سعر البيع', num: true, money: true },
    estimatedRevenue: { header: 'الإيراد التقديري', num: true, money: true }, estimatedCost: { header: 'التكلفة التقديرية', num: true, money: true },
    estimatedProfit: { header: 'الربح التقديري', num: true, money: true },
    horizonDays: { header: 'أفق التخطيط (يوم)', num: true }, historyDays: { header: 'أيام التاريخ', num: true }, meanDaily: { header: 'المتوسط اليومي', num: true },
    forecast: { header: 'التوقع الأساسي', num: true }, conservative: { header: 'التوقع المحافظ', num: true }, optimistic: { header: 'التوقع المتفائل', num: true },
    wape: { header: 'WAPE', num: true, pct: true }, dataSufficient: { header: 'البيانات كافية', width: 16 }, backtestSufficient: { header: 'الاختبار التاريخي كافٍ', width: 20 },
    confidence: { header: 'مستوى الثقة', width: 16 },
    unitsCompatible: { header: 'الوحدات متوافقة', width: 18 }, mappingsComplete: { header: 'الروابط مكتملة', width: 18 }, closed: { header: 'الفترة مغلقة', width: 16 },
    activeCustomers: { header: 'العملاء المشترون', num: true }, possiblyMixedValueDocs: { header: 'مستندات ذات قيمة مختلطة', num: true },
    multiItemCustomers: { header: 'العملاء متعددو الأصناف', num: true },
    productsByUnit: { header: 'المنتجات حسب الوحدة', width: 48, print: false },
    unitBreakdown: { header: 'تفصيل الكمية بالوحدات', width: 40 },
    topCustomers: { header: 'العملاء الأكثر شراءً', width: 48, print: false }, bottomCustomers: { header: 'العملاء الأقل شراءً', width: 48, print: false },
    inactiveCustomers: { header: 'العملاء غير النشطين', width: 48, print: false }, actions: { header: 'الإجراءات المقترحة', width: 60, print: false }
  };

  function basketText(value) {
    return array(value).map((entry) => `${entry.itemName || entry.itemId}: ${valueText(entry.netQty)} ${entry.unit || ''}`
      + (entry.unitBreakdown ? ` (${entry.unitBreakdown})` : '')).join('؛ ');
  }

  function exportColumn(key, meta = {}) {
    const num = !!meta.num;
    const money = !!meta.money;
    const pct = !!meta.pct;
    return {
      key, header: meta.header || key, num, money,
      fmt: pct ? '0.00%' : num || money ? '#,##0.00' : null,
      pct, width: meta.width || 18
    };
  }

  function totalColumnMeta(key, value) {
    if (FIELD_META[key]) return FIELD_META[key];
    if (typeof value === 'number' && Number.isFinite(value)) return { header: key, num: true };
    if (value && typeof value === 'object') return { header: key, width: 48, print: false };
    if (typeof value === 'boolean') return { header: key, width: 16 };
    return { header: key, width: 24 };
  }

  function exportColumns(result) {
    const keys = [];
    const rowKeys = new Set();
    for (const row of array(result.rows)) {
      for (const key of Object.keys(row)) {
        rowKeys.add(key);
        if (!keys.includes(key)) keys.push(key);
      }
    }
    const totals = result.totals && typeof result.totals === 'object' ? result.totals : {};
    const ordered = [...new Set([...(ROW_KEYS[result.page] || []), ...keys, ...Object.keys(totals)])];
    return ordered.map((key) => exportColumn(key, FIELD_META[key]
      || (rowKeys.has(key) ? { header: key } : totalColumnMeta(key, totals[key]))));
  }

  function exportValue(key, value) {
    if (key === 'basket') return basketText(value);
    if (value == null) return null;
    if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') return value;
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  }

  function exportRows(result, columns) {
    return array(result.rows).map((row) => {
      const projected = {};
      for (const column of columns) projected[column.key] = exportValue(column.key, row[column.key]);
      return projected;
    });
  }

  function exportTotals(result, columns) {
    const totals = result.totals && typeof result.totals === 'object' ? result.totals : {};
    const headers = new Map(columns.map((column) => [column.key, column.header]));
    return Object.entries(totals).map(([key, value]) => ({
      key, value: exportValue(key, value), label: `الإجمالي: ${headers.get(key) || key}`
    }));
  }

  function refName(list, id, ...fields) {
    const row = array(list).find((entry) => Number(entry.id) === Number(id));
    if (!row) return null;
    for (const field of fields) if (!missing(row[field])) return String(row[field]);
    return null;
  }

  function filterSummaryText(filters) {
    if (!filters || typeof filters !== 'object') return '';
    const keys = Object.keys(filters).filter((key) => key !== 'page' && filters[key] !== undefined);
    if (!keys.length) return JSON.stringify(filters);
    const parts = [];
    if (filters.dateFrom || filters.dateTo || filters.profileId != null) {
      parts.push(filters.dateFrom || filters.dateTo
        ? `الفترة: ${filters.dateFrom || 'البداية'} ← ${filters.dateTo || 'اليوم'}`
        : 'الفترة: كل الفترات');
    }
    if (filters.profileId != null) {
      const profile = array(ref.profiles).find((row) => Number(row.id) === Number(filters.profileId))
        || array(state.profiles).find((row) => Number(row.id) === Number(filters.profileId));
      parts.push(`القالب: ${profile && profile.name ? profile.name : `#${filters.profileId}`}`);
    }
    const names = (ids, list, ...fields) => array(ids).map((id) => refName(list, id, ...fields) || `#${id}`).join('، ');
    if (array(filters.warehouseIds).length) parts.push(`المخازن: ${names(filters.warehouseIds, ref.warehouses, 'name')}`);
    if (array(filters.partyIds).length) parts.push(`العملاء: ${names(filters.partyIds, ref.parties, 'name')}`);
    if (array(filters.itemIds).length) parts.push(`الأصناف: ${names(filters.itemIds, ref.items, 'name')}`);
    if (typeof filters.closed === 'boolean') parts.push(filters.closed ? 'الفترة مغلقة' : 'الفترة مفتوحة');
    if (filters.compareHistory === false) parts.push('بدون مقارنة تاريخية');
    if (filters.compareTargets === false) parts.push('بدون مقارنة بالأهداف');
    if (filters.allowCurrentPriceFallback === true) parts.push('سعر حالي تقديري مسموح');
    if (filters.horizonDays != null) parts.push(`أفق التخطيط: ${filters.horizonDays} يوم`);
    if (filters.defectAllocation && typeof filters.defectAllocation === 'object') {
      const labels = { preNew: 'قبل/جديد', preReworked: 'قبل/محرز', postNew: 'بعد/جديد', postReworked: 'بعد/محرز' };
      const filled = Object.entries(filters.defectAllocation).filter(([, value]) => value != null && value !== '');
      if (filled.length) parts.push(`توزيع التالف: ${filled.map(([key, value]) => `${labels[key] || key} ${numberText(value)}`).join('، ')}`);
    }
    if (!parts.length && filters.currency) parts.push(`العملة: ${filters.currency}`);
    return parts.length ? parts.join(' · ') : JSON.stringify(filters);
  }

  function exportMeta(result) {
    const filters = result.filters || {};
    const currency = filters.currency || state.currency;
    const rows = [
      ['وقت الإنشاء', result.generatedAt ? dateText(result.generatedAt) : null],
      ['العملة', currency],
      ['فلاتر التقرير', filterSummaryText(filters)],
      ['ملاحظة تشغيلية', filters.operationalNote || null],
      ['مصدر البيانات', result.provenance?.source ? sourceText(result.provenance.source) : null]
    ];
    return rows.filter(([key, value]) => ['وقت الإنشاء', 'العملة', 'فلاتر التقرير'].includes(key) || !missing(value));
  }

  function exportChartRows(charts) {
    const rows = [];
    for (const chart of charts) {
      const base = {
        type: exportValue('type', chart.type), key: exportValue('key', chart.key), title: exportValue('title', chart.title),
        total: null, label: null, seriesKey: null, series: null, value: null, color: null
      };
      if (chart.type === 'stack' || chart.type === 'donut') {
        const segments = array(chart.segments);
        if (!segments.length) rows.push({ ...base, total: exportValue('total', chart.total) });
        segments.forEach((segment, index) => rows.push({
          ...base, total: index === 0 ? exportValue('total', chart.total) : null,
          seriesKey: exportValue('seriesKey', segment.key), series: exportValue('series', segment.label),
          value: exportValue('value', segment.value), color: exportValue('color', segment.color)
        }));
      } else {
        const labels = array(chart.labels);
        const series = array(chart.series);
        if (!series.length) rows.push({ ...base });
        series.forEach((item) => labels.forEach((label, index) => rows.push({
          ...base, label: exportValue('label', label), seriesKey: exportValue('seriesKey', item.key),
          series: exportValue('series', item.label), value: exportValue('value', item.values?.[index]), color: exportValue('color', item.color)
        })));
      }
    }
    return rows;
  }

  function summaryExportColumn(item, currency) {
    const pct = PERCENT_KEYS.has(item.key) || item.unit === 'نسبة';
    const money = MONEY_KEYS.has(item.key) || item.unit === currency;
    const numeric = typeof item.value === 'number' || item.value === null || pct || money;
    return exportColumn(item.key, {
      header: money ? `${item.label} (${currency})` : item.label,
      num: numeric, money, pct, width: money || pct ? 20 : 18
    });
  }

  function deriveExportSheets(result) {
    if (!result || typeof result !== 'object') return [];
    const detailsColumns = exportColumns(result);
    const totals = result.totals && typeof result.totals === 'object' ? result.totals : {};
    const printColumnKeys = detailsColumns.filter((column) => FIELD_META[column.key]?.print !== false
      && !(totals[column.key] && typeof totals[column.key] === 'object')).map((column) => column.key);
    const summaryItems = array(result.summary);
    const summaryCurrency = result.filters?.currency || state.currency;
    const summaryColumns = summaryItems.length
      ? summaryItems.map((item) => summaryExportColumn(item, summaryCurrency))
      : [exportColumn('label', { header: 'المؤشر', width: 30 })];
    const summaryRow = {};
    for (const item of summaryItems) summaryRow[item.key] = exportValue(item.key, item.value);
    const sheets = [
      {
        id: 'summary', sheetName: 'الملخص', title: `${result.title} — الملخص`, subtitle: result.subtitle,
        meta: exportMeta(result), columns: summaryColumns,
        rows: summaryItems.length ? [summaryRow] : [], totals: [],
        printColumnKeys: summaryColumns.map((column) => column.key)
      },
      {
        id: 'details', sheetName: 'التفاصيل', title: `${result.title} — التفاصيل`, subtitle: result.subtitle,
        meta: exportMeta(result), columns: detailsColumns, rows: exportRows(result, detailsColumns),
        totals: exportTotals(result, detailsColumns), printColumnKeys
      },
      {
        id: 'quality', sheetName: 'جودة البيانات', title: `${result.title} — جودة البيانات`, subtitle: result.subtitle,
        meta: exportMeta(result),
        columns: [
          exportColumn('level', { header: 'المستوى', width: 14 }), exportColumn('code', { header: 'الرمز', width: 28 }),
          exportColumn('text', { header: 'الوصف', width: 70 })
        ],
        rows: array(result.quality).map((item) => ({
          level: exportValue('level', item.level), code: exportValue('code', item.code), text: exportValue('text', item.text)
        })),
        totals: [], printColumnKeys: ['level', 'code', 'text']
      }
    ];
    const chartRows = exportChartRows(chartsForResult(result));
    if (chartRows.length) sheets.push({
      id: 'charts', sheetName: 'الرسوم', title: `${result.title} — الرسوم`, subtitle: result.subtitle,
      meta: exportMeta(result),
      columns: [
        exportColumn('type', { header: 'نوع الرسم', width: 14 }), exportColumn('key', { header: 'مفتاح الرسم', width: 26 }),
        exportColumn('title', { header: 'العنوان', width: 34 }), exportColumn('total', { header: 'الإجمالي', num: true }),
        exportColumn('label', { header: 'الفئة', width: 22 }), exportColumn('seriesKey', { header: 'مفتاح السلسلة', width: 22 }),
        exportColumn('series', { header: 'السلسلة', width: 22 }), exportColumn('value', { header: 'القيمة', num: true }),
        exportColumn('color', { header: 'اللون', width: 14 })
      ],
      rows: chartRows, totals: [], printColumnKeys: ['type', 'title', 'label', 'series', 'value']
    });
    return sheets;
  }

  /* ---------------- execution and frozen-result export IO ---------------- */
  function renderOutputPlaceholder(loading = false) {
    if (!ui.output) return;
    const tab = TABS.find((item) => item.key === state.tab) || TABS[0];
    ui.output.innerHTML = `<div class="sr-output-placeholder" ${loading ? 'role="status" aria-busy="true"' : ''}>
      ${iconTile(tab.icon, tab.tone, 'xl')}<h4>${esc(tab.label)}</h4>
      <p>${loading ? 'جارٍ تشغيل التقرير وعرض النتائج…' : 'اضبط المدخلات ثم اضغط «تشغيل التقرير» لعرض النتائج والرسوم.'}</p>
    </div>`;
  }

  function renderRunError(message) {
    if (!ui.output) return;
    ui.output.innerHTML = `<div class="sr-run-error" role="alert">${iconTile('i-info', 'tone-warn', 'lg')}
      <h3>تعذّر تشغيل التقرير</h3><p>${esc(message)}</p></div>`;
    ui.output.setAttribute('aria-busy', 'false');
  }

  const EXPORT_LABELS = {
    print: 'تنفيذ الطباعة',
    pdf: 'حفظ ملف PDF',
    excel: 'حفظ ملف Excel'
  };

  function exportError(kind, code, message, tone = 'bad', extra = {}) {
    toast(message, tone, 6500);
    return { ok: false, code, message, error: message, ...extra };
  }

  function exportFailure(kind, error) {
    const reason = messageOf(error);
    const message = /[؀-ۿ]/.test(reason) ? reason : `تعذّر ${EXPORT_LABELS[kind]}: ${reason}`;
    return exportError(kind, 'export_failed', message);
  }

  function exportCanceled(kind) {
    const message = kind === 'pdf' || kind === 'excel'
      ? 'أُلغي حفظ الملف؛ لم تُكتب أي نتيجة جديدة.'
      : 'أُغلقت المعاينة دون تأكيد الطباعة.';
    return exportError(kind, 'canceled', message, 'warn', { canceled: true });
  }

  function setExportProgress(kind, busy) {
    const labels = {
      print: 'جارٍ تجهيز الطباعة…',
      pdf: 'جارٍ تجهيز ملف PDF…',
      excel: 'جارٍ تجهيز ملف Excel…'
    };
    const status = document.getElementById('srExportStatus');
    if (status) {
      status.textContent = busy ? labels[kind] : '';
      status.hidden = !busy;
      status.setAttribute('aria-busy', busy ? 'true' : 'false');
    }
    for (const id of ['btnSmartPrint', 'btnSmartPdf', 'btnSmartExcel']) {
      const button = document.getElementById(id);
      if (button) button.disabled = busy;
    }
  }

  function serializeExport(kind, action) {
    if (exportBusy) {
      return Promise.resolve(exportError(kind, 'busy', 'يوجد تصدير قيد التنفيذ؛ انتظر اكتماله قبل المحاولة مرة أخرى.', 'warn'));
    }
    /* Capture both halves of the frozen result before the first await. A new
       report run may replace state later, but this job must stay internally
       consistent and must never reread mutable filters or run a report. */
    const result = state.result;
    const sheets = state.exportSheets;
    if (!result || !Array.isArray(sheets) || !sheets.length) {
      return Promise.resolve(exportError(kind, 'missing_result', 'لا توجد نتيجة تقرير جاهزة للتصدير؛ شغّل التقرير أولاً.'));
    }
    exportBusy = true;
    setExportProgress(kind, true);
    return Promise.resolve()
      .then(() => action(result, sheets))
      .catch((error) => exportFailure(kind, error))
      .finally(() => {
        exportBusy = false;
        setExportProgress(kind, false);
      });
  }

  function exportGeometry() {
    /* Smart reports default to A4 portrait. If the existing paper controls
       are present, their one selected size/orientation governs the whole job. */
    const paperChoice = document.querySelector('#srPaper [data-paper].on')
      || document.querySelector('#drPaper [data-paper].on');
    const orientChoice = document.querySelector('#srOrient [data-orient].on')
      || document.querySelector('#drPaper [data-orient].on');
    return {
      paper: paperChoice && paperChoice.dataset.paper === 'a5' ? 'a5' : 'a4',
      landscape: !!(orientChoice && orientChoice.dataset.orient === 'landscape')
    };
  }

  function exportFileName(result, extension, pageCount = 1) {
    const page = String(result.page || 'report').replace(/[^a-z0-9_-]+/gi, '-');
    const day = String(result.generatedAt || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
    const pages = pageCount > 1 ? `-${pageCount}-pages` : '';
    return `SAM-smart-${page}-${day}${pages}.${extension}`;
  }

  const PRINT_ENUM_LABELS = {
    condition: CONDITION_LABELS, status: STATUS_LABELS, attribution: ATTRIBUTION_LABELS,
    defectStatus: DEFECT_LABELS, confidence: CONFIDENCE_LABELS, level: LEVEL_LABELS,
    code: QUALITY_LABELS, type: CHART_TYPE_LABELS, entityType: ENTITY_LABELS
  };

  function printEnum(key, value) {
    if (key === 'section' && SECTION_META[value]) return SECTION_META[value].title;
    const map = PRINT_ENUM_LABELS[key];
    return map && map[value] ? map[value] : value;
  }

  function printValue(column, value) {
    if (missing(value)) return '—';
    if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
    if (typeof value === 'number') {
      if (column.pct) return `${numberText(value * 100)}%`;
      if (column.num) return numberText(value);
    }
    return String(printEnum(column.key, value));
  }

  function printSummaryItems(result, sheet, columns) {
    const summary = array(result.summary);
    if (summary.length) {
      return summary.map((item) => ({ key: item.key, label: item.label, value: item.value, unit: item.unit, tone: item.tone }));
    }
    const keys = columns.map((column) => column.key);
    const rows = array(sheet.rows);
    if (rows.length && keys.includes('label') && keys.includes('value')) {
      return rows.map((row) => ({ key: row.key, label: row.label, value: row.value, unit: row.unit, tone: row.tone }));
    }
    return [];
  }

  function printSummaryBody(result, sheet, columns) {
    const items = printSummaryItems(result, sheet, columns);
    const conclusion = summaryConclusion(result);
    const alerts = summaryAlerts(result);
    const charts = printChartsHtml(result);
    if (!items.length) return `${charts}${printTable(sheet, columns)}`;
    const kpis = `<div class="sr-print-kpis" style="--sr-print-cols:${summaryColumns(items.length)}">${items.map((item) => `
      <div class="sr-print-kpi sr-tone-${esc(item.tone || 'info')}">
        <small>${esc(item.label)}</small>
        <b>${esc(valueText(item.value, item.key, item.unit))}</b>
        ${item.unit && item.unit !== 'نسبة' ? `<i>${esc(item.unit)}</i>` : ''}
      </div>`).join('')}</div>`;
    return `<section class="sr-print-summary">
      ${kpis}
      ${conclusion ? `<p class="sr-print-conclusion"><b>الاستنتاج:</b> ${esc(conclusion)}</p>` : ''}
      ${alerts.length ? `<ul class="sr-print-alerts">${alerts.map((alert) => `<li class="sr-alert-${esc(alert.level)}">${esc(alert.text)}</li>`).join('')}</ul>` : ''}
      ${charts}
    </section>`;
  }

  function printTable(sheet, columns) {
    const widths = columns.map((column) => Math.max(8, Number(column.width) || 18));
    const totalWidth = widths.reduce((sum, width) => sum + width, 0) || 1;
    const colgroup = `<colgroup>${widths.map((width) => `<col style="width:${(width / totalWidth * 100).toFixed(2)}%">`).join('')}</colgroup>`;
    const head = columns.map((column) => `<th>${esc(column.header)}</th>`).join('');
    const rows = array(sheet.rows).map((row) => `<tr>${columns.map((column) => `<td>${esc(printValue(column, row[column.key]))}</td>`).join('')}</tr>`).join('');
    const noData = columns.length && !array(sheet.rows).length
      ? `<tr><td colspan="${columns.length}">لا توجد بيانات</td></tr>` : '';
    const totals = array(sheet.totals);
    const visibleTotals = totals.some((total) => columns.some((column) => column.key === total.key));
    const foot = visibleTotals ? `<tfoot><tr class="tot-row">${columns.map((column) => {
      const total = totals.find((item) => item.key === column.key);
      return `<td>${esc(total ? printValue(column, total.value) : '—')}</td>`;
    }).join('')}</tr></tfoot>` : '';
    const many = columns.length >= 10;
    const mid = columns.length >= 7;
    const fs = many ? '7.6pt' : mid ? '8.6pt' : '10pt';
    const pad = many ? '2px 2px' : mid ? '3px 3px' : '4px 6px';
    const thStyle = `style="padding:${pad};font-size:${many?'7.2pt':mid?'8pt':'10.5pt'};line-height:1.25;overflow-wrap:break-word;word-break:normal;white-space:normal"`;
    const tdStyle = `style="padding:${pad};line-height:1.3;overflow-wrap:break-word;word-break:normal;white-space:normal"`;
    const table = `<table class="tbl" style="width:100%;table-layout:fixed;font-size:${fs}">${colgroup}<thead><tr>${head}</tr></thead><tbody>${rows}${noData}</tbody>${foot}</table>`;
    return table.replace(/<th>/g, `<th ${thStyle}>`).replace(/<td>/g, `<td ${tdStyle}>`);
  }

  function sheetOpts(index = 0, geometry = exportGeometry(), snapshot = { result: state.result, sheets: state.exportSheets }) {
    const { result, sheets } = snapshot;
    if (!result || !Array.isArray(sheets) || !sheets.length) return null;
    const sheet = typeof index === 'string'
      ? sheets.find((item) => item.id === index) || sheets[0]
      : sheets[index] || sheets[0];
    if (!sheet || !Array.isArray(sheet.columns) || !Array.isArray(sheet.printColumnKeys)) {
      throw new Error('بيانات ورقة التصدير غير صالحة.');
    }
    const selected = new Set(array(sheet.printColumnKeys));
    const columns = sheet.columns.filter((column) => selected.has(column.key));
    const omitted = sheet.columns.filter((column) => !selected.has(column.key));
    const omittedText = omitted.map((column) => column.header).join(' · ');
    const disclosure = omitted.length
      ? `<p style="margin:0 0 3mm;padding:2.5mm 3mm;border:1px solid #f3c58b;background:#fff8e8;border-radius:2mm;font-size:9pt;font-weight:700;text-align:center">أُخفي من الورق: ${esc(omittedText)} — تبقى متاحة في ملف Excel.</p>` : '';
    const footer = `SAM Management System — ${sheet.title || 'تقرير ذكي'}`
      + (omitted.length ? ` · أُخفي من الورق: ${omittedText}` : '');
    return {
      title: sheet.title || 'تقرير ذكي',
      subtitle: sheet.subtitle || '',
      docRef: `SR-${sheet.id || String(Number(index) + 1)}-${String(result.generatedAt || '').slice(0, 10)}`,
      docRefLabel: 'رقم التقرير',
      head: array(sheet.meta).map((pair) => ({
        k: missing(pair[0]) ? '—' : String(pair[0]),
        v: missing(pair[1]) ? '—' : String(pair[1])
      })),
      bodyHtml: disclosure + (sheet.id === 'summary' ? printSummaryBody(result, sheet, columns) : printTable(sheet, columns)),
      dense: columns.length > 8,
      landscape: !!geometry.landscape || (columns.length > 7 && geometry.paper !== 'a5'),
      paper: geometry.paper === 'a5' ? 'a5' : 'a4',
      footer,
      signatures: [],
      sheetClass: 'smart-report-sheet',
      kind: 'report'
    };
  }

  function excelPart(sheet) {
    return {
      sheetName: sheet.sheetName,
      title: sheet.title,
      subtitle: sheet.subtitle,
      meta: sheet.meta,
      columns: sheet.columns,
      rows: sheet.rows,
      totals: sheet.totals
    };
  }

  function excelSpec(result = state.result, sheets = state.exportSheets) {
    if (!result || !Array.isArray(sheets) || !sheets.length) return null;
    const fileName = exportFileName(result, 'xlsx');
    const parts = sheets.map(excelPart);
    return parts.length === 1 ? { fileName, ...parts[0] } : { fileName, sheets: parts };
  }

  function paperNode(options, geometry) {
    const root = el('div', 'pv-pages');
    const a5 = geometry.paper === 'a5';
    if (a5) root.style.page = geometry.landscape ? 'a5LandSheet' : 'a5Sheet';
    options.forEach((option, index) => {
      const sheet = SamUI.sheet(option);
      if (a5) {
        /* SamUI's generic print-page/landscape wrappers are A4. Let the A5
           sheet own its named page and put the break on the sheet itself. */
        sheet.style.breakAfter = index < options.length - 1 ? 'page' : 'auto';
        sheet.style.pageBreakAfter = sheet.style.breakAfter;
        root.appendChild(sheet);
        return;
      }
      const frame = el('div', `pv-frame${geometry.landscape ? ' land' : ''}`);
      const page = el('div', `print-page${geometry.landscape ? ' land' : ''}`);
      if (geometry.landscape) page.style.page = 'landscapeSheet';
      page.appendChild(sheet);
      frame.appendChild(page);
      root.appendChild(frame);
    });
    return root;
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
      compareHistory: state.compareHistory,
      compareTargets: state.compareTargets,
      currency: state.currency,
      operationalNote: state.note.trim() || null,
      horizonDays: state.horizonDays,
      defectAllocation: allocation
    };
  }

  async function run() {
    if (state.running) return { ok: false, code: 'busy', message: 'يوجد تشغيل تقرير قيد التنفيذ؛ انتظر اكتماله.' };
    if (!validateDates() || !validateAllocation()) {
      const message = 'راجع المدخلات قبل تشغيل التقرير.';
      toast(message, 'warn');
      return { ok: false, code: 'validation', message };
    }
    const filters = reportFilters();
    if (Object.values(filters.defectAllocation).some((value) => value !== null && !Number.isFinite(value))) {
      const message = 'كميات توزيع التالف يجب أن تكون أرقاماً صالحة.';
      toast(message, 'warn');
      return { ok: false, code: 'validation', message };
    }
    const token = ++runToken;
    clearResult(false);
    state.running = true;
    renderOutputPlaceholder(true);
    try {
      const response = await SamDB.call('smartReportRun', filters);
      if (token !== runToken) return { ok: false, code: 'superseded', message: 'تم استبدال طلب التقرير بطلب أحدث.' };
      const result = response && response.ok === true && response.data ? response.data : response;
      if (!result || typeof result !== 'object' || !KNOWN_PAGES.has(result.page)) {
        throw new Error('نتيجة التقرير غير صالحة أو ناقصة.');
      }
      const snapshot = deepFreeze(clonePlain(addItemQuantityDetails(result)));
      state.result = snapshot;
      state.exportSheets = deepFreeze(deriveExportSheets(snapshot));
      renderResult(snapshot);
      return { ok: true, result: snapshot, filters };
    } catch (error) {
      if (token !== runToken) return { ok: false, code: 'superseded', message: 'تم استبدال طلب التقرير بطلب أحدث.' };
      clearResult(false);
      const message = 'تعذّر تشغيل التقرير: ' + messageOf(error);
      renderRunError(message);
      toast(message, 'bad', 6500);
      return { ok: false, code: 'run_failed', message };
    } finally {
      if (token === runToken) state.running = false;
    }
  }

  function print() {
    return serializeExport('print', async (result, sheets) => {
      const geometry = exportGeometry();
      const pages = sheets.map((sheet, index) => sheetOpts(index, geometry, { result, sheets }));
      let printResult;
      let didPrint = false;
      await SamUI.printPreview({
        title: result.title,
        landscape: geometry.landscape,
        paper: geometry.paper,
        pages,
        signatures: [],
        kind: 'report',
        onPrintResult: (response) => { didPrint = true; printResult = response; }
      });
      /* printPreview keeps its legacy false close value and waits for any
         in-flight printer IPC before resolving. Only that IPC result can
         report success; closing without printing remains cancellation. */
      if (!didPrint) return exportCanceled('print');
      if (printResult && printResult.ok === true) return { ok: true };
      if (printResult && printResult.canceled) return exportCanceled('print');
      return exportFailure('print', printResult && printResult.error
        ? printResult.error : 'لم تُرجع عملية الطباعة نتيجة صالحة.');
    });
  }

  function pdf() {
    return serializeExport('pdf', async (result, sheets) => {
      const geometry = exportGeometry();
      const pages = sheets.map((sheet, index) => sheetOpts(index, geometry, { result, sheets }));
      const node = paperNode(pages, geometry);
      /* Chromium otherwise surrounds named sheets with blank default pages
         from the shared host/body. Scope the selected named page to this job. */
      const namedPage = geometry.paper === 'a5'
        ? (geometry.landscape ? 'a5LandSheet' : 'a5Sheet')
        : (geometry.landscape ? 'landscapeSheet' : '');
      const pageHosts = namedPage
        ? [document.documentElement, document.body, document.getElementById('printHost')].filter(Boolean) : [];
      const previousPages = pageHosts.map((host) => host.style.page);
      pageHosts.forEach((host) => { host.style.page = namedPage; });
      let response;
      try {
        response = await SamUI.exportPdf(node, {
          landscape: geometry.landscape,
          paper: geometry.paper,
          fileName: exportFileName(result, 'pdf', pages.length)
        });
      } finally {
        pageHosts.forEach((host, index) => { host.style.page = previousPages[index]; });
      }
      if (response && response.ok === true && response.path) {
        toast(`تم حفظ الملف: ${response.path}`, 'ok', 5200);
        return { ok: true, path: response.path };
      }
      if (response && response.canceled) return exportCanceled('pdf');
      return exportFailure('pdf', response && response.error
        ? response.error : 'لم تُرجع عملية PDF نتيجة صالحة.');
    });
  }

  /* V39 — one combined PDF holding the reports the user picks. Each chosen
     page runs fresh with the CURRENT filters, its sheets join one paper. */
  async function pdfAll() {
    if (exportBusy) { toast('يوجد تصدير قيد التنفيذ؛ انتظر اكتماله.', 'warn'); return; }
    if (!validateDates()) { toast('راجع المدخلات قبل التصدير.', 'warn'); return; }
    const picked = new Set(TABS.map((tab) => tab.key));
    const pickerBody = el('div', 'sr-pdf-pick');
    pickerBody.innerHTML = '<p class="sr-hint" style="margin:0 0 10px">اختر التقارير التي تريدها في الملف المجمّع — كل تقرير يُشغَّل بالمدخلات الحالية:</p>';
    for (const tab of TABS) {
      const lab = el('label', 'sr-pdf-pick-row');
      const box = el('input');
      box.type = 'checkbox'; box.checked = true;
      box.addEventListener('change', () => { if (box.checked) picked.add(tab.key); else picked.delete(tab.key); });
      lab.appendChild(box);
      lab.appendChild(el('span', '', `${esc(tab.label)}`));
      pickerBody.appendChild(lab);
    }
    const choice = await SamUI.modal({
      title: 'تصدير كل التقارير في PDF واحد',
      body: pickerBody,
      actions: [
        { label: 'إلغاء', value: 'cancel', kind: 'btn-ghost' },
        { label: 'تجهيز PDF', value: 'go', kind: 'btn-primary', icon: 'i-download' }
      ],
      width: '380px'
    });
    if (choice !== 'go' || !picked.size) return;
    exportBusy = true;
    setExportProgress('pdf', true);
    try {
      const geometry = exportGeometry();
      const filters = reportFilters();
      const pages = [];
      const titles = [];
      for (const page of picked) {
        toast(`جارٍ تجهيز «${TABS.find((t) => t.key === page).label}»…`, 'info', 2500);
        const response = await SamDB.call('smartReportRun', { ...filters, page });
        const result = response && response.ok === true && response.data ? response.data : response;
        if (!result || result.page !== page) throw new Error(`تعذّر تجهيز تقرير «${page}»`);
        const snapshot = deepFreeze(clonePlain(addItemQuantityDetails(result)));
        const sheets = deepFreeze(deriveExportSheets(snapshot));
        titles.push(result.title || page);
        sheets.forEach((sheet, index) => {
          const opts = sheetOpts(index, geometry, { result: snapshot, sheets });
          if (opts) pages.push(opts);
        });
      }
      if (!pages.length) throw new Error('لم تُنتج التقارير المختارة أي ورقة صالحة.');
      const node = paperNode(pages, geometry);
      const namedPage = geometry.paper === 'a5'
        ? (geometry.landscape ? 'a5LandSheet' : 'a5Sheet')
        : (geometry.landscape ? 'landscapeSheet' : '');
      const pageHosts = namedPage
        ? [document.documentElement, document.body, document.getElementById('printHost')].filter(Boolean) : [];
      const previousPages = pageHosts.map((host) => host.style.page);
      pageHosts.forEach((host) => { host.style.page = namedPage; });
      let response;
      try {
        response = await SamUI.exportPdf(node, {
          landscape: geometry.landscape,
          paper: geometry.paper,
          fileName: `SAM-smart-all-${new Date().toISOString().slice(0, 10)}-${pages.length}-pages.pdf`
        });
      } finally {
        pageHosts.forEach((host, index) => { host.style.page = previousPages[index]; });
      }
      if (response && response.ok === true && response.path) {
        toast(`تم حفظ ملف PDF المجمّع (${titles.join(' + ')}): ${response.path}`, 'ok', 6000);
        return { ok: true, path: response.path };
      }
      if (response && response.canceled) { toast('أُلغي حفظ الملف.', 'warn'); return { ok: false, canceled: true }; }
      toast(response && response.error ? response.error : 'تعذّر حفظ ملف PDF.', 'bad');
    } catch (error) {
      toast('تعذّر تجهيز PDF المجمّع: ' + messageOf(error), 'bad', 6500);
    } finally {
      exportBusy = false;
      setExportProgress('pdf', false);
    }
  }

  function excel() {
    return serializeExport('excel', async (result, sheets) => {
      if (!sam.app || typeof sam.app.saveXlsx !== 'function') {
        throw new Error('واجهة حفظ ملف Excel غير متاحة.');
      }
      const response = await sam.app.saveXlsx(excelSpec(result, sheets));
      if (response && response.ok === true && response.data && response.data.path) {
        toast(`تم حفظ ملف Excel: ${response.data.path}`, 'ok', 5600);
        return { ok: true, path: response.data.path, data: response.data };
      }
      if (response && response.canceled) return exportCanceled('excel');
      return exportFailure('excel', response && response.error
        ? response.error : 'لم تُرجع عملية Excel نتيجة صالحة.');
    });
  }

  function sheetNode(index = 0, geometry = exportGeometry()) {
    const options = sheetOpts(index, geometry);
    return options ? SamUI.sheet(options) : null;
  }

  function wirePaperControls() {
    for (const [id, attribute] of [['srPaper', 'paper'], ['srOrient', 'orient']]) {
      const group = document.getElementById(id);
      if (!group) continue;
      group.addEventListener('click', (event) => {
        const button = event.target.closest(`[data-${attribute}]`);
        if (!button) return;
        [...group.querySelectorAll(`[data-${attribute}]`)].forEach((node) => {
          const selected = node === button;
          node.classList.toggle('on', selected);
          node.setAttribute('aria-pressed', selected ? 'true' : 'false');
        });
      });
    }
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
    wirePaperControls();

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
      btnSmartPdfAll: pdfAll,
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
  /* V38 — repaint the moment the viewed fiscal year changes, without
     leaving the screen */
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('sam-year-changed', () => { load(); });
  }

  window.SamSmartReports = { load, show, back, run, print, pdf, excel, sheetOpts, excelSpec, sheetNode, state };
})();
