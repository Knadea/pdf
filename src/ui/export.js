// Mentés más formátumba. Mindig a kész PDF-ből indul, így minden szerkesztés, jelölés és kitöltött mező benne van.
import * as pdfjs from 'pdfjs-dist';
import { FAMILIES } from '../fonts.js';
import { docx } from './docx.js';
import { paragraphsOf } from './flow.js';
import { colorsOf, pdfLines } from './lines.js';
import { openPdf } from './sources.js';

const MAX_PIXELS = 30e6;
const TEXT_OPS = ['showText', 'showSpacedText', 'nextLineShowText', 'nextLineSetSpacingShowText'].map((op) => pdfjs.OPS[op]);

async function draw(page, dpi, options = {}) {
  const { width, height } = page.getViewport({ scale: 1 });
  const scale = Math.min(dpi / 72, Math.sqrt(MAX_PIXELS / (width * height)));
  const viewport = page.getViewport({ scale });
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height)));
  const canvasContext = canvas.getContext('2d', { willReadFrequently: Boolean(options.operationsFilter) });
  await page.render({ canvas: null, canvasContext, viewport, background: '#fff', ...options }).promise;
  return { canvas, scale };
}
const encode = async (canvas, type, quality) => new Uint8Array(await (await canvas.convertToBlob({ type, quality })).arrayBuffer());

/** Az egyező nevű betűtípus a felhasználó gépén is meglehet; az ismeretlen helyett a hozzá legközelebbi elterjedt. */
const REAL = /^(?!CIDFont|Type|Font|F\d)[A-Z][A-Za-z]{2}[\w ]*$/;
const fontName = (label, family) => {
  const [, own, common] = /^(.*) \((.*)\)$/.exec(FAMILIES[family].label) ?? [];
  if (label && REAL.test(label) && !(common && label.startsWith(own)) && !label.startsWith('Liberation')) return label;
  return common ?? FAMILIES[family].label;
};

/** A sorok a Word-höz szükséges adatokkal. */
function linesFor({ lines, hidden }) {
  const upright = lines.filter(({ angle }) => angle === 0);
  // A felismert sorok mérete becslés: a közel egyformák tényleg egyformák legyenek.
  const sizes = upright.map(({ size }) => size).sort((a, b) => a - b);
  const usual = Math.round(sizes[sizes.length >> 1] ?? 11);
  return upright.map((line) => {
    const size = hidden && Math.abs(line.size - usual) < 0.2 * usual ? usual : line.size;
    const base = { font: fontName(line.label, line.family), size, bold: line.bold, italic: line.italic, color: line.ink ?? null };
    const runs = [];
    for (const { letter, cell } of line.chars ?? []) {
      const look = { ...base, bold: cell.bold, italic: cell.italic || Boolean(cell.skew), color: hidden ? line.ink : cell.color, size: hidden ? size : Math.round(cell.size * 2) / 2 };
      const last = runs.at(-1);
      if (last && ['bold', 'italic', 'color', 'size'].every((key) => last[key] === look[key])) last.text += letter;
      else runs.push({ ...look, text: letter });
    }
    const [x, y] = line.origin;
    return { text: line.text, x, y, right: x + line.length, size, runs: runs.length ? runs : [{ ...base, text: line.text }] };
  });
}

