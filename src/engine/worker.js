// Háttérszál: egy feladat, utána a szálat leállítjuk, így a memória azonnal felszabadul.
import { assemble, createQpdf, decrypt, encrypt, extract, overlay, pick, shrinkStructure } from './qpdf.js';
import { compressImages, squeezeImages } from './compress.js';
import { createPdfium, removeText } from './edit.js';
import { drawFields } from './forms.js';
import { imageToPdf } from './images.js';
import { findPaper, straighten } from './photo.js';
import { fontFile } from '../fonts.js';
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

/** compress: "medium", "small", vagy a legnagyobb megengedett méret bájtban. */
async function build({ files, pages, compress, ranges, fonts, password }) {
  progress('Oldalak összeállítása…', 0);
  const qpdf = await createQpdf(() => local('qpdf.wasm'));
  const loaded = [];
  for (const [i, file] of files.entries()) {
    if (!file) continue;
    loaded[i] = { password: file.password, bytes: new Uint8Array(await file.blob.arrayBuffer()) };
    if (!file.filled) continue;
    try {
      const drawn = await drawFields(decrypt(qpdf, loaded[i]), async () => (await fetch(local(fontFile({ family: 'arimo' })))).arrayBuffer());
      if (drawn) loaded[i] = { bytes: drawn };
    } catch (error) {
      console.warn('A mezők betűtípusa nem ágyazható be', error); // az értékek így is benne vannak
    }
  }
  const prepared = await prepare(qpdf, loaded, pages);
  assemble(qpdf, loaded, prepared.pages, prepared.clean);
  loaded.length = 0;

  const marked = prepared.pages.flatMap((page, i) => (page.marks?.length || page.covers.length || page.words?.length ? [i] : []));
  const numbers = marked.map((i) => i + 1);
  let layer = null;
  /** A jelölések ráhelyezése a /built.pdf-re; ezeket a tömörítés már nem érinti. */
  const finish = async () => {
    if (!marked.length) return;
    progress('Szövegek és jelölések hozzáadása…', 0);
    const plain = await withoutTrimBoxes(qpdf.read('/built.pdf'), numbers);
    if (plain) qpdf.write('/built.pdf', plain);
    layer ??= await drawMarks(marked.map((i) => prepared.pages[i]), local, fonts);
    overlay(qpdf, layer, numbers);
  };
  const size = () => qpdf.read('/built.pdf').length;

  if (!compress) await finish();
  else {
    // Ha a képek tömörítése nem nyer, a veszteségmentes változat marad.
    const plain = shrinkStructure(qpdf);
    const limited = typeof compress === 'number';
    qpdf.write('/built.pdf', plain);
    if (limited) await finish();
    const full = size();
    if (!limited || full > compress) {
      let smallest = plain;
      try {
        // A jelölések mérete és egy kis ráhagyás előre levonva; ha mégis túllépné, még egyszer, szigorúbban.
        let room = limited ? compress * 0.99 - (full - plain.length) : 0;
        for (let round = 0; round < 3; round++) {
          const show = (value) => progress('Képek tömörítése…', value);
          const images = limited ? await squeezeImages(plain, room, show) : await compressImages(plain, compress, show);
          if (images !== plain) {
            qpdf.write('/built.pdf', images);
            const smaller = shrinkStructure(qpdf);
            if (smaller.length < smallest.length) smallest = smaller;
          }
          const over = limited ? smallest.length + (full - plain.length) - compress : 0;
          if (over <= 0 || room < 0) break;
          room -= over * 1.1;
        }
      } catch (error) {
        console.warn('A képek tömörítése kimaradt', error);
      }
      qpdf.write('/built.pdf', smallest);
      await finish();
    }
  }
  const sealed = (bytes) => (password ? encrypt(qpdf, bytes, password) : bytes);
  if (!ranges) return [sealed(qpdf.read('/built.pdf'))];
  return ranges.map(([from, to], i) => {
    progress('Szétszedés…', i / ranges.length);
    return sealed(extract(qpdf, from, to));
  });
}

const jobs = {
  build,
  image: async ({ blob }) => [await imageToPdf(blob)],
  paper: ({ blob }) => findPaper(blob),
  straighten: ({ blob, corners, look, edge }) => straighten(blob, corners, look, edge),
};

self.onmessage = async ({ data: { type, job } }) => {
  try {
    const result = await jobs[type](job);
    const files = Array.isArray(result) ? result.filter((item) => item instanceof Uint8Array) : [];
    self.postMessage({ type: 'done', result }, files.map((bytes) => bytes.buffer));
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error?.message ?? error) });
  }
};
