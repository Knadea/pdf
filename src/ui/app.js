import { chunks, moveBefore, parseRanges } from './ranges.js';
import { addSource, hasWidgets, isImage, isScan, pageSize, renderRedacted, sources, thumbnail } from './sources.js';
import { covers, marksToSvg, overlaps, skipped } from '../marks.js';
import { FACES, faceFile } from '../fonts.js';
import { embedded } from './glyphs.js';
import { createEditor } from './editor.js';
import { createReader } from './reader.js';
import { adjustPhoto, findPaper } from './photo.js';
import { ready, restamped, stampOf, stamped } from './stamps.js';
import { fieldsOf, filled, withValue } from './forms.js';
import { runJob } from './jobs.js';
import { convert } from './export.js';
import { recognize } from './ocr.js';

const $ = (selector) => document.querySelector(selector);
const icon = (name) => `<svg><use href="#i-${name}"/></svg>`;
const grid = $('#grid');

// ---------------------------------------------------------------- állapot
let pages = []; // {id, file, number, rotation}: sosem módosítjuk helyben
let selected = new Set();
let anchor = null;
let nextId = 1;
const past = [];
const future = [];
let savedPages = pages;
let reading = false; // megtekintő (true) vagy a lapok és eszközök nézete

const makePage = (file, number) => ({ id: nextId++, file, number, rotation: 0 });
const allPagesOf = (file) => Array.from({ length: sources[file].count }, (_, i) => makePage(file, i + 1));

function commit(list, nextSelected = selected) {
  const next = restamped(list); // az oldalszámok kövessék a sorrendet
  past.push(pages);
  if (past.length > 200) past.shift();
  future.length = 0;
  apply(next, nextSelected);
}
function apply(next, nextSelected) {
  pages = next;
  const ids = new Set(pages.map((page) => page.id));
  selected = new Set([...nextSelected].filter((id) => ids.has(id)));
  report();
  render();
}
function report() {
  $('#reader-save').hidden = pages === savedPages;
  window.desktop.report({ dirty: pages.length > 0 && pages !== savedPages, empty: !pages.length });
}
function timeTravel(from, to) {
  if (!from.length) return;
  to.push(pages);
  apply(from.pop(), selected);
}

// A beépített betűtípusok; mindegyik csak akkor töltődik be, amikor kell.
for (const face of FACES) {
  document.fonts.add(new FontFace(`Lap-${face.family}`, `url(${faceFile(face)})`, { weight: String(face.weight), style: face.italic ? 'italic' : 'normal' }));
}

// ---------------------------------------------------------------- lapok rajzolása
const cells = new Map();
const addTile = document.createElement('button');
addTile.id = 'add-tile';
addTile.innerHTML = `${icon('add')}<span>Fájlok<br>hozzáadása</span>`;
const visible = new Set();
const observer = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) { visible.delete(target); continue; }
    visible.add(target);
    if (!target.thumb) loadThumb(target);
  }
}, { root: $('#scroll'), rootMargin: '500px' });

async function loadThumb(cell, wanted = () => visible.has(cell)) {
  const { page } = cell;
  const thumb = await thumbnail(page, wanted);
  if (!thumb || (cell.page !== page && cell.thumb)) return;
  cell.thumb = thumb;
  const paper = document.createElement('div');
  paper.className = 'paper';
  const img = new Image();
  img.src = thumb.url;
  img.alt = '';
  paper.append(img);
  cell.querySelector('.sheet').replaceChildren(paper);
  drawThumbMarks(cell);
  fitThumb(cell);
}

async function drawThumbMarks(cell) {
  const { page } = cell;
  if (!page.marks?.length) { cell.querySelector('.paper svg')?.remove(); return; }
  const { width, height } = await pageSize(page);
  const paper = cell.querySelector('.paper');
  if (cell.page !== page || !paper) return;
  paper.querySelector('svg')?.remove();
  paper.insertAdjacentHTML('beforeend', `<svg class="marks" viewBox="0 0 ${width} ${height}">${marksToSvg(page.marks)}</svg>`);
}

function fitThumb(cell) {
  const img = cell.querySelector('.paper');
  if (!img) return;
  const size = cell.parentElement === grid ? Number($('#zoom').value) : 130;
  const { width, height } = cell.thumb;
  const turned = cell.page.rotation % 180 !== 0;
  const [w, h] = turned ? [height, width] : [width, height];
  const scale = Math.min((size - 18) / w, (size * 1.3 - 6) / h);
  img.style.width = `${width * scale}px`;
  img.style.height = `${height * scale}px`;
  // Az elforgatott kép a cellán belül középen marad, a helyfoglalása is a forgatott méret.
  img.style.margin = turned ? `${((width - height) * scale) / 2}px ${((height - width) * scale) / 2}px` : '0';
  img.style.transform = `rotate(${cell.page.rotation}deg)`;
}

function makeCell(page) {
  const cell = document.createElement('div');
  cell.className = 'page';
  cell.draggable = true;
  cell.setAttribute('role', 'listitem');
  cell.style.setProperty('--file', sources[page.file].color);
  cell.title = `${sources[page.file].name}, ${page.number}. oldal`;
  cell.innerHTML = `<div class="sheet"><div class="blank"></div></div>
    <button class="tick" role="checkbox">${icon('check')}</button>
    <div class="quick">
      <button data-quick="view" title="Megnézés nagyban" aria-label="Megnézés nagyban">${icon('zoom')}</button>
      <button data-quick="rotate" title="Forgatás" aria-label="Forgatás">${icon('rotate')}</button>
      ${sources[page.file].photo ? `<button data-quick="photo" title="Fotó igazítása" aria-label="Fotó igazítása">${icon('photo')}</button>` : ''}
      <button data-quick="delete" title="Törlés" aria-label="Törlés" class="danger">${icon('trash')}</button>
    </div><div class="label"></div>`;
  return cell;
}

