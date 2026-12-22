// Meglévő szöveg eltávolítása a PDF-ből. A PDFium mondja meg, melyik szövegrész esik a kijelölt sorba,
// mi pedig csak azokat az utasításokat töröljük a lap tartalmából, így minden más bájtra pontosan megmarad.
// Ha ez nem lehetséges, a PDFium írja újra a lapot; ha attól a lap máshogy nézne ki, a sor csak takarást kap.
import { init } from '@embedpdf/pdfium';
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from '@cantoo/pdf-lib';

const TEXT = 1;
const FORM = 5;
const SPACE = 0x20;
const isSpace = (c) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0;
const isDelimiter = (c) => '()<>[]{}/%'.includes(String.fromCharCode(c));

/**
 * A szövegkiíró utasítások helye a lap tartalmában, sorrendben. `chained`: a helyét az előző
 * kiírás vége adja meg, `labels`: a körülötte álló ActualText-címkék helye.
 */
export function showOperators(data) {
  const shows = [];
  const marked = [];
  let at = 0;
  let start = -1; // az aktuális utasítás első operandusa
  let filled = false; // van-e nem üres szöveg az operandusok közt
  let label = null;
  let labelAt = -1;
  let positioned = true;
  const operand = (from, to) => {
    if (start < 0) start = from;
    if (labelAt >= 0) { label = [labelAt, to]; labelAt = -1; }
  };
  while (at < data.length) {
    const c = data[at];
    const from = at;
    if (isSpace(c)) at++;
    else if (c === 0x25) { while (at < data.length && data[at] !== 0x0a && data[at] !== 0x0d) at++; }
    else if (c === 0x28) {
      let depth = 0;
      do {
        if (data[at] === 0x5c) at++;
        else if (data[at] === 0x28) depth++;
        else if (data[at] === 0x29) depth--;
        at++;
      } while (depth && at < data.length);
      if (at - from > 2) filled = true;
      operand(from, at);
    } else if (c === 0x3c && data[at + 1] !== 0x3c) {
      while (at < data.length && data[at] !== 0x3e) at++;
      at++;
      if (at - from > 2) filled = true;
      operand(from, at);
    } else if ((c === 0x3c || c === 0x3e) && data[at + 1] === c) { at += 2; if (start < 0) start = from; }
    else if (c === 0x2f) {
      at++;
      while (at < data.length && !isSpace(data[at]) && !isDelimiter(data[at])) at++;
      if (start < 0) start = from;
      labelAt = String.fromCharCode(...data.subarray(from, at)) === '/ActualText' ? from : -1;
    } else if (isDelimiter(c)) { at++; if (start < 0) start = from; }
    else {
      while (at < data.length && !isSpace(data[at]) && !isDelimiter(data[at])) at++;
      const word = String.fromCharCode(...data.subarray(from, at));
      if (/^[-+.\d]/.test(word) || word === 'true' || word === 'false' || word === 'null') { operand(from, at); continue; }
      if (word === 'BMC' || word === 'BDC') marked.push(label);
      else if (word === 'EMC') marked.pop();
      else if (['BT', 'ET', 'Td', 'TD', 'Tm', 'T*'].includes(word)) positioned = true;
      else if (['Tj', 'TJ', "'", '"'].includes(word)) {
        if (word === "'" || word === '"') positioned = true;
        if (filled) shows.push({ from: start < 0 ? from : start, to: at, word, chained: !positioned, labels: marked.filter(Boolean) });
        positioned = false;
      } else if (word === 'ID') {
        while (at < data.length && !(isSpace(data[at]) && data[at + 1] === 0x45 && data[at + 2] === 0x49
          && (at + 3 >= data.length || isSpace(data[at + 3])))) at++;
        at += 3;
      }
      start = -1;
      filled = false;
      label = null;
      labelAt = -1;
    }
  }
  return shows;
}

/** A megadott sorszámú kiírások törlése helyben; null, ha ezzel más szöveg is elmozdulna. */
export function blank(data, removed) {
  const shows = showOperators(data);
  const out = data.slice();
  for (const [i, show] of shows.entries()) {
    if (!removed.has(i)) continue;
    if (show.word === '"') return null;
    if (shows[i + 1]?.chained && !removed.has(i + 1)) return null;
    out.fill(SPACE, show.from, show.to);
    if (show.word === "'") out.set([0x54, 0x2a], show.from); // T*: a sorváltás megmarad
    for (const [from, to] of show.labels) out.fill(SPACE, from, to);
  }
  return out;
}

function open(pdfium, bytes) {
  const { pdfium: heap } = pdfium;
  const memory = heap.wasmExports.malloc(bytes.length);
  heap.HEAPU8.set(bytes, memory);
  const doc = pdfium.FPDF_LoadMemDocument(memory, bytes.length, '');
  if (!doc) throw new Error('A PDFium nem tudta megnyitni a fájlt');
  return { doc, close: () => { pdfium.FPDF_CloseDocument(doc); heap.wasmExports.free(memory); } };
}

