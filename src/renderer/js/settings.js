'use strict';

/* =====================================================================
   Settings — users & roles, local backup, Google Drive sync
   ===================================================================== */
(function () {
  const { el, icon, esc, toast, bindRow, modal, form, field, input, emptyState, toggleEmpty } = SamUI;

  const state = { users: [], meta: { screens: [], perms: [] }, backup: null, sync: null, datadir: null, cloud: null, tab: 'general' };

  /* the tabs of the screen — «الشركة» sits right after «عام» */
  const TABS = ['general', 'company', 'users', 'backup', 'data', 'update'];

  /* ---------------- tabs ---------------- */
  function showTab(tab) {
    state.tab = tab;
    TABS.forEach((t) => {
      const box = document.getElementById(`set-${t}`);
      if (box) box.classList.toggle('hidden', t !== tab);
    });
    document.querySelectorAll('#settingsTabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    if (tab === 'company') loadCompanyTab();
    if (tab === 'users') loadUsers();
    if (tab === 'backup') loadBackup();
    if (tab === 'data') loadDataTab();
    if (tab === 'update') loadUpdate();
  }

  /* =====================================================================
     V7 — the company of the customer: its name and its logo
     =====================================================================
     The tab is built here — the page itself is not touched — and it speaks
     the same language as the other tabs: the same cards, the same fields,
     the same buttons, the same foot-notes.

     The picture lives in the DATA folder (never inside the installation,
     which the installer would replace) and the setting keeps only its
     NAME — so the logo survives a restart and a reinstall.

     The program's own name and its watermark stay in the footer of every
     paper whatever the customer writes here — they never disappear.
     ===================================================================== */

  const company = {
    dirty: false,     /* the name was typed and not saved yet */
    pending: '',      /* the picture just picked (a data URL) */
    savedFile: '',    /* the name of the picture inside the data folder */
    logoUrl: ''       /* the link the preview shows */
  };

  const MIME_BY_EXT = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml'
  };
  const MAX_LOGO_BYTES = 4 * 1024 * 1024;

  const cnode = (id) => document.getElementById(id);

  /* ---------------- the tab and its panel ---------------- */
  function buildCompanyTab() {
    const tabs = document.getElementById('settingsTabs');
    const view = document.getElementById('v-settings');
    if (!tabs || !view) return;

    /* the button of the tab — right after «عام» */
    if (!tabs.querySelector('.tab[data-tab="company"]')) {
      const btn = el('button', 'tab', 'الشركة');
      btn.type = 'button';
      btn.dataset.tab = 'company';
      const general = tabs.querySelector('.tab[data-tab="general"]');
      if (general) tabs.insertBefore(btn, general.nextSibling);
      else tabs.appendChild(btn);
    }
    if (cnode('set-company')) return;          /* the panel is already there */

    /* the panel — the same cards as the other tabs */
    const panel = el('div', 'hidden');
    panel.id = 'set-company';
    panel.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <h3>بيانات الشركة</h3>
            <span class="badge accent" id="companyLogoBadge">بدون شعار</span>
          </div>
          <div class="card-body">
            <label class="field">
              <span class="field-label">
                <span class="field-ic t3d xs tone-info"><svg class="ic"><use href="#i-warehouse"/></svg></span>
                <span class="field-txt">اسم الشركة</span>
              </span>
              <input class="input" id="companyName" type="text" placeholder="مثال: مصنع الأمل للمشروبات" autocomplete="off" />
            </label>

            <div class="field" style="margin-top:14px">
              <span class="field-label">
                <span class="field-ic t3d xs tone-sreturn"><svg class="ic"><use href="#i-tag"/></svg></span>
                <span class="field-txt">شعار الشركة</span>
              </span>
              <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:2px">
                <div id="companyLogoBox" style="width:120px;height:60px;flex:none;border:1px solid var(--line);border-radius:10px;background:#ffffff;display:flex;align-items:center;justify-content:center;overflow:hidden">
                  <img id="companyLogoImg" alt="شعار الشركة" style="display:none;max-width:100%;max-height:100%;object-fit:contain" />
                  <span id="companyLogoHint" style="font-size:11px;font-weight:700;color:var(--muted-fg)">لا شعار</span>
                </div>
                <div style="display:flex;flex-direction:column;gap:8px;align-items:flex-start">
                  <button class="btn btn-primary" id="btnPickLogo" type="button"><span class="t3d xs tone-info"><svg class="ic"><use href="#i-download"/></svg></span><span class="btn-txt">اختيار صورة الشعار</span></button>
                  <button class="btn btn-ghost" id="btnRemoveLogo" type="button"><span class="t3d xs tone-adjust"><svg class="ic"><use href="#i-trash"/></svg></span><span class="btn-txt">إزالة الشعار</span></button>
                </div>
                <input type="file" id="companyLogoFile" class="hidden" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" />
              </div>
            </div>

            <div class="row-btns" style="margin-top:16px">
              <button class="btn btn-primary" id="btnSaveCompany" type="button"><span class="t3d xs tone-ok"><svg class="ic"><use href="#i-check"/></svg></span><span class="btn-txt">حفظ</span></button>
            </div>
            <p class="foot-note">يُحفظ الشعار داخل مجلد بيانات البرنامج، فيبقى بعد إعادة التشغيل. يقبل PNG و JPG و WebP و GIF و SVG — والأفضل صورة شفافة بخلفية بيضاء.</p>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <h3>خيارات التقارير</h3>
            <span class="badge">الكراتين والأكياس</span>
          </div>
          <div class="card-body">
            <label class="check-row" style="align-self:flex-start;padding-bottom:0">
              <input type="checkbox" id="showPackUnits" />
              <span>إظهار الكراتين والأكياس في التقارير</span>
            </label>
            <p class="foot-note">يظهر عمودا «الكراتين» و«الأكياس» في تقارير الجرد والإنتاج والمخازن. لا يغيّر الحساب — الوحدة الأساسية (الحبة) هي المعتمدة دائماً.</p>
          </div>
        </div>
      </div>
      <p class="foot-note">اسم البرنامج «SAM Management System» وعلامته المائية «SAM 775158678» يبقيان في ذيل كل ورقة مهما كتبت هنا — لا يختفيان أبداً.</p>`;
    view.appendChild(panel);

    /* ---- the wiring of the panel ---- */
    const nameInput = cnode('companyName');
    if (nameInput) {
      nameInput.addEventListener('input', () => { company.dirty = true; });
    }
    const fileInput = cnode('companyLogoFile');
    if (fileInput) {
      fileInput.addEventListener('change', () => {
        const f = fileInput.files && fileInput.files[0];
        onCompanyLogoChosen(f);
      });
    }
    const pick = cnode('btnPickLogo');
    if (pick) pick.addEventListener('click', pickCompanyLogo);
    const remove = cnode('btnRemoveLogo');
    if (remove) remove.addEventListener('click', removeCompanyLogo);
    const save = cnode('btnSaveCompany');
    if (save) save.addEventListener('click', saveCompany);
    const pack = cnode('showPackUnits');
    if (pack) pack.addEventListener('change', () => storePackUnits(false));
  }

  /* ---------------- the picture ---------------- */
  function mimeOfFile(file) {
    const t = String(file.type || '').toLowerCase().trim();
    if (t === 'image/jpg') return 'image/jpeg';
    if (/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(t)) return t;
    const ext = (String(file.name || '').split('.').pop() || '').toLowerCase();
    return MIME_BY_EXT[ext] || '';
  }

  /** the picture as a data URL the main process can write */
  async function fileToDataUrl(file, mime) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return `data:${mime};base64,${btoa(bin)}`;
  }

  function pickCompanyLogo() {
    const inp = cnode('companyLogoFile');
    if (!inp) return;
    inp.value = '';
    inp.click();
  }

  async function onCompanyLogoChosen(file) {
    if (!file) return;
    const mime = mimeOfFile(file);
    if (!mime) {
      toast('اختر صورة بصيغة PNG أو JPG أو WebP أو GIF أو SVG', 'bad');
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      toast('حجم الشعار كبير — اختر صورة أصغر من 4 ميجابايت', 'bad');
      return;
    }
    try {
      company.pending = await fileToDataUrl(file, mime);
      refreshCompanyLogo();
      toast('تم اختيار الشعار — اضغط «حفظ» لاعتماده', 'info');
    } catch (e) {
      toast('تعذّر قراءة الصورة', 'bad');
    }
  }

  async function removeCompanyLogo() {
    const old = company.savedFile || (window.SamCompany ? SamCompany.logoFile : '') || '';
    try {
      if (old) await sam.app.removeImage(old);
      await SamDB.call('setSetting', 'company_logo', '');
      company.pending = '';
      company.savedFile = '';
      const inp = cnode('companyLogoFile');
      if (inp) inp.value = '';
      if (window.SamCompany) await SamCompany.load();
      company.logoUrl = (window.SamCompany && SamCompany.logo) || '';
      refreshCompanyLogo();
      toast('تم إزالة الشعار', 'ok');
    } catch (e) {
      toast((e && e.message) ? e.message : 'تعذّرت إزالة الشعار', 'bad');
    }
  }

  /* ---------------- the preview ---------------- */
  function refreshCompanyLogo() {
    const img = cnode('companyLogoImg');
    const hint = cnode('companyLogoHint');
    const badge = cnode('companyLogoBadge');
    const rm = cnode('btnRemoveLogo');
    if (!img) return;
    const src = company.pending || company.logoUrl || '';
    if (src) {
      img.src = src;
      img.style.display = '';
      if (hint) hint.style.display = 'none';
    } else {
      img.removeAttribute('src');
      img.style.display = 'none';
      if (hint) { hint.style.display = ''; hint.textContent = 'لا شعار'; }
    }
    if (badge) {
      if (company.pending) { badge.textContent = 'شعار جديد — لم يُحفظ بعد'; badge.className = 'badge gold'; }
      else if (company.logoUrl) { badge.textContent = 'الشعار مضبوط'; badge.className = 'badge ok'; }
      else { badge.textContent = 'بدون شعار'; badge.className = 'badge'; }
    }
    if (rm) rm.disabled = !src && !company.savedFile;
  }

  /* ---------------- the tab ---------------- */
  async function loadCompanyTab() {
    try {
      const all = (await SamDB.call('allSettings')) || {};
      if (!company.dirty) {
        const nameInput = cnode('companyName');
        if (nameInput) nameInput.value = String(all.company_name || '');
      }
      company.savedFile = String(all.company_logo || '').trim();
      const pack = cnode('showPackUnits');
      if (pack) {
        const raw = all.show_pack_units;
        /* a missing setting means ON — the reports have always shown them */
        pack.checked = (raw === undefined || raw === null || String(raw).trim() === '')
          ? true
          : String(raw).trim() !== '0';
      }
    } catch (e) { /* the tab opens even when the read failed */ }
    try { if (window.SamCompany) await SamCompany.load(); } catch (e) { /* no settings yet */ }
    company.logoUrl = (window.SamCompany && SamCompany.logo) || '';
    refreshCompanyLogo();
  }

  /* ---------------- saving ---------------- */
  async function saveCompany() {
    const nameInput = cnode('companyName');
    const pack = cnode('showPackUnits');
    const name = ((nameInput && nameInput.value) || '').trim();
    const btn = cnode('btnSaveCompany');
    if (btn) btn.disabled = true;
    try {
      /* 1. the picture FIRST — it becomes a file in the data folder */
      let logoFile = company.savedFile || '';
      if (company.pending) {
        const r = await sam.app.saveImage({ name: 'company-logo', dataUrl: company.pending });
        if (!r || !r.ok) throw new Error((r && r.error) || 'تعذّر حفظ الشعار');
        logoFile = r.name;
        /* the old picture goes away — unless it IS the new one */
        if (company.savedFile && company.savedFile !== logoFile) {
          await sam.app.removeImage(company.savedFile);
        }
      }
      /* 2. the settings — the logo keeps only the NAME of the file */
      await SamDB.call('setSetting', 'company_name', name);
      await SamDB.call('setSetting', 'company_logo', logoFile);
      await SamDB.call('setSetting', 'show_pack_units', (pack && pack.checked) ? '1' : '0');
      /* 3. the papers and the screen pick it up at once */
      company.pending = '';
      company.dirty = false;
      company.savedFile = logoFile;
      if (window.SamCompany) await SamCompany.load();
      company.logoUrl = (window.SamCompany && SamCompany.logo) || '';
      refreshCompanyLogo();
      toast('تم حفظ بيانات الشركة', 'ok');
    } catch (e) {
      toast((e && e.message) ? e.message : 'تعذّر حفظ بيانات الشركة', 'bad');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* the switch of the reports — it keeps itself, no save needed */
  async function storePackUnits(quiet) {
    const pack = cnode('showPackUnits');
    if (!pack) return;
    try {
      await SamDB.call('setSetting', 'show_pack_units', pack.checked ? '1' : '0');
      if (!quiet) {
        toast(pack.checked
          ? 'ستظهر الكراتين والأكياس في التقارير'
          : 'ستُخفى الكراتين والأكياس من التقارير', 'ok');
      }
    } catch (e) {
      toast((e && e.message) ? e.message : 'تعذّر حفظ الخيار', 'bad');
    }
  }

  /* ---------------- users ---------------- */
  async function loadUsers() {
    try {
      const [users, meta] = await Promise.all([sam.users.list(), sam.auth.meta()]);
      if (!users.ok) return toast(users.error, 'bad');
      state.users = users.data;
      state.meta = meta.data;
      renderUsers();
    } catch (e) { toast(e.message, 'bad'); }
  }

  function renderUsers() {
    const tb = document.querySelector('#usersTbl tbody');
    tb.innerHTML = '';
    state.users.forEach((u, idx) => {
      const tr = el('tr');
      const screens = u.role === 'admin' ? 'الكل' : u.screens.map((k) => labelOf(k)).join('، ') || '—';
      const perms = u.role === 'admin' ? 'كل الصلاحيات'
        : state.meta.perms.filter((p) => u.perms[p.key]).map((p) => p.label).join('، ') || '—';
      tr.innerHTML = `
        <td class="num">${idx + 1}</td>
        <td class="mono">${esc(u.username)}</td>
        <td>${esc(u.full_name || '—')}</td>
        <td><span class="chip ${u.role === 'admin' ? 'main' : 'sub'}">${u.role === 'admin' ? 'مدير' : 'مستخدم'}</span></td>
        <td>${esc(screens)}</td>
        <td>${esc(perms)}</td>
        <td>${u.is_active ? '<span class="chip ok">نشط</span>' : '<span class="chip off">موقوف</span>'}</td>
        <td>${esc(u.last_login || '—')}</td>`;
      bindRow(tr, {
        edit: () => openUserForm(u),
        del: () => removeUser(u),
        extra: [{ label: 'إعادة تعيين كلمة المرور', icon: 'i-edit', onClick: () => openUserForm(u, true) }]
      });
      tb.appendChild(tr);
    });
    emptyState('usersEmpty', {
      icon: 'i-users',
      title: 'لا يوجد مستخدمون',
      hint: 'أضف مستخدماً وحدّد شاشاته وصلاحياته — التحقق يتم في العملية الرئيسية.'
    });
    toggleEmpty('usersEmpty', state.users.length > 0);
  }

  const labelOf = (key) => (state.meta.screens.find((s) => s.key === key) || {}).label || key;

  function openUserForm(u, passwordOnly) {
    if (passwordOnly) return resetPassword(u);

    const body = el('div');
    const grid = el('div', 'form-grid');
    const username = input({ placeholder: 'مثال: warehouse1', value: u ? u.username : '' });
    const fullName = input({ placeholder: 'الاسم الكامل', value: u ? u.full_name || '' : '' });
    const password = input({ type: 'password', placeholder: u ? 'اتركها فارغة للإبقاء عليها' : '6 أحرف على الأقل' });

    const roleBox = el('div', 'radio-row');
    [['admin', 'مدير', 'صلاحية كاملة على كل الشاشات'], ['user', 'مستخدم', 'يُقيَّد بما تحدده أدناه']].forEach(([val, label, hint]) => {
      const r = input({ type: 'radio', name: 'user-role', value: val });
      r.checked = u ? u.role === val : val === 'user';
      const l = el('label', 'radio');
      l.append(r, el('span', 'rt', label), el('em', 'hint-txt', hint));
      roleBox.appendChild(l);
    });

    const screensBox = el('div', 'perm-grid');
    state.meta.screens.forEach((s) => {
      const cb = input({ type: 'checkbox', value: s.key });
      cb.checked = u ? (u.role === 'admin' || u.screens.includes(s.key)) : false;
      const lab = el('label', 'perm-cell');
      lab.append(cb, el('span', '', esc(s.label)));
      screensBox.appendChild(lab);
    });

    const permsBox = el('div', 'perm-grid');
    const permBoxes = {};
    state.meta.perms.forEach((p) => {
      const cb = input({ type: 'checkbox', value: p.key });
      cb.checked = u ? !!u.perms[p.key] : p.key === 'view';
      permBoxes[p.key] = cb;
      const lab = el('label', 'perm-cell');
      lab.append(cb, el('span', '', esc(p.label)));
      permsBox.appendChild(lab);
    });

    const activeWrap = el('label', 'check-row');
    const active = input({ type: 'checkbox' });
    active.checked = u ? !!u.is_active : true;
    activeWrap.append(active, el('span', '', 'الحساب نشط'));

    function blockField(label, node) {
      const f = el('div', 'full field');
      f.appendChild(el('span', '', label));
      f.appendChild(node);
      return f;
    }

    grid.append(
      field('اسم المستخدم', username, '', 'i-user'),
      field('الاسم الكامل', fullName, '', 'i-user'),
      field('كلمة المرور', password, '', 'i-lock'),
      blockField('الدور', roleBox),
      blockField('الشاشات المسموحة', screensBox),
      blockField('الصلاحيات', permsBox),
      activeWrap
    );
    body.appendChild(grid);
    body.appendChild(el('p', 'foot-note', 'للمدير: كل الشاشات والصلاحيات مفعّلة تلقائياً ولا تحتاج تحديداً.'));

    form({
      title: u ? `تعديل المستخدم ${u.username}` : 'إضافة مستخدم',
      body,
      wide: true,
      submitLabel: 'حفظ المستخدم',
      async onSubmit() {
        const role = (roleBox.querySelector('input:checked') || {}).value || 'user';
        const payload = {
          id: u ? u.id : null,
          username: username.value.trim(),
          full_name: fullName.value.trim(),
          password: password.value,
          role,
          is_active: active.checked,
          screens: [...screensBox.querySelectorAll('input:checked')].map((c) => c.value),
          perms: (() => {
            const out = {};
            Object.keys(permBoxes).forEach((k) => { out[k] = permBoxes[k].checked; });
            return out;
          })()
        };
        if (!payload.username) throw new Error('اسم المستخدم مطلوب');
        if (role === 'user' && !payload.screens.length) throw new Error('حدّد شاشة واحدة على الأقل للمستخدم');
        const res = await sam.users.save(payload);
        if (!res.ok) throw new Error(res.error);
        toast(u ? `تم تحديث «${payload.username}»` : `تم إضافة المستخدم «${payload.username}»`, 'ok');
        SamUI.bus.emit();
        return res.data;
      }
    }).then((v) => { if (v) loadUsers(); });
  }

  async function resetPassword(u) {
    const body = el('div');
    const grid = el('div', 'form-grid');
    const pw = input({ type: 'password', placeholder: 'كلمة مرور جديدة — 6 أحرف على الأقل' });
    const pw2 = input({ type: 'password', placeholder: 'تأكيد كلمة المرور' });
    grid.append(field(`كلمة المرور الجديدة لـ ${u.username}`, pw, '', 'i-lock'), field('تأكيد كلمة المرور', pw2, '', 'i-lock'));
    body.appendChild(grid);
    const ok = await form({
      title: 'إعادة تعيين كلمة المرور',
      body,
      submitLabel: 'تعيين',
      async onSubmit() {
        if (pw.value !== pw2.value) throw new Error('كلمتا المرور غير متطابقتين');
        const res = await sam.users.save({
          id: u.id, username: u.username, full_name: u.full_name, role: u.role,
          screens: u.screens, perms: u.perms, is_active: u.is_active, password: pw.value
        });
        if (!res.ok) throw new Error(res.error);
        toast(`تم تعيين كلمة مرور جديدة لـ «${u.username}»`, 'ok');
        return true;
      }
    });
    if (ok) loadUsers();
  }

  async function removeUser(u) {
    const yes = await modal({
      title: 'حذف مستخدم',
      danger: true,
      body: `<p>سيُحذف حساب <b>${esc(u.username)}</b> نهائياً ولن يستطيع الدخول. السجلات التي أنشأها تبقى كما هي.</p>`,
      actions: [
        { label: 'حذف الحساب', value: 'yes', kind: 'btn-danger', icon: 'i-trash' },
        { label: 'إلغاء', value: 'cancel', kind: 'btn-ghost' }
      ]
    });
    if (yes !== 'yes') return;
    const res = await sam.users.remove(u.id);
    if (!res.ok) return toast(res.error, 'bad');
    toast(`تم حذف المستخدم «${u.username}»`, 'ok');
    loadUsers();
  }

  /* ---------------- backup ---------------- */
  async function loadBackup() {
    try {
      const [info, list] = await Promise.all([sam.sync.info(), sam.backup.list()]);
      if (!info.ok) return toast(info.error, 'bad');
      state.sync = info.data;
      document.getElementById('backupInfo').innerHTML = rows([
        ['ملف قاعدة البيانات', state.sync.dbFile],
        ['حجم الملف', `${SamDB.fmt(Math.round(state.sync.dbSize / 1024))} ك.ب`],
        ['مجلد النسخ المحلية', state.sync.backupsDir],
        ['آخر نسخة', fmtStamp(state.sync.backupLast)]
      ]);
      const tb = document.querySelector('#backupsTbl tbody');
      tb.innerHTML = '';
      (list.data || []).forEach((b) => {
        const tr = el('tr');
        tr.innerHTML = `<td>${esc(b.name)}</td><td class="num">${SamDB.fmt(Math.round(b.size / 1024))} ك.ب</td><td>${esc(b.mtime)}</td>`
          + `<td class="num"><button class="btn btn-ghost btn-sm" title="استعادة هذه النسخة">استعادة</button></td>`;
        bindRow(tr, { view: () => sam.app.openPath(b.path) });
        const btn = tr.querySelector('button');
        if (btn) {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (window.SamRestore) window.SamRestore.fromPath(b.path);
          });
        }
        tb.appendChild(tr);
      });
    } catch (e) { toast(e.message, 'bad'); }
  }

  const rows = (pairs) => pairs.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  const fmtStamp = (s) => {
    if (!s) return '—';
    const [iso, file] = s.split('|');
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? s : d.toLocaleString('ar-EG-u-nu-latn');
  };

  async function backupNow() {
    const res = await sam.backup.now();
    if (!res.ok) return toast(res.error, 'bad');
    toast('تم حفظ نسخة احتياطية محلية', 'ok');
    loadBackup();
  }
  async function backupSaveAs() {
    const res = await sam.backup.saveAs();
    if (res && res.canceled) return;
    if (!res.ok) return toast(res.error, 'bad');
    toast(`تم حفظ النسخة: ${res.data.path}`, 'ok', 5200);
    loadBackup();
  }
  /* =====================================================================
     V4 — where the data lives, and the cloud sync by e-mail alone
     ===================================================================== */

  /* ---------------- the data folder ---------------- */
  async function loadDataTab() {
    try {
      const res = await sam.datadir.info();
      if (!res.ok) return toast(res.error, 'bad');
      const d = res.data;
      state.datadir = d;
      const badge = document.getElementById('ddBadge');
      /* V9 — a folder that cannot take a write is a problem the customer
         must see, not a detail hidden in a log file */
      const blocked = d.writable === false || d.dbWritable === false;
      badge.textContent = blocked ? 'يحتاج إصلاحاً' : (d.isCustom ? 'مجلد مخصص' : 'المجلد الافتراضي');
      badge.className = `badge ${blocked ? 'bad' : (d.isCustom ? 'ok' : '')}`;
      document.getElementById('ddInfo').innerHTML = rows([
        ['مجلد البيانات', d.dir],
        ['ملف قاعدة البيانات', d.dbFile],
        ['حجم قاعدة البيانات', `${SamDB.fmt(Math.round(d.dbSize / 1024))} ك.ب`],
        ['صلاحية الكتابة', blocked ? 'لا يستطيع البرنامج الكتابة هنا — اضغط «إصلاح مجلد البيانات»' : 'سليمة — يمكن الكتابة في هذا المجلد'],
        ['المساحة الحرة', d.freeSpaceMB == null ? '—' : `${SamDB.fmt(d.freeSpaceMB)} م.ب`],
        ['الوضع', d.isCustom ? 'مجلد تختاره أنت' : 'المجلد الافتراضي للبرنامج']
      ]);
      const fix = document.getElementById('btnFixDataDir');
      if (fix) {
        fix.style.display = blocked ? '' : 'none';
      }
    } catch (e) { toast(e.message, 'bad'); }
    loadCloud();
  }

  /* ---------------- V9 — repair the read-only data folder ---------------- */
  async function repairDataDir() {
    const yes = await modal({
      title: 'إصلاح مجلد البيانات',
      body: '<p>سيتحقق البرنامج من مجلد البيانات، ويرفع علامة «للقراءة فقط» إن وُجدت.</p>'
        + '<p>إن كان المجلد نفسه لا يقبل الكتابة، ستُنسخ بياناتك إلى مجلد آخر يعمل، وتبقى النسخة الأصلية كما هي.</p>',
      actions: [
        { label: 'إصلاح الآن', value: 'yes', kind: 'btn-primary', icon: 'i-refresh' },
        { label: 'إلغاء', value: 'no', kind: 'btn-ghost' }
      ]
    });
    if (yes !== 'yes') return;
    const res = await sam.datadir.repair();
    if (!res) return;
    if (!res.ok) return toast(res.error, 'bad');
    const d = res.data || {};
    toast(d.message || 'تم إصلاح مجلد البيانات', d.relocated ? 'warn' : 'ok', 6500);
    loadDataTab();
  }

  async function pickDataDir() {
    const res = await sam.datadir.pick();
    if (!res) return;
    if (res.canceled) return;
    if (!res.ok) return toast(res.error, 'bad');
    const d = res.data || {};
    const copy = d.copy || {};
    const info = d.info || {};
    const answer = await modal({
      title: 'تم نسخ البيانات إلى المجلد الجديد',
      body: `<p>أُنسخت قاعدة البيانات إلى:</p>
        <p style="direction:ltr;text-align:start"><b>${esc(info.dir || copy.dir || '')}</b></p>
        <p>الحجم المنسوخ: <b>${SamDB.fmt(Math.round((copy.size || 0) / 1024))} ك.ب</b></p>
        <p style="margin-top:10px">النسخة القديمة بقيت كما هي في مكانها. التعديل يسري بالكامل عند إعادة تشغيل البرنامج، وبعدها كل ما تدخله يُحفظ في المجلد الجديد.</p>`,
      actions: [
        { label: 'إعادة التشغيل الآن', value: 'relaunch', kind: 'btn-primary', icon: 'i-refresh' },
        { label: 'لاحقاً', value: 'later', kind: 'btn-ghost' }
      ]
    });
    if (answer === 'relaunch') sam.app.relaunch();
    loadDataTab();
  }

  async function openDataDir() {
    const d = state.datadir;
    if (d && d.dir) sam.app.openPath(d.dir);
    else toast('لم يتم تحديد المجلد بعد', 'warn');
  }

  async function resetDataDir() {
    const yes = await modal({
      title: 'العودة إلى المجلد الافتراضي',
      danger: true,
      body: '<p>سيعيش البرنامج من جديد في مجلده الافتراضي. بياناتك الحالية تبقى في المجلد المختار كنسخة احتياطية، ولن يُحذف شيء.</p>',
      actions: [
        { label: 'العودة للمجلد الافتراضي', value: 'yes', kind: 'btn-danger', icon: 'i-refresh' },
        { label: 'إلغاء', value: 'no', kind: 'btn-ghost' }
      ]
    });
    if (yes !== 'yes') return;
    const res = await sam.datadir.reset();
    if (!res.ok) return toast(res.error, 'bad');
    toast('سيعود البرنامج إلى المجلد الافتراضي عند إعادة التشغيل', 'ok');
    loadDataTab();
  }

  async function exportDataDir() {
    const res = await sam.datadir.exportCopy();
    if (!res) return;
    if (res.canceled) return;
    if (!res.ok) return toast(res.error, 'bad');
    /* V9 — the copy is ONE self-contained file that can be carried to
       another computer and restored there. The customer must know exactly
       which file to take and what to do with it. */
    const answer = await modal({
      title: 'تم حفظ نسخة البيانات',
      body: `<p>النسخة ملف واحد مكتمل، موجود في:</p>
        <p style="direction:ltr;text-align:start"><b>${esc(res.data.path || '')}</b></p>
        <p>انقل هذا الملف إلى الجهاز الآخر (بـ USB أو سحابة)، ثم في ذلك الجهاز:</p>
        <p><b>الإعدادات ← مجلد البيانات ← «استعادة بيانات من ملف…»</b> واختر الملف نفسه.</p>
        <p style="margin-top:10px">النسخة لا تحمل علامة «للقراءة فقط»، وتُفتح على أي جهاز.</p>`,
      actions: [
        { label: 'فتح المجلد', value: 'open', kind: 'btn-ghost', icon: 'i-out' },
        { label: 'تم', value: 'ok', kind: 'btn-primary' }
      ]
    });
    if (answer === 'open') sam.app.openPath(res.data.dir || '');
  }

  /* ---------------- the cloud sync ---------------- */

  /**
   * The live note under the e-mail field: where the copy will land and
   * whether the typed address matches the account that is signed in.
   */
  function refreshCloudNote() {
    const c = state.cloud || {};
    const host = document.getElementById('cloudNote');
    if (!host) return;
    const field = document.getElementById('cloudEmail');
    const typed = ((field && field.value) || c.email || '').trim().toLowerCase();
    const clients = (c.clients || []).filter((cl) => cl.installed !== false);
    const suggested = c.suggestedClient || null;
    const target = clients.find((cl) => suggested && cl.id === suggested.id) || clients[0] || null;

    if (!target) {
      host.className = 'cloud-note';
      host.textContent = '';
      return;
    }
    if (!target.root) {
      host.className = 'cloud-note warn';
      host.textContent = `${target.label} مثبّت على الجهاز لكنه لم ينشئ مجلد التزامن بعد — افتحه مرة واحدة وسجّل الدخول بحسابك ثم عد هنا.`;
      return;
    }
    const acct = (target.account || '').toLowerCase();
    if (typed && acct && typed !== acct) {
      host.className = 'cloud-note warn';
      host.textContent = `الحساب المسجّل في ${target.label} هو «${target.account}» — سيُرفع الملف إلى هذا الحساب.`;
      return;
    }
    host.className = 'cloud-note ok';
    host.innerHTML = `ستُنسخ البيانات إلى <code>${esc(target.root)}\\SAM-Backups</code> — ويرفعها ${esc(target.label)} إلى حسابك.`;
  }

  async function loadCloud() {
    try {
      const res = await sam.cloud.status();
      if (!res.ok) return;
      const c = res.data || {};
      state.cloud = c;
      const email = document.getElementById('cloudEmail');
      const clients = c.clients || [];
      const gdrive = clients.find((cl) => cl.id === 'gdrive');

      /* the signed-in account — the user does not even have to type it */
      if (email && !email.value) {
        email.value = c.email || (gdrive && gdrive.account) || '';
        if (email.value && !email.dataset.touched) email.classList.add('is-auto');
      }
      if (email && !email.dataset.cloudBound) {
        email.dataset.cloudBound = '1';
        email.addEventListener('input', () => {
          email.dataset.touched = '1';
          email.classList.remove('is-auto');
          refreshCloudNote();
        });
      }

      /* the client the typed e-mail would use — no picking needed */
      const suggested = c.suggestedClient || null;
      const target = clients.find((cl) => suggested && cl.id === suggested.id)
        || clients.find((cl) => cl.id === 'gdrive')
        || null;

      document.getElementById('cloudInfo').innerHTML = rows([
        ['البريد المحفوظ', c.email || '—'],
        ['سيُستخدم مع بريدك', suggested ? suggested.label : (c.activeClient ? c.activeClient.label : '—')],
        ['الحساب المسجّل', (target && target.account) || c.account || '—'],
        ['مجلد النسخ', target && target.root ? target.root + '\\SAM-Backups' : '—'],
        ['آخر مزامنة', fmtStamp(c.last)],
        c.lastError ? ['آخر خطأ', c.lastError] : null
      ].filter(Boolean));

      const host = document.getElementById('cloudClients');
      host.innerHTML = '';
      const installed = clients.filter((cl) => cl.installed !== false);
      if (!installed.length) {
        const note = el('p', 'foot-note', 'لم يُعثر على Google Drive أو OneDrive أو Dropbox على هذا الجهاز. ثبّت واحداً منها وسجّل الدخول بحسابك ثم اضغط «مزامنة الآن».');
        const b = el('button', 'btn btn-primary');
        b.type = 'button';
        b.innerHTML = `${SamUI.iconTile('i-cloud', 'tone-info', 'xs')}<span class="btn-txt">تحميل Google Drive للكمبيوتر</span>`;
        b.addEventListener('click', async () => {
          const r = await sam.cloud.installPage('gdrive');
          if (r && r.ok) toast('فُتحت صفحة التحميل في المتصفح', 'ok');
        });
        host.append(note, b);
        refreshCloudNote();
        return;
      }

      /* one row per installed client — a shortcut, not a requirement */
      const list = el('div', 'row-btns');
      installed.forEach((cl) => {
        const b = el('button', 'col-check');
        b.type = 'button';
        b.innerHTML = `${SamUI.iconTile('i-cloud', cl.id === 'gdrive' ? 'tone-info' : 'tone-plain', 'xs')}<span class="btn-txt">${esc(cl.label)}${cl.account ? ` — ${esc(cl.account)}` : ''}</span>`;
        b.addEventListener('click', () => doCloudSync(cl.id));
        list.appendChild(b);
      });
      host.appendChild(list);

      /* open the folder the copies land in */
      if (target && target.root) {
        const openBtn = el('button', 'btn btn-ghost btn-sm');
        openBtn.type = 'button';
        openBtn.innerHTML = `${SamUI.iconTile('i-out', 'tone-gout', 'xs')}<span class="btn-txt">فتح مجلد النسخ</span>`;
        openBtn.addEventListener('click', () => sam.app.openPath(target.root));
        host.appendChild(openBtn);
      }

      /* the automatic backup on every start */
      const autoRow = el('label', 'check-row');
      autoRow.style.marginTop = '12px';
      const autoBox = document.createElement('input');
      autoBox.type = 'checkbox';
      autoBox.checked = c.auto !== false;
      autoBox.id = 'cloudAuto';
      autoBox.addEventListener('change', async () => {
        const r = await sam.cloud.auto(autoBox.checked);
        if (r && r.ok) toast(autoBox.checked ? 'ستتم المزامنة تلقائياً عند كل تشغيل' : 'أُوقفت المزامنة التلقائية', 'ok');
      });
      autoRow.append(autoBox, document.createTextNode('نسخة تلقائية إلى سحابتي عند كل تشغيل للبرنامج'));
      host.appendChild(autoRow);

      refreshCloudNote();
    } catch (e) { toast(e.message, 'bad'); }
  }

  async function doCloudSync(clientId) {
    const field = document.getElementById('cloudEmail');
    const email = (field.value || '').trim();
    if (!email) return toast('اكتب بريدك الإلكتروني أولاً', 'warn');
    const c = state.cloud || {};
    const clients = (c.clients || []).filter((cl) => cl.installed !== false);
    const picked = clients.find((cl) => cl.id === clientId)
      || clients.find((cl) => (cl.accounts || []).some((a) => a.toLowerCase() === email.toLowerCase()))
      || clients.find((cl) => c.suggestedClient && cl.id === c.suggestedClient.id)
      || clients[0];
    const folder = picked && picked.root ? picked.root + '\\SAM-Backups' : '';
    const ok = await modal({
      title: 'مزامنة البيانات إلى السحابة',
      body: `<p>ستُنسخ قاعدة البيانات إلى مجلد السحابة على جهازك، ويرفعها برنامج السحابة إلى حسابك.</p>
        <p style="margin-top:8px">البريد: <b>${esc(email)}</b></p>
        ${picked ? `<p style="margin-top:6px">البرنامج: <b>${esc(picked.label)}</b>${picked.account ? ` — الحساب المسجّل: <b>${esc(picked.account)}</b>` : ''}</p>` : ''}
        ${folder ? `<p style="margin-top:6px;direction:ltr;text-align:start">المجلد: <b>${esc(folder)}</b></p>` : ''}
        <p style="margin-top:8px;color:var(--muted-fg)">النسخة عملية及市场كة — بياناتك الأصلية لا تُمس.</p>`,
      actions: [
        { label: 'ابدأ المزامنة', value: 'yes', kind: 'btn-primary', icon: 'i-cloud' },
        { label: 'إلغاء', value: 'no', kind: 'btn-ghost' }
      ]
    });
    if (ok !== 'yes') return;
    const res = await sam.cloud.sync(email, clientId);
    if (!res) return;
    if (!res.ok) return toast(res.error, 'bad');
    const d = res.data || {};
    toast(`تمت المزامنة إلى ${d.folder || d.client || 'السحابة'}`, 'ok', 5200);
    if (d.warning) toast(d.warning, 'warn', 7000);
    loadCloud();
  }

  async function changeOwnPassword() {
    const body = el('div');
    const grid = el('div', 'form-grid');
    const oldPw = input({ type: 'password', placeholder: 'كلمة المرور الحالية' });
    const newPw = input({ type: 'password', placeholder: 'الجديدة — 6 أحرف على الأقل' });
    const newPw2 = input({ type: 'password', placeholder: 'تأكيد الجديدة' });
    grid.append(field('كلمة المرور الحالية', oldPw, '', 'i-lock'), field('كلمة المرور الجديدة', newPw, '', 'i-lock'), field('تأكيد الجديدة', newPw2, '', 'i-lock'));
    body.appendChild(grid);
    await form({
      title: 'تغيير كلمة مروري',
      body,
      submitLabel: 'تغيير',
      async onSubmit() {
        if (newPw.value !== newPw2.value) throw new Error('كلمتا المرور الجديدتان غير متطابقتين');
        const res = await sam.auth.changePassword(oldPw.value, newPw.value);
        if (!res.ok) throw new Error(res.error);
        toast('تم تغيير كلمة المرور', 'ok');
        return true;
      }
    });
  }

  /* ---------------- updater ---------------- */
  const UPD_STATUS = {
    idle: 'جاهز', checking: 'جارٍ الفحص…', available: 'يتوفر تحديث', 'up-to-date': 'أحدث إصدار',
    downloading: 'جارٍ التحميل', downloaded: 'جاهز للتثبيت', installing: 'جارٍ التثبيت',
    error: 'خطأ', dev: 'وضع التطوير'
  };
  const MB = (b) => SamDB.n(b) / 1048576;

  /* the safety net on the screen: if the check never comes back, the label
     says so instead of searching for ever */
  let checkWatch = null;

  function renderUpdate(s) {
    s = s || {};
    const status = s.status || 'idle';
    const badge = document.getElementById('updStateBadge');
    badge.textContent = UPD_STATUS[status] || status || 'جاهز';
    badge.className = `badge ${status === 'error' ? 'bad' : (status === 'downloaded' || status === 'up-to-date') ? 'ok' : 'gold'}`;
    const wrap = document.getElementById('updBarWrap');
    wrap.classList.toggle('done', status === 'downloaded');
    wrap.classList.toggle('err', status === 'error');
    /* V33.12 — 'is-busy', never the global '.busy' loading-pill class
       (display:none + fixed pinning made the bar VANISH while downloading) */
    wrap.classList.toggle('is-busy', status === 'downloading' && s.phase === 'download');
    wrap.classList.toggle('checking', status === 'checking');

    /* the bar carries a REAL percentage only while the file is coming down.
       Any other state must not leave a stale bar on the screen — that is
       what made it look as if it never stopped. */
    const real = status === 'downloading' || status === 'downloaded' || status === 'installing';
    const pct = real ? Math.max(0, Math.min(100, SamDB.n(s.percent))) : 0;
    document.getElementById('updFill').style.width = `${pct}%`;
    document.getElementById('updPercent').textContent = `${pct.toFixed(1)}%`;
    document.getElementById('updLabel').textContent = s.message || UPD_STATUS[status] || '';
    document.getElementById('updSize').textContent = `${MB(s.transferred).toFixed(1)} / ${MB(s.total).toFixed(1)} MB`;
    document.getElementById('updSpeed').textContent = s.speed ? `${MB(s.speed).toFixed(2)} MB/ث` : '— MB/ث';
    document.getElementById('btnDownloadUpdate').classList.toggle('hidden', status !== 'available');
    document.getElementById('btnInstallUpdate').classList.toggle('hidden', status !== 'downloaded');

    watchCheck(status);
  }

  function watchCheck(status) {
    if (checkWatch) { clearTimeout(checkWatch); checkWatch = null; }
    if (status !== 'checking') return;
    checkWatch = setTimeout(() => {
      const label = document.getElementById('updLabel');
      if (label) label.textContent = 'انتهت مهلة الفحص — تحقّق من الاتصال بالإنترنت ثم اضغط «فحص التحديثات» من جديد';
      const badge = document.getElementById('updStateBadge');
      if (badge) { badge.textContent = 'انتهت المهلة'; badge.className = 'badge bad'; }
    }, 30000);
  }

  async function loadUpdate() {
    try {
      const [st, feed, info] = await Promise.all([sam.update.state(), sam.update.feed(), sam.app.info()]);
      const s = st && st.ok ? st.data : st;
      renderUpdate(s);
      document.getElementById('btnSimulateUpdate').classList.toggle('hidden', !!info.packaged);
      document.getElementById('updInfo').innerHTML = rows([
        ['الإصدار الحالي', `v${info.version}`],
        ['الإصدار المنشور على GitHub', (s && s.latest) ? `v${s.latest}` : '—'],
        ['طريقة التشغيل', info.packaged ? 'نسخة مثبتة (exe)' : 'وضع تطوير (npm start)'],
        ['الحالة', UPD_STATUS[(s && s.status) || 'idle']],
        ['الإصدار المتوفر', (s && s.version) || '—']
      ]);
      document.getElementById('updFeed').innerHTML = rows([
        ['المزوّد', (feed && feed.provider) || 'github'],
        ['المالك (owner)', (feed && feed.owner) || '—'],
        ['المستودع (repo)', (feed && feed.repo) || '—'],
        ['القناة', (feed && feed.channel) || 'latest']
      ]);
      if (feed && feed.owner && /REPLACE/i.test(feed.owner)) {
        document.getElementById('updFeed').innerHTML += `<dt>تنبيه</dt><dd style="color:var(--bad)">عدّل updater.config.json قبل النشر</dd>`;
      }
    } catch (e) { toast(e.message, 'bad'); }
  }

  sam.on('app:update-state', renderUpdate);

  async function checkUpdate() {
    const r = await sam.update.check();
    const st = (r && r.ok) ? r.data : (r || {});
    renderUpdate(st);
    if (st.status === 'error') toast(st.message || 'تعذّر الفحص عن التحديث', 'bad', 5000);
  }
  async function downloadUpdate() {
    const r = await sam.update.download();
    const st = (r && r.ok) ? r.data : (r || {});
    renderUpdate(st);
    if (st.status === 'error') toast(st.message || 'تعذّر تحميل التحديث', 'bad', 5000);
  }
  async function installUpdate() {
    /* V33.12 — the same ceremony everywhere: the program fades away
       spectacularly first, then the installer starts */
    if (window.SamUpdateWindow && window.SamUpdateWindow.installWithEffect) {
      await window.SamUpdateWindow.installWithEffect();
      return;
    }
    await sam.update.install();
  }
  async function simulateUpdate() {
    const r = await sam.update.simulate();
    if (r && r.ok === false) return toast(r.error || 'تعذّرت معاينة التحديث', 'bad');
    renderUpdate((r && r.ok) ? r.data : (r || {}));
  }

  /* ---------------- wiring ---------------- */
  /* the tab of the company is built here — the page stays untouched */
  buildCompanyTab();
  document.getElementById('settingsTabs').addEventListener('click', (e) => {
    const b = e.target.closest('.tab');
    if (b) showTab(b.dataset.tab);
  });
  document.getElementById('btnAddUser').addEventListener('click', () => openUserForm(null));
  document.getElementById('btnBackupNow').addEventListener('click', backupNow);
  document.getElementById('btnBackupSaveAs').addEventListener('click', backupSaveAs);
  document.getElementById('btnBackupFolder').addEventListener('click', () => sam.app.openPath(state.sync ? state.sync.backupsDir : ''));
  document.getElementById('btnRestoreFile').addEventListener('click', () => {
    if (window.SamRestore) window.SamRestore.pick();
  });
  document.getElementById('btnRestoreDataDir').addEventListener('click', () => {
    if (window.SamRestore) window.SamRestore.pick();
  });
  document.getElementById('btnGoCloud').addEventListener('click', () => showTab('data'));
  document.getElementById('btnOpenGuide').addEventListener('click', () => {
    if (window.SamGuide) window.SamGuide.open();
  });
  document.getElementById('btnPickDataDir').addEventListener('click', pickDataDir);
  document.getElementById('btnOpenDataDir').addEventListener('click', openDataDir);
  document.getElementById('btnResetDataDir').addEventListener('click', resetDataDir);
  document.getElementById('btnExportDataDir').addEventListener('click', exportDataDir);
  const fixBtn = document.getElementById('btnFixDataDir');
  if (fixBtn) fixBtn.addEventListener('click', repairDataDir);
  document.getElementById('btnCloudSync').addEventListener('click', () => doCloudSync(null));
  document.getElementById('btnChangeOwnPw').addEventListener('click', changeOwnPassword);
  document.getElementById('btnCheckUpdate').addEventListener('click', checkUpdate);
  document.getElementById('btnDownloadUpdate').addEventListener('click', downloadUpdate);
  document.getElementById('btnInstallUpdate').addEventListener('click', installUpdate);
  document.getElementById('btnSimulateUpdate').addEventListener('click', simulateUpdate);

  function applyPermissions() {
    const admin = SamSession.isAdmin();
    ['btnAddUser'].forEach((id) => { document.getElementById(id).style.display = admin ? '' : 'none'; });
    document.getElementById('btnChangeOwnPw').style.display = '';
    if (!admin) showTab('general');
    document.querySelectorAll('#settingsTabs .tab').forEach((b) => {
      if (b.dataset.tab === 'users') b.style.display = admin ? '' : 'none';
    });
  }

  window.SamSettings = { load: loadBackup, loadUsers, showTab, applyPermissions, loadCompany: loadCompanyTab };
})();
