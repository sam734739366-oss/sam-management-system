# Smart Reports Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a read-only «التقارير الذكية» workspace with production reconciliation, customer/product rankings, ready-made product analysis, explainable plans, and identical screen/print/PDF/Excel output.

**Architecture:** A new `src/main/smart-reports.js` module owns additive configuration tables and all aggregation. `db.js` and `ipc-db.js` expose a small whitelisted API. A new `src/renderer/js/smartreports.js` renders five tabs inside the existing Reports view and consumes one `SmartReportResult` for screen, SVG charts, `SamUI.sheet/printPreview/exportPdf`, and Excel. No report operation writes `documents`, `doc_lines`, or `stock_moves`.

**Tech Stack:** Electron 33, better-sqlite3, vanilla JavaScript, CSS/SVG, ExcelJS, existing SAM print/PDF pipeline.

**Spec:** `docs/superpowers/specs/2026-11-28-smart-reports-design.md`

## Global Constraints

- Reports are read-only with respect to inventory: never INSERT/UPDATE/DELETE `documents`, `doc_lines`, or `stock_moves` from smart-report code.
- Additive schema only; preserve all existing IDs, permission keys, and view IDs.
- Ampoule = box 1:1 only; never sum unlike units.
- Exclude customer-owned tolling material using both `documents.batch_id IS NULL` and absence of `stock_moves.is_customer=1`.
- New and reworked raw both enter issued quantity; ready-made goods never enter production reconciliation.
- Open-period differences are WIP/unreceived, not shortage.
- Parse formatted invoice text such as `412,500`; count document value once.
- Profit is null until required prices/costs exist; historical use of current prices is labeled estimated.
- Every filter supports multiple selections and visible «الكل».
- Screen, print, PDF, and Excel use the same result object and numbers.
- Arabic progress and Arabic errors; no silent waits.
- Test only against temporary databases or copies, never the live customer database.
- Theme A: `#13233d`, `#1d4ed8`, `#059669`, `#d97706`, `#dc2626`, `#eef3f9`; 3D SVG icons.
- Version target: `0.10.0`; publish only after explicit user authorization already granted in this task.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/main/smart-reports.js` | Smart schema, profile/price validation, production/sales/ranking/plan calculations |
| `src/main/db.js` | Initialize smart module and export wrappers only |
| `src/main/ipc-db.js` | Whitelist smart APIs and permissions |
| `src/renderer/js/smartreports.js` | Smart workspace state, inputs, tabs, SVG charts, print/PDF/Excel |
| `src/renderer/css/smartreports.css` | Theme A layout, cards, 3D icons, responsive and print rules |
| `src/renderer/app.html` | Smart container and script/style includes inside existing Reports view |
| `src/renderer/js/app.js` | Load smart workspace with Reports view |
| `src/main/xlsx.js` | Optional multi-sheet support for summary/details/quality |
| `tools/v18-smart-reports-check.js` | Backend formula, ownership, returns, units, pricing, and no-stock-write tests |
| `tools/v19-smart-reports-ui-check.js` | Real renderer, filters, charts, print/PDF/Excel tests |
| `tools/v20-smart-reports-export-check.js` | PDF/Excel content and parity tests |
| `package.json`, `package-lock.json` | Version 0.10.0 |
| `tools/set-release-meta.js` | Arabic v0.10.0 release notes |

---

### Task 1: Additive smart schema and configuration APIs

**Files:**
- Create: `src/main/smart-reports.js`
- Modify: `src/main/db.js:797-811`, `src/main/db.js:4383-4488`
- Modify: `src/main/ipc-db.js:96-117`, `src/main/ipc-db.js:188-199`
- Test: `tools/v18-smart-reports-check.js`

**Interfaces:**
- `initSmart(dbHandle)` creates tables and stores the handle.
- `listSmartProfiles()` → `[{id,name,size_label,tolerance,active,items:[{role,item_id,source_kind,itemName,baseUnit}]}]`.
- `saveSmartProfile({id?,name,size_label,tolerance,items})` → saved profile object.
- `listSmartPrices(profileId)` → `[{id,profile_id,role,amount,valid_from,valid_to,note}]`.
- `saveSmartPrice({id?,profile_id,role,amount,valid_from,valid_to?,note?})` → saved price object.
- `listSmartTargets(profileId)` → `[{id,profile_id,condition,defect_rate,valid_from,valid_to,note}]`.
- `saveSmartTarget({id?,profile_id,condition,defect_rate,valid_from,valid_to?,note?})` → saved target object.
- `smartReferences()` → `{items,parties,warehouses,profiles}`.

- [ ] **Step 1: Write failing schema/API test**

```js
const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-smart-'));
const d = require('../src/main/db');
d.init(dir);
const smart = require('../src/main/smart-reports');
const item = d.addItem({ code: 'RAW-NEW', name: 'خام جديد', base_unit: 'أمبول', category: 'خام' });
const profile = smart.saveSmartProfile({
  name: 'كبير', size_label: '1080', tolerance: 0,
  items: [{ role: 'raw_new', item_id: item.id, source_kind: 'prod_issue' }]
});
assert(profile.id > 0);
assert.strictEqual(smart.listSmartProfiles()[0].items[0].role, 'raw_new');
const price = smart.saveSmartPrice({ profile_id: profile.id, role: 'raw_new_cost', amount: 12.5, valid_from: '2026-11-01' });
assert.strictEqual(price.amount, 12.5);
assert.strictEqual(smart.smartReferences().items.length >= 1, true);
d.close();
fs.rmSync(dir, { recursive: true, force: true });
```

- [ ] **Step 2: Run test and verify failure**

Run: `env -u ELECTRON_RUN_AS_NODE npx electron tools/v18-smart-reports-check.js`
Expected: FAIL because `src/main/smart-reports.js` does not exist.

- [ ] **Step 3: Implement schema and validation**

```js
const SMART_SCHEMA = `
CREATE TABLE IF NOT EXISTS smart_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  size_label TEXT,
  tolerance INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS smart_profile_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES smart_profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('raw_new','raw_reworked','raw_return','good','defect_pre','defect_post','ready_made','excluded')),
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  source_kind TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(profile_id, role, item_id, source_kind)
);
CREATE TABLE IF NOT EXISTS smart_prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES smart_profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('raw_new_cost','raw_reworked_cost','good_sale_price','ready_cost','ready_sale_price')),
  amount REAL NOT NULL CHECK (amount >= 0),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS smart_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES smart_profiles(id) ON DELETE CASCADE,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  is_closed INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(profile_id, date_from, date_to)
);
CREATE TABLE IF NOT EXISTS smart_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id INTEGER NOT NULL REFERENCES smart_profiles(id) ON DELETE CASCADE,
  condition TEXT NOT NULL CHECK (condition IN ('new','reworked')),
  defect_rate REAL NOT NULL CHECK (defect_rate >= 0 AND defect_rate <= 1),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);`;
