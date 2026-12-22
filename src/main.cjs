// Az Electron főfolyamata: ablak, fájlmentés. A PDF-ek feldolgozása teljes egészében
// a megjelenítő folyamat háttérszálain történik (src/engine), hálózat nélkül.
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, session, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const updater = require('./updater.cjs');

const ROOT = path.join(__dirname, 'ui');
const ORIGIN = 'app://asztal';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png',
};
const CSP = [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:", "font-src 'self' blob: data:",
  "connect-src 'self' blob: data:", "base-uri 'none'", "form-action 'none'",
].join('; ');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let win = null;
let dirty = false;
/** A felhasználó által jóváhagyott mentési helyek; a felület csak ezekre írhat. */
const targets = new Map();

async function serve(request) {
  const url = new URL(request.url);
  const file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
  if (url.host !== 'asztal' || !file.startsWith(ROOT + path.sep)) return new Response(null, { status: 403 });
  try {
    return new Response(await fs.readFile(file), {
      headers: {
        'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
        'content-security-policy': CSP,
      },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}

function createWindow() {
  dirty = false;
  win = new BrowserWindow({
    width: 1280, height: 840, minWidth: 820, minHeight: 560, show: false,
    title: 'PDF Asztal', backgroundColor: '#f3f1ec',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, spellcheck: false },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.on('close', (event) => {
    if (!dirty) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question', buttons: ['Vissza a szerkesztéshez', 'Kilépés mentés nélkül'],
      defaultId: 0, cancelId: 0, title: 'PDF Asztal',
      message: 'Van még el nem mentett munkája.',
      detail: 'Ha most kilép, a változtatások elvesznek. Az eredeti fájlok nem sérülnek.',
    });
    if (choice === 0) {
      event.preventDefault();
      updater.cancelRelaunch();
    }
  });
  win.on('closed', () => { win = null; targets.clear(); });
  win.loadURL(`${ORIGIN}/index.html`);
}

function buildMenu() {
  if (process.platform !== 'darwin') return null;
  return Menu.buildFromTemplate([
    { label: 'PDF Asztal', submenu: [
      { role: 'about', label: 'A PDF Asztal névjegye' }, { type: 'separator' },
      { role: 'hide', label: 'Elrejtés' }, { role: 'hideOthers', label: 'A többi elrejtése' },
      { type: 'separator' }, { role: 'quit', label: 'Kilépés' },
    ] },
    { label: 'Szerkesztés', submenu: [
      { role: 'cut', label: 'Kivágás' }, { role: 'copy', label: 'Másolás' }, { role: 'paste', label: 'Beillesztés' },
    ] },
    { label: 'Ablak', submenu: [
      { role: 'minimize', label: 'Kis méret' }, { role: 'togglefullscreen', label: 'Teljes képernyő' },
      { role: 'close', label: 'Ablak bezárása' },
    ] },
  ]);
}

/** Előbb ideiglenes fájlba írunk, így megszakadt mentés sosem tesz tönkre meglévő fájlt. */
async function writeAtomic(file, bytes) {
  const temp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, bytes);
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function freePath(dir, name) {
  const { name: base, ext } = path.parse(name);
  for (let i = 1; ; i++) {
    const file = path.join(dir, i === 1 ? name : `${base} (${i})${ext}`);
    try { await fs.access(file); } catch { return file; }
  }
}

function remember(target) {
  const token = randomUUID();
  targets.set(token, target);
  return token;
}

function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!event.senderFrame?.url.startsWith(`${ORIGIN}/`)) throw new Error('Tiltott hívás');
    return fn(...args);
  });
}

const safeName = (name) => path.basename(String(name)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
const startDir = (source) => (source ? path.dirname(String(source)) : app.getPath('documents'));

handle('pick-file', async ({ name, source }) => {
  const result = await dialog.showSaveDialog(win, {
    title: 'Mentés', buttonLabel: 'Mentés', defaultPath: path.join(startDir(source), safeName(name)),
    filters: [{ name: 'PDF-dokumentum', extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePath) return null;
  return remember({ kind: 'file', path: result.filePath });
});

handle('pick-folder', async ({ source }) => {
  const result = await dialog.showOpenDialog(win, {
    title: 'Melyik mappába kerüljenek a fájlok?', buttonLabel: 'Mentés ide',
    defaultPath: startDir(source), properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return remember({ kind: 'folder', path: result.filePaths[0] });
});

handle('write', async (token, bytes, name) => {
  const target = targets.get(token);
  if (!target) throw new Error('Ismeretlen mentési hely');
  try {
    const file = target.kind === 'file' ? target.path : await freePath(target.path, safeName(name));
    await writeAtomic(file, bytes);
    target.last = file;
    return { ok: true, name: path.basename(file) };
  } catch (error) {
    return { ok: false, code: error.code ?? 'UNKNOWN' };
  }
});

handle('open-saved', async (token) => {
  const target = targets.get(token);
  if (target) await shell.openPath(target.path);
});
handle('show-saved', (token) => {
  const target = targets.get(token);
  if (target?.last) shell.showItemInFolder(target.last);
});
handle('version', () => app.getVersion());
const reportUpdate = (update) => win?.webContents.send('update', update);
handle('update-search', () => { updater.search(reportUpdate); });
handle('update-now', () => updater.installNow());
handle('set-dirty', (value) => { dirty = Boolean(value); });

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    // Helyesírás-ellenőrzés nincs, a Chromium enélkül szótárat töltene le a Google-től.
    session.defaultSession.setSpellCheckerEnabled(false);
    if (process.platform !== 'darwin') session.defaultSession.setSpellCheckerLanguages([]);
    protocol.handle('app', serve);
    // A felület nem éri el a hálózatot; egyedül a frissítéskereső (updater.cjs) használja, külön munkamenetben.
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, callback) => callback({ cancel: true }),
    );
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    Menu.setApplicationMenu(buildMenu());
    createWindow();
    win.webContents.once('did-finish-load', () => updater.start(reportUpdate));
  });
  // Macen is kilép az ablak bezárásakor: egyablakos program, és a frissítés is ekkor települ.
  app.on('window-all-closed', () => app.quit());
}