function boundsOf(pdfium, object, memory) {
  if (!pdfium.FPDFPageObj_GetBounds(object, memory, memory + 4, memory + 8, memory + 12)) return null;
  return [...pdfium.pdfium.HEAPF32.subarray(memory / 4, memory / 4 + 4)]; // bal, alsó, jobb, felső
}

/** 'all' | 'part' | null: mennyire esik a szövegrész a törlendő sorba. */
function coverage([left, bottom, right, top], { rect, vertical }) {
  const [l, b, r, t] = rect;
  const along = vertical ? [bottom, top, b, t] : [left, right, l, r];
  const across = vertical ? [left, right, l, r] : [bottom, top, b, t];
  const middle = (across[0] + across[1]) / 2;
  if (middle < across[2] || middle > across[3] || across[1] - across[0] > (across[3] - across[2]) * 1.6) return null;
  const length = along[1] - along[0];
  const overlap = Math.min(along[1], along[3]) - Math.max(along[0], along[2]);
  const share = length > 0.01 ? overlap / length : Number(overlap >= 0);
  if (share < 0.1) return null;
  return share > 0.9 ? 'all' : 'part';
}

/** A lap kicsinyített képe az összehasonlításhoz. */
function picture(pdfium, page) {
  const { pdfium: heap } = pdfium;
  const [pw, ph] = [pdfium.FPDF_GetPageWidthF(page), pdfium.FPDF_GetPageHeightF(page)];
  const scale = 1000 / Math.max(pw, ph);
  const [w, h] = [Math.max(1, Math.round(pw * scale)), Math.max(1, Math.round(ph * scale))];
  const bitmap = pdfium.FPDFBitmap_Create(w, h, 0);
  pdfium.FPDFBitmap_FillRect(bitmap, 0, 0, w, h, 0xffffffff);
  pdfium.FPDF_RenderPageBitmap(bitmap, page, 0, 0, w, h, 0, 1);
  const from = pdfium.FPDFBitmap_GetBuffer(bitmap);
  const pixels = heap.HEAPU8.slice(from, from + w * h * 4);
  pdfium.FPDFBitmap_Destroy(bitmap);
  return { pixels, w, h };
}

/** A sorok helye a kisképen: a PDFium maga számolja át a forgatást és a vágókeretet. */
function areasOn(pdfium, page, lines, { w, h }, memory) {
  const { HEAP32 } = pdfium.pdfium;
  const device = (x, y) => {
    pdfium.FPDF_PageToDevice(page, 0, 0, w, h, 0, x, y, memory, memory + 4);
    return [HEAP32[memory / 4], HEAP32[memory / 4 + 1]];
  };
  return lines.map(({ rect: [l, b, r, t] }) => {
    const [[x1, y1], [x2, y2]] = [device(l, b), device(r, t)];
    return [Math.min(x1, x2) - 5, Math.min(y1, y2) - 5, Math.max(x1, x2) + 5, Math.max(y1, y2) + 5];
  });
}

function sameOutside(before, after, areas) {
  if (before.w !== after.w || before.h !== after.h) return false;
  let different = 0;
  for (let i = 0; i < before.pixels.length; i += 4) {
    const delta = Math.max(...[0, 1, 2].map((k) => Math.abs(before.pixels[i + k] - after.pixels[i + k])));
    if (delta < 12) continue;
    const at = i / 4;
    const [x, y] = [at % before.w, Math.floor(at / before.w)];
    if (!areas.some(([l, t, r, b]) => x >= l && x <= r && y >= t && y <= b)) different++;
  }
  return different < before.w * before.h * 0.0002;
}

export async function createPdfium(wasmBinary) {
  const pdfium = await init({ wasmBinary });
  pdfium.PDFiumExt_Init();
  return pdfium;
}

/**
 * @param bytes egyetlen, összevont tartalmú lapokból álló PDF
 * @param edits laponként a törlendő sorok: [{rect: [bal, alsó, jobb, felső], vertical}]
 * @returns {{bytes, covered: Set<number>}} covered: ezeken a lapokon a régi szöveg csak takarható
 */
