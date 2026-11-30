import electron from 'electron';
import path from 'path';
import isDev from 'electron-is-dev';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname } from 'path';
import process from 'node:process';
// import { exec } from 'child_process';
import { menu, printMenu, setAuthRole } from './component.js';
import { createAuthService } from './authService.js';


const app = electron.app;
const BrowserWindow = electron.BrowserWindow;
const ipcMain = electron.ipcMain;
const dialog = electron.dialog;

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let localMainWindow;
let localChildWindow;
let localHomePageWindow;
let loginWindowTransition = false;
let authService;

const createWindow = (parent = localMainWindow) => {
  const loginWindow = new BrowserWindow({
    height: 500,
    width: 400,
    show: false,
    ...(parent ? { parent } : {}),
    maximizable: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs')
    }
  });
  localChildWindow = loginWindow;

  isDev
    ? loginWindow.loadURL('http://localhost:5173/#/')
    : loginWindow.loadFile(path.join(__dirname, '../dist/index.html'));

  loginWindow.setMenu(null);
  loginWindow.show();

  loginWindow.on('closed', () => {
    if (localChildWindow === loginWindow) {
      localChildWindow = null;
    }
  });
};

app.whenReady().then(() => {
  authService = createAuthService({
    storagePath: path.join(app.getPath('userData'), 'auth-session.bin'),
    encryption: electron.safeStorage,
    onStateChanged: (state) => {
      setAuthRole(state.role);
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send('AuthStateChanged', state);
        }
      }
    }
  });
  createWindow();
});

const handleAuthIPC = (channel, handler) => {
  ipcMain.handle(channel, async (event, args) => {
    try {
      const senderUrl = new URL(event.senderFrame.url);
      senderUrl.hash = '';
      senderUrl.search = '';
      const expectedUrl = isDev
        ? 'http://localhost:5173/'
        : pathToFileURL(path.join(__dirname, '../dist/index.html')).href;
      if (event.senderFrame !== event.sender.mainFrame || senderUrl.href !== expectedUrl) {
        throw new Error('Authentication IPC is restricted to the application main frame');
      }
      await app.whenReady();
      return await handler(args);
    } catch (error) {
      console.error(`${channel} failed:`, error);
      throw error;
    }
  });
};

handleAuthIPC('GetAuthState', () => authService.getAuthState());
handleAuthIPC('ApiRequest', async (args) => {
  const data = await authService.request(args);
  return { data, authState: await authService.getAuthState() };
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('quit', () => {
  localChildWindow = null;
  localMainWindow = null;
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

ipcMain.on('Authenticated', (e, args) => {
  if (args) {
    loginWindowTransition = false;
    const loginWindow = localChildWindow;
    localChildWindow = null;
    loginWindow?.close();

    localHomePageWindow = new BrowserWindow({
      height: 750,
      width: 850,
      maximizable: false,
      frame: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        preload: path.join(__dirname, 'preload.cjs')
      }
    });

    localHomePageWindow.setMenu(null);
    isDev
      ? localHomePageWindow.loadURL('http://localhost:5173/#/homepage')
      : localHomePageWindow.loadFile(path.join(__dirname, '../dist/index.html'), { hash: '/homepage' });

    localHomePageWindow.show();

    localHomePageWindow.on('closed', () => {
      localHomePageWindow = null;
    });
  }
});

ipcMain.on('Timeout', (e, args) => {
  if (args && !loginWindowTransition) {
    localHomePageWindow?.close();
    localHomePageWindow = null;

    localMainWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        preload: path.join(__dirname, 'preload.cjs')
      }
    });

    localMainWindow.setMenu(menu);
    isDev
      ? localMainWindow.loadURL('http://localhost:5173/#/dashboard')
      : localMainWindow.loadFile(path.join(__dirname, '../dist/index.html'), { hash: '/dashboard' });

    localMainWindow.maximize();
    localMainWindow.show();
  }
});

ipcMain.on('Unauthenticated', () => {
  if (loginWindowTransition) return;
  loginWindowTransition = true;
  setAuthRole('user');

  const windowsToClose = BrowserWindow.getAllWindows();

  localMainWindow = null;
  localHomePageWindow = null;
  localChildWindow = null;

  createWindow(null);

  // Keep the new login window alive, but discard every previous window,
  // including menu-created windows and forms with unload prompts.
  for (const window of windowsToClose) {
    if (!window.isDestroyed()) window.destroy();
  }
});

ipcMain.on('jobDetails', (e, data) => {
  if (loginWindowTransition) return;

  localChildWindow = new BrowserWindow({
    parent: localMainWindow,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs')
    }
  });

  localChildWindow.setMenu(printMenu);
  isDev
    ? localChildWindow.loadURL(`http://localhost:5173/#/print?job_id=${data.job_id}&c_id=${data.c_id}`)
    : localChildWindow.loadFile(path.join(__dirname, '../dist/index.html'), {
      hash: `/print?job_id=${data.job_id}&c_id=${data.c_id}`
    });

  localChildWindow.maximize();
  localChildWindow.show();
});

ipcMain.handle('Restore', async (event) => {
  const restoreResult = dialog.showOpenDialogSync({
    title: 'Open File ...',
    filters: [
      { name: 'Zip Files', extensions: ['zip'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (!restoreResult?.length) return;

  const confirmation = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
    type: 'warning',
    title: 'Confirm database restore',
    message: 'Replace existing database data?',
    detail: `Selected backup: ${path.basename(restoreResult[0])}\n\nThis will replace existing price, customer, job, and user records. Data not included in the backup will be lost. Continue only if you have a verified backup.`,
    buttons: ['Cancel', 'Restore'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });

  return confirmation.response === 1 ? restoreResult : undefined;
});
