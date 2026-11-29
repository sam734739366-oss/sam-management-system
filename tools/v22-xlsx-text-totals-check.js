'use strict';

/**
 * Task 7C — focused real-workbook checks for text and numeric totals.
 * Uses temporary files only; it never opens the customer database.
 *
 * Run: node tools/v22-xlsx-text-totals-check.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');

const ROOT = path.resolve(__dirname, '..');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-v22-text-totals-'));
const { writeWorkbook } = require(path.join(ROOT, 'src', 'main', 'xlsx.js'));

const JSON_ACTIONS = '{"created":12,"updated":3}';
const JSON_PRODUCTS = '[{"unit":"حبة 12","quantity":34}]';
const ARABIC_TOTAL = '  الإجمالي بالعربية: ١٢٣  ';

let pass = 0;
let fail = 0;

async function test(name, run) {
  try {
    await run();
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

async function checkTextTotals() {
  const file = path.join(OUT, 'text-totals.xlsx');
  await writeWorkbook({
    filePath: file,
    sheets: [{
      sheetName: 'إجماليات نصية',
      columns: [
        { header: 'البيان', key: 'label' },
        { header: 'الإجراءات', key: 'actions' },
        { header: 'الوحدات', key: 'products' },
        { header: 'نص عربي', key: 'arabic' },
        { header: 'قيمة فارغة', key: 'missing' },
        { header: 'الكمية', key: 'quantity', num: true, fmt: '#,##0.00' },
        { header: 'العدد', key: 'count', num: true, fmt: '#,##0' }
      ],
      rows: [{
        label: 'صف اختبار', actions: '{}', products: '[]', arabic: 'نص',
        missing: null, quantity: '١٢٣', count: 3
      }],
      totals: [
        { key: 'actions', value: JSON_ACTIONS },
        { key: 'products', value: JSON_PRODUCTS },
        { key: 'arabic', value: ARABIC_TOTAL },
        { key: 'missing', value: null },
        { key: 'quantity', value: '١٬٢٣٤' },
        { key: 'count', value: 7 }
      ]
    }]
  });

  const workbook = await readWorkbook(file);
  const totals = workbook.worksheets[0].getRow(3);

  await test('JSON totals containing digits survive exactly as text', () => {
    const actions = totals.getCell(2);
    const products = totals.getCell(3);
    assert.equal(actions.value, JSON_ACTIONS);
    assert.equal(typeof actions.value, 'string');
    assert.equal(products.value, JSON_PRODUCTS);
    assert.equal(typeof products.value, 'string');
  });

  await test('Arabic text totals survive exactly with RTL alignment', () => {
    const arabic = totals.getCell(4);
    assert.equal(arabic.value, ARABIC_TOTAL);
    assert.deepEqual(arabic.alignment, { horizontal: 'right', readingOrder: 'rtl' });
  });

  await test('missing text totals remain null with RTL alignment', () => {
    const missing = totals.getCell(5);
    assert.equal(missing.value, null);
    assert.deepEqual(missing.alignment, { horizontal: 'right', readingOrder: 'rtl' });
  });

  await test('numeric totals remain numbers with LTR alignment and formats', () => {
    const quantity = totals.getCell(6);
    const count = totals.getCell(7);
    assert.equal(quantity.value, 1234);
    assert.equal(typeof quantity.value, 'number');
    assert.equal(quantity.numFmt, '#,##0.00');
    assert.equal(count.value, 7);
    assert.equal(typeof count.value, 'number');
    assert.equal(count.numFmt, '#,##0');
    for (const cell of [quantity, count]) {
      assert.deepEqual(cell.alignment, { horizontal: 'right', readingOrder: 'ltr' });
    }
  });
}

async function checkLegacyNumericTotals() {
  const file = path.join(OUT, 'legacy-numeric-total.xlsx');
  const info = await writeWorkbook({
    filePath: file,
    sheetName: 'التقرير القديم',
    columns: [
      { header: 'الصنف', key: 'name' },
      { header: 'الكمية', key: 'quantity', num: true, fmt: '#,##0' }
    ],
    rows: [{ name: 'صنف', quantity: '١٢٣' }],
    totals: [{ key: 'quantity', value: '٤٥٦', label: 'الإجمالي' }]
  });

  await test('legacy flat export keeps its success shape and numeric totals', async () => {
    assert.deepEqual(info, {
      path: file,
      size: fs.statSync(file).size,
      rows: 1,
      columns: 2
    });
    const workbook = await readWorkbook(file);
    const worksheet = workbook.worksheets[0];
    assert.equal(worksheet.name, 'التقرير القديم');
    assert.equal(worksheet.getRow(2).getCell(2).value, 123);
    const total = worksheet.getRow(3).getCell(2);
    assert.equal(total.value, 456);
    assert.equal(typeof total.value, 'number');
    assert.equal(total.numFmt, '#,##0');
    assert.deepEqual(total.alignment, { horizontal: 'right', readingOrder: 'ltr' });
    assert.deepEqual(worksheet.getRow(3).getCell(1).alignment, { horizontal: 'right', readingOrder: 'rtl' });
  });
}

async function main() {
  try {
    await checkTextTotals();
    await checkLegacyNumericTotals();
  } catch (error) {
    fail += 1;
    console.log('FAIL  focused text-totals check completed without an exception');
    console.log(error && error.stack ? error.stack : String(error));
  } finally {
    fs.rmSync(OUT, { recursive: true, force: true });
  }
  console.log(`\n==== ${pass} passed, ${fail} failed ====`);
  process.exitCode = fail ? 1 : 0;
}

main();
