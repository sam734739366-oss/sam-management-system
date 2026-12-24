'use strict';

/**
 * tools/v34-permissions-layout-check.js — V34.2 verification on a copy of the
 * real company data:
 *  · item column and its searchable list stay bounded on 1024x768 and wide
 *    screens (the "مربع الصنف كبير جدا" report);
 *  · dark modal footers no longer carry the hard-coded white gradient;
 *  · «السنوات المالية» is its own permission: admin sees the page and the
 *    title-bar year selector, a user without it sees neither and the main
 *    process refuses the fiscal write operations.
 *
 * Run:
 *   $env:ELECTRON_RUN_AS_NODE='1'; .\node_modules\electron\dist\electron.exe tools\v34-permissions-layout-check.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v34-perms-layout-${process.pid}`);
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

app.whenReady().then(async () => {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });
  dbMod.init(DATA);
  session.ensureSeed();
  const admin = dbMod.getUserByUsername('admin');
  const credsAdmin = session.makeCredentials('admin123');
  dbMod.updateUser(admin.id, { username: 'admin', full_name: 'مدير النظام', role: 'admin', is_active: true,
    screens: admin.screens, perms: admin.perms }, credsAdmin);

  /* real items so the searchable list has many rows like the user's data */
  const W = dbMod.listWarehouses()[0].id;
  for (let i = 1; i <= 30; i++) {
    dbMod.addItem({ code: `T-${String(i).padStart(3, '0')}`, name: `صنف اختبار ${i} عينة طويلة الاسم`, base_unit: 'أمبول', category: 'خام' },
      [{ warehouseId: W, good: 10 + i }]);
  }

  /* a normal user with every screen EXCEPT fiscal */
  const withoutFiscal = dbMod.ALL_SCREENS.filter((s) => s !== 'fiscal');
  dbMod.addUser({ username: 'tester', full_name: 'مستخدم اختبار', role: 'user',
    screens: withoutFiscal, perms: { view: true, add: true, edit: true, delete: false } },
  session.makeCredentials('pass1234'));

  win = new BrowserWindow({
    width: 1024, height: 768, show: false, frame: false,
    webPreferences: {
      preload: path.join(ROOT, 'src', 'main', 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  await win.loadFile(path.join(RENDERER, 'login.html'));
  await js(`sessionStorage.setItem('sam.justLoggedIn','1'); 1`);
  await js(`sam.auth.login('admin','admin123'); 1`);
  await sleep(2400);

  /* ---- layout at 1024x768 ---- */
  await js(`document.querySelector('.nav-item[data-view="transactions"]').click()`); await sleep(600);
  await js(`SamDocs.openEditor(null,'sale'); 1`); await sleep(800);
  const layout1024 = await js(`(() => {
    const ed=[...document.querySelectorAll('.modal.editor')].pop();
    const q=(s)=>Math.round((ed.querySelector(s)||{getBoundingClientRect:()=>({width:0})}).getBoundingClientRect().width);
    const item=ed.querySelector('.lines-tbl .item-c .combo-input');
    if (item) item.click();
    const pop=[...document.querySelectorAll('.combo-pop')].find(p=>p.style.display==='block');
    return {itemW:q('.lines-tbl .item-h'), delW:q('.lines-tbl .del-h'), modalW:Math.round(ed.getBoundingClientRect().width),
      cols:[...ed.querySelectorAll('.lines-tbl thead th')].map(th=>[th.className,Math.round(th.getBoundingClientRect().width)]),
      popW:pop?Math.round(pop.getBoundingClientRect().width):0, popH:pop?Math.round(pop.getBoundingClientRect().height):0};
  })()`);
  check('1024x768: item column readable and delete button compact',
    layout1024.itemW >= 180 && layout1024.itemW <= 400 && layout1024.delW <= 56, layout1024);
  check('1024x768: item search list is bounded',
    layout1024.popW > 0 && layout1024.popW <= 460 && layout1024.popH <= 240, layout1024);

  /* ---- dark footer + wide screen layout ---- */
  const darkFoot = await js(`(() => {
    document.documentElement.dataset.theme='dark';
    const m=[...document.querySelectorAll('.overlay .modal')].pop();
    const f=m.querySelector('.modal-foot');
    const s=getComputedStyle(f);
    return {bgImage:s.backgroundImage, bgColor:s.backgroundColor};
  })()`);
  check('dark modal footer has no hard-coded white gradient',
    !/255,\s*255,\s*255|#fff/i.test(darkFoot.bgImage) && /#101827|#162033|16,\s*24,\s*23|22,\s*32,\s*51/i.test(darkFoot.bgImage), darkFoot);

  await js(`(()=>{const m=[...document.querySelectorAll('.overlay .modal')].pop(); const b=m&&[...m.querySelectorAll('.modal-foot .btn')].find(x=>/إلغاء/.test(x.textContent)); if(b)b.click(); return 1;})()`);
  await sleep(250);
  win.setBounds({ x: 0, y: 0, width: 1477, height: 900 });
  await sleep(400);
  await js(`SamDocs.openEditor(null,'sale'); 1`); await sleep(800);
  const wide = await js(`(() => {
    const ed=[...document.querySelectorAll('.modal.editor')].pop();
    const q=(s)=>Math.round((ed.querySelector(s)||{getBoundingClientRect:()=>({width:0})}).getBoundingClientRect().width);
    const item=ed.querySelector('.lines-tbl .item-c .combo-input');
    if (item) item.click();
    const pop=[...document.querySelectorAll('.combo-pop')].find(p=>p.style.display==='block');
    return {itemW:q('.lines-tbl .item-h'), delW:q('.lines-tbl .del-h'), modalW:Math.round(ed.getBoundingClientRect().width),
      popW:pop?Math.round(pop.getBoundingClientRect().width):0, popH:pop?Math.round(pop.getBoundingClientRect().height):0};
  })()`);
  check('1477x900: item column does not swallow the table',
    wide.itemW >= 180 && wide.itemW <= 400, wide);
  check('1477x900: item search list stays compact',
    wide.popW <= 460 && wide.popH <= 240, wide);

  /* ---- admin sees fiscal nav + year selector ---- */
  const adminFiscal = await js(`(() => ({
    nav: getComputedStyle(document.querySelector('.nav-item[data-view="fiscal"]')).display,
    year: getComputedStyle(document.getElementById('tbYearWrap')).display
  }))()`);
  check('admin sees the fiscal page and the year selector',
    adminFiscal.nav !== 'none' && adminFiscal.year !== 'none', adminFiscal);

  /* ---- restricted user ---- */
  await win.loadFile(path.join(RENDERER, 'login.html'));
  await js(`sessionStorage.setItem('sam.justLoggedIn','1'); 1`);
  await js(`sam.auth.login('tester','pass1234'); 1`);
  await sleep(400);
  await win.loadFile(path.join(RENDERER, 'app.html'));
  await sleep(2200);
  const userFiscal = await js(`(() => ({
    nav: getComputedStyle(document.querySelector('.nav-item[data-view="fiscal"]')).display,
    year: getComputedStyle(document.getElementById('tbYearWrap')).display,
    canFiscal: SamSession.can('fiscal','view'),
    canReports: SamSession.can('reports','view'),
    went: go('fiscal')
  }))()`);
  check('user without fiscal permission sees neither the page nor the year selector',
    userFiscal.nav === 'none' && userFiscal.year === 'none'
    && userFiscal.canFiscal === false && userFiscal.canReports === true && userFiscal.went === false, userFiscal);

  const denied = await js(`(async () => {
    const out = {};
    for (const op of ['fiscalYearRollover','fiscalYearDelete','fiscalYearSave','fiscalStocktakeData']) {
      try { await SamDB.call(op, 1); out[op] = 'allowed'; }
      catch (e) { out[op] = e.denied ? 'denied' : 'other:' + e.message; }
    }
    try { await SamDB.call('fiscalYearsList'); out.fiscalYearsList = 'allowed'; }
    catch (e) { out.fiscalYearsList = 'other:' + e.message; }
    return out;
  })()`);
  check('main process refuses fiscal writes for the restricted user, reports still work',
    denied.fiscalYearRollover === 'denied' && denied.fiscalYearDelete === 'denied'
    && denied.fiscalYearSave === 'denied' && denied.fiscalStocktakeData === 'denied'
    && denied.fiscalYearsList === 'allowed', denied);
}).catch((e) => { console.error(e); fail++; process.exitCode = 1; })
  .finally(async () => {
    try { if (win) win.destroy(); } catch (e) {}
    try { dbMod.close(); } catch (e) {}
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
    console.log(`\n==== ${pass} passed, ${fail} failed ====`);
    app.exit(fail ? 1 : 0);
  });