```

Validation rules: non-empty name; tolerance integer ≥0; role/source kind from allow-lists; item exists; no item assigned to conflicting roles inside one profile; price amount finite ≥0; `valid_from` matches `YYYY-MM-DD`; `valid_to` empty or ≥ `valid_from`. Saving a profile marks previous mappings inactive and upserts current mappings; it does not delete history.

- [ ] **Step 4: Wire initialization and IPC**

In `db.js` after `migrate()`:

```js
require('./smart-reports').init(db);
```

Export wrappers:

```js
smartReferences: (f) => require('./smart-reports').smartReferences(f || {}),
smartProfilesList: () => require('./smart-reports').listSmartProfiles(),
smartProfileSave: (p) => require('./smart-reports').saveSmartProfile(p || {}),
smartPricesList: (id) => require('./smart-reports').listSmartPrices(id),
smartPriceSave: (p) => require('./smart-reports').saveSmartPrice(p || {}),
smartTargetsList: (id) => require('./smart-reports').listSmartTargets(id),
smartTargetSave: (p) => require('./smart-reports').saveSmartTarget(p || {}),
smartReportRun: (f) => require('./smart-reports').runSmartReport(f || {})
```

In `ipc-db.js` add API entries and permissions:

```js
smartReferences: () => d.smartReferences(),
smartProfilesList: () => d.smartProfilesList(),
smartProfileSave: (p) => d.smartProfileSave(p),
smartPricesList: (id) => d.smartPricesList(id),
smartPriceSave: (p) => d.smartPriceSave(p),
smartTargetsList: (id) => d.smartTargetsList(id),
smartTargetSave: (p) => d.smartTargetSave(p),
smartReportRun: (f) => d.smartReportRun(f)
```

```js
smartReferences: ['reports','view'],
smartProfilesList: ['reports','view'],
smartProfileSave: ['settings','manage'],
smartPricesList: ['reports','view'],
smartPriceSave: ['settings','manage'],
smartTargetsList: ['reports','view'],
smartTargetSave: ['settings','manage'],
smartReportRun: ['reports','view']
```

- [ ] **Step 5: Run test and verify pass**

Run: `env -u ELECTRON_RUN_AS_NODE npx electron tools/v18-smart-reports-check.js`
Expected: PASS.

---

### Task 2: Production reconciliation engine

**Files:**
- Modify: `src/main/smart-reports.js`
- Test: `tools/v18-smart-reports-check.js`

**Interfaces:**
- `runSmartReport({page:'production',profileId?,dateFrom?,dateTo?,warehouseIds?,closed?,allowCurrentPriceFallback?,defectAllocation?:{preNew,preReworked,postNew,postReworked}})`.
- Produces `SmartReportResult` with `page:'production'`, `rows`, `summary`, `charts`, `quality`, `totals`.

- [ ] **Step 1: Add failing production fixture and assertions**

```js
const p = smart.saveSmartProfile({ name:'كبير', tolerance:0, items:[
  {role:'raw_new',item_id:newRaw.id,source_kind:'prod_issue'},
  {role:'raw_reworked',item_id:reworkRaw.id,source_kind:'prod_issue'},
  {role:'good',item_id:good.id,source_kind:'prod_receipt'},
  {role:'defect_pre',item_id:pre.id,source_kind:'prod_receipt'},
  {role:'defect_post',item_id:post.id,source_kind:'prod_receipt'}
]});
d.saveDocument({kind:'prod_issue',doc_date:'2026-11-05',warehouse_id:wh.id,lines:[
  {item_id:newRaw.id,warehouse_id:wh.id,pieces:10800},
  {item_id:reworkRaw.id,warehouse_id:wh.id,pieces:10800}
]});
d.saveDocument({kind:'prod_receipt',doc_date:'2026-11-20',warehouse_id:wh.id,lines:[
  {item_id:good.id,warehouse_id:wh.id,pieces:14600,bucket:'good'},
  {item_id:pre.id,warehouse_id:wh.id,pieces:600,bucket:'defect'},
  {item_id:post.id,warehouse_id:wh.id,pieces:1900,bucket:'defect'}
]});
const r = smart.runSmartReport({page:'production',profileId:p.id,dateFrom:'2026-11-01',dateTo:'2026-11-30',closed:true});
assert.strictEqual(r.rows[0].issued,21600);
assert.strictEqual(r.rows[0].accounted,17100);
assert.strictEqual(r.rows[0].difference,4500);
assert.strictEqual(r.rows[0].status,'shortage');
assert(Math.abs(r.rows[0].yieldRate-14600/21600)<1e-9);
const open = smart.runSmartReport({page:'production',profileId:p.id,dateFrom:'2026-11-01',dateTo:'2026-11-30',closed:false});
assert.strictEqual(open.rows[0].status,'wip');
```

- [ ] **Step 2: Run and verify failure**

Expected: FAIL because `runSmartReport` is not implemented.

- [ ] **Step 3: Implement read-only query and formulas**

Use one direct query, not list APIs:

```sql
SELECT d.id,d.kind,d.doc_date,d.doc_no,d.external_no,d.batch_id,
       l.item_id,l.warehouse_id,l.bucket,l.pieces,
       i.name AS item_name,i.base_unit
