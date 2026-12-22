// Egy lap szerkesztése nagy nézetben: szöveg, kitakarás, kiemelés, rajz.
import { FAMILIES, LINE, baseline, faceOf } from '../fonts.js';
import { around, marksToSvg, moved, skipped, viewMatrix, viewSize } from '../marks.js';
import { baseStyle, compose, cssFont, follow, letters } from './compose.js';
import { colorsOf } from './lines.js';
import { similarFace, studyLine } from './look.js';
import { isScan, pageSize, pageText, renderAlong, renderArea, renderPage } from './sources.js';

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
    if (writing?.replaces) list.push({ type: 'text', id: 'iras', x: 0, y: 0, angle: 0, runs: [], images: [], bars: [], replaces: writing.replaces });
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
      const own = (writing ?? mark)?.replaces?.label;
      const first = $('#font-family option[value=eredeti]');
      if (!own) first?.remove();
      else if (first) first.textContent = `Eredeti (${own})`;
      else $('#font-family').prepend(new Option(`Eredeti (${own})`, 'eredeti'));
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
  async function change(patch) {
    const target = writing ?? (chosen && find(chosen));
    if (target?.replaces) {
      // A sor betűit előbb be kell tölteni, mert a helyüket a szélességük adja.
      await loadFaces(target.replaces, { ...(writing?.style ?? target), ...patch });
      if (target !== (writing ?? (chosen && find(chosen)))) return;
    }
    const mark = chosen && find(chosen);
    const kind = writing ? 'text' : mark ? mark.type : tool;
    if (!writing?.replaces && !mark?.replaces) Object.assign(options[kind], patch);
    if (mark) {
      const { size: value, ...rest } = patch;
      const next = { ...mark, ...rest, ...(value ? { [kind === 'pen' ? 'width' : 'size']: value } : {}) };
      put(next.replaces ? { ...next, ...compose(next) } : next);
    }
    if (writing) { Object.assign(writing.style, patch); fillArea(); writing.area.focus(); }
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
    // Az éppen átírt és a már átírt sorok nélkül rajzoljuk ki a lapot.
    const gone = [...skipped(marks()), ...(writing?.replaces?.ops ?? [])];
    const key = () => `${id}/${page.rotation}/${zoom}/${box.offsetWidth}/${box.offsetHeight}/${gone}`;
    let wanted = key();
    const mine = ++run; // egy közben félbemaradt, más méretű kirajzolás már ne érjen ide
    if (wanted === drawn) {
      await loadLines(page);
      if (mine !== run) return;
      drawMarks();
      sheet.ariaBusy = false;
      return;
    }
    sheet.ariaBusy = true;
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
    const canvas = await renderPage(page, page.rotation, () => scale * window.devicePixelRatio, gone);
    if (mine !== run) return;
    await loadLines(page);
    if (mine !== run) return;
    drawn = wanted;
    sheet.style.width = `${view.width * scale}px`;
    sheet.style.height = `${view.height * scale}px`;
    // Csak a lap képe cserélődik: a közben megkezdett szövegdoboz megmarad, a fókusszal együtt.
    const old = sheet.querySelector('canvas');
    if (old) old.replaceWith(canvas);
    else sheet.prepend(canvas);
    if (writing) styleArea();
    drawMarks();
    if (shown !== id) { box.scrollTop = 0; shown = id; }
    sheet.ariaBusy = false;
  }

  // ---- szövegírás
  const loadFaces = (replaces, style) => {
    const { base, chars } = replaces;
    const text = 'aőű';
    const wanted = new Set(chars.filter(({ cell }) => cell.font).map(({ cell }) => `100px ${cell.font}`));
    const kinds = [style, { ...style, bold: base.bold }, { ...style, italic: base.italic }];
    for (const cell of new Set(chars.map((char) => char.cell))) {
      wanted.add(cssFont({ face: faceOf(cell) }, 100));
      for (const { family, bold, italic } of kinds) {
        wanted.add(cssFont({ face: faceOf({ family: family === 'eredeti' ? cell.family : family, bold, italic, weight: bold === base.bold ? cell.weight : undefined }) }, 100));
      }
    }
    return Promise.all([...wanted].map((font) => document.fonts.load(font, text)));
  };
  const draft = () => ({ text: writing.text, links: writing.links, replaces: writing.replaces, ...writing.style });

  /** A szövegdoboz tartalma: átírt sornál darabonként a saját betűivel, színével, méretével. */
  function fillArea() {
    const { area, style, replaces } = writing;
    const caret = document.activeElement === area ? caretIn(area) : null;
    if (!replaces) area.textContent = writing.text;
    else {
      const parts = [];
      const { base } = replaces;
      const ratio = style.size / base.size;
      const same = style.family === base.family && style.bold === base.bold && style.italic === base.italic;
      for (const { letter, cell } of letters(draft())) {
        const face = faceOf({
          family: style.family === base.family ? cell.family : style.family, bold: style.bold === base.bold ? cell.bold : style.bold,
          italic: style.italic === base.italic ? cell.italic : style.italic, weight: style.bold === base.bold ? cell.weight : undefined,
        });
        const look = {
          fontFamily: `${same && cell.font ? `${cell.font}, ` : ''}Lap-${face.family}`,
          fontWeight: same && cell.font ? '400' : String(face.weight), fontStyle: (same && cell.font) || !face.italic ? 'normal' : 'italic',
          fontSize: `${cell.size * ratio * scale}px`, letterSpacing: `${(cell.track ?? 0) * ratio * scale}px`,
          color: (style.color === base.color && cell.color) || style.color,
        };
        const key = JSON.stringify(look);
        if (parts.at(-1)?.key === key) parts.at(-1).text += letter;
        else parts.push({ key, look, text: letter });
      }
      area.replaceChildren(...parts.map(({ look, text }) => {
        const span = document.createElement('span');
        Object.assign(span.style, look);
        span.textContent = text;
        return span;
      }));
    }
    styleArea();
    if (caret !== null) placeCaret(area, caret);
  }
  function caretIn(area) {
    const selection = getSelection();
    if (!selection.rangeCount || !area.contains(selection.focusNode)) return writing.text.length;
    const range = document.createRange();
    range.selectNodeContents(area);
    range.setEnd(selection.focusNode, selection.focusOffset);
    return range.toString().length;
  }
  function placeCaret(area, at) {
    const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
    let left = at;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (left <= node.length) { getSelection().collapse(node, left); return; }
      left -= node.length;
    }
    getSelection().selectAllChildren(area);
    getSelection().collapseToEnd();
  }

  function styleArea() {
    const { area, style, x, y, angle, replaces } = writing;
    const { rotation } = current();
    const [a, b, c, d, e, f] = viewMatrix(rotation, size);
    const family = style.family === 'eredeti' ? 'arimo' : style.family;
    const face = faceOf({ ...style, family });
    area.style.left = `${(a * x + c * y + e) * scale}px`;
    area.style.top = `${(b * x + d * y + f) * scale}px`;
    // Átírt sornál az alapvonal a rögzített pont, új szövegnél a doboz sarka.
    area.style.transform = `rotate(${rotation - angle}deg)${replaces ? ` translateY(${-baseline(family) * style.size * scale}px)` : ''}`;
    area.style.font = `${face.italic ? 'italic ' : ''}${face.weight} ${style.size * scale}px/${LINE} Lap-${family}`;
    area.style.color = style.color;
    area.style.textDecoration = style.underline ? 'underline' : 'none';
    area.style.minWidth = `${style.size * scale * 0.5}px`;
  }
  const loading = new WeakMap(); // egy sort elég egyszer elemezni
  /** A sor eredeti kinézete és az eltüntetéséhez szükséges adatok. */
  async function study(page, line) {
    const { chars, scan, label, text, ops, area, rect, vertical } = line;
    if (chars) {
      // A háttér színe akkor kell, ha a régi szöveget nem lehet kivenni a fájlból, csak letakarni.
      const colors = colorsOf(await renderArea(page, area, Math.min(8, 60 / line.size)));
      const unsure = chars.filter(({ cell }) => cell.font && !cell.twin);
      if (unsure.length) {
        const near = await similarFace(line, unsure[unsure.length >> 1].cell, (part, zoomed) => renderAlong(page, line, part, zoomed));
        const main = unsure[unsure.length >> 1].cell.font;
        for (const { cell } of near ? unsure : []) if (cell.font === main) Object.assign(cell, { family: near.family, weight: near.weight });
      }
      return { x: line.origin[0], y: line.origin[1], replaces: { ...area, rect, vertical, scan: false, text, chars, ops, label, color: colors.back, base: baseStyle(line, colors.ink) } };
    }
    const seen = scan ? await studyLine(line, (part, zoomed) => renderAlong(page, line, part, zoomed)) : null;
    const turn = (-line.angle * Math.PI) / 180;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const at = (u, v) => [line.origin[0] + u * cos - v * sin, line.origin[1] + u * sin + v * cos];
    if (seen) {
      const [x, y] = at(...seen.shift);
      const { u, v, ...patch } = seen.patch;
      const [px, py] = at(u, v);
      return {
        x, y,
        replaces: {
          ...around([area.x, area.y], [area.x + area.w, area.y + area.h]), rect, vertical, scan: true, text: seen.text, chars: seen.chars, words: seen.words, color: seen.color,
          patch: { ...patch, x: px, y: py, angle: line.angle }, base: baseStyle(seen, seen.color),
        },
      };
    }
    // Nem sikerült betűkre bontani: a legközelebbi beépített betűtípussal, a háttér színével takarva.
    const colors = colorsOf(await renderArea(page, area, Math.min(8, 60 / line.size)));
    const { family, bold, italic, weight, size: tall } = line;
    const each = [...text];
    const cells = each.map((letter, i) => ({
      letter, part: 0, parts: 1,
      cell: { family, bold, italic, weight, font: null, size: tall, color: colors.ink, char: letter, u: (line.length * i) / each.length, next: (line.length * (i + 1)) / each.length, v: 0, width: line.length / each.length / tall },
    }));
    return { x: line.origin[0], y: line.origin[1], replaces: { ...area, rect, vertical, scan, text, chars: cells, color: colors.back, base: baseStyle({ chars: cells }, colors.ink) } };
  }

  let opening = 0;
  async function write({ mark, line, x, y }) {
    const page = id;
    const mine = ++opening;
    let origin = mark ?? { x, y, angle: current().rotation, text: '', ...options.text };
    if (line !== undefined) {
      const source = lines[line];
      sheet.classList.add('busy');
      try {
        if (!loading.has(source)) loading.set(source, study(current(), source));
        const known = await loading.get(source);
        origin = {
          x: known.x, y: known.y, angle: source.angle, text: known.replaces.text, links: known.replaces.chars.map((_, i) => i),
          ...known.replaces.base, replaces: { ...known.replaces, line, at: [known.x, known.y] },
        };
      } catch (error) {
        loading.delete(source);
        console.error('A sor nem írható át', error);
        return;
      } finally { sheet.classList.remove('busy'); }
    }
    if (origin.replaces) await loadFaces(origin.replaces, origin);
    if (id !== page || writing || mine !== opening) return;
    const area = document.createElement('div');
    area.id = 'writing';
    area.contentEditable = 'plaintext-only';
    area.spellcheck = false;
    area.setAttribute('role', 'textbox');
    area.setAttribute('aria-multiline', 'true');
    area.setAttribute('aria-label', 'Szöveg');
    if (origin.replaces) area.style.background = 'none'; // a régi sor már nincs ott, a szomszédok látsszanak
    writing = {
      mark, area, before: origin, text: origin.text, links: origin.links, replaces: origin.replaces, x: origin.x, y: origin.y, angle: origin.angle, style: styleOf(origin),
    };
    chosen = null;
    sheet.append(area);
    area.oninput = () => {
      const text = area.textContent.replaceAll('\u00a0', ' ');
      if (writing.links) writing.links = follow(writing.text, writing.links, text);
      writing.text = text;
    };
    fillArea();
    refresh();
    area.focus();
    placeCaret(area, writing.text.length);
  }
  function finishWriting() {
    opening++;
    if (!writing) return false;
    const { mark, area, before, replaces, style, x, y, angle } = writing;
    const text = writing.text.replace(/\s+$/, '');
    let links = writing.links?.slice(0, [...text].length);
    writing = null;
    area.remove();
    const changed = text !== before.text || STYLES.some((key) => style[key] !== before[key]);
    // Ha végül minden az eredeti, maradjon is az eredeti sor.
    if (replaces && text === replaces.text) links = replaces.chars.map((_, i) => i);
    const original = replaces && text === replaces.text && STYLES.every((key) => style[key] === replaces.base[key])
      && x === replaces.at[0] && y === replaces.at[1];
    if (original || (!text && !replaces)) {
      if (mark) setMarks(id, marks().filter((other) => other.id !== mark.id));
    } else if (changed) {
      const next = { type: 'text', id: mark?.id ?? newId(), x, y, angle, text, ...style, ...(replaces ? { replaces, links } : {}) };
      put(replaces ? { ...next, ...compose(next) } : next);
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
    if (event.button !== 0 || !size || !sheet.querySelector('svg') || event.target.closest('#writing')) return;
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
      const list = [...SIZES[writing ? 'text' : mark ? mark.type : tool]];
      const now = writing?.style.size ?? mark?.size ?? mark?.width ?? options[tool].size;
      const own = (writing ?? mark)?.replaces?.base.size;
      if (own && !list.includes(own)) list.push(own);
      list.sort((a, b) => a - b);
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
