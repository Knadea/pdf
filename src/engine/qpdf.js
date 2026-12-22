import createModule from '@neslinesli93/qpdf-wasm';

/** Tömör oldaltartomány a qpdf számára: [1,2,3,7] → "1-3,7". A sorrend megmarad. */
export function toRanges(numbers) {
  const parts = [];
  for (let i = 0; i < numbers.length;) {
    let j = i;
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j] + 1) j++;
    parts.push(i === j ? `${numbers[i]}` : `${numbers[i]}-${numbers[j]}`);
    i = j + 1;
  }
  return parts.join(',');
}

export async function createQpdf(locateFile) {
  let messages = [];
  const module = await createModule({
    locateFile, noInitialRun: true,
    print: () => {}, printErr: (line) => messages.push(line),
  });
  const { FS } = module;
  return {
    write: (name, bytes) => FS.writeFile(name, bytes),
    read: (name) => FS.readFile(name),
    remove: (name) => FS.unlink(name),
    run(args) {
      messages = [];
      // Soronként egy argumentum fájlból: több ezer oldalnál sem ütközünk hosszkorlátba.
      FS.writeFile('/args', args.join('\n'));
      const code = module.callMain(['@/args']);
      // 3 = sikerült, de figyelmeztetéssel (pl. kissé sérült, javított fájl)
      if (code !== 0 && code !== 3) throw new Error(`qpdf ${code}: ${messages.join(' | ')}`);
    },
  };
}

/**
 * Az összeállított lapsorrend egyetlen PDF-be írása (/built.pdf).
 * Az első lap fájlja az alap, így annak könyvjelzői és adatai megmaradnak.
 */
export function assemble(qpdf, files, pages) {
  const order = [...new Set(pages.map((page) => page.file))];
  for (const index of order) qpdf.write(`/in${index}.pdf`, files[index].bytes);

  const password = (index) => (files[index].password ? [`--password=${files[index].password}`] : []);
  const args = ['--warning-exit-0', '--decrypt', '--remove-restrictions', ...password(order[0]), `/in${order[0]}.pdf`, '--pages'];
  for (let i = 0; i < pages.length;) {
    let j = i;
    while (j < pages.length && pages[j].file === pages[i].file) j++;
    const { file } = pages[i];
    args.push(`/in${file}.pdf`, ...password(file), toRanges(pages.slice(i, j).map((page) => page.number)));
    i = j;
  }
  args.push('--');
  for (const angle of [90, 180, 270]) {
    const rotated = pages.flatMap((page, i) => (page.rotation === angle ? [i + 1] : []));
    if (rotated.length) args.push(`--rotate=+${angle}:${toRanges(rotated)}`);
  }
  args.push('--object-streams=generate', '/built.pdf');
  qpdf.run(args);
  for (const index of order) qpdf.remove(`/in${index}.pdf`);
}

/** Láthatatlan szövegréteg ráhelyezése a felismert oldalakra. */
export function addTextLayer(qpdf, layers) {
  layers.forEach((layer, i) => qpdf.write(`/ocr${i}.pdf`, layer.pdf));
  qpdf.run(['--empty', '--pages', ...layers.flatMap((_, i) => [`/ocr${i}.pdf`, '1']), '--', '/layer.pdf']);
  layers.forEach((_, i) => qpdf.remove(`/ocr${i}.pdf`));
  qpdf.run([
    '--warning-exit-0', '/built.pdf', '--overlay', '/layer.pdf',
    `--to=${toRanges(layers.map((layer) => layer.page))}`, '--', '/layered.pdf',
  ]);
  qpdf.remove('/layer.pdf');
  qpdf.write('/built.pdf', qpdf.read('/layered.pdf'));
  qpdf.remove('/layered.pdf');
}

const SMALL = ['--object-streams=generate', '--recompress-flate', '--compression-level=9'];

export function shrinkStructure(qpdf) {
  qpdf.run(['--warning-exit-0', ...SMALL, '--remove-unreferenced-resources=yes', '/built.pdf', '/small.pdf']);
  const bytes = qpdf.read('/small.pdf');
  qpdf.remove('/small.pdf');
  return bytes;
}

export function extract(qpdf, from, to) {
  qpdf.run([
    '--warning-exit-0', '--empty', '--pages', '/built.pdf', `${from}-${to}`, '--',
    '--object-streams=generate', '/part.pdf',
  ]);
  const bytes = qpdf.read('/part.pdf');
  qpdf.remove('/part.pdf');
  return bytes;
}