function render() {
  const any = pages.length > 0;
  if (!any) reading = false;
  $('#toolbar').hidden = reading || (!any && !past.length);
  $('#home').hidden = any;
  $('#work').hidden = !any || reading;
  $('#reader').hidden = $('#reader-bar').hidden = !reading;
  if (!any) $('#form-hint').hidden = true;
  document.title = any ? `${sources[pages[0].file].name} – PDF Asztal` : 'PDF Asztal';
  if (reading) reader.show();
  else reader.hide();

  const keep = new Set(pages.map((page) => page.id));
  for (const [id, cell] of cells) {
    if (keep.has(id)) continue;
    observer.unobserve(cell);
    visible.delete(cell);
    cell.remove();
    cells.delete(id);
  }
  if (!addTile.isConnected) grid.append(addTile);
  let at = grid.firstChild;
  pages.forEach((page, i) => {
    let cell = cells.get(page.id);
    const fresh = !cell;
    if (fresh) {
      cell = makeCell(page);
      cells.set(page.id, cell);
    }
    const turned = cell.page?.rotation !== page.rotation;
    const before = cell.page;
    const redrawn = before?.marks !== page.marks;
    if (before && before.form !== page.form) {
      cell.thumb = null; // a kitöltött mezők a lap képén is látszanak; ha most nem látszik, majd megjelenéskor készül el
      if (visible.has(cell)) loadThumb(cell);
    }
    cell.page = page;
    cell.querySelector('.label').textContent = i + 1;
    if (page.ocr) cell.querySelector('.label').insertAdjacentHTML('beforeend', '<span class="badge" title="A szöveg felismerve">szöveg</span>');
    if (cell === at) at = at.nextSibling;
    else grid.insertBefore(cell, at);
    if (fresh) observer.observe(cell);
    else if (turned) fitThumb(cell);
    if (!fresh && redrawn && cell.thumb) {
      // Átírt szövegnél a lap képe is más: a régi sor nélkül rajzoljuk ki.
      if (skipped(before.marks ?? []).join() === skipped(page.marks ?? []).join()) drawThumbMarks(cell);
      else loadThumb(cell, () => cell.page === page);
    }
  });

  const count = sources.map(() => 0);
  for (const page of pages) count[page.file]++;
  const used = [...new Set(pages.map((page) => page.file))];
  $('#files').hidden = used.length < 2;
  $('#files ol').replaceChildren(...used.map((file, i) => {
    const item = document.createElement('li');
    item.dataset.file = file;
    item.style.setProperty('--file', sources[file].color);
    item.innerHTML = `<button class="name"><i class="dot"></i><span></span></button>
      <button class="move" data-move="-1" title="Fájl előrébb" aria-label="Fájl előrébb" ${i ? '' : 'disabled'}>${icon('up')}</button>
      <button class="move" data-move="1" title="Fájl hátrébb" aria-label="Fájl hátrébb" ${i < used.length - 1 ? '' : 'disabled'}>${icon('down')}</button>`;
    const small = document.createElement('small');
    small.textContent = `${count[file]} oldal`;
    item.querySelector('span').append(sources[file].name, small);
    item.querySelector('.name').title = `${sources[file].name}: oldalai kijelölése`;
    return item;
  }));
  $('#summary').textContent = `${pages.length} oldal`;
  $('#undo').disabled = !past.length;
  $('#redo').disabled = !future.length;
  for (const id of ['read', 'stamp', 'split', 'compress', 'ocr', 'edit', 'save']) $(`#${id}`).disabled = !any;
  renderSelection();
}

function renderSelection() {
  for (const [id, cell] of cells) {
    const on = selected.has(id);
    cell.classList.toggle('on', on);
    const tick = cell.querySelector('.tick');
    tick.setAttribute('aria-checked', on);
    tick.setAttribute('aria-label', `${parseInt(cell.querySelector('.label').textContent, 10)}. oldal kijelölése`);
  }
  $('#selection').hidden = !selected.size || reading;
  document.body.classList.toggle('selecting', selected.size > 0);
  $('#selected').textContent = `${selected.size} oldal kijelölve`;
  $('#select-all').textContent = selected.size === pages.length ? 'Kijelölés megszüntetése' : 'Összes kijelölése';
}

// ---------------------------------------------------------------- üzenetek, ablakok
let toastTimer;
function toast(text, { bad = false, actions = [] } = {}) {
  const box = $('#toast');
  const span = document.createElement('span');
  span.textContent = text;
  const buttons = [...actions, ['Rendben', () => {}]].map(([label, run]) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => { box.hidden = true; run(); };
    return button;
  });
  box.replaceChildren(span, ...buttons);
  box.classList.toggle('bad', bad);
  box.hidden = false;
  clearTimeout(toastTimer);
  if (!bad) toastTimer = setTimeout(() => { box.hidden = true; }, actions.length ? 20000 : 9000);
}

/** Párbeszédablak; true, ha a felhasználó továbbment. */
function ask(dialog) {
  return new Promise((resolve) => {
    dialog.returnValue = 'cancel';
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    dialog.showModal();
  });
}
// Enterre a fő gomb fusson, ne az űrlap első (Mégse) gombja.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || !event.target.matches('dialog input')) return;
  event.preventDefault();
  const button = event.target.closest('form').querySelector('button[value=ok]');
  if (!button.disabled) button.click();
});

async function askPassword(name, wrong) {
  const text = $('#password-text');
  text.textContent = wrong ? 'Ez a jelszó nem jó, próbálja újra.' : `Írja be a jelszót ehhez: ${name}`;
  text.classList.toggle('bad', wrong);
  $('#password').value = '';
  return (await ask($('#password-dialog'))) ? $('#password').value : null;
}

/** Hosszú művelet folyamatjelzővel; megszakítható. */
async function withProgress(task) {
  const controller = new AbortController();
  const dialog = $('#progress-dialog');
  const show = (label, value) => {
    $('#progress-label').textContent = label;
    if (value > 0) $('#progress').value = value;
    else $('#progress').removeAttribute('value');
  };
  show('Dolgozom…', 0);
  const cancel = () => controller.abort(new DOMException('Megszakítva', 'AbortError'));
  $('#progress-cancel').onclick = cancel;
  dialog.oncancel = (event) => { event.preventDefault(); cancel(); };
  dialog.showModal();
  try {
    return await task(controller.signal, show);
  } finally {
    dialog.close();
  }
}

