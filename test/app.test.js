// Végponttól végpontig: a valódi programot indítja el és kattintja végig.
// PDF_ASZTAL_EXE megadásával a kész, becsomagolt programot teszteli.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { strFromU8, unzipSync } from 'fflate';
import fontkit from '@cantoo/fontkit';
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts, TextRenderingMode, degrees, rgb, setTextRenderingMode } from '@cantoo/pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createQpdf } from '../src/engine/qpdf.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const shots = process.env.SHOTS;
let app, page, dir;

async function makePdf(name, count, options = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= count; i++) {
    const sheet = doc.addPage(options.size ?? [595, 842]);
    sheet.drawText(`${name}${i}`, { x: 60, y: sheet.getHeight() - 120, size: 64, font });
    if (options.rotate) sheet.setRotation(degrees(options.rotate));
  }
  if (options.field) {
    const field = doc.getForm().createTextField('nev');
    field.setText('Kitoltve');
    field.addToPage(doc.getPage(1), { x: 60, y: 300, width: 200, height: 30 });
  }
  const file = path.join(dir, `Őszi űrlap ${name}.pdf`);
  await writeFile(file, await doc.save());
  return file;
}

async function readPages(file) {
  const doc = await getDocument({ data: new Uint8Array(await readFile(file)), verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const sheet = await doc.getPage(i);
    const { items } = await sheet.getTextContent();
    pages.push({ text: items.map((item) => item.str).join(' ').trim(), rotate: sheet.rotate, items });
  }
  return pages;
}
async function fontsOf(file) {
  const doc = await PDFDocument.load(await readFile(file));
  return doc.context.enumerateIndirectObjects().map(([, object]) => String(object)).filter((text) => text.includes('/BaseFont'));
}
const texts = async (file) => (await readPages(file)).map((entry) => entry.text).join(' ');

/** Az eszköztár váltása átméretezheti a lapot: csak a kész lapon szabad helyet mérni vagy képet nézni. */
const settled = () => page.locator('#view-sheet[aria-busy=false] svg').waitFor({ state: 'attached' });
const sheetBox = async () => { await settled(); return page.locator('#view-sheet').boundingBox(); };

async function choose(button, files) {
  const chooser = page.waitForEvent('filechooser');
  await page.click(button);
  await (await chooser).setFiles(files);
}
const cell = (n) => page.locator('#grid .page').nth(n - 1);
/** Szövegfelismerés a gombbal; visszaadja, mit mondott a program a végén. */
async function recognize() {
  await page.click('#ocr');
  await page.locator('#ocr-dialog[open]').waitFor({ timeout: 90000 });
  const text = await page.locator('#ocr-dialog').innerText();
  await page.click('#ocr-dialog button[value=cancel]');
  return text;
}
/** Megvárja a lapokat; ha a fájl olvasásra nyílt meg, átvált a lapok és eszközök nézetére. */
async function waitPages(n) {
  await page.waitForFunction((count) => document.querySelectorAll('#grid .page').length === count, n);
  if (await page.isVisible('#reader-edit')) await page.click('#reader-edit');
}
const shot = async (name) => { if (shots) { await mkdir(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } };

/** A rendszer mentési ablakát helyettesíti, a program többi része valódi. */
async function answerDialogs(file, folder) {
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target.file });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target.folder] });
  }, { file, folder });
}
async function saveAs(name, open = '#save') {
  const file = path.join(dir, name);
  await answerDialogs(file);
  await page.click(open);
  await page.click('#save-dialog button[value=ok]');
  const toast = page.locator('#toast');
  await toast.waitFor({ timeout: 90000 });
  assert.match(await toast.textContent(), /Elmentve/);
  await page.locator('#toast button', { hasText: 'Rendben' }).click();
  return file;
}

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'pdf-asztal-'));
  const exe = process.env.PDF_ASZTAL_EXE;
  const flags = process.platform === 'linux' ? ['--no-sandbox'] : [];
  const env = { ...process.env, LC_ALL: 'C.UTF-8' }; // Linuxon enélkül az ékezetes fájlnevek nem nyithatók meg
  app = await _electron.launch(exe ? { executablePath: exe, args: flags, env } : { args: [root, ...flags], env });
  page = await app.firstWindow();
  page.on('console', (message) => { if (message.type() === 'error') console.log('[konzol]', message.text()); });
  page.on('pageerror', (error) => console.log('[hiba]', error));
});
after(async () => {
  await app?.evaluate(({ app: electron }) => electron.exit(0)).catch(() => {});
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(async () => { await page.reload(); await page.locator('#home').waitFor(); });

test('egyesítés, forgatás, törlés, áthelyezés, visszavonás', async () => {
  await shot('1-kezdolap');
  await choose('#open', [await makePdf('A', 3), await makePdf('B', 2, { size: [842, 595] })]);
  await waitPages(5);
  await page.waitForFunction(() => document.querySelectorAll('#grid img').length === 5);
  assert.equal(await page.locator('#files li').count(), 2);

  await cell(2).hover();
  await cell(2).locator('[data-quick=delete]').click(); // A1 A3 B1 B2
  await waitPages(4);
  await cell(1).hover();
  await cell(1).locator('[data-quick=rotate]').click();
  await cell(4).click();
  await shot('2-szerkesztes');
  await cell(4).dragTo(cell(1), { targetPosition: { x: 12, y: 90 } }); // B2 A1 A3 B1
  assert.equal(await texts(await saveAs('egy.pdf')), 'B2 A1 A3 B1');
  assert.deepEqual((await readPages(path.join(dir, 'egy.pdf'))).map((entry) => entry.rotate), [0, 90, 0, 0]);

  await page.click('#undo');
  assert.equal(await texts(await saveAs('ketto.pdf')), 'A1 A3 B1 B2');
  await page.locator('#files li').nth(1).locator('[data-move="-1"]').click();
  assert.equal(await texts(await saveAs('harom.pdf')), 'B1 B2 A1 A3');
});

test('csere másik fájl kiválasztott oldalára, másolat és külön mentés', async () => {
  await choose('#open', [await makePdf('C', 3)]);
  await waitPages(3);
  await cell(2).click();
  await choose('[data-act=replace]', [await makePdf('D', 4)]);
  await page.locator('#pick-grid .page').nth(2).click();
  await page.locator('#pick-grid img').first().waitFor();
  await shot('3-csere');
  await page.click('#pick-dialog button[value=ok]');
  await page.waitForFunction(() => document.querySelector('#files li:nth-child(2)'));
  assert.equal(await texts(await saveAs('csere.pdf')), 'C1 D3 C3');
  await page.click('[data-act=duplicate]');
  await waitPages(4);
  assert.equal(await texts(await saveAs('kulon.pdf', '[data-act=extract]')), 'D3');
  assert.equal(await texts(await saveAs('masolat.pdf')), 'C1 D3 D3 C3');
});

test('szétszedés részekre, meglévő fájl felülírása nélkül', async () => {
  await choose('#open', [await makePdf('E', 5)]);
  await waitPages(5);
  const folder = path.join(dir, 'reszek');
  await mkdir(folder);
  await answerDialogs('', folder);
  for (let round = 0; round < 2; round++) {
    await page.click('#split');
    await page.fill('#ranges', '1-9');
    assert.equal(await page.isDisabled('#split-dialog button[value=ok]'), true);
    await page.fill('#ranges', '1-2, 3-5');
    if (!round) await shot('4-szetszedes');
    await page.click('#split-dialog button[value=ok]');
    await page.locator('#toast', { hasText: '2 fájl elmentve' }).waitFor();
    await page.locator('#toast button', { hasText: 'Rendben' }).click();
  }
  const files = (await readdir(folder)).sort();
  assert.equal(files.length, 4);
  const all = await Promise.all(files.map((file) => texts(path.join(folder, file))));
  assert.deepEqual(all.sort(), ['E1 E2', 'E1 E2', 'E3 E4 E5', 'E3 E4 E5']);
});

test('jelszavas fájl, kitöltött űrlap, elforgatott oldalak', async () => {
  const plain = await makePdf('F', 2, { field: true, rotate: 90 });
  const qpdf = await createQpdf(() => path.join(root, 'node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm'));
  qpdf.write('/f.pdf', await readFile(plain));
  qpdf.run(['--encrypt', '--user-password=titok', '--owner-password=gazda', '--bits=256', '--', '/f.pdf', '/x.pdf']);
  const locked = path.join(dir, 'zart.pdf');
  await writeFile(locked, qpdf.read('/x.pdf'));

  await choose('#open', [locked]);
  await page.fill('#password', 'rossz');
  await page.click('#password-ok');
  await page.locator('#password-text.bad').waitFor();
  await page.fill('#password', 'titok');
  await page.keyboard.press('Enter');
  await waitPages(2);
  const file = await saveAs('nyitott.pdf');
  assert.deepEqual((await readPages(file)).map((entry) => entry.rotate), [90, 90]);
  const saved = await PDFDocument.load(await readFile(file));
  assert.equal(saved.getForm().getTextField('nev').getText(), 'Kitoltve');

  // Jelszavas fájl űrlapja is kitölthető; ha a lapra rajzolunk is, a mező a lapba ég.
  await page.click('#read');
  await page.locator('.field[aria-label=nev]').fill('Őszi Tűzoltó');
  await page.locator('.field[aria-label=nev]').blur();
  await page.waitForFunction(() => !document.querySelector('#reader-save').hidden);
  const filled = await PDFDocument.load(await readFile(await saveAs('zart kitoltve.pdf', '#reader-save')));
  assert.equal(filled.getForm().getTextField('nev').getText(), 'Őszi Tűzoltó');
  await page.click('#reader-edit');
  await cell(2).dblclick();
  await page.click('[data-tool=pen]');
  const box = await sheetBox();
  await page.mouse.move(box.x + 30, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + 60, { steps: 4 });
  await page.mouse.up();
  await page.click('#view-close');
  assert.match(await texts(await saveAs('beegetve.pdf')), /Őszi Tűzoltó/);
});

test('fénykép hozzáadása, tömörítés és magyar szövegfelismerés', async () => {
  // Nagy felbontású „szkennelt” oldal, enyhe zajjal.
  const data = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(2480, 3508);
    const paint = canvas.getContext('2d');
    paint.fillStyle = '#fdfcf8';
    paint.fillRect(0, 0, 2480, 3508);
    for (let i = 0; i < 120000; i++) {
      paint.fillStyle = `rgba(0,0,0,${Math.random() * 0.12})`;
      paint.fillRect(Math.random() * 2480, Math.random() * 3508, 4, 4);
    }
    paint.fillStyle = '#111';
    paint.font = '72px Arial, sans-serif';
    ['Tisztelt Ügyfelünk!', 'A szerződés őszi módosítása', 'következő hónapban lép életbe.', 'Köszönjük türelmét és bizalmát.']
      .forEach((line, i) => paint.fillText(line, 260, 500 + i * 160));
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  const photo = path.join(dir, 'fénykép.jpg');
  await writeFile(photo, Uint8Array.from(data));

  await choose('#open', [photo, await makePdf('G', 1)]);
  await waitPages(2);
  const big = await saveAs('nagy.pdf');
  const small = await saveAs('kicsi.pdf', '#compress');
  const sizes = await Promise.all([big, small].map(async (file) => (await readFile(file)).length));
  console.log('méretek:', sizes);
  assert.ok(sizes[1] < sizes[0] * 0.4, `tömörítés: ${sizes}`);
  assert.equal((await readPages(small)).length, 2);

  // Egyéni méret: csak kisebbre lehet, és tényleg belefér; ha nem lehetséges, megmondja a legkisebbet.
  await page.click('#compress');
  await page.fill('#limit', '99');
  await page.selectOption('#limit-unit', 'MB');
  assert.equal(await page.isDisabled('#save-dialog button[value=ok]'), true);
  await page.fill('#limit', '700');
  await page.selectOption('#limit-unit', 'KB');
  await shot('14-egyeni-meret');
  const fitted = path.join(dir, 'egyeni.pdf');
  await answerDialogs(fitted);
  await page.click('#save-dialog button[value=ok]');
  await page.locator('#toast', { hasText: 'Elmentve' }).waitFor({ timeout: 90000 });
  await page.locator('#toast button', { hasText: 'Rendben' }).click();
  const { length } = await readFile(fitted);
  console.log('egyéni méret:', length);
  assert.ok(length <= 700 * 1024 && length > 400 * 1024, `méret: ${length}`);
  await page.click('#compress');
  await page.fill('#limit', '5');
  await page.selectOption('#limit-unit', 'KB');
  await page.click('#save-dialog button[value=ok]');
  await page.locator('#limit-dialog[open]').waitFor({ timeout: 90000 });
  assert.match(await page.textContent('#limit-text'), /legfeljebb \d+ KB méretűre/);
  await page.click('#limit-dialog button[value=cancel]');
  assert.equal((await readFile(fitted)).length, length);

  // A gépelt oldalhoz nem nyúl, a szkenneltre a képpel egy helyre kerül a szöveg.
  assert.match(await recognize(), /1 beszkennelt oldalon 1\d szót ismertem fel[\s\S]*1 oldalon eleve valódi szöveg/);
  const found = await readPages(await saveAs('ocr.pdf'));
  for (const word of ['Tisztelt', 'szerződés', 'őszi', 'életbe', 'türelmét']) assert.match(found[0].text, new RegExp(word));
  assert.equal(found[1].text, 'G1');
  const line = found[0].items.find((item) => item.str.includes('Tisztelt'));
  // A várt hely pontban: x = 260/2480*595, y = (3508-500)/3508*842
  assert.ok(Math.abs(line.transform[4] - 62.4) < 6 && Math.abs(line.transform[5] - 722) < 8, `hely: ${line.transform}`);

  // Átírás a felismert lapon, majd a mentett fájlt újra megnyitva még egyszer.
  const rewrite = async (n, text) => {
    await cell(1).dblclick();
    await settled(); // menet közben a lap még arrébb kerülhet
    await page.locator('[data-line]').nth(n).click();
    await page.locator('#writing').fill(text);
    if (shots) await shot(`7-szkennelt-${n}`);
    await page.click('#view-close');
  };
  await rewrite(0, 'Kedves Barátaink!');
  const first = await saveAs('atirt.pdf');
  assert.match((await readPages(first))[0].text, /őszi[\s\S]*Kedves Barátaink!/);
  assert.doesNotMatch(await texts(first), /Tisztelt/);
  await page.reload();
  await choose('#open', [first]);
  await waitPages(2);
  await rewrite(0, 'Második javítás');
  const second = await texts(await saveAs('atirt2.pdf'));
  assert.match(second, /Második javítás/);
  assert.match(second, /Kedves Barátaink!/);
});

test('szöveg, rajz, kiemelés a lapon, elforgatva is a helyén', async () => {
  // Keskeny ablakban az eszközváltás átméretezi a lapot: a beírt szöveg ekkor sem veszhet el.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1000, 800));
  await choose('#open', [await makePdf('T', 2, { field: true })]);
  await waitPages(2);
  await page.click('#edit');
  await page.locator('#view-sheet svg').waitFor();
  // Az egész lap látsszon, hogy a lap bármely pontjára kattinthassunk.
  while (await page.isEnabled('#view-out')) await page.click('#view-out');
  await page.waitForFunction(() => document.querySelector('#view-sheet').offsetHeight < document.querySelector('#view-page').clientHeight);
  const at = async (x, y) => {
    const box = await sheetBox();
    return [box.x + box.width * x, box.y + box.height * y];
  };
  const drag = async (tool, from, to) => {
    await page.click(`[data-tool=${tool}]`);
    await page.mouse.move(...await at(...from));
    await page.mouse.down();
    await page.mouse.move(...await at(...to), { steps: 6 });
    await page.mouse.up();
  };
  await page.mouse.click(...await at(0.5, 0.5));
  await page.keyboard.type('Árvíztűrő őszi\nmásodik sor');
  await drag('pen', [0.1, 0.7], [0.3, 0.8]);
  await drag('mark', [0.1, 0.1], [0.4, 0.2]);
  assert.equal(await page.locator('#view-sheet [data-mark]').count(), 3);
  await shot('5-szerkeszto');

  await page.click('#view-next');
  await page.waitForFunction(() => document.querySelector('#view-label').textContent.startsWith('2'));
  await page.click('#view-rotate');
  await page.waitForFunction(() => { const b = document.querySelector('#view-sheet').getBoundingClientRect(); return b.width > b.height; });
  await page.click('[data-tool=text]');
  await page.mouse.click(...await at(0.25, 0.5));
  await page.keyboard.type('forgatott', { delay: 40 }); // közben az eszköztár miatt újrarajzolódhat a lap
  await page.click('#view-close');
  await page.waitForFunction(() => document.querySelectorAll('#grid .paper svg').length === 2);

  const [one, two] = await readPages(await saveAs('jelolt.pdf'));
  assert.match(one.text, /T1.*Árvíztűrő őszi.*második sor/);
  const text = one.items.find((item) => item.str.includes('Árvíztűrő'));
  assert.ok(Math.abs(text.transform[4] - 297.5) < 3 && Math.abs(text.transform[5] - (421 - 14 * 0.9465)) < 3, `hely: ${text.transform}`);
  // 90 fokkal elforgatott lap: a nézet (0.25, 0.5) pontja a lapon alulról (0.25 magasság), balról a felénél van.
  assert.equal(two.rotate, 90);
  const turned = two.items.find((item) => item.str === 'forgatott').transform;
  assert.ok(Math.abs(turned[1]) > 10 && Math.abs(turned[0]) < 0.1, `irány: ${turned}`);
  assert.ok(Math.abs(turned[4] - (297.5 + 14 * 0.9465)) < 3 && Math.abs(turned[5] - 210.5) < 3, `hely: ${turned}`);
});

test('a kitakart szöveg nem nyerhető vissza', async () => {
  await choose('#open', [await makePdf('TITKOS', 2)]);
  await waitPages(2);
  await cell(1).dblclick();
  await page.locator('#view-sheet svg').waitFor();
  await page.click('[data-tool=box]');
  const box = await sheetBox();
  await page.mouse.move(box.x + box.width * 0.05, box.y + box.height * 0.05);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.2, { steps: 4 });
  await page.mouse.up();
  await shot('6-kitakaras');
  await page.click('#view-close');
  await recognize(); // a szövegfelismerés sem hozhatja vissza
  const file = await saveAs('takart.pdf');
  const [one, two] = await readPages(file);
  assert.equal(one.text, '');
  assert.equal(two.text, 'TITKOS2');
  const qpdf = await createQpdf(() => path.join(root, 'node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm'));
  qpdf.write('/t.pdf', await readFile(file));
  qpdf.run(['--qdf', '--object-streams=disable', '/t.pdf', '/plain.pdf']);
  const plain = Buffer.from(qpdf.read('/plain.pdf')).toString('latin1');
  assert.ok(plain.includes('(TITKOS2)'), 'a nem takart oldal szövege megvan');
  assert.ok(!plain.includes('TITKOS1'));
});

test('meglévő szöveg átírása, betűtípus, félkövér, dőlt, aláhúzott', async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const sheet = doc.addPage([595, 842]);
  ['Elso sor marad', 'Regi osszeg: 1000 Ft', 'Harmadik sor marad'].forEach((line, i) => sheet.drawText(line, { x: 60, y: 700 - i * 20, size: 13, font }));
  const source = path.join(dir, 'atirni.pdf');
  await writeFile(source, await doc.save());
  await choose('#open', [source]);
  await waitPages(1);
  await page.click('#edit');
  await page.locator('[data-line]').nth(1).click();
  const area = page.locator('#writing');
  assert.equal(await area.textContent(), 'Regi osszeg: 1000 Ft');
  assert.equal(await page.inputValue('#font-family'), 'tinos');
  await area.fill('Új összeg: 2500 Ft, őszi');
  await page.selectOption('#font-family', 'carlito');
  for (const style of ['bold', 'italic', 'underline']) await page.click(`[data-style=${style}]`);
  await shot('8-atiras');
  await page.click('#view-close');
  await page.waitForFunction(() => document.querySelectorAll('#grid .paper svg').length === 1);
  const file = await saveAs('atirva.pdf');
  const [{ text, items }] = await readPages(file);
  assert.match(text, /Elso sor marad/);
  assert.match(text, /Harmadik sor marad/);
  assert.doesNotMatch(text, /Regi|1000/);
  const line = items.find((item) => item.str.includes('Új összeg: 2500 Ft, őszi'));
  assert.ok(Math.abs(line.transform[4] - 60) < 1 && Math.abs(line.transform[5] - 680) < 1.5, `hely: ${line.transform}`);
  assert.match(Buffer.from(await readFile(file)).toString('latin1') + JSON.stringify(await fontsOf(file)), /Carlito-?BoldItalic/);

  await page.click('#undo');
  assert.match(await texts(await saveAs('vissza.pdf')), /Regi osszeg: 1000 Ft/);
});

