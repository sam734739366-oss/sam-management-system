'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const TEST_ROOT = path.join(ROOT, '.tmp', `security-printer-${process.pid}`);
const DATA = path.join(TEST_ROOT, 'data');
const PROFILE = path.join(TEST_ROOT, 'profile');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (fs.existsSync(TEST_ROOT)) throw new Error(`Refusing to overwrite ${TEST_ROOT}`);
fs.mkdirSync(PROFILE, { recursive: true });
app.setPath('userData', PROFILE);
process.env.SAM_DATA_DIR = DATA;
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const db = require(path.join(ROOT, 'src', 'main', 'db'));
const session = require(path.join(ROOT, 'src', 'main', 'session'));
let win = null;
let pass = 0;
let fail = 0;

function check(name, condition, detail) {
  if (condition) {
    pass++;
    console.log(`PASS ${name}`);
  } else {
    fail++;
    console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`);
  }
}

async function submitLoginForm(values) {
  await win.webContents.executeJavaScript(`(() => {
    for (const [id, value] of Object.entries(${JSON.stringify(values)})) {
      const input = document.getElementById(id);
      if (input) input.value = value;
    }
    document.getElementById('loginForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    return true;
  })()`, true);
  await sleep(900);
}

async function run() {
  fs.mkdirSync(DATA, { recursive: true });
  db.init(DATA);
  session.initializeSecurity();
  require(path.join(ROOT, 'src', 'main', 'ipc-db'))();
  require(path.join(ROOT, 'src', 'main', 'ipc-auth'))(() => win);
  require(path.join(ROOT, 'src', 'main', 'ipc'))(() => win);
  require(path.join(ROOT, 'src', 'main', 'updater')).init(() => win);

  win = new BrowserWindow({
    width: 1100,
    height: 760,
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'src', 'main', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  await win.loadFile(path.join(RENDERER, 'login.html'));
  await sleep(350);

  const setupView = await win.webContents.executeJavaScript(`({
    title: document.getElementById('loginTitle').textContent,
    fullName: !!document.getElementById('fullName'),
    passwordConfirm: !!document.getElementById('confirmPassword')
  })`, true);
  check('fresh database requests administrator setup', setupView.title === 'إعداد المدير'
    && setupView.fullName && setupView.passwordConfirm);
  const status = await win.webContents.executeJavaScript('window.sam.auth.setupStatus()', true);
  check('setup status is explicitly returned over IPC', status && status.ok && status.data.required);
  check('first run creates no default account', db.userCount() === 0);

  await submitLoginForm({
    username: 'admin',
    fullName: 'مدير الاختبار',
    password: 'Local-Test-Password-1',
    confirmPassword: 'Local-Test-Password-1'
  });
  check('setup creates and signs in the chosen administrator',
    session.currentUser() && session.currentUser().username === 'admin'
      && !session.currentUser().must_change_password);
  let defaultLoginRejected = false;
  try { session.login('admin', 'admin123'); } catch (e) { defaultLoginRejected = true; }
  check('the former default password is not accepted for the new account', defaultLoginRejected);

  session.logout();
  db.close();
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });
  db.init(DATA);
  session.ensureSeed();
  session.initializeSecurity();
  check('existing default administrator is flagged for rotation',
    !!db.getUserByUsername('admin').must_change_password);

  await win.loadFile(path.join(RENDERER, 'login.html'));
  await sleep(350);
  await submitLoginForm({ username: 'admin', password: 'admin123' });
  const changeView = await win.webContents.executeJavaScript(`({
    title: document.getElementById('loginTitle').textContent,
    newPassword: !!document.getElementById('newPassword'),
    message: document.getElementById('loginError').textContent
  })`, true);
  check('legacy default login is held at the password-rotation screen',
    changeView.title === 'تغيير كلمة المرور' && changeView.newPassword);

  await submitLoginForm({
    username: 'admin',
    password: 'admin123',
    newPassword: 'Rotated-Test-Password-2',
    confirmPassword: 'Rotated-Test-Password-2'
  });
  const rotationResult = {
    user: session.currentUser(),
    storedMustChangePassword: db.getUserByUsername('admin').must_change_password,
    url: win.webContents.getURL(),
    error: await win.webContents.executeJavaScript("document.getElementById('loginError')?.textContent || ''", true)
  };
  check('forced rotation saves a new password and opens the app',
    session.currentUser() && !session.currentUser().must_change_password
      && /app\.html$/.test(win.webContents.getURL()), rotationResult);
  let rotatedLogin = false;
  try {
    session.logout();
    session.login('admin', 'Rotated-Test-Password-2');
    rotatedLogin = true;
  } catch (e) {}
  check('the rotated password works', rotatedLogin);
  let oldPasswordRejected = false;
  try { session.login('admin', 'admin123'); } catch (e) { oldPasswordRejected = true; }
  check('the old default password stops working after rotation', oldPasswordRejected);

  await win.loadFile(path.join(RENDERER, 'login.html'));
  const printers = await win.webContents.executeJavaScript('window.sam.win.printers()', true);
  check('printer listing IPC responds without a reference error',
    !!printers && printers.ok === true && Array.isArray(printers.data), printers);
  if (printers && printers.ok) {
    check('printer entries expose the expected name field',
      printers.data.every((printer) => typeof printer.name === 'string'));
  }
}

app.whenReady().then(async () => {
  let exitCode = 0;
  try {
    await run();
  } catch (error) {
    fail++;
    exitCode = 1;
    console.log('FATAL ' + (error && error.stack ? error.stack : error));
  } finally {
    try { if (win && !win.isDestroyed()) win.destroy(); } catch (e) {}
    try { db.close(); } catch (e) {}
    try { fs.rmSync(TEST_ROOT, { recursive: true, force: true }); } catch (e) {}
    console.log(`\n${pass} passed, ${fail} failed`);
    app.exit(exitCode || (fail ? 1 : 0));
  }
});