// ---------------------------------------------------------------- fájlok megnyitása
function chooseFiles(multiple = true) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'file-input';
    input.hidden = true;
    input.multiple = multiple;
    input.accept = '.pdf,.jpg,.jpeg,.png,.webp,.bmp,.gif,.avif';
    const finish = () => { input.remove(); resolve([...input.files]); };
    input.onchange = finish;
    input.oncancel = finish;
    $('#file-input')?.remove();
    document.body.append(input);
    input.click();
  });
}

let loading = false;
/** Beolvassa a fájlokat, és visszaadja az indexüket; a hibásakat kihagyja és szól róluk. */
async function load(files) {
  if (!files.length || loading) return [];
  loading = true;
  document.body.style.cursor = 'progress';
  const added = [];
  const failed = [];
  const signed = [];
  try {
    for (const file of files) {
      try {
        const source = await addSource(file, askPassword);
        if (!source) continue;
        added.push(source.index);
        if (source.signed) signed.push(file.name);
      } catch (error) {
        console.warn(error);
        failed.push(file.name);
      }
    }
  } finally {
    loading = false;
    document.body.style.cursor = '';
  }
  if (failed.length) toast(`Nem sikerült megnyitni: ${failed.join(', ')}. Csak PDF és kép (JPG, PNG) nyitható meg.`, { bad: true });
  else if (signed.length) toast(`Digitálisan aláírt fájl: ${signed.join(', ')}. A mentett új PDF-ben az aláírás már nem lesz érvényes, az eredetit őrizze meg.`);
  return added;
}

async function insertFiles(files, position = pages.length) {
  // Egyetlen PDF olvasásra nyílik; a több fájl, a kép és a hozzáadás a lapok nézetébe kerül.
  const toRead = !pages.length && files.length === 1 && !isImage(files[0]);
  const following = pages[position]?.id;
  const added = (await straightenAll(await load(files))).flatMap(allPagesOf);
  if (!added.length) return;
  const found = pages.findIndex((page) => page.id === following);
  const at = found < 0 ? pages.length : found;
  const next = [...pages.slice(0, at), ...added, ...pages.slice(at)];
  if (toRead) {
    past.length = 0; // nincs mit visszavonni: a megnyitás még nem módosítás
    savedPages = next;
    reading = true;
    future.length = 0;
    apply(next, new Set());
    return;
  }
  reading = false;
  commit(next);
  if (past.length > 1) cells.get(added[0].id).scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

/** Az igazított fotó új fájlként; az eredetit megőrzi, hogy később is lehessen rajta igazítani. */
async function straightenedSource(file, corners, title) {
  const { photo, name } = sources[file];
  const result = await adjustPhoto(photo, corners, title);
  if (!result) return null;
  return (await addSource(Object.assign(new File([result], name, { type: 'image/jpeg' }), { photo, origin: sources[file].path }), askPassword)).index;
}
/** Amelyik képen papír látszik, azt felajánlja kiegyenesítésre. */
async function straightenAll(files) {
  const found = [];
  for (const file of files) if (sources[file].photo) found.push([file, await findPaper(sources[file].photo)]);
  const papers = new Map(found.filter(([, corners]) => corners));
  const done = [];
  let count = 0;
  for (const file of files) {
    const title = papers.size > 1 ? `Fotó igazítása (${++count} / ${papers.size})` : 'Fotó igazítása';
    done.push(papers.has(file) ? await straightenedSource(file, papers.get(file), title) ?? file : file);
  }
  return done;
}
async function adjustPage(id) {
  const { file } = pages.find((page) => page.id === id);
  const next = await straightenedSource(file, await findPaper(sources[file].photo));
  if (next !== null) commit(pages.map((page) => (page.id === id ? { ...makePage(next, 1), rotation: page.rotation } : page)));
}

async function replaceSelected() {
  const [file] = await load(await chooseFiles(false));
  if (file === undefined || !selected.size) return;
  let fresh = allPagesOf(file);
  if (fresh.length > 1) {
    const chosen = new Set();
    const ok = $('#pick-dialog button[value=ok]');
    ok.disabled = true;
    const picker = $('#pick-grid');
    const seen = new IntersectionObserver((entries) => entries.forEach(({ target, isIntersecting }) => {
      if (isIntersecting && !target.thumb) loadThumb(target, () => true);
    }), { root: picker, rootMargin: '200px' });
    picker.replaceChildren(...fresh.map((page) => {
      const cell = makeCell(page);
      cell.page = page;
      cell.draggable = false;
      cell.querySelector('.quick').remove();
      cell.querySelector('.tick').type = 'button';
      cell.querySelector('.tick').setAttribute('aria-label', `${page.number}. oldal`);
      cell.querySelector('.label').textContent = page.number;
      cell.onclick = () => {
        if (!chosen.delete(page.id)) chosen.add(page.id);
        cell.classList.toggle('on', chosen.has(page.id));
        cell.querySelector('.tick').setAttribute('aria-checked', chosen.has(page.id));
        ok.disabled = !chosen.size;
      };
      seen.observe(cell);
      return cell;
    }));
    const go = await ask($('#pick-dialog'));
    seen.disconnect();
    if (!go) return;
    fresh = fresh.filter((page) => chosen.has(page.id));
  }
  const at = pages.findIndex((page) => selected.has(page.id));
  const rest = (page) => !selected.has(page.id);
  commit([...pages.slice(0, at), ...fresh, ...pages.slice(at).filter(rest)], new Set(fresh.map((page) => page.id)));
}

// ---------------------------------------------------------------- lapműveletek
const rotate = (ids) => commit(pages.map((page) => (ids.has(page.id) ? { ...page, rotation: (page.rotation + 90) % 360 } : page)));
const remove = (ids) => commit(pages.filter((page) => !ids.has(page.id)));

function duplicate() {
  const copies = new Set();
  const next = pages.flatMap((page) => {
    if (!selected.has(page.id)) return [page];
    const copy = { ...page, id: nextId++ };
    copies.add(copy.id);
    return [page, copy];
  });
  commit(next, copies);
}

function shift(direction) {
  const indexes = pages.flatMap((page, i) => (selected.has(page.id) ? [i] : []));
  const target = direction < 0 ? Math.max(0, indexes[0] - 1) : Math.min(pages.length, indexes.at(-1) + 2);
  const next = moveBefore(pages, selected, target);
  if (next.every((page, i) => page === pages[i])) return;
  commit(next);
  cells.get([...selected][0]).scrollIntoView({ block: 'nearest' });
}

function moveFile(file, direction) {
  const order = [...new Set(pages.map((page) => page.file))];
  const neighbour = order[order.indexOf(file) + direction];
  if (neighbour === undefined) return;
  // A két fájl közül az kerül előre, amelyiknek eddig hátrébb kezdődött a sora.
  const [first, second] = direction < 0 ? [file, neighbour] : [neighbour, file];
  const ids = new Set(pages.filter((page) => page.file === first).map((page) => page.id));
  commit(moveBefore(pages, ids, pages.findIndex((page) => page.file === second)));
}

const actions = {
  back: () => shift(-1),
  forward: () => shift(1),
  rotate: () => rotate(selected),
  delete: () => remove(selected),
  replace: replaceSelected,
  duplicate,
  extract: () => save('Kijelölt oldalak mentése', pages.filter((page) => selected.has(page.id)), { separate: true }),
  clear: () => { selected = new Set(); renderSelection(); },
};

function toggle(id, range) {
  if (range && anchor !== null) {
    const [a, b] = [anchor, id].map((key) => pages.findIndex((page) => page.id === key)).sort((x, y) => x - y);
    if (a >= 0) for (const page of pages.slice(a, b + 1)) selected.add(page.id);
  } else if (!selected.delete(id)) selected.add(id);
  anchor = id;
  renderSelection();
}

// ---------------------------------------------------------------- mentés
const formatSize = (bytes) => {
  const mb = bytes / 1048576;
  const text = mb >= 1 ? mb.toLocaleString('hu', { maximumFractionDigits: 1 }) : Math.max(1, Math.round(bytes / 1024));
  return `${text} ${mb >= 1 ? 'MB' : 'KB'}`;
};
const baseName = (list) => sources[list[0].file].name.replace(/\.[^.]+$/, '');
const sourcePath = (list) => sources[list[0].file].path;

const writeError = (code) => ({
  EBUSY: 'A fájl meg van nyitva egy másik programban. Zárja be ott, vagy mentsen más néven.',
  EPERM: 'A fájl meg van nyitva egy másik programban, vagy ide nem lehet menteni. Próbáljon más nevet vagy mappát.',
  EACCES: 'Ebbe a mappába nem lehet menteni. Válasszon másikat, például a Dokumentumokat.',
  ENOSPC: 'Nincs elég hely a lemezen.',
}[code] ?? 'Nem sikerült a mentés. Próbálja másik mappába.');

/** A kitakart lap képpé alakítva: ami a takarás alatt volt, az nem kerül a fájlba. */
async function rasterize(page) {
  const canvas = await renderRedacted(page, 0, (v) => Math.min(200 / 72, 5000 / Math.max(v.width, v.height)));
  const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.88));
  canvas.width = canvas.height = 0;
  return blob;
}