/** Kis képernyőn a lap görgethető, és Macen az End billentyű is görget: a teteje legyen látható. */
const toTop = async () => { await settled(); await page.locator('#view-page').evaluate((node) => { node.scrollTop = 0; }); };
/** A lap üres részére kattint: az írás befejeződik. */
async function finishLine() {
  await toTop();
  const box = await sheetBox();
  await page.mouse.click(box.x + box.width * 0.95, box.y + 20);
  await page.locator('#writing').waitFor({ state: 'detached' });
  await settled(); // a lap a régi sor nélkül újrarajzolódik
}
const sheetImage = async () => { await toTop(); return (await page.locator('#view-sheet').screenshot()).toString('base64'); };

test('az átírt sor megtartja a fájl saját betűit, vegyes stílusát, és visszaállítható', async () => {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const load = async (name) => doc.embedFont(await readFile(path.join(root, 'dist/ui/fonts', name)), { subset: true });
  const [plain, bold] = [await load('Lora-400.ttf'), await load('Lora-700.ttf')];
  const sheet = doc.addPage([595, 400]);
  const start = 'A havi díj ';
  sheet.drawText(start, { x: 60, y: 300, size: 16, font: plain });
  sheet.drawText('12 500 Ft', { x: 60 + plain.widthOfTextAtSize(start, 16), y: 300, size: 16, font: bold, color: rgb(0.8, 0.1, 0.1) });
  const source = path.join(dir, 'vegyes.pdf');
  await writeFile(source, await doc.save());
  await choose('#open', [source]);
  await waitPages(1);
  await page.click('#edit');
  const line = page.locator('[data-line]').first();
  await line.waitFor({ state: 'attached' });
  const before = await sheetImage();

  // Stílus oda és vissza, majd ugyanaz a szöveg: pontosan az eredeti sor marad.
  await line.click();
  await page.locator('#writing').waitFor();
  assert.equal(await page.inputValue('#font-family'), 'eredeti');
  await page.click('[data-style=italic]');
  await page.locator('[data-style=italic][aria-pressed=true]').waitFor();
  await page.click('[data-style=italic]');
  await page.locator('[data-style=italic][aria-pressed=false]').waitFor();
  await finishLine();
  assert.equal(await page.locator('#view-sheet [data-mark]').count(), 0);
  assert.equal(await sheetImage(), before);

  await line.click();
  await page.locator('#writing').waitFor(); // a sor betűinek felismerése után nyílik meg
  await page.keyboard.press('End');
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('0'); // 12 500 → 10 500
  await finishLine();
  await page.click('#view-undo');
  assert.equal(await sheetImage(), before);

  await line.click();
  await page.locator('#writing').waitFor(); // a sor betűinek felismerése után nyílik meg
  await page.keyboard.press('End');
  await page.keyboard.type(' 00');
  await finishLine();
  await page.click('#view-close');
  const file = await saveAs('vegyes ki.pdf');
  const [{ text, items }] = await readPages(file);
  assert.match(text.replace(/\s+/g, ' '), /A havi díj 12 500 Ft 00/);
  assert.ok(Math.abs(items[0].transform[4] - 60) < 0.2 && Math.abs(items[0].transform[5] - 300) < 0.2, `hely: ${items[0].transform}`);
  const used = (await fontsOf(file)).join();
  assert.match(used, /Lora-Regular/);
  assert.match(used, /Lora-Bold/);
  assert.doesNotMatch(used, /Arimo|Tinos/);
});