FROM documents d
JOIN doc_lines l ON l.document_id=d.id
JOIN items i ON i.id=l.item_id
WHERE d.kind IN ('prod_issue','prod_receipt')
  AND d.batch_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM stock_moves m
    WHERE m.doc_id=d.id AND m.doc_type=d.kind AND m.is_customer=1
  )
```

Apply date and warehouse filters with bound parameters. Map `(item_id,kind)` to profile roles. Calculate exactly:

```js
const mappingComplete = requiredRolesMapped && unmappedProductionLines === 0;
const unitsCompatible = allMappedUnitsFitAmpouleBoxOrSameUnit();
const accounted = mappingComplete && unitsCompatible ? good + defectPre + defectPost + rawReturn : null;
const difference = accounted == null ? null : issued - accounted;
const status = !mappingComplete ? 'incomplete'
  : !unitsCompatible ? 'incompatible'
  : !closed ? (difference > 0 ? 'wip' : difference < 0 ? 'overage' : 'matched')
  : difference > tolerance ? 'shortage'
  : difference < -tolerance ? 'overage' : 'matched';
```

Unit compatibility uses normalized Arabic units and only the `أمبول`/`علبة` 1:1 pair. Incompatible units or incomplete mapping make `accounted/difference=null`. Cost uses valid price at `dateTo`; if absent and fallback is false, cost/margin are null. Add `mapping_json` to `smart_periods` and `item_id` to `smart_targets` with idempotent ALTER TABLE migration for databases created by Task 1. Saving/running a period stores the active mapping snapshot in `smart_periods`; this is configuration state, not stock. Condition-specific defects are automatic only when exactly one raw condition has issued quantity; when both exist, they require a complete manual `defectAllocation` whose pre/post sums equal recorded defects, otherwise condition rates are null and attribution is `unavailable`.

- [ ] **Step 4: Add ownership/unit/price tests**

Assert: a document with `batch_id` is excluded; a customer-flagged move excludes its document; `كيس` versus `أمبول` returns `incompatible` with null difference; missing required role or an unmapped production line returns `incomplete` with null difference; missing price leaves `rawCost` and `margin` null; current-price fallback marks `estimated:true`; both raw conditions without allocation yield null condition defect rates; valid manual allocation yields separate new/reworked rates.

- [ ] **Step 5: Implement historical baseline and manual target**

Read prior rows from `smart_periods` where `is_closed=1`, `date_to < current dateFrom`, and `mapping_json` exists. Recompute each prior period with its stored mapping snapshot. For each condition (`new`,`reworked`), require at least five complete periods and 1000 issued units; otherwise `baseline=null`. Compute median and P75 defect rates. Read the valid `smart_targets` row at `dateTo`, preferring an item-specific target over a profile-wide target. Null target means compare to baseline only or `no_data`. Status is `normal` when actual ≤ target, `above_target` when actual ≤ P75, and `high` when actual > P75; with no baseline, compare to target only and say so.

- [ ] **Step 6: Run production tests**

Expected: all production assertions PASS.

---

### Task 3: Customer, product, basket, and ready-made analytics

**Files:**
- Modify: `src/main/smart-reports.js`
- Test: `tools/v18-smart-reports-check.js`

**Interfaces:**
- `runSmartReport({page:'customers'|'ranking'|'ready',dateFrom?,dateTo?,warehouseIds?,partyIds?,itemIds?,category?})`.
- Customer rows: `{partyId,partyName,invoices,distinctItems,netValue,missingValueDocs,share,lastPurchase,basket}`.
- Ranking result: `{productsByUnit,topCustomers,bottomCustomers,inactiveCustomers}`.
- Ready rows: `{itemId,itemName,unit,netQty,cost,salePrice,estimatedRevenue,estimatedCost,estimatedProfit}`.

- [ ] **Step 1: Add failing sales fixture**

```js
d.saveDocument({kind:'sale',doc_date:'2026-11-10',party_id:c1.id,warehouse_id:wh.id,
  invoice_value:'412,500',lines:[{item_id:good.id,warehouse_id:wh.id,pieces:1000},{item_id:ready.id,warehouse_id:wh.id,pieces:500}]});
