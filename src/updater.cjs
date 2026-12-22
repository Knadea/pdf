// Frissítés: induláskor megnézi a legújabb GitHub-kiadást, a háttérben letölti, és kilépéskor telepíti.
// Az Electron beépített frissítője Macen fizetős Apple-tanúsítványt igényel, ezért saját megoldás kell.
// Hiba (nincs internet, tele a lemez…) nem zavarja a munkát, csak a kezdőlap alján látszik: a program a mostani verzióval megy tovább.
const { app, session, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);
const MAC = process.platform === 'darwin';
const ASSET = { darwin: 'PDF-Asztal-Mac.dmg', win32: 'PDF-Asztal-Windows.exe' }[process.platform];
const LATEST = 'https://api.github.com/repos/Knadea/pdf/releases/latest';
const DOWNLOADS = 'https://github.com/Knadea/pdf/releases/download/';
// Csak az automatikus teszt állítja be, hogy helyi kiszolgálóról frissítsen.
const TEST_FEED = process.env.PDF_ASZTAL_FRISSITES;

const dir = () => path.join(app.getPath('userData'), 'frissites');
const bundle = () => path.resolve(process.execPath, '../../..'); // …/PDF Asztal.app

/** {version, file, app?, manual} – a letöltött, ellenőrzött, telepítésre váró verzió */
let ready = null;
let relaunch = false;

function newer(a, b) {
  const [x, y] = [a, b].map((version) => version.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function download(web, asset, file, onPercent) {
  const wanted = asset.digest.replace(/^sha256:/, '');
  if (fs.existsSync(file) && await sha256(file) === wanted) return;
  const response = await web.fetch(asset.browser_download_url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const partial = `${file}.part`;
  const out = fs.createWriteStream(partial);
  const failed = new Promise((_, reject) => { out.once('error', reject); });
  failed.catch(() => {});
  let size = 0;
  let shown = -1;
  for await (const chunk of response.body) {
    size += chunk.length;
    const percent = Math.floor((size / asset.size) * 100);
    if (percent > shown) onPercent(shown = percent);
    if (!out.write(chunk)) await Promise.race([new Promise((drained) => { out.once('drain', drained); }), failed]);
  }
  await Promise.race([new Promise((done) => { out.end(done); }), failed]);
  if (await sha256(partial) !== wanted) {
    fs.rmSync(partial, { force: true });
    throw new Error('Sérült letöltés');
  }
  fs.renameSync(partial, file);
}

/** Mac: a program kibontása a lemezképből, az aláírás és a verzió ellenőrzésével. */
async function unpack(file, version) {
  const mount = path.join(dir(), 'kep');
  const staged = path.join(dir(), 'PDF Asztal.app');
  fs.rmSync(staged, { recursive: true, force: true });
  fs.mkdirSync(mount, { recursive: true });
  await run('/usr/bin/hdiutil', ['attach', file, '-nobrowse', '-readonly', '-mountpoint', mount]);
  try {
    await run('/usr/bin/ditto', [path.join(mount, 'PDF Asztal.app'), staged]);
  } finally {
    await run('/usr/bin/hdiutil', ['detach', mount, '-force']).catch(() => {});
  }
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', staged]);
  const { stdout } = await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(staged, 'Contents/Info.plist')]);
  if (stdout.trim() !== version) throw new Error('Nem a várt verzió');
  return staged;
}

/** Macen nem cserélhető le magától, ha a lemezképből fut, vagy nincs jog a mappájához. */
function replaceable() {
  const target = bundle();
  if (!target.endsWith('.app') || target.includes('/AppTranslocation/') || target.startsWith('/Volumes/')) return false;
  try { fs.accessSync(path.dirname(target), fs.constants.W_OK); } catch { return false; }
  return true;
}

const failedMark = () => path.join(dir(), 'sikertelen');

/** Az állapotot folyamatosan jelzi: checking, current, downloading, ready, error. */
async function check(report) {
  report({ state: 'checking' });
  // Külön munkamenet: a felület hálózati tiltása változatlanul él.
  const web = session.fromPartition('frissites', { cache: false });
  const response = await web.fetch(TEST_FEED ?? LATEST, {
    headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const release = await response.json();
  const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
  if (!version || !newer(version, app.getVersion())) {
    fs.rmSync(dir(), { recursive: true, force: true }); // az előző frissítés maradéka
    report({ state: 'current' });
    return;
  }
  const asset = release.assets.find(({ name }) => name === ASSET);
  if (!asset || !/^sha256:[0-9a-f]{64}$/.test(asset.digest ?? '')) throw new Error('Hiányos kiadás');
  if (!TEST_FEED && !asset.browser_download_url.startsWith(DOWNLOADS)) throw new Error('Idegen letöltési cím');

  fs.mkdirSync(dir(), { recursive: true });
  const file = path.join(dir(), `${version}-${ASSET}`);
  for (const old of fs.readdirSync(dir())) {
    if (/^\d.*(dmg|exe)(\.part)?$/.test(old) && old !== path.basename(file)) fs.rmSync(path.join(dir(), old), { force: true });
  }
  await download(web, asset, file, (percent) => report({ state: 'downloading', version, percent }));
  // Ha ennél a verziónál már nem sikerült a csere, ne próbálkozzunk vele minden indításkor.
  const failedBefore = fs.existsSync(failedMark()) && fs.readFileSync(failedMark(), 'utf8') === version;
  const manual = failedBefore || (MAC && !replaceable());
  ready = { version, file, manual, app: MAC && !manual ? await unpack(file, version) : null };
  report({ state: 'ready', version, manual });
}

function move(from, to) {
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

function installMac() {
  const target = bundle();
  const old = path.join(dir(), 'regi.app');
  fs.rmSync(old, { recursive: true, force: true });
  move(target, old);
  try {
    move(ready.app, target);
  } catch (error) {
    fs.rmSync(target, { recursive: true, force: true });
    move(old, target);
    throw error;
  }
}

/** Kilépéskor fut, amikor már biztosan nincs félbehagyott munka. */
function installOnQuit() {
  if (!ready || ready.manual) return;
  try {
    if (MAC) {
      installMac();
      if (relaunch) {
        spawn('/bin/sh', ['-c', 'while kill -0 "$0" 2>/dev/null; do sleep 0.2; done; exec /usr/bin/open "$1"', String(process.pid), bundle()],
          { detached: true, stdio: 'ignore' }).unref();
      }
    } else {
      spawn(ready.file, ['--updated', '/S', ...(relaunch ? ['--force-run'] : [])], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (error) {
    console.warn('A frissítés telepítése nem sikerült', error);
    try { fs.writeFileSync(failedMark(), ready.version); } catch { /* legközelebb újra próbálja */ }
  }
}

let running = false;
/** Induláskor magától, később a „Frissítés keresése” gombra. */
async function search(report) {
  if (running || ready || !ASSET || (!app.isPackaged && !TEST_FEED)) return;
  running = true;
  try {
    await check(report);
  } catch (error) {
    console.warn('A frissítés kimaradt:', error.message);
    report({ state: 'error' });
  } finally {
    running = false;
  }
}

function start(report) {
  app.on('quit', installOnQuit);
  search(report);
}

/** A „Frissítés most” gomb. */
async function installNow() {
  if (!ready) return;
  if (ready.manual) { await shell.openPath(ready.file); return; }
  relaunch = true;
  app.quit();
}

module.exports = { start, search, installNow, cancelRelaunch: () => { relaunch = false; } };