export async function removeText(pdfium, bytes, edits) {
  const { pdfium: heap } = pdfium;
  const memory = heap.wasmExports.malloc(32);
  const source = open(pdfium, bytes);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const before = [];
  const rewrite = [];
  for (const [number, lines] of edits.entries()) {
    const page = pdfium.FPDF_LoadPage(source.doc, number);
    const image = picture(pdfium, page);
    before.push({ image, areas: areasOn(pdfium, page, lines, image, memory) });
    const removed = new Set();
    let simple = true;
    let texts = 0;
    for (let i = 0; i < pdfium.FPDFPage_CountObjects(page); i++) {
      const object = pdfium.FPDFPage_GetObject(page, i);
      const type = pdfium.FPDFPageObj_GetType(object);
      if (type !== TEXT && type !== FORM) continue;
      const box = boundsOf(pdfium, object, memory);
      if (type === FORM) {
        // Beágyazott rajzban is lehet a sor (például egy korábbi szövegfelismerés rétegében).
        if (hitsInForm(pdfium, object, lines, memory)) simple = false;
        continue;
      }
      const hits = box ? lines.map((line) => coverage(box, line)) : [];
      if (hits.includes('all')) removed.add(texts);
      else if (hits.includes('part')) simple = false;
      texts++;
    }
    pdfium.FPDF_ClosePage(page);

    const { node } = doc.getPage(number);
    const contents = node.lookup(PDFName.of('Contents'));
    let edited = null;
    if (simple && contents instanceof PDFRawStream) {
      const data = decodePDFRawStream(contents).decode();
      if (showOperators(data).length === texts) edited = blank(data, removed);
    }
    if (edited) node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(edited)));
    else rewrite.push(number);
  }
  source.close();

  let result = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  const covered = new Set();
  if (rewrite.length) result = rewritePages(pdfium, result, edits, rewrite, memory);

  // Ellenőrzés: a törölt sorokon kívül a lapnak ugyanúgy kell kinéznie.
  const check = open(pdfium, result);
  const broken = [];
  for (const [number, { image, areas }] of before.entries()) {
    const page = pdfium.FPDF_LoadPage(check.doc, number);
    if (!page || !sameOutside(image, picture(pdfium, page), areas)) broken.push(number);
    if (page) pdfium.FPDF_ClosePage(page);
  }
  check.close();
  heap.wasmExports.free(memory);
  if (broken.length) {
    // Ezeknél a lapoknál az eredeti marad, a régi sort takarás fedi.
    const target = await PDFDocument.load(result, { updateMetadata: false });
    const original = await PDFDocument.load(bytes, { updateMetadata: false });
    const copies = await target.copyPages(original, broken);
    broken.forEach((number, i) => {
      target.removePage(number);
      target.insertPage(number, copies[i]);
      covered.add(number);
    });
    result = await target.save({ useObjectStreams: false, updateFieldAppearances: false });
  }
  return { bytes: result, covered };
}

/** A beágyazott rajz objektumainak helye a lapon: a rajz mátrixával szorozva. */
function formObjects(pdfium, form, memory) {
  const { HEAPF32 } = pdfium.pdfium;
  pdfium.FPDFPageObj_GetMatrix(form, memory);
  const [a, b, c, d, e, f] = HEAPF32.slice(memory / 4, memory / 4 + 6);
  const list = [];
  for (let i = 0; i < pdfium.FPDFFormObj_CountObjects(form); i++) {
    const object = pdfium.FPDFFormObj_GetObject(form, i);
    if (pdfium.FPDFPageObj_GetType(object) !== TEXT) continue;
    const box = boundsOf(pdfium, object, memory);
    if (!box) continue;
    const xs = [box[0], box[2]].flatMap((x) => [box[1], box[3]].map((y) => a * x + c * y + e));
    const ys = [box[0], box[2]].flatMap((x) => [box[1], box[3]].map((y) => b * x + d * y + f));
    list.push({ object, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
  }
  return list;
}
const hitsInForm = (pdfium, form, lines, memory) => (
  formObjects(pdfium, form, memory).some(({ box }) => lines.some((line) => coverage(box, line))));

function rewritePages(pdfium, bytes, edits, numbers, memory) {
  const { pdfium: heap } = pdfium;
  const file = open(pdfium, bytes);
  for (const number of numbers) {
    const page = pdfium.FPDF_LoadPage(file.doc, number);
    const whole = [];
    const partial = new Set();
    const sort = (box, remove) => edits[number].forEach((line) => {
      const hit = coverage(box, line);
      if (hit === 'all') whole.push(remove);
      else if (hit) partial.add(line);
    });
    for (let i = 0; i < pdfium.FPDFPage_CountObjects(page); i++) {
      const object = pdfium.FPDFPage_GetObject(page, i);
      const type = pdfium.FPDFPageObj_GetType(object);
      if (type === TEXT) {
        const box = boundsOf(pdfium, object, memory);
        if (box) sort(box, () => pdfium.FPDFPage_RemoveObject(page, object));
      } else if (type === FORM) {
        for (const inner of formObjects(pdfium, object, memory)) sort(inner.box, () => pdfium.FPDFFormObj_RemoveObject(object, inner.object));
      }
    }
    new Set(whole).forEach((remove) => remove());
    for (const { rect: [l, b, r, t] } of partial) {
      heap.HEAPF32.set([l, t, r, b], memory / 4);
      pdfium.EPDFText_RedactInRect(page, memory, true, false);
    }
    pdfium.FPDFPage_GenerateContent(page);
    pdfium.FPDF_ClosePage(page);
  }
  const writer = pdfium.PDFiumExt_OpenFileWriter();
  pdfium.PDFiumExt_SaveAsCopy(file.doc, writer);
  const size = pdfium.PDFiumExt_GetFileWriterSize(writer);
  const out = heap.wasmExports.malloc(size);
  pdfium.PDFiumExt_GetFileWriterData(writer, out, size);
  const result = heap.HEAPU8.slice(out, out + size);
  heap.wasmExports.free(out);
  pdfium.PDFiumExt_CloseFileWriter(writer);
  file.close();
  return result;
}
