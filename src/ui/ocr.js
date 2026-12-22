// Szövegfelismerés: oldalanként egy láthatatlan szövegréteget tartalmazó PDF készül.
import Tesseract from 'tesseract.js';
import { isScan, renderRedacted } from './sources.js';

const DPI = 300;
const MAX_EDGE = 4200;

const url = (path) => new URL(path, location.href).href;

export async function recognize(pages, signal, onProgress) {
  onProgress('Beszkennelt oldalak keresése…', 0);
  const todo = [];
  for (const [i, page] of pages.entries()) {
    signal.throwIfAborted();
    // A kitakart oldal képként kerül a fájlba, ezért azt is fel kell ismerni.
    if (page.marks?.some((mark) => mark.type === 'box') || await isScan(page)) todo.push({ page, position: i + 1 });
  }
  if (!todo.length) return [];

  const layers = [];
  const workers = [];
  const stop = () => workers.forEach((worker) => worker.terminate());
  signal.addEventListener('abort', stop, { once: true });
  const aborted = new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  aborted.catch(() => {});

  const count = Math.min(todo.length, 4, Math.max(1, Math.floor(navigator.hardwareConcurrency / 2)));
  let next = 0;
  let done = 0;
  const report = () => onProgress(`Szövegfelismerés: ${done} / ${todo.length} oldal kész`, done / todo.length);
  report();
  const work = async () => {
    const worker = await Tesseract.createWorker(['hun', 'eng'], 1, {
      workerPath: url('ocr/worker.js'), corePath: url('ocr'), langPath: url('ocr'),
      workerBlobURL: false, cacheMethod: 'none', gzip: true,
    });
    workers.push(worker);
    while (next < todo.length) {
      signal.throwIfAborted();
      const { page, position } = todo[next++];
      let scale = 1;
      const canvas = await renderRedacted(page, page.rotation, (v) => {
        scale = Math.min(DPI / 72, MAX_EDGE / Math.max(v.width, v.height));
        return scale;
      });
      // A pontos felbontás kell ahhoz, hogy a szövegréteg mérete egyezzen a lapéval.
      await worker.setParameters({ user_defined_dpi: String(Math.round(scale * 72)) });
      const { data } = await worker.recognize(canvas, { pdfTextOnly: true }, { text: true, pdf: true });
      canvas.width = canvas.height = 0;
      if (data.text.trim()) layers.push({ page: position, pdf: new Uint8Array(data.pdf) });
      done++;
      report();
    }
  };
  try {
    await Promise.race([Promise.all(Array.from({ length: count }, work)), aborted]);
  } finally {
    stop();
  }
  return layers.sort((a, b) => a.page - b.page);
}
