'use strict';

const $ = (id) => document.getElementById(id);
const form = $('loginForm');
const card = $('loginCard');
const btn = $('loginBtn');
const btnLabel = btn.querySelector('.btn-txt');
const usernameField = $('username').closest('.field');
const passwordField = $('password').closest('.field');
const passwordLabel = passwordField.querySelector('span:not(.pw-wrap)');
const extras = $('authExtraFields');

let mode = 'login';
let busy = false;

$('btnMin').addEventListener('click', () => window.sam.win.minimize());
$('btnClose').addEventListener('click', () => window.sam.win.close());

$('pwToggle').addEventListener('click', () => {
  const pw = $('password');
  pw.type = pw.type === 'password' ? 'text' : 'password';
  pw.focus();
});

function makeField(id, labelText, autocomplete) {
  const label = document.createElement('label');
  label.className = 'field';
  const title = document.createElement('span');
  title.textContent = labelText;
  const input = document.createElement('input');
  input.className = 'input';
  input.id = id;
  input.type = id === 'fullName' ? 'text' : 'password';
  input.autocomplete = autocomplete;
  input.placeholder = labelText;
  label.append(title, input);
  return label;
}

function setMode(next) {
  mode = next;
  extras.replaceChildren();

  if (mode === 'setup') {
    $('loginTitle').textContent = 'إعداد المدير';
    $('loginSubtitle').textContent = 'أنشئ حساب المدير وكلمة مروره للبدء باستخدام النظام';
    $('loginHint').textContent = 'لا توجد كلمة مرور افتراضية. احتفظ بكلمة المرور الجديدة.';
    $('username').placeholder = 'اسم المستخدم';
    $('username').value = $('username').value || 'admin';
    passwordLabel.textContent = 'كلمة المرور الجديدة';
    $('password').placeholder = '6 أحرف على الأقل';
    $('password').autocomplete = 'new-password';
    extras.append(makeField('fullName', 'الاسم الكامل', 'name'), makeField('confirmPassword', 'تأكيد كلمة المرور', 'new-password'));
  } else if (mode === 'change') {
    $('loginTitle').textContent = 'تغيير كلمة المرور';
    $('loginSubtitle').textContent = 'كلمة مرور المدير الافتراضية لم تعد مقبولة؛ اختر كلمة مرور جديدة';
    $('loginHint').textContent = 'يلزم تغييرها مرة واحدة قبل الدخول إلى النظام.';
    $('username').placeholder = 'اسم المستخدم';
    passwordLabel.textContent = 'كلمة المرور الحالية';
    $('password').placeholder = 'كلمة المرور الحالية';
    $('password').autocomplete = 'current-password';
    extras.append(makeField('newPassword', 'كلمة المرور الجديدة', 'new-password'), makeField('confirmPassword', 'تأكيد كلمة المرور', 'new-password'));
  } else {
    $('loginTitle').textContent = 'تسجيل الدخول';
    $('loginSubtitle').textContent = 'أدخل بيانات المستخدم للمتابعة إلى لوحة التحكم';
    $('loginHint').textContent = 'تُحفظ كلمات المرور مشفّرة على هذا الجهاز.';
    $('username').placeholder = 'اسم المستخدم';
    passwordLabel.textContent = 'كلمة المرور';
    $('password').placeholder = 'كلمة المرور';
    $('password').autocomplete = 'current-password';
  }

  btnLabel.textContent = mode === 'setup' ? 'إنشاء حساب المدير'
    : mode === 'change' ? 'حفظ كلمة المرور' : 'دخول النظام';
  $('loginError').textContent = '';
}

function setBusy(on) {
  btn.disabled = on;
  const old = btn.querySelector('.spin');
  if (old) old.remove();
  btnLabel.textContent = on ? 'جارٍ التحقق…'
    : mode === 'setup' ? 'إنشاء حساب المدير'
      : mode === 'change' ? 'حفظ كلمة المرور' : 'دخول النظام';
  if (on) {
    const spinner = document.createElement('span');
    spinner.className = 'spin';
    btn.insertBefore(spinner, btnLabel);
  }
}

function fail(message) {
  $('loginError').textContent = message;
  card.classList.remove('shake');
  void card.offsetWidth;
  card.classList.add('shake');
  setBusy(false);
}

function confirmedPassword() {
  const confirm = $('confirmPassword');
  const next = mode === 'change' ? $('newPassword').value : $('password').value;
  if (confirm && next !== confirm.value) {
    fail('كلمتا المرور غير متطابقتين');
    return false;
  }
  if (mode !== 'login' && next.length < 6) {
    fail('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
    return false;
  }
  return true;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;

  const username = $('username').value.trim();
  const password = $('password').value;
  if (!username || !password) return fail('يرجى إدخال اسم المستخدم وكلمة المرور');
  if (!confirmedPassword()) return;

  busy = true;
  $('loginError').textContent = '';
  setBusy(true);

  if (mode === 'login' || mode === 'setup') {
    try { sessionStorage.setItem('sam.justLoggedIn', '1'); } catch (e) { /* ignore */ }
  }

  let result;
  try {
    if (mode === 'setup') {
      result = await window.sam.auth.setupAdmin(username, $('fullName').value.trim(), password);
    } else if (mode === 'change') {
      result = await window.sam.auth.changeRequiredPassword(username, password, $('newPassword').value);
    } else {
      result = await window.sam.auth.login(username, password);
    }
  } catch (error) {
    busy = false;
    try { sessionStorage.removeItem('sam.justLoggedIn'); } catch (e) { /* ignore */ }
    return fail('تعذّر الاتصال بالنظام: ' + error.message);
  }

  if (!result || !result.ok) {
    busy = false;
    try { sessionStorage.removeItem('sam.justLoggedIn'); } catch (e) { /* ignore */ }
    if (mode === 'login' && result && result.code === 'PASSWORD_CHANGE_REQUIRED') {
      setMode('change');
      $('loginError').textContent = result.error;
      $('newPassword').focus();
      return;
    }
    return fail(result && result.error ? result.error : 'تعذّر إكمال العملية');
  }

  document.body.classList.add('leaving');
});

async function initializeLogin() {
  try {
    const result = await window.sam.auth.setupStatus();
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : 'تعذّر التحقق من إعداد الحساب');
    if (result.data.required) setMode('setup');
  } catch (error) {
    fail('تعذّر التحقق من إعداد المدير: ' + error.message);
  }
  $('username').focus();
}

initializeLogin();

(async () => {
  const box = $('loginNotice');
  if (!box) return;
  try {
    const result = await window.sam.app.notice();
    const notice = result && result.ok ? result.data : null;
    if (!notice || !notice.message) return;
    box.textContent = notice.message;
    box.classList.add('on');
    if (notice.kind === 'warn') box.classList.add('warn');
  } catch (e) { /* no note — the normal case */ }
})();
