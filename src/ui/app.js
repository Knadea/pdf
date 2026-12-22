import { chunks, moveBefore, parseRanges } from './ranges.js';
import { addSource, renderPage, sources, thumbnail } from './sources.js';
import { runJob } from './jobs.js';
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

const makePage = (file, number) => ({ id: nextId++, file, number, rotation: 0 });
const allPagesOf = (file) => Array.from({ length: sources[file].count }, (_, i) => makePage(file, i + 1));

function commit(next, nextSelected = selected) {
  past.push(pages);
  if (past.length > 200) past.shift();
  future.length = 0;
  apply(next, nextSelected);
}
function apply(next, nextSelected) {
  pages = next;
  const ids = new Set(pages.map((page) => page.id));
  selected = new Set([...nextSelected].filter((id) => ids.has(id)));
  window.desktop?.setDirty(pages.length > 0 && pages !== savedPages);
  render();
}
function timeTravel(from, to) {
  if (!from.length) return;
  to.push(pages);
  apply(from.pop(), selected);
}

// ---------------------------------------------------------------- lapok rajzolása
const cells = new Map();
const visible = new Set();
const observer = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) { visible.delete(target); continue; }
    visible.add(target);
    if (!target.thumb) loadThumb(target);
  }
}, { root: $('#scroll'), rootMargin: '500px' });

async function loadThumb(cell, wanted = () => visible.has(cell)) {
  const thumb = await thumbnail(cell.page, wanted);
  if (!thumb) return;
  cell.thumb = thumb;
  const img = new Image();
  img.src = thumb.url;
  img.alt = '';
  cell.querySelector('.sheet').replaceChildren(img);
  fitThumb(cell);
}

function fitThumb(cell) {
  const img = cell.querySelector('img');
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
      <button data-quick="delete" title="Törlés" aria-label="Törlés" class="danger">${icon('trash')}</button>
    </div><div class="label"></div>`;
  return cell;
}

function render() {
  const any = pages.length > 0;
  $('#toolbar').hidden = !any && !past.length;
  $('#home').hidden = any;
  $('#work').hidden = !any;

  const keep = new Set(pages.map((page) => page.id));
  for (const [id, cell] of cells) {
    if (keep.has(id)) continue;
    observer.unobserve(cell);
    visible.delete(cell);
    cell.remove();
    cells.delete(id);
  }
  let at = grid.firstChild;
  pages.forEach((page, i) => {
    let cell = cells.get(page.id);
    const fresh = !cell;
    if (fresh) {
      cell = makeCell(page);
      cells.set(page.id, cell);
    }
    const turned = cell.page?.rotation !== page.rotation;
    cell.page = page;
    cell.querySelector('.label').textContent = i + 1;
    if (cell === at) at = at.nextSibling;
    else grid.insertBefore(cell, at);
    if (fresh) observer.observe(cell);
    else if (turned) fitThumb(cell);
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
  for (const id of ['split', 'compress', 'ocr', 'save']) $(`#${id}`).disabled = !any;
  renderSelection();
}

