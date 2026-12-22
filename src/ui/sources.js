// A megnyitott fájlok kezelése: beolvasás, jelszó, bélyegképek.
import * as pdfjs from 'pdfjs-dist';
import { covers, skipped, viewMatrix } from '../marks.js';
import { runJob } from './jobs.js';
import { pdfLines } from './lines.js';

pdfjs.GlobalWorkerOptions.workerSrc = 'pdf.worker.mjs';

const COLORS = ['#2f8f74', '#d98e1f', '#4a76c9', '#c2557a', '#8564b8', '#7b8b2e', '#c4603a', '#3c93a8'];
const IMAGE = /\.(jpe?g|png|webp|bmp|gif|avif)$/i;
const THUMB = 420;
export const isImage = (file) => IMAGE.test(file.name) || file.type.startsWith('image/');

/** @type {Array<{name:string,path:string,blob:Blob,password:string,doc:any,count:number,color:string,thumbs:Map}>} */
export const sources = [];

const url = (dir) => new URL(dir, location.href).href;

function hasSignature(bytes) {
  const needle = [...'/ByteRange'].map((c) => c.charCodeAt(0));
  for (let at = bytes.indexOf(needle[0]); at !== -1; at = bytes.indexOf(needle[0], at + 1)) {
    if (needle.every((code, i) => bytes[at + i] === code)) return true;
  }
  return false;
}

export const openPdf = (data) => pdfjs.getDocument({
  data, isEvalSupported: false, enableXfa: false, fontExtraProperties: true,
  cMapUrl: url('cmaps/'), standardFontDataUrl: url('standard_fonts/'), wasmUrl: url('wasm/'), iccUrl: url('iccs/'),
});

