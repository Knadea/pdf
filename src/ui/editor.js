// Egy lap szerkesztése nagy nézetben: szöveg, kitakarás, kiemelés, rajz.
import { FAMILIES } from '../fonts.js';
import { marksToSvg, moved, viewMatrix, viewSize } from '../marks.js';
import { colorsOf } from './lines.js';
import { isScan, pageSize, pageText, renderArea, renderPage } from './sources.js';

const $ = (selector) => document.querySelector(selector);
const COLORS = {
  text: [['#111111', 'Fekete'], ['#1a4fb4', 'Kék'], ['#c1271b', 'Piros']],
  box: [['#000000', 'Fekete'], ['#ffffff', 'Fehér']],
  pen: [['#1a4fb4', 'Kék'], ['#111111', 'Fekete'], ['#c1271b', 'Piros']],
};
const SIZES = { text: [6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 60, 72, 96], pen: [1, 2, 3, 5, 8] };
const HINTS = {
  move: 'Fogja meg az elemet, és húzza odébb. Szöveg javításához kattintson rá duplán.',
  text: 'Kattintson egy meglévő sorra az átírásához, vagy üres helyre új szöveghez. Ha kész, kattintson a szövegen kívülre.',
  box: 'Húzzon keretet a titkos rész köré. Mentéskor az oldal képpé alakul, a letakart szöveg végleg kikerül az új fájlból.',
  mark: 'Húzzon keretet a kiemelendő rész köré.',
  pen: 'Rajzoljon vagy írjon alá az egérrel. Titkos szöveghez a Kitakarást használja, a rajz alól a szöveg kimásolható.',
};
const STYLES = ['family', 'bold', 'italic', 'underline', 'color', 'size'];
const styleOf = (source) => Object.fromEntries(STYLES.map((key) => [key, source[key]]));
const ZOOMS = [1, 1.5, 2, 3];