/** Egy lap a feldolgozó háttérszál számára. */
async function describe(page) {
  const { file, number, rotation, marks = [], ocr } = page;
  const boxes = marks.filter((mark) => mark.type === 'box');
  const drawn = marks.filter((mark) => mark.type !== 'box');
  const result = { file, number, rotation };
  if (!marks.length && !ocr) return result;
  result.size = await pageSize(page);
  result.marks = drawn;
  if (boxes.length) {
    result.raster = await rasterize(page); // ezen már az átírt sorok helye is tiszta
  } else {
    const replaced = covers(marks);
    result.covers = replaced.filter((area) => area.scan);
    result.removals = replaced.filter((area) => area.rect);
    result.flatten = marks.some((mark) => !mark.stamp) && await hasWidgets(page);
  }
  // A felismert szöveg csak ott kell, ahol a lapon tényleg kép van; a kitakart és átírt szavak nélkül.
  if (ocr && (boxes.length || await isScan(page))) {
    const gone = [...boxes, ...covers(marks)];
    result.words = ocr.lines.flatMap(({ words, size, angle }) => words
      .filter((word) => !gone.some((area) => overlaps(word.area, area, boxes.includes(area) ? 2 : -1)))
      .map((word) => ({ text: word.text, at: word.at, width: word.width, size, angle })));
  }
  return result;
}

/** A teljes feldolgozás: összeállítás, szövegek, tömörítés, szétszedés. */
async function produce(list, { compress, ranges, password }, signal, show) {
  const used = new Set(list.map((page) => page.file));
  const files = [];
  for (const [i, source] of sources.entries()) {
    const form = list.find((page) => page.file === i && page.form)?.form;
    files.push(used.has(i) ? { blob: form ? await filled(i, form) : source.blob, password: source.password, filled: Boolean(form) } : null);
  }
  const ready = [];
  for (const [i, page] of list.entries()) {
    signal.throwIfAborted();
    if (page.marks?.length) show('Jelölések előkészítése…', i / list.length);
    ready.push(await describe(page));
  }
  signal.throwIfAborted();
  // Az átírt sorokhoz a fájlok saját betűtípusai is kellenek.
  const names = new Set(ready.flatMap(({ marks = [] }) => marks.flatMap(({ runs = [] }) => runs.flatMap(({ font }) => font ?? []))));
  const fonts = Object.fromEntries([...names].map((name) => [name, embedded.get(name).data]));
  const job = runJob('build', { files, compress, ranges, pages: ready, fonts, password }, show);
  signal.addEventListener('abort', job.cancel, { once: true });
  return job.result;
}