test('képként lévő szöveg átírása a hozzá hasonló betűtípussal', async () => {
  const picture = await page.evaluate(async () => {
    await document.fonts.load('600 40px Lap-cormorant-garamond');
    const canvas = new OffscreenCanvas(1190, 800);
    const paint = canvas.getContext('2d');
    paint.fillStyle = '#fbf6ec';
    paint.fillRect(0, 0, 1190, 800);
    paint.fillStyle = '#7a1f2b';
    paint.font = '600 88px Lap-cormorant-garamond';
    paint.fillText('Meghívó egy estére', 120, 300);
    paint.fillText('a kertben, vacsorára', 120, 390);
    const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
    return bytes.toBase64();
  });
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(await readFile(path.join(root, 'dist/ui/fonts/Arimo-400.ttf')), { subset: true });
  const sheet = doc.addPage([595, 400]);
  sheet.drawImage(await doc.embedPng(Buffer.from(picture, 'base64')), { x: 0, y: 0, width: 595, height: 400 });
  // Láthatatlan, csak közelítőleg a helyén lévő felismert szöveg, ahogy a szkennerek is mentik.
  sheet.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
  sheet.drawText('Meghívó egy estére', { x: 61, y: 252, size: 36, font });
  sheet.drawText('a kertben, vacsorára', { x: 61, y: 207, size: 36, font });
  const source = path.join(dir, 'kepes.pdf');
  await writeFile(source, await doc.save());
  await choose('#open', [source]);
  await waitPages(1);
  await page.click('#edit');
  const line = page.locator('[data-line]').first();
  await line.waitFor({ state: 'attached' });
  await line.click();
  await page.locator('#writing').waitFor();
  assert.equal(await page.inputValue('#font-family'), 'cormorant-garamond');
  assert.ok(Math.abs(parseFloat((await page.locator('#edit-size b').textContent()).replace(',', '.')) - 44) < 1.5);
  await page.keyboard.press('End');
  await page.keyboard.type(' ma');
  await finishLine();
  await shot('9-kepes-atiras');
  // A változatlan szavak az eredeti kép részei maradnak.
  assert.equal(await page.locator('#view-sheet [data-mark] image').count(), 3);
  await page.click('#view-close');
  const file = await saveAs('kepes ki.pdf');
  assert.match((await texts(file)).replace(/\s+/g, ' '), /Meghívó egy estére ma/);
  assert.match((await fontsOf(file)).join(), /CormorantGaramond/);
});

