'use strict';

/**
 * tools/v34-daily-asof-check.js — V34.5 verification of the daily report:
 *  - item filter and the other name lists follow the V34.3 dropdown fix
 *  - a new «رصيد <date>» column sits immediately before «المتبقي» (current)
 *    on the screen, in the print sheet and in the Excel export
 * Uses a copy of the real company data. Screenshots in .tmp/daily34/.
 *
 * Run: .\node_modules\electron\dist\electron.exe tools\v34-daily-asof-check.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'daily34');
const DATA = path.join(ROOT, '.tmp', 'v34-daily-data');
const SRC = path.join(ROOT, '.tmp', 'v34-realcopy', 'sam.db');
const RENDERER = path.join(ROOT, 'src', 'renderer');
process.env.SAM_DATA_DIR = DATA;
const dbMod = require(path.join(ROOT, 'src', 'main', 'db.js'));
const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
let win;
require(path.join(ROOT, 'src', 'main', 'ipc-db.js'))();
require(path.join(ROOT, 'src', 'main', 'ipc-auth.js'))(() => win);
require(path.join(ROOT, 'src', 'main', 'ipc.js'))(() => win);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}

const MEASURE_COMBO = (id) => `(() => {
  const host = document.getElementById('${id}');
  const inp = host && host.querySelector('.combo-input');
  if (!inp) return { missing: true };
  inp.click();
  return 1;
})()`;
const COMBO_GEO = `(() => {
  const pop = [...document.querySelectorAll('.combo-pop')].find(p => p.style.display === 'block');
  if (!pop) return { missing: true };
  const r = pop.getBoundingClientRect();
  const opts = [...pop.querySelectorAll('.combo-opt')].slice(0, 10);
  let maxLines = 0, brokenWords = 0;
  opts.forEach(o => {
    const label = o.querySelector('.label');
    if (!label || !label.firstChild) return;
    const txt = label.textContent;
    const byLine = new Map();
    [...txt].forEach((c, i) => {
      if (!/[\\p{L}\\p{N}]/u.test(c)) return;
      const cr = document.createRange();
      try { cr.setStart(label.firstChild, i); cr.setEnd(label.firstChild, i + 1); } catch (e) { return; }
      const box = cr.getBoundingClientRect();
      if (!box.width) return;
      const k = Math.round(box.top / 4) * 4;
      byLine.set(k, (byLine.get(k) || 0) + 1);
    });
    const counts = [...byLine.values()];
    maxLines = Math.max(maxLines, counts.length);
    if (counts.length > 1 && counts.some(n => n < 2)) brokenWords++;
  });
  const inView = r.left >= -2 && r.right <= innerWidth + 2 && r.top >= -2 && r.bottom <= innerHeight + 2;
  const mostlyInView = r.left >= -20 && r.right <= innerWidth + 20 && r.top >= -20 && r.bottom <= innerHeight + 20;
  return {
    cssW: getComputedStyle(pop).width, cssMaxW: getComputedStyle(pop).maxWidth,
    rect: {top:Math.round(r.top),bottom:Math.round(r.bottom),left:Math.round(r.left),right:Math.round(r.right)},
    vp: {innerWidth, innerHeight},
    inputRect: (() => { const i=document.querySelector('.combo.open .combo-input'); if(!i) return null; const b=i.getBoundingClientRect(); return {top:Math.round(b.top),bottom:Math.round(b.bottom),left:Math.round(b.left),right:Math.round(b.right)}; })(),
    inView: inView || mostlyInView,
    opts: opts.length, maxLines, brokenWords
  };
})()`;

const MEASURE_TABLE = `(() => {
  const tbl = document.getElementById('dailyTbl');
  const heads = [...tbl.querySelectorAll('thead tr')];
  const occupied = [];
  const grid = heads.map((tr, ri) => {
    const occ = occupied[ri] || (occupied[ri] = new Set());
    let col = 0;
    return [...tr.cells].map((cell) => {
      while (occ.has(col)) col++;
      const start = col, span = cell.colSpan || 1, rs = cell.rowSpan || 1;
      for (let c = start; c < start + span; c++) occ.add(c);
      for (let r = ri + 1; r < ri + rs; r++) {
        const s = occupied[r] || (occupied[r] = new Set());
        for (let c = start; c < start + span; c++) s.add(c);
      }
      col = start + span;
      return { cell, start, end: start + span - 1, text: (cell.textContent || '').trim() };
    });
  });
  const h1 = grid[0].map(x => ({ text: x.text, colspan: x.cell.colSpan }));
  const h2 = grid[1].map(x => x.text);
  const grand = grid[0].find(x => /^إجمالي/.test(x.text)) || null;
  const grandHeads = grand ? grid[1].filter(x => x.start >= grand.start && x.start <= grand.end).map(x => x.text) : [];
  const firstRow = [...tbl.querySelectorAll('tbody tr')][0];
  const cells = firstRow ? [...firstRow.querySelectorAll('td')].map(x => (x.textContent||'').trim()) : [];
  const grandCells = grand && firstRow
    ? [...Array(grand.end - grand.start + 1)].map((_, i) => ((firstRow.cells[grand.start + i] || {}).textContent || '').trim())
    : [];
  const itemName = firstRow ? (((firstRow.querySelector('.sam-item-name') || {}).textContent) || '').trim() : '';
  const wrap = tbl.closest('.tbl-wrap');
  return {
    h1, h2, cells, itemName, grandHeads, grandCells,
    wrapOverX: wrap ? wrap.scrollWidth - wrap.clientWidth : -1
  };
})()`;

app.whenReady().then(async () => {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.copyFileSync(SRC, path.join(DATA, 'sam.db'));
  const raw = new Database(path.join(DATA, 'sam.db'), { readonly: true });
  dbMod.init(DATA);
  session.ensureSeed();
  const admin = dbMod.getUserByUsername('admin');
  dbMod.updateUser(admin.id, { username: 'admin', full_name: 'مدير النظام', role: 'admin', is_active: true,
    screens: admin.screens, perms: admin.perms }, session.makeCredentials('admin123'));

  const DATE = '2026-11-15';
  const expectedAsOf = raw.prepare('SELECT COALESCE(SUM(piece_delta),0) p FROM stock_moves WHERE is_customer=0 AND move_date<=?').get(DATE).p;
  const expectedCurrent = raw.prepare('SELECT COALESCE(SUM(piece_delta),0) p FROM stock_moves WHERE is_customer=0').get().p;
  const res = dbMod.dailyReport({ dateFrom: DATE, dateTo: DATE, buckets: ['good', 'defect'] });
  check('الخلفية: رصيد التاريخ المختار يطابق مجموع الحركات حتى ذلك التاريخ',
    res.asOfDate === DATE && res.grand.balanceAtDate === expectedAsOf,
    { date: DATE, got: res.grand.balanceAtDate, expected: expectedAsOf });
  check('الخلفية: الإجمالي المتبقي الحالي يبقى الرصيد الفعلي بعد كل الحركات',
    res.grand.balance === expectedCurrent && res.grand.balanceAtDate !== res.grand.balance,
    { got: res.grand.balance, expected: expectedCurrent, asOf: res.grand.balanceAtDate });
  check('الخلفية: لكل صنف رصيد تاريخ ورصيد حالي',
    res.rows.every((r) => typeof r.totalBalanceAtDate === 'number' && typeof r.totalBalance === 'number'),
    { rows: res.rows.length });

  win = new BrowserWindow({
    width: 1024, height: 768, show: false, frame: false,
    webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => {
    await win.capturePage();
    await sleep(150);
    fs.writeFileSync(path.join(OUT, name + '.png'), (await win.capturePage()).toPNG());
  };

  await win.loadFile(path.join(RENDERER, 'login.html'));
  await js(`sessionStorage.setItem('sam.justLoggedIn','1'); 1`);
  await js(`sam.auth.login('admin','admin123'); 1`);
  await sleep(3500);
  await js(`document.querySelector('.nav-item[data-view="daily"]').click(); 1`);
  await sleep(1100);

  /* pick the past date and run the report */
  const setDate = async (date) => {
    await js(`(() => {
      const f=document.getElementById('dFrom'), t=document.getElementById('dTo');
      f.value='${date}'; t.value='${date}';
      f.dispatchEvent(new Event('change',{bubbles:true}));
      t.dispatchEvent(new Event('change',{bubbles:true}));
      return 1;
    })()`);
    await sleep(1200);
    return await js(`({from:SamDaily.state.from,to:SamDaily.state.to,asOf:SamDaily.state.res&&SamDaily.state.res.asOfDate})`);
  };
  const picked = await setDate(DATE);
  check('التاريخ المختار يصل إلى التقرير', picked.from === DATE && picked.to === DATE && picked.asOf === DATE, picked);
  await js(`(() => {
    const b = document.querySelector('#dWarehouseMode [data-mode="detail"]');
    if (b && !b.disabled) b.click();
    return 1;
  })()`);
  await sleep(350);

  /* ---- 1. screen table at three sizes / themes ---- */
  for (const [w, h, theme] of [[1024,768,'dark'],[1024,768,'light'],[1280,800,'dark']]) {
    const label = `${w}x${h} ${theme}`;
    win.setSize(w, h);
    await sleep(250);
    await js(`SamTheme.apply('${theme}'); 1`);
    await sleep(150);
    const t = await js(MEASURE_TABLE);
    const live = await js(`(() => {
      const r = SamDaily.state.res;
      const item = r.rows.find((x) => x.itemName === ${JSON.stringify(t.itemName)}) || r.rows[0] || {};
      return {
        asOf: r.asOfDate,
        itemName: item.itemName || '',
        asOfVal: SamDB.fmt(item.totalBalanceAtDate || 0),
        curVal: SamDB.fmt(item.totalBalance || 0),
        grand: r.grand
      };
    })()`);
    const eHeads = t.grandHeads;
    const asOfIdx = eHeads.indexOf(`رصيد ${DATE}`);
    const curIdx = eHeads.indexOf('المتبقي');
    const okOrder = asOfIdx >= 0 && curIdx === asOfIdx + 1;
    const okVals = asOfIdx >= 0 && curIdx >= 0
      && t.grandCells[asOfIdx] === live.asOfVal
      && t.grandCells[curIdx] === live.curVal;
    check(`${label}: عمودا «رصيد التاريخ» و«المتبقي» بالترتيب الصحيح`, okOrder, { grandHeads: eHeads });
    check(`${label}: قيمتا الرصيدين تطابقان بيانات الصنف`, okVals,
      { itemName: t.itemName, expected: live, grandCells: t.grandCells.slice(0, 6) });
    if (w === 1024 && theme === 'dark') await shot('01-daily-asof-dark-1024');
  }

  /* aggregate mode keeps the same as-of column before the current balance */
  await js(`(() => {
    const b = document.querySelector('#dWarehouseMode [data-mode="aggregate"]');
    if (b && !b.disabled) b.click();
    return 1;
  })()`);
  await sleep(350);
  const agg = await js(MEASURE_TABLE);
  const aggHeads = agg.grandHeads;
  const aggAsOfIdx = aggHeads.indexOf(`رصيد ${DATE}`);
  const aggCurIdx = aggHeads.indexOf('المتبقي');
  check('وضع «إجمالي المخازن»: رصيد التاريخ قبل المتبقي مباشرة',
    aggAsOfIdx >= 0 && aggCurIdx === aggAsOfIdx + 1,
    { grandHeads: aggHeads });
  await js(`(() => {
    const b = document.querySelector('#dWarehouseMode [data-mode="detail"]');
    if (b && !b.disabled) b.click();
    return 1;
  })()`);
  await sleep(250);

  /* ---- 2. the same dropdown fix on daily report name filters ---- */
  win.setSize(1024, 768);
  await sleep(200);
  await js(`SamTheme.apply('dark'); 1`);
  for (const id of ['dItem', 'dParty', 'dWh', 'dCategory', 'dKind']) {
    await js(`document.body.click(); 1`);
    await sleep(120);
    await js(MEASURE_COMBO(id));
    await sleep(320);
    const c = await js(COMBO_GEO);
    check(`قائمة «${id}» بنفس تعديل الدفعة الأولى (360px، بلا كسر حروف، داخل الشاشة)`,
      !c.missing && parseInt(c.cssW, 10) >= 360 && parseInt(c.cssW, 10) <= 480
      && c.inView && c.maxLines <= 2 && c.brokenWords === 0, c);
    if (id === 'dItem') await shot('02-dItem-combo-dark-1024');
  }
  await js(`document.body.click(); 1`);

  /* ---- 3. print sheet ---- */
  await js(`document.getElementById('btnPrintDaily').click(); 1`);
  await sleep(900);
  const sheet = await js(`(() => {
    const s=[...document.querySelectorAll('.sheet')].pop();
    if(!s) return {missing:true};
    const tbl=s.querySelector('table.tbl');
    const heads=[...tbl.querySelectorAll('thead tr')];
    const occupied=[];
    const grid=heads.map((tr,ri)=>{
      const occ=occupied[ri]||(occupied[ri]=new Set());
      let col=0;
      return [...tr.cells].map((cell)=>{
        while(occ.has(col)) col++;
        const start=col, span=cell.colSpan||1, rs=cell.rowSpan||1;
        for(let c=start;c<start+span;c++) occ.add(c);
        for(let r=ri+1;r<ri+rs;r++){
          const s2=occupied[r]||(occupied[r]=new Set());
          for(let c=start;c<start+span;c++) s2.add(c);
        }
        col=start+span;
        return {cell,start,end:start+span-1,text:(cell.textContent||'').trim()};
      });
    });
    const grand=(grid[0]||[]).find((x)=>/^إجمالي/.test(x.text))||null;
    const grandHeads=grand?grid[1].filter((x)=>x.start>=grand.start&&x.start<=grand.end).map((x)=>x.text):[];
    const first=[...tbl.querySelectorAll('tbody tr')][0];
    const grandCells=grand&&first?[...Array(grand.end-grand.start+1)].map((_,i)=>((first.cells[grand.start+i]||{}).textContent||'').trim()):[];
    const itemName=first?(((first.querySelector('.sam-item-name')||{}).textContent)||'').trim():'';
    return {missing:false,grandHeads,grandCells,itemName};
  })()`);
  const printLive = await js(`(() => {
    const r = SamDaily.state.res;
    const item = r.rows.find((x) => x.itemName === ${JSON.stringify(sheet.itemName || '')}) || r.rows[0] || {};
    return { asOfVal: SamDB.fmt(item.totalBalanceAtDate || 0), curVal: SamDB.fmt(item.totalBalance || 0) };
  })()`);
  const pAsOfIdx = sheet.grandHeads.indexOf(`رصيد ${DATE}`);
  const pCurIdx = sheet.grandHeads.indexOf('المتبقي');
  check('ورقة الطباعة تحمل عمود رصيد التاريخ قبل المتبقي',
    !sheet.missing && pAsOfIdx >= 0 && pCurIdx === pAsOfIdx + 1
    && sheet.grandCells[pAsOfIdx] === printLive.asOfVal
    && sheet.grandCells[pCurIdx] === printLive.curVal,
    { grandHeads: sheet.grandHeads, grandCells: sheet.grandCells, expected: printLive });
  await shot('03-print-sheet-dark-1024');
  await js(`(() => { const btn=[...document.querySelectorAll('button')].find(b=>/إغلاق/.test(b.textContent||'')); if(btn) btn.click(); return 1; })()`);
  await sleep(300);

  /* ---- 4. Excel spec (no dialog) ---- */
  const spec = await js(`(() => {
    const s = SamDaily.excelSpec();
    if (!s) return { missing: true };
    const headers = (s.columns || []).map((c) => c.header);
    const asOfIdx = headers.findIndex((h) => /— رصيد /.test(h));
    const totalIdx = asOfIdx >= 0 ? asOfIdx + 1 : -1;
    const totalHeader = headers[totalIdx] || '';
    const first = (s.rows || [])[0] || {};
    const totals = s.totals || [];
    const asOfTotal = totals.find((t) => t.key === 'allBalanceAtDate');
    const curTotal = totals.find((t) => t.key === 'total');
    return {
      headers, asOfIdx, totalIdx, totalHeader,
      firstAsOf: first.allBalanceAtDate, firstTotal: first.total,
      totalsAsOf: asOfTotal && asOfTotal.value,
      totalsCurrent: curTotal && curTotal.value
    };
  })()`);
  const liveGrand = await js("(()=>{const g=SamDaily.state.res.grand; return {asOf:g.balanceAtDate,cur:g.balance};})()");
  check('تصدير Excel يضع رصيد التاريخ قبل المتبقي الحالي في الأعمدة والإجماليات',
    !spec.missing && spec.asOfIdx >= 0 && spec.totalIdx === spec.asOfIdx + 1
    && /— المتبقي$/.test(spec.totalHeader || '')
    && spec.totalsAsOf === liveGrand.asOf && spec.totalsCurrent === liveGrand.cur,
    { spec, liveGrand });

  /* ---- 5. «كل الفترات» has no duplicate as-of column ---- */
  await js(`(() => {
    const b = [...document.querySelectorAll('#dPeriods button')].find((x) => (x.textContent || '').trim() === 'كل الفترات');
    if (b) b.click();
    return 1;
  })()`);
  await sleep(1400);
  const allState = await js(`(() => {
    const r = SamDaily.state.res || {};
    return { period: r.period, asOf: r.asOfDate, from: r.from, to: r.to };
  })()`);
  check('شريحة «كل الفترات» ترسل كل الحركات بلا تاريخ محدد',
    allState.period === 'all' && allState.asOf === '', allState);
  const allTable = await js(MEASURE_TABLE);
  check('«كل الفترات»: لا عمود رصيد تاريخ مكرر قبل المتبقي',
    !allTable.grandHeads.some((h) => /^رصيد /.test(h)) && allTable.grandHeads.includes('المتبقي'),
    { grandHeads: allTable.grandHeads });

  raw.close();
}).catch((e) => { console.error('UNHANDLED', e && e.stack ? e.stack : e); fail++; })
  .finally(async () => {
    try { if (win) win.destroy(); } catch (e) {}
    try { dbMod.close(); } catch (e) {}
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
    console.log(`\n==== ${pass} passed, ${fail} failed ====`);
    app.exit(fail ? 1 : 0);
  });
