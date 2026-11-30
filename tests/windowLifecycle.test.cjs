const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { EventEmitter } = require('node:events');
const vm = require('node:vm');

async function loadApplication() {
  const app = new EventEmitter();
  app.whenReady = () => Promise.resolve();
  app.getPath = () => 'unused-test-user-data';
  let quitCalls = 0;
  app.quit = () => { quitCalls++; };
  const ipcMain = new EventEmitter();
  ipcMain.handle = () => {};
  const windows = [];
  let menuTemplate;

  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.destroyed = false;
      this.closePrevented = false;
      this.webContents = { send() {}, isDestroyed: () => this.destroyed };
      windows.push(this);
    }

    static getAllWindows() { return windows.filter(window => !window.destroyed); }
    isDestroyed() { return this.destroyed; }
    loadURL(url) { this.loadedURL = url; }
    loadFile(file, options) { this.loadedURL = `${file}#${options?.hash || '/'}`; }
    setMenu() {}
    show() {}
    maximize() {}
    close() {
      if (!this.closePrevented) this.destroy();
    }

    destroy() {
      assert.equal(this.destroyed, false, 'already-destroyed windows must be skipped');
      this.destroyed = true;
      for (const child of BrowserWindow.getAllWindows()) {
        if (child.options.parent === this) child.destroy();
      }
      this.emit('closed');
      if (!BrowserWindow.getAllWindows().length) app.emit('window-all-closed');
    }
  }

  const electron = {
    app, BrowserWindow, ipcMain, dialog: {},
    Menu: { buildFromTemplate(template) {
      if (!menuTemplate) menuTemplate = template;
      return { getMenuItemById: () => ({ enabled: false }) };
    } },
    shell: {}
  };
  const context = vm.createContext({ console, URL });
  const mockModule = exports => new vm.SyntheticModule(Object.keys(exports), function () {
    for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
  }, { context });
  const mocks = {
    electron: mockModule({ default: electron, ...electron }),
    path: mockModule({ default: path, dirname: path.dirname }),
    url: mockModule({ fileURLToPath: require('node:url').fileURLToPath, pathToFileURL }),
    'electron-is-dev': mockModule({ default: true }),
    'node:process': mockModule({ default: { platform: 'win32' } }),
    './authService.js': mockModule({ createAuthService: () => ({}) })
  };
  const component = new vm.SourceTextModule(
    await fs.readFile(path.join(__dirname, '../electron/component.js'), 'utf8'),
    { context, initializeImportMeta: meta => {
      meta.url = pathToFileURL(path.resolve(__dirname, '../electron/component.js')).href;
    } }
  );
  await component.link(name => {
    if (!mocks[name]) throw new Error(`Unmocked component dependency: ${name}`);
    return mocks[name];
  });
  await component.evaluate();
  const main = new vm.SourceTextModule(
    await fs.readFile(path.join(__dirname, '../electron/main.js'), 'utf8'),
    { context, initializeImportMeta: meta => {
      meta.url = pathToFileURL(path.resolve(__dirname, '../electron/main.js')).href;
    } }
  );
  await main.link(name => {
    if (name === './component.js') return component;
    if (!mocks[name]) throw new Error(`Unmocked main dependency: ${name}`);
    return mocks[name];
  });
  await main.evaluate();
  return {
    BrowserWindow, ipcMain, windows,
    quitCalls: () => quitCalls,
    openMenuWindow(label) {
      const item = menuTemplate.flatMap(menu => menu.submenu || []).find(item => item.label === label);
      assert.ok(item, `missing menu item: ${label}`);
      item.click();
    }
  };
}

// Menu windows are outside main.js's saved references; logout must still remove all of them.
test('logout leaves exactly one standalone login window, regardless of open windows', async () => {
  const application = await loadApplication();
  const { BrowserWindow, ipcMain } = application;
  ipcMain.emit('Authenticated', {}, true);
  ipcMain.emit('Timeout', {}, true);
  for (const label of [
    'New User', 'Backup/Restore', 'Create/Update Customer',
    'Create/Update Job', 'Create/Update Employee', 'Change Price'
  ]) application.openMenuWindow(label);
  ipcMain.emit('jobDetails', {}, { job_id: 'job-1', c_id: 'customer-1' });
  ipcMain.emit('jobDetails', {}, { job_id: 'job-2', c_id: 'customer-2' });
  const previous = BrowserWindow.getAllWindows();
  assert.equal(previous.length, 9);
  for (const window of previous) window.closePrevented = true;
  const quitCallsBeforeLogout = application.quitCalls();

  ipcMain.emit('Unauthenticated');

  assert.ok(previous.every(window => window.isDestroyed()));
  const remaining = BrowserWindow.getAllWindows();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].options.parent, undefined);
  assert.equal(remaining[0].options.width, 400);
  assert.equal(remaining[0].options.height, 500);
  assert.equal(remaining[0].loadedURL, 'http://localhost:5173/#/');
  assert.equal(application.quitCalls(), quitCallsBeforeLogout, 'login must exist before old windows are destroyed');
});

// Multiple renderer notifications and queued splash/print messages must not reopen old UI.
test('repeated logout and delayed window messages preserve the single login window', async () => {
  const { BrowserWindow, ipcMain } = await loadApplication();
  ipcMain.emit('Authenticated', {}, true);
  ipcMain.emit('Unauthenticated');
  const login = BrowserWindow.getAllWindows()[0];

  for (let index = 0; index < 5; index++) {
    ipcMain.emit('Unauthenticated');
    ipcMain.emit('Timeout', {}, true);
    ipcMain.emit('jobDetails', {}, { job_id: 'stale-job', c_id: 'stale-customer' });
  }
  assert.deepEqual(BrowserWindow.getAllWindows(), [login]);

  ipcMain.emit('Authenticated', {}, true);
  ipcMain.emit('Timeout', {}, true);
  const [dashboard] = BrowserWindow.getAllWindows();
  assert.equal(dashboard.loadedURL, 'http://localhost:5173/#/dashboard');
  ipcMain.emit('Unauthenticated');
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  assert.equal(BrowserWindow.getAllWindows()[0].loadedURL, 'http://localhost:5173/#/');
  assert.ok(dashboard.isDestroyed());
});
