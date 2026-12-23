/* SAM V33 — theme (light / dark) -----------------------------------------
   The light look is the original SAM theme. Dark mode is a professional
   navy/charcoal skin activated by <html data-theme="dark"> and css/dark.css.
   The choice is remembered locally. Print/export always stays light (print.css
   and the print host force light colours). */
(function (global) {
  'use strict';
  const KEY = 'sam.theme';
  const html = () => document.documentElement;
  const read = () => { try { return localStorage.getItem(KEY) || 'light'; } catch (e) { return 'light'; } };
  const isDark = () => html().dataset.theme === 'dark';

  function apply(mode, opts) {
    const dark = mode === 'dark';
    html().dataset.theme = dark ? 'dark' : 'light';
    html().style.colorScheme = dark ? 'dark' : 'light';
    // Swap the brand mark: SAM bottle in light, سام ghost logo in dark.
    const ghost = 'assets/img/sam-ghost-icon.png';
    const lightLogo = 'assets/img/icon.png';
    document.querySelectorAll('[data-theme-logo]').forEach((img) => {
      img.src = dark ? (img.dataset.darkSrc || ghost) : (img.dataset.lightSrc || lightLogo);
    });
    // The big login/intro bottle keeps its bottle in light, but in dark mode
    // shows the ghost SAM mark (the user's name/logo).
    document.querySelectorAll('[data-theme-hero]').forEach((img) => {
      img.src = dark ? (img.dataset.darkSrc || 'assets/img/sam-ghost-logo.jpg')
                      : (img.dataset.lightSrc || 'assets/img/bottle.png');
    });
    try { localStorage.setItem(KEY, dark ? 'dark' : 'light'); } catch (e) {}
    syncButtons();
    if (!opts || !opts.silent) {
      try { document.dispatchEvent(new CustomEvent('sam-theme-change', { detail: { dark } })); } catch (e) {}
    }
  }

  function syncButtons() {
    const dark = isDark();
    const btn = document.getElementById('btnToggleTheme');
    const txt = document.getElementById('btnToggleThemeTxt');
    if (txt) txt.textContent = dark ? 'الوضع الفاتح' : 'الوضع الداكن';
    if (btn) {
      btn.title = dark ? 'العودة للوضع الفاتح' : 'تفعيل الوضع الداكن';
      const use = btn.querySelector('use');
      if (use) use.setAttribute('href', dark ? '#i-sun' : '#i-moon');
      const tile = btn.querySelector('.t3d');
      if (tile) {
        tile.classList.toggle('tone-warn', dark);
        tile.classList.toggle('tone-info', !dark);
      }
    }
  }

  function toggle() { apply(isDark() ? 'light' : 'dark'); return isDark(); }
  function init() { apply(read(), { silent: true }); }

  global.SamTheme = { init, apply, toggle, isDark, syncButtons };
  // Apply as early as possible to avoid a flash.
  try { html().dataset.theme = read() === 'dark' ? 'dark' : 'light'; } catch (e) {}
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window);
