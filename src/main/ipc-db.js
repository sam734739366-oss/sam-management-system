'use strict';

/**
 * src/main/ipc-db.js — whitelisted database bridge.
 * One IPC channel, an explicit allow-list of operations, a permission check
 * for every write/delete, and a uniform { ok, data | error } envelope.
 */

const d = require('./db');
const session = require('./session');

const API = {
  summary: () => d.summary(),

  listWarehouses: () => d.listWarehouses(),
  getWarehouse: (id) => d.getWarehouse(id),
  getMainWarehouse: () => d.getMainWarehouse(),
  addWarehouse: (w) => d.addWarehouse(w),
  updateWarehouse: (id, w) => d.updateWarehouse(id, w),
  warehouseImpact: (id) => d.warehouseImpact(id),
  deleteWarehouse: (id) => d.deleteWarehouse(id),

  listItems: (search) => d.listItems(search),
  getItem: (id) => d.getItem(id),
  itemStock: (id) => d.itemStock(id),
  openingBalances: (id) => d.openingBalances(id),
  addItem: (item, balances) => d.addItem(item, balances),
  updateItem: (id, item, balances) => d.updateItem(id, item, balances),
  deleteItemImpact: (id) => d.deleteItemImpact(id),
  deleteItem: (id) => d.deleteItem(id),

  PARTY_TYPES: () => d.PARTY_TYPES,
  listParties: (search, type) => d.listParties(search, type),
  getParty: (id) => d.getParty(id),
  addParty: (p) => d.addParty(p),
  updateParty: (id, p) => d.updateParty(id, p),
  partyImpact: (id) => d.partyImpact(id),
  deleteParty: (id) => d.deleteParty(id),

  listRecentMoves: (limit, opts) => d.listRecentMoves(limit, opts),
  getMove: (id) => d.moveDetail(id),
  deleteMove: (id) => d.deleteMove(id),

  DOC_KINDS: () => d.DOC_KINDS,
  nextDocNo: (kind, docDate) => d.nextDocNo(kind, docDate),
  availablePieces: (itemId, bucket, ignoreDocId) => d.availablePieces(itemId, bucket, ignoreDocId),
  availableInLocation: (itemId, whId, bucket, ignoreDocId) => d.availableInLocation(itemId, whId, bucket, ignoreDocId),
  availableByLocation: (itemId, bucket, ignoreDocId) => d.availableByLocation(itemId, bucket, ignoreDocId),
  saveDocument: (payload) => d.saveDocument(payload),
  getDocument: (id) => d.getDocument(id),
  listDocuments: (filter) => d.listDocuments(filter || {}),
  listProdReceipts: (limit, opts) => d.listProdReceipts(limit, opts),
  listProdIssues: (limit, opts) => d.listProdIssues(limit, opts),
  documentKindCounts: (filter) => d.documentKindCounts(filter || {}),
  documentImpact: (id) => d.documentImpact(id),
  deleteDocument: (id) => d.deleteDocument(id),

  getDistinctValues: (field) => d.distinctValues(field),
  prodRouting: () => d.prodRouting(),
  setProdRouting: (part) => d.setProdRouting(part),
  listIssues: (limit, opts) => d.listIssues(limit, opts),
  listOpenIssues: () => d.listOpenIssues(),
  saveIssue: (payload) => d.saveIssue(payload),
  issueImpact: (id) => d.issueImpact(id),
  deleteIssue: (id) => d.deleteIssue(id),
  listReceipts: (limit, opts) => d.listReceipts(limit, opts),
  getReceipt: (id) => d.getReceipt(id),
  saveReceipt: (payload) => d.saveReceipt(payload),
  receiptImpact: (id) => d.receiptImpact(id),
  deleteReceipt: (id) => d.deleteReceipt(id),
  productionGap: (filters) => d.productionGapReport(filters || {}),

  listTolling: (limit, opts) => d.listTolling(limit, opts),
  getTolling: (id) => d.getTolling(id),
  getTollingBatch: (id) => d.getTollingBatch(id),
  tollingProgress: (id) => d.tollingProgress(id),
  saveTolling: (payload) => d.saveTolling(payload),
  tollingImpact: (id) => d.tollingImpact(id),
  deleteTolling: (id) => d.deleteTolling(id),
  listScrap: (filters) => d.listScrap(filters || {}),
  deleteScrap: (id) => d.deleteScrap(id),

  listArchive: (limit, opts) => d.listArchive(limit, opts),
  getArchive: (id) => d.getArchive(id),
  saveArchive: (payload) => d.saveArchive(payload),
  deleteArchive: (id) => d.deleteArchive(id),

  /* the program's own settings (the company name, the logo, the options) */
  getSetting: (key) => d.getSetting(key, ''),
  setSetting: (key, value) => d.setSetting(key, value),
  printTemplatesList: () => d.printTemplatesList(),
  printTemplateSave: (payload) => d.printTemplateSave(payload),
  readyTemplatesList: () => d.readyTemplatesList(),
  readyTemplateSave: (payload) => d.readyTemplateSave(payload),
  readyTemplateDelete: (id) => d.readyTemplateDelete(id),
  readyTemplateDuplicate: (id) => d.readyTemplateDuplicate(id),
  fiscalYearsList: () => d.fiscalYearsList(),
  fiscalYearForReports: () => d.fiscalYearForReports(),
  fiscalYearSave: (payload) => d.fiscalYearSave(payload),
  fiscalYearActivate: (id) => d.fiscalYearActivate(id),
  fiscalYearOpeningBalances: (id) => d.fiscalYearOpeningBalances(id),
  fiscalOpeningAt: (startDate) => d.fiscalOpeningAt(startDate),
  fiscalYearRollover: (payload) => d.fiscalYearRollover(payload),
  fiscalRolloverInfo: (id) => d.fiscalRolloverInfo(id),
  fiscalStocktakeData: (id) => d.fiscalStocktakeData(id),
  fiscalStocktakeSave: (payload) => d.fiscalStocktakeSave(payload),
  fiscalStocktakeClear: (payload) => d.fiscalStocktakeClear(payload),
  fiscalYearBalancesExport: (id) => d.fiscalYearBalancesExport(id),
  fiscalViewYear: () => d.fiscalViewYear(),
  setFiscalViewYear: (id) => d.setFiscalViewYear(id),
  fiscalYearDeleteImpact: (id) => d.fiscalYearDeleteImpact(id),
  fiscalYearEditImpact: (id, startDate, endDate) => d.fiscalYearEditImpact(id, startDate, endDate),
  fiscalYearDelete: (id) => d.fiscalYearDelete(id),
  allSettings: () => {
    const rows = d.listSettings ? d.listSettings() : [];
    return rows;
  },

  reportQuery: (filters) => d.reportQuery(filters || {}),
  reportFacets: () => d.reportFacets(),
  dailyReport: (filters) => d.dailyReport(filters || {}),

  /* V9 — the document reports that replace the old catalogue.
     «حركة المخازن» reads the ledger instead of the documents, and returns
     the same shape, so one dispatch point serves the whole screen. */
  docReport: (filters) => {
    const kind = filters && filters.kind;
    let res;
    if (kind === 'total_stock') res = d.totalStockReport(filters);
    else if (kind === 'customer_raw') res = d.customerRawReport(filters);
    else if (kind === 'warehouse_flow') res = d.stockFlowReport(filters);
    else if (kind === 'category') res = d.categoryReport(filters);
    else if (kind === 'stock_totals') res = d.stockTotalsReport(filters);
    else if (kind === 'customer_statement') res = d.partyStatementReport(filters, 'customer');
    else if (kind === 'supplier_statement') res = d.partyStatementReport(filters, 'supplier');
    else if (kind === 'item_report') res = d.itemReport(filters);
    else res = d.docReport(filters || {});
    /* V35 — every report carries the same وارد/صادر/متبقي box, computed
       from the ledger with the report's own scope. One failure never
       breaks the report itself. */
    try { res.stockTotals = d.reportStockTotals(kind, filters || {}); }
    catch (e) { res.stockTotals = null; }
    return res;
  },
  stockTotals: (filters) => d.stockTotals(filters || {}),
  customerRawArchive: (filters) => d.customerRawArchive(filters || {}),
  DOC_REPORT_KINDS: () => d.DOC_REPORT_KINDS,

  /* V4 — the ready-made report catalogue and the dispatcher behind it */
  REPORTS: () => d.REPORTS,
  runReport: (filters) => d.runReport(filters || {}),

  smartReferences: () => d.smartReferences(),
  smartProfilesList: () => d.smartProfilesList(),
  smartProfileSave: (p) => d.smartProfileSave(p),
  smartPricesList: (id) => d.smartPricesList(id),
  smartPriceSave: (p) => d.smartPriceSave(p),
  smartTargetsList: (id) => d.smartTargetsList(id),
  smartTargetSave: (p) => d.smartTargetSave(p),
  smartReportRun: (f) => d.smartReportRun(f)
};