function renderSelection() {
  for (const [id, cell] of cells) {
    const on = selected.has(id);
    cell.classList.toggle('on', on);
    const tick = cell.querySelector('.tick');
    tick.setAttribute('aria-checked', on);
    tick.setAttribute('aria-label', `${cell.querySelector('.label').textContent}. oldal kijelölése`);
  }
  $('#selection').hidden = !selected.size;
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
  const following = pages[position]?.id;
  const added = (await load(files)).flatMap(allPagesOf);
  if (!added.length) return;
  const found = pages.findIndex((page) => page.id === following);
  const at = found < 0 ? pages.length : found;
  commit([...pages.slice(0, at), ...added, ...pages.slice(at)]);
  if (past.length > 1) cells.get(added[0].id).scrollIntoView({ block: 'nearest', behavior: 'smooth' });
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

/** A teljes feldolgozás: szövegfelismerés, összeállítás, tömörítés, szétszedés. */
async function produce(list, { compress, ocr, ranges }, signal, show) {
  const layers = ocr ? await recognize(list, signal, show) : [];
  signal.throwIfAborted();
  const used = new Set(list.map((page) => page.file));
  const files = sources.map((source, i) => (used.has(i) ? { blob: source.blob, password: source.password } : null));
  const job = runJob('build', {
    files, layers, compress, ranges, pages: list.map(({ file, number, rotation }) => ({ file, number, rotation })),
  }, show);
  signal.addEventListener('abort', job.cancel, { once: true });
  return { outputs: await job.result, recognized: layers.length };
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

async function save(title, list, { level = '', ocr = false, separate = false } = {}) {
  const dialog = $('#save-dialog');
  dialog.querySelector('h2').textContent = title;
  dialog.querySelector(`input[name=level][value="${level}"]`).checked = true;
  $('#with-ocr').checked = ocr;
  if (!await ask(dialog)) return;
  const compress = dialog.querySelector('input[name=level]:checked').value;
  const withOcr = $('#with-ocr').checked;

  const token = await window.desktop.pickFile({ name: `${baseName(list)} - új.pdf`, source: sourcePath(list) });
  if (!token) return;
  await guarded(async () => {
    const snapshot = pages;
    // Kiemelt lapoknál külön rész készül, így nem marad benne az egész könyv tartalomjegyzéke.
    const options = { compress, ocr: withOcr, ranges: separate ? [[1, list.length]] : undefined };
    const { outputs: [bytes], recognized } = await withProgress((signal, show) => produce(list, options, signal, show));
    const result = await window.desktop.write(token, bytes);
    if (!result.ok) { toast(writeError(result.code), { bad: true }); return; }
    if (list === snapshot) {
      savedPages = snapshot;
      window.desktop.setDirty(pages !== savedPages);
    }
    const notes = [`Elmentve: ${result.name} (${formatSize(bytes.length)}).`];
    if (withOcr) notes.push(recognized ? `Felismert szöveg ${recognized} oldalon.` : 'Nem volt beszkennelt oldal, amin szöveget kellett volna felismerni.');
    toast(notes.join(' '), {
      actions: [['Megnyitás', () => window.desktop.openSaved(token)], ['Mappa', () => window.desktop.showSaved(token)]],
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
async function split() {
  previewSplit();
  if (!await ask($('#split-dialog'))) return;
  const ranges = splitRanges();
  const list = pages;
  const token = await window.desktop.pickFolder({ source: sourcePath(list) });
  if (!token) return;
  await guarded(async () => {
    const { outputs } = await withProgress((signal, show) => produce(list, { ranges }, signal, show));
    const digits = String(list.length).length;
    const pad = (n) => String(n).padStart(digits, '0');
    for (const [i, [from, to]] of ranges.entries()) {
      const label = from === to ? `${pad(from)}. oldal` : `${pad(from)}-${pad(to)}. oldal`;
      const result = await window.desktop.write(token, outputs[i], `${baseName(list)} - ${label}.pdf`);
      if (!result.ok) { toast(`${writeError(result.code)} ${i} fájl készült el.`, { bad: true }); return; }
    }
    savedPages = list;
    window.desktop.setDirty(pages !== savedPages);
    toast(`${ranges.length} fájl elmentve.`, { actions: [['Mappa megnyitása', () => window.desktop.openSaved(token)]] });
  });
}

// ---------------------------------------------------------------- nagy nézet
let viewed = null;
let viewRun = 0;
async function view(id) {
  const index = pages.findIndex((page) => page.id === id);
  if (index < 0) { $('#view-dialog').close(); return; }
  viewed = id;
  const dialog = $('#view-dialog');
  if (!dialog.open) dialog.showModal();
  $('#view-label').textContent = `${index + 1} / ${pages.length}. oldal`;
  $('#view-prev').disabled = index === 0;
  $('#view-next').disabled = index === pages.length - 1;
  const box = $('#view-page');
  const run = ++viewRun;
  const density = window.devicePixelRatio;
  const canvas = await renderPage(pages[index], pages[index].rotation,
    (v) => Math.min((box.clientWidth - 32) / v.width, (box.clientHeight - 32) / v.height) * density);
  if (run !== viewRun) return;
  canvas.style.width = `${canvas.width / density}px`;
  box.replaceChildren(canvas);
}
function viewStep(step) {
  const target = pages[pages.findIndex((page) => page.id === viewed) + step];
  if (target) view(target.id);
}
$('#view-prev').onclick = () => viewStep(-1);
$('#view-next').onclick = () => viewStep(1);
$('#view-close').onclick = () => $('#view-dialog').close();
$('#view-rotate').onclick = () => { rotate(new Set([viewed])); view(viewed); };
$('#view-delete').onclick = () => {
  const index = pages.findIndex((page) => page.id === viewed);
  const following = pages[index + 1] ?? pages[index - 1];
  remove(new Set([viewed]));
  view(following?.id);
};
$('#view-dialog').addEventListener('close', () => { viewed = null; viewRun++; $('#view-page').replaceChildren(); });

// ---------------------------------------------------------------- események
const addFiles = async () => insertFiles(await chooseFiles());
$('#open').onclick = addFiles;
$('#add').onclick = addFiles;
$('#split').onclick = split;
$('#compress').onclick = () => save('Tömörítés', pages, { level: 'medium' });
$('#ocr').onclick = () => save('Szövegfelismerés', pages, { ocr: true });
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
  if (quick === 'view') view(id);
  else if (quick === 'rotate') rotate(new Set([id]));
  else if (quick === 'delete') remove(new Set([id]));
  else toggle(id, event.shiftKey);
};
grid.ondblclick = (event) => {
  if (event.target.closest('button')) return;
  const cell = event.target.closest('.page');
  if (cell) view(cell.page.id);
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
  if ($('#view-dialog').open) {
    if (event.key === 'ArrowLeft') viewStep(-1);
    if (event.key === 'ArrowRight') viewStep(1);
    return;
  }
  if ($('dialog[open]')) return;
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    const run = {
      o: addFiles, s: () => pages.length && $('#save').click(), a: () => pages.length && $('#select-all').click(),
      z: () => (event.shiftKey ? $('#redo') : $('#undo')).click(), y: () => $('#redo').click(),
    }[key];
    if (run) { event.preventDefault(); run(); }
  } else if (key === 'escape') actions.clear();
  else if ((key === 'delete' || key === 'backspace') && selected.size) actions.delete();
};

render();