d.saveDocument({kind:'sale_return',doc_date:'2026-11-12',party_id:c1.id,warehouse_id:wh.id,
  invoice_value:'12,500',lines:[{item_id:good.id,warehouse_id:wh.id,pieces:100}]});
const customers = smart.runSmartReport({page:'customers',dateFrom:'2026-11-01',dateTo:'2026-11-30'});
assert.strictEqual(customers.rows[0].netValue,400000);
assert.strictEqual(customers.rows[0].distinctItems,2);
assert.strictEqual(customers.rows[0].basket.find(x=>x.itemId===good.id).netQty,900);
```

- [ ] **Step 2: Run and verify failure**

Expected: FAIL because sales analytics are not implemented.

- [ ] **Step 3: Implement sales query and netting**

```sql
SELECT d.id,d.kind,d.doc_date,d.doc_no,d.external_no,d.party_id,d.invoice_value,d.blowing_fee,d.batch_id,
       l.item_id,l.warehouse_id,l.pieces,i.name AS item_name,i.base_unit,i.category
FROM documents d
JOIN doc_lines l ON l.document_id=d.id
JOIN items i ON i.id=l.item_id
WHERE d.kind IN ('sale','sale_return')
  AND d.party_id IS NOT NULL
  AND d.batch_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM stock_moves m
    WHERE m.doc_id=d.id AND m.doc_type=d.kind AND m.is_customer=1
  )
