// A felület és a feldolgozó összeállítása a dist/ mappába.
import { build } from 'esbuild';
import subsetFont from 'subset-font';
import { FACES, FAMILIES, UNTOUCHED, faceFile } from './src/fonts.js';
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
  ['src/updater.cjs', 'dist/updater.cjs'],
  ['src/preload.cjs', 'dist/preload.cjs'],
  ['src/ui/index.html', `${ui}/index.html`],
  ['src/ui/style.css', `${ui}/style.css`],
  [`${modules}/@neslinesli93/qpdf-wasm/dist/qpdf.wasm`, `${ui}/qpdf.wasm`],
  [`${modules}/pdfjs-dist/build/pdf.worker.min.mjs`, `${ui}/pdf.worker.mjs`],
  ...['cmaps', 'standard_fonts', 'iccs'].map((dir) => [`${modules}/pdfjs-dist/${dir}`, `${ui}/${dir}`]),
  ...['jbig2', 'openjpeg', 'qcms_bg'].map((file) => [`${modules}/pdfjs-dist/wasm/${file}.wasm`, `${ui}/wasm/${file}.wasm`]),
  [`${modules}/tesseract.js/dist/worker.min.js`, `${ui}/ocr/worker.js`],
  [`${modules}/@embedpdf/pdfium/dist/pdfium.wasm`, `${ui}/pdfium.wasm`],
  ...['', '-simd', '-relaxedsimd'].map((kind) => [
    `${modules}/tesseract.js-core/tesseract-core${kind}-lstm.wasm.js`, `${ui}/ocr/tesseract-core${kind}-lstm.wasm.js`,
  ]),
  ...['hun', 'eng'].map((lang) => [
    `${modules}/@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`, `${ui}/ocr/${lang}.traineddata.gz`,
  ]),
];
await Promise.all(copies.map(([from, to]) => cp(from, to, { recursive: true })));

// Betűtípusok. Az eredeti fájlok együtt nagyon nagyok, ezért ahol szabad, csak a latin betűk maradnak meg.
const range = (from, to) => String.fromCodePoint(...Array.from({ length: to - from + 1 }, (_, i) => from + i));
const LETTERS = `${range(0x20, 0x7e)}${range(0xa0, 0x17f)}ȘșȚțˆ˚˜${range(0x2010, 0x2044)}€™−ﬁﬂ`;
const NAMES = { 400: '400Regular', 500: '500Medium', 600: '600SemiBold', 700: '700Bold' };
await mkdir(`${ui}/fonts`);
for (const face of FACES) {
  const { file } = FAMILIES[face.family];
  const kind = `${NAMES[face.weight]}${face.italic ? '_Italic' : ''}`;
  const bytes = await readFile(`${modules}/@expo-google-fonts/${face.family}/${kind}/${file}_${kind}.ttf`);
  await writeFile(`${ui}/${faceFile(face)}`, UNTOUCHED.includes(face.family) ? bytes : await subsetFont(bytes, LETTERS, { targetFormat: 'sfnt', noLayoutClosure: true }));
}

// A felhasznált nyílt forrású összetevők licencei: a repóban, a programban és a telepítő mellett is.
const text = (file) => readFile(file, 'utf8');
const packages = await Promise.all(
  ['pdfjs-dist', '@cantoo/pdf-lib', '@cantoo/fontkit', '@embedpdf/pdfium', 'fflate', 'tesseract.js', 'tesseract.js-core', '@neslinesli93/qpdf-wasm',
    '@tesseract.js-data/hun', '@tesseract.js-data/eng', 'electron'].map(async (name) => {
    const { version, license } = JSON.parse(await text(`${modules}/${name}/package.json`));
    const file = (await readdir(`${modules}/${name}`)).find((entry) => /^licen[cs]e/i.test(entry));
    return [`${name} ${version} (${license})`, file ? await text(`${modules}/${name}/${file}`) : ''];
  }),
);
const apache = packages.find(([title]) => title.startsWith('pdfjs-dist'))[1];
const fonts = await Promise.all(Object.entries(FAMILIES).map(async ([name, { file }]) => [
  `${file} betűtípus${UNTOUCHED.includes(name) ? '' : ', csak a latin betűkkel'}`, await text(`${modules}/@expo-google-fonts/${name}/LICENSE_FONT`),
]));
const bundled = await Promise.all([
  ['Liberation Sans betűtípus', 'standard_fonts/LICENSE_LIBERATION'], ['Foxit betűtípusok', 'standard_fonts/LICENSE_FOXIT'],
  ['OpenJPEG', 'wasm/LICENSE_OPENJPEG'], ['PDFium JBIG2', 'wasm/LICENSE_JBIG2'], ['QCMS', 'wasm/LICENSE_QCMS'],
  ['CGATS001Compat színprofil', 'iccs/LICENSE'],
].map(async ([title, file]) => [title, await text(`${modules}/pdfjs-dist/${file}`)]));
const notices = [
  ['A PDF Asztal által használt nyílt forrású összetevők licencei',
    'A PDF Asztal saját kódjára a LICENSE fájl vonatkozik (minden jog fenntartva).\nAz alábbi összetevőkre a saját licencük érvényes.'],
  ...packages,
  ['qpdf 12, https://github.com/qpdf/qpdf (Apache-2.0)', apache],
  ['Tesseract OCR, https://github.com/tesseract-ocr/tesseract (Apache-2.0)', apache],
  ['PDFium', await text(`${modules}/@embedpdf/pdfium/LICENSE.pdfium`)],
  ...fonts,
  ...bundled,
  ['Chromium (az Electron része)', 'Az összetevőinek teljes listája és licencei: https://github.com/electron/electron/releases (LICENSES.chromium.html minden kiadás csomagjában).'],
].map(([title, body]) => `${title}\n\n${body.replaceAll('\r\n', '\n').trim()}\n`).join(`\n${'='.repeat(70)}\n\n`);
await writeFile('LICENCEK.txt', notices);
await writeFile(`${ui}/LICENCEK.txt`, notices);
await cp('LICENSE', `${ui}/LICENSE.txt`);
