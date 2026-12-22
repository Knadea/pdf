// Szövegfelismerés: a beszkennelt lapok sorai kereshetővé, másolhatóvá és átírhatóvá válnak.
import Tesseract from 'tesseract.js';
import { ocrLines } from './lines.js';
import { isScan, pageSize, renderRedacted } from './sources.js';

const DPI = 300;
const MAX_EDGE = 4200;
const url = (path) => new URL(path, location.href).href;

/** @returns {Promise<{found: Map, skipped: number}>} found: lapazonosító → {lines}; skipped: ezeken már volt szöveg */
export async function recognize(pages, signal, onProgress) {
  onProgress('Beszkennelt oldalak keresése…', 0);
  const todo = [];
  for (const page of pages) {
    signal.throwIfAborted();
    // A kitakart oldal képként kerül a fájlba, ezért azt is fel kell ismerni.
    if (page.marks?.some((mark) => mark.type === 'box') || await isScan(page)) todo.push(page);
  }
  const found = new Map();
  const skipped = pages.length - todo.length;
  if (!todo.length) return { found, skipped };

  await document.fonts.load('100px Lap-arimo'); // a sorok méretének becsléséhez
  const workers = [];
  const stop = () => workers.forEach((worker) => worker.terminate());
  signal.addEventListener('abort', stop, { once: true });
  const aborted = new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  aborted.catch(() => {});

  const count = Math.min(todo.length, 4, Math.max(1, Math.floor(navigator.hardwareConcurrency / 2)));
  let next = 0;
  const report = () => onProgress(`Szövegfelismerés: ${found.size} / ${todo.length} oldal kész`, found.size / todo.length);
  report();
  const work = async () => {
    const worker = await Tesseract.createWorker(['hun', 'eng'], 1, {
      workerPath: url('ocr/worker.js'), corePath: url('ocr'), langPath: url('ocr'),
      workerBlobURL: false, cacheMethod: 'none', gzip: true,
    });
    workers.push(worker);
    while (next < todo.length) {
      signal.throwIfAborted();
      const page = todo[next++];
      let scale = 1;
      const canvas = await renderRedacted(page, page.rotation, (v) => {
        scale = Math.min(DPI / 72, MAX_EDGE / Math.max(v.width, v.height));
        return scale;
      });
      await worker.setParameters({ user_defined_dpi: String(Math.round(scale * 72)) });
      const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
      canvas.width = canvas.height = 0;
      found.set(page.id, { lines: ocrLines(data.blocks, page.rotation, await pageSize(page), scale) });
      report();
    }
  };
  try {
    await Promise.race([Promise.all(Array.from({ length: count }, work)), aborted]);
  } finally {
    stop();
  }
  return { found, skipped };
}