```

Parse each document value once with a tolerant parser. `sale` adds value/quantity; `sale_return` subtracts. A missing value increments `missingValueDocs` and makes customer revenue/share incomplete. A non-batch document with `blowing_fee` still contributes product quantities; its invoice value is flagged as possibly mixed and is not silently treated as pure product revenue unless the fee is zero/empty. Product quantities are grouped by `item_id + base_unit`; never sum different units. Ready-made IDs come from active `ready_made` mappings.

- [ ] **Step 4: Implement ranking and inactive split**

Products with gross sale quantity >0 enter top/bottom lists per unit. Customers with at least one sale enter top/bottom by net value; customers with missing values enter `incompleteCustomers`, not a false zero rank. Parties with no sale in the period enter `inactiveCustomers` with their all-time last sale date.

- [ ] **Step 5: Add ready-made and tolling tests**

Assert ready-made item appears in ranking/customers/ready page but not production; a batch-linked sale is absent; a blowing-fee sale is absent; a multi-item customer has `distinctItems:2` and two basket rows.

- [ ] **Step 6: Run tests**

Expected: all sales/ranking assertions PASS.

---

### Task 4: Explainable 30/90/365-day plans

**Files:**
- Modify: `src/main/smart-reports.js`
- Test: `tools/v18-smart-reports-check.js`

**Interfaces:**
- `runSmartReport({page:'plans',dateTo?,horizonDays:30|90|365,warehouseIds?})`.
- Returns `{page:'plans',dataSufficient,historyDays,wape,forecastRows,scenarios,actions,quality}`.

- [ ] **Step 1: Add failing plan tests**

```js
for (let i=0;i<120;i++) {
  const day = new Date(Date.UTC(2026,7,1+i));
  const date = day.toISOString().slice(0,10);
  d.saveDocument({kind:'sale',doc_date:date,party_id:c1.id,warehouse_id:wh.id,
    invoice_value:'1,000',lines:[{item_id:good.id,warehouse_id:wh.id,pieces:10}]});
}
const p30 = smart.runSmartReport({page:'plans',dateTo:'2026-11-30',horizonDays:30});
assert.strictEqual(p30.dataSufficient,true);
assert(p30.forecastRows.length > 0);
assert.strictEqual(p30.scenarios.length,3);
assert.strictEqual(typeof p30.wape,'number');
const p365 = smart.runSmartReport({page:'plans',dateTo:'2026-11-30',horizonDays:365});
assert.strictEqual(p365.dataSufficient,false);
assert(p365.quality.some(q=>q.text.includes('365')));
```

- [ ] **Step 2: Run and verify failure**

Expected: FAIL because plans are not implemented.

- [ ] **Step 3: Implement simple forecast and backtest**

Aggregate daily net quantity per item/unit from all factory-owned sales. For horizon `H`, use the mean of the last `H` days when at least `H` days of history exist. Forecast = mean × H. If history < H, `dataSufficient:false` and no numeric forecast. Backtest three non-overlapping H-day windows only when history ≥ 4H; otherwise `wape=null` and confidence is `unmeasured`. When sufficient, compute:

```js
const wape = sumAbsErrors / sumActual;
const confidence = wape <= 0.20 ? 'high' : wape <= 0.35 ? 'medium' : 'low';
```

Scenarios: conservative `forecast*0.9`, base `forecast`, optimistic `forecast*1.1`; `expectedRange` is conservative..optimistic. Actions are deterministic and explainable: reactivate customers with no sale in 30/90 days, protect availability of top forecast items, review slow items, reduce customer concentration. No automatic orders or guaranteed success percentage.

- [ ] **Step 4: Run tests**

Expected: plan assertions PASS.

---

### Task 5: Renderer workspace shell and inputs

**Files:**
- Create: `src/renderer/js/smartreports.js`
- Create: `src/renderer/css/smartreports.css`
- Modify: `src/renderer/app.html:578-657`, `src/renderer/app.html:936-950`
- Modify: `src/renderer/js/app.js:74-84`
- Test: `tools/v19-smart-reports-ui-check.js`

**Interfaces:**
- `window.SamSmartReports = {load,show,back,run,print,pdf,excel,sheetNode,state}`.
- DOM IDs: `btnSmartReports`, `btnBackDocReports`, `docReportsMain`, `smartReports`, `srTabs`, `srInputs`, `srOutput`, `srProfileManager`.

- [ ] **Step 1: Write failing UI smoke test**

```js
await js(`document.querySelector('.nav-item[data-view="reports"]').click()`);
await js(`SamSmartReports.show()`);
const tabs = await js(`[...document.querySelectorAll('#srTabs [data-sr-tab]')].map(x=>x.textContent.trim())`);
assert(tabs.includes('مطابقة الإنتاج والتكاليف'));
assert(tabs.includes('الأكثر والأقل مبيعاً'));
const refs = await js(`SamDB.call('smartReferences')`);
assert(refs.items.length > 0);
assert(await js(`document.getElementById('srInputs').textContent.includes('خام جديد')`));
```

- [ ] **Step 2: Run and verify failure**

Expected: FAIL because `SamSmartReports` is not defined.

- [ ] **Step 3: Implement shell**

Add a button in the Reports view head, wrap existing report content in `#docReportsMain`, and append:

