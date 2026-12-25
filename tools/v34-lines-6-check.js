'use strict';

/**
 * tools/v34-lines-6-check.js — V34.4 verification: the document lines box
 * shows 6 full lines at its original row size, then scrolls from line 7 on.
 * Uses a copy of the real company data. Screenshots in .tmp/lines34check/.
 *
 * Run: .\node_modules\electron\dist\electron.exe tools\v34-lines-6-check.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'lines34check');
const DATA = path.join(ROOT, '.tmp', 'v34-lines6-data');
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

const MEASURE = `(() => {
  const m = document.querySelector('.modal.editor');
  if (!m) return { missing: true };
  const body = m.querySelector('.ed-body');
  const wrap = m.querySelector('.lines-wrap');
  const tbl = m.querySelector('.lines-tbl');
  const head = tbl.querySelector('thead');
  const rows = [...tbl.querySelectorAll('tbody tr')];
  const foot = m.querySelector('.modal-foot');
  const rect = (e) => { const b = e.getBoundingClientRect(); return {top:Math.round(b.top),bottom:Math.round(b.bottom),left:Math.round(b.left),right:Math.round(b.right),w:Math.round(b.width),h:Math.round(b.height)}; };
  const wr = rect(wrap), mr = rect(m), fr = rect(foot);
  const rowH = rows.map(x => Math.round(x.getBoundingClientRect().height));
  const visibleFull = rows.filter(x => { const b = x.getBoundingClientRect(); return b.top >= wr.top - 1 && b.bottom <= wr.bottom + 1; }).length;
  const buttons = [...foot.querySelectorAll('button')].filter(b => getComputedStyle(b).display !== 'none' && b.offsetWidth);
  const footFits = buttons.every(b => { const r = b.getBoundingClientRect(); return r.top >= mr.top && r.bottom <= mr.bottom + 1 && r.left >= mr.left && r.right <= mr.right + 1; });
  return {
    vp: [innerWidth, innerHeight], theme: document.documentElement.dataset.theme,
    modal: mr, wrap: wr, headH: Math.round(head.getBoundingClientRect().height),
    rowH: rowH.slice(0, 8), visibleFull, totalRows: rows.length,
    scrollH: wrap.scrollHeight, clientH: wrap.clientHeight, scrollTop: wrap.scrollTop,
    hasVScroll: wrap.scrollHeight > wrap.clientHeight + 1,
    bodyVScroll: body.scrollHeight > body.clientHeight + 1,
    bodyHOver: body.scrollWidth - body.clientWidth,
    footFits, buttons: buttons.map(b => (b.textContent || '').trim().slice(0, 24)),
    bodyOverH: body.scrollHeight - body.clientHeight,
    bodyH: Math.round(body.getBoundingClientRect().height),
    headH: Math.round(m.querySelector('.ed-head').getBoundingClientRect().height),
    footH: Math.round(foot.getBoundingClientRect().height),
    addRowVisible: (() => { const b = [...m.querySelectorAll('.row-add button')][0]; if (!b) return null; const r = b.getBoundingClientRect(); const br = body.getBoundingClientRect(); return r.top >= br.top - 1 && r.bottom <= br.bottom + 1; })()
  };
})()`;

app.whenReady().then(async () => {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.copyFileSync(SRC, path.join(DATA, 'sam.db'));
  dbMod.init(DATA);
  session.ensureSeed();
  const admin = dbMod.getUserByUsername('admin');
  dbMod.updateUser(admin.id, { username: 'admin', full_name: 'مدير النظام', role: 'admin', is_active: true,
    screens: admin.screens, perms: admin.perms }, session.makeCredentials('admin123'));

  win = new BrowserWindow({
    width: 1024, height: 768, show: false, frame: false,
    webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => {
    await win.capturePage(); /* prime the hidden-window compositor */
    await sleep(150);
    const img = await win.capturePage();
    fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG());
  };

  const closeModal = () => js(`(() => { const o=[...document.querySelectorAll('.overlay')].pop(); if(o) o.remove(); return 1; })()`);
  const addLines = (n) => js(`(() => { for(let i=0;i<${n};i++){ const b=[...document.querySelectorAll('.editor button')].find(x=>/إضافة سطر/.test(x.textContent||'')); if(b)b.click(); } return 1; })()`);
  const delLine = () => js(`(() => { const b=document.querySelector('.editor .lines-tbl .row-del'); if(b)b.click(); return 1; })()`);

  await win.loadFile(path.join(RENDERER, 'login.html'));
  await js(`sessionStorage.setItem('sam.justLoggedIn','1'); 1`);
  await js(`sam.auth.login('admin','admin123'); 1`);
  await sleep(3500);
  await js(`document.querySelector('.nav-item[data-view="transactions"]').click(); 1`);
  await sleep(900);

  /* ---- 1. sizes and themes, 8 lines ---- */
  for (const [w, h, theme] of [[1024,768,'light'],[1024,768,'dark'],[1280,800,'light'],[1280,800,'dark'],[1440,900,'light'],[1440,900,'dark']]) {
    const label = `${w}x${h} ${theme}`;
    win.setSize(w, h);
    await sleep(250);
    await js(`SamTheme.apply('${theme}'); 1`);
    await closeModal();
    await js(`SamDocs.openEditor(null, 'gate_in'); 1`);
    await sleep(600);
    await addLines(7); /* the editor opens with 1 */
    await sleep(350);
    const m = await js(MEASURE);
    if (theme === 'dark' && w === 1024) await shot('01-new-8-dark-1024');
    check(`${label}: 6 أسطر كاملة ظاهرة بمقاس السطر الأصلي (41px)`,
      m.totalRows === 8 && m.visibleFull === 6 && m.rowH.every(x => x === 41),
      { visibleFull: m.visibleFull, rowH: m.rowH, wrapH: m.wrap.h });
    check(`${label}: التمرير يبدأ بعد السطر السادس وأزرار الحفظ ظاهرة`,
      m.hasVScroll && m.footFits && m.bodyHOver <= 1,
      { scrollH: m.scrollH, clientH: m.clientH, footFits: m.footFits, bodyHOver: m.bodyHOver, bodyVScroll: m.bodyVScroll });
  }

  /* ---- 2. exact threshold: 6 -> no scroll, 7 -> scroll, 8 -> scroll to last ---- */
  win.setSize(1024, 768);
  await sleep(250);
  await js(`SamTheme.apply('dark'); 1`);
  await closeModal();
  await js(`SamDocs.openEditor(null, 'gate_in'); 1`);
  await sleep(600);
  await addLines(5); /* 6 lines */
  await sleep(300);
  const six = await js(MEASURE);
  check('6 أسطر بالضبط: لا يظهر تمرير في مربع الأسطر', !six.hasVScroll && six.visibleFull === 6,
    { scrollH: six.scrollH, clientH: six.clientH, visibleFull: six.visibleFull, totalRows: six.totalRows });
  await addLines(1); /* 7 lines */
  await sleep(300);
  const seven = await js(MEASURE);
  check('السطر السابع: يبدأ التمرير داخل المربع', seven.hasVScroll && seven.visibleFull === 6,
    { scrollH: seven.scrollH, clientH: seven.clientH, visibleFull: seven.visibleFull });
  await addLines(1); /* 8 lines */
  await sleep(300);
  await js(`(() => { const w=document.querySelector('.modal.editor .lines-wrap'); w.scrollTop = w.scrollHeight; return 1; })()`);
  await sleep(200);
  const bottom = await js(`(() => { const w=document.querySelector('.modal.editor .lines-wrap'); const rows=[...w.querySelectorAll('tbody tr')]; const last=rows[rows.length-1].getBoundingClientRect(); const wr=w.getBoundingClientRect(); return { scrollTop:Math.round(w.scrollTop), lastVisible: last.top >= wr.top && last.bottom <= wr.bottom + 1 }; })()`);
  check('التمرير يوصل إلى آخر سطر عند زيادة الأسطر', bottom.scrollTop > 0 && bottom.lastVisible, bottom);

  /* ---- 3. a real saved document with 27 lines at 1024x768 dark ---- */
  await closeModal();
  await js(`SamDocs.openEditor(250); 1`);
  await sleep(1100);
  const real = await js(MEASURE);
  await shot('02-real27-dark-1024');
  check('مستند حقيقي بـ 27 سطراً: 6 أسطر ظاهرة بمقاسها الأصلي، تمرير، وأزرار متاحة',
    real.totalRows === 27 && real.visibleFull === 6 && real.hasVScroll && real.footFits && real.bodyHOver <= 1,
    { totalRows: real.totalRows, visibleFull: real.visibleFull, rowH: real.rowH, scrollH: real.scrollH, clientH: real.clientH, footFits: real.footFits, bodyH: real.bodyH, bodyOverH: real.bodyOverH, headH: real.headH, footH: real.footH, wrapH: real.wrap.h, addRowVisible: real.addRowVisible });
}).catch((e) => { console.error('UNHANDLED', e && e.stack ? e.stack : e); fail++; })
  .finally(async () => {
    try { if (win) win.destroy(); } catch (e) {}
    try { dbMod.close(); } catch (e) {}
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
    console.log(`\n==== ${pass} passed, ${fail} failed ====`);
    app.exit(fail ? 1 : 0);
  });