export function createEditor({ pages, setMarks, rotate, remove, undo, canUndo, recognize }) {
  const dialog = $('#view-dialog');
  const sheet = $('#view-sheet');
  const options = {
    text: { family: 'arimo', bold: false, italic: false, underline: false, color: '#111111', size: 14 },
    box: { color: '#000000' }, pen: { color: '#1a4fb4', size: 2 }, mark: {}, move: {},
  };
  let id = null; // a megnyitott lap
  let size = null; // mérete forgatás nélkül, pontban
  let scale = 1; // képpont / pont
  let zoom = 0;
  let tool = 'text';
  let chosen = null; // a kijelölt elem azonosítója
  let drawn = ''; // melyik lap melyik állása van kirajzolva
  let run = 0;
  let shown = null; // melyik lap látszik
  let nextMark = 1;
  let writing = null;
  let lines = []; // a lapon már meglévő, átírható sorok
  let needsOcr = false;

  const current = () => pages().find((page) => page.id === id);
  const marks = () => current()?.marks ?? [];
  const find = (mark) => marks().find((other) => other.id === mark);
  const put = (mark) => {
    const known = marks().some((other) => other.id === mark.id);
    setMarks(id, known ? marks().map((other) => (other.id === mark.id ? mark : other)) : [...marks(), mark]);
  };
  const newId = () => `${Date.now().toString(36)}-${nextMark++}`;

  // ---- rajzolás
  function drawMarks(preview) {
    const page = current();
    if (!page || !size) return;
    const view = viewSize(page.rotation, size);
    const hidden = preview?.id ?? writing?.mark?.id;
    const list = marks().filter((mark) => mark.id !== hidden);
    if (preview) list.push(preview);
    // Írás közben a régi sor már ne látsszon a szövegdoboz alatt.
    if (writing?.replaces) list.push({ type: 'text', id: 'iras', text: '', x: 0, y: 0, angle: 0, ...writing.style, replaces: writing.replaces });
    let svg = sheet.querySelector('svg');
    if (!svg) {
      sheet.insertAdjacentHTML('beforeend', '<svg><g></g></svg>');
      svg = sheet.querySelector('svg');
    }
    svg.setAttribute('viewBox', `0 0 ${view.width} ${view.height}`);
    const root = svg.firstElementChild;
    root.setAttribute('transform', `matrix(${viewMatrix(page.rotation, size).join(' ')})`);
    const taken = new Set(marks().map((mark) => mark.replaces?.line));
    const targets = lines.map(({ area: { x, y, w, h } }, i) => (
      taken.has(i) ? '' : `<rect class="line" data-line="${i}" x="${x}" y="${y}" width="${w}" height="${h}"/>`)).join('');
    root.innerHTML = targets + marksToSvg(list);
    const target = chosen && root.querySelector(`[data-mark="${chosen}"]`);
    if (target) {
      const box = target.getBBox();
      target.insertAdjacentHTML('beforeend',
        `<rect class="frame" x="${box.x - 3}" y="${box.y - 3}" width="${box.width + 6}" height="${box.height + 6}"/>`);
    }
  }

  function drawTools() {
    const mark = chosen && find(chosen);
    const kind = writing ? 'text' : mark ? mark.type : tool;
    const value = writing?.style ?? (mark ? { ...mark, size: mark.size ?? mark.width } : options[kind]);
    sheet.dataset.tool = tool;
    for (const button of document.querySelectorAll('[data-tool]')) {
      if (button.matches('button')) button.setAttribute('aria-pressed', button.dataset.tool === tool);
    }
    const colors = [...(COLORS[kind] ?? [])];
    if (value.color && !colors.some(([color]) => color === value.color)) colors.unshift([value.color, 'Eredeti szín']);
    $('#edit-colors').replaceChildren(...colors.map(([color, label]) => {
      const button = document.createElement('button');
      button.style.setProperty('--swatch', color);
      button.title = label;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', color === value.color);
      button.onclick = () => change({ color });
      return button;
    }));
    $('#edit-font').hidden = kind !== 'text';
    if (kind === 'text') {
      $('#font-family').value = value.family;
      for (const button of document.querySelectorAll('[data-style]')) button.setAttribute('aria-pressed', Boolean(value[button.dataset.style]));
    }
    $('#edit-size').hidden = !SIZES[kind];
    $('#edit-size b').textContent = value.size?.toLocaleString('hu') ?? '';
    $('#mark-delete').hidden = !mark;
    const scan = needsOcr && !current()?.ocr && tool === 'text';
    $('#edit-hint span').textContent = scan
      ? 'Ez beszkennelt oldal, a szöveg itt még csak kép. Az átírásához előbb fel kell ismerni.' : HINTS[tool];
    $('#edit-ocr').hidden = !scan;
    $('#view-undo').disabled = !canUndo();
  }

  /** Szín, méret, betűstílus: a kijelölt elemen, vagy a következő elemekhez. */
  function change(patch) {
    const mark = chosen && find(chosen);
    const kind = writing ? 'text' : mark ? mark.type : tool;
    if (!writing?.replaces && !mark?.replaces) Object.assign(options[kind], patch);
    if (mark) {
      const { size: value, ...rest } = patch;
      put({ ...mark, ...rest, ...(value ? { [kind === 'pen' ? 'width' : 'size']: value } : {}) });
    }
    if (writing) { Object.assign(writing.style, patch); styleArea(); writing.area.focus(); }
    refresh();
  }

  let loaded = null; // melyik laphoz tartoznak a sorok
  async function loadLines(page) {
    const key = [page.id, page.ocr];
    if (loaded?.every((value, i) => value === key[i])) return;
    const scan = await isScan(page);
    const { lines: found, hidden } = await pageText(page);
    if (page.id !== id) return;
    loaded = key;
    needsOcr = scan;
    // Korábban felismert szkennelésnél a szöveg láthatatlan, a betűk a képen vannak: azokat be is kell fedni.
    lines = page.ocr && (scan || !found.length) ? page.ocr.lines.map((line) => ({ ...line, scan: true })) : found.map((line) => ({ ...line, scan: hidden }));
    drawTools();
  }

  async function refresh() {
    const list = pages();
    const index = list.findIndex((page) => page.id === id);
    if (index < 0) { dialog.close(); return; }
    const page = list[index];
    if (chosen && !find(chosen)) chosen = null;
    $('#view-label').textContent = `${index + 1} / ${list.length}. oldal`;
    $('#view-prev').disabled = index === 0;
    $('#view-next').disabled = index === list.length - 1;
    $('#view-out').disabled = zoom === 0;
    $('#view-in').disabled = zoom === ZOOMS.length - 1;
    drawTools();

    const box = $('#view-page');
    const key = () => `${id}/${page.rotation}/${zoom}/${box.offsetWidth}/${box.offsetHeight}`;
    let wanted = key();
    if (wanted === drawn) { await loadLines(page); drawMarks(); return; }
    const mine = ++run;
    const real = await pageSize(page);
    if (mine !== run) return;
    const view = viewSize(page.rotation, real);
    size = real;
    const whole = Math.min((box.clientWidth - 30) / view.width, (box.clientHeight - 30) / view.height);
    if (zoom === null) {
      // Megnyitáskor olvasható méret, de a lap széltében férjen el.
      zoom = ZOOMS.findIndex((value, i) => value * whole >= 1.3 || (ZOOMS[i + 1] ?? Infinity) * whole * view.width > box.clientWidth - 30);
      wanted = key();
      $('#view-out').disabled = zoom === 0;
      $('#view-in').disabled = zoom === ZOOMS.length - 1;
    }
    scale = whole * ZOOMS[zoom];
    const canvas = await renderPage(page, page.rotation, () => scale * window.devicePixelRatio);
    if (mine !== run) return;
    drawn = wanted;
    await loadLines(page);
    if (mine !== run) return;
    sheet.style.width = `${view.width * scale}px`;
    sheet.style.height = `${view.height * scale}px`;
    // Csak a lap képe cserélődik: a közben megkezdett szövegdoboz megmarad, a fókusszal együtt.
    const old = sheet.querySelector('canvas');
    if (old) old.replaceWith(canvas);
    else sheet.prepend(canvas);
    if (writing) styleArea();
    drawMarks();
    if (shown !== id) { box.scrollTop = 0; shown = id; }
  }

  // ---- szövegírás
  function styleArea() {
    const { area, style, x, y, angle } = writing;
    const { rotation } = current();
    const [a, b, c, d, e, f] = viewMatrix(rotation, size);
    area.style.left = `${(a * x + c * y + e) * scale}px`;
    area.style.top = `${(b * x + d * y + f) * scale}px`;
    area.style.transform = `rotate(${rotation - angle}deg)`;
    area.style.fontSize = `${style.size * scale}px`;
    area.style.color = style.color;
    area.style.fontFamily = `Lap-${style.family}`;
    area.style.fontWeight = style.bold ? 700 : 400;
    area.style.fontStyle = style.italic ? 'italic' : 'normal';
    area.style.textDecoration = style.underline ? 'underline' : 'none';
    area.style.width = area.style.height = '0';
    area.style.width = `${area.scrollWidth + style.size * scale}px`;
    area.style.height = `${area.scrollHeight}px`;
  }
  async function write({ mark, line, x, y }) {
    const page = id;
    const source = lines[line];
    // A sor színeit nagyításból olvassuk ki: apró betűnél a kis képen minden szürkés.
    const colors = source && colorsOf(await renderArea(current(), source.area, Math.min(8, 60 / source.size)));
    if (id !== page || writing) return;
    const area = document.createElement('textarea');
    area.id = 'writing';
    area.spellcheck = false;
    area.setAttribute('aria-label', 'Szöveg');
    let origin = mark ?? { x, y, angle: current().rotation, text: '', ...options.text };
    if (line !== undefined) {
      const { rect, vertical, scan } = source;
      origin = { ...source, underline: false, color: colors.ink, replaces: { ...source.area, rect, vertical, scan, line, color: colors.back } };
    }
    area.value = origin.text;
    writing = {
      mark, area, before: origin, replaces: origin.replaces, x: origin.x, y: origin.y, angle: origin.angle, style: styleOf(origin),
    };
    chosen = null;
    sheet.append(area);
    area.oninput = styleArea;
    styleArea();
    drawMarks();
    drawTools();
    area.focus();
    // A betűtípus betöltése után a doboz mérete is pontos.
    document.fonts.ready.then(() => { if (writing?.area === area) styleArea(); });
  }
  function finishWriting() {
    if (!writing) return false;
    const { mark, area, before, replaces, style, x, y, angle } = writing;
    const text = area.value.replace(/\s+$/, '');
    writing = null;
    area.remove();
    const changed = text !== before.text || STYLES.some((key) => style[key] !== before[key]);
    if (!text && !replaces) {
      if (mark) setMarks(id, marks().filter((other) => other.id !== mark.id));
    } else if (changed) {
      const next = { type: 'text', id: mark?.id ?? newId(), x, y, angle, text, ...style, ...(replaces ? { replaces } : {}) };
      put(next);
      // Az új szöveg utána rögtön odébb húzható, ha nem jó helyre került.
      if (!replaces) {
        chosen = next.id;
        tool = 'move';
      }
    }
    refresh();
    return true;
  }

  // ---- egér
  const point = (event) => {
    const matrix = sheet.querySelector('svg').firstElementChild.getScreenCTM().inverse();
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
    return [Math.max(0, Math.min(size.width, x)), Math.max(0, Math.min(size.height, y))];
  };
  const markAt = (event) => find(event.target.closest?.('[data-mark]')?.dataset.mark);

  sheet.onpointerdown = (event) => {
    if (event.button !== 0 || !size || !sheet.querySelector('svg') || event.target.matches('textarea')) return;
    event.preventDefault();
    if (finishWriting()) return;
    const start = point(event);
    const under = markAt(event);
    if (tool === 'text') {
      const line = event.target.closest?.('[data-line]')?.dataset.line;
      if (under?.type === 'text') write({ mark: under });
      else if (line !== undefined) write({ line: Number(line) });
      else write({ x: start[0], y: start[1] });
      return;
    }
    if (tool === 'move') {
      chosen = under?.id ?? null;
      refresh();
      if (!under) return;
    }
    let result = null;
    const points = [start];
    const update = (move) => {
      const now = point(move);
      if (tool === 'move') {
        const [dx, dy] = [now[0] - start[0], now[1] - start[1]];
        result = Math.hypot(dx, dy) > 1 || result ? moved(under, dx, dy) : null;
      } else if (tool === 'pen') {
        const last = points.at(-1);
        if (Math.hypot(now[0] - last[0], now[1] - last[1]) > 0.7) points.push(now.map((n) => Math.round(n * 100) / 100));
        result = { type: 'pen', id: 'uj', points, color: options.pen.color, width: options.pen.size };
      } else {
        const [x, y] = [Math.min(start[0], now[0]), Math.min(start[1], now[1])];
        const [w, h] = [Math.abs(now[0] - start[0]), Math.abs(now[1] - start[1])];
        result = w > 2 && h > 2 ? { type: tool, id: 'uj', x, y, w, h, ...options[tool] } : null;
      }
      drawMarks(result);
    };
    const stop = (finished) => {
      sheet.onpointermove = sheet.onpointerup = sheet.onpointercancel = null;
      if (finished && result) put(result.id === 'uj' ? { ...result, id: newId() } : result);
      refresh();
    };
    sheet.setPointerCapture(event.pointerId);
    sheet.onpointermove = update;
    sheet.onpointerup = (up) => { if (tool === 'pen') update(up); stop(true); };
    sheet.onpointercancel = () => stop(false);
  };
  sheet.ondblclick = (event) => {
    const under = document.elementsFromPoint(event.clientX, event.clientY)
      .map((element) => find(element.closest?.('[data-mark]')?.dataset.mark)).find(Boolean);
    if (tool === 'move' && under?.type === 'text') write({ mark: under });
  };

  // ---- gombok
  const deleteChosen = () => { setMarks(id, marks().filter((mark) => mark.id !== chosen)); chosen = null; refresh(); };
  const go = (step) => {
    finishWriting();
    const list = pages();
    const target = list[list.findIndex((page) => page.id === id) + step];
    if (!target) return;
    id = target.id;
    chosen = null;
    refresh();
  };
  const setZoom = (step) => { finishWriting(); zoom = Math.max(0, Math.min(ZOOMS.length - 1, zoom + step)); refresh(); };
  $('#view-prev').onclick = () => go(-1);
  $('#view-next').onclick = () => go(1);
  $('#view-in').onclick = () => setZoom(1);
  $('#view-out').onclick = () => setZoom(-1);
  $('#view-close').onclick = () => dialog.close();
  $('#view-undo').onclick = () => { finishWriting(); undo(); refresh(); };
  $('#view-rotate').onclick = () => { finishWriting(); rotate(id); refresh(); };
  $('#view-delete').onclick = () => {
    finishWriting();
    const list = pages();
    const index = list.findIndex((page) => page.id === id);
    const following = list[index + 1] ?? list[index - 1];
    remove(id);
    id = following?.id;
    chosen = null;
    refresh();
  };
  $('#mark-delete').onclick = deleteChosen;
  $('#edit-tools').onclick = (event) => {
    const button = event.target.closest('button');
    if (button?.dataset.tool) {
      finishWriting();
      tool = button.dataset.tool;
      chosen = null;
      refresh();
    } else if (button?.dataset.size) {
      const mark = chosen && find(chosen);
      const list = SIZES[writing ? 'text' : mark ? mark.type : tool];
      const now = writing?.style.size ?? mark?.size ?? mark?.width ?? options[tool].size;
      const next = button.dataset.size > 0 ? list.find((value) => value > now) : list.findLast((value) => value < now);
      if (next) change({ size: next });
    } else if (button?.dataset.style) {
      change({ [button.dataset.style]: button.getAttribute('aria-pressed') !== 'true' });
    }
  };
  // A szín- és méretgombok ne vegyék el a fókuszt a félkész szövegtől.
  $('#edit-tools').onpointerdown = (event) => { if (writing && !event.target.closest('select')) event.preventDefault(); };
  $('#font-family').replaceChildren(...Object.entries(FAMILIES).map(([value, { label }]) => new Option(label, value)));
  $('#font-family').onchange = (event) => change({ family: event.target.value });
  $('#edit-ocr').onclick = () => { finishWriting(); recognize(id); };
  dialog.addEventListener('cancel', (event) => { if (writing) { event.preventDefault(); finishWriting(); } });
  dialog.addEventListener('close', () => {
    finishWriting();
    id = null;
    shown = null;
    run++;
    drawn = '';
    size = null;
    lines = [];
    loaded = null;
    sheet.replaceChildren();
  });
  window.addEventListener('resize', () => { if (dialog.open) { finishWriting(); refresh(); } });

  return {
    refresh,
    open(page) {
      id = page;
      zoom = null;
      chosen = null;
      tool = 'text';
      dialog.showModal();
      refresh();
    },
    key(event) {
      if (writing) return;
      if (event.key === 'ArrowLeft') go(-1);
      else if (event.key === 'ArrowRight') go(1);
      else if ((event.key === 'Delete' || event.key === 'Backspace') && chosen) deleteChosen();
      else if (event.key.toLowerCase() === 'z' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); undo(); refresh(); }
    },
  };
}
