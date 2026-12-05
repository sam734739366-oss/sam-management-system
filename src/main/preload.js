'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_EVENTS = new Set(['win:maximized', 'win:context-menu', 'app:update-state']);

contextBridge.exposeInMainWorld('sam', {
  env: {
    platform: process.platform,
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node
    }
  },
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    maximize: () => ipcRenderer.invoke('win:maximize'),
    close: () => ipcRenderer.invoke('win:close'),
    isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
    print: (opts) => ipcRenderer.invoke('win:print', opts || {}),
    printers: () => ipcRenderer.invoke('win:printers'),
    savePdf: (opts) => ipcRenderer.invoke('win:savePdf', opts || {})
  },
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    /* V9 — the note the window shows when the data folder was repaired */
    notice: () => ipcRenderer.invoke('app:notice'),
    openPath: (p) => ipcRenderer.invoke('app:openPath', p),
    saveFile: (opts) => ipcRenderer.invoke('app:saveFile', opts || {}),
    saveXlsx: (spec) => ipcRenderer.invoke('app:saveXlsx', spec || {}),
    relaunch: () => ipcRenderer.invoke('app:relaunch'),
    /* Electron 32 took File.path away — this is the supported way to learn
       where a file the user dropped actually lives */
    pathForFile: (file) => {
      try { return require('electron').webUtils.getPathForFile(file); }
      catch (e) { return ''; }
    },
    /* the picture of an item and the logo of the company */
    saveImage: (spec) => ipcRenderer.invoke('app:saveImage', spec || {}),
    removeImage: (name) => ipcRenderer.invoke('app:removeImage', name),
    imagesDir: () => ipcRenderer.invoke('app:imagesDir'),
    /* a file of the data folder as a link the page can show */
    fileUrl: (p) => {
      try { return require('url').pathToFileURL(String(p || '')).href; }
      catch (e) { return ''; }
    }
  },
  restore: {
    describe: (p) => ipcRenderer.invoke('restore:describe', p),
    pick: () => ipcRenderer.invoke('restore:pick'),
    fromPath: (p) => ipcRenderer.invoke('restore:fromPath', p)
  },
  datadir: {
    info: () => ipcRenderer.invoke('datadir:info'),
    pick: () => ipcRenderer.invoke('datadir:pick'),
    reset: () => ipcRenderer.invoke('datadir:reset'),
    exportCopy: () => ipcRenderer.invoke('datadir:export'),
    /* V9 — lift the read-only mark of the data folder */
    repair: () => ipcRenderer.invoke('datadir:repair')
  },
  cloud: {
    status: () => ipcRenderer.invoke('cloud:status'),
    sync: (email, clientId) => ipcRenderer.invoke('cloud:sync', email, clientId),
    auto: (on) => ipcRenderer.invoke('cloud:auto', on),
    autoRun: () => ipcRenderer.invoke('cloud:autoRun'),
    installPage: (clientId) => ipcRenderer.invoke('cloud:installPage', clientId)
  },
  nav: {
    toMain: () => ipcRenderer.invoke('nav:toMain'),
    toLogin: () => ipcRenderer.invoke('nav:toLogin')
  },
  db: {
    invoke: (name, ...args) => ipcRenderer.invoke('db:invoke', name, ...args)
  },
  auth: {
    setupStatus: () => ipcRenderer.invoke('auth:setupStatus'),
    setupAdmin: (username, fullName, password) => ipcRenderer.invoke('auth:setupAdmin', username, fullName, password),
    login: (username, password) => ipcRenderer.invoke('auth:login', username, password),
    changeRequiredPassword: (username, oldPassword, newPassword) => ipcRenderer.invoke('auth:changeRequiredPassword', username, oldPassword, newPassword),
    logout: () => ipcRenderer.invoke('auth:logout'),
    current: () => ipcRenderer.invoke('auth:current'),
    changePassword: (oldPw, newPw) => ipcRenderer.invoke('auth:changePassword', oldPw, newPw),
    meta: () => ipcRenderer.invoke('app:meta')
  },
  users: {
    list: () => ipcRenderer.invoke('users:list'),
    save: (payload) => ipcRenderer.invoke('users:save', payload),
    remove: (id) => ipcRenderer.invoke('users:remove', id)
  },
  backup: {
    now: () => ipcRenderer.invoke('backup:now'),
    saveAs: () => ipcRenderer.invoke('backup:saveAs'),
    list: () => ipcRenderer.invoke('backup:list')
  },
  sync: {
    info: () => ipcRenderer.invoke('sync:info'),
    setConfig: (cfg) => ipcRenderer.invoke('sync:setConfig', cfg),
    pickFolder: () => ipcRenderer.invoke('sync:pickFolder'),
    now: () => ipcRenderer.invoke('sync:now')
  },
  update: {
    state: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    backup: () => ipcRenderer.invoke('update:backup'),
    simulate: () => ipcRenderer.invoke('update:simulate'),
    feed: () => ipcRenderer.invoke('update:feed')
  },
  on(channel, handler) {
    if (!ALLOWED_EVENTS.has(channel)) return () => {};
    const wrapped = (_event, payload) => handler(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  }
});