/** @returns {Promise<{index:number, signed:boolean}|null>} null, ha a felhasználó kihagyta a jelszót */
export async function addSource(file, askPassword) {
  let bytes = new Uint8Array(await file.arrayBuffer());
  const photo = isImage(file) ? file.photo ?? new Blob([bytes], { type: file.type }) : null; // az eredeti fotó, később is igazítható
  const image = isImage(file);
  if (image) [bytes] = await runJob('image', { blob: new Blob([bytes], { type: file.type }) }).result;
  // Saját másolat kell: az eredeti fájl közben változhat, például ha felülírja a mentés.
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const signed = !image && hasSignature(bytes);

  let password = '';
  let skipped = false;
  const task = openPdf(bytes);
  task.onPassword = async (retry, reason) => {
    const answer = await askPassword(file.name, reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
    if (answer === null) { skipped = true; task.destroy(); return; }
    password = answer;
    retry(answer);
  };
  let doc;
  try {
    doc = await task.promise;
  } catch (error) {
    if (skipped) return null;
    throw error;
  }
  sources.push({
    name: file.name, photo, path: file.origin ?? window.desktop?.pathOf(file) ?? '', blob, password, doc,
    count: doc.numPages, color: COLORS[sources.length % COLORS.length], thumbs: new Map(), texts: new Map(),
  });
  return { index: sources.length - 1, signed };
}

/** Kihagyja a kirajzolásból a megadott sorszámú szövegkiírásokat. */
function without(ops) {
  if (!ops.length) return undefined;
  const gone = new Set(ops);
  let [at, count] = [0, 0];
  let last = -1;
  return (i, { fnArray }) => {
    if (i < at) [at, count] = [0, 0];
    for (; at <= i; at++) if (fnArray[at] === pdfjs.OPS.showText) last = count++;
    return fnArray[i] !== pdfjs.OPS.showText || !gone.has(last);
  };
}

/** A kitöltött mezők átadása a pdf.js-nek; a régi állapot nem maradhat benne, mert visszavonni is lehet. */
const stored = new WeakMap(); // dokumentum → a legutóbb átadott mezők
export function syncForm(doc, form = {}) {
  const storage = doc.annotationStorage;
  for (const id of Object.keys(stored.get(doc) ?? {})) if (!form[id]) storage.remove(id);
  stored.set(doc, form);
  for (const [id, entry] of Object.entries(form)) storage.setValue(id, { ...entry });
}
const formIds = new WeakMap();
let nextForm = 1;
const formKey = (form) => {
  if (!form) return '';
  if (!formIds.has(form)) formIds.set(form, nextForm++);
  return `u${formIds.get(form)}`;
};

/** A lap képe; az átírt sorok (`ops`) nélkül. */
export async function renderPage({ file, number, marks = [], form }, rotation, fit, ops = skipped(marks)) {
  const page = await sources[file].doc.getPage(number);
  const total = (page.rotate + rotation) % 360;
  const base = page.getViewport({ scale: 1, rotation: total });
  const viewport = page.getViewport({ scale: fit(base), rotation: total });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  if (form) syncForm(sources[file].doc, form);
  const annotationMode = form ? pdfjs.AnnotationMode.ENABLE_STORAGE : pdfjs.AnnotationMode.ENABLE;
  await page.render({ canvas, viewport, background: '#fff', operationsFilter: without(ops), annotationMode }).promise;
  page.cleanup();
  return canvas;
}

/** A lap egy kis részlete erős nagyításban, a színek pontos kiolvasásához (forgatás nélkül). */
export async function renderArea({ file, number }, { x, y, w, h }, scale) {
  const page = await sources[file].doc.getPage(number);
  const viewport = page.getViewport({ scale, offsetX: -x * scale, offsetY: -y * scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(w * scale));
  canvas.height = Math.max(1, Math.ceil(h * scale));
  await page.render({ canvas, viewport, background: '#fff' }).promise;
  return canvas;
}

/** A lap részlete egy elforgatott sor irányából nézve; origin a sor kezdőpontja, u, v attól mérve. */
export async function renderAlong(source, { origin: [x, y], angle }, { u, v, w, h }, scale) {
  const page = await sources[source.file].doc.getPage(source.number);
  const [a, b, c, d, e, f] = viewMatrix(angle, await pageSize(source));
  const viewport = page.getViewport({
    scale, rotation: (page.rotate + angle) % 360, offsetX: -(a * x + c * y + e + u) * scale, offsetY: -(b * x + d * y + f + v) * scale,
  });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * scale);
  canvas.height = Math.ceil(h * scale);
  await page.render({ canvas, viewport, background: '#fff' }).promise;
  return canvas;
}

/** A lap mérete pontban, a felhasználói forgatás nélkül. */
export async function pageSize({ file, number }) {
  const { width, height } = (await sources[file].doc.getPage(number)).getViewport({ scale: 1 });
  return { width, height };
}

/** A lap képe a kitakarásokkal és az átírt sorok nélkül, egész képpontokra kifelé kerekítve. */
export async function renderRedacted(page, rotation, fit) {
  const canvas = await renderPage(page, rotation, fit);
  const marks = page.marks ?? [];
  const gone = covers(marks);
  const boxes = [...marks.filter((mark) => mark.type === 'box'), ...gone.filter(({ patch, ops }) => !patch && !ops)];
  if (!boxes.length && !gone.length) return canvas;
  const size = await pageSize(page);
  const [a, b, c, d, e, f] = viewMatrix(rotation, size);
  const scale = canvas.width / (rotation % 180 ? size.height : size.width);
  const paint = canvas.getContext('2d');
  for (const { patch } of gone) {
    if (!patch) continue;
    const image = await createImageBitmap(patch.blob);
    paint.setTransform(scale * a, scale * b, scale * c, scale * d, scale * e, scale * f);
    paint.translate(patch.x, patch.y);
    paint.rotate((-patch.angle * Math.PI) / 180);
    paint.drawImage(image, 0, 0, patch.w, patch.h);
    paint.resetTransform();
  }
  for (const { x, y, w, h, color } of boxes) {
    const xs = [x, x + w].flatMap((px) => [y, y + h].map((py) => (a * px + c * py + e) * scale));
    const ys = [x, x + w].flatMap((px) => [y, y + h].map((py) => (b * px + d * py + f) * scale));
    const [left, top] = [Math.floor(Math.min(...xs)), Math.floor(Math.min(...ys))];
    paint.fillStyle = color;
    paint.fillRect(left, top, Math.ceil(Math.max(...xs)) - left, Math.ceil(Math.max(...ys)) - top);
  }
  return canvas;
}

/** Van-e a lapon űrlapmező vagy megjegyzés, ami eltakarná a rátett jelölést. */
export async function hasWidgets({ file, number }) {
  const annotations = await (await sources[file].doc.getPage(number)).getAnnotations();
  return annotations.some((annotation) => annotation.subtype !== 'Link');
}

export async function viewportOf({ file, number }, rotation, scale) {
  const page = await sources[file].doc.getPage(number);
  return page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });
}
export const textOf = async ({ file, number }) => (await sources[file].doc.getPage(number)).getTextContent();
export const annotationsOf = async ({ file, number }) => (await sources[file].doc.getPage(number)).getAnnotations();
/** Egy belső hivatkozás céllapja (1-től), vagy null. */
export const linkTarget = async ({ file }, dest) => {
  const { doc } = sources[file];
  const place = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
  if (!place) return null;
  return (typeof place[0] === 'number' ? place[0] : await doc.getPageIndex(place[0])) + 1;
};