const CELL = 3; // pont
/** A lapon a szövegen kívül látható részek (képek, vonalak, rajzok) befoglaló téglalapjai képpontban. */
function drawingsOn(canvas, scale) {
  const step = Math.max(1, Math.round(CELL * scale));
  const [columns, rows] = [Math.ceil(canvas.width / step), Math.ceil(canvas.height / step)];
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const ink = new Uint8Array(columns * rows);
  for (let y = 0, at = 0; y < canvas.height; y++) {
    const row = Math.floor(y / step) * columns;
    for (let x = 0; x < canvas.width; x++, at += 4) if (data[at] < 245 || data[at + 1] < 245 || data[at + 2] < 245) ink[row + Math.floor(x / step)] = 1;
  }
  const boxes = [];
  for (let start = 0; start < ink.length; start++) {
    if (ink[start] !== 1) continue;
    const box = [columns, rows, 0, 0];
    const todo = [start];
    ink[start] = 2;
    while (todo.length) {
      const cell = todo.pop();
      const [cx, cy] = [cell % columns, Math.floor(cell / columns)];
      box[0] = Math.min(box[0], cx); box[1] = Math.min(box[1], cy); box[2] = Math.max(box[2], cx); box[3] = Math.max(box[3], cy);
      for (let ny = Math.max(0, cy - 2); ny <= Math.min(rows - 1, cy + 2); ny++) {
        for (let nx = Math.max(0, cx - 2); nx <= Math.min(columns - 1, cx + 2); nx++) {
          const next = ny * columns + nx;
          if (ink[next] === 1) { ink[next] = 2; todo.push(next); }
        }
      }
    }
    const [x, y] = [box[0] * step, box[1] * step];
    boxes.push({ x, y, w: Math.min(canvas.width, (box[2] + 1) * step) - x, h: Math.min(canvas.height, (box[3] + 1) * step) - y });
  }
  // Sok apró részlet (például mintás háttér) egyetlen képként kerül át.
  if (boxes.length <= 40) return boxes;
  const [x, y] = [Math.min(...boxes.map((b) => b.x)), Math.min(...boxes.map((b) => b.y))];
  return [{ x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y }];
}
/** Beszkennelt lap: a felismert sorok helye a háttér színét kapja, a sorok pedig a betűk színét. Ami marad (kép, aláírás), képként kerül át. */
async function scanWithoutText(page, lines) {
  const { canvas, scale } = await draw(page, 200);
  const pen = canvas.getContext('2d');
  const places = lines.map(({ area, size }) => {
    const [x, y] = [Math.max(0, Math.floor((area.x - 0.1 * size) * scale)), Math.max(0, Math.floor((area.y - 0.15 * size) * scale))];
    const [w, h] = [Math.min(canvas.width - x, Math.ceil((area.w + 0.2 * size) * scale)), Math.min(canvas.height - y, Math.ceil((area.h + 0.35 * size) * scale))];
    if (w < 1 || h < 1) return null;
    const part = new OffscreenCanvas(w, h);
    part.getContext('2d').drawImage(canvas, -x, -y);
    const colors = colorsOf(part);
    // A becslésnél lejjebb vagy feljebb nyúló betűszárak (g, y, Á) is tűnjenek el.
    const back = [1, 3, 5].map((at) => parseInt(colors.back.slice(at, at + 2), 16));
    const inked = (row) => {
      if (row < 0 || row >= canvas.height) return false;
      const { data } = pen.getImageData(x, row, w, 1);
      return data.some((value, i) => i % 4 !== 3 && Math.abs(value - back[i % 4]) > 40);
    };
    let [top, bottom] = [y, y + h];
    const most = 0.4 * size * scale;
    while (y - top < most && inked(top)) top--;
    while (bottom - y - h < most && inked(bottom - 1)) bottom++;
    top = Math.max(0, top - 1);
    return { x, y: top, w, h: bottom + 1 - top, ...colors };
  });
  places.forEach((place, i) => {
    if (!place) return;
    pen.fillStyle = place.back;
    pen.fillRect(place.x, place.y, place.w, place.h);
    const dark = [1, 3, 5].every((at) => parseInt(place.ink.slice(at, at + 2), 16) < 90);
    lines[i].ink = dark ? null : place.ink;
  });
  return { canvas, scale };
}
async function picturesOf({ canvas, scale }) {
  const pictures = [];
  for (const { x, y, w, h } of drawingsOn(canvas, scale)) {
    if (Math.max(w, h) < 5 * scale) continue; // szennyeződés, porszem
    const part = new OffscreenCanvas(w, h);
    part.getContext('2d').drawImage(canvas, -x, -y);
    const [png, jpg] = [await encode(part, 'image/png'), await encode(part, 'image/jpeg', 0.88)];
    const [bytes, type] = png.length <= jpg.length * 1.2 ? [png, 'png'] : [jpg, 'jpg'];
    pictures.push({ x: x / scale, y: y / scale, w: w / scale, h: h / scale, bytes, type });
  }
  return pictures;
}

const plain = (paragraphs) => paragraphs.map(({ runs }) => runs.map(({ text }) => text).join('').trimEnd()).join('\r\n');

/**
 * @param format "docx", "txt", "jpg" vagy "png"
 * @returns {Promise<Uint8Array[]>} képeknél laponként egy fájl, különben egy
 */
export async function convert(bytes, format, signal, show) {
  const task = openPdf(bytes);
  try {
    const doc = await task.promise;
    const results = [];
    for (let i = 1; i <= doc.numPages; i++) {
      signal.throwIfAborted();
      show(`Átalakítás: ${i} / ${doc.numPages} oldal`, (i - 1) / doc.numPages);
      const page = await doc.getPage(i);
      if (format === 'jpg' || format === 'png') {
        const { canvas } = await draw(page, 200);
        results.push(await encode(canvas, `image/${format === 'jpg' ? 'jpeg' : 'png'}`, 0.9));
      } else {
        const text = await pdfLines(page, pdfjs.OPS);
        const { width, height } = page.getViewport({ scale: 1 });
        const { fnArray } = await page.getOperatorList();
        let rest = null; // a lap képe szöveg nélkül
        if (format === 'docx') {
          rest = text.hidden ? await scanWithoutText(page, text.lines)
            : await draw(page, 200, { operationsFilter: (at) => !TEXT_OPS.includes(fnArray[at]) });
        }
        const paragraphs = paragraphsOf(linesFor(text), width);
        const pictures = rest ? await picturesOf(rest) : [];
        results.push({ width, height, paragraphs, pictures });
      }
      page.cleanup();
    }
    signal.throwIfAborted();
    if (format === 'docx') return [docx(results)];
    if (format === 'txt') return [new TextEncoder().encode(`\ufeff${results.map(({ paragraphs }) => plain(paragraphs)).join('\r\n\r\n')}\r\n`)];
    return results;
  } finally {
    await task.destroy();
  }
}