/** Szövegfelismerés a programban; a végén egyértelműen megmondja, mi lett az eredmény. */
async function recognizeText(list) {
  let result = null;
  try {
    result = await withProgress((signal, show) => recognize(list.filter((page) => !page.ocr), signal, show));
  } catch (error) {
    if (error?.name === 'AbortError') { toast('Megszakítva, nem történt szövegfelismerés.'); return; }
    console.error(error);
    toast('A szövegfelismerés nem sikerült. Próbálja újra kevesebb oldallal.', { bad: true });
    return;
  }
  const { found, skipped } = result;
  const already = list.filter((page) => page.ocr).length;
  const good = [...found].filter(([, ocr]) => ocr.lines.length);
  if (good.length) commit(pages.map((page) => (found.get(page.id)?.lines.length ? { ...page, ocr: found.get(page.id) } : page)));

  const words = good.reduce((sum, [, ocr]) => sum + ocr.lines.reduce((n, line) => n + line.words.length, 0), 0);
  const notes = [];
  if (good.length) notes.push(`${good.length} beszkennelt oldalon ${words} szót ismertem fel. Mentés után kereshetők és másolhatók, a sorokat pedig már most átírhatja.`);
  if (found.size > good.length) notes.push(`${found.size - good.length} beszkennelt oldalon nem találtam olvasható szöveget. Ha az oldal oldalra vagy fejjel lefelé áll, előbb forgassa el.`);
  if (already) notes.push(`${already} oldalt már korábban felismertem.`);
  if (skipped) notes.push(`${skipped} oldalon eleve valódi szöveg van, ott nem volt szükség felismerésre: ez is átírható.`);
  const dialog = $('#ocr-dialog');
  dialog.querySelector('h2').textContent = good.length ? 'Kész a szövegfelismerés' : 'Nem készült új szövegfelismerés';
  $('#ocr-text').textContent = notes.join(' ');
  if ($('#view-dialog').open) { editor.refresh(); if (good.length) return; }
  const target = good[0]?.[0] ?? list[0].id;
  if (await ask(dialog) && !$('#view-dialog').open) editor.open(target);
}

async function guarded(task) {
  try {
    await task();
  } catch (error) {
    if (error?.name === 'AbortError') { toast('Megszakítva, nem készült új fájl.'); return; }
    console.error(error);
    toast('Nem sikerült elkészíteni a PDF-et. Lehet, hogy az egyik fájl sérült.', { bad: true });
  }
}

/** Az „Egyéni méret” választásnál megadott legnagyobb méret bájtban, vagy null, ha nem jó. */
function readLimit(original) {
  const value = Number($('#limit').value.trim().replace(',', '.')) * Number($('#limit-unit').value);
  return value > 0 && value < original ? Math.floor(value) : null;
}
/** Csak a mostaninál kisebb méret választható; a többi lehetőségnél a mező nem zavar bele. */
function previewLimit() {
  const { original } = $('#save-dialog');
  const custom = $('#save-dialog input[value=custom]').checked;
  const bad = custom && readLimit(original) === null;
  $('#limit-note').textContent = `${bad ? 'Ennél kisebbet adjon meg! ' : ''}Most ${formatSize(original)}.`;
  $('#limit-note').classList.toggle('bad', bad);
  const lock = $('#lock-on').checked;
  $('#lock-more').hidden = !lock;
  const format = $('#format').value;
  $('#quality').hidden = $('#lock').hidden = format !== 'pdf';
  $('#format-note').hidden = format === 'pdf';
  $('#format-note').textContent = FORMAT_NOTES[format] ?? '';
  $('#save-dialog button[value=ok]').disabled = format === 'pdf' && (bad || (lock && !$('#lock-password').value));
}
const PICTURE_NOTE = 'Minden lapból külön kép készül, minden szerkesztéssel együtt.';
const FORMAT_NOTES = {
  docx: 'A szöveg a Wordben szabadon átírható. Az összetettebb elrendezés és a táblázatok kicsit eltérhetnek, a vízjel nem kerül át. Mac gépen a Pages is megnyitja: kattintson a fájlra jobb gombbal, majd Megnyitás ezzel › Pages.',
  txt: 'Csak a szöveg marad meg, betűtípusok és képek nélkül.', jpg: PICTURE_NOTE, png: PICTURE_NOTE,
};

async function save(title, list, { level = '', separate = false } = {}) {
  const dialog = $('#save-dialog');
  dialog.querySelector('h2').textContent = title;
  dialog.querySelector(`input[name=level][value="${level}"]`).checked = true;
  dialog.original = [...new Set(list.map((page) => page.file))].reduce((sum, file) => sum + sources[file].blob.size, 0);
  const [unit, digits] = dialog.original > 1.5 * 1048576 ? [1048576, 1] : [1024, 0];
  $('#limit-unit').value = unit;
  $('#limit').value = Math.min(10 * 1048576 / unit, dialog.original / 2 / unit).toFixed(digits).replace('.', ',');
  $('#lock-on').checked = false;
  $('#lock-password').value = '';
  $('#lock-gone').hidden = !list.some((page) => sources[page.file].password);
  $('#format').value = 'pdf';
  $('#format-row').hidden = Boolean(level); // a Tömörítés gomb mindig PDF-et készít
  previewLimit();
  if (!await ask(dialog)) return;
  const format = $('#format').value;
  if (format !== 'pdf') { await exportAs(list, format); return; }
  const password = $('#lock-on').checked ? $('#lock-password').value : '';
  const chosen = dialog.querySelector('input[name=level]:checked').value;
  const compress = chosen === 'custom' ? readLimit(dialog.original) : chosen;

  const token = await window.desktop.pickFile({ name: `${baseName(list)} - új.pdf`, source: sourcePath(list) });
  if (!token) return;
  await guarded(async () => {
    const snapshot = pages;
    // Kiemelt lapoknál külön rész készül, így nem marad benne az egész könyv tartalomjegyzéke.
    const options = { compress, password, ranges: separate ? [[1, list.length]] : undefined };
    const [bytes] = await withProgress((signal, show) => produce(list, options, signal, show));
    if (chosen === 'custom' && bytes.length > compress) {
      $('#limit-text').textContent = `A fájl legfeljebb ${formatSize(bytes.length)} méretűre csökkenthető úgy, hogy olvasható maradjon. Elmenti ezt?`;
      if (!await ask($('#limit-dialog'))) return;
    }
    const result = await window.desktop.write(token, bytes);
    if (!result.ok) { toast(writeError(result.code), { bad: true }); return; }
    if (list === snapshot) {
      savedPages = snapshot;
      report();
    }
    toast(`Elmentve: ${result.name} (${formatSize(bytes.length)}).`, {
      actions: [['Megnyitás', () => window.desktop.openSaved(token)], ['Mappa', () => window.desktop.showSaved(token)]],
    });
  });
}