async function makeBook(name, count) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(await readFile(path.join(root, 'dist/ui/fonts/Arimo-400.ttf')), { subset: true });
  for (let i = 1; i <= count; i++) {
    const sheet = doc.addPage(i === 2 ? [842, 595] : [595, 842]);
    sheet.drawText(`${name} ${i}. fejezet`, { x: 60, y: sheet.getHeight() - 100, size: 30, font });
    for (let j = 0; j < 20; j++) sheet.drawText(`Ez a(z) ${j + 1}. sor, benne őszi árvíztűrő szavak.`, { x: 60, y: sheet.getHeight() - 150 - j * 18, size: 12, font });
  }
  doc.getPage(count - 1).setRotation(degrees(90));
  const link = (rect, action) => doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], ...action }));
  doc.getPage(0).node.set(PDFName.of('Annots'), doc.context.obj([
    link([60, 730, 300, 780], { Dest: [doc.getPage(Math.min(2, count - 1)).ref, 'Fit'] }),
    link([60, 600, 300, 700], { A: { S: 'URI', URI: PDFString.of('https://example.com/') } }),
  ]));
  const file = path.join(dir, `${name}.pdf`);
  await writeFile(file, await doc.save());
  return file;
}
test('oldalsáv: ugrás a lapok kis képeivel és a tartalomjegyzékkel', async () => {
  const file = await makeBook('Regény', 9);
  const doc = await PDFDocument.load(await readFile(file));
  const { context } = doc;
  const root = context.nextRef();
  const refs = ['Első rész', 'Második rész'].map(() => context.nextRef());
  const child = context.nextRef();
  const entry = (title, index, more) => context.obj({ Title: PDFHexString.fromText(title), Dest: [doc.getPage(index).ref, 'Fit'], ...more });
  context.assign(refs[0], entry('Első rész', 0, { Parent: root, Next: refs[1], First: child, Last: child, Count: 1 }));
  context.assign(child, entry('Őszi fejezet', 3, { Parent: refs[0] }));
  context.assign(refs[1], entry('Második rész', 6, { Parent: root, Prev: refs[0] }));
  context.assign(root, context.obj({ Type: 'Outlines', First: refs[0], Last: refs[1], Count: 3 }));
  doc.catalog.set(PDFName.of('Outlines'), root);
  await writeFile(file, await doc.save());

  await choose('#open', [file]);
  const minis = page.locator('#side-pages button');
  await minis.first().locator('img').waitFor();
  assert.equal(await minis.count(), 9);
  assert.equal(await minis.nth(8).locator('img').count(), 0); // a távoli lapok képe csak odagörgetve készül el
  const here = () => page.locator('#side-pages [aria-current]').getAttribute('aria-label');
  assert.equal(await here(), '1. oldal');
  await minis.nth(4).click();
  assert.equal(await page.inputValue('#reader-page'), '5');
  assert.equal(await here(), '5. oldal');
  await shot('20-oldalsav');

  // Olvasás közben a sáv követi a lapot, az utolsóra ugorva is az utolsó a jelölt.
  await page.locator('#reader-scroll').evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await page.waitForFunction(() => document.querySelector('#side-pages [aria-current]').getAttribute('aria-label') === '9. oldal');
  await minis.nth(8).locator('img').waitFor();
  const inside = await page.evaluate(() => {
    const [a, b] = ['#side-pages', '#side-pages [aria-current]'].map((selector) => document.querySelector(selector).getBoundingClientRect());
    return b.top >= a.top && b.bottom <= a.bottom + 1;
  });
  assert.ok(inside);

  await page.click('#side-tabs [data-tab=chapters]');
  assert.deepEqual(await page.locator('#side-chapters button').evaluateAll((nodes) => nodes.map((node) => [...node.children].map((part) => part.textContent))),
    [['Első rész', '1'], ['Őszi fejezet', '4'], ['Második rész', '7']]);
  await page.locator('#side-chapters button', { hasText: 'Őszi' }).click();
  assert.equal(await page.inputValue('#reader-page'), '4');
  assert.equal(await page.locator('#side-chapters [aria-current] span').textContent(), 'Őszi fejezet');
  await shot('21-tartalom');

  // Elrejtve az olvasott hely megmarad, és a következő megnyitáskor sem jelenik meg.
  await page.click('#reader-side-toggle');
  assert.equal(await page.isVisible('#reader-side'), false);
  await page.waitForTimeout(100);
  assert.equal(await page.inputValue('#reader-page'), '4');
  await page.reload();
  await choose('#open', [file]);
  await page.locator('#reader .leaf canvas').first().waitFor();
  assert.equal(await page.isVisible('#reader-side'), false);
  await page.click('#reader-side-toggle');
  assert.equal(await page.isVisible('#side-pages'), true);
});

