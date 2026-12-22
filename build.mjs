// A felület és a feldolgozó összeállítása a dist/ mappába.
import { build } from 'esbuild';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';

const modules = 'node_modules';
const ui = 'dist/ui';
await rm('dist', { recursive: true, force: true });
await mkdir(`${ui}/ocr`, { recursive: true });

await build({
  entryPoints: { app: 'src/ui/app.js', engine: 'src/engine/worker.js' },
  outdir: ui, bundle: true, minify: true, format: 'esm', target: 'chrome140',
  external: ['module', 'fs', 'path', 'url', 'crypto', 'node:*'], legalComments: 'none', logLevel: 'warning',
});

const copies = [
  ['src/main.cjs', 'dist/main.cjs'],
  ['src/preload.cjs', 'dist/preload.cjs'],
  ['src/ui/index.html', `${ui}/index.html`],
  ['src/ui/style.css', `${ui}/style.css`],
  [`${modules}/@neslinesli93/qpdf-wasm/dist/qpdf.wasm`, `${ui}/qpdf.wasm`],
  [`${modules}/pdfjs-dist/build/pdf.worker.min.mjs`, `${ui}/pdf.worker.mjs`],
  ...['cmaps', 'standard_fonts', 'iccs'].map((dir) => [`${modules}/pdfjs-dist/${dir}`, `${ui}/${dir}`]),
  ...['jbig2', 'openjpeg', 'qcms_bg'].map((file) => [`${modules}/pdfjs-dist/wasm/${file}.wasm`, `${ui}/wasm/${file}.wasm`]),
  [`${modules}/tesseract.js/dist/worker.min.js`, `${ui}/ocr/worker.js`],
  ...['', '-simd', '-relaxedsimd'].map((kind) => [
    `${modules}/tesseract.js-core/tesseract-core${kind}-lstm.wasm.js`, `${ui}/ocr/tesseract-core${kind}-lstm.wasm.js`,
  ]),
  ...['hun', 'eng'].map((lang) => [
    `${modules}/@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`, `${ui}/ocr/${lang}.traineddata.gz`,
  ]),
];
await Promise.all(copies.map(([from, to]) => cp(from, to, { recursive: true })));

// A felhasznált nyílt forrású csomagok licencei a program mellé kerülnek.
const notices = await Promise.all(
  ['pdfjs-dist', '@cantoo/pdf-lib', 'tesseract.js', 'tesseract.js-core', '@neslinesli93/qpdf-wasm', '@tesseract.js-data/hun'].map(async (name) => {
    const { version, license } = JSON.parse(await readFile(`${modules}/${name}/package.json`, 'utf8'));
    const file = (await readdir(`${modules}/${name}`)).find((entry) => /^licen[cs]e/i.test(entry));
    return `${name} ${version} (${license})\n\n${file ? await readFile(`${modules}/${name}/${file}`, 'utf8') : ''}`;
  }),
);
notices.push('qpdf 12 (Apache-2.0) https://github.com/qpdf/qpdf', 'Tesseract OCR (Apache-2.0) https://github.com/tesseract-ocr/tesseract');
await writeFile('dist/LICENCEK.txt', notices.join(`\n\n${'='.repeat(70)}\n\n`));