/** [screen, action] required per operation; a function gets the call arguments */
const PERMS = {
  listWarehouses: ['warehouses', 'view'],
  getWarehouse: ['warehouses', 'view'],
  warehouseImpact: ['warehouses', 'view'],
  addWarehouse: ['warehouses', 'add'],
  updateWarehouse: ['warehouses', 'edit'],
  deleteWarehouse: ['warehouses', 'delete'],

  listItems: ['items', 'view'],
  getItem: ['items', 'view'],
  itemStock: ['items', 'view'],
  openingBalances: ['items', 'view'],
  addItem: ['items', 'add'],
  updateItem: ['items', 'edit'],
  deleteItemImpact: ['items', 'delete'],
  deleteItem: ['items', 'delete'],

  listParties: ['parties', 'view'],
  getParty: ['parties', 'view'],
  addParty: ['parties', 'add'],
  updateParty: ['parties', 'edit'],
  partyImpact: ['parties', 'delete'],
  deleteParty: ['parties', 'delete'],

  listRecentMoves: null,
  getMove: ['transactions', 'view'],
  deleteMove: ['transactions', 'delete'],

  getDocument: ['transactions', 'view'],
  listDocuments: ['transactions', 'view'],
  listProdReceipts: ['production', 'view'],
  listProdIssues: ['production', 'view'],
  documentKindCounts: ['transactions', 'view'],
  productionGap: ['production', 'view'],
  documentImpact: ['transactions', 'delete'],
  saveDocument: (a) => ['transactions', a[0] && a[0].id ? 'edit' : 'add'],
  deleteDocument: ['transactions', 'delete'],

  prodRouting: ['production', 'view'],
  listIssues: ['production', 'view'],
  listOpenIssues: ['production', 'view'],
  getReceipt: ['production', 'view'],
  listReceipts: ['production', 'view'],
  issueImpact: ['production', 'delete'],
  receiptImpact: ['production', 'delete'],
  productionGap: ['production', 'view'],
  setProdRouting: ['production', 'edit'],
  saveIssue: (a) => ['production', a[0] && a[0].id ? 'edit' : 'add'],
  saveReceipt: (a) => ['production', a[0] && a[0].id ? 'edit' : 'add'],
  deleteIssue: ['production', 'delete'],
  deleteReceipt: ['production', 'delete'],

  listTolling: ['production', 'view'],
  getTolling: ['production', 'view'],
  getTollingBatch: ['production', 'view'],
  tollingProgress: ['production', 'view'],
  tollingImpact: ['production', 'delete'],
  saveTolling: (a) => ['production', a[0] && a[0].id ? 'edit' : 'add'],
  deleteTolling: ['production', 'delete'],
  listScrap: ['production', 'view'],
  deleteScrap: ['production', 'delete'],

  listArchive: ['production', 'view'],
  getArchive: ['production', 'view'],
  saveArchive: (a) => ['production', a[0] && a[0].id ? 'edit' : 'add'],
  deleteArchive: ['production', 'delete'],

  getSetting: ['settings', 'view'],
  setSetting: ['settings', 'edit'],
  printTemplatesList: ['reports', 'view'],
  printTemplateSave: (a) => ['reports', a[0] && a[0].id ? 'edit' : 'add'],
  readyTemplatesList: ['reports', 'view'],
  readyTemplateSave: (a) => ['reports', a[0] && a[0].id ? 'edit' : 'add'],
  readyTemplateDelete: ['reports', 'edit'],
  readyTemplateDuplicate: ['reports', 'add'],
  /* fiscal screen is its own permission (admin grants it). Year list/view
     selection stay available to report viewers because the title-bar year
     selector is used across reports. */
  fiscalYearsList: ['reports', 'view'],
  fiscalYearForReports: ['reports', 'view'],
  fiscalViewYear: ['reports', 'view'],
  setFiscalViewYear: ['reports', 'view'],
  fiscalYearSave: ['fiscal', 'manage'],
  fiscalStocktakeData: ['fiscal', 'view'],
  fiscalStocktakeSave: ['fiscal', 'manage'],
  fiscalStocktakeClear: ['fiscal', 'manage'],
  fiscalYearBalancesExport: ['fiscal', 'view'],
  fiscalYearActivate: ['fiscal', 'manage'],
  fiscalYearOpeningBalances: ['fiscal', 'view'],
  fiscalOpeningAt: ['reports', 'view'],
  fiscalYearRollover: ['fiscal', 'manage'],
  fiscalRolloverInfo: ['fiscal', 'view'],
  fiscalYearDeleteImpact: ['fiscal', 'view'],
  fiscalYearEditImpact: ['fiscal', 'view'],
  fiscalYearDelete: ['fiscal', 'manage'],
  allSettings: ['settings', 'view'],
  reportQuery: ['reports', 'view'],
  reportFacets: ['reports', 'view'],
  dailyReport: ['reports', 'view'],
  docReport: ['reports', 'view'],
  stockTotals: ['reports', 'view'],
  customerRawArchive: ['transactions', 'view'],
  DOC_REPORT_KINDS: ['reports', 'view'],
  REPORTS: ['reports', 'view'],
  runReport: ['reports', 'view'],
  smartReferences: ['reports', 'view'],
  smartProfilesList: ['reports', 'view'],
  smartProfileSave: ['settings', 'manage'],
  smartPricesList: ['reports', 'view'],
  smartPriceSave: ['settings', 'manage'],
  smartTargetsList: ['reports', 'view'],
  smartTargetSave: ['settings', 'manage'],
  smartReportRun: ['reports', 'view']
};

module.exports = function registerDbIpc() {
  /* async API ops (rollover, year delete) must be awaited, else the
     reply carries a Promise and the renderer can never receive it */
  require('electron').ipcMain.handle('db:invoke', async (_event, name, ...args) => {
    const fn = API[name];
    if (typeof fn !== 'function') {
      return { ok: false, error: `عملية غير معروفة: ${name}` };
    }
    try {
      const rule = PERMS[name];
      const need = typeof rule === 'function' ? rule(args) : rule;
      if (need && !session.can(need[0], need[1])) {
        return {
          ok: false,
          denied: true,
          error: `لا تملك صلاحية «${session.PERM_LABELS[need[1]] || need[1]}» في «${session.SCREEN_LABELS[need[0]] || need[0]}»`
        };
      }
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
  return API;
};