const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

test('megtekintő: olvasás, keresés, másolás, nyomtatás, hivatkozás', async () => {
  await choose('#open', [await makeBook('Könyv', 5)]);
  await page.locator('#reader .leaf canvas').first().waitFor();
  assert.equal(await page.locator('#reader .leaf').count(), 5);
  assert.equal(await page.isVisible('#toolbar'), false);
  assert.match(await page.title(), /^Könyv\.pdf/);
  await page.locator('.leaf .textLayer span').first().waitFor({ state: 'attached' });
  await page.waitForTimeout(300);
  await shot('10-megtekinto');

  // A láthatatlan szöveg pontosan a kép fölött van: a fejezetcím szélessége egyezik a betűtípuséval.
  const spot = await page.evaluate(() => {
    const [leaf] = document.querySelectorAll('.leaf');
    const span = [...leaf.querySelectorAll('.textLayer span')].find((node) => node.textContent.includes('fejezet'));
    const [a, b] = [leaf.getBoundingClientRect(), span.getBoundingClientRect()];
    return [(b.left - a.left) / a.width * 595, (b.bottom - a.top) / a.height * 842];
  });
  assert.ok(Math.abs(spot[0] - 60) < 1.5 && Math.abs(spot[1] - 106) < 8, `szövegréteg: ${spot}`);
  await page.locator('.leaf .textLayer span', { hasText: ' 15. sor' }).first().click({ clickCount: 3 });
  assert.match(await page.evaluate(() => String(getSelection())), /15\. sor, benne őszi árvíztűrő szavak/);

  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('KONYV 4. feJEZ');
  await page.locator('#reader-hits', { hasText: '1 / 1' }).waitFor();
  await page.waitForFunction(() => CSS.highlights.get('mostani').size === 1);
  assert.equal(await page.inputValue('#reader-page'), '4');
  await page.fill('#reader-query', 'arvizturo');
  await page.locator('#reader-hits', { hasText: '/ 100' }).waitFor();
  await page.waitForFunction(() => CSS.highlights.get('talalat').size > 10);
  await shot('11-kereses');
  await page.keyboard.press('Escape');

  await page.fill('#reader-page', '1');
  await page.keyboard.press('Enter');
  const width = () => page.locator('.leaf').first().evaluate((node) => node.offsetWidth);
  const fitted = await width();
  await page.click('#reader-in');
  assert.ok(await width() > fitted);
  await page.click('#reader-fit');
  assert.equal(await width(), fitted);
  await page.locator('.leaf a').first().click(); // belső hivatkozás a 3. oldalra
  await page.waitForFunction(() => document.querySelector('#reader-page').value === '3');
  await page.fill('#reader-page', '1');
  await page.keyboard.press('Enter');
  await app.evaluate(({ dialog, shell }) => {
    globalThis.asked = [];
    dialog.showMessageBox = async (_win, { detail }) => { globalThis.asked.push(detail); return { response: 0 }; };
    shell.openExternal = async (url) => { globalThis.asked.push(url); };
  });
  await page.locator('.leaf a[title^=https]').click();
  for (let i = 0; i < 50 && await app.evaluate(() => globalThis.asked.length) < 2; i++) await page.waitForTimeout(100);
  assert.deepEqual(await app.evaluate(() => globalThis.asked), ['https://example.com/', 'https://example.com/']);

  // Nyomtatás: a rendszer ablaka helyett PDF-be, mert azon ugyanaz az elrendezés látszik.
  await page.evaluate(() => { window.print = () => { window.printed = true; }; });
  await page.click('#reader-print');
  await page.waitForFunction(() => window.printed, null, { timeout: 60000 });
  const printed = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.printToPDF({ preferCSSPageSize: true, pageSize: 'A4' })).toString('base64'));
  const paper = await getDocument({ data: new Uint8Array(Buffer.from(printed, 'base64')), verbosity: 0 }).promise;
  if (shots) await writeFile(path.join(shots, 'nyomtatas.pdf'), Buffer.from(printed, 'base64'));
  assert.equal(paper.numPages, 5);
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));

  // Olvasás után nincs mit menteni; a szerkesztés és vissza ugyanoda visz.
  await page.fill('#reader-page', '4');
  await page.keyboard.press('Enter');
  await page.click('#reader-edit');
  await page.locator('#grid .page').nth(3).waitFor();
  assert.equal(await page.isDisabled('#undo'), true);
  await cell(4).click();
  await page.click('[data-act=rotate]');
  await page.click('#read');
  await page.waitForFunction(() => document.querySelector('#reader-page').value === '4');
  await page.waitForFunction(() => { const { width: w, height: h } = document.querySelectorAll('.leaf')[3]?.getBoundingClientRect() ?? {}; return w > h; });
  await page.locator('.leaf').nth(3).locator('canvas').waitFor();
  await shot('12-forgatva');
});

