'use strict';

/* =====================================================================
   نافذة التحديث — opened from the update icon in the title bar.
   Shows the state, the percentage, the speed, the size and the buttons:
   فحص · تحميل · تثبيت · معاينة.
   The state itself lives in the main process (updater.js) — this window
   only reads it and paints it, so it never disagrees with the truth.
   ===================================================================== */
(function () {
  const { el, icon, esc, toast } = SamUI;

  const STATUS = {
    idle: 'جاهز',
    checking: 'جارٍ الفحص…',
    available: 'يتوفر تحديث',
    'up-to-date': 'أحدث إصدار',
    preparing: 'جارٍ تجهيز التحميل…',
    'backing-up': 'جارٍ أخذ نسخة احتياطية…',
    downloading: 'جارٍ التحميل',
    downloaded: 'جاهز للتثبيت',
    installing: 'جارٍ التثبيت',
    error: 'خطأ',
    dev: 'وضع التطوير'
  };

  /* the phase says WHAT is happening RIGHT NOW — the badge follows it, so
     the customer never sees a key like «preparing» */
  const PHASE = {
    prepare: 'جارٍ تجهيز التحميل…',
    backup: 'جارٍ أخذ نسخة احتياطية…',
    download: 'جارٍ التحميل…'
  };

  const MB = (b) => (Number(b) || 0) / 1048576;
  const hasArabic = (s) => /[؀-ۿ]/.test(String(s || ''));

  let current = null;

  /* =====================================================================
     V33.12 — the bar INSIDE the program + the install fade.
     The customer asked: the bar must appear inside the program showing
     the fill and the percentage until the download completes, and at
     install time the program itself must fade away spectacularly
     BEFORE the installer starts.
     Two pieces, both driven by the same main-process state:
       1. a floating HUD pinned above the status bar — it follows the
          download wherever the user is in the program, and offers the
          next step (open / install / retry) without hunting for it;
       2. the install veil — the whole app blurs and dissolves under a
          glowing overlay, and only then is `update:install` called.
     ===================================================================== */
  let hudEl = null;
  let hudLast = { status: 'idle' };
  let hudDismissedFor = '';
  let veilEl = null;
  let veilBusy = false;

  function hudKey(s) {
    return `${(s && s.status) || 'idle'}:${(s && s.version) || ''}`;
  }

  function ensureHud() {
    if (hudEl) return hudEl;
    hudEl = el('div', 'upd-hud');
    hudEl.innerHTML = `
      <div class="upd-hud-row">
        <span class="upd-hud-ic">${icon('i-update')}</span>
        <div class="upd-hud-main">
          <div class="upd-hud-top"><span class="upd-hud-label" id="hudLabel">جارٍ العمل…</span><b class="upd-hud-pct" id="hudPct">0%</b></div>
          <div class="upd-track upd-hud-track"><div class="upd-fill" id="hudFill"></div></div>
          <div class="upd-meta upd-hud-meta"><span id="hudSize">0.0 / 0.0 MB</span><span id="hudSpeed">— MB/ث</span></div>
        </div>
        <div class="upd-hud-actions">
          <button type="button" class="btn btn-gold upd-hud-act hidden" id="hudAct"></button>
          <button type="button" class="upd-hud-x t3d xs" id="hudClose" title="إخفاء">✕</button>
        </div>
      </div>`;
    document.body.appendChild(hudEl);
    hudEl.querySelector('#hudClose').addEventListener('click', () => {
      hudDismissedFor = hudKey(hudLast);
      hudEl.classList.remove('on');
    });
    hudEl.querySelector('#hudAct').addEventListener('click', () => {
      const st = hudLast.status || 'idle';
      if (st === 'downloaded') { installWithEffect(); return; }
      if (st === 'error') {
        /* retry whichever step failed: with a version known it is the
           download, otherwise a fresh check */
        const go = hudLast.version ? sam.update.download() : sam.update.check();
        Promise.resolve(go).catch(() => {});
        return;
      }
      open();
    });
    return hudEl;
  }

  function paintHud(s) {
    s = s || hudLast;
    const st = s.status || 'idle';
    hudLast = s;
    if (st === 'installing') {
      /* install started from anywhere (settings button, this HUD…):
         the fade must follow */
      showInstallVeil(s.version);
      return;
    }
    const hud = ensureHud();
    const showStatuses = ['checking', 'available', 'downloading', 'downloaded', 'error'];
    if (!showStatuses.includes(st) || hudDismissedFor === hudKey(s)) {
      hud.classList.remove('on');
      return;
    }
    const pct = Math.max(0, Math.min(100, Number(s.percent) || 0));
    const label = (s.phase && PHASE[s.phase]) || s.message || STATUS[st] || 'جارٍ العمل…';
    hud.querySelector('#hudLabel').textContent = st === 'available'
      ? `يتوفر تحديث جديد v${s.version || ''}`
      : st === 'downloaded'
        ? `اكتمل التحميل — الإصدار v${s.version || ''} جاهز للتثبيت`
        : label;
    hud.querySelector('#hudPct').textContent = `${Math.round(pct)}%`;
    const fill = hud.querySelector('#hudFill');
    fill.style.width = `${pct}%`;
    hud.querySelector('#hudSize').textContent = `${MB(s.transferred).toFixed(1)} / ${MB(s.total).toFixed(1)} MB`;
    hud.querySelector('#hudSpeed').textContent = s.speed ? `${MB(s.speed).toFixed(2)} MB/ث` : '— MB/ث';
    hud.classList.toggle('is-busy', st === 'downloading' && s.phase === 'download');
    hud.classList.toggle('checking', st === 'checking' || (st === 'downloading' && s.phase !== 'download'));
    hud.classList.toggle('done', st === 'downloaded');
    hud.classList.toggle('err', st === 'error');
    /* during the download there is no close: the bar stays until the
       file is down (a second press on the window button reports it) */
    hud.querySelector('#hudClose').classList.toggle('hidden', st === 'downloading' || st === 'checking');
    const act = hud.querySelector('#hudAct');
    const actText = st === 'available' ? 'عرض التحديث'
      : st === 'downloaded' ? 'تثبيت وإعادة التشغيل'
        : st === 'error' ? 'إعادة المحاولة' : '';
    act.textContent = actText;
    act.classList.toggle('hidden', !actText);
    hud.classList.add('on');
  }

  /* ---------- the install veil: the program dissolves, then installs ---------- */
  function ensureVeil(version) {
    if (veilEl) return veilEl;
    veilEl = el('div', 'upi-veil');
    veilEl.innerHTML = `
      <div class="upi-wisps" aria-hidden="true"></div>
      <div class="upi-card">
        <div class="upi-logo">
          <img class="upi-ghost" src="assets/img/sam-ghost-logo.jpg" alt="" />
          <img class="upi-icon" src="assets/img/icon.png" alt="" />
        </div>
        <h2>جارٍ تثبيت التحديث</h2>
        <p class="upi-ver" id="upiVer"></p>
        <div class="upd-track upi-track"><div class="upd-fill" style="width:100%"></div></div>
        <p class="upi-sub">يتلاشى البرنامج الآن… ثم يبدأ تثبيت التحديث وتُعاد تشغيله تلقائياً</p>
      </div>`;
    const wisps = veilEl.querySelector('.upi-wisps');
    const colours = ['#8b5cf6', '#22d3ee', '#f59e0b', '#14b8a6', '#c4b5fd'];
    for (let i = 0; i < 22; i += 1) {
      const w = document.createElement('i');
      w.style.left = `${(Math.random() * 100).toFixed(1)}%`;
      w.style.setProperty('--s', `${(3 + Math.random() * 6).toFixed(1)}px`);
      w.style.setProperty('--d', `${(Math.random() * 2.2).toFixed(2)}s`);
      w.style.setProperty('--t', `${(2.6 + Math.random() * 2.2).toFixed(2)}s`);
      w.style.background = colours[i % colours.length];
      wisps.appendChild(w);
    }
    document.body.appendChild(veilEl);
    return veilEl;
  }

  function showInstallVeil(version) {
    const veil = ensureVeil();
    const v = veil.querySelector('#upiVer');
    if (v) v.textContent = version ? `الإصدار v${version}` : '';
    document.documentElement.classList.add('sam-installing');
    requestAnimationFrame(() => requestAnimationFrame(() => veil.classList.add('on')));
    if (window.SamSound) {
      try { window.SamSound.ok(); } catch (e) { /* optional */ }
    }
    return veil;
  }

  function stopInstallVeil() {
    document.documentElement.classList.remove('sam-installing');
    if (veilEl) {
      veilEl.classList.remove('on');
      const dead = veilEl;
      veilEl = null;
      setTimeout(() => dead.remove(), 1000);
    }
    veilBusy = false;
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * The full ceremony: fade the whole program away FIRST (2.3s), and
   * only then ask the main process to install. If the install is
   * refused (dev mode / error) the program fades back in and says why.
   */
  async function installWithEffect(opts) {
    if (veilBusy) return { ok: false };
    veilBusy = true;
    const version = (hudLast && hudLast.version) || (lastHudVersion()) || '';
    showInstallVeil(version || (opts && opts.version));
    await wait(2300);
    if (opts && opts.demo) return { ok: true, demo: true }; /* capture keeps it on screen */
    try {
      const r = await sam.update.install();
      const data = (r && r.ok) ? r.data : r;
      if (data && data.status === 'installing') return { ok: true }; /* the app quits from here */
      stopInstallVeil();
      toast((data && data.message) || 'التثبيت متاح في النسخة المثبتة (exe) فقط', 'bad', 5000);
      return { ok: false, data };
    } catch (e) {
      /* if the window is going away the IPC may never answer — the veil
         simply stays until the app is gone */
      stopInstallVeil();
      toast(e.message || 'تعذّر بدء التثبيت', 'bad', 5000);
      return { ok: false, error: e };
    }
  }

  function lastHudVersion() {
    return current && current.__version ? current.__version : '';
  }

  /* the HUD listens from the moment the program starts — downloads are
     followed even when no update window is open */
  try {
    if (window.sam && sam.on) sam.on('app:update-state', paintHud);
    if (window.sam && sam.update && sam.update.state) {
      Promise.resolve(sam.update.state())
        .then((r) => paintHud((r && r.ok) ? r.data : r)).catch(() => {});
    }
  } catch (e) { /* the update window itself still works without the HUD */ }

  function open() {
    if (current) current.close();

    const ov = el('div', 'overlay updwin-overlay');
    const box = el('div', 'updwin-window');

    const head = el('div', 'updwin-head');
    head.innerHTML = `${SamUI.plate('uw-badge', 'i-update', 'tone-ok', 'xl')}
      <div class="uw-txt"><h3>تحديث البرنامج</h3>
      <span>نسخة احتياطية تلقائية قبل التثبيت — بياناتك لا تُمس</span></div>`;
    const x = el('button', 'updwin-x t3d tone-adjust xs', icon('i-x'));
    x.type = 'button';
    x.title = 'إغلاق';
    head.appendChild(x);
    box.appendChild(head);

    const body = el('div', 'updwin-body');
    box.appendChild(body);

    const foot = el('div', 'updwin-foot');
    box.appendChild(foot);

    ov.appendChild(box);
    document.body.appendChild(ov);

    /* ---------- the widgets ---------- */
    const badge = el('span', 'badge gold', 'جاهز');
    const info = el('dl', 'info');
    const bar = el('div', 'upd-bar-wrap');
    bar.innerHTML = `
      <div class="upd-bar-top"><span id="uwLabel">لم يبدأ التحميل بعد</span><b id="uwPercent">0%</b></div>
      <div class="upd-track"><div class="upd-fill" id="uwFill"></div></div>
      <div class="upd-meta"><span id="uwSize">0.0 / 0.0 MB</span><span id="uwSpeed">— MB/ث</span></div>`;

    const statusRow = el('div', 'uw-status');
    statusRow.appendChild(badge);

    body.append(statusRow, info, bar);

    const btns = {};
    [['check', 'فحص التحديثات', 'i-search'], ['download', 'تحميل التحديث', 'i-download'],
     ['install', 'تثبيت وإعادة التشغيل', 'i-check'], ['simulate', 'معاينة شريط التقدم', 'i-eye']]
      .forEach(([key, label, ic]) => {
        const b = el('button', 'btn btn-ghost');
        b.type = 'button';
        b.id = 'uwBtn' + key.charAt(0).toUpperCase() + key.slice(1);
        b.dataset.kind = key;
        b.innerHTML = `${SamUI.iconTile(ic, null, 'xs')}<span class="btn-txt">${esc(label)}</span>`;
        b.addEventListener('click', () => run(key));
        btns[key] = b;
        foot.appendChild(b);
      });

    /* ---------- state painting ---------- */
    let last = { status: 'idle' };
    let meta = { info: null, feed: null };

    /** the Arabic sentence of a state — never a raw key */
    function labelOf(s) {
      const st = (s && s.status) || 'idle';
      if (s && s.phase && PHASE[s.phase]) return PHASE[s.phase];
      if (STATUS[st]) return STATUS[st];
      return hasArabic(s && s.message) ? s.message : (s && s.message) || 'جارٍ العمل…';
    }

    /* V10 — the moment the file is fully downloaded the window celebrates:
       a short burst of emerald-and-gold, a chime, then it settles. It runs
       ONCE per transition, respects reduced motion and is silent when the
       customer muted the click sounds. */
    let celebrated = false;
    function celebrate() {
      if (celebrated) return;
      celebrated = true;
      if (window.SamSound) { try { window.SamSound.ok(); } catch (e) { /* optional */ } }
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const sky = el('div', 'upd-confetti');
      const colours = ['#0f766e', '#14b8a6', '#5eead4', '#f59e0b', '#fbbf24', '#fcd34d'];
      for (let i = 0; i < 40; i += 1) {
        const bit = el('i');
        bit.style.left = `${Math.random() * 100}%`;
        bit.style.background = colours[i % colours.length];
        bit.style.animationDelay = `${Math.random() * 0.35}s`;
        bit.style.animationDuration = `${0.9 + Math.random() * 0.8}s`;
        bit.style.transform = `rotate(${Math.random() * 360}deg)`;
        sky.appendChild(bit);
      }
      ov.appendChild(sky);
      setTimeout(() => sky.remove(), 2400);
    }

    function paint(s) {
      const previous = last;
      s = s || last;
      last = s;
      const st = s.status || 'idle';
      if (st === 'downloaded' && previous.status !== 'downloaded') celebrate();
      if (st === 'error' && previous.status !== 'error') {
        /* a failed step is stated plainly — never hidden behind a moving bar */
        bar.classList.add('shake');
        setTimeout(() => bar.classList.remove('shake'), 600);
      }
      const pct = Math.max(0, Math.min(100, Number(s.percent) || 0));
      badge.textContent = labelOf(s);
      badge.className = `badge ${st === 'error' ? 'bad' : st === 'downloaded' || st === 'up-to-date' ? 'ok' : 'gold'}`;
      bar.classList.toggle('done', st === 'downloaded');
      bar.classList.toggle('err', st === 'error');
      /* the stripes move while the file is really coming down — and the bar
         breathes while the program prepares it, so it never looks frozen */
      const breathing = st === 'checking' || (st === 'downloading' && s.phase !== 'download');
      bar.classList.toggle('is-busy', st === 'downloading' && s.phase === 'download');
      bar.classList.toggle('checking', breathing);
      bar.querySelector('#uwFill').style.width = `${pct}%`;
      bar.querySelector('#uwPercent').textContent = `${pct.toFixed(1)}%`;
      bar.querySelector('#uwLabel').textContent = s.message || labelOf(s);
      bar.querySelector('#uwSize').textContent = `${MB(s.transferred).toFixed(1)} / ${MB(s.total).toFixed(1)} MB`;
      bar.querySelector('#uwSpeed').textContent = s.speed ? `${MB(s.speed).toFixed(2)} MB/ث` : '— MB/ث';

      /* the buttons follow the state — the download button NEVER vanishes
         while the customer is waiting for it */
      const busy = st === 'downloading';
      btns.download.classList.toggle('hidden', !(st === 'available' || st === 'error' || busy));
      btns.install.classList.toggle('hidden', st !== 'downloaded');
      btns.download.classList.toggle('is-busy', busy);
      const dlText = btns.download.querySelector('.btn-txt');
      if (dlText) {
        if (busy) {
          const pctText = `${Math.round(pct)}%`;
          dlText.textContent = s.phase === 'prepare' ? 'جارٍ التجهيز…'
            : s.phase === 'backup' ? 'جارٍ النسخ الاحتياطي…'
              : `جارٍ التحميل… ${pctText}`;
        } else if (st === 'error') {
          dlText.textContent = 'إعادة المحاولة';
        } else {
          dlText.textContent = 'تحميل التحديث';
        }
      }
      btns.download.title = busy ? 'اضغط لعرض نسبة التحميل الحالية' : '';
      renderInfo();
    }

    function renderInfo() {
      const rows = [
        ['الإصدار الحالي', `v${meta.info ? meta.info.version : '—'}`],
        ['الإصدار المتوفر', last.version ? `v${last.version}` : '—'],
        ['الحالة', labelOf(last)],
        ['مصدر التحديثات', meta.feed && meta.feed.provider ? `${meta.feed.provider} / ${meta.feed.owner || ''}/${meta.feed.repo || ''}` : '—']
      ];
      if (last.note) rows.push(['نسخة احتياطية', last.note]);
      info.innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
    }

    async function refresh() {
      try {
        const st = await sam.update.state();
        paint(st && st.ok ? st.data : st);
        const [info2, feed] = await Promise.all([sam.app.info(), sam.update.feed()]);
        meta = { info: info2, feed };
        btns.simulate.classList.toggle('hidden', !!info2.packaged);
        renderInfo();
      } catch (e) { toast(e.message, 'bad'); }
    }

    async function run(kind) {
      try {
        if (kind === 'check') {
          const r = await sam.update.check();
          paint(r && r.ok ? r.data : r);
          if (r && !r.ok) toast(r.error, 'bad');
          else if (r && r.data && r.data.status === 'available') toast(`يتوفر إصدار ${r.data.version}`, 'ok');
          else if (r && r.data && r.data.status === 'up-to-date') toast('أنت على أحدث إصدار', 'ok');
          return;
        }
        if (kind === 'download') {
          /* a second press must not look dead: it reports where we are */
          if (last.status === 'downloading') {
            const pct = Math.max(0, Math.min(100, Number(last.percent) || 0));
            const speed = last.speed ? ` — ${MB(last.speed).toFixed(2)} MB/ث` : '';
            toast(`التحميل جارٍ… ${pct.toFixed(0)}% (${MB(last.transferred).toFixed(1)} من ${MB(last.total).toFixed(1)} MB)${speed}`, 'ok', 4000);
            return;
          }
          const r = await sam.update.download();
          const st = (r && r.ok) ? r.data : r;
          paint(st);
          if (r && !r.ok) toast(r.error, 'bad');
          else if (st && st.status === 'error') toast(st.message || 'تعذّر تحميل التحديث', 'bad', 5000);
          return;
        }
        if (kind === 'install') { await installWithEffect(); return; }
        if (kind === 'simulate') {
          const r = await sam.update.simulate();
          if (r && r.ok === false) return toast(r.error || 'تعذّرت معاينة التحديث', 'bad');
          paint(r && r.ok ? r.data : r);
        }
      } catch (e) { toast(e.message, 'bad'); }
    }

    /* the main process pushes the state on every change */
    const off = sam.on('app:update-state', (s) => paint(s));

    function close() {
      off && off();
      document.removeEventListener('keydown', onKey, true);
      ov.remove();
      if (current === api) current = null;
    }
    function onKey(e) { if (e.key === 'Escape' && SamUI.win.isTop(ov)) close(); }

    x.addEventListener('click', close);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
    document.addEventListener('keydown', onKey, true);

    const api = { overlay: ov, close, refresh };
    current = api;
    refresh();
    return api;
  }

  window.SamUpdateWindow = {
    open,
    close() { if (current) current.close(); },
    get current() { return current; },
    /* V33.12 — shared with the settings screen + the capture harness */
    installWithEffect,
    installDemo() { return installWithEffect({ demo: true }); },
    stopInstall() { stopInstallVeil(); },
    hud: paintHud
  };
})();