/** Mentés Wordbe, képekbe vagy sima szövegbe. */
async function exportAs(list, format) {
  const many = list.length > 1 && (format === 'jpg' || format === 'png');
  const target = { name: `${baseName(list)}.${format}`, source: sourcePath(list) };
  const token = await (many ? window.desktop.pickFolder(target) : window.desktop.pickFile(target));
  if (!token) return;
  await guarded(async () => {
    const files = await withProgress(async (signal, show) => {
      let ready = list;
      if (format === 'docx' || format === 'txt') {
        // A beszkennelt lapokról is kell a szöveg.
        const { found } = await recognize(list.filter((page) => !page.ocr), signal, show);
        ready = list.map((page) => (found.get(page.id)?.lines.length ? { ...page, ocr: found.get(page.id) } : page));
      }
      const [pdf] = await produce(ready, { ranges: [[1, ready.length]] }, signal, show);
      return convert(pdf, format, signal, show);
    });
    const digits = String(files.length).length;
    let saved;
    for (const [i, bytes] of files.entries()) {
      saved = await window.desktop.write(token, bytes, many ? `${baseName(list)} - ${String(i + 1).padStart(digits, '0')}. oldal.${format}` : undefined);
      if (!saved.ok) { toast(`${writeError(saved.code)}${i ? ` ${i} fájl készült el.` : ''}`, { bad: true }); return; }
    }
    const folder = ['Mappa', () => window.desktop.showSaved(token)];
    toast(many ? `Elmentve: ${files.length} kép.` : `Elmentve: ${saved.name} (${formatSize(files[0].length)}).`, {
      actions: many ? [folder] : [['Megnyitás', () => window.desktop.openSaved(token)], folder],
    });
  });
}

function splitRanges() {
  const mode = $('#split-dialog input[name=mode]:checked').value;
  if (mode === 'each') return chunks(pages.length, 1);
  if (mode === 'every') return chunks(pages.length, Number($('#every').value));
  return parseRanges($('#ranges').value, pages.length);
}
function previewSplit() {
  const text = $('#split-result');
  const ok = $('#split-dialog button[value=ok]');
  try {
    text.textContent = `${splitRanges().length} fájl készül.`;
    text.classList.remove('bad');
    ok.disabled = false;
  } catch (error) {
    text.textContent = error.message;
    text.classList.add('bad');
    ok.disabled = true;
  }
}
// ---------------------------------------------------------------- oldalszám és vízjel
let stampSizes = null; // a lapok mérete; amíg nincs meg, nem lehet rátenni
function previewStamps() {
  for (const kind of ['number', 'watermark']) $(`#${kind}-on`).closest('fieldset').querySelector('.options').classList.toggle('off', !$(`#${kind}-on`).checked);
  const [number, watermark] = [$('#number-on').checked, $('#watermark-on').checked];
  $('#stamp-dialog button[value=ok]').disabled = !stampSizes || (!number && !watermark && !$('#stamp-dialog').dataset.had) || (watermark && !$('#watermark-text').value.trim());
}
async function stampPages() {
  const [number, watermark] = [stampOf(pages, 'number'), stampOf(pages, 'watermark')];
  $('#stamp-dialog').dataset.had = number || watermark ? '1' : ''; // ilyenkor a kikapcsolás is érvényes választás
  $('#number-on').checked = Boolean(number);
  $('#watermark-on').checked = Boolean(watermark);
  if (number) {
    $('#number-place').value = number.place;
    $('#number-format').value = number.format;
    $('#number-start').value = number.start;
    $('#number-skip').checked = number.skipFirst;
  }
  if (watermark) $('#watermark-text').value = watermark.text;
  stampSizes = null;
  previewStamps();
  guarded(async () => {
    const [sizes] = await Promise.all([Promise.all(pages.map(pageSize)), ready()]);
    stampSizes = sizes;
    previewStamps();
  });
  if (!await ask($('#stamp-dialog'))) return;
  const wanted = {
    number: $('#number-on').checked && {
      place: $('#number-place').value, format: $('#number-format').value, start: Math.max(0, Math.round(Number($('#number-start').value)) || 0), skipFirst: $('#number-skip').checked,
    },
    watermark: $('#watermark-on').checked && { text: $('#watermark-text').value.trim() },
  };
  commit(stamped(pages, stampSizes, wanted, () => `b${nextId++}`));
}

async function split() {
  previewSplit();
  if (!await ask($('#split-dialog'))) return;
  const ranges = splitRanges();
  const list = pages;
  const token = await window.desktop.pickFolder({ source: sourcePath(list) });
  if (!token) return;
  await guarded(async () => {
    const outputs = await withProgress((signal, show) => produce(list, { ranges }, signal, show));
    const digits = String(list.length).length;
    const pad = (n) => String(n).padStart(digits, '0');
    for (const [i, [from, to]] of ranges.entries()) {
      const label = from === to ? `${pad(from)}. oldal` : `${pad(from)}-${pad(to)}. oldal`;
      const result = await window.desktop.write(token, outputs[i], `${baseName(list)} - ${label}.pdf`);
      if (!result.ok) { toast(`${writeError(result.code)} ${i} fájl készült el.`, { bad: true }); return; }
    }
    savedPages = list;
    report();
    toast(`${ranges.length} fájl elmentve.`, { actions: [['Mappa megnyitása', () => window.desktop.openSaved(token)]] });
  });
}

