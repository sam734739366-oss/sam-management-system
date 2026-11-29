'use strict';

/**
 * Task 7A — focused, real-file checks for the Excel/PDF export core.
 * Uses temporary files only; it never opens the customer database.
 *
 * Run: node tools/v20-smart-reports-export-check.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');

const ROOT = path.resolve(__dirname, '..');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-v20-export-'));
const ARABIC = /[؀-ۿ]/;
const { writeWorkbook, safeSheetName, planSheetLayout } = require(path.join(ROOT, 'src', 'main', 'xlsx.js'));

let pass = 0;
let fail = 0;

async function test(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    fail += 1;
    console.log(`FAIL  ${name}`);
    console.log(error && error.stack ? error.stack : String(error));
  }
}

async function readWorkbook(file) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  return workbook;
}

async function withPdfHandler({ dialogResult, printToPDF }, run) {
  const ipcPath = require.resolve(path.join(ROOT, 'src', 'main', 'ipc.js'));
  const cachedModule = require.cache[ipcPath];
  const handlers = new Map();
  const win = { webContents: { printToPDF } };
  const electron = {
    app: {},
    BrowserWindow: { fromWebContents: () => win },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    shell: {},
    dialog: { showSaveDialog: async () => dialogResult }
  };
  const originalLoad = Module._load;
  Module._load = function loadElectronDouble(request, parent, isMain) {
    if (request === 'electron') return electron;
    return originalLoad.call(this, request, parent, isMain);
  };
  delete require.cache[ipcPath];
  try {
    require(ipcPath)(() => win);
    const handler = handlers.get('win:savePdf');
    assert.equal(typeof handler, 'function');
    await run(handler, { sender: {} });
  } finally {
    Module._load = originalLoad;
    delete require.cache[ipcPath];
    if (cachedModule) require.cache[ipcPath] = cachedModule;
  }
}

function siblingArtifacts(file) {
  const base = path.basename(file);
  return fs.readdirSync(path.dirname(file)).filter((name) => name.startsWith(base) && name !== base);
}

function sparseArray(length, lastValue) {
  const value = new Array(length);
  if (length && arguments.length > 1) value[length - 1] = lastValue;
  return value;
}

async function withoutWorkbookCreation(run) {
  const OriginalWorkbook = ExcelJS.Workbook;
  ExcelJS.Workbook = function unexpectedWorkbookCreation() {
    throw new Error('malformed sheets must fail before workbook creation');
  };
  try {
    await run();
  } finally {
    ExcelJS.Workbook = OriginalWorkbook;
  }
}

function valuesOf(row) {
  const values = [];
  for (let column = 1; column <= row.cellCount; column += 1) {
    const value = row.getCell(column).value;
    values.push(value && typeof value === 'object' && 'result' in value ? value.result : value);
  }
  return values;
}

function headerRow(worksheet, firstHeader) {
  let found = null;
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    if (!found && String(row.getCell(1).value || '').trim() === firstHeader) found = row;
  });
  assert.ok(found, `missing header ${firstHeader}`);
  return found;
}

function rowsBelow(worksheet, header) {
  const rows = [];
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    if (row.number > header.number && String(row.getCell(1).value || '') !== 'الإجمالي') rows.push(row);
  });
  return rows;
}

function totalsRow(worksheet) {
  let found = null;
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    if (String(row.getCell(1).value || '') === 'الإجمالي') found = row;
  });
  assert.ok(found, 'missing totals row');
  return found;
}

async function checkLegacyWorkbook() {
  const file = path.join(OUT, 'legacy.xlsx');
  const spec = {
    filePath: file,
    sheetName: "'التقرير: القديم'",
    title: 'تقرير قديم',
    subtitle: 'SAM Management System',
    meta: [['الفترة', 'نوفمبر ٢٠٢٦']],
    columns: [
      { header: 'الصنف', key: 'name' },
      { header: 'الكمية', key: 'quantity', num: true, fmt: '#,##0.00' },
      { header: 'ملاحظة', key: 'note' }
    ],
    rows: [
      { name: 'صنف أول', quantity: '١٢٣', note: 'نص' },
      { name: 'صنف ثاني', quantity: null, note: '' }
    ],
    totals: [{ key: 'quantity', value: 123, label: 'الإجمالي' }]
  };

  const info = await writeWorkbook(spec);
  assert.deepEqual(Object.keys(info).sort(), ['columns', 'path', 'rows', 'size']);
  assert.equal(info.path, file);
  assert.equal(info.size, fs.statSync(file).size);
  assert.equal(info.rows, 2);
  assert.equal(info.columns, 3);

  const workbook = await readWorkbook(file);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['التقرير القديم']);
  const worksheet = workbook.worksheets[0];
  assert.equal(worksheet.getCell(1, 1).value, 'تقرير قديم');
  const header = headerRow(worksheet, 'الصنف');
  assert.deepEqual(valuesOf(header).slice(0, 3), ['الصنف', 'الكمية', 'ملاحظة']);
  const body = rowsBelow(worksheet, header);
  assert.equal(body.length, 2);
  assert.equal(body[0].getCell(2).value, 123);
  assert.equal(typeof body[0].getCell(2).value, 'number');
  assert.equal(body[1].getCell(2).value, null);
  assert.equal(totalsRow(worksheet).getCell(2).value, 123);
  assert.equal(worksheet.views[0].rightToLeft, true);
}

async function checkLegacyEmptyWorkbook() {
  const file = path.join(OUT, 'legacy-empty.xlsx');
  const info = await writeWorkbook({
    filePath: file,
    sheetName: 'فارغ',
    columns: [{ header: 'كود', key: 'code' }],
    rows: []
  });
  assert.deepEqual(info, {
    path: file,
    size: fs.statSync(file).size,
    rows: 0,
    columns: 1
  });
  const workbook = await readWorkbook(file);
  const worksheet = workbook.worksheets[0];
  assert.equal(worksheet.getCell(2, 1).value, 'لا توجد بيانات');
}

async function checkTwoSheetWorkbook() {
  const file = path.join(OUT, 'two-sheets.xlsx');
  const info = await writeWorkbook({
    filePath: file,
    fileName: 'SAM-smart.xlsx',
    sheets: [
      {
        sheetName: 'ملخص:مبيعات',
        printColumnKeys: ['name', 'printed'],
        bodyHtml: '<p>print-only projection</p>',
        columns: [
          { header: 'الصنف', key: 'name' },
          { header: 'المعروض', key: 'printed', num: true },
          { header: 'المحذوف من الطباعة', key: 'omitted', num: true },
          { header: 'قيمة فارغة', key: 'nullable', num: true }
        ],
        rows: [
          { name: 'الإنتاج', printed: 21600, omitted: 10800, nullable: null },
          { name: 'التفاصيل', printed: 4500, omitted: 900, nullable: null }
        ],
        totals: [
          { key: 'printed', value: 26100 },
          { key: 'omitted', value: 11700 },
          { key: 'nullable', value: null }
        ]
      },
      {
        sheetName: 'ملخص مبيعات',
        columns: [
          { header: 'العميل', key: 'customer' },
          { header: 'الإجمالي', key: 'total', num: true },
          { header: 'ملاحظة', key: 'note' }
        ],
        rows: [{ customer: 'عميل الاختبار', total: 500, note: 'موجود' }],
        totals: [{ key: 'total', value: 500, label: 'الإجمالي' }]
      }
    ]
  });

  assert.equal(info.path, file);
  assert.equal(info.size, fs.statSync(file).size);
  assert.equal(info.rows, 3);
  assert.equal(info.columns, 4);
  assert.equal(info.sheetCount, 2);
  assert.deepEqual(info.sheets, [
    { name: 'ملخص مبيعات', rows: 2, columns: 4 },
    { name: 'ملخص مبيعات 2', rows: 1, columns: 3 }
  ]);

  const workbook = await readWorkbook(file);
  assert.equal(workbook.worksheets.length, 2);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['ملخص مبيعات', 'ملخص مبيعات 2']);

  const first = workbook.worksheets[0];
  const firstHeader = headerRow(first, 'الصنف');
  assert.deepEqual(valuesOf(firstHeader).slice(0, 4), ['الصنف', 'المعروض', 'المحذوف من الطباعة', 'قيمة فارغة']);
  const firstRows = rowsBelow(first, firstHeader);
  assert.deepEqual(firstRows.map(valuesOf), [
    ['الإنتاج', 21600, 10800, null],
    ['التفاصيل', 4500, 900, null]
  ]);
  assert.equal(typeof firstRows[0].getCell(3).value, 'number');
  assert.deepEqual(valuesOf(totalsRow(first)).slice(0, 4), ['الإجمالي', 26100, 11700, null]);

  const second = workbook.worksheets[1];
  const secondHeader = headerRow(second, 'العميل');
  assert.deepEqual(rowsBelow(second, secondHeader).map(valuesOf), [['عميل الاختبار', 500, 'موجود']]);
  assert.equal(totalsRow(second).getCell(2).value, 500);
}

async function checkUniqueSanitizedNames() {
  const file = path.join(OUT, 'unique-names.xlsx');
  const longName = 'A'.repeat(31);
  const names = [longName, longName.toLowerCase(), `${'A'.repeat(29)} 2`, `${'A'.repeat(29)} 3`, '///', null];
  const info = await writeWorkbook({
    filePath: file,
    sheets: names.map((sheetName, index) => ({
      sheetName,
      columns: [{ header: 'رقم', key: 'number', num: true }],
      rows: [{ number: index + 1 }]
    }))
  });

  assert.deepEqual(info.sheets.map((sheet) => sheet.name), [
    longName,
    `${'a'.repeat(29)} 2`,
    `${'A'.repeat(29)} 3`,
    `${'A'.repeat(29)} 4`,
    'التقرير',
    'التقرير 2'
  ]);
  assert.ok(info.sheets.every((sheet) => sheet.name.length <= 31));
  assert.equal(new Set(info.sheets.map((sheet) => sheet.name.toLowerCase())).size, names.length);
  const workbook = await readWorkbook(file);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), info.sheets.map((sheet) => sheet.name));
}

async function checkTruncatedSheetNameIsResanitized() {
  const name = `${'A'.repeat(30)}'B`;
  const expected = 'A'.repeat(30);
  assert.equal(safeSheetName(name), expected);

  const file = path.join(OUT, 'truncated-apostrophe.xlsx');
  const info = await writeWorkbook({
    filePath: file,
    sheets: [{ sheetName: name, columns: [{ header: 'قيمة', key: 'value' }], rows: [{ value: 1 }] }]
  });
  assert.deepEqual(info.sheets.map((sheet) => sheet.name), [expected]);
  const workbook = await readWorkbook(file);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), [expected]);
}

async function checkReservedHistorySheetNamesAreAvoided() {
  assert.equal(safeSheetName('History'), 'التقرير');
  assert.equal(safeSheetName('hIsToRy'), 'التقرير');

  const file = path.join(OUT, 'reserved-history.xlsx');
  const info = await writeWorkbook({
    filePath: file,
    sheets: ['History', 'history', "'HISTORY'"].map((sheetName) => ({
      sheetName,
      columns: [{ header: 'قيمة', key: 'value' }],
      rows: [{ value: 1 }]
    }))
  });
  assert.deepEqual(info.sheets.map((sheet) => sheet.name), ['التقرير', 'التقرير 2', 'التقرير 3']);
  const workbook = await readWorkbook(file);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['التقرير', 'التقرير 2', 'التقرير 3']);
}

async function checkExplicitSingleSheetShape() {
  const file = path.join(OUT, 'explicit-one.xlsx');
  const info = await writeWorkbook({
    filePath: file,
    sheets: [{ columns: [{ header: 'قيمة', key: 'value', num: true }], rows: [{ value: 7 }] }]
  });
  assert.equal(info.sheetCount, 1);
  assert.deepEqual(info.sheets, [{ name: 'التقرير', rows: 1, columns: 1 }]);
  assert.equal(info.rows, 1);
  assert.equal(info.columns, 1);
}

async function checkExcelRenameFailure() {
  const file = path.join(OUT, 'rename-failure.xlsx');
  fs.writeFileSync(file, 'existing workbook sentinel');
  const originalRename = fs.renameSync;
  fs.renameSync = function failingRename(source, target) {
    if (path.resolve(String(target)) === path.resolve(file)) {
      throw new Error('simulated Excel replace failure');
    }
    return originalRename.apply(this, arguments);
  };
  try {
    await assert.rejects(
      () => writeWorkbook({
        filePath: file,
        columns: [{ header: 'قيمة', key: 'value', num: true }],
        rows: [{ value: 1 }]
      }),
      (error) => ARABIC.test(String(error && error.message))
    );
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing workbook sentinel');
  assert.deepEqual(fs.readdirSync(OUT).filter((name) => name.startsWith('rename-failure.xlsx')), ['rename-failure.xlsx']);
}

async function checkRowLimitBoundaryAndOverhead() {
  const columns = [{ header: 'قيمة', key: 'value' }];
  const cases = [
    ['header only', { rows: new Array(1048575).fill({ value: 1 }) }, 1048576],
    ['title and metadata', {
      title: 'تقرير',
      meta: [['الفترة', 'نوفمبر']],
      rows: new Array(1048572).fill({ value: 1 })
    }, 1048576],
    ['separate totals caption', {
      rows: new Array(1048573).fill({ value: 1 }),
      totals: [{ key: 'value', value: 1 }]
    }, 1048576],
    ['no-data message', { rows: [] }, 2]
  ];

  for (const [label, fields, expectedRows] of cases) {
    const layout = planSheetLayout({ columns, ...fields });
    assert.equal(layout.outputRows, expectedRows, label);
  }

  assert.throws(
    () => planSheetLayout({
      columns,
      title: 'تقرير',
      meta: [['الفترة', 'نوفمبر']],
      rows: new Array(1048573).fill({ value: 1 })
    }),
    (error) => ARABIC.test(String(error && error.message)) && String(error.message).includes('1048576')
  );
}

async function checkPdfAtomicSuccessAndUniqueTemp() {
  const file = path.join(OUT, 'pdf-success.pdf');
  fs.writeFileSync(file, 'existing PDF sentinel');
  const documents = ['%PDF-first', '%PDF-second'];
  const sources = [];
  const originalRename = fs.renameSync;
  fs.renameSync = function renameSpy(source, target) {
    sources.push(String(source));
    return originalRename.apply(this, arguments);
  };
  let expected = 'existing PDF sentinel';
  try {
    for (const document of documents) {
      await withPdfHandler({
        dialogResult: { canceled: false, filePath: file },
        printToPDF: async () => {
          assert.equal(fs.readFileSync(file, 'utf8'), expected);
          return Buffer.from(document);
        }
      }, async (handler, event) => {
        assert.deepEqual(await handler(event), { ok: true, path: file });
        assert.equal(fs.readFileSync(file, 'utf8'), document);
        assert.deepEqual(siblingArtifacts(file), []);
      });
      expected = document;
    }
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(sources.length, 2);
  assert.notEqual(sources[0], sources[1]);
  assert.ok(sources.every((source) => source !== file && path.dirname(source) === path.dirname(file)));
  assert.equal(fs.readFileSync(file, 'utf8'), '%PDF-second');
}

async function checkPdfCancellation() {
  const file = path.join(OUT, 'pdf-cancel.pdf');
  fs.writeFileSync(file, 'existing PDF sentinel');
  let printCalls = 0;
  await withPdfHandler({
    dialogResult: { canceled: true, filePath: file },
    printToPDF: async () => {
      printCalls += 1;
      return Buffer.from('%PDF-should-not-exist');
    }
  }, async (handler, event) => {
    assert.deepEqual(await handler(event), { ok: false, canceled: true });
  });
  assert.equal(printCalls, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing PDF sentinel');
  assert.deepEqual(siblingArtifacts(file), []);
}

async function checkPdfPrintFailure() {
  const file = path.join(OUT, 'pdf-print-failure.pdf');
  fs.writeFileSync(file, 'existing PDF sentinel');
  await withPdfHandler({
    dialogResult: { canceled: false, filePath: file },
    printToPDF: async () => { throw new Error('simulated PDF failure'); }
  }, async (handler, event) => {
    const result = await handler(event);
    assert.equal(result.ok, false);
    assert.ok(ARABIC.test(String(result.error)));
  });
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing PDF sentinel');
  assert.deepEqual(siblingArtifacts(file), []);
}

async function checkPdfTempWriteFailure() {
  const file = path.join(OUT, 'pdf-write-failure.pdf');
  fs.writeFileSync(file, 'existing PDF sentinel');
  const originalWrite = fs.writeFileSync;
  fs.writeFileSync = function failingTempWrite(target, ...args) {
    if (path.resolve(String(target)) !== path.resolve(file)) {
      originalWrite.call(this, target, 'partial PDF');
      throw new Error('simulated PDF disk failure');
    }
    return originalWrite.call(this, target, ...args);
  };
  try {
    await withPdfHandler({
      dialogResult: { canceled: false, filePath: file },
      printToPDF: async () => Buffer.from('%PDF-complete')
    }, async (handler, event) => {
      const result = await handler(event);
      assert.equal(result.ok, false);
      assert.ok(ARABIC.test(String(result.error)));
    });
  } finally {
    fs.writeFileSync = originalWrite;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing PDF sentinel');
  assert.deepEqual(siblingArtifacts(file), []);
}

async function checkPdfRenameFailure() {
  const file = path.join(OUT, 'pdf-rename-failure.pdf');
  fs.writeFileSync(file, 'existing PDF sentinel');
  const originalRename = fs.renameSync;
  fs.renameSync = function failingRename(source, target) {
    if (path.resolve(String(target)) === path.resolve(file)) {
      throw new Error('simulated PDF replace failure');
    }
    return originalRename.apply(this, arguments);
  };
  try {
    await withPdfHandler({
      dialogResult: { canceled: false, filePath: file },
      printToPDF: async () => Buffer.from('%PDF-complete')
    }, async (handler, event) => {
      const result = await handler(event);
      assert.equal(result.ok, false);
      assert.ok(ARABIC.test(String(result.error)));
    });
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing PDF sentinel');
  assert.deepEqual(siblingArtifacts(file), []);
}

async function main() {
  await test('legacy single-sheet values and success shape stay unchanged', checkLegacyWorkbook);
  await test('legacy empty report keeps its no-data row and success shape', checkLegacyEmptyWorkbook);
  await test('two-sheet workbook keeps every column, row, total, number, and null', checkTwoSheetWorkbook);
  await test('sanitized, truncated, and case-insensitive sheet names become unique', checkUniqueSanitizedNames);
  await test('truncated sheet names are re-sanitized before Excel sees them', checkTruncatedSheetNameIsResanitized);
  await test('reserved History sheet names are avoided case-insensitively', checkReservedHistorySheetNamesAreAvoided);
  await test('an explicit one-entry sheets array uses the multi-sheet success shape', checkExplicitSingleSheetShape);
  await test('Excel replacement failure preserves the target and removes its temporary file', checkExcelRenameFailure);
  await test('Excel row-limit boundary includes layout and totals overhead exactly', checkRowLimitBoundaryAndOverhead);
  await test('PDF success replaces the target through distinct temporary files', checkPdfAtomicSuccessAndUniqueTemp);
  await test('PDF cancellation preserves the target and creates no temporary file', checkPdfCancellation);
  await test('PDF print failure preserves the target and creates no temporary file', checkPdfPrintFailure);
  await test('PDF temporary write failure removes the partial file and preserves the target', checkPdfTempWriteFailure);
  await test('PDF replacement failure removes the temporary file and preserves the target', checkPdfRenameFailure);

  const sparseSheets = sparseArray(2, { columns: [], rows: [] });
  const malformedCases = [
  ['empty array', []],
  ['object instead of array', {}],
  ['null instead of array', null],
  ['undefined instead of array', undefined],
  ['null sheet', [null]],
  ['array sheet', [[]]],
  ['sparse sheets', sparseSheets],
  ['sheet without columns or rows', [{}]],
  ['non-array columns', [{ columns: {}, rows: [] }]],
  ['non-array rows', [{ columns: [], rows: {} }]],
  ['non-array meta', [{ columns: [], rows: [], meta: {} }]],
  ['non-array totals', [{ columns: [], rows: [], totals: {} }]],
  ['null column', [{ columns: [null], rows: [] }]],
  ['sparse columns', [{ columns: sparseArray(2, { header: 'قيمة', key: 'value' }), rows: [] }]],
  ['column without header', [{ columns: [{ key: 'value' }], rows: [] }]],
  ['column with empty header', [{ columns: [{ header: '', key: 'value' }], rows: [] }]],
  ['column with whitespace header', [{ columns: [{ header: '   ', key: 'value' }], rows: [] }]],
  ['column with non-string header', [{ columns: [{ header: 7, key: 'value' }], rows: [] }]],
  ['column without key', [{ columns: [{ header: 'قيمة' }], rows: [] }]],
  ['column with empty key', [{ columns: [{ header: 'قيمة', key: '' }], rows: [] }]],
  ['column with whitespace key', [{ columns: [{ header: 'قيمة', key: '   ' }], rows: [] }]],
  ['column with non-string key', [{ columns: [{ header: 'قيمة', key: 7 }], rows: [] }]],
  ['primitive row', [{ columns: [], rows: [7] }]],
  ['sparse rows', [{ columns: [], rows: sparseArray(1) }]],
  ['malformed meta pair', [{ columns: [], rows: [], meta: [['الفترة']] }]],
  ['sparse meta pair', [{ columns: [], rows: [], meta: [sparseArray(2)] }]],
  ['sparse meta', [{ columns: [], rows: [], meta: sparseArray(1) }]],
  ['null total', [{ columns: [], rows: [], totals: [null] }]],
  ['total without key', [{ columns: [], rows: [], totals: [{ value: 1 }] }]],
  ['total with whitespace key', [{ columns: [], rows: [], totals: [{ key: '   ', value: 1 }] }]],
  ['sparse totals', [{ columns: [], rows: [], totals: sparseArray(1) }]],
  ['valid sheet followed by malformed sheet', [{ columns: [], rows: [] }, null]]
];

for (const [label, sheets] of malformedCases) {
  await test(`malformed sheets fail in Arabic: ${label}`, async () => {
    const file = path.join(OUT, `malformed-${malformedCases.findIndex((entry) => entry[0] === label)}.xlsx`);
    await withoutWorkbookCreation(() => assert.rejects(
      () => writeWorkbook({ filePath: file, sheets }),
      (error) => ARABIC.test(String(error && error.message))
    ));
    assert.equal(fs.existsSync(file), false);
  });
}

await test('later-sheet Excel row overflow fails in Arabic without replacing the target', async () => {
  const file = path.join(OUT, 'row-overflow.xlsx');
  fs.writeFileSync(file, 'existing workbook sentinel');
  const rows = new Array(1048576).fill({ value: 1 });
  await assert.rejects(
    () => writeWorkbook({
      filePath: file,
      sheets: [
        { columns: [{ header: 'قيمة', key: 'value', num: true }], rows: [{ value: 1 }] },
        { columns: [{ header: 'قيمة', key: 'value', num: true }], rows }
      ]
    }),
    (error) => ARABIC.test(String(error && error.message)) && String(error.message).includes('1048576')
  );
  assert.equal(rows.length, 1048576);
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing workbook sentinel');
  assert.deepEqual(fs.readdirSync(OUT).filter((name) => name.startsWith('row-overflow.xlsx')), ['row-overflow.xlsx']);
});

await test('each workbook invocation uses a distinct temporary file', async () => {
  const file = path.join(OUT, 'unique-temp.xlsx');
  const originalRename = fs.renameSync;
  const sources = [];
  fs.renameSync = function renameSpy(source, target) {
    sources.push(String(source));
    return originalRename.apply(this, arguments);
  };
  try {
    await Promise.all([1, 2].map((value) => writeWorkbook({
      filePath: file,
      columns: [{ header: 'قيمة', key: 'value', num: true }],
      rows: [{ value }]
    })));
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(sources.length, 2);
  assert.notEqual(sources[0], sources[1]);
  assert.ok(sources.every((source) => source !== file));
  const workbook = await readWorkbook(file);
  assert.ok([1, 2].includes(workbook.worksheets[0].getCell(2, 1).value));
  assert.deepEqual(fs.readdirSync(OUT).filter((name) => name.startsWith('unique-temp.xlsx')), ['unique-temp.xlsx']);
});

await test('failed workbook write preserves the target and removes its partial file', async () => {
  const file = path.join(OUT, 'write-failure.xlsx');
  fs.writeFileSync(file, 'existing workbook sentinel');
  const originalCreateStream = fs.createWriteStream;
  fs.createWriteStream = function failingTempStream(target, ...args) {
    const stream = originalCreateStream.call(this, target, ...args);
    if (path.resolve(String(target)) !== path.resolve(file)) {
      stream.once('open', () => {
        stream.write('partial workbook');
        stream.destroy(new Error('simulated disk failure'));
      });
    }
    return stream;
  };
  try {
    await assert.rejects(
      () => writeWorkbook({
        filePath: file,
        columns: [{ header: 'قيمة', key: 'value', num: true }],
        rows: [{ value: 1 }]
      }),
      (error) => ARABIC.test(String(error && error.message))
    );
  } finally {
    fs.createWriteStream = originalCreateStream;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing workbook sentinel');
  assert.deepEqual(fs.readdirSync(OUT).filter((name) => name.startsWith('write-failure.xlsx')), ['write-failure.xlsx']);
});

}

main().catch((error) => {
  fail += 1;
  console.log('FAIL  focused export check completed without an exception');
  console.log(error && error.stack ? error.stack : String(error));
}).finally(() => {
  fs.rmSync(OUT, { recursive: true, force: true });
  console.log(`\n==== ${pass} passed, ${fail} failed ====`);
  process.exitCode = fail ? 1 : 0;
});
