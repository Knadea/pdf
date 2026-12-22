// Egy lap szerkesztése nagy nézetben: szöveg, kitakarás, kiemelés, rajz.
import { marksToSvg, moved, viewMatrix, viewSize } from '../marks.js';
import { pageSize, renderPage } from './sources.js';

const $ = (selector) => document.querySelector(selector);
const COLORS = {
  text: [['#111111', 'Fekete'], ['#1a4fb4', 'Kék'], ['#c1271b', 'Piros']],
  box: [['#000000', 'Fekete'], ['#ffffff', 'Fehér']],
  pen: [['#1a4fb4', 'Kék'], ['#111111', 'Fekete'], ['#c1271b', 'Piros']],
};
const SIZES = { text: [8, 10, 12, 14, 18, 24, 32, 48, 72], pen: [1, 2, 3, 5, 8] };
const HINTS = {
  move: 'Fogja meg az elemet, és húzza odébb. Szöveg javításához kattintson rá duplán.',
  text: 'Kattintson oda, ahová írni szeretne. Ha kész, kattintson a szövegen kívülre.',
  box: 'Húzzon keretet a titkos rész köré. Mentéskor az oldal képpé alakul, így a letakart szöveg végleg kikerül az új fájlból.',
  mark: 'Húzzon keretet a kiemelendő rész köré.',
  pen: 'Rajzoljon vagy írjon alá az egérrel. Titkos szöveghez a Kitakarást használja, a rajz alól a szöveg kimásolható.',
};
const ZOOMS = [1, 1.5, 2, 3];