// ---------------------------------------------------------------- megtekintő
const reader = createReader({
  pages: () => pages,
  openLink: (url) => window.desktop.openLink(url),
  typing: () => window.desktop.report({ dirty: true, empty: false }), // a félbehagyott mező is mentetlen munka
  onForm: () => { $('#form-hint').hidden = false; },
  async setField(file, field, value) {
    const fields = await fieldsOf(file);
    // Innentől nincs várakozás: két gyors kitöltés közül egyik sem írhatja felül a másikat.
    const onForm = new Set([...fields.values()].map(({ page }) => page + 1));
    const form = withValue(fields, pages.find((page) => page.file === file && page.form)?.form, field, value);
    commit(pages.map((page) => (page.file === file && onForm.has(page.number) ? { ...page, form } : page)));
  },
});
function read() {
  const id = visiblePage()?.id;
  reading = true;
  render();
  reader.show(pages.findIndex((page) => page.id === id));
}
function openTools() {
  const id = reader.current();
  reading = false;
  render();
  cells.get(id)?.scrollIntoView({ block: 'nearest' });
}
async function print() {
  try {
    const done = await withProgress((signal, show) => reader.print(signal, show));
    window.addEventListener('afterprint', done, { once: true });
    window.print();
  } catch (error) {
    if (error?.name === 'AbortError') return;
    console.error(error);
    toast('Nem sikerült a nyomtatás.', { bad: true });
  }
}
/** Az operációs rendszertől (dupla kattintás, „Megnyitás ezzel”) kapott fájlok. */
async function takeFiles() {
  const files = await window.desktop.takeFiles();
  const good = files.filter(({ bytes }) => bytes)
    .map(({ name, path, bytes }) => Object.assign(new File([bytes], name), { origin: path }));
  if (good.length < files.length) toast(`Nem sikerült megnyitni: ${files.find(({ bytes }) => !bytes).name}`, { bad: true });
  if (good.length) await insertFiles(good);
  report();
}

// ---------------------------------------------------------------- szerkesztő
const editor = createEditor({
  pages: () => pages,
  setMarks: (id, marks) => commit(pages.map((page) => (page.id === id ? { ...page, marks } : page))),
  rotate: (id) => rotate(new Set([id])),
  remove: (id) => remove(new Set([id])),
  undo: () => timeTravel(past, future),
  canUndo: () => past.length > 0,
  recognize: (id) => recognizeText(pages.filter((page) => page.id === id)),
});

/** A kijelölt, ennek híján az első látható lap. */
function visiblePage() {
  const top = $('#scroll').getBoundingClientRect().top + 60;
  return pages.find(({ id }) => selected.has(id))
    ?? pages.find(({ id }) => cells.get(id).getBoundingClientRect().bottom > top + 80) ?? pages[0];
}
function editCurrent() {
  const page = visiblePage();
  if (page) editor.open(page.id);
}

// ---------------------------------------------------------------- események
const addFiles = async () => insertFiles(await chooseFiles());
const updateTexts = {
  checking: () => 'Frissítés keresése…',
  current: () => 'Ez a legújabb verzió.',
  downloading: ({ version, percent }) => `Új verzió (${version}) letöltése: ${percent}%`,
  ready: ({ version }) => `Az új verzió (${version}) letöltve.`,
  error: () => 'Most nem sikerült frissítést keresni. Van internetkapcsolat?',
};
window.desktop.onUpdate((update) => {
  const { state, version, manual } = update;
  $('#update-state').textContent = updateTexts[state](update);
  $('#update-search').hidden = !['current', 'error'].includes(state);
  if (state !== 'ready') return;
  $('#update span').textContent = manual
    ? `Letöltöttem az új verziót (${version}). Megnyitás után húzza a PDF Asztal ikont az Alkalmazások mappába.`
    : `Letöltöttem az új verziót (${version}). Kilépéskor magától települ, vagy most is frissíthet.`;
  $('#update-now').textContent = manual ? 'Telepítő megnyitása' : 'Frissítés most';
  $('#update').hidden = false;
});
$('#update-search').onclick = () => window.desktop.searchUpdate();
$('#update-now').onclick = () => window.desktop.updateNow();
$('#update-later').onclick = () => { $('#update').hidden = true; };
window.desktop.version().then((version) => { $('#version').textContent = `PDF Asztal ${version}.`; });
$('#open').onclick = addFiles;
$('#about').onclick = async () => {
  const texts = await Promise.all(['LICENSE.txt', 'LICENCEK.txt'].map(async (file) => (await fetch(file)).text()));
  $('#licenses').textContent = texts.join(`\n${'='.repeat(70)}\n\n`);
  $('#about-dialog').showModal();
};
$('#default-app').onclick = () => {
  const steps = navigator.platform.startsWith('Mac') ? [
    'Nyissa meg a Findert, és keressen meg egy PDF-fájlt.',
    'Kattintson rá jobb gombbal (vagy két ujjal), és válassza ezt: Infó megjelenítése.',
    'A megjelenő ablakban nyissa ki a „Megnyitás” részt, és a listából válassza a PDF Asztalt.',
    'Kattintson alatta az „Összes módosítása” gombra, majd hagyja jóvá.',
  ] : [
    'Keressen meg egy PDF-fájlt a számítógépen.',
    'Kattintson rá jobb gombbal, majd: Társítás (vagy Megnyitás ezzel) › Másik alkalmazás választása.',
    'Válassza a PDF Asztalt, és kattintson a „Mindig” gombra.',
  ];
  $('#default-steps').replaceChildren(...steps.map((text) => Object.assign(document.createElement('li'), { textContent: text })));
  $('#default-dialog').showModal();
};
$('#reader-open').onclick = () => window.desktop.openMore();
$('#reader-edit').onclick = openTools;
$('#reader-print').onclick = print;
$('#reader-save').onclick = () => $('#save').click();
$('#read').onclick = read;
$('#add').onclick = addFiles;
addTile.onclick = addFiles;
$('#edit').onclick = editCurrent;
$('#split').onclick = split;
$('#compress').onclick = () => save('Tömörítés', pages, { level: 'medium' });
$('#ocr').onclick = () => recognizeText(selected.size ? pages.filter((page) => selected.has(page.id)) : pages);
$('#save').onclick = () => save('Mentés', pages);
$('#undo').onclick = () => timeTravel(past, future);
$('#redo').onclick = () => timeTravel(future, past);
$('#select-all').onclick = () => {
  selected = selected.size === pages.length ? new Set() : new Set(pages.map((page) => page.id));
  renderSelection();
};
$('#zoom').oninput = () => {
  document.documentElement.style.setProperty('--cell', `${$('#zoom').value}px`);
  for (const cell of cells.values()) fitThumb(cell);
};
$('#stamp').onclick = stampPages;
$('#stamp-dialog').addEventListener('input', previewStamps);
for (const kind of ['number', 'watermark']) $(`#${kind}-on`).closest('fieldset').querySelector('.options').addEventListener('input', () => { $(`#${kind}-on`).checked = true; previewStamps(); });
$('#save-dialog').addEventListener('input', previewLimit);
$('#limit').onfocus = $('#limit-unit').onfocus = () => { $('#save-dialog input[value=custom]').checked = true; previewLimit(); };
$('#split-dialog').addEventListener('input', previewSplit);
$('#every').onfocus = () => { $('#split-dialog input[value=every]').checked = true; previewSplit(); };
$('#ranges').onfocus = () => { $('#split-dialog input[value=ranges]').checked = true; previewSplit(); };
$('#selection').onclick = ({ target }) => actions[target.closest('[data-act]')?.dataset.act]?.();

