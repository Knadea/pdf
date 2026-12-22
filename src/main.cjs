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

/**
 * Ablakonként egy dokumentum. dirty: van nem mentett munka; empty: a kezdőlap látszik; files: megnyitásra váró fájlok;
 * targets: a felhasználó által jóváhagyott mentési helyek, a felület csak ezekre írhat.
 */
const windows = new Map();
const OPENABLE = /\.(pdf|jpe?g|png|webp|bmp|gif|avif)$/i;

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

function createWindow(files = []) {
  const state = { dirty: false, empty: !files.length, files, targets: new Map() };
  const last = BrowserWindow.getFocusedWindow()?.getBounds();
  const win = new BrowserWindow({
    ...(last && { x: last.x + 32, y: last.y + 32 }),
    width: 1280, height: 840, minWidth: 940, minHeight: 560, show: false,
    title: 'PDF Asztal', backgroundColor: '#f3f1ec',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, spellcheck: false },
  });
  windows.set(win, state);
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.on('close', (event) => {
    if (!state.dirty) return;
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
  win.on('closed', () => windows.delete(win));
  win.webContents.on('context-menu', (_event, { selectionText, isEditable }) => {
    const items = [
      ...(isEditable ? [{ role: 'cut', label: 'Kivágás' }] : []),
      ...(isEditable || selectionText.trim() ? [{ role: 'copy', label: 'Másolás' }] : []),
      ...(isEditable ? [{ role: 'paste', label: 'Beillesztés' }] : []),
    ];
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  win.loadURL(`${ORIGIN}/index.html`);
  return win;
}

function show(win) {
  if (win.isMinimized()) win.restore();
  win.focus();
}

/** Dupla kattintás, „Megnyitás ezzel” vagy a Megnyitás gomb: az üres ablakba kerül, ha nincs ilyen, újba. */
function openFile(file) {
  for (const [win, state] of windows) {
    if (state.files.includes(file)) { show(win); return; }
    if (!state.empty) continue;
    state.empty = false;
    state.files.push(file);
    win.webContents.send('files');
    show(win);
    return;
  }
  createWindow([file]);
}
const filesIn = (args, dir) => args.slice(1).filter((arg) => !arg.startsWith('-') && OPENABLE.test(arg)).map((arg) => path.resolve(dir, arg));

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

function remember({ targets }, target) {
  const token = randomUUID();
  targets.set(token, target);
  return token;
}

function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!event.senderFrame?.url.startsWith(`${ORIGIN}/`)) throw new Error('Tiltott hívás');
    const win = BrowserWindow.fromWebContents(event.sender);
    return fn({ win, state: windows.get(win) }, ...args);
  });
}

const safeName = (name) => path.basename(String(name)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
const startDir = (source) => (source ? path.dirname(String(source)) : app.getPath('documents'));

const KINDS = { pdf: 'PDF-dokumentum', docx: 'Word-dokumentum', jpg: 'Kép', png: 'Kép', txt: 'Szöveg' };
handle('pick-file', async ({ win, state }, { name, source }) => {
  const kind = Object.keys(KINDS).find((extension) => String(name).endsWith(`.${extension}`)) ?? 'pdf';
  const result = await dialog.showSaveDialog(win, {
    title: 'Mentés', buttonLabel: 'Mentés', defaultPath: path.join(startDir(source), safeName(name)),
    filters: [{ name: KINDS[kind], extensions: [kind] }],
  });
  if (result.canceled || !result.filePath) return null;
  return remember(state, { kind: 'file', path: result.filePath });
});

handle('pick-folder', async ({ win, state }, { source }) => {
  const result = await dialog.showOpenDialog(win, {
    title: 'Melyik mappába kerüljenek a fájlok?', buttonLabel: 'Mentés ide',
    defaultPath: startDir(source), properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return remember(state, { kind: 'folder', path: result.filePaths[0] });
});

handle('write', async ({ state: { targets } }, token, bytes, name) => {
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

handle('open-saved', async ({ state: { targets } }, token) => {
  const target = targets.get(token);
  if (target) await shell.openPath(target.path);
});
handle('show-saved', ({ state: { targets } }, token) => {
  const target = targets.get(token);
  if (target?.last) shell.showItemInFolder(target.last);
});
handle('version', () => app.getVersion());
let lastUpdate = null; // a később nyitott ablakok is ezt mutatják
const reportUpdate = (update) => {
  lastUpdate = update;
  for (const win of windows.keys()) win.webContents.send('update', update);
};
handle('update-search', () => { updater.search(reportUpdate); });
handle('update-now', () => updater.installNow());
handle('report', ({ state }, { dirty, empty }) => {
  state.dirty = Boolean(dirty);
  state.empty = Boolean(empty) && !state.files.length;
});
/** A felület átveszi a megnyitásra váró fájlokat; magától más fájlt nem olvashat be. */
handle('take-files', async ({ win, state }) => {
  if (lastUpdate) win.webContents.send('update', lastUpdate);
  return Promise.all(state.files.splice(0).map(async (file) => {
    const bytes = await fs.readFile(file).catch(() => null);
    if (bytes) app.addRecentDocument(file);
    // A Mac szétbontott ékezetekkel adja a fájlnevet; a felületen és a mentett fájl nevében egyben kell.
    return { name: path.basename(file).normalize('NFC'), path: file, bytes };
  }));
});
handle('open-more', async ({ win }) => {
  const { filePaths } = await dialog.showOpenDialog(win, {
    title: 'Megnyitás', buttonLabel: 'Megnyitás', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'PDF-dokumentum', extensions: ['pdf'] }],
  });
  filePaths.forEach(openFile);
});
handle('open-link', async ({ win }, address) => {
  const url = URL.parse(String(address));
  if (!['http:', 'https:', 'mailto:'].includes(url?.protocol)) return;
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', buttons: ['Megnyitás', 'Mégse'], defaultId: 0, cancelId: 1, title: 'PDF Asztal',
    message: 'Megnyitja a hivatkozást a böngészőben?', detail: url.href,
  });
  if (response === 0) await shell.openExternal(url.href);
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Macen a fájl eseményként érkezik, akár még az indulás kész volta előtt; Windowson parancssorban.
  const waiting = filesIn(process.argv, process.cwd());
  app.on('open-file', (event, file) => {
    event.preventDefault();
    if (app.isReady() && windows.size) openFile(file);
    else waiting.push(file);
  });
  app.on('second-instance', (_event, argv, dir) => {
    const files = filesIn(argv, dir);
    files.forEach(openFile);
    const [win] = windows.keys();
    if (!files.length && win) show(BrowserWindow.getFocusedWindow() ?? win);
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
    const win = createWindow(waiting.splice(0, 1));
    waiting.splice(0).forEach(openFile);
    win.webContents.once('did-finish-load', () => updater.start(reportUpdate));
  });
  // Macen is kilép az ablak bezárásakor: egyablakos program, és a frissítés is ekkor települ.
  app.on('window-all-closed', () => app.quit());
}