```html
<section id="smartReports" style="display:none">
  <div class="sr-head">...</div>
  <div class="sr-tabs" id="srTabs">...</div>
  <div class="sr-layout">
    <aside id="srInputs">...</aside>
    <main id="srOutput">...</main>
  </div>
</section>
```

Load references through `smartReferences` so reports-only users never get empty dropdowns. Use the existing `combo` helper for multi-select item/party/warehouse filters and always include «الكل». Inputs include profile, period, closed/WIP, roles, prices, optional item-specific manual defect targets for new/reworked, four optional manual defect-allocation fields when both conditions are issued, currency, and quality toggles.

- [ ] **Step 4: Implement profile/price manager**

Use `SamUI.modal` with fields for profile name, size, tolerance, and one multi-select per role. Save through `smartProfileSave`; prices through `smartPriceSave`. Show Arabic validation errors. No stock APIs are called.

- [ ] **Step 5: Run UI smoke test**

Expected: shell, tabs, references, and input labels PASS.

---

### Task 6: Render five result pages and SVG charts

**Files:**
- Modify: `src/renderer/js/smartreports.js`
- Modify: `src/renderer/css/smartreports.css`
- Test: `tools/v19-smart-reports-ui-check.js`

**Interfaces:**
- `renderResult(result)` switches on `result.page`.
- `svgStack`, `svgBars`, `svgLine`, `svgDonut` return printable SVG strings.
- `sheetOpts()` and `excelSpec()` consume `state.result`.

- [ ] **Step 1: Add failing render assertions**

```js
await js(`SamSmartReports.state.result=null; SamSmartReports.run()`);
assert(await js(`document.getElementById('srOutput').textContent.includes('الخام المصروف')`));
assert(await js(`document.querySelectorAll('#srOutput svg').length >= 2`));
await js(`SamSmartReports.state.tab='ranking'; SamSmartReports.run()`);
assert(await js(`document.getElementById('srOutput').textContent.includes('العملاء الأقل شراءً')`));
```

- [ ] **Step 2: Run and verify failure**

Expected: FAIL because result rendering is absent.

- [ ] **Step 3: Implement page renderers**

