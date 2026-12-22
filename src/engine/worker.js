// Háttérszál: egy feladat, utána a szálat leállítjuk, így a memória azonnal felszabadul.
import { assemble, createQpdf, extract, overlay, pick, shrinkStructure } from './qpdf.js';
import { compressImages } from './compress.js';
import { createPdfium, removeText } from './edit.js';
import { imageToPdf } from './images.js';
import { drawMarks, rasterDocument, withoutTrimBoxes } from './marks.js';

const local = (path) => new URL(path, self.location.href).href;
const progress = (label, value) => self.postMessage({ type: 'progress', label, value });

/** A kitakart, az átírt és a megjelölt űrlapos oldalak forrását előkészített másolatra cseréli. */
async function prepare(qpdf, files, pages) {
  const result = pages.map((page) => ({ ...page, covers: page.covers ?? [] }));
  const redirect = (indexes, bytes) => {
    const file = files.push({ bytes }) - 1;
    indexes.forEach((at, i) => { Object.assign(result[at], { file, number: i + 1 }); });
  };
  const where = (test) => pages.flatMap((page, i) => (test(page) ? [i] : []));

  const rasters = where((page) => page.raster);
  if (rasters.length) redirect(rasters, await rasterDocument(rasters.map((i) => ({ blob: pages[i].raster, size: pages[i].size }))));

  let pdfium = null;
  for (const file of files.keys()) {
    for (const flat of [false, true]) {
      const here = (page) => page.file === file && !page.raster && Boolean(page.flatten) === flat;
      const edited = where((page) => here(page) && page.removals?.length);
      if (edited.length) {
        progress('Szöveg átírása…', 0);
        pdfium ??= await createPdfium(await (await fetch(local('pdfium.wasm'))).arrayBuffer());
        const source = pick(qpdf, files[file], edited.map((i) => pages[i].number), { flat, plain: true });
        const { bytes, covered } = await removeText(pdfium, source, edited.map((i) => pages[i].removals));
        redirect(edited, bytes);
        for (const at of covered) result[edited[at]].covers.push(...pages[edited[at]].removals);
      }
      const forms = flat ? where((page) => here(page) && !page.removals?.length) : [];
      if (forms.length) redirect(forms, pick(qpdf, files[file], forms.map((i) => pages[i].number), { flat }));
    }
  }
  return { pages: result, clean: rasters.length > 0 };
}

async function build({ files, pages, compress, ranges, fonts }) {
  progress('Oldalak összeállítása…', 0);
  const qpdf = await createQpdf(() => local('qpdf.wasm'));
  const loaded = [];
  for (const [i, file] of files.entries()) {
    if (file) loaded[i] = { password: file.password, bytes: new Uint8Array(await file.blob.arrayBuffer()) };
  }
  const prepared = await prepare(qpdf, loaded, pages);
  assemble(qpdf, loaded, prepared.pages, prepared.clean);
  loaded.length = 0;

  if (compress) {
    // Ha a képek tömörítése nem nyer, a veszteségmentes változat marad.
    const plain = shrinkStructure(qpdf);
    qpdf.write('/built.pdf', plain);
    try {
      const images = await compressImages(plain, compress, (value) => progress('Képek tömörítése…', value));
      if (images !== plain) {
        qpdf.write('/built.pdf', images);
        const smaller = shrinkStructure(qpdf);
        qpdf.write('/built.pdf', smaller.length < plain.length ? smaller : plain);
      }
    } catch (error) {
      console.warn('A képek tömörítése kimaradt', error);
      qpdf.write('/built.pdf', plain);
    }
  }
  const marked = prepared.pages.flatMap((page, i) => (page.marks?.length || page.covers.length || page.words?.length ? [i] : []));
  if (marked.length) {
    progress('Szövegek és jelölések hozzáadása…', 0);
    const numbers = marked.map((i) => i + 1);
    const plain = await withoutTrimBoxes(qpdf.read('/built.pdf'), numbers);
    if (plain) qpdf.write('/built.pdf', plain);
    overlay(qpdf, await drawMarks(marked.map((i) => prepared.pages[i]), local, fonts), numbers);
  }
  if (!ranges) return [qpdf.read('/built.pdf')];
  return ranges.map(([from, to], i) => {
    progress('Szétszedés…', i / ranges.length);
    return extract(qpdf, from, to);
  });
}

self.onmessage = async ({ data: { type, job } }) => {
  try {
    const result = type === 'image' ? [await imageToPdf(job.blob)] : await build(job);
    self.postMessage({ type: 'done', result }, result.map((bytes) => bytes.buffer));
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error?.message ?? error) });
  }
};
