'use strict';

/* =====================================================================
   تقارير المستندات — V9
   The screen that replaces the old catalogue of fourteen reports.

   One engine for document kinds and advanced reports, with «الكل» as a
   visible choice in every filter, the number HE wrote on the paper, and a
   total for every unit separately — 20,000 ريال beside 20,000 أمبول beside
   20,000 كرتون, never mixed.

   The screen, the paper and Excel are painted from ONE row list, so they
   can never disagree about a number.
   ===================================================================== */
(function () {
  const { el, esc, toast, combo, printPreview, emptyState, toggleEmpty, iconTile } = SamUI;

  const STORE = 'sam.docreports.v1';
  const CURRENCY = SamUI.CURRENCY || 'ريال يمني';

  /* document colours and icons; advanced reports use their own meaning */
  const KIND_META = {
    sale: { icon: 'i-cart', tone: 'tone-sell' },
    purchase: { icon: 'i-truck', tone: 'tone-buy' },
    prod_receipt: { icon: 'i-inbox', tone: 'tone-produce' },
    prod_issue: { icon: 'i-issue', tone: 'tone-issue' },
    sale_return: { icon: 'i-return', tone: 'tone-sreturn' },
    purchase_return: { icon: 'i-return', tone: 'tone-buy' },
    tolling_in: { icon: 'i-tolling', tone: 'tone-pretn' },
    customer_raw: { icon: 'i-tolling', tone: 'tone-pretn' },
    warehouse_flow: { icon: 'i-swap', tone: 'tone-move' },
    category: { icon: 'i-chart', tone: 'tone-info' },
    customer_statement: { icon: 'i-user', tone: 'tone-sell' },
    supplier_statement: { icon: 'i-truck', tone: 'tone-buy' },
    item_report: { icon: 'i-box', tone: 'tone-produce' },
    stock_totals: { icon: 'i-scale', tone: 'tone-info' },
    total_stock: { icon: 'i-box', tone: 'tone-ok' }
  };

  const PERIODS = [
    { key: 'today', label: 'اليوم' },
    { key: 'd7', label: 'آخر ٧ أيام' },
    { key: 'd30', label: 'آخر ٣٠ يوم' },
    { key: 'month', label: 'هذا الشهر' },
    { key: 'fiscal', label: 'السنة المالية' },
    { key: 'all', label: 'كل الفترات' }
  ];

  const BUCKETS = [
    { key: 'good', label: 'سليم' },
    { key: 'defect', label: 'تالف' }
  ];

  const state = {
    kinds: [],
    kind: 'sale',
    mode: 'detail',
    warehouseMode: 'detail',
    includeZero: false,
    from: SamUI.today(),
    to: SamUI.today(),
    fiscalYear: null,
    /* V9 — every filter holds SEVERAL choices; an empty array means «الكل».
       The report opens on «كل الفترات»: opening on «اليوم» showed an EMPTY
       table whenever the last invoice was yesterday, and the customer read
       that as «the value and the notes do not show». */
    partyId: [],
    itemId: [],
    category: [],
    warehouseId: [],
    buckets: ['good'],
    docIds: [],
    batchIds: [],
    back: [],
    paper: 'a4',
    orient: 'auto',
    cols: {},          // per «kind|mode» → { columnKey: bool }
    colOrder: {},      // per «kind|mode» → [columnKey] (V33 user order)
    modes: {},         // per kind → 'detail' | 'summary'
    res: null,
    ran: false,
    period: 'fiscal',
    /* V14 — the unit text lives INSIDE the table's own quantity columns.
       «total» = only the grand total («الإجمالي: 50 كيس + 40 علبة»).
       «goods» = adds سليم/تالف. «inout» = adds صادر/وارد. */
    unitDetail: 'total',
    showOpening: true   // V35.1 — «افتتاحي» column inside the totals box
  };

  const ref = { items: [], byId: {}, parties: [], warehouses: [], categories: [] };
  const pic = { dir: '' };
  let combos = null;
  let refs = null;
  let wired = false;

  /* ---------------- what the customer chose, remembered ---------------- */
  function readStore() {
    try {
      const raw = JSON.parse(window.localStorage.getItem(STORE) || '{}');
      if (raw && typeof raw === 'object') {
        if (raw.kind) state.kind = raw.kind;
        if (raw.warehouseMode === 'detail' || raw.warehouseMode === 'aggregate') state.warehouseMode = raw.warehouseMode;
        if (typeof raw.includeZero === 'boolean') state.includeZero = raw.includeZero;
        if (raw.paper) state.paper = raw.paper;
        if (['auto', 'portrait', 'landscape'].includes(raw.orient)) state.orient = raw.orient;
        if (Array.isArray(raw.buckets)) state.buckets = raw.buckets;
        if (raw.cols && typeof raw.cols === 'object') state.cols = raw.cols;
        if (raw.colOrder && typeof raw.colOrder === 'object') state.colOrder = raw.colOrder;
        if (raw.modes && typeof raw.modes === 'object') state.modes = raw.modes;
        if (raw.unitDetail === 'split' || raw.unitDetail === 'goods' || raw.unitDetail === 'inout') state.unitDetail = 'split';
        else state.unitDetail = 'total';
        if (typeof raw.showOpening === 'boolean') state.showOpening = raw.showOpening;
      }
    } catch (e) { /* a blocked storage never breaks the report */ }
    state.mode = defaultMode(state.kind);
  }
  function writeStore() {
    try {
      window.localStorage.setItem(STORE, JSON.stringify({
        kind: state.kind, paper: state.paper, orient: state.orient,
        warehouseMode: state.warehouseMode, includeZero: state.includeZero,
        buckets: state.buckets, cols: state.cols, colOrder: state.colOrder, modes: state.modes,
        unitDetail: state.unitDetail, showOpening: state.showOpening
      }));
    } catch (e) { /* ignore */ }
  }
  const colKey = () => `${state.kind}|${state.mode}`;
  const isCustomerRaw = () => state.kind === 'customer_raw';
  const isTotalStock = () => state.kind === 'total_stock';
  const isStockTotals = () => state.kind === 'stock_totals';
  const isAdvanced = () => ['category', 'customer_statement', 'supplier_statement', 'item_report', 'stock_totals', 'total_stock'].includes(state.kind);
  const isStatement = () => state.kind === 'customer_statement' || state.kind === 'supplier_statement';
  const isItemReport = () => state.kind === 'item_report';
  const isFlowKind = () => state.kind === 'warehouse_flow';
  const isStockKind = () => state.kind === 'total_stock';
  const isDocKind = () => !isAdvanced() && !isCustomerRaw() && !isFlowKind();
  /* Which optional breakdown this kind of report offers:
     المخزون الكلي → سليم/تالف · تقرير الصنف → وارد/صادر.
     Packs stay inside the matching columns: the stock snapshot writes its
     dedicated كراتين/أكياس/وحدات columns in packs while «الإجمالي» and the
     rest stay raw numbers as before; document and item reports keep packs
     in their quantity columns, plus the chosen breakdown columns (in/out). */
  const effectiveMode = () => {
    if (state.unitDetail !== 'split') return 'total';
    if (isStockKind()) return 'goods';
    if (isItemReport()) return 'inout';
    if (state.kind === 'category') return 'goods';
    return 'total';
  };
  const offersUnitDetail = () => !isCustomerRaw();
  /* V33 — the split option only appears where it really changes the report:
     المخزون الكلي (سليم/تالف) · تقرير الصنف (وارد/صادر) · تقرير الفئات
     (سليم/تالف). Everywhere else it is hidden instead of being decorative. */
  const unitDetailApplies = () => isStockKind() || isItemReport() || state.kind === 'category';
  /* V15 — the stock snapshot keeps «الإجمالي» numeric as before. One column
     «الكمية بالوحدة» shows the quantity in the item's chosen unit (custom
     unit if set, else carton, else bag) plus the base-unit remainder. */
  const STOCK_PACK_KEY = 'unitPack';
  function stockPackUnit(item) {
    const units = SamUnits.unitsOf(item);
    if (!units.length) return null;
    return units.find((u) => u.key === 'unit') || units.find((u) => u.key === 'cartons') || units.find((u) => u.key === 'bags') || units[0];
  }
  /* Does this table column show its quantity in the item's packs?
     pieces in the document reports, the single pack column in the stock
     snapshot, balance always in the item report, plus the chosen breakdown. */
  function unitQtyColumn(key) {
    if (key === 'pieces' && isDocKind()) return true;
    if (isStockKind()) return key === STOCK_PACK_KEY;
    if (isItemReport()) return key === 'balance' || key === 'inQty' || key === 'outQty';
    if (isFlowKind() || isStatement()) return key === 'inQty' || key === 'outQty';
    return false;
  }
  const WAREHOUSE_MODE_KINDS = new Set([
    'sale', 'purchase', 'prod_receipt', 'prod_issue', 'sale_return', 'purchase_return',
    'tolling_in', 'item_report', 'customer_statement', 'supplier_statement', 'warehouse_flow'
  ]);
  const supportsWarehouseMode = () => WAREHOUSE_MODE_KINDS.has(state.kind);
  const warehouseModeApplies = () => {
    if (!supportsWarehouseMode()) return false;
    if (state.kind === 'warehouse_flow') return true;
    if (state.kind === 'item_report') return state.mode === 'summary';
    if (isStatement()) return true;
    return state.mode === 'detail';
  };
  const warehouseModeLabel = () => state.warehouseId.length === 1 || !warehouseModeApplies() ? 'تفصيل كل مخزن'
    : state.warehouseMode === 'aggregate' ? 'إجمالي المخازن' : 'تفصيل كل مخزن';
  const warehouseModeVisible = () => warehouseModeApplies() && state.warehouseId.length !== 1;
  const warehouseMeta = () => warehouseModeApplies() ? [['طريقة عرض المخازن', warehouseModeLabel()]] : [];
  const warehouseSheetMeta = () => warehouseMeta().map(([k, v]) => ({ k, v }));
  const zeroMeta = () => isTotalStock()
    ? [['الأصناف صفرية الرصيد', state.includeZero ? 'ظاهرة' : 'مخفية']]
    : [];
  const zeroSheetMeta = () => zeroMeta().map(([k, v]) => ({ k, v }));
  const optionFooter = () => (warehouseModeApplies() ? ` · المخازن: ${warehouseModeLabel()}` : '')
    + (isTotalStock() ? ` · الأصناف صفرية الرصيد: ${state.includeZero ? 'ظاهرة' : 'مخفية'}` : '');
  const defaultMode = (kind) => {
    if (kind === 'customer_raw' || kind === 'category' || isStatementKind(kind)) return 'detail';
    if (kind === 'item_report') return state.modes[kind] || 'summary';
    return state.modes[kind] || 'detail';
  };
  const isStatementKind = (kind) => kind === 'customer_statement' || kind === 'supplier_statement';
  const artifactScope = () => isTotalStock() ? 'current' : (state.from || 'all');

  /* The tracking report has no document shape, bucket or warehouse filter:
     every visible control must answer a real question, so the irrelevant
     controls are hidden rather than left as decorations. */
  function ensureOptionControls() {
    if (document.getElementById('drWhModeField')) return;
    const whField = document.getElementById('drWhField');
    if (whField && whField.parentElement) {
      const field = el('div', 'field');
      field.id = 'drWhModeField';
      field.innerHTML = '<span>طريقة عرض المخازن</span><div class="dr-seg" id="drWhMode" role="group" aria-label="طريقة عرض المخازن">'
        + '<button type="button" data-warehouse-mode="detail" aria-pressed="true">تفصيل كل مخزن</button>'
        + '<button type="button" data-warehouse-mode="aggregate" aria-pressed="false">إجمالي المخازن</button></div>';
      whField.insertAdjacentElement('afterend', field);
      /* V13 — the unit breakdown choice: total only (default) or with split */
      const unitField = el('label', 'field');
      unitField.id = 'drUnitDetailField';
      unitField.innerHTML = '<span>تفصيل الكميات بالوحدات</span>'
        + '<select class="input" id="drUnitDetail">'
        + '<option value="total">الإجمالي فقط</option>'
        + '<option value="goods">تفصيل سليم وتالف</option>'
        + '</select>';
      field.insertAdjacentElement('afterend', unitField);
    }
    if (document.getElementById('drIncludeZeroField')) return;
    const category = document.getElementById('drCategory');
    const categoryField = category && category.closest('.field');
    if (categoryField && categoryField.parentElement) {
      const field = el('label', 'field col-check');
      field.id = 'drIncludeZeroField';
      field.style.display = 'none';
      field.style.flexDirection = 'row';
      field.style.alignItems = 'center';
      field.style.minHeight = 'var(--ctl-h)';
      field.innerHTML = '<input type="checkbox" id="drIncludeZero"><span>إظهار الأصناف صفرية الرصيد</span>';
      categoryField.insertAdjacentElement('afterend', field);
    }
  }

  function paintSpecial() {
    if (!refs) return;
    const raw = isCustomerRaw();
    const totalStock = isTotalStock();
    /* V33 — «تقرير الفئات» now has a real detail shape: the mode switch is
       shown for it. Only the fixed-shape reports hide it. */
    const fixedShape = raw || totalStock || isStatement() || isStockTotals();
    const modeSection = document.getElementById('drModeSection');
    const bucketSection = document.getElementById('drBucketsSection');
    const whField = document.getElementById('drWhField');
    const whModeField = document.getElementById('drWhModeField');
    const zeroField = document.getElementById('drIncludeZeroField');
    const docField = document.getElementById('drDocField');
    const batchField = document.getElementById('drBatchField');
    const back = document.getElementById('btnDocBack');
    const showWhMode = warehouseModeVisible();
    if (modeSection) modeSection.style.display = fixedShape ? 'none' : '';
    if (bucketSection) bucketSection.style.display = raw || totalStock ? 'none' : '';
    if (whField) whField.style.display = raw || totalStock ? 'none' : '';
    if (whModeField) {
      whModeField.style.display = showWhMode ? '' : 'none';
      [...whModeField.querySelectorAll('button')].forEach((b) => {
        const on = b.dataset.warehouseMode === state.warehouseMode;
        b.classList.toggle('on', on);
        b.disabled = !showWhMode;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
    if (zeroField) {
      zeroField.style.display = totalStock ? '' : 'none';
      const zero = document.getElementById('drIncludeZero');
      if (zero) zero.checked = state.includeZero;
    }
    const unitField = document.getElementById('drUnitDetailField');
    if (unitField) {
      const showUnit = !raw && unitDetailApplies();
      unitField.style.display = showUnit ? '' : 'none';
      const unitSel = document.getElementById('drUnitDetail');
      if (unitSel) {
        const stock = isStockKind();
        const cat = state.kind === 'category';
        const html = '<option value="total">الإجمالي فقط (بدون تفصيل)</option>'
          + `<option value="split">${stock ? 'الإجمالي مع تفصيل سليم/تالف' : cat ? 'الإجمالي مع تفصيل سليم/تالف' : 'الإجمالي مع تفصيل وارد/صادر'}</option>`;
        if (unitSel.dataset.opts !== html) { unitSel.innerHTML = html; unitSel.dataset.opts = html; }
        unitSel.value = state.unitDetail === 'split' ? 'split' : 'total';
      }
    }
    [refs.from, refs.to, refs.party].forEach((node) => {
      const field = node && node.closest('.field');
      if (field) field.style.display = totalStock ? 'none' : '';
    });
    if (refs.periods) refs.periods.style.display = totalStock ? 'none' : '';
    if (docField) docField.style.display = !totalStock && state.docIds.length ? '' : 'none';
    if (batchField) batchField.style.display = !totalStock && state.batchIds.length ? '' : 'none';
    if (back) back.style.display = state.back.length ? '' : 'none';
    const detailMode = refs.mode.querySelector('[data-mode="detail"]');
    const summaryMode = refs.mode.querySelector('[data-mode="summary"]');
    if (detailMode) detailMode.textContent = isItemReport() ? 'تفصيلي — كل حركة' : 'تفصيلي — سطر لكل صنف';
    if (summaryMode) summaryMode.textContent = isItemReport() ? 'ملخّص — صنف ومخزن' : 'ملخّص — سطر لكل مستند';
    const explain = document.getElementById('drExplain');
    if (explain) {
      if (raw) explain.textContent = 'متابعة خام العميل تقرير تراكمي: المصروف للإنتاج − التام السليم = ما زال في الإنتاج، والخام غير المصروف + (التام السليم − المسلّم للعميل) = باقٍ في المخازن. الأمبول يساوي العلبة 1:1، والوحدات الأخرى لا تُخلط. الرصيد محسوب حتى نهاية الفترة المختارة.';
      else if (totalStock) explain.textContent = 'إجمالي المخزون يعرض رصيد كل صنف في كل المخازن مجتمعاً، دون تكرار الصنف لكل مخزن. الأصناف صفرية الرصيد مخفية افتراضياً ويمكن إظهارها بالمربع أدناه. الكميات والكسور تظهر كما هي حتى أربع منازل عشرية.';
      else if (state.kind === 'category') explain.textContent = 'تقرير الفئات: «تفصيلي» يعرض كل سطر مستند بتاريخه وصنفه وفئته ووحدته ووارد/صادر/الصافي، و«ملخّص» يجمع كل فئة ووحدة في سطر واحد. قيمة الفاتورة تظهر مرة واحدة للمستند على أول سطر داخل التقرير، ولا تتكرر بين الفئات. خيار «تفصيل سليم/تالف» يضيف عمودي السليم والتالف الصافيين. انقر على فئة أو صنف أو رقم مستند لفتح تقريره.';
      else if (isStatement()) explain.textContent = 'كشف الحساب يعرض مستندات الطرف بترتيب التاريخ مع الرصيد الافتتاحي المحسوب من مستندات ما قبل الفترة. المبيعات تزيد حساب العميل والمرتجع يخفضه؛ المشتريات تزيد حساب المورد ومرتجعها يخفضه. لا توجد دفعات نقدية غير مسجلة في البرنامج.';
      else if (isItemReport()) explain.textContent = 'تقرير الصنف يعرض الافتتاحي والوارد والصادر والمتبقي لكل صنف ومخزن. الافتتاحي يشمل رصيد البداية وكل الحركات السابقة للفترة، والتفصيلي يعرض الرصيد الجاري بعد كل حركة. الوحدات لا تُجمع معاً.';
      else if (isStockTotals()) explain.textContent = 'تقرير الإجماليات: لكل صنف كم دخل وكم خرج وكم تبقى خلال الفترة المحددة. «افتتاحي» ما كان قبل الفترة، و«وارد» كل دخول فيها، و«صادر» كل خروج منها، و«المتبقي» الرصيد في آخرها. الوحدات لا تُخلط: كل وحدة تُجمع لوحدها، ومربع الإجماليات أسفل التقرير يفصّل الكراتين والأكياس والوحدات الخاصة.';
      else explain.textContent = '«تفصيلي» يعرض كل صنف داخل كل مستند مع قيمة الفاتورة مرة واحدة للمستند، و«ملخّص» يعرض كل مستند على سطر. الرقم المعروض هو رقمك الخارجي؛ وإن لم يكن للمستند رقم خارجي يظهر رقمه الداخلي ومعه علامة «داخلي». انقر على العميل أو الصنف أو رقم المستند لفتح تقريره.';
    }
  }

  /* ---------------- the picture beside the name ---------------- */
  async function ensurePicDir() {
    if (pic.dir) return pic.dir;
    try {
      const P = window.SamItemPic;
      if (P && typeof P.ensure === 'function') { const d = await P.ensure(); if (d) { pic.dir = d; return d; } }
    } catch (e) { /* the shared helper is only a shortcut */ }
    try {
      const r = await sam.app.imagesDir();
      pic.dir = (r && r.ok && r.dir) ? r.dir : '';
    } catch (e) { pic.dir = ''; }
    return pic.dir;
  }
  function pictureUrl(item) {
    if (!item || !String(item.image || '').trim()) return '';
    try {
      if (window.SamItems && typeof window.SamItems.pictureUrl === 'function') {
        const u = window.SamItems.pictureUrl(item);
        if (u) return u;
      }
    } catch (e) { /* shortcut only */ }
    if (!pic.dir) return '';
    try { return sam.app.fileUrl(pic.dir + '/' + String(item.image).trim()); } catch (e) { return ''; }
  }
  function thumbHtml(item, size, print) {
    try {
      const P = window.SamItemPic;
      if (P && typeof P.thumbHtml === 'function' && P.has(item)) {
        const html = P.thumbHtml(item, size, print);
        if (html) return html;
      }
    } catch (e) { /* shortcut only */ }
    const url = pictureUrl(item);
    if (!url) return '';
    const px = Number(size) || 14;
    const frame = print ? 'border:1px solid #cfd6e0;' : 'border:1px solid var(--line);box-shadow:0 1px 3px rgba(15,23,42,.14);';
    return `<img class="sam-pic" src="${esc(url)}" alt="" style="width:${px}px;height:${px}px;object-fit:contain;border-radius:6px;${frame}background:#f1f5f9;flex:none;vertical-align:middle;">`;
  }
  /** the item cell: picture BESIDE a dark bold name — no empty box without a picture */
  function itemCell(row, size, print) {
    const it = ref.byId[row.itemId];
    const p = it ? thumbHtml(it, size, print) : '';
    const ink = print ? '#101828' : 'var(--ink)';
    const pack = window.SamUnits && SamUnits.packBadge ? SamUnits.packBadge(unitItem(row.itemId, row), print) : '';
    return `<span class="sam-item" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">${p}`
      + `<span class="sam-item-name" style="font-weight:800;color:${ink}">${esc(row.itemName || '')}</span>${pack}</span>`;
  }

  /* ---------------- the reference lists ---------------- */
  async function loadRef() {
    try {
      const items = await SamDB.call('listItems', '');
      ref.items = items || [];
      ref.byId = {};
      ref.items.forEach((i) => { ref.byId[i.id] = i; });
      const cats = new Set();
      ref.items.forEach((i) => { const c = String(i.category || '').trim(); if (c) cats.add(c); });
      ref.categories = [...cats].sort((a, b) => a.localeCompare(b, 'ar'));
    } catch (e) { if (!(e && e.denied)) toast(e.message || String(e), 'bad'); }
    /* listParties takes a SEARCH STRING, not an object: passing {} became
       '[object Object]' and the filter came back EMPTY without a word. */
    try { ref.parties = (await SamDB.call('listParties', '')) || []; }
    catch (e) { ref.parties = []; if (!(e && e.denied)) toast('تعذّر تحميل قائمة العملاء والموردين: ' + (e.message || e), 'bad', 5200); }
    try { ref.warehouses = (await SamDB.call('listWarehouses')) || []; }
    catch (e) { ref.warehouses = []; if (!(e && e.denied)) toast('تعذّر تحميل قائمة المخازن: ' + (e.message || e), 'bad', 5200); }
    try { state.kinds = (await SamDB.call('DOC_REPORT_KINDS')) || []; } catch (e) { state.kinds = []; }
    await ensurePicDir();
  }

  /* ---------------- the filters ---------------- */
  function filters() {
    return {
      kind: state.kind,
      mode: state.mode,
      unitDetail: state.unitDetail,
      warehouseMode: warehouseModeApplies() ? state.warehouseMode : 'detail',
      includeZero: state.includeZero,
      dateFrom: state.period === 'all' ? '' : state.from,
      dateTo: state.period === 'all' ? '' : state.to,
      partyId: state.partyId || [],
      itemId: state.itemId || [],
      category: state.category || [],
      warehouseId: state.warehouseId || [],
      buckets: state.buckets.slice(),
      docIds: state.docIds.slice(),
      batchIds: state.batchIds.slice()
    };
  }

  function applyPeriod(key) {
    if (key === 'fiscal' && !state.fiscalYear) {
      toast('أنشئ أو فعّل سنة مالية أولاً من شاشة السنوات المالية', 'warn');
      key = 'all';
    }
    state.period = key;
    const t = SamUI.today();
    const d = new Date();
    const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    if (key === 'today') { state.from = t; state.to = t; }
    else if (key === 'd7') { d.setDate(d.getDate() - 6); state.from = iso(d); state.to = t; }
    else if (key === 'd30') { d.setDate(d.getDate() - 29); state.from = iso(d); state.to = t; }
    else if (key === 'month') { state.from = `${t.slice(0, 7)}-01`; state.to = t; }
    else if (key === 'fiscal') { state.from = state.fiscalYear.startDate; state.to = state.fiscalYear.endDate; }
    else { state.from = ''; state.to = ''; }
    if (refs) { refs.from.value = state.from; refs.to.value = state.to; }
    paintPeriods();
  }

  function paintPeriods() {
    if (!refs) return;
    refs.periods.innerHTML = '';
    PERIODS.filter((period) => period.key !== 'fiscal' || state.fiscalYear).forEach((p) => {
      const b = el('button', `dr-chip ${state.period === p.key ? 'on' : ''}`, esc(p.label));
      b.type = 'button';
      b.addEventListener('click', () => { applyPeriod(p.key); run(); });
      refs.periods.appendChild(b);
    });
  }

  function selectKind(kind) {
    state.kind = kind;
    state.mode = defaultMode(kind);
    state.docIds = [];
    state.batchIds = [];
    state.back = [];
    writeStore();
    paintSpecial(); paintKinds(); paintMode(); fillCombos(); run();
  }

  function paintKinds() {
    if (!refs) return;
    refs.kinds.innerHTML = '';
    state.kinds.forEach((k) => {
      const m = KIND_META[k.key] || { icon: 'i-clipboard', tone: 'tone-plain' };
      const b = el('button', `dr-kind ${m.tone} ${state.kind === k.key ? 'on' : ''}`);
      b.type = 'button';
      b.dataset.kind = k.key;
      b.title = k.hint || '';
      b.innerHTML = `${iconTile(m.icon, m.tone, 'sm')}<span class="dr-kind-txt"><b>${esc(k.title)}</b><small>${esc(k.hint || '')}</small></span>`;
      b.addEventListener('click', () => selectKind(k.key));
      refs.kinds.appendChild(b);
    });
  }

  function paintMode() {
    if (!refs) return;
    [...refs.mode.querySelectorAll('button')].forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
    refs.modeBadge.textContent = state.mode === 'summary' ? 'ملخّص' : 'تفصيلي';
  }

  function paintPaper() {
    if (!refs) return;
    [...refs.paper.querySelectorAll('button')].forEach((b) => {
      if (b.dataset.paper) b.classList.toggle('on', b.dataset.paper === state.paper);
      if (b.dataset.orient) b.classList.toggle('on', b.dataset.orient === state.orient);
    });
  }

  function paintBuckets() {
    if (!refs) return;
    refs.buckets.innerHTML = '';
    BUCKETS.forEach((b) => {
      const lab = el('label', 'col-check');
      const on = state.buckets.includes(b.key);
      lab.innerHTML = `<input type="checkbox" ${on ? 'checked' : ''}><span>${esc(b.label)}</span>`;
      lab.querySelector('input').addEventListener('change', (e) => {
        const set = new Set(state.buckets);
        if (e.target.checked) set.add(b.key); else set.delete(b.key);
        state.buckets = [...set];
        if (!state.buckets.length) { state.buckets = ['good']; paintBuckets(); }
        writeStore(); run();
      });
      refs.buckets.appendChild(lab);
    });
  }

  function initCombos() {
    if (combos || !refs) return;
    const ALL = 'الكل';
    /* multi: the customer asked to pick MORE THAN ONE choice in one filter */
    combos = {
      party: combo(refs.party, { placeholder: 'الكل…', allLabel: ALL, multi: true, emptyText: 'لا توجد أطراف' }),
      item: combo(refs.item, { placeholder: 'الكل…', allLabel: ALL, multi: true, emptyText: 'لا توجد أصناف' }),
      category: combo(refs.category, { placeholder: 'الكل…', allLabel: ALL, multi: true, emptyText: 'لا توجد فئات' }),
      wh: combo(refs.wh, { placeholder: 'الكل…', allLabel: ALL, multi: true, emptyText: 'لا توجد مخازن' })
    };
    combos.party.opts.onChange = (v) => { state.partyId = v; run(); };
    combos.item.opts.onChange = (v) => { state.itemId = v; run(); };
    combos.category.opts.onChange = (v) => { state.category = v; run(); };
    combos.wh.opts.onChange = (v) => { state.warehouseId = v; paintSpecial(); run(); };
    fillCombos();
  }

  function fillCombos() {
    if (!combos) return;
    combos.party.setItems(ref.parties.map((p) => ({ id: p.id, label: p.name, code: p.phone || '' })));
    combos.item.setItems(ref.items.map((i) => ({ id: i.id, label: i.name, code: i.code, sub: i.base_unit })));
    combos.category.setItems(ref.categories.map((c) => ({ id: c, label: c })));
    combos.wh.setItems(ref.warehouses.map((w) => ({ id: w.id, label: w.name, code: w.code })));
    combos.party.setValue(state.partyId, false);
    combos.item.setValue(state.itemId, false);
    combos.category.setValue(state.category, false);
    combos.wh.setValue(state.warehouseId, false);
  }

  /* ---------------- the columns: visibility AND order (V33) ----------------
     res.columns is the default order (التاريخ first, الصنف second…).
     state.colOrder[colKey()] stores the user's own order; any column that is
     not in it yet (a new column, or a report never reordered) is appended
     in its default place. Screen, paper and Excel all read activeColumns(). */
  function orderedColumns() {
    const res = state.res;
    if (!res) return [];
    const order = state.colOrder[colKey()] || [];
    const byKey = new Map(res.columns.map((c) => [c.key, c]));
    const out = [];
    order.forEach((k) => {
      if (byKey.has(k) && !out.some((x) => x.key === k)) out.push(byKey.get(k));
    });
    res.columns.forEach((c) => { if (!out.some((x) => x.key === c.key)) out.push(c); });
    return out;
  }

  function activeColumns() {
    const res = state.res;
    if (!res) return [];
    const saved = state.cols[colKey()];
    const all = orderedColumns();
    const on = all.filter((c) => (saved ? saved[c.key] !== false : true));
    /* a report with no columns is not a report — keep the first one */
    return on.length ? on : all.slice(0, 1);
  }

  function paintCols() {
    if (!refs || !state.res) return;
    const saved = state.cols[colKey()] || {};
    const all = orderedColumns();
    const onCount = all.filter((c) => (saved[c.key] !== undefined ? saved[c.key] !== false : true)).length;
    refs.cols.innerHTML = '';
    all.forEach((c, idx) => {
      const on = saved[c.key] !== undefined ? saved[c.key] !== false : true;
      const item = el('div', `col-item${on ? ' on' : ''}`);
      const lab = el('label', 'col-check');
      lab.innerHTML = `<input type="checkbox" ${on ? 'checked' : ''}><span>${esc(c.label)}</span>`;
      lab.querySelector('input').addEventListener('change', (e) => {
        const cur = Object.assign({}, state.cols[colKey()]);
        all.forEach((x) => { if (cur[x.key] === undefined) cur[x.key] = true; });
        /* the last visible column is never taken away silently */
        if (!e.target.checked && onCount <= 1) {
          e.target.checked = true;
          toast('أبقِ عموداً واحداً على الأقل — لا يمكن إخفاء كل الأعمدة', 'warn', 4200);
          return;
        }
        cur[c.key] = e.target.checked;
        state.cols[colKey()] = cur;
        writeStore(); paintCols(); paint();
      });
      const move = (dir) => {
        const keys = all.map((x) => x.key);
        const j = idx + dir;
        if (j < 0 || j >= keys.length) return;
        [keys[idx], keys[j]] = [keys[j], keys[idx]];
        state.colOrder[colKey()] = keys;
        writeStore(); paintCols(); paint();
      };
      const mk = (txt, title, dir, disabled) => {
        const b = el('button', 'col-mv', txt);
        b.type = 'button';
        b.title = title;
        b.setAttribute('aria-label', title);
        b.disabled = !!disabled;
        b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); move(dir); });
        return b;
      };
      const ctrls = el('span', 'col-move');
      /* RTL: the first column sits on the right → «→» brings a column forward */
      ctrls.append(mk('→', 'تقديم العمود', -1, idx === 0), mk('←', 'تأخير العمود', 1, idx === all.length - 1));
      item.append(lab, ctrls);
      refs.cols.appendChild(item);
    });
  }

  function setAllCols(on) {
    if (!state.res) return;
    const all = orderedColumns();
    const cur = {};
    if (on) {
      all.forEach((c) => { cur[c.key] = true; });
    } else {
      /* «إبقاء عمود واحد»: a real effect — only the first column of the
         current order stays visible, the rest are hidden. */
      all.forEach((c, i) => { cur[c.key] = i === 0; });
      if (all[0]) toast(`أُبقي العمود الأول «${all[0].label}» فقط — أظهر ما تريد من القائمة`, 'ok', 4200);
    }
    state.cols[colKey()] = cur;
    writeStore(); paintCols(); paint();
  }

  function resetCols() {
    if (!state.res) return;
    delete state.cols[colKey()];
    delete state.colOrder[colKey()];
    writeStore(); paintCols(); paint();
    toast('أُعيد الترتيب الافتراضي: التاريخ أولاً ثم الصنف ثم بقية الأعمدة', 'ok', 3600);
  }

  /* =====================================================================
     PRINT COLUMN WIDTHS — every active backend column stays on screen,
     paper, PDF and Excel. The chosen paper scales these proportions; it
     never silently removes a column.
     ===================================================================== */
  const COL_MM = {
    externalNo: 20, docDate: 20, moveDate: 20, docKindAr: 22, docTypeAr: 22, partyName: 28, warehouseName: 22,
    category: 22, unit: 12, documents: 16, lines: 14,
    itemName: 34, baseUnit: 12, bucketAr: 12, itemCount: 14, moves: 14, pieces: 24,
    inQty: 24, outQty: 24, delta: 18, net: 16, totalQty: 16, opening: 18, balance: 24, signedValue: 20, value: 20,
    cartons: 14, bags: 14, invoiceValue: 22, note: 26,
    batchNo: 18, unitLabel: 25, received: 18, issued: 18, producedGood: 18,
    delivered: 20, inWarehouse: 21, inProduction: 21, rawInWarehouse: 17,
    finishedInWarehouse: 17, producedDefect: 17, returned: 17
  };
  /* A5 portrait keeps the customer-raw identity and quantities compact. */
  const RAW_A5_MM = {
    batchNo: 14, itemName: 20, unitLabel: 18, received: 13, issued: 13,
    producedGood: 13, delivered: 14, inWarehouse: 14, inProduction: 14,
    partyName: 20, docDate: 16, rawInWarehouse: 14, finishedInWarehouse: 14,
    producedDefect: 14, returned: 14, warehouseName: 18, note: 20
  };
  const narrowRaw = () => isCustomerRaw() && state.paper === 'a5' && state.orient !== 'landscape';
  const isStockPackCol = (c) => isStockKind() && c.key === STOCK_PACK_KEY;
  const paperColMM = (c) => (narrowRaw() && RAW_A5_MM[c.key]) || (isStockPackCol(c) ? 28 : COL_MM[c.key]) || 24;
  const reportLandscape = (cols = activeColumns()) => {
    if (state.orient === 'landscape') return true;
    if (state.orient !== 'auto') return false;
    const requestedWidth = cols.reduce((sum, c) => sum + paperColMM(c), 0);
    const portraitWidth = state.paper === 'a5' ? 148 : 210;
    return requestedWidth > portraitWidth - 10;
  };

  /* ---------------- one cell, one truth ---------------- */
  /* =====================================================================
     V9 — colour that MEANS something, on the screen AND on the paper.
     One source of colour (the same variables the document chips use), so
     what he sees in the preview is exactly what the printer delivers.
     ===================================================================== */
  const KIND_COLOR = {
    sale: 'var(--c-sell)', purchase: 'var(--c-buy)', sale_return: 'var(--c-sreturn)',
    purchase_return: 'var(--c-buy)', transfer: 'var(--c-move)', prod_receipt: 'var(--c-produce)',
    prod_issue: 'var(--c-issue)', gate_in: 'var(--c-gin)', gate_out: 'var(--c-gout)',
    adjustment: 'var(--c-adjust)', tolling_in: 'var(--c-pretn)', warehouse_flow: 'var(--c-move)',
    opening: 'var(--c-plain)', issue: 'var(--c-issue)', receipt: 'var(--c-produce)',
    bags: 'var(--c-move)', tolling_out: 'var(--c-pretn)', scrap: 'var(--c-warn)'
  };
  /* every number wears the colour of its own meaning: what came in is not
     what went out, and a carton is not a bag */
  const NUM_COLOR = {
    inQty: 'var(--c-ok)', outQty: 'var(--c-pretn)', pieces: 'var(--c-buy)',
    cartons: 'var(--c-sell)', bags: 'var(--c-gin)',
    itemCount: 'var(--c-plain)', moves: 'var(--c-plain)', documents: 'var(--c-plain)', lines: 'var(--c-plain)',
    opening: 'var(--c-plain)', balance: 'var(--c-ok)', signedValue: 'var(--c-ok)', value: 'var(--c-ok)',
    good: 'var(--c-ok)', defect: 'var(--c-warn)', net: 'var(--c-buy)',
    received: 'var(--c-ok)', issued: 'var(--c-issue)', producedGood: 'var(--c-produce)',
    delivered: 'var(--c-sell)', rawInWarehouse: 'var(--c-ok)',
    finishedInWarehouse: 'var(--c-ok)', producedDefect: 'var(--c-warn)', returned: 'var(--c-pretn)'
  };

  /** Decimal quantities keep four places when present; integers stay clean. */
  function quantityFmt(v) {
    return SamDB.n(v).toLocaleString('en-US', { maximumFractionDigits: 4 });
  }

  function unitItem(itemId, data) {
    const item = Object.assign({}, ref.byId[itemId] || {});
    if (!data) return item;
    item.base_unit = data.baseUnit || item.base_unit || 'حبة';
    item.pieces_per_carton = data.perCarton == null ? item.pieces_per_carton : data.perCarton;
    item.pieces_per_bag = data.perBag == null ? item.pieces_per_bag : data.perBag;
    item.unit_label = data.unitLabel == null ? item.unit_label : data.unitLabel;
    item.unit_pieces = data.perUnit == null ? item.unit_pieces : data.perUnit;
    return item;
  }

  /* V15 — one quantity read in the item's chosen unit (custom unit if set,
     else carton, else bag) with the base-unit remainder, or the base unit
     alone when no packing is configured: «44 كيس + 10 أمبول», «7,622 كيس». */
  function packText(item, pieces) {
    const u = stockPackUnit(item);
    return SamUnits.describeOne(item, u ? u.key : null, pieces);
  }

  /* V16 — every quantity shows BOTH shapes together: the chosen-unit pack
     («7 كرتون + 2 كيس + 10 أمبول») and, on a second line, the full unit
     breakdown as it was before («7 كرتون + 2 كيس + 10 أمبول» / «241 كيس + 5 أمبول»).
     When the two texts are identical the second line is not repeated. */
  function packBoth(item, pieces) {
    const one = packText(item, pieces);
    const all = SamUnits.describeMixed(item, pieces);
    return { one, all: all && all !== one ? all : '' };
  }
  function packBothHtml(item, pieces, color) {
    const b = packBoth(item, pieces);
    const main = `<span class="num dr-unit-qty" style="font-weight:800;line-height:1.4;color:${color};white-space:normal;direction:rtl;unicode-bidi:isolate">${esc(b.one)}</span>`;
    if (!b.all) return main;
    const sub = `<span class="num dr-unit-all" style="display:block;font-size:.84em;font-weight:700;line-height:1.35;opacity:.72;color:${color};white-space:normal;direction:rtl;unicode-bidi:isolate">${esc(b.all)}</span>`;
    return `<span class="dr-unit-both" style="display:block">${main}${sub}</span>`;
  }

  function stockPackCell(row, c, plain) {
    const n = Math.round(SamDB.n(row.total));
    if (!n) return plain ? '0' : '<span class="num" style="opacity:.55;font-weight:800">0</span>';
    const item = unitItem(row.itemId, row);
    const b = packBoth(item, n);
    if (plain) return b.all ? `${b.one} — ${b.all}` : b.one;
    const raw = `${quantityFmt(n)} ${(item.base_unit || 'حبة').trim()}`.trim();
    return `<span class="dr-unit-both" title="${esc(raw)}" style="display:block">${packBothHtml(item, n, NUM_COLOR[c.key] || 'var(--ink)')}</span>`;
  }

  /* V14 — every report's quantity column is written the same way: the item's
     chosen unit plus the base remainder, never a raw pieces number.
     A document summary row lists each item of the document on its own line. */
  function unitQtyCell(row, c) {
    if (isStockPackCol(c)) return stockPackCell(row, c, false);
    const v = row[c.key];
    if (v == null) return null;
    const n = SamDB.n(v);
    if (!n) return '<span class="num" style="opacity:.55;font-weight:800">0</span>';
    const col = c.signed
      ? (n > 0 ? 'var(--c-ok)' : 'var(--c-pretn)')
      : (NUM_COLOR[c.key] || 'var(--ink)');
    if (Array.isArray(row.itemQuantities)) {
      const lines = row.itemQuantities.map((part) => {
        const it = unitItem(part.itemId, part);
        const b = packBoth(it, part.pieces);
        if (!b.one) return '';
        return `${part.itemName || it.name || ''}: ${b.all ? `${b.one} (${b.all})` : b.one}`;
      }).filter(Boolean);
      if (!lines.length) return '<span class="num" style="opacity:.55;font-weight:800">0</span>';
      return '<span class="dr-unit-qty" style="display:block;font-weight:700;line-height:1.45;color:var(--ink);direction:rtl;unicode-bidi:isolate">'
        + lines.map((line) => `<span style="display:block">${esc(line)}</span>`).join('\n') + '</span>';
    }
    if (!row.itemId) return null;
    const item = unitItem(row.itemId, row);
    const b = packBoth(item, n);
    if (!b.one) return null;
    const raw = `${quantityFmt(n)} ${item.base_unit || ''}`.trim();
    return `<span class="dr-unit-both" title="${esc(raw)}" style="display:block">${packBothHtml(item, n, col)}</span>`;
  }

  /* The same quantity as plain text for Excel (one cell, one truth). */
  function unitQtyPlain(row, c) {
    const v = row[c.key];
    if (v == null) return '';
    const n = SamDB.n(v);
    if (!n) return '0';
    if (Array.isArray(row.itemQuantities)) {
      return row.itemQuantities.map((part) => {
        const it = unitItem(part.itemId, part);
        const b = packBoth(it, part.pieces);
        if (!b.one) return '';
        return `${part.itemName || it.name || ''}: ${b.all ? `${b.one} (${b.all})` : b.one}`;
      }).filter(Boolean).join(' — ');
    }
    if (!row.itemId) return quantityFmt(n);
    const item = unitItem(row.itemId, row);
    const b = packBoth(item, n);
    if (!b.one) return quantityFmt(n);
    return b.all ? `${b.one} — ${b.all}` : b.one;
  }

  function cellHtml(row, c, print) {
    const v = row[c.key];
    if ((c.num || c.money || c.fraction) && v == null) {
      const why = row.unitCompatible === false ? 'الوحدة الخام والتام غير متطابقة — لا يوجد رصيد مجموع مؤكد' : 'لا توجد قيمة';
      return `<span title="${esc(why)}" style="opacity:.55;font-weight:800">—</span>`;
    }
    if (c.pic) return itemCell(row, print ? 17 : 14, print);
    if (unitQtyColumn(c.key)) {
      const unit = unitQtyCell(row, c);
      if (unit != null) return unit;
    }
    if (c.key === 'batchNo') {
      return `<b style="color:${print ? '#6941c6' : 'var(--c-pretn)'};font-weight:800">${esc(String(v == null ? '—' : v))}</b>`;
    }
    if (c.key === 'unitLabel') {
      return `<b style="color:${print ? '#344054' : 'var(--label-fg)'};font-size:.94em">${esc(String(v == null ? '—' : v))}</b>`;
    }
    if (c.key === 'externalNo') {
      const mark = row.hasExternal === false
        ? ` <small style="color:${print ? '#667085' : '#94a3b8'};font-weight:700">داخلي</small>` : '';
      return `<b style="color:${print ? '#101828' : 'var(--ink)'}">${esc(String(v == null ? '—' : v))}</b>${mark}`;
    }
    if (c.key === 'docKindAr' || c.key === 'docTypeAr') {
      const key = row.docKind || row.docType || '';
      return `<b style="color:${KIND_COLOR[key] || 'var(--c-plain)'};font-weight:800">${esc(String(v == null ? '' : v))}</b>`;
    }
    if (c.fraction) {
      const n = SamDB.n(v);
      const col = c.signed ? (n > 0 ? 'var(--c-ok)' : n < 0 ? 'var(--c-pretn)' : 'var(--c-plain)')
        : (NUM_COLOR[c.key] || 'var(--ink)');
      return `<span class="num" style="font-weight:800;color:${col}">${c.signed && n > 0 ? '+' : ''}${quantityFmt(n)}</span>`;
    }
    if (c.money) return v == null ? '<span style="opacity:.45">—</span>' : `<b style="color:var(--c-ok)">${SamDB.fmt(SamDB.n(v))}</b>`;
    if (c.signed) {
      const n = SamDB.n(v);
      const col = n > 0 ? 'var(--c-ok)' : n < 0 ? 'var(--c-pretn)' : 'var(--c-plain)';
      return `<b style="color:${col}">${n > 0 ? '+' : ''}${SamDB.fmt(n)}</b>`;
    }
    if (c.num) return `<span class="num" style="font-weight:800;color:${NUM_COLOR[c.key] || 'var(--ink)'}">${SamDB.fmt(SamDB.n(v))}</span>`;
    if (c.key === 'bucketAr') return `<span class="chip ${row.bucket === 'defect' ? 'bad' : 'ok'}">${esc(String(v || ''))}</span>`;
    /* V9 — a long note must NOT blow up the row. Small writing, short lines,
       a capped box: two lines on the screen (the whole note is one hover
       away, and a double-click opens the document itself), and on the paper
       the same small hand with the full text wrapped inside a fixed column. */
    if (c.key === 'note') {
      const txt = String(v == null ? '' : v);
      if (!txt) return '<span style="opacity:.4">—</span>';
      if (print) {
        return `<span class="note-cell" style="display:block;font-size:8.5pt;line-height:1.3;font-weight:600;color:#33415a;`
          + 'white-space:normal;word-break:break-word;overflow-wrap:anywhere;text-align:center">' + esc(txt) + '</span>';
      }
      return `<span class="note-cell" title="${esc(txt)}" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;`
        + 'overflow:hidden;font-size:11px;line-height:1.3;font-weight:600;color:var(--label-fg);white-space:normal;'
        + 'word-break:break-word;max-width:188px;text-align:center">' + esc(txt) + '</span>';
    }
    return esc(String(v == null || v === '' ? '—' : v));
  }

  /* ---------------- click a number to open its report ---------------- */
  function drillFor(row, col) {
    if (!row) return null;
    if (col.key === 'partyName' && row.partyId) {
      const supplier = row.partyType === 'supplier' || state.kind === 'supplier_statement'
        || row.docKind === 'purchase' || row.docKind === 'purchase_return';
      return { type: 'party', id: row.partyId, kind: supplier ? 'supplier_statement' : 'customer_statement' };
    }
    if (col.key === 'category' && row.category) return { type: 'category', id: row.category, kind: 'category' };
    if ((col.key === 'itemName' || col.key === 'itemCode') && row.itemId) return { type: 'item', id: row.itemId, kind: 'item_report' };
    if ((col.key === 'externalNo' || col.key === 'docNo') && row.docId) {
      const docKind = row.docKind || row.docType || '';
      const kind = state.kinds.some((k) => k.key === docKind) ? docKind : 'sale';
      return { type: 'doc', id: row.docId, kind };
    }
    return null;
  }

  function reportSnapshot() {
    return {
      kind: state.kind, mode: state.mode,
      warehouseMode: state.warehouseMode, includeZero: state.includeZero,
      partyId: state.partyId.slice(), itemId: state.itemId.slice(), category: state.category.slice(),
      warehouseId: state.warehouseId.slice(), buckets: state.buckets.slice(), docIds: state.docIds.slice(),
      batchIds: state.batchIds.slice(), period: state.period, from: state.from, to: state.to,
      unitDetail: state.unitDetail
    };
  }

  function openDrill(drill) {
    if (!drill || drill.id == null || drill.id === '') return;
    const fromTotalStock = isTotalStock();
    state.back.push(reportSnapshot());
    state.kind = drill.kind;
    state.mode = defaultMode(drill.kind);
    state.partyId = []; state.itemId = []; state.category = []; state.docIds = []; state.batchIds = [];
    if (drill.type === 'party') state.partyId = [drill.id];
    else if (drill.type === 'category') state.category = [drill.id];
    else if (drill.type === 'item') { state.itemId = [drill.id]; state.mode = 'summary'; }
    else if (drill.type === 'doc') state.docIds = [drill.id];
    /* The stock snapshot has no period, warehouse or bucket filter. Those
       controls may still hold older hidden values, so an item drill starts
       from the same all-warehouse, all-period, good+defect scope. */
    if (fromTotalStock && drill.type === 'item') {
      state.warehouseId = [];
      state.buckets = ['good', 'defect'];
      applyPeriod('all');
    }
    paintSpecial(); paintKinds(); paintMode(); paintBuckets(); fillCombos(); run();
  }

  function goBack() {
    const prev = state.back.pop();
    if (!prev) return;
    state.kind = prev.kind; state.mode = prev.mode;
    state.warehouseMode = prev.warehouseMode === 'aggregate' ? 'aggregate' : 'detail';
    state.includeZero = prev.includeZero === true;
    state.partyId = prev.partyId; state.itemId = prev.itemId; state.category = prev.category;
    state.warehouseId = prev.warehouseId; state.buckets = prev.buckets; state.docIds = prev.docIds;
    state.batchIds = prev.batchIds || [];
    state.period = prev.period; state.from = prev.from; state.to = prev.to;
    if (refs) { refs.from.value = state.from; refs.to.value = state.to; }
    writeStore(); paintSpecial(); paintKinds(); paintMode(); paintPeriods(); fillCombos(); run();
  }

  /* ---------------- the totals: every thing in its own unit ---------------- */
  function advancedTotalsHtml(t) {
    const card = (label, value, unit, cls) => `<div class="dr-tot ${cls || ''}">`
      + `<span class="lbl">${esc(label)}</span><b>${SamDB.fmt(SamDB.n(value))}</b><span class="unit">${esc(unit)}</span></div>`;
    let html = '';
    if (state.kind === 'category') {
      html = card('قيمة الفواتير', t.value, CURRENCY, 'money')
        + card('عدد المستندات', t.documents, 'مستند', 'docs')
        + card(state.mode === 'summary' ? 'صفوف الفئات' : 'عدد الأسطر', state.mode === 'summary' ? t.rows : (t.lines != null ? t.lines : t.rows), state.mode === 'summary' ? 'فئة / وحدة' : 'سطر', 'lines');
    } else if (isStatement()) {
      const debitLabel = state.kind === 'supplier_statement' ? 'مشتريات / له' : 'مبيعات / عليه';
      html = card('الرصيد الافتتاحي', t.opening, CURRENCY, 'docs')
        + card(debitLabel, t.debit, CURRENCY, 'money')
        + card('مرتجع / خصم', t.credit, CURRENCY, 'lines')
        + card('الرصيد الختامي', t.balance, CURRENCY, 'money')
        + card('عدد المستندات', t.documents, 'مستند', 'docs');
    } else if (isItemReport()) {
      html = card('عدد الصفوف', t.rows, state.mode === 'summary' ? 'صنف / مخزن' : 'حركة', 'docs')
        + card('عدد الحركات', t.moves, 'حركة', 'lines');
    } else if (isStockTotals()) {
      html = card('عدد الأصناف', t.rows, 'صنف', 'docs')
        + card('عدد الحركات', t.moves, 'حركة', 'lines');
    } else if (isTotalStock()) {
      html = card('عدد الأصناف', t.rows, 'صنف', 'docs');
    }
    const goodsSplit = (isTotalStock() || state.kind === 'category') && effectiveMode() === 'goods';
    const inoutSplit = isItemReport() && effectiveMode() === 'inout';
    (t.byUnit || []).forEach((u) => {
      if (state.kind === 'category') {
        html += `<div class="dr-tot unit"><span class="lbl">${esc(u.unit)}</span>`
          + `<small>وارد <b>${quantityFmt(u.inQty)}</b> · صادر <b>${quantityFmt(u.outQty)}</b></small>`
          + `<small>الصافي <b>${quantityFmt(u.net)}</b>${goodsSplit ? ` · سليم ${quantityFmt(u.good)} · تالف ${quantityFmt(u.defect)}` : ''}</small></div>`;
        return;
      }
      if (isStatement()) {
        return;
      } else if (isItemReport()) {
        html += `<div class="dr-tot unit"><span class="lbl">${esc(u.unit)}</span>`
          + `<b>${quantityFmt(u.balance)}</b><span class="unit">${esc(u.unit)} — متبقي</span>`
          + (inoutSplit ? `<small>وارد ${quantityFmt(u.inQty)} · صادر ${quantityFmt(u.outQty)}</small>` : '') + '</div>';
      } else if (isTotalStock()) {
        html += `<div class="dr-tot unit"><span class="lbl">${esc(u.unit)}</span>`
          + `<b>${quantityFmt(u.total)}</b><span class="unit">${esc(u.unit)} — رصيد إجمالي</span>`
          + (goodsSplit ? `<small>سليم ${quantityFmt(u.good)} · تالف ${quantityFmt(u.defect)}</small>` : '') + '</div>';
      }
    });
    return html;
  }

  /* V35 — the shared وارد/صادر/متبقي box: the same payload the paper and
     Excel read, painted once under every report's own totals. */
  function stockTotalsHtml() {
    const st = state.res && state.res.stockTotals;
    if (!st || !window.SamReportTotals) return '';
    return SamReportTotals.cardsHtml(st, {
      showOpening: state.showOpening !== false, canToggle: true
    });
  }
  function stockTotalsTable() {
    const st = state.res && state.res.stockTotals;
    if (!st || !window.SamReportTotals) return '';
    return SamReportTotals.tableHtml(st, { showOpening: state.showOpening !== false });
  }
  function stockTotalsMeta() {
    const st = state.res && state.res.stockTotals;
    if (!st || !window.SamReportTotals) return [];
    return SamReportTotals.metaRows(st, { showOpening: state.showOpening !== false });
  }

  function totalsHtml() {
    const t = (state.res && state.res.totals) || null;
    if (!t) return stockTotalsHtml();
    const card = (label, value, unit, cls) => `<div class="dr-tot ${cls || ''}">`
      + `<span class="lbl">${esc(label)}</span><b>${SamDB.fmt(SamDB.n(value))}</b><span class="unit">${esc(unit)}</span></div>`;
    if (isAdvanced()) return advancedTotalsHtml(t) + stockTotalsHtml();
    if (isCustomerRaw()) {
      let html = card('عدد الدفعات', t.batches, 'دفعة', 'docs');
      if (t.incompatibleBatches) {
        html += `<div class="dr-tot unit" style="border-color:var(--warn-line);background:var(--warn-bg)">`
          + `<span class="lbl">تنبيه الوحدات</span><b>${SamDB.fmt(t.incompatibleBatches)}</b>`
          + `<span class="unit">دفعات بوحدات مختلفة</span>`
          + '<small>لا تُجمع أرصدتها؛ تظهر كميات الخام والتام منفصلة، والرصيد المجموع بعلامة —.</small></div>';
      }
      (t.byUnit || []).forEach((u) => {
        html += `<div class="dr-tot unit"><span class="lbl">${esc(u.unit)}</span>`
          + `<small>مسلّم للعميل <b>${SamDB.fmt(u.delivered)}</b></small>`
          + `<small>باقٍ بالمخازن <b>${SamDB.fmt(u.inWarehouse)}</b></small>`
          + `<small>ما زال بالإنتاج <b>${SamDB.fmt(u.inProduction)}</b></small>`
          + `<span class="unit">مستلم ${SamDB.fmt(u.received)} · صرف ${SamDB.fmt(u.issued)} · تام ${SamDB.fmt(u.producedGood)}</span></div>`;
      });
      return html;
    }
    /* a flow report totals what entered and what left; a document report
       totals the money of the papers. Each in the unit of the thing. */
    const flow = state.kind === 'warehouse_flow';
    const scalarFlow = flow && t.inQty != null;
    let html = flow
      ? (scalarFlow
        ? card('إجمالي الوارد', t.inQty, 'كل الوحدات', 'docs')
          + card('إجمالي الصادر', t.outQty, 'كل الوحدات', 'lines')
        : '<div class="dr-tot unit"><span class="lbl">الإجماليات</span><b>كل وحدة على حدة</b>'
          + '<span class="unit">لا تُجمع أمبول مع علبة</span></div>')
      : card('قيمة الفواتير', t.value, CURRENCY, 'money');
    html += card(flow ? 'عدد الحركات' : 'عدد المستندات', flow ? t.moves : t.documents, flow ? 'حركة' : 'مستند', 'docs');
    html += card('عدد الأسطر', t.rows, 'سطر', 'lines');
    (t.byUnit || []).forEach((u) => {
      if (flow) {
        html += `<div class="dr-tot unit"><span class="lbl">${esc(u.unit)}</span>`
          + `<small>وارد <b>${SamDB.fmt(SamDB.n(u.inQty))}</b></small>`
          + `<small>صادر <b>${SamDB.fmt(SamDB.n(u.outQty))}</b></small></div>`;
        return;
      }
      const extra = [];
      if (u.cartons) extra.push(`${SamDB.fmt(u.cartons)} كرتون`);
      if (u.bags) extra.push(`${SamDB.fmt(u.bags)} كيس`);
      html += `<div class="dr-tot unit"><span class="lbl">${esc(u.unit)}</span>`
        + `<b>${SamDB.fmt(SamDB.n(u.pieces))}</b><span class="unit">${esc(u.unit)}</span>`
        + (extra.length ? `<small>${esc(extra.join(' · '))}</small>` : '')
        + '</div>';
    });
    return html + stockTotalsHtml();
  }

  /* ---------------- painting ---------------- */
  function paint() {
    const res = state.res;
    if (!res || !refs) return;
    const cols = activeColumns();
    refs.title.textContent = res.title;
    const countUnit = isCustomerRaw() ? 'دفعة'
      : isTotalStock() || isStockTotals() ? 'صنف'
        : state.kind === 'category' ? (state.mode === 'summary' ? 'فئة / وحدة' : 'سطر')
          : isItemReport() ? (state.mode === 'summary' ? 'صنف / مخزن' : 'حركة')
            : state.mode === 'summary' ? 'مستند' : 'سطر';
    refs.count.textContent = `${SamDB.fmt(res.rows.length)} ${countUnit}`;
    refs.totals.innerHTML = totalsHtml();

    /* V10 — the screen grid must never squeeze a word into a column of
       letters. Every column keeps the width it asked for, the table grows
       wider than the card when it has to, and the card scrolls sideways. */
    const widths = cols.map((c) => paperColMM(c));
    const totalMM = widths.reduce((sum, w) => sum + w, 0) || 1;
    const minPx = Math.max(760, Math.round(totalMM * 4.35));
    const colgroup = `<colgroup>${widths.map((w) => `<col style="width:${(w / totalMM * 100).toFixed(2)}%">`).join('')}</colgroup>`;
    refs.tbl.style.tableLayout = 'fixed';
    refs.tbl.style.width = '100%';
    refs.tbl.style.minWidth = `${minPx}px`;
    refs.tbl.classList.add('dr-grid');
    const head = `<thead><tr>${cols.map((c) => `<th class="${c.pic ? 'pic' : ''} ${c.num || c.money || c.fraction ? 'num' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead>`;
    const body = res.rows.map((r) => `<tr class="dr-row ${r.docFirst ? 'doc-first' : ''}" data-doc="${r.docId || ''}">`
      + cols.map((c) => {
        const d = drillFor(r, c);
        const attr = d ? ` data-drill="${d.type}" data-id="${esc(String(d.id))}" data-kind="${esc(d.kind)}" style="cursor:pointer"` : '';
        return `<td class="${c.num || c.money || c.fraction ? 'num' : ''}"${attr}>${cellHtml(r, c, false)}</td>`;
      }).join('') + '</tr>').join('');
    refs.tbl.innerHTML = colgroup + head + `<tbody>${body}</tbody>`;
    toggleEmpty(refs.empty, refs.tbl, res.rows.length === 0);
    if (!res.rows.length) {
      if (isTotalStock()) emptyState(refs.empty, { icon: 'i-search', title: 'لا توجد أصناف بهذه الخيارات', hint: 'الأصناف صفرية الرصيد مخفية افتراضياً؛ فعّل «إظهار الأصناف صفرية الرصيد» أو اختر «الكل» في الصنف والفئة.' });
      else if (isCustomerRaw()) emptyState(refs.empty, 'i-search', 'لا توجد دفعات خام عميل بهذه الخيارات', 'جرّب «كل الفترات» أو اختر «الكل» في الفلاتر.');
      else if (isAdvanced()) emptyState(refs.empty, 'i-search', 'لا توجد بيانات بهذه الخيارات', 'جرّب «كل الفترات» أو اختر «الكل» في الفلاتر.');
      else emptyState(refs.empty, 'i-search', 'لا توجد مستندات بهذه الخيارات', 'جرّب «كل الفترات» أو اختر «الكل» في الفلاتر.');
    }

    const per = state.period === 'all' ? 'كل الفترات' : `${state.from || '…'} ← ${state.to || '…'}`;
    const docFilter = state.docIds.length ? `<span>النطاق: <b>مستند محدد (${SamDB.fmt(state.docIds.length)})</b></span>` : '';
    const batchFilter = state.batchIds.length ? `<span>النطاق: <b>دفعة محددة (${SamDB.fmt(state.batchIds.length)})</b></span>` : '';
    const whFilter = warehouseModeApplies()
      ? `<span>المخازن: <b>${esc(warehouseModeLabel())}</b></span>` : '';
    const zeroFilter = isTotalStock()
      ? `<span>الأصناف صفرية الرصيد: <b>${state.includeZero ? 'ظاهرة' : 'مخفية'}</b></span>` : '';
    refs.foot.innerHTML = isCustomerRaw()
      ? `<span>الفترة: <b>${esc(per)}</b></span>${batchFilter}<span>الرصيد: <b>تراكمي حتى نهاية الفترة</b></span>`
      : isTotalStock()
        ? `<span>النطاق: <b>إجمالي كل المخازن</b></span>${zeroFilter}`
        : isStockTotals()
        ? `<span>الفترة: <b>${esc(per)}</b></span>${docFilter}${batchFilter}`
          + `<span>الحالات: <b>${esc(state.buckets.map((b) => (BUCKETS.find((x) => x.key === b) || {}).label).join(' + '))}</b></span>`
          + `<span>عدد الحركات: <b>${SamDB.fmt((state.res.totals && state.res.totals.moves) || 0)}</b></span>${whFilter}`
        : `<span>الفترة: <b>${esc(per)}</b></span>${docFilter}${batchFilter}`
          + `<span>الحالات: <b>${esc(state.buckets.map((b) => (BUCKETS.find((x) => x.key === b) || {}).label).join(' + '))}</b></span>`
          + `<span>الشكل: <b>${state.mode === 'summary' ? 'ملخّص' : 'تفصيلي'}</b></span>${whFilter}`;

    paintCols();
  }

  async function run() {
    if (!refs) return;
    try {
      state.res = await SamDB.call('docReport', filters());
      /* V14 — every quantity in the main table is written in the item's own
         packs; no separate breakdown column is added any more. */
      state.res.rows = state.res.rows || [];
      state.ran = true;
      paint();
    } catch (e) {
      state.res = null;
      refs.tbl.innerHTML = '';
      refs.totals.innerHTML = '';
      toggleEmpty(refs.empty, refs.tbl, true);
      emptyState(refs.empty, 'i-warn', 'تعذّر تشغيل التقرير', e && e.message ? e.message : String(e));
      toast(e && e.message ? e.message : 'تعذّر تشغيل التقرير', 'bad', 5200);
    }
  }

  /* ---------------- the paper: the SAME rows, the SAME columns ---------------- */
  function customerRawTotalsTable(t) {
    const rows = (t.byUnit || []).map((u) => `<tr><td>${esc(u.unit)}</td>`
      + `<td>${SamDB.fmt(u.batches)}</td><td>${SamDB.fmt(u.received)}</td>`
      + `<td>${SamDB.fmt(u.issued)}</td><td>${SamDB.fmt(u.producedGood)}</td>`
      + `<td>${SamDB.fmt(u.delivered)}</td><td>${SamDB.fmt(u.inWarehouse)}</td>`
      + `<td>${SamDB.fmt(u.inProduction)}</td></tr>`).join('');
    return `<div style="margin-top:4mm"><b>الإجماليات — كل وحدة على حدة</b>`
      + '<table class="tbl" style="width:100%;table-layout:fixed">'
      + '<thead><tr><th>الوحدة</th><th>الدفعات</th><th>مستلم</th><th>صرف</th><th>تام مستلم</th>'
      + '<th>مسلّم للعميل</th><th>بالمخازن</th><th>بالإنتاج</th></tr></thead>'
      + `<tbody>${rows}</tbody></table></div>`;
  }

  function advancedTotalsTable(t) {
    const goodsSplit = (isTotalStock() || state.kind === 'category') && effectiveMode() === 'goods';
    const inoutSplit = isItemReport() && effectiveMode() === 'inout';
    /* stock_totals prints its own rows; the shared وارد/صادر/متبقي table
       below carries the per-unit figures instead of a second byUnit table */
    if (isStatement() || isStockTotals()) return '';
    const rows = (t.byUnit || []).map((u) => {
      if (state.kind === 'category') {
        return `<tr><td>${esc(u.unit)}</td><td>${quantityFmt(u.inQty)}</td><td>${quantityFmt(u.outQty)}</td><td>${quantityFmt(u.net)}</td>`
          + (goodsSplit ? `<td>${quantityFmt(u.good)}</td><td>${quantityFmt(u.defect)}</td>` : '')
          + `<td>${SamDB.fmt(u.value)}</td></tr>`;
      }
      if (isTotalStock()) return goodsSplit
        ? `<tr><td>${esc(u.unit)}</td><td>${quantityFmt(u.good)}</td><td>${quantityFmt(u.defect)}</td><td>${quantityFmt(u.total)}</td></tr>`
        : `<tr><td>${esc(u.unit)}</td><td>${quantityFmt(u.total)}</td></tr>`;
      return inoutSplit
        ? `<tr><td>${esc(u.unit)}</td><td>${SamDB.fmt(u.opening)}</td><td>${SamDB.fmt(u.inQty)}</td><td>${SamDB.fmt(u.outQty)}</td><td>${SamDB.fmt(u.balance)}</td></tr>`
        : `<tr><td>${esc(u.unit)}</td><td>${SamDB.fmt(u.balance)}</td></tr>`;
    }).join('');
    const heads = state.kind === 'category'
      ? `<th>الوحدة</th><th>وارد</th><th>صادر</th><th>الصافي</th>${goodsSplit ? '<th>سليم</th><th>تالف</th>' : ''}<th>قيمة الفواتير</th>`
      : isTotalStock()
          ? (goodsSplit ? '<th>الوحدة</th><th>سليم</th><th>تالف</th><th>الإجمالي</th>' : '<th>الوحدة</th><th>الإجمالي</th>')
          : (inoutSplit ? '<th>الوحدة</th><th>افتتاحي</th><th>وارد</th><th>صادر</th><th>المتبقي</th>' : '<th>الوحدة</th><th>المتبقي</th>');
    return `<div style="margin-top:4mm"><b>الإجماليات — كل وحدة على حدة</b>`
      + `<table class="tbl" style="width:100%;table-layout:fixed"><thead><tr>${heads}</tr></thead><tbody>${rows}</tbody></table></div>`;
  }


  function advancedSheetHead(t) {
    const per = state.period === 'all' ? 'كل الفترات' : `${state.from} ← ${state.to}`;
    if (isTotalStock()) return [
      { k: 'عدد الأصناف', v: SamDB.fmt(t.rows) },
      { k: 'الإجماليات', v: 'كل وحدة على حدة' },
      ...zeroSheetMeta()
    ];
    if (state.kind === 'category') return [
      { k: 'الفترة', v: per },
      { k: 'الشكل', v: state.mode === 'summary' ? 'ملخّص — فئة ووحدة' : 'تفصيلي — سطر لكل صنف' },
      { k: 'عدد المستندات', v: SamDB.fmt(t.documents) },
      { k: 'قيمة الفواتير', v: `${SamDB.fmt(t.value)} ${CURRENCY}` }
    ];
    if (isStatement()) return [
      { k: 'الفترة', v: per },
      { k: 'الافتتاحي', v: `${SamDB.fmt(t.opening)} ${CURRENCY}` },
      { k: state.kind === 'supplier_statement' ? 'مشتريات / له' : 'مبيعات / عليه', v: `${SamDB.fmt(t.debit)} ${CURRENCY}` },
      { k: 'مرتجع / خصم', v: `${SamDB.fmt(t.credit)} ${CURRENCY}` },
      { k: 'الرصيد الختامي', v: `${SamDB.fmt(t.balance)} ${CURRENCY}` }
    ];
    if (isStockTotals()) return [
      { k: 'الفترة', v: per },
      { k: 'عدد الأصناف', v: SamDB.fmt(t.rows) },
      { k: 'عدد الحركات', v: SamDB.fmt(t.moves) },
      { k: 'الإجماليات', v: 'كل وحدة على حدة' }
    ];
    return [
      { k: 'الفترة', v: per },
      { k: 'عدد الصفوف', v: SamDB.fmt(t.rows) },
      { k: 'عدد الحركات', v: SamDB.fmt(t.moves) },
      { k: 'الإجماليات', v: 'كل وحدة على حدة' }
    ];
  }

  function sheetOpts() {
    const res = state.res;
    const cols = activeColumns();
    const head = `<tr>${cols.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr>`;
    const body = res.rows.map((r) => `<tr class="${r.docFirst ? 'doc-first' : ''}">`
      + cols.map((c) => `<td>${cellHtml(r, c, true)}</td>`).join('') + '</tr>').join('');
    const mmTotal = cols.reduce((sum, c) => sum + paperColMM(c), 0) || 1;
    const colgroup = `<colgroup>${cols.map((c) => `<col style="width:${(paperColMM(c) / mmTotal * 100).toFixed(2)}%">`).join('')}</colgroup>`;
    const t = res.totals;
    const per = state.period === 'all' ? 'كل الفترات' : `${state.from} ← ${state.to}`;
    if (isCustomerRaw()) {
      const one = (t.byUnit || []).length === 1 && !t.incompatibleBatches;
      const amount = (key) => one ? SamDB.fmt(t[key]) : 'بوحدته';
      const unitWarning = t.incompatibleBatches
        ? `<p style="margin:0 0 3mm;padding:2.5mm 3mm;border:1px solid #f3c58b;background:#fff8e8;border-radius:2mm;font-size:9pt;font-weight:700;text-align:center">تنبيه: ${SamDB.fmt(t.incompatibleBatches)} دفعات بوحدات مختلفة — لا تُجمع أرصدتها؛ تظهر كميات الخام والتام منفصلة، والرصيد المجموع بعلامة —.</p>`
        : '';
      return {
        title: `تقرير ${res.title}`,
        subtitle: `سطر لكل دفعة · رصيد تراكمي حتى نهاية الفترة · ${per}`,
        docRef: `DR-${state.kind}-${state.from || 'all'}-${state.to || 'all'}`,
        docRefLabel: 'رقم التقرير',
        head: [
          { k: 'الفترة', v: per },
          { k: 'عدد الدفعات', v: SamDB.fmt(t.batches) },
          { k: 'مسلّم للعميل', v: amount('delivered') },
          { k: 'باقٍ بالمخازن', v: amount('inWarehouse') },
          { k: 'ما زال بالإنتاج', v: amount('inProduction') }
        ],
        bodyHtml: `
          ${unitWarning}
          <table class="tbl" style="width:100%;table-layout:fixed">
            ${colgroup}<thead>${head}</thead><tbody>${body}</tbody>
          </table>
          ${customerRawTotalsTable(t)}`,
        dense: false,
        landscape: reportLandscape(cols),
        paper: state.paper,
        footer: `SAM Management System — تقرير ${res.title}${optionFooter()}`,
        kind: 'report'
      };
    }
    if (isAdvanced()) {
      const subtitle = isTotalStock() ? 'رصيد كل صنف في إجمالي المخازن'
        : isStockTotals() ? 'سطر لكل صنف — افتتاحي · وارد · صادر · متبقي'
        : state.kind === 'category' ? (state.mode === 'summary' ? 'ملخّص — سطر لكل فئة ووحدة' : 'تفصيلي — سطر لكل صنف داخل مستنده')
          : isStatement() ? 'سطر لكل صنف — القيمة مرة واحدة والرصيد جارٍ'
            : state.mode === 'summary' ? 'ملخّص — سطر لكل صنف ومخزن' : 'تفصيلي — كل حركة ورصيدها الجاري';
      return {
        title: isStatement() ? res.title : `تقرير ${res.title}`,
        subtitle: isTotalStock() ? subtitle : `${subtitle} · ${per}`,
        docRef: `DR-${state.kind}-${artifactScope()}${isTotalStock() ? '' : `-${state.to || 'all'}`}`,
        docRefLabel: 'رقم التقرير',
        head: [...advancedSheetHead(t), ...warehouseSheetMeta()],
        bodyHtml: `
          <table class="tbl" style="width:100%;table-layout:fixed">
            ${colgroup}<thead>${head}</thead><tbody>${body}</tbody>
          </table>
          ${advancedTotalsTable(t)}${stockTotalsTable()}`,
        dense: false,
        landscape: reportLandscape(cols),
        paper: state.paper,
        footer: `SAM Management System — تقرير ${res.title}${optionFooter()}`,
        kind: 'report'
      };
    }
    const flow = state.kind === 'warehouse_flow';
    const scalarFlow = flow && t.inQty != null;
    const unitRows = (t.byUnit || []).map((u) => (flow
      ? `<tr><td>${esc(u.unit)}</td><td>${SamDB.fmt(u.inQty)}</td><td>${SamDB.fmt(u.outQty)}</td></tr>`
      : `<tr><td>${esc(u.unit)}</td><td>${SamDB.fmt(u.pieces)}</td>`
        + `<td>${SamDB.fmt(u.cartons)}</td><td>${SamDB.fmt(u.bags)}</td></tr>`)).join('');
    return {
      title: `تقرير ${res.title}`,
      subtitle: `${state.mode === 'summary' ? 'ملخّص — سطر لكل مستند' : 'تفصيلي — سطر لكل صنف'} · ${per}`,
      docRef: `DR-${state.kind}-${state.from || 'all'}`,
      docRefLabel: 'رقم التقرير',
      head: [
        ...(flow
          ? [
            { k: 'الفترة', v: per },
            ...(scalarFlow
              ? [
                { k: 'إجمالي الوارد', v: SamDB.fmt(t.inQty) },
                { k: 'إجمالي الصادر', v: SamDB.fmt(t.outQty) }
              ]
              : [{ k: 'الإجماليات', v: 'كل وحدة على حدة' }])
          ]
          : [
            { k: 'الفترة', v: per },
            { k: 'عدد المستندات', v: SamDB.fmt(t.documents) },
            { k: 'عدد الأسطر', v: SamDB.fmt(t.rows) },
            { k: 'قيمة الفواتير', v: `${SamDB.fmt(t.value)} ${CURRENCY}` }
          ]),
        ...warehouseSheetMeta()
      ],
      bodyHtml: `
        <table class="tbl" style="width:100%;table-layout:fixed">
          ${colgroup}<thead>${head}</thead><tbody>${body}</tbody>
        </table>
        <div style="margin-top:4mm"><b>الإجماليات — كل شيء بوحدته</b>
          <table class="tbl" style="width:100%">
            <thead><tr>${flow
              ? '<th>الوحدة</th><th>وارد</th><th>صادر</th>'
              : '<th>الوحدة</th><th>الكمية</th><th>كراتين</th><th>أكياس</th>'}</tr></thead>
            <tbody>${unitRows}</tbody>
          </table>
        </div>${stockTotalsTable()}`,
      dense: false,
      landscape: reportLandscape(cols),
      paper: state.paper,
      footer: `SAM Management System — تقرير ${res.title}${optionFooter()}`,
      /* a report is not a document — the signature band stays OPTIONAL and
         empty until the customer adds the names he wants */
      kind: 'report'
    };
  }

  /* V33 — explicit pagination for the total-stock report: every page is a
     complete sheet with its own margins, repeated masthead + table header and
     its own footer, so page 2+ can never lose its header at the top edge and
     a long report can never run off the bottom of the paper. */
  function sheetPages() {
    const base = sheetOpts();
    if (!isTotalStock() || !state.res) return [base];
    const res = state.res;
    const cols = activeColumns();
    const landscape = base.landscape;
    const paper = state.paper === 'a5' ? 'a5' : 'a4';
    /* conservative rows per page: no row is ever cut at the bottom edge */
    const perPage = paper === 'a5' ? (landscape ? 9 : 13) : (landscape ? 15 : 21);
    const rows = res.rows || [];
    const pagesCount = Math.max(1, Math.ceil(rows.length / perPage));
    const head = `<tr>${cols.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr>`;
    const mmTotal = cols.reduce((sum, c) => sum + paperColMM(c), 0) || 1;
    const colgroup = `<colgroup>${cols.map((c) => `<col style="width:${(paperColMM(c) / mmTotal * 100).toFixed(2)}%">`).join('')}</colgroup>`;
    const t = res.totals;
    const out = [];
    for (let p = 0; p < pagesCount; p++) {
      const chunk = rows.slice(p * perPage, (p + 1) * perPage);
      const body = chunk.map((r) => `<tr>${cols.map((c) => `<td>${cellHtml(r, c, true)}</td>`).join('')}</tr>`).join('');
      out.push({
        ...base,
        docRef: `${base.docRef}-${p + 1}`,
        subtitle: `${base.subtitle} · صفحة ${SamDB.fmt(p + 1)} من ${SamDB.fmt(pagesCount)}`,
        bodyHtml: `
          <table class="tbl" style="width:100%;table-layout:fixed">
            ${colgroup}<thead>${head}</thead><tbody>${body}</tbody>
          </table>
          ${p === pagesCount - 1 ? advancedTotalsTable(t) + stockTotalsTable() : ''}`,
        footer: `${base.footer} · صفحة ${p + 1} من ${pagesCount}`,
        pageNo: p + 1,
        pageCount: pagesCount
      });
    }
    return out;
  }

  function doPrint() {
    if (!state.res) return toast('شغّل التقرير أولاً', 'bad');
    const pages = sheetPages();
    if (pages.length > 1) printPreview({ ...pages[0], pages, paper: state.paper, landscape: pages[0].landscape });
    else printPreview(pages[0]);
  }

  async function doPdf() {
    if (!state.res) return toast('شغّل التقرير أولاً', 'bad');
    const pages = sheetPages();
    let node;
    if (pages.length > 1) {
      node = document.createElement('div');
      node.className = 'sam-multi';
      pages.forEach((p) => node.appendChild(SamUI.sheet(p)));
    } else {
      node = SamUI.sheet(pages[0]);
    }
    const r = await SamUI.exportPdf(node, {
      landscape: reportLandscape(),
      paper: state.paper,
      fileName: `SAM-${state.kind}-${artifactScope()}.pdf`
    });
    if (r && r.ok) toast(`تم حفظ الملف: ${r.path}`, 'ok', 5200);
    else if (r && !r.canceled) toast(r.error || 'تعذّر حفظ الملف', 'bad');
  }

  /* ---------------- Excel: the same rows again ---------------- */
  function excelSpec() {
    const res = state.res;
    if (!res) return null;
    const cols = activeColumns();
    const columns = cols.map((c) => {
      const unit = unitQtyColumn(c.key);
      return {
        header: c.label, key: c.key, bold: c.pic || c.key === 'externalNo' || c.key === 'batchNo',
        num: !unit && !!(c.num || c.money || c.fraction),
        fmt: unit ? '@' : (c.fmt || (c.fraction ? '#,##0.####' : c.money ? '#,##0.00' : '#,##0'))
      };
    });
    const rows = res.rows.map((r) => {
      const o = {};
      cols.forEach((c) => {
        if (unitQtyColumn(c.key)) { o[c.key] = unitQtyPlain(r, c); return; }
        o[c.key] = (c.num || c.money || c.fraction) ? (r[c.key] == null ? null : SamDB.n(r[c.key])) : (r[c.key] == null ? '' : String(r[c.key]));
      });
      return o;
    });
    if (isCustomerRaw()) {
      const t = res.totals;
      const one = (t.byUnit || []).length === 1 && !t.incompatibleBatches;
      const totals = one
        ? ['received', 'issued', 'producedGood', 'delivered', 'inWarehouse', 'inProduction',
          'rawInWarehouse', 'finishedInWarehouse', 'producedDefect', 'returned']
          .filter((key) => cols.some((c) => c.key === key))
          .map((key) => ({ key, value: t[key] }))
        : [];
      const meta = [
        ['الفترة', state.period === 'all' ? 'كل الفترات' : `${state.from} ← ${state.to}`],
        ['الشكل', 'سطر لكل دفعة — رصيد تراكمي حتى نهاية الفترة'],
        ['عدد الدفعات', SamDB.fmt(t.batches)],
        ['قاعدة الوحدة', 'الأمبول يساوي العلبة 1:1 — لا تُخلط الوحدات الأخرى'],
        ...warehouseMeta(), ...zeroMeta(),
        ...(t.incompatibleBatches ? [['تنبيه الوحدات', `${SamDB.fmt(t.incompatibleBatches)} دفعات بوحدات مختلفة — أرصدتها المجمعة فارغة، وكميات الخام والتام منفصلة.`]] : [])
      ];
      (t.byUnit || []).forEach((u) => {
        meta.push([`إجمالي خام مستلم — ${u.unit}`, SamDB.fmt(u.received)]);
        meta.push([`إجمالي صرف للإنتاج — ${u.unit}`, SamDB.fmt(u.issued)]);
        meta.push([`إجمالي تام مستلم — ${u.unit}`, SamDB.fmt(u.producedGood)]);
        meta.push([`إجمالي مسلّم للعميل — ${u.unit}`, SamDB.fmt(u.delivered)]);
        meta.push([`إجمالي باقٍ بالمخازن — ${u.unit}`, SamDB.fmt(u.inWarehouse)]);
        meta.push([`إجمالي ما زال بالإنتاج — ${u.unit}`, SamDB.fmt(u.inProduction)]);
      });
      return {
        fileName: `SAM-${state.kind}-${state.from || 'all'}-${state.to || 'all'}.xlsx`,
        sheetName: res.title,
        title: `تقرير ${res.title}`,
        subtitle: 'SAM Management System — إجماليات كل وحدة على حدة',
        meta, columns, rows, totals
      };
    }
    if (isAdvanced()) {
      const t = res.totals;
      const totals = [];
      if (state.kind === 'category' && cols.some((c) => c.key === 'value')) totals.push({ key: 'value', value: t.value });
      if (isStatement()) {
        if (cols.some((c) => c.key === 'signedValue')) totals.push({ key: 'signedValue', value: t.debit - t.credit });
        if (cols.some((c) => c.key === 'balance')) totals.push({ key: 'balance', value: t.balance });
      }
      const meta = [
        ...(isTotalStock() ? [] : [['الفترة', state.period === 'all' ? 'كل الفترات' : `${state.from} ← ${state.to}`]]),
        ['الشكل', isTotalStock() ? 'إجمالي رصيد كل صنف في كل المخازن'
          : isStockTotals() ? 'سطر لكل صنف — افتتاحي · وارد · صادر · متبقي'
          : state.kind === 'category' ? (state.mode === 'summary' ? 'ملخّص — سطر لكل فئة ووحدة' : 'تفصيلي — سطر لكل صنف داخل مستنده')
            : isStatement() ? 'كشف مستندات — القيمة مرة واحدة والرصيد جارٍ'
              : state.mode === 'summary' ? 'ملخّص صنف/مخزن' : 'تفصيل كل حركة'],
        ...warehouseMeta(), ...zeroMeta()
      ];
      if (isTotalStock()) {
        meta.push(['عدد الأصناف', SamDB.fmt(t.rows)]);
      } else if (state.kind === 'category') {
        meta.push(['عدد المستندات', SamDB.fmt(t.documents)]);
        meta.push(['قيمة الفواتير', `${SamDB.fmt(t.value)} ${CURRENCY}`]);
      } else if (isStatement()) {
        meta.push(['الرصيد الافتتاحي', `${SamDB.fmt(t.opening)} ${CURRENCY}`]);
        meta.push(['الرصيد الختامي', `${SamDB.fmt(t.balance)} ${CURRENCY}`]);
      } else {
        meta.push([isStockTotals() ? 'عدد الأصناف' : 'عدد الصفوف', SamDB.fmt(t.rows)]);
        meta.push(['عدد الحركات', SamDB.fmt(t.moves)]);
      }
      const goodsSplit = isTotalStock() && effectiveMode() === 'goods';
      const inoutSplit = isItemReport() && effectiveMode() === 'inout';
      /* stock_totals gets its per-unit وارد/صادر/متبقي from the shared box
         below — a second byUnit list would say the same numbers twice */
      if (!isStockTotals()) (t.byUnit || []).forEach((u) => {
        if (isTotalStock()) {
          if (goodsSplit) {
            meta.push([`إجمالي سليم ${u.unit}`, quantityFmt(u.good)]);
            meta.push([`إجمالي تالف ${u.unit}`, quantityFmt(u.defect)]);
          }
          meta.push([`إجمالي رصيد ${u.unit}`, quantityFmt(u.total)]);
        } else if (state.kind === 'category') {
          meta.push([`إجمالي قيمة ${u.unit}`, `${SamDB.fmt(u.value)} ${CURRENCY}`]);
        } else if (isStatement()) {
          /* no per-unit quantity totals — the statement is money only */
        } else {
          if (inoutSplit) {
            meta.push([`افتتاحي ${u.unit}`, SamDB.fmt(u.opening)]);
            meta.push([`وارد ${u.unit}`, SamDB.fmt(u.inQty)]);
            meta.push([`صادر ${u.unit}`, SamDB.fmt(u.outQty)]);
          }
          meta.push([`متبقي ${u.unit}`, SamDB.fmt(u.balance)]);
        }
      });
      meta.push(...stockTotalsMeta());
      return {
        fileName: isTotalStock() ? `SAM-${state.kind}-current.xlsx`
          : `SAM-${state.kind}-${state.from || 'all'}-${state.to || 'all'}.xlsx`,
        sheetName: res.title, title: `تقرير ${res.title}`,
        subtitle: 'SAM Management System — إجماليات كل وحدة على حدة',
        meta, columns, rows, totals
      };
    }
    const flow = state.kind === 'warehouse_flow';
    const scalarFlow = flow && res.totals.inQty != null;
    const totals = [];
    if ((!flow || res.totals.pieces != null) && !unitQtyColumn('pieces')) totals.push({ key: 'pieces', value: res.totals.pieces });
    if (!flow && !isAdvanced() && res.totals.pieces != null) totals.push({ key: 'totalQty', value: res.totals.pieces });
    if (scalarFlow) {
      totals.push({ key: 'inQty', value: res.totals.inQty });
      totals.push({ key: 'outQty', value: res.totals.outQty });
    }
    if (cols.some((c) => c.key === 'cartons')) totals.push({ key: 'cartons', value: res.totals.cartons });
    if (cols.some((c) => c.key === 'bags')) totals.push({ key: 'bags', value: res.totals.bags });
    if (cols.some((c) => c.key === 'invoiceValue')) totals.push({ key: 'invoiceValue', value: res.totals.value });
    return {
      fileName: `SAM-${state.kind}-${state.from || 'all'}.xlsx`,
      sheetName: res.title,
      title: `تقرير ${res.title}`,
      subtitle: `SAM Management System — ${SamUI.WATERMARK}`,
      meta: [
        ['الفترة', state.period === 'all' ? 'كل الفترات' : `${state.from} ← ${state.to}`],
        ['الشكل', state.mode === 'summary' ? 'ملخّص' : 'تفصيلي'],
        ...warehouseMeta(), ...zeroMeta(),
        ['عدد المستندات', SamDB.fmt(res.totals.documents)],
        ...(flow
          ? (scalarFlow
            ? [['إجمالي الوارد', SamDB.fmt(res.totals.inQty)],
              ['إجمالي الصادر', SamDB.fmt(res.totals.outQty)]]
            : [['الإجماليات', 'كل وحدة على حدة']])
          : [['قيمة الفواتير', `${SamDB.fmt(res.totals.value)} ${CURRENCY}`]]),
        ...((res.totals.byUnit || []).reduce((list, u) => {
          if (!flow) {
            list.push([`إجمالي ${u.unit}`, SamDB.fmt(u.pieces)]);
            return list;
          }
          list.push([`إجمالي ${u.unit} — وارد`, SamDB.fmt(u.inQty)]);
          list.push([`إجمالي ${u.unit} — صادر`, SamDB.fmt(u.outQty)]);
          return list;
        }, [])),
        ...stockTotalsMeta()
      ],
      columns, rows, totals
    };
  }

  async function doExcel() {
    const spec = excelSpec();
    if (!spec) return toast('شغّل التقرير أولاً', 'bad');
    const out = await sam.app.saveXlsx(spec);
    if (out && out.ok) {
      toast(`تم حفظ ملف Excel: ${out.data.path} (${SamDB.fmt(out.data.rows)} سطر)`, 'ok', 5600);
      sam.app.openPath(out.data.path.replace(/[\\/][^\\/]+$/, ''));
    } else if (out && !out.canceled) toast(out.error || 'تعذّر حفظ الملف', 'bad', 5200);
  }

  /* ---------------- wiring ---------------- */
  function wire() {
    if (wired || !refs) return;
    wired = true;
    document.getElementById('btnDocRun').addEventListener('click', run);
    document.getElementById('btnDocPrint').addEventListener('click', doPrint);
    document.getElementById('btnDocExcel').addEventListener('click', doExcel);
    document.getElementById('btnDocBack').addEventListener('click', goBack);
    document.getElementById('drDocClear').addEventListener('click', () => {
      state.docIds = [];
      paintSpecial(); run();
    });
    document.getElementById('drBatchClear').addEventListener('click', () => {
      state.batchIds = [];
      paintSpecial(); run();
    });
    refs.from.addEventListener('change', () => { state.from = refs.from.value; state.period = 'custom'; paintPeriods(); run(); });
    refs.to.addEventListener('change', () => { state.to = refs.to.value; state.period = 'custom'; paintPeriods(); run(); });
    [...refs.mode.querySelectorAll('button')].forEach((b) => b.addEventListener('click', () => {
      state.mode = b.dataset.mode;
      state.modes[state.kind] = state.mode;
      writeStore(); paintSpecial(); paintMode(); run();
    }));
    const whMode = document.getElementById('drWhMode');
    if (whMode) [...whMode.querySelectorAll('button')].forEach((b) => b.addEventListener('click', () => {
      if (b.disabled || !warehouseModeVisible()) return;
      state.warehouseMode = b.dataset.warehouseMode === 'aggregate' ? 'aggregate' : 'detail';
      writeStore(); paintSpecial(); run();
    }));
    const includeZero = document.getElementById('drIncludeZero');
    if (includeZero) includeZero.addEventListener('change', () => {
      state.includeZero = includeZero.checked === true;
      writeStore(); paintSpecial(); run();
    });
    const unitDetail = document.getElementById('drUnitDetail');
    if (unitDetail) unitDetail.addEventListener('change', () => {
      state.unitDetail = ['goods', 'inout'].includes(unitDetail.value) ? unitDetail.value : 'total';
      writeStore(); paintSpecial(); run();
    });
    [...refs.paper.querySelectorAll('button')].forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.paper) state.paper = b.dataset.paper;
      if (b.dataset.orient) state.orient = b.dataset.orient;
      writeStore(); paintPaper(); paint();
    }));
    document.getElementById('drAllCols').addEventListener('click', () => setAllCols(true));
    document.getElementById('drNoCols').addEventListener('click', () => setAllCols(false));
    const resetBtn = document.getElementById('drResetCols');
    if (resetBtn) resetBtn.addEventListener('click', resetCols);
    /* V35.1 — the «إظهار الافتتاحي» checkbox inside the totals box */
    refs.totals.addEventListener('change', (e) => {
      if (!e.target.classList || !e.target.classList.contains('dr-stot-open')) return;
      state.showOpening = e.target.checked === true;
      writeStore(); paint();
    });
    refs.tbl.addEventListener('click', (e) => {
      const td = e.target.closest('td[data-drill]');
      if (!td) return;
      openDrill({ type: td.dataset.drill, id: td.dataset.id, kind: td.dataset.kind });
    });
    /* Reports stay read-only. A double-click explains where edits live and
       never opens the document editor with its hard-delete action. */
    refs.tbl.addEventListener('dblclick', (e) => {
      if (!e.target.closest('tr.dr-row')) return;
      toast('التقارير للقراءة فقط — افتح العمليات لتعديل المستندات', 'warn', 4600);
    });
  }

  function openReport(kind, options = {}) {
    if (!refs || !kind) return;
    const list = (v) => Array.isArray(v) ? v : (v == null || v === '' ? [] : [v]);
    state.kind = kind;
    state.mode = defaultMode(kind);
    state.partyId = list(options.partyId);
    state.itemId = list(options.itemId);
    state.category = list(options.category);
    state.warehouseId = list(options.warehouseId);
    state.buckets = Array.isArray(options.buckets) && options.buckets.length ? options.buckets.slice() : ['good'];
    state.docIds = list(options.docIds);
    state.batchIds = list(options.batchIds);
    state.back = [];
    if (options.period === 'custom') {
      state.period = 'custom'; state.from = options.from || ''; state.to = options.to || '';
      if (refs) { refs.from.value = state.from; refs.to.value = state.to; }
    } else applyPeriod(options.period || 'all');
    writeStore();
    paintSpecial(); paintKinds(); paintMode(); paintBuckets(); fillCombos(); run();
  }

  async function load() {
    readStore();
    ensureOptionControls();
    refs = {
      kinds: document.getElementById('drKinds'),
      periods: document.getElementById('drPeriods'),
      from: document.getElementById('drFrom'),
      to: document.getElementById('drTo'),
      party: document.getElementById('drParty'),
      item: document.getElementById('drItem'),
      category: document.getElementById('drCategory'),
      wh: document.getElementById('drWh'),
      mode: document.getElementById('drMode'),
      modeBadge: document.getElementById('drModeBadge'),
      buckets: document.getElementById('drBuckets'),
      paper: document.getElementById('drPaper'),
      cols: document.getElementById('drCols'),
      totals: document.getElementById('drTotals'),
      title: document.getElementById('drTitle'),
      count: document.getElementById('drCount'),
      tbl: document.getElementById('drTbl'),
      empty: document.getElementById('drEmpty'),
      foot: document.getElementById('drFoot')
    };
    if (!refs.kinds) return;
    await loadRef();
    try {
      state.fiscalYear = await SamDB.call('fiscalViewYear');
    } catch (error) {
      state.fiscalYear = null;
      toast(`تعذّر تحميل نطاق السنة المالية: ${error.message}`, 'warn');
    }
    initCombos();
    wire();
    /* V38 — default to the viewed fiscal year; fall back to today only when
       no fiscal year exists at all */
    applyPeriod(state.period === 'custom' ? 'today' : (state.period === 'fiscal' && !state.fiscalYear ? 'today' : state.period));
    paintSpecial(); paintKinds(); paintMode(); paintPaper(); paintBuckets();
    await run();
  }

  /* V38 — repaint the moment the viewed fiscal year changes, without
     leaving the screen */
  window.addEventListener('sam-year-changed', () => { load(); });

  window.SamDocReports = { load, open: openReport, run, print: doPrint, pdf: doPdf, excel: doExcel, sheetOpts, excelSpec, state };
})();