$('#files').onclick = ({ target }) => {
  const item = target.closest('li');
  if (!item) return;
  const file = Number(item.dataset.file);
  const move = target.closest('[data-move]');
  if (move) { moveFile(file, Number(move.dataset.move)); return; }
  if (!target.closest('.name')) return;
  selected = new Set(pages.filter((page) => page.file === file).map((page) => page.id));
  renderSelection();
  cells.get([...selected][0]).scrollIntoView({ block: 'nearest', behavior: 'smooth' });
};

grid.onclick = (event) => {
  const cell = event.target.closest('.page');
  if (!cell) return;
  const { id } = cell.page;
  const quick = event.target.closest('[data-quick]')?.dataset.quick;
  if (quick === 'view') editor.open(id);
  else if (quick === 'rotate') rotate(new Set([id]));
  else if (quick === 'photo') guarded(() => adjustPage(id));
  else if (quick === 'delete') remove(new Set([id]));
  else toggle(id, event.shiftKey);
};
grid.ondblclick = (event) => {
  if (event.target.closest('button')) return;
  const cell = event.target.closest('.page');
  if (cell) editor.open(cell.page.id);
};

// Húzás: saját lapok áthelyezése, illetve kívülről érkező fájlok beszúrása ugyanazzal a jelöléssel.
let dragging = null;
let dropAt = null;
function mark(cell, after) {
  grid.querySelectorAll('.before, .after').forEach((other) => other.classList.remove('before', 'after'));
  cell?.classList.add(after ? 'after' : 'before');
}
function endDrag() {
  mark(null);
  grid.querySelectorAll('.dragged').forEach((cell) => cell.classList.remove('dragged'));
  document.body.classList.remove('dropping');
  dragging = null;
  dropAt = null;
}
grid.ondragstart = (event) => {
  const cell = event.target.closest?.('.page');
  if (!cell) return;
  dragging = selected.has(cell.page.id) ? new Set(selected) : new Set([cell.page.id]);
  for (const id of dragging) cells.get(id).classList.add('dragged');
  $('#drag-badge').textContent = `${dragging.size} oldal`;
  event.dataTransfer.setDragImage($('#drag-badge'), -12, -12);
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', '');
};
grid.ondragend = endDrag;
document.ondragover = (event) => {
  event.preventDefault();
  const external = !dragging && event.dataTransfer.types.includes('Files');
  if ((!dragging && !external) || $('dialog[open]')) { event.dataTransfer.dropEffect = 'none'; return; }
  event.dataTransfer.dropEffect = external ? 'copy' : 'move';
  document.body.classList.add('dropping');
  const scroll = $('#scroll').getBoundingClientRect();
  if (event.clientY > scroll.bottom - 70) $('#scroll').scrollBy(0, 14);
  else if (event.clientY < scroll.top + 70) $('#scroll').scrollBy(0, -14);
  const cell = event.target.closest?.('.page');
  if (cell) {
    const box = cell.getBoundingClientRect();
    const after = event.clientX > box.left + box.width / 2;
    dropAt = pages.findIndex((page) => page.id === cell.page.id) + (after ? 1 : 0);
    mark(cell, after);
  } else if (!event.target.closest?.('#grid')) {
    dropAt = null;
    mark(null);
  }
};
document.ondragleave = (event) => { if (!event.relatedTarget) { mark(null); document.body.classList.remove('dropping'); } };
document.ondrop = (event) => {
  event.preventDefault();
  const [ids, at] = [dragging, dropAt];
  const files = [...event.dataTransfer.files];
  endDrag();
  if ($('dialog[open]')) return;
  if (ids) {
    if (at === null) return;
    const next = moveBefore(pages, ids, at);
    if (next.some((page, i) => page !== pages[i])) commit(next);
  } else if (files.length) insertFiles(files, at ?? pages.length);
};

document.onkeydown = (event) => {
  if ($('#view-dialog').open) { editor.key(event); return; }
  if ($('dialog[open]')) return;
  const key = event.key.toLowerCase();
  const command = event.ctrlKey || event.metaKey;
  if (command && key === 'p' && pages.length) { event.preventDefault(); print(); return; }
  if (reading) {
    if (command && key === 'o') { event.preventDefault(); window.desktop.openMore(); }
    else if (command && key === 's') {
      event.preventDefault();
      document.activeElement.blur(); // az éppen írt mező értéke is kerüljön bele
      if (pages !== savedPages) $('#save').click();
    } else reader.key(event);
    return;
  }
  if (command) {
    const run = {
      o: addFiles, s: () => pages.length && $('#save').click(), a: () => pages.length && $('#select-all').click(),
      z: () => (event.shiftKey ? $('#redo') : $('#undo')).click(), y: () => $('#redo').click(),
    }[key];
    if (run) { event.preventDefault(); run(); }
  } else if (key === 'escape') actions.clear();
  else if ((key === 'delete' || key === 'backspace') && selected.size) actions.delete();
};

window.desktop.onFiles(takeFiles);
render();
takeFiles();