export function createEditor({ pages, setMarks, rotate, remove, undo, canUndo }) {
  const dialog = $('#view-dialog');
  const sheet = $('#view-sheet');
  const options = { text: { color: '#111111', size: 14 }, box: { color: '#000000' }, pen: { color: '#1a4fb4', size: 2 }, mark: {} };
  let id = null; // a megnyitott lap
  let size = null; // mérete forgatás nélkül, pontban
  let scale = 1; // képpont / pont
  let zoom = 0;
  let tool = 'text';
  let chosen = null; // a kijelölt elem azonosítója
  let drawn = ''; // melyik lap melyik állása van kirajzolva
  let run = 0;
  let nextMark = 1;
  let writing = null;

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
    let svg = sheet.querySelector('svg');
    if (!svg) {
      sheet.insertAdjacentHTML('beforeend', '<svg><g></g></svg>');
      svg = sheet.querySelector('svg');
    }
    svg.setAttribute('viewBox', `0 0 ${view.width} ${view.height}`);
    const root = svg.firstElementChild;
    root.setAttribute('transform', `matrix(${viewMatrix(page.rotation, size).join(' ')})`);
    root.innerHTML = marksToSvg(list);
    const target = chosen && root.querySelector(`[data-mark="${chosen}"]`);
    if (target) {
      const box = target.getBBox();
      target.insertAdjacentHTML('beforeend',
        `<rect class="frame" x="${box.x - 3}" y="${box.y - 3}" width="${box.width + 6}" height="${box.height + 6}"/>`);
    }
  }

  function drawTools() {
    const mark = chosen && find(chosen);
    const kind = mark ? mark.type : tool;
    const value = mark ? { color: mark.color, size: mark.size ?? mark.width } : options[kind] ?? {};
    sheet.dataset.tool = tool;
    for (const button of document.querySelectorAll('[data-tool]')) {
      if (button.matches('button')) button.setAttribute('aria-pressed', button.dataset.tool === tool);
    }
    $('#edit-colors').replaceChildren(...(COLORS[kind] ?? []).map(([color, label]) => {
      const button = document.createElement('button');
      button.style.setProperty('--swatch', color);
      button.title = label;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', color === value.color);
      button.onclick = () => change({ color });
      return button;
    }));
    $('#edit-size').hidden = !SIZES[kind];
    $('#edit-size b').textContent = value.size ?? '';
    $('#mark-delete').hidden = !mark;
    $('#edit-hint').textContent = HINTS[tool];
    $('#view-undo').disabled = !canUndo();
  }

  /** Szín vagy méret: a kijelölt elemen, vagy a következő elemekhez. */
  function change(patch) {
    const mark = chosen && find(chosen);
    const kind = mark ? mark.type : tool;
    Object.assign(options[kind], patch);
    if (mark) {
      const { size: value, ...rest } = patch;
      put({ ...mark, ...rest, ...(value ? { [kind === 'pen' ? 'width' : 'size']: value } : {}) });
    }
    if (writing) { Object.assign(writing.style, patch); styleArea(); writing.area.focus(); }
    refresh();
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
    const wanted = `${id}/${page.rotation}/${zoom}/${box.clientWidth}/${box.clientHeight}`;
    if (wanted === drawn) { drawMarks(); return; }
    const mine = ++run;
    const real = await pageSize(page);
    if (mine !== run) return;
    const view = viewSize(page.rotation, real);
    size = real;
    scale = Math.min((box.clientWidth - 30) / view.width, (box.clientHeight - 30) / view.height) * ZOOMS[zoom];
    const canvas = await renderPage(page, page.rotation, () => scale * window.devicePixelRatio);
    if (mine !== run) return;
    drawn = wanted;
    sheet.style.width = `${view.width * scale}px`;
    sheet.style.height = `${view.height * scale}px`;
    sheet.replaceChildren(canvas);
    drawMarks();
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
    area.style.width = area.style.height = '0';
    area.style.width = `${area.scrollWidth + style.size * scale}px`;
    area.style.height = `${area.scrollHeight}px`;
  }
  function write(mark, x, y) {
    const area = document.createElement('textarea');
    area.id = 'writing';
    area.spellcheck = false;
    area.setAttribute('aria-label', 'Szöveg');
    area.value = mark?.text ?? '';
    writing = {
      mark, area, x: mark?.x ?? x, y: mark?.y ?? y, angle: mark?.angle ?? current().rotation,
      style: mark ? { color: mark.color, size: mark.size } : { ...options.text },
    };
    chosen = null;
    sheet.append(area);
    area.oninput = styleArea;
    styleArea();
    drawMarks();
    drawTools();
    area.focus();
  }
  function finishWriting() {
    if (!writing) return false;
    const { mark, area, style, x, y, angle } = writing;
    const text = area.value.replace(/\s+$/, '');
    writing = null;
    area.remove();
    if (!text) {
      if (mark) setMarks(id, marks().filter((other) => other.id !== mark.id));
    } else if (!mark || text !== mark.text || style.color !== mark.color || style.size !== mark.size) {
      const next = { type: 'text', id: mark?.id ?? newId(), x, y, angle, text, ...style };
      put(next);
      // Utána rögtön odébb húzható, ha nem jó helyre került.
      chosen = next.id;
      tool = 'move';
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
      if (under?.type === 'text') write(under);
      else write(null, start[0], start[1]);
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
    if (tool === 'move' && under?.type === 'text') write(under);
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
      const list = SIZES[mark ? mark.type : tool];
      const now = writing?.style.size ?? mark?.size ?? mark?.width ?? options[tool].size;
      change({ size: list[Math.max(0, Math.min(list.length - 1, list.indexOf(now) + Number(button.dataset.size)))] });
    }
  };
  // A szín- és méretgombok ne vegyék el a fókuszt a félkész szövegtől.
  $('#edit-tools').onpointerdown = (event) => { if (writing) event.preventDefault(); };
  dialog.addEventListener('cancel', (event) => { if (writing) { event.preventDefault(); finishWriting(); } });
  dialog.addEventListener('close', () => {
    finishWriting();
    id = null;
    run++;
    drawn = '';
    size = null;
    sheet.replaceChildren();
  });
  window.addEventListener('resize', () => { if (dialog.open) { finishWriting(); refresh(); } });

  return {
    open(page) {
      id = page;
      zoom = 0;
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