Production: KPI cards, stacked reconciliation, new-vs-reworked defect bars, per-profile/condition table, cost/margin cards, quality badges. Customers: KPI cards, customer table, basket drilldown. Ranking: four top/bottom tables plus stacked customer baskets and inactive list. Ready: ready-made sales/cost/profit table. Plans: horizon cards, WAPE, three scenarios, forecast table, action list.

- [ ] **Step 4: Implement charts without dependencies**

Use inline SVG with `viewBox`, Arabic labels, `role="img"`, and printable colors. Stacked bars use percentages; line charts use date buckets; no canvas screenshot dependency. Theme A tokens and 3D icon CSS are applied to KPI cards and tabs.

- [ ] **Step 5: Run render tests**

Expected: all page and chart assertions PASS.

---

### Task 7: Print, PDF, and Excel parity

Execution is split into **Task 7A** (`xlsx.js`, atomic PDF in `ipc.js`, core tests) and **Task 7B** (`smartreports.js` adapters/integration) so the backend core can be built in parallel with disjoint UI/backend work.

**Files:**
- Modify: `src/renderer/js/smartreports.js`
- Modify: `src/main/xlsx.js`
- Modify: `src/main/ipc.js` (atomic PDF save only)
- Test: `tools/v20-smart-reports-export-check.js`

**Interfaces:**
- `sheetOpts()` → existing `SamUI.sheet` options.
- `excelSpec()` → existing `sam.app.saveXlsx` spec, optionally `{sheets:[...]}`.
- `writeWorkbook(spec)` supports `spec.sheets` while preserving existing single-sheet behavior.

- [ ] **Step 1: Write failing export parity test**

```js
const node = await js(`SamSmartReports.sheetNode()`);
const pdf = await win.webContents.printToPDF({printBackground:true,preferCSSPageSize:true});
const words = pdfWords(pdf);
assert(words.some(w=>w.text.includes('21,600')));
assert(words.some(w=>w.text.includes('4,500')));
const xlsxPath = path.join(OUT,'smart.xlsx');
await require('../src/main/xlsx').writeWorkbook({...await js(`SamSmartReports.excelSpec()`),filePath:xlsxPath});
const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(xlsxPath);
assert(wb.worksheets.length >= 3);
```

- [ ] **Step 2: Run and verify failure**

Expected: FAIL because smart export functions/multi-sheet support are absent.

- [ ] **Step 3: Implement print/PDF**

Build `bodyHtml` from the same immutable `state.exportSheets`, using each sheet's `printColumnKeys`; Excel keeps full columns. Use `kind:'report'`, `signatures:[]`, A4 default, 5mm existing print rules. Serialize smart print/PDF/Excel actions. `print()` calls `SamUI.printPreview(sheetOpts())`; `pdf()` calls `SamUI.exportPdf(SamUI.sheet(sheetOpts()),...)`. Change `win:savePdf` to write a unique temporary file and rename only after `printToPDF` succeeds, leaving an existing target intact on failure.

- [ ] **Step 4: Implement Excel sheets**

Extend `writeWorkbook`:

```js
async function writeWorkbook(spec) {
  const ExcelJS = loadExcelJS();
  const wb = new ExcelJS.Workbook();
  const parts = Array.isArray(spec.sheets) && spec.sheets.length ? spec.sheets : [spec];
  let rowCount = 0, columnCount = 0;
  for (const part of parts) {
    const info = await writeSheet(wb, part); // adds one worksheet, never writes the file
    rowCount += info.rows;
    columnCount = Math.max(columnCount, info.columns);
  }
  const tmp = `${target}.part.tmp`;
  await wb.xlsx.writeFile(tmp);
  fs.renameSync(tmp, target);
  return { path: target, rows: rowCount, columns: columnCount };
}
```

Extract the current single-sheet body into `async function writeSheet(wb, spec)` and keep the temporary-file/rename logic only in `writeWorkbook`. Smart export sends sheets: `الملخص`, `التفاصيل`, `جودة البيانات`, and `الرسوم` when data exists. Excel always receives full columns/rows; `printColumnKeys` is only a print/PDF subset. Allocate case-insensitive unique sheet names after sanitation/truncation, validate non-empty `sheets`, use a unique temporary filename per invocation, and serialize smart export actions so the shared print host and target file cannot race.