test('dupla kattintás és „Megnyitás ezzel”: az üres ablakba, utána új ablakba', async () => {
  // Szétbontott ékezetekkel, ahogy a Mac adja át a neveket.
  const [one, two] = [await makeBook('Első'.normalize('NFD'), 2), await makeBook('Második könyv'.normalize('NFD'), 1)];
  const exe = process.env.PDF_ASZTAL_EXE;
  const mac = process.platform === 'darwin';
  const env = { ...process.env, LC_ALL: 'C.UTF-8' };
  const open = async (file) => {
    if (mac && exe) spawn('/usr/bin/open', ['-a', exe.replace(/\/Contents\/.*/, ''), file], { stdio: 'inherit' });
    else if (mac) await app.evaluate(({ app: electron }, target) => electron.emit('open-file', { preventDefault() {} }, target), file);
    else {
      const program = exe ?? await app.evaluate(() => process.execPath);
      spawn(program, [...(exe ? [] : [root]), ...(process.platform === 'linux' ? ['--no-sandbox'] : []), file], { env, stdio: 'ignore' });
    }
  };
  // Az újratöltött kezdőlap jelentse be, hogy üres, mielőtt a fájl megérkezik.
  await page.evaluate(() => window.desktop.report({ dirty: false, empty: true }));
  await open(one);
  await page.locator('#reader .leaf canvas').first().waitFor();
  assert.match(await page.title(), /^Első\.pdf/);
  const opened = app.waitForEvent('window');
  await open(two);
  const other = await opened;
  await other.locator('#reader .leaf canvas').first().waitFor();
  assert.match(await other.title(), /^Második könyv\.pdf/);
  assert.match(await page.title(), /^Első\.pdf/);
  // Csak olvastuk: bezáráskor nem kérdez.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.getTitle().startsWith('Második')).close());
  for (let i = 0; i < 50 && await windowCount() > 1; i++) await new Promise((done) => { setTimeout(done, 100); });
  assert.equal(await windowCount(), 1);
});

test('űrlap kitöltése olvasás közben, a mezők a mentett fájlban is megmaradnak', async () => {
  const doc = await PDFDocument.create();
  const form = doc.getForm();
  const [first, second] = [doc.addPage([595, 842]), doc.addPage([595, 842])];
  const name = form.createTextField('nev');
  for (const sheet of [first, second]) name.addToPage(sheet, { x: 120, y: 700, width: 250, height: 22 });
  const notes = form.createTextField('megjegyzes');
  notes.enableMultiline();
  notes.addToPage(first, { x: 120, y: 560, width: 250, height: 100 });
  const tax = form.createTextField('adoszam');
  tax.setMaxLength(10);
  tax.enableCombing();
  tax.addToPage(first, { x: 120, y: 520, width: 250, height: 24 });
  form.createCheckBox('elfogad').addToPage(first, { x: 120, y: 480, width: 18, height: 18 });
  const radio = form.createRadioGroup('valasz');
  radio.addOptionToPage('igen', first, { x: 120, y: 440, width: 18, height: 18 });
  radio.addOptionToPage('nem', first, { x: 180, y: 440, width: 18, height: 18 });
  const county = form.createDropdown('megye');
  county.addOptions(['Pest', 'Vas', 'Zala']);
  county.addToPage(first, { x: 120, y: 400, width: 150, height: 22 });
  const source = path.join(dir, 'urlap.pdf');
  await writeFile(source, await doc.save());

  await choose('#open', [source]);
  const field = (label) => page.locator('.leaf').first().locator(`.field[aria-label=${label}]`);
  await field('nev').waitFor();
  // Egymást érő átméretezések után is csak egyszer szerepelhet minden mező és szövegréteg.
  for (let i = 0; i < 12; i++) {
    await page.evaluate(async (wait) => {
      document.querySelector('#reader-in').click();
      await new Promise((done) => { setTimeout(done, wait); });
      document.querySelector('#reader-out').click();
    }, i * 8);
    await page.waitForTimeout(200);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.leaf')].every((leaf) => (
      leaf.querySelectorAll('.field[aria-label=nev]').length < 2 && leaf.querySelectorAll('.textLayer').length < 2))));
  }
  await field('nev').waitFor();
  assert.equal(await page.isVisible('#form-hint'), true);
  assert.equal(await page.isVisible('#reader-save'), false);
  await field('nev').click();
  await page.keyboard.type('Őry Tűzkő Ödön');
  await page.keyboard.press('Tab');
  await page.keyboard.type('első sor\nmásodik sor');
  await page.keyboard.press('Tab'); // a kirajzolás közben sem vész el a fókusz
  await page.keyboard.type('12345678901');
  await field('elfogad').click();
  await field('valasz').nth(0).click();
  await field('valasz').nth(1).click();
  await field('megye').selectOption('Vas');
  await page.waitForFunction(() => !document.querySelector('.leaf .fresh'));
  await shot('13-urlap');
  // Az azonos nevű mező a másik lapon is kitöltődik.
  await page.waitForFunction(() => document.querySelectorAll('.leaf')[1].querySelector('.field').value === 'Őry Tűzkő Ödön');
  assert.equal(await field('valasz').nth(0).isChecked(), false);

  const file = await saveAs('kitoltve.pdf', '#reader-save');
  if (shots) await writeFile(path.join(shots, 'kitoltve.pdf'), await readFile(file));
  assert.equal(await page.isVisible('#reader-save'), false);
  assert.match((await fontsOf(file)).join(), /Arimo/); // az ő és ű más programban is látszik
  const saved = (await PDFDocument.load(await readFile(file))).getForm();
  assert.equal(saved.getTextField('nev').getText(), 'Őry Tűzkő Ödön');
  assert.match(saved.getTextField('megjegyzes').getText(), /első sor[\r\n]+második sor/);
  assert.equal(saved.getTextField('adoszam').getText(), '1234567890');
  assert.equal(saved.getCheckBox('elfogad').isChecked(), true);
  assert.equal(saved.getRadioGroup('valasz').getSelected(), 'nem');
  assert.deepEqual(saved.getDropdown('megye').getSelected(), ['Vas']);

  // Újra megnyitva ott vannak az értékek; a visszavonás a szerkesztőben az űrlapra is hat.
  await page.reload();
  await choose('#open', [file]);
  await field('nev').waitFor();
  assert.equal(await field('nev').inputValue(), 'Őry Tűzkő Ödön');
  assert.equal(await field('valasz').nth(1).isChecked(), true);
  await field('nev').fill('Másvalaki');
  await field('elfogad').click();
  await page.click('#reader-edit');
  await page.click('#undo');
  await page.click('#undo');
  await page.click('#read');
  await field('nev').waitFor();
  assert.equal(await field('nev').inputValue(), 'Őry Tűzkő Ödön');
  assert.equal(await field('elfogad').isChecked(), true);
});

