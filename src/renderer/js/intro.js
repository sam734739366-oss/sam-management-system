'use strict';

/* =====================================================================
   Post-login transition — V2
   The intro animation moved OFF the login screen. It now runs once, in the
   app window, right after a successful login: the bottle rises, bursts into
   blue / teal / gold particles, a short success chime plays, and the
   dashboard is revealed. Whole thing is capped at ~2 seconds and skippable.
   ===================================================================== */
(function (global) {
  'use strict';

  const MAX_MS = 2000;
  const FLAG = 'sam.justLoggedIn';
  const MUTE_KEY = 'sam.muted';

  const reduced = () => {
    try { return localStorage.getItem('sam.noIntro') === '1'; } catch (e) { return false; }
  };

  let overlay = null;
  let field = null;
  let timers = [];
  let running = false;
  let finishing = false;
  let keyHandler = null;

  const isDark = () => !!(global.SamTheme && global.SamTheme.isDark()) || document.documentElement.dataset.theme === 'dark';
  const DARK_MOTES = ['violet', 'mist', 'cyan'];

  const at = (ms, fn) => timers.push(setTimeout(fn, ms));
  const clear = () => { timers.forEach(clearTimeout); timers = []; };

  /* ---------- silhouette sampling: particles inherit the bottle colours ---------- */
  function sampleBottle(img, darkMode) {
    const iw = img.naturalWidth, ih = img.naturalHeight;
    if (!iw || !ih) return [];
    const scale = 90 / iw;
    const w = Math.max(8, Math.round(iw * scale));
    const h = Math.max(8, Math.round(ih * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    const pts = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (d[i + 3] < 130) continue;
        /* the dark hero is an opaque photo: sample only its bright
           artwork, not the near-black backdrop */
        if (darkMode && Math.max(d[i], d[i + 1], d[i + 2]) < 42) continue;
        if (Math.random() > 0.4) continue;
        const r = d[i], b = d[i + 2], gg = d[i + 1];
        const max = Math.max(r, gg, b), min = Math.min(r, gg, b);
        const sat = max === 0 ? 0 : (max - min) / max;
        // brand palette only: blue / teal / gold
        let key = 'water';
        if (sat > 0.35 && b >= r) key = Math.random() < 0.55 ? 'blue' : 'cyan';
        else if (sat > 0.3 && r > b) key = 'gold';
        else if (Math.random() < 0.2) key = 'blue';
        pts.push({ nx: x / w, ny: y / h, key });
      }
    }
    return pts;
  }

  function build() {
    if (overlay) return overlay;
    const dark = !!(global.SamTheme && global.SamTheme.isDark()) || document.documentElement.dataset.theme === 'dark';
    const hero = dark ? 'assets/img/sam-ghost-logo.jpg' : 'assets/img/bottle.png';
    overlay = document.createElement('div');
    overlay.className = 'intro-ov' + (dark ? ' ghost' : '');
    overlay.innerHTML = `
      <canvas class="io-fx" id="ioFx"></canvas>
      <div class="io-stage">
        <div class="io-bottle-wrap">
          <div class="io-halo"></div>
          <img class="io-bottle" id="ioBottle" src="${hero}" data-theme-hero data-light-src="assets/img/bottle.png" data-dark-src="assets/img/sam-ghost-logo.jpg" alt="" draggable="false" />
        </div>
        <div class="io-brand" id="ioBrand">
          <div class="io-name brand-shine shine-ltr">SAM</div>
          <div class="io-sub">نظام إدارة الأصناف والمخازن والإنتاج</div>
          <div class="io-ok" id="ioOk">
            <svg class="ic" viewBox="0 0 24 24"><path d="M4 12.5 9.5 18 20 6.5"/></svg>
            <span>تم تسجيل الدخول بنجاح</span>
          </div>
        </div>
      </div>
      <button class="io-skip" id="ioSkip" type="button">تخطّي</button>`;
    document.body.appendChild(overlay);
    return overlay;
  }

  function sound(file, volume, delayMs) {
    try {
      if (localStorage.getItem(MUTE_KEY) === '1') return;
      const dark = !!(global.SamTheme && global.SamTheme.isDark()) || document.documentElement.dataset.theme === 'dark';
      if (dark) { ghostSound(file, volume, delayMs); return; }
      const a = new Audio(`assets/sfx/${file}`);
      a.volume = volume;
      if (delayMs) setTimeout(() => a.play().catch(() => {}), delayMs);
      else a.play().catch(() => {});
    } catch (e) { /* audio is never fatal */ }
  }

  // Dark-mode intro: eerie ghost ambience (no external files).
  function ghostSound(kind, volume, delayMs) {
    const run = () => {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        const ctx = new AC();
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        const master = ctx.createGain();
        master.gain.value = Math.max(0.02, Math.min(1.0, (volume || 0.3) * 1.35));
        master.connect(ctx.destination);
        const t0 = ctx.currentTime + 0.02;
        const mkNoise = (dur) => {
          const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
          const d = b.getChannelData(0);
          for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
          const s = ctx.createBufferSource(); s.buffer = b; return s;
        };
        // ghostly wind/whisper bed
        const wind = mkNoise(kind === 'explosion.wav' ? 2.8 : 2.2);
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 520; bp.Q.value = 8;
        const wg = ctx.createGain();
        wg.gain.setValueAtTime(0.0001, t0);
        wg.gain.exponentialRampToValueAtTime(kind === 'explosion.wav' ? 1.0 : 0.5, t0 + 0.25);
        wg.gain.exponentialRampToValueAtTime(0.0001, t0 + (kind === 'explosion.wav' ? 2.4 : 1.8));
        wind.connect(bp).connect(wg).connect(master);
        wind.start(t0); wind.stop(t0 + 3);
        // dissonant moan tones
        const freqs = kind === 'explosion.wav' ? [70, 93, 111, 147] : [110, 146.8, 174.6, 220];
        freqs.forEach((f, i) => {
          const o = ctx.createOscillator(); const g = ctx.createGain();
          o.type = i % 2 ? 'sawtooth' : 'sine';
          o.frequency.setValueAtTime(f, t0);
          o.frequency.exponentialRampToValueAtTime(f * (kind === 'explosion.wav' ? 0.72 : 0.92), t0 + 1.8);
          // slow vibrato
          const lfo = ctx.createOscillator(); const lfg = ctx.createGain();
          lfo.frequency.value = 4 + i; lfg.gain.value = i === 0 ? 8 : 5;
          lfo.connect(lfg).connect(o.frequency);
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.exponentialRampToValueAtTime((kind === 'explosion.wav' ? 0.4 : 0.24) / (i + 1), t0 + 0.18 + i * 0.05);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.2);
          o.connect(g).connect(master);
          lfo.start(t0); o.start(t0);
          lfo.stop(t0 + 2.4); o.stop(t0 + 2.4);
        });
        // distant "knock" for explosion
        if (kind === 'explosion.wav') {
          [0, 0.22, 0.48].forEach((at, i) => {
            const o = ctx.createOscillator(); const g = ctx.createGain();
            o.type = 'sine'; o.frequency.setValueAtTime(90 - i * 12, t0 + at);
            o.frequency.exponentialRampToValueAtTime(35, t0 + at + 0.2);
            g.gain.setValueAtTime(0.0001, t0 + at);
            g.gain.exponentialRampToValueAtTime(0.75 - i * 0.15, t0 + at + 0.01);
            g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.28);
            o.connect(g).connect(master); o.start(t0 + at); o.stop(t0 + at + 0.35);
          });
        }
        setTimeout(() => { try { ctx.close(); } catch (e) {} }, 3200);
      } catch (e) { /* audio optional */ }
    };
    if (delayMs) setTimeout(run, delayMs); else run();
  }

  /* V33.6 — dark mode never explodes: the ghost mark sheds slow violet
     wisps that curl upward and dissolve, like breath in cold air. */
  function wispTrail(img, pts) {
    if (!field || typeof field.wisp !== 'function') return;
    const rect = img.getBoundingClientRect();
    const budget = 170;
    const step = Math.max(1, Math.round(pts.length / budget));
    const keys = ['violet', 'violet', 'mist', 'cyan'];
    for (let i = 0; i < pts.length; i += step) {
      const p = pts[i];
      field.wisp(
        rect.left + p.nx * rect.width,
        rect.top + p.ny * rect.height,
        keys[Math.floor(Math.random() * keys.length)]
      );
    }
  }

  function burst(img, pts) {
    const rect = img.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const budget = 520;
    const step = Math.max(1, Math.round(pts.length / budget));
    for (let i = 0; i < pts.length; i += step) {
      const p = pts[i];
      field.explodePoint(rect.left + p.nx * rect.width, rect.top + p.ny * rect.height, p.key);
    }
    for (let i = 0; i < 140; i++) {
      field.explodePoint(cx + (Math.random() - 0.5) * rect.width * 0.7, cy + (Math.random() - 0.5) * rect.height * 0.9);
    }
    field.ring(cx, cy, { r0: 10, vr: 1050, max: 0.7, color: global.SamPalette.blue, w: 4 });
    field.ring(cx, cy, { r0: 6, vr: 700, max: 0.95, color: global.SamPalette.gold, w: 2.6 });
  }

  function finish() {
    if (!overlay || finishing) return;
    finishing = true;
    clear();
    if (keyHandler) { document.removeEventListener('keydown', keyHandler, true); keyHandler = null; }
    overlay.classList.add('gone');
    timers.push(setTimeout(() => {
      if (field) { field.stop(); field = null; }
      if (overlay) overlay.remove();
      overlay = null;
      finishing = false;
      running = false;
    }, 330));
  }

  /**
   * @param {object} opts
   * @param {boolean} [opts.force] play even when the login flag is absent
   *                 (used by «إعادة عرض المقدمة» in Settings)
   */
  function play(opts = {}) {
    if (running) return false;
    if (!opts.force && (reduced() || global.__SAM_NO_INTRO__)) return false;
    if (!opts.force) {
      let seen = false;
      try { seen = sessionStorage.getItem(FLAG) === '1'; sessionStorage.removeItem(FLAG); } catch (e) { seen = false; }
      if (!seen) return false;
    }
    running = true;
    finishing = false;

    const node = build();
    const darkNow = isDark();
    const img = node.querySelector('#ioBottle');
    field = new global.SamParticles(node.querySelector('#ioFx'));
    field.start();
    field.setAmbient(10, darkNow ? DARK_MOTES : null);

    const skip = node.querySelector('#ioSkip');
    skip.addEventListener('click', finish);
    const onKey = (e) => { if (e.key === 'Escape') finish(); };
    keyHandler = onKey;
    document.addEventListener('keydown', onKey, true);
    at(MAX_MS + 900, () => { if (keyHandler === onKey) { document.removeEventListener('keydown', onKey, true); keyHandler = null; } });

    const start = () => {
      const dark = isDark();
      const pts = sampleBottle(img, dark);
      img.classList.add('s-in');
      at(420, () => {
        sound('explosion.wav', dark ? 0.5 : 0.42, 0);
        sound('success.wav', dark ? 0.95 : 0.9, 120);
        img.classList.remove('s-in');
        img.classList.add('s-pop');
        if (dark) {
          /* haunted reveal: wisps + fog, the image stays on screen */
          wispTrail(img, pts);
          field.setAmbient(18, DARK_MOTES);
        } else {
          burst(img, pts);
          field.setAmbient(6);
        }
        node.querySelector('#ioBrand').classList.add('show');
        at(260, () => node.querySelector('#ioOk').classList.add('show'));
      });
      // hard cap: the dashboard is never hidden for longer than the budget
      at(Math.max(0, MAX_MS - 420), () => {
        finish();
        global.SamUI && global.SamUI.bus.emit();
      });
    };

    if (img.complete && img.naturalWidth) start();
    else {
      img.addEventListener('load', start, { once: true });
      img.addEventListener('error', () => { finish(); }, { once: true });
    }
    return true;
  }

  function toggleMute() {
    const next = localStorage.getItem(MUTE_KEY) === '1' ? '0' : '1';
    localStorage.setItem(MUTE_KEY, next);
    return next === '1';
  }

  global.SamIntro = { play, toggleMute, isMuted: () => localStorage.getItem(MUTE_KEY) === '1' };
})(window);
