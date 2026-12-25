'use strict';

/**
 * tools/v34-combo-labels-check.js — V34.3 verification of the item dropdown
 * in document reports and in the smart item search (the two screenshots).
 * Uses a copy of the real company data so the actual long Arabic item names
 * are measured. Captures .tmp/combo34/*.png for visual review.
 *
 * Run: .\node_modules\electron\dist\electron.exe tools\v34-combo-labels-check.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'combo34');
const DATA = path.join(ROOT, '.tmp', 'v34-combo-data');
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

/** Measure the visible lines of every option label via DOM text ranges. */
const MEASURE = `(() => {
  const pop = [...document.querySelectorAll('.combo-pop')].find(p => p.style.display === 'block');
  if (!pop) return { missing: true };
  const r = pop.getBoundingClientRect();
  const opts = [...pop.querySelectorAll('.combo-opt')].slice(0, 12);
  const lines = [];
  let maxLines = 0, narrowestLine = 9999, brokenWords = 0;
  opts.forEach(o => {
    const label = o.querySelector('.label');
    if (!label) return;
    const txt = label.textContent;
    const range = document.createRange();
    range.selectNodeContents(label);
    const rects = [...range.getClientRects()].filter(x => x.width > 1 && x.height > 1);
    const byLine = new Map();
    [...txt].forEach((c, i) => {
      if (!/[\\p{L}\\p{N}]/u.test(c)) return;
      const cr = document.createRange();
      cr.setStart(label.firstChild, i);
      cr.setEnd(label.firstChild, i + 1);
      const box = cr.getBoundingClientRect();
      if (!box.width) return;
      const k = Math.round(box.top / 4) * 4;
      byLine.set(k, (byLine.get(k) || 0) + 1);
    });
    const counts = [...byLine.values()];
    const widths = [...byLine.keys()].map(() => 0);
    rects.forEach(x => {
      const k = Math.round(x.top / 4) * 4;
      const idx = [...byLine.keys()].indexOf(k);
      if (idx >= 0) widths[idx] = Math.max(widths[idx], x.width);
    });
    maxLines = Math.max(maxLines, counts.length);
    narrowestLine = Math.min(narrowestLine, ...counts);
    if (counts.length > 1 && counts.some(n => n < 2)) brokenWords++;
    lines.push({ txt, lineCount: counts.length, charsPerLine: counts, widths: widths.map(Math.round) });
  });
  return {
    popW: Math.round(r.width), popH: Math.round(r.height),
    inlineW: pop.style.width, cssW: getComputedStyle(pop).width, cssMaxW: getComputedStyle(pop).maxWidth,
    left: Math.round(r.left), right: Math.round(r.right),
    inView: r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight,
    opts: opts.length, maxLines, narrowestLine: Math.round(narrowestLine), brokenWords,
    sample: lines.slice(0, 4)
  };
})()`;

app.whenReady().then(async () => {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  if (!fs.existsSync(SRC)) throw new Error('missing real-data copy: ' + SRC);
  fs.copyFileSync(SRC, path.join(DATA, 'sam.db'));
  dbMod.init(DATA);
  session.ensureSeed();
  const admin = dbMod.getUserByUsername('admin');
  dbMod.updateUser(admin.id, { username: 'admin', full_name: 'مدير النظام', role: 'admin', is_active: true,
    screens: admin.screens, perms: admin.perms }, session.makeCredentials('admin123'));

  win = new BrowserWindow({
    width: 1024, height: 768, show: false, frame: false,
    webPreferences: {
      preload: path.join(ROOT, 'src', 'main', 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = (name) => win.capturePage().then((img) => fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG()));

  await win.loadFile(path.join(RENDERER, 'login.html'));
  await js(`sessionStorage.setItem('sam.justLoggedIn','1'); 1`);
  await js(`sam.auth.login('admin','admin123'); 1`);
  await sleep(4000);

  /* ---- 1. document reports item filter, dark ---- */
  await js(`(() => {
    document.documentElement.dataset.theme='dark';
    document.querySelector('.nav-item[data-view="reports"]').click(); return 1;
  })()`);
  await sleep(900);
  await js(`(() => {
    const inp = document.querySelector('#drItem .combo-input');
    if (!inp) throw new Error('drItem combo missing');
    inp.click(); return 1;
  })()`);
  await sleep(400);
  const drDark = await js(MEASURE);
  await shot('01-docreports-dark');
  check('docreports (dark): item list is wide, inside the window, no letter-by-letter lines',
    !drDark.missing && parseInt(drDark.cssW, 10) >= 360 && parseInt(drDark.cssW, 10) <= 480
    && drDark.inView && drDark.maxLines <= 2 && drDark.brokenWords === 0, drDark);
  await js(`document.body.click(); 1`); await sleep(200);

  /* ---- 2. smart item search, light ---- */
  await js(`(() => {
    document.documentElement.dataset.theme='light';
    document.querySelector('.nav-item[data-view="items"]').click(); return 1;
  })()`);
  await sleep(900);
  await js(`SamItems.smartSearch(); 1`);
  await sleep(700);
  await js(`(() => {
    const inp = document.querySelector('.overlay .modal .combo-input');
    if (!inp) throw new Error('smart search combo missing');
    inp.click(); return 1;
  })()`);
  await sleep(400);
  const smartLight = await js(MEASURE);
  await shot('02-smartsearch-light');
  check('smart search (light): item list is wide, inside the window, no letter-by-letter lines',
    !smartLight.missing && parseInt(smartLight.cssW, 10) >= 360 && parseInt(smartLight.cssW, 10) <= 480
    && smartLight.inView && smartLight.maxLines <= 2 && smartLight.brokenWords === 0, smartLight);

  /* ---- 3. smart item search, dark ---- */
  await js(`document.documentElement.dataset.theme='dark'; 1`); await sleep(250);
  const smartDark = await js(MEASURE);
  await shot('03-smartsearch-dark');
  check('smart search (dark): same readable list',
    !smartDark.missing && parseInt(smartDark.cssW, 10) >= 360 && smartDark.inView && smartDark.brokenWords === 0, smartDark);
}).catch((e) => { console.error('UNHANDLED', e && e.stack ? e.stack : e); fail++; })
  .finally(async () => {
    try { if (win) win.destroy(); } catch (e) {}
    try { dbMod.close(); } catch (e) {}
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
    console.log(`\n==== ${pass} passed, ${fail} failed ====`);
    app.exit(fail ? 1 : 0);
  });