test('lefotózott papír kiegyenesítése és kivilágosítása', async () => {
  // Sötét asztalon fekvő, trapézzá torzult, árnyékos lap.
  const photo = await page.evaluate(async () => {
    const sheet = new OffscreenCanvas(1240, 1754);
    const ink = sheet.getContext('2d');
    ink.fillStyle = '#fff';
    ink.fillRect(0, 0, 1240, 1754);
    ink.fillStyle = '#1a1a40';
    ink.font = '64px Arial, sans-serif';
    for (let i = 0; i < 14; i++) ink.fillText(`${i + 1}. sor a papíron, őszi levél`, 130, 200 + i * 105);
    const table = new OffscreenCanvas(1800, 2400);
    const paint = table.getContext('2d');
    paint.fillStyle = '#4a3526';
    paint.fillRect(0, 0, 1800, 2400);
    for (let i = 0; i < 1900; i++) {
      const t = i / 1900;
      const [left, right] = [330 - 150 * t, 1450 + 190 * t];
      paint.drawImage(sheet, 0, t * 1754, 1240, 1754 / 1900, left, 230 + i, right - left, 1.6);
    }
    const shade = paint.createLinearGradient(0, 0, 1800, 2400);
    shade.addColorStop(0, 'rgba(60,45,10,.1)');
    shade.addColorStop(1, 'rgba(40,30,20,.45)');
    paint.fillStyle = shade;
    paint.fillRect(0, 0, 1800, 2400);
    return new Uint8Array(await (await table.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer()).toBase64();
  });
  const file = path.join(dir, 'foto.jpg');
  await writeFile(file, Buffer.from(photo, 'base64'));
  await choose('#open', [file]);
  await page.locator('#photo-dialog[open][aria-busy=false]').waitFor();
  const corners = await page.locator('#photo-stage button').evaluateAll((list) => list.map((node) => [parseFloat(node.style.left) * 18, parseFloat(node.style.top) * 24]));
  const wanted = [[330, 230], [1450, 230], [1640, 2130], [180, 2130]];
  corners.forEach(([x, y], i) => assert.ok(Math.hypot(x - wanted[i][0], y - wanted[i][1]) < 30, `sarok ${i}: ${corners}`));
  await shot('15-foto');
  await page.click('#photo-dialog button[value=ok]');
  await waitPages(1);
  await page.locator('#grid img').waitFor();
  const lit = await page.evaluate(async () => {
    const image = document.querySelector('#grid img');
    const paint = new OffscreenCanvas(image.naturalWidth, image.naturalHeight).getContext('2d');
    paint.drawImage(image, 0, 0);
    return [[0.02, 0.02], [0.98, 0.02], [0.98, 0.98], [0.02, 0.98], [0.5, 0.95]].map(([x, y]) => (
      Math.min(...paint.getImageData(Math.floor(image.naturalWidth * x), Math.floor(image.naturalHeight * y), 1, 1).data.slice(0, 3))));
  });
  assert.ok(lit.every((value) => value > 235), `fehér: ${lit}`);
  assert.match(await recognize(), /1 beszkennelt oldalon \d+ szót ismertem fel/);
  const text = await texts(await saveAs('foto.pdf'));
  assert.ok((text.match(/papíron/g) ?? []).length >= 12, text);
  // Később is igazítható, és visszavonható.
  await cell(1).hover();
  await cell(1).locator('[data-quick=photo]').click();
  await page.locator('#photo-dialog[open][aria-busy=false]').waitFor();
  await page.click('#photo-dialog input[value=fekete]');
  await page.click('#photo-dialog button[value=cancel]');
  // Ahol nincs papír, ott nem kérdez.
  await page.reload();
  await page.locator('#home').waitFor();
  const plain = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(900, 600);
    const paint = canvas.getContext('2d');
    const sky = paint.createLinearGradient(0, 0, 0, 600);
    sky.addColorStop(0, '#3f74c9'); sky.addColorStop(1, '#2f6a2f');
    paint.fillStyle = sky;
    paint.fillRect(0, 0, 900, 600);
    return new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer()).toBase64();
  });
  await writeFile(path.join(dir, 'taj.png'), Buffer.from(plain, 'base64'));
  await choose('#open', [path.join(dir, 'taj.png')]);
  await waitPages(1);
});

test('oldalszám, vízjel és jelszó', async () => {
  await choose('#open', [await makePdf('N', 3)]);
  await waitPages(3);
  await cell(3).hover();
  await cell(3).locator('[data-quick=rotate]').click();
  await page.click('#stamp');
  await page.selectOption('#number-format', 'n/N');
  await page.selectOption('#number-place', 'bottom-right');
  await page.fill('#watermark-text', 'BIZALMAS ŐRZÉS');
  await shot('16-oldalszam');
  await page.click('#stamp-dialog button[value=ok]');
  await page.waitForFunction(() => document.querySelectorAll('#grid .paper svg').length === 3);
  await shot('17-vizjel');
  const file = await saveAs('szamozott.pdf');
  if (shots) await writeFile(path.join(shots, 'szamozott.pdf'), await readFile(file));
  const before = await readPages(file);
  before.forEach(({ text }, i) => { assert.match(text, new RegExp(`${i + 1} / 3`)); assert.match(text, /BIZALMAS ŐRZÉS/); });
  const number = before[0].items.find(({ str }) => str.includes('1 / 3')).transform;
  assert.ok(number[4] > 520 && number[4] < 570 && number[5] < 45 && number[5] > 15, `hely: ${number}`);

  // Törlés után a számok követik a sorrendet, a fájl csak jelszóval nyílik.
  await cell(1).hover();
  await cell(1).locator('[data-quick=delete]').click();
  await waitPages(2);
  await page.click('#save');
  await page.check('#lock-on');
  assert.equal(await page.isDisabled('#save-dialog button[value=ok]'), true);
  await page.fill('#lock-password', 'Őrült jó jelszó');
  await shot('18-jelszo');
  const locked = path.join(dir, 'zarolt.pdf');
  await answerDialogs(locked);
  await page.click('#save-dialog button[value=ok]');
  await page.locator('#toast', { hasText: 'Elmentve' }).waitFor({ timeout: 60000 });
  const data = new Uint8Array(await readFile(locked));
  await assert.rejects(getDocument({ data: data.slice(), verbosity: 0 }).promise, /password/i);
  const opened = await getDocument({ data, password: 'Őrült jó jelszó', verbosity: 0 }).promise;
  const words = (await (await opened.getPage(1)).getTextContent()).items.map(({ str }) => str).join(' ');
  assert.match(words, /N2/);
  assert.match(words, /1 \/ 2/);

  // Üresre állítva mindkettő eltűnik.
  await page.locator('#toast button', { hasText: 'Rendben' }).click();
  await page.click('#stamp');
  await page.uncheck('#number-on');
  await page.uncheck('#watermark-on');
  await page.click('#stamp-dialog button[value=ok]');
  assert.equal((await texts(await saveAs('tiszta.pdf'))).trim(), 'N2 N3');
});

