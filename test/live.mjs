// A nyilvánosan letölthető 1.2.0 tényleg megtalálja-e a GitHubon a legújabb kiadást (CI, Windows és Mac).
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { _electron } from 'playwright';

const mac = process.platform === 'darwin';
const name = mac ? 'PDF-Asztal-Mac.dmg' : 'PDF-Asztal-Windows.exe';
const response = await fetch(`https://github.com/Knadea/pdf/releases/download/v1.2.0/${name}`);
if (!response.ok) throw new Error(`Letöltés: ${response.status}`);
writeFileSync(name, Buffer.from(await response.arrayBuffer()));
let exe;
if (mac) {
  execFileSync('hdiutil', ['attach', name, '-nobrowse', '-readonly', '-mountpoint', '/tmp/regi']);
  execFileSync('rm', ['-rf', '/Applications/PDF Asztal.app']);
  execFileSync('ditto', ['/tmp/regi/PDF Asztal.app', '/Applications/PDF Asztal.app']);
  execFileSync('hdiutil', ['detach', '/tmp/regi', '-force']);
  exe = '/Applications/PDF Asztal.app/Contents/MacOS/PDF Asztal';
} else {
  execFileSync(path.resolve(name), ['/S']);
  exe = path.join(process.env.LOCALAPPDATA, 'Programs/pdf-asztal/PDF Asztal.exe');
}
const app = await _electron.launch({ executablePath: exe });
app.process().stderr.on('data', (data) => { if (/frissítés/i.test(data)) console.log(String(data).trim()); });
const page = await app.firstWindow();
await page.locator('#update-now').waitFor({ timeout: 240000 });
console.log('✔ az 1.2.0 megtalálta:', await page.locator('#update span').textContent());
await app.evaluate(({ app: electron }) => electron.exit(0)).catch(() => {});
process.exit(0);