- [ ] **Step 5: Run export tests**

Expected: PDF contains key numbers; Excel has ≥3 sheets and identical totals.

---

### Task 8: Data-safety and full UI regression

**Files:**
- Modify: `tools/v18-smart-reports-check.js`
- Modify: `tools/v19-smart-reports-ui-check.js`
- Test: all new checks plus existing report/print checks

- [ ] **Step 1: Add no-stock-write assertions**

Snapshot counts and sums before/after all smart report pages:

```js
const Database = require('better-sqlite3');
const probe = new Database(d.dbFile(), { readonly: true });
const snapshot = () => ({
  documents: probe.prepare('SELECT COUNT(*) n FROM documents').get().n,
  lines: probe.prepare('SELECT COUNT(*) n FROM doc_lines').get().n,
  moves: probe.prepare('SELECT COUNT(*) n FROM stock_moves').get().n,
  pieces: probe.prepare('SELECT COALESCE(SUM(piece_delta),0) n FROM stock_moves').get().n
});
```

Assert deep equality after production/customers/ranking/ready/plans runs.

- [ ] **Step 2: Add migration integrity test on a temporary copy**

Run `db.init(copyDir)`, then assert `PRAGMA integrity_check='ok'`, empty `foreign_key_check`, unchanged document/line/move counts, and unchanged per-item stock sums.

- [ ] **Step 3: Add UI control tests**

Assert every visible filter changes results or shows a real empty state; «الكل» clears selections; closed/WIP changes status; missing price shows «—»; ready-made tab excludes production numbers; no console errors.

- [ ] **Step 4: Run new and existing checks**

```bash
env -u ELECTRON_RUN_AS_NODE npx electron tools/v18-smart-reports-check.js
env -u ELECTRON_RUN_AS_NODE npx electron tools/v19-smart-reports-ui-check.js
env -u ELECTRON_RUN_AS_NODE npx electron tools/v20-smart-reports-export-check.js
env -u ELECTRON_RUN_AS_NODE npx electron tools/v15-report-footer-check.js
env -u ELECTRON_RUN_AS_NODE npx electron tools/v17-all-print-check.js
```

Expected: all new checks PASS; existing checks remain at their known baseline.

---

### Task 9: Version, release notes, build, publish, and reopen

**Files:**
- Modify: `package.json`, `package-lock.json`
- Modify: `tools/set-release-meta.js`
- Modify: `.gitignore` to add `.superpowers/`

- [ ] **Step 1: Bump version and release notes**

Set version `0.10.0` in both package files. Arabic notes must state: new smart reports, read-only inventory, production reconciliation, new/reworked/defects, ready-made separation, customer/product rankings, 30/90/365 plans, print/PDF/Excel, no stock or existing-data changes.

- [ ] **Step 2: Run final verification**

```bash
node --check src/main/smart-reports.js
node --check src/renderer/js/smartreports.js
env -u ELECTRON_RUN_AS_NODE npx electron tools/v18-smart-reports-check.js
env -u ELECTRON_RUN_AS_NODE npx electron tools/v19-smart-reports-ui-check.js
env -u ELECTRON_RUN_AS_NODE npx electron tools/v20-smart-reports-export-check.js
npm run dist
```

- [ ] **Step 3: Commit and publish**

Create a new commit with the complete feature, tag `v0.10.0`, push `master` and tag, monitor GitHub Actions, verify one release and four assets, download installer and verify SHA-512/SHA-256.

- [ ] **Step 4: Install, verify, and reopen**

Close the old app, install verified v0.10.0, confirm installed version, confirm customer DB metadata only, reopen the app, and confirm it stays running.

---

## Self-Review Coverage

- Spec §§5-6 → Task 1.
- Spec §7 → Task 2.
- Spec §§8-10 → Task 3.
- Spec §11 → Task 4.
- Spec §12 → Tasks 5-6.
- Spec §13 → Task 7.
- Spec §§14-15 → Tasks 1, 2, 8.
- Spec §16 → task order 1→9.
- Spec §§17-19 → Tasks 8-9.

No placeholder requirements remain. Interfaces and result page names are consistent across tasks.