/** Egy kis valódi irat: cím, tördelt bekezdés, táblázat, kép, a második lapon két hasáb, a harmadikon beszkennelt szöveg. */
async function makeLetter() {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const fontAt = async (name) => doc.embedFont(await readFile(path.join(root, 'dist/ui/fonts', name)), { subset: true });
  const [regular, bold] = [await fontAt('Arimo-400.ttf'), await fontAt('Arimo-700.ttf')];
  const wrap = (sheet, text, { x, y, width, size = 11 }) => {
    let line = '';
    for (const word of text.split(' ')) {
      if (regular.widthOfTextAtSize(`${line} ${word}`, size) > width) { sheet.drawText(line, { x, y, size, font: regular }); y -= size * 1.35; line = word; }
      else line = line ? `${line} ${word}` : word;
    }
    sheet.drawText(line, { x, y, size, font: regular });
    return y;
  };
  const story = 'Az őszi túra szombaton reggel nyolckor indul a főtérről, és estére mindenki hazaér. Kérjük, hogy a résztvevők hozzanak magukkal meleg ruhát, esőkabátot és elegendő innivalót, mert az út hosszú.';
  const first = doc.addPage([595, 842]);
  first.drawText('Meghívó a túrára', { x: (595 - bold.widthOfTextAtSize('Meghívó a túrára', 22)) / 2, y: 760, size: 22, font: bold });
  let y = wrap(first, story, { x: 70, y: 715, width: 455 });
  first.drawText('Fontos: ', { x: 70, y: y - 30, size: 11, font: bold, color: rgb(0.8, 0.1, 0.1) });
  first.drawText('jelentkezni péntekig lehet.', { x: 70 + bold.widthOfTextAtSize('Fontos: ', 11), y: y - 30, size: 11, font: regular });
  y -= 70;
  [['Tétel', 'Darab', 'Ár'], ['Buszjegy', '2', '1 200 Ft'], ['Ebéd', '1', '3 500 Ft']].forEach((row, i) => {
    row.forEach((text, k) => {
      first.drawRectangle({ x: 70 + k * 150, y: y - i * 22 - 7, width: 150, height: 22, borderWidth: 1, borderColor: rgb(0.4, 0.4, 0.4) });
      first.drawText(text, { x: 76 + k * 150, y: y - i * 22, size: 11, font: i ? regular : bold });
    });
  });
  first.drawEllipse({ x: 297, y: 380, xScale: 90, yScale: 60, color: rgb(0.2, 0.5, 0.4) });
  const second = doc.addPage([595, 842]);
  wrap(second, `Balra kezdődik. ${story}`, { x: 60, y: 760, width: 225 });
  wrap(second, `Jobbra folytatódik. ${story}`, { x: 315, y: 760, width: 225 });
  const paper = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1240, height: 1754 });
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#fff'; pen.fillRect(0, 0, 1240, 1754);
    pen.fillStyle = '#111'; pen.font = '44px Lap-arimo';
    pen.fillText('Beszkennelt nyugta a boltból', 150, 250);
    return canvas.toDataURL('image/png');
  });
  doc.addPage([595, 842]).drawImage(await doc.embedPng(paper), { x: 0, y: 0, width: 595, height: 842 });
  const file = path.join(dir, 'Túra meghívó.pdf');
  await writeFile(file, await doc.save());
  return file;
}

test('mentés Wordbe, képekbe és sima szövegbe', async () => {
  await choose('#open', [await makeLetter()]);
  await waitPages(3);
  const exportTo = async (format, file, folder) => {
    await answerDialogs(file, folder);
    await page.click('#save');
    await page.selectOption('#format', format);
    assert.equal(await page.isVisible('#quality'), false);
    await shot('19-export');
    await page.click('#save-dialog button[value=ok]');
    await page.locator('#toast', { hasText: 'Elmentve' }).waitFor({ timeout: 90000 });
    await page.locator('#toast button', { hasText: 'Rendben' }).click();
  };
  const word = path.join(dir, 'meghívó.docx');
  await exportTo('docx', word);
  if (shots) await writeFile(path.join(shots, 'export.docx'), await readFile(word));
  const files = unzipSync(await readFile(word));
  const xml = strFromU8(files['word/document.xml']);
  const paragraphs = [...xml.matchAll(/<w:p>.*?<\/w:p>/gs)].map(([part]) => ({ part, text: [...part.matchAll(/<w:t [^>]*>([^<]*)|<w:tab\/>/g)].map((match) => match[1] ?? '\t').join('') }));
  const words = paragraphs.map(({ text }) => text);
  assert.equal(words[0], 'Meghívó a túrára');
  assert.match(paragraphs[0].part, /<w:jc w:val="center"\/>.*<w:b\/>/s);
  assert.match(words[1], /^Az őszi túra .* mert az út hosszú\.$/); // a tördelt sorok egy bekezdés
  assert.ok(words.includes('Fontos: jelentkezni péntekig lehet.'));
  assert.ok(words.includes('Buszjegy\t2\t1 200 Ft'));
  const left = words.findIndex((text) => /^Balra kezdődik\. .* hosszú\.$/.test(text));
  assert.ok(left > 0 && /^Jobbra folytatódik\. .* hosszú\.$/.test(words[left + 1]), words.join('|'));
  assert.match(words.at(-1), /Beszkennelt nyugta a boltból/); // felismerés külön gomb nélkül is
  assert.ok(Object.keys(files).filter((name) => name.startsWith('word/media/')).length >= 2);

  const text = path.join(dir, 'meghívó.txt');
  await exportTo('txt', text);
  assert.match(await readFile(text, 'utf8'), /^\ufeffMeghívó a túrára\r\nAz őszi[\s\S]*Ebéd\t1\t3 500 Ft[\s\S]*Beszkennelt nyugta/);

  const folder = path.join(dir, 'kepek');
  await mkdir(folder);
  await exportTo('jpg', undefined, folder);
  assert.deepEqual((await readdir(folder)).map((name) => name.normalize('NFC')).sort(), [1, 2, 3].map((n) => `Túra meghívó - ${n}. oldal.jpg`));
  const [sample] = await readdir(folder);
  assert.deepEqual([...(await readFile(path.join(folder, sample))).subarray(0, 2)], [0xff, 0xd8]);
});

test('licencek a programban', async () => {
  await page.click('#about');
  const text = page.locator('#licenses');
  await page.waitForFunction(() => document.querySelector('#licenses').textContent.length > 1000);
  assert.match(await text.textContent(), /Minden jog fenntartva[\s\S]*pdfjs-dist[\s\S]*Tesseract OCR/);
});

test('hibás fájlra érthető üzenet, a program használható marad', async () => {
  const broken = path.join(dir, 'rossz.pdf');
  await writeFile(broken, 'ez nem pdf');
  await choose('#open', [broken]);
  await page.locator('#toast.bad', { hasText: 'rossz.pdf' }).waitFor();
  await page.locator('#toast button').click();
  await choose('#open', [await makePdf('H', 1)]);
  await waitPages(1);
});