/** A fájl tartalomjegyzéke sorban: {title, depth, number}, ahol number a céllap (1-től). Egyszer olvassa ki. */
export function outlineOf(file, most) {
  const source = sources[file];
  source.outline ??= (async () => {
    const flat = [];
    const walk = (items, depth) => {
      for (const { title, dest, items: inner } of items ?? []) {
        if (flat.length >= most) return;
        if (dest && title.trim()) flat.push({ title: title.trim(), depth, dest });
        walk(inner, depth + 1);
      }
    };
    walk(await source.doc.getOutline(), 0);
    const numbers = await Promise.all(flat.map(({ dest }) => linkTarget({ file }, dest).catch(() => null)));
    return flat.map(({ title, depth }, i) => ({ title, depth, number: numbers[i] })).filter(({ number }) => number);
  })();
  return source.outline;
}

/** A lapon már meglévő szövegsorok (egyszer kiolvasva). */
export async function pageText({ file, number }) {
  const { texts, doc } = sources[file];
  if (!texts.has(number)) texts.set(number, pdfLines(await doc.getPage(number), pdfjs.OPS));
  return texts.get(number);
}

const IMAGE_OPS = ['paintImageXObject', 'paintInlineImageXObject', 'paintImageMaskXObject'].map((op) => pdfjs.OPS[op]);

/** Szkennelt-e az oldal: nincs rajta szöveg, vagy csak pár betű egy kép mellett (pl. oldalszám-bélyegző). */
export async function isScan({ file, number }) {
  const page = await sources[file].doc.getPage(number);
  const { items } = await page.getTextContent();
  const letters = items.reduce((sum, item) => sum + (item.str?.trim().length ?? 0), 0);
  if (letters === 0 || letters >= 20) return letters === 0;
  const { fnArray } = await page.getOperatorList();
  return fnArray.some((op) => IMAGE_OPS.includes(op));
}

let running = 0;
const queue = [];
function pump() {
  while (running < 3 && queue.length) {
    // Az utoljára kért bélyegkép az, amit a felhasználó éppen néz.
    const job = queue.pop();
    running++;
    job().finally(() => { running--; pump(); });
  }
}

/** Bélyegkép, egyszer kirajzolva; `wanted` jelzi, hogy még látszik-e, mire sorra kerül. */
export function thumbnail(page, wanted) {
  const { thumbs } = sources[page.file];
  const key = [page.number, formKey(page.form), ...skipped(page.marks ?? [])].join();
  if (thumbs.has(key)) return Promise.resolve(thumbs.get(key));
  return new Promise((resolve) => {
    queue.push(async () => {
      if (!thumbs.has(key)) {
        if (!wanted()) return resolve(null);
        try {
          const canvas = await renderPage(page, 0, (v) => THUMB / Math.max(v.width, v.height));
          const blob = await new Promise((done) => canvas.toBlob(done, 'image/webp', 0.85));
          thumbs.set(key, { url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height });
        } catch (error) {
          console.warn('Nem rajzolható oldal', error);
          return resolve(null);
        }
      }
      return resolve(thumbs.get(key));
    });
    pump();
  });
}
