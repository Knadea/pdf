// Háttérszál: egy feladat, utána a szálat leállítjuk, így a memória azonnal felszabadul.
import { assemble, createQpdf, extract, flatten, joinLayers, overlay, shrinkStructure } from './qpdf.js';
import { compressImages } from './compress.js';
import { imageToPdf } from './images.js';
import { drawMarks, rasterDocument, withoutTrimBoxes } from './marks.js';

const local = (path) => new URL(path, self.location.href).href;
const progress = (label, value) => self.postMessage({ type: 'progress', label, value });

/** A kitakart és a megjelölt űrlapos oldalak forrását előkészített másolatra cseréli. */
async function prepare(qpdf, files, pages) {
  const result = [...pages];
  const redirect = (indexes, bytes) => {
    const file = files.push({ bytes }) - 1;
    indexes.forEach((at, i) => { result[at] = { ...pages[at], file, number: i + 1 }; });
  };
  const where = (test) => pages.flatMap((page, i) => (test(page) ? [i] : []));

  const rasters = where((page) => page.raster);
  if (rasters.length) redirect(rasters, await rasterDocument(rasters.map((i) => ({ blob: pages[i].raster, size: pages[i].size }))));
  for (const file of files.keys()) {
    const forms = where((page) => page.file === file && page.flatten && !page.raster);
    if (forms.length) redirect(forms, flatten(qpdf, files[file], forms.map((i) => pages[i].number)));
  }
  return { pages: result, clean: rasters.length > 0 };
}

async function build({ files, pages, compress, layers, ranges }) {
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
  const marked = pages.flatMap((page, i) => (page.marks?.length ? [i] : []));
  if (layers?.length || marked.length) {
    progress('Szövegek és jelölések hozzáadása…', 0);
    const texts = layers?.map((layer) => layer.page) ?? [];
    const plain = await withoutTrimBoxes(qpdf.read('/built.pdf'), new Set([...texts, ...marked.map((i) => i + 1)]));
    if (plain) qpdf.write('/built.pdf', plain);
    if (texts.length) overlay(qpdf, joinLayers(qpdf, layers.map((layer) => layer.pdf)), texts);
    if (marked.length) {
      const layer = await drawMarks(marked.map((i) => pages[i]), local('standard_fonts/LiberationSans-Regular.ttf'));
      overlay(qpdf, layer, marked.map((i) => i + 1));
    }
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
