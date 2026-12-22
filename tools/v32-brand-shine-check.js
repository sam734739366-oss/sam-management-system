/**
 * tools/v32-brand-shine-check.js — V32: the program name always shines.
 *
 * The customer asked: «اريد ايضا اسم البرنامج بنفس تاثير اللمعان دائما».
 * So «SAM Management System» wears the same living beam of light as the
 * document titles — in the title bar, on the login screen and in the
 * opening animation:
 *   · the letters are painted by the gradient itself (background-clip: text);
 *   · the beam sweeps from the first letter to the last, left to right for
 *     the Latin name, in a non-stop loop (infinite, running);
 *   · it is the very same gradient and the very same docNameShine keyframes
 *     the document titles use (shared rule in theme.css);
 *   · the longer single-line title in the title bar fits the window at
 *     1440 and 1120 wide without touching the page title or overflowing;
 *   · the opening animation shows the shining «SAM» too.
 *
 * Run: .\node_modules\.bin\electron.cmd tools/v32-brand-shine-check.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, '.tmp', `v32-check-${process.pid}`);
const RENDERER = path.join(ROOT, 'src', 'renderer');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.env.SAM_DATA_DIR = DATA;

let pass = 0, fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`);
  ok ? pass++ : fail++;
}
process.on('unhandledRejection', (error) => {
  console.log('UNHANDLED: ' + (error && error.stack ? error.stack : error));
  console.log('\n==== ' + pass + ' passed, ' + (fail + 1) + ' failed ====');
  app.exit(1);
});

app.whenReady().then(async () => {
  let win, db;
  let cleaned = false;
  const errors = [];
  async function shutdown(code = 0) {
    if (cleaned) return;
    cleaned = true;
    try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) {}
    try { if (db) db.close(); } catch (e) {}
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
    console.log('\n==== ' + pass + ' passed, ' + fail + ' failed ====');
    app.exit(code);
  }

  try {
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    fs.mkdirSync(DATA, { recursive: true });
    db = require(path.join(ROOT, 'src', 'main', 'db.js'));
    const session = require(path.join(ROOT, 'src', 'main', 'session.js'));
    db.init(DATA);
    session.ensureSeed();

    require(path.join(ROOT, 'src', 'main', 'ipc-db'))();
    require(path.join(ROOT, 'src', 'main', 'ipc-auth'))(() => win);
    require(path.join(ROOT, 'src', 'main', 'ipc'))(() => win);
    win = new BrowserWindow({ width: 1440, height: 900, show: false,
      webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false } });
    win.webContents.on('console-message', (...args) => {
      const d = typeof args[0] === 'object' && args[0] ? args[0] : { level: args[1], message: args[2] };
      const level = typeof d.level === 'string' ? ({ error: 3, warning: 2 })[d.level] ?? 0 : d.level;
      if (level >= 3) errors.push(String(d.message || ''));
    });
    const js = (code) => win.webContents.executeJavaScript(code, true);

    /* the probe: computed shine facts + seeking the beam to exact moments */
    const probeSrc = `window.__v32 = {
      info(sel) {
        const el = document.querySelector(sel);
        if (!el) return null;
        const cs = getComputedStyle(el);
        const a = el.getAnimations()[0];
        const r = el.getBoundingClientRect();
        return {
          text: el.textContent.trim(),
          cls: [...el.classList],
          anim: cs.animationName, dur: cs.animationDuration, iter: cs.animationIterationCount,
          dir: cs.animationDirection, state: a ? a.playState : 'none',
          iterTiming: a && a.effect && a.effect.getTiming ? String(a.effect.getTiming().iterations) : '',
          frames: a && a.effect && a.effect.getKeyframes ? a.effect.getKeyframes().map((k) => k.backgroundPosition || k.backgroundPositionX || '') : [],
          clip: cs.webkitBackgroundClip || cs.backgroundClip, fill: cs.webkitTextFillColor,
          base: cs.getPropertyValue('--shine-base').trim(),
          img: cs.backgroundImage.slice(0, 40), size: cs.backgroundSize,
          rect: { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }
        };
      },
      seek(sel, ms) {
        const el = document.querySelector(sel);
        const a = el && el.getAnimations()[0];
        if (!a) return null;
        a.currentTime = ms;
        const cs = getComputedStyle(el);
        return { pos: cs.backgroundPositionX, at: a.currentTime, state: a.playState };
      },
      bar(sel) {
        const r = document.querySelector(sel).getBoundingClientRect();
        return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
      },
      strong() {
        const el = document.querySelector('.tb-name strong');
        const r = el.getBoundingClientRect();
        const range = document.createRange(); range.selectNodeContents(el);
        const rects = [...range.getClientRects()].filter((x) => x.width > 0);
        return { h: Math.round(r.height), lines: rects.length, scroll: el.scrollWidth, client: el.clientWidth,
          sw: Math.round(range.getBoundingClientRect().width) };
      },
      /* the beam lives on the active nav icon's ::before plate overlay */
      beamAnim(el) {
        if (!el) return null;
        const list = (el.getAnimations ? el.getAnimations({ subtree: true }) : []).concat(document.getAnimations ? document.getAnimations() : []);
        return list.find((a) => a.effect && a.effect.target === el && a.effect.pseudoElement === '::before') || null;
      },
      icon(view) {
        const item = document.querySelector('.nav-item[data-view="' + view + '"]');
        const el = item && item.querySelector('.t3d');
        if (!el) return null;
        const cs = getComputedStyle(el, '::before');
        const a = __v32.beamAnim(el);
        const r = el.getBoundingClientRect();
        return {
          view, active: item.classList.contains('active'),
          content: cs.content, anim: cs.animationName, dur: cs.animationDuration, iter: cs.animationIterationCount,
          dir: cs.animationDirection, state: a ? a.playState : 'none', pos: cs.backgroundPositionX,
          size: cs.backgroundSize, img: cs.backgroundImage.slice(0, 60), radius: cs.borderRadius, pe: cs.pointerEvents,
          frames: a && a.effect && a.effect.getKeyframes ? a.effect.getKeyframes().map((k) => k.backgroundPosition || k.backgroundPositionX || '') : [],
          iterTiming: a && a.effect && a.effect.getTiming ? String(a.effect.getTiming().iterations) : '',
          rect: { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) }
        };
      },
      seekIcon(view, ms) {
        const el = document.querySelector('.nav-item[data-view="' + view + '"] .t3d');
        const a = __v32.beamAnim(el);
        if (!a) return null;
        a.currentTime = ms;
        return { pos: getComputedStyle(el, '::before').backgroundPositionX, at: a.currentTime, state: a.playState };
      }
    }; true;`;

    /* ---------------- 1. login screen: the program name shines ---------------- */
    await win.loadFile(path.join(RENDERER, 'login.html'));
    await sleep(900);
    await js(probeSrc);
    const login = await js(`(async () => {
      const h1 = __v32.info('.lc-word h1');
      const p = __v32.info('.lc-word p');
      const seek = (sel) => [0, 600, 1800].map((ms) => __v32.seek(sel, ms).pos);
      const card = __v32.bar('.login-card');
      const bottle = __v32.bar('.lc-bottle');
      const out = { h1, p, h1Pos: seek('.lc-word h1'), pPos: seek('.lc-word p'), card, bottle };
      __v32.seek('.lc-word h1', 600); __v32.seek('.lc-word p', 600);
      return out;
    })()`);
    check('شاشة الدخول: «SAM» تحمل كلاس اللمعان وتلمع بلا توقف',
      login.h1 && login.h1.cls.includes('brand-shine') && login.h1.text === 'SAM' &&
      login.h1.anim === 'docNameShine' && login.h1.iter === 'infinite' && login.h1.state === 'running' && login.h1.dur === '2.4s',
      login.h1);
    check('شاشة الدخول: «Management System» تلمع بنفس التأثير',
      login.p && login.p.cls.includes('brand-shine') && login.p.text === 'Management System' &&
      login.p.anim === 'docNameShine' && login.p.iter === 'infinite' && login.p.state === 'running',
      login.p);
    check('شاشة الدخول: الضوء يُرسم على الحروف (background-clip: text) بلون البرنامج',
      /text/.test(login.h1.clip || '') && /rgba\(0, 0, 0, 0\)|transparent/.test(login.h1.fill || '') &&
      /text/.test(login.p.clip || '') && /rgba\(0, 0, 0, 0\)|transparent/.test(login.p.fill || '') &&
      login.h1.base === '#0f766e' && login.p.base === '#334155',
      { h1: { clip: login.h1.clip, fill: login.h1.fill, base: login.h1.base }, p: { clip: login.p.clip, fill: login.p.fill, base: login.p.base } });
    check('شاشة الدخول: شعاع الضوء يتحرك من أول حرف إلى آخر حرف (يسار ← يمين)',
      login.h1.dir === 'reverse' && login.p.dir === 'reverse' &&
      login.h1Pos.join('|') === '100%|75%|25%' && login.pPos.join('|') === '100%|75%|25%' &&
      login.h1.frames.join('|') === '0%|100%',
      { h1Dir: login.h1.dir, pDir: login.p.dir, h1Pos: login.h1Pos, pPos: login.pPos, frames: login.h1.frames });
    check('شاشة الدخول: الاسم كامل ومرئي داخل البطاقة بجانب الزجاجة',
      login.h1.rect.l >= login.card.l && login.h1.rect.r <= login.bottle.l + 1 && login.h1.rect.w >= 150 && login.p.rect.w >= 150,
      { h1: login.h1.rect, p: login.p.rect, bottle: login.bottle, card: login.card });

    /* ---------------- 2. log in → the title bar carries the shining name ---------------- */
    await js(`sam.auth.login('admin','admin123')`);
    await sleep(3600);
    await js(probeSrc);
    const bar = await js(`(() => {
      const name = __v32.info('.tb-name strong');
      const pos = [0, 600, 1800].map((ms) => __v32.seek('.tb-name strong', ms).pos);
      __v32.seek('.tb-name strong', 600);
      const brand = __v32.bar('.tb-brand'), title = __v32.bar('.tb-title'), ver = __v32.bar('.tb-ver'), barR = __v32.bar('.titlebar');
      const s = __v32.strong();
      const oldSpan = document.querySelectorAll('.tb-name span').length;
      return { name, pos, brand, title, ver, bar: barR, s, oldSpan, vw: innerWidth };
    })()`);
    check('شريط العنوان: الاسم الكامل «SAM Management System» في سطر واحد يلمع دائماً',
      bar.name && bar.name.text === 'SAM Management System' && bar.name.cls.includes('brand-shine') &&
      bar.name.anim === 'docNameShine' && bar.name.iter === 'infinite' && bar.name.state === 'running' && bar.name.dur === '2.4s' && bar.oldSpan === 0,
      bar.name);
    check('شريط العنوان: نفس التدرج ونفس حركة عناوين المستندات (docNameShine)',
      bar.name.frames.join('|') === '0%|100%' && bar.name.size === '250% 100%' && /text/.test(bar.name.clip || '') &&
      /rgba\(0, 0, 0, 0\)|transparent/.test(bar.name.fill || '') && bar.name.base === '#0f766e' && /linear-gradient/.test(bar.name.img || ''),
      { frames: bar.name.frames, size: bar.name.size, clip: bar.name.clip, fill: bar.name.fill, base: bar.name.base });
    check('شريط العنوان: الضوء يمرّ من أول حرف (S) إلى آخر حرف (m) بلا توقف',
      bar.name.dir === 'reverse' && bar.pos.join('|') === '100%|75%|25%',
      { dir: bar.name.dir, pos: bar.pos });
    check('شريط العنوان 1440: الاسم في سطر واحد ولا يلمس عنوان الصفحة ولا يفيض',
      bar.s.lines === 1 && bar.s.h <= 26 && bar.brand.l >= bar.title.r - 1 && bar.title.w > 120 &&
      bar.brand.r <= bar.vw && bar.ver.w > 20 && bar.name.rect.t >= bar.bar.t && bar.name.rect.b <= bar.bar.b,
      { lines: bar.s.lines, h: bar.s.h, brand: bar.brand, title: bar.title, ver: bar.ver, bar: bar.bar, vw: bar.vw });

    /* the tightest window the program allows: 1120 wide */
    win.setContentSize(1120, 680);
    await sleep(600);
    const narrow = await js(`(() => {
      const name = __v32.info('.tb-name strong');
      const brand = __v32.bar('.tb-brand'), title = __v32.bar('.tb-title'), ver = __v32.bar('.tb-ver'), barR = __v32.bar('.titlebar');
      const s = __v32.strong();
      const tbTitle = document.getElementById('tbTitle');
      return { name, brand, title, ver, bar: barR, s, vw: innerWidth,
        titleClipped: tbTitle.scrollWidth > tbTitle.clientWidth + 1,
        titleText: tbTitle.textContent };
    })()`);
    check('شريط العنوان 1120: الاسم يلمع في سطر واحد ولا يزاحم عنوان الصفحة',
      narrow.name && narrow.name.anim === 'docNameShine' && narrow.s.lines === 1 && narrow.brand.l >= narrow.title.r - 1 &&
      narrow.brand.r <= narrow.vw && narrow.title.w >= 80 && !narrow.titleClipped,
      { lines: narrow.s.lines, brand: narrow.brand, title: narrow.title, vw: narrow.vw, titleClipped: narrow.titleClipped, titleText: narrow.titleText });
    win.setContentSize(1440, 900);
    await sleep(500);

    /* ---------------- 3. the sidebar icon of the open page shines too ---------------- */
    const dash = await js(`(() => {
      const info = __v32.icon('dashboard');
      const other = __v32.icon('transactions');
      const pos = [0, 600, 1800].map((ms) => __v32.seekIcon('dashboard', ms).pos);
      __v32.seekIcon('dashboard', 600);
      return { info, other, pos, activeCount: document.querySelectorAll('.nav-item.active').length,
        all: document.querySelectorAll('.nav-item').length };
    })()`);
    check('القائمة الجانبية: أيقونة الصفحة المفتوحة (لوحة التحكم) تلمع بلا توقف بنفس docNameShine',
      dash.info && dash.info.active && dash.info.content !== 'none' && dash.info.anim === 'docNameShine' &&
      dash.info.dur === '2.4s' && dash.info.iter === 'infinite' && dash.info.iterTiming === 'Infinity' && dash.info.state === 'running' &&
      dash.activeCount === 1 && dash.all === 11,
      { info: dash.info, activeCount: dash.activeCount, all: dash.all });
    check('القائمة الجانبية: اللمعان غلاف ضوء أبيض على لوحة الأيقونة الملوّنة (نفس شكل التدرّج)',
      dash.info && /linear-gradient\(100deg/.test(dash.info.img) && /rgba\(255, 255, 255/.test(dash.info.img) &&
      dash.info.size === '250% 100%' && dash.info.radius === '8px' && dash.info.pe === 'none' &&
      dash.info.rect.w === 25 && dash.info.rect.h === 25,
      { img: dash.info && dash.info.img, size: dash.info && dash.info.size, radius: dash.info && dash.info.radius, rect: dash.info && dash.info.rect });
    check('القائمة الجانبية: الضوء يمرّ على الأيقونة من أولها إلى آخرها (يسار ← يمين) بلا توقف',
      dash.info && dash.info.dir === 'reverse' && dash.info.frames.join('|') === '0%|100%' &&
      dash.pos.join('|') === '100%|75%|25%',
      { dir: dash.info && dash.info.dir, frames: dash.info && dash.info.frames, pos: dash.pos });
    check('القائمة الجانبية: الأيقونات غير المفتوحة لا تلمع (الضوء للأيقونة النشطة فقط)',
      dash.other && !dash.other.active && dash.other.anim === 'none' && dash.other.content === 'none' && dash.other.state === 'none',
      dash.other && { view: dash.other.view, active: dash.other.active, anim: dash.other.anim, content: dash.other.content });

    /* every icon the user enters from the right-hand list wears the light */
    const navViews = await js(`[...document.querySelectorAll('.nav-item')].map((b) => ({ view: b.dataset.view, label: b.querySelector('.btn-txt') ? b.querySelector('.btn-txt').textContent.trim() : '' }))`);
    const navResults = [];
    for (const nv of navViews) {
      await js(`(() => { const b = document.querySelector('.nav-item[data-view="${nv.view}"]'); b.click(); return 1; })()`);
      await sleep(420);
      const r = await js(`(() => {
        const info = __v32.icon('${nv.view}');
        const shining = [...document.querySelectorAll('.nav-item.active')].map((b) => b.dataset.view);
        const anyOther = [...document.querySelectorAll('.nav-item:not(.active) .t3d')].filter((el) => getComputedStyle(el, '::before').animationName === 'docNameShine').length;
        const pos = [0, 600, 1800].map((ms) => __v32.seekIcon('${nv.view}', ms).pos);
        __v32.seekIcon('${nv.view}', 600);
        return { info, shining, anyOther, pos, activeCount: document.querySelectorAll('.nav-item.active').length,
          title: document.getElementById('tbTitle').textContent };
      })()`);
      navResults.push({ ...nv, ...r });
    }
    const navOk = navResults.every((r) => r.info && r.info.active && r.info.anim === 'docNameShine' && r.info.iter === 'infinite' &&
      r.info.state === 'running' && r.info.dir === 'reverse' && r.info.content !== 'none' &&
      r.pos.join('|') === '100%|75%|25%' && r.activeCount === 1 && r.shining.length === 1 && r.shining[0] === r.view && r.anyOther === 0);
    check('القائمة الجانبية: كل أيقونة تنتقل إليها (11 صفحة: العمليات، التقارير، الإعدادات...) ينتقل إليها اللمعان فوراً',
      navOk,
      navResults.map((r) => ({ view: r.view, label: r.label, anim: r.info && r.info.anim, state: r.info && r.info.state, dir: r.info && r.info.dir, pos: r.pos, title: r.title })));
    const tx = navResults.find((r) => r.view === 'transactions');
    check('القائمة الجانبية: صفحة «العمليات» تلمع أيقونتها وعنوانها هو العمليات', tx && tx.info.anim === 'docNameShine' && tx.pos.join('|') === '100%|75%|25%' && /العمليات/.test(tx.title),
      tx && { label: tx.label, title: tx.title, anim: tx.info.anim });
    const rp = navResults.find((r) => r.view === 'reports');
    check('القائمة الجانبية: صفحة «التقارير» تلمع أيقونتها وعنوانها هو تقارير المستندات', rp && rp.info.anim === 'docNameShine' && rp.pos.join('|') === '100%|75%|25%' && /تقارير/.test(rp.title),
      rp && { label: rp.label, title: rp.title, anim: rp.info.anim });
    /* back to the dashboard so the narrow title-bar check below measures its title */
    await js(`(() => { document.querySelector('.nav-item[data-view="dashboard"]').click(); return 1; })()`);
    await sleep(700);
    const back = await js(`(() => ({ dash: __v32.icon('dashboard'), reports: __v32.icon('reports'), activeCount: document.querySelectorAll('.nav-item.active').length }))()`);
    check('القائمة الجانبية: العودة إلى لوحة التحكم تُرجع اللمعان إلى أيقونتها وتطفئ أيقونة التقارير',
      back.dash.active && back.dash.anim === 'docNameShine' && back.dash.state === 'running' &&
      !back.reports.active && back.reports.anim === 'none' && back.activeCount === 1,
      { dash: { active: back.dash.active, anim: back.dash.anim, state: back.dash.state }, reports: { active: back.reports.active, anim: back.reports.anim } });

    /* ---------------- 4. the opening animation: «SAM» shines too ---------------- */
    const introPlayed = await js(`SamIntro.play({ force: true })`);
    await sleep(900);
    const intro = await js(`(() => {
      const info = __v32.info('.intro-ov .io-name');
      if (!info) return null;
      const pos = [0, 600, 1800].map((ms) => __v32.seek('.intro-ov .io-name', ms).pos);
      __v32.seek('.intro-ov .io-name', 600);
      const r = info.rect;
      return { info, pos, inView: r.l >= 0 && r.r <= innerWidth && r.t >= 0 && r.b <= innerHeight };
    })()`);
    check('مقدمة الدخول: اسم «SAM» يلمع بنفس الشعاع المتحرك من أول حرف إلى آخره',
      introPlayed === true && intro && intro.info.text === 'SAM' && intro.info.cls.includes('brand-shine') &&
      intro.info.anim === 'docNameShine' && intro.info.iter === 'infinite' && intro.info.state === 'running' &&
      intro.info.dir === 'reverse' && intro.pos.join('|') === '100%|75%|25%' && intro.info.base === '#0f766e' && intro.inView,
      intro && { text: intro.info.text, anim: intro.info.anim, dir: intro.info.dir, pos: intro.pos, base: intro.info.base, inView: intro.inView });
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); null`);
    await sleep(500);
    const introGone = await js(`!document.querySelector('.intro-ov')`);
    check('مقدمة الدخول تُغلق بلا أثر بعد انتهائها', introGone === true, introGone);

    /* ---------------- 5. the guide explains the new shine ---------------- */
    const guideSrc = fs.readFileSync(path.join(RENDERER, 'js', 'guide.js'), 'utf8');
    check('دليل الاستخدام يشرح لمعان اسم البرنامج ولمعان أيقونة الصفحة المفتوحة',
      guideSrc.includes('لمعان اسم البرنامج') && guideSrc.includes('SAM Management System') &&
      guideSrc.includes('لمعان أيقونة الصفحة المفتوحة') && guideSrc.includes('أيقونات القائمة الجانبية'));
    const themeSrc = fs.readFileSync(path.join(RENDERER, 'css', 'theme.css'), 'utf8');
    check('قاعدة اللمعان واحدة مشتركة (theme.css) لعناوين المستندات واسم البرنامج وأيقونة الصفحة',
      /\.doc-shine,\s*\.ed-name-shine,\s*\.brand-shine\s*\{/.test(themeSrc) && themeSrc.includes('@keyframes docNameShine') &&
      themeSrc.includes('.shine-ltr') && /\.nav-item\.active \.t3d::before\s*\{[^}]*animation:\s*docNameShine 2\.4s linear infinite reverse/.test(themeSrc));

    check('لا أخطاء في وحدة التحكم', errors.length === 0, errors);
    await shutdown(fail ? 1 : 0);
  } catch (error) {
    console.log('FATAL: ' + (error && error.stack ? error.stack : error));
    await shutdown(1);
  }
});
