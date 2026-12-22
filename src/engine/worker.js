// Háttérszál: egy feladat, utána a szálat leállítjuk, így a memória azonnal felszabadul.
import { addTextLayer, assemble, createQpdf, extract, shrinkStructure } from './qpdf.js';
import { compressImages } from './compress.js';
import { imageToPdf } from './images.js';

const progress = (label, value) => self.postMessage({ type: 'progress', label, value });

async function build({ files, pages, compress, layers, ranges }) {
  progress('Oldalak összeállítása…', 0);
  const qpdf = await createQpdf(() => new URL('./qpdf.wasm', self.location.href).href);
  const loaded = [];
  for (const [i, file] of files.entries()) {
    if (file) loaded[i] = { password: file.password, bytes: new Uint8Array(await file.blob.arrayBuffer()) };
  }
  assemble(qpdf, loaded, pages);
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
  if (layers?.length) {
    progress('Szövegréteg hozzáadása…', 0);
    addTextLayer(qpdf, layers);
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
