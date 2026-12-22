// Valódi frissítés a telepített programon: helyi kiszolgálóról 9.9.9-re, a CI Windows és Mac gépén.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { _electron } from 'playwright';

const mac = process.platform === 'darwin';
const name = mac ? 'PDF-Asztal-Mac.dmg' : 'PDF-Asztal-Windows.exe';
const target = mac ? '/Applications/PDF Asztal.app' : path.join(process.env.LOCALAPPDATA, 'Programs/pdf-asztal');
const exe = path.join(target, mac ? 'Contents/MacOS/PDF Asztal' : 'PDF Asztal.exe');
const shell = (file, ...args) => execFileSync(file, args, { encoding: 'utf8' }).trim();
const installed = () => {
  try {
    return mac ? shell('plutil', '-extract', 'CFBundleShortVersionString', 'raw', `${target}/Contents/Info.plist`)
      : shell('powershell', '-NoProfile', '-Command', `(Get-Item '${exe}').VersionInfo.ProductVersion`);
  } catch { return null; }
};
const processes = () => {
  try {
    return mac ? shell('pgrep', '-f', exe) : shell('tasklist', '/FI', 'IMAGENAME eq PDF Asztal.exe', '/NH').match(/PDF Asztal\.exe/g)?.join() ?? '';
  } catch { return ''; }
};
const waitFor = async (what, test) => {
  for (let i = 0; i < 120; i++) { if (test()) return; await sleep(1000); }
  throw new Error(`Nem történt meg: ${what} (verzió: ${installed()}, folyamatok: ${processes()})`);
};
const install = () => {
  if (mac) { execFileSync('rm', ['-rf', target]); execFileSync('ditto', ['release/mac-universal/PDF Asztal.app', target]); }
  else execFileSync(path.resolve('release', name), ['/S']);
};
const stop = async () => {
  try { mac ? shell('pkill', '-9', '-f', exe) : shell('taskkill', '/F', '/IM', 'PDF Asztal.exe'); } catch { /* már nem fut */ }
  await waitFor('leállás', () => !processes());
};

const next = path.join('release-next', name);
let digest = createHash('sha256').update(readFileSync(next)).digest('hex');
const server = http.createServer((request, response) => {
  if (request.url === '/file') { createReadStream(next).pipe(response); return; }
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({
    tag_name: 'v9.9.9', assets: [{ name, size: statSync(next).size, digest: `sha256:${digest}`, browser_download_url: `http://127.0.0.1:${server.address().port}/file` }],
  }));
});
await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
const launch = async (feed) => {
  const app = await _electron.launch({ executablePath: exe, env: { ...process.env, PDF_ASZTAL_FRISSITES: feed } });
  app.process().stderr.on('data', (data) => { if (/frissítés/i.test(data)) console.log(String(data).trim()); });
  const page = await app.firstWindow();
  await page.locator('#home').waitFor();
  return { app, page };
};
const feed = `http://127.0.0.1:${server.address().port}/`;
const old = JSON.parse(readFileSync('package.json')).version;

install();
await waitFor('telepítés', () => existsSync(exe) && installed()?.startsWith(old));
await stop();

// 0. Felkínálja magát a PDF-ekhez, de az alapértelmezett olvasót nem veszi át.
if (mac) {
  const types = JSON.parse(shell('plutil', '-extract', 'CFBundleDocumentTypes', 'json', '-o', '-', `${target}/Contents/Info.plist`));
  assert.deepEqual([types[0].CFBundleTypeExtensions, types[0].LSHandlerRank], [['pdf'], 'Alternate']);
} else {
  const reg = (...args) => { try { return shell('reg', 'query', ...args); } catch { return ''; } };
  assert.match(reg('HKCU\\Software\\Classes\\.pdf\\OpenWithProgids'), /PDFAsztal\.pdf/);
  assert.match(reg('HKCU\\Software\\Classes\\PDFAsztal.pdf\\shell\\open\\command', '/ve'), /PDF Asztal\.exe" "%1"/);
  assert.doesNotMatch(reg('HKCU\\Software\\Classes\\.pdf', '/ve'), /PDFAsztal/);
}
console.log('✔ szerepel a „Megnyitás ezzel” listán');

// 1. Internet nélkül is elindul, szó nélkül.
const offline = await launch('http://127.0.0.1:59999/');
await offline.page.locator('#update-state', { hasText: 'nem sikerült' }).waitFor();
assert.equal(await offline.page.isVisible('#update'), false);
assert.equal(await offline.page.isVisible('#toast'), false);
await offline.app.close();
console.log('✔ internet nélkül elindul');

// 2. Sérült letöltést nem telepít.
const good = digest;
digest = '0'.repeat(64);
const broken = await launch(feed);
await broken.page.locator('#update-state', { hasText: 'nem sikerült' }).waitFor({ timeout: 60000 });
assert.equal(await broken.page.isVisible('#update'), false);
// A kézi keresés gomb is működik, és jó fájllal már sikerül.
digest = good;
await broken.page.click('#update-search');
await broken.page.locator('#update-now').waitFor({ timeout: 120000 });
console.log('✔ kézi keresés');
await stop(); // kilövés: rendes kilépéskor (app.exit is) már települne
assert.ok(installed().startsWith(old));
console.log('✔ hibás letöltést eldob');

// 3. „Frissítés most”: települ és újraindul.
const now = await launch(feed);
await now.page.locator('#update-now', { hasText: 'Frissítés most' }).waitFor({ timeout: 120000 });
await now.page.click('#update-now').catch(() => {});
await waitFor('frissítés', () => installed()?.startsWith('9.9.9'));
await waitFor('újraindulás', () => processes());
console.log('✔ frissítés és újraindulás:', installed());
await sleep(3000);
await stop();

// 4. Sima kilépéskor is települ, de nem indul újra.
install();
await waitFor('visszatelepítés', () => installed()?.startsWith(old));
await stop();
const quit = await launch(feed);
await quit.page.locator('#update-now').waitFor({ timeout: 120000 });
await quit.app.evaluate(({ app }) => app.quit()).catch(() => {});
await waitFor('frissítés kilépéskor', () => installed()?.startsWith('9.9.9'));
await sleep(5000);
assert.equal(processes(), '');
if (mac) shell('codesign', '--verify', '--deep', '--strict', target);
console.log('✔ kilépéskor települ:', installed());
server.close();
process.exit(0);
