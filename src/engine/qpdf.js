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
 * Az első lap fájlja az alap, így annak könyvjelzői és adatai megmaradnak. `clean` esetén
 * (kitakarásnál) üres az alap: a könyvjelzők, metaadatok, csatolmányok is elárulhatnák a szöveget.
 */
export function assemble(qpdf, files, pages, clean) {
  const order = [...new Set(pages.map((page) => page.file))];
  for (const index of order) qpdf.write(`/in${index}.pdf`, files[index].bytes);

  const password = (index) => (files[index].password ? [`--password=${files[index].password}`] : []);
  const base = clean ? ['--empty'] : ['--decrypt', '--remove-restrictions', ...password(order[0]), `/in${order[0]}.pdf`];
  const args = ['--warning-exit-0', ...base, '--pages'];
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

/**
 * Lapok kiemelése módosításra. `flat`: az űrlapmezők és megjegyzések a lapba égetve, hogy a rájuk tett
 * jelölés ne kerüljön alájuk. `plain`: laponként egyetlen tartalom, a szöveg átírásához.
 */
export function pick(qpdf, file, numbers, { flat, plain }) {
  qpdf.write('/form.pdf', file.bytes);
  const password = file.password ? [`--password=${file.password}`] : [];
  qpdf.run([
    '--warning-exit-0', '--decrypt', '--remove-restrictions', ...password, '/form.pdf',
    ...(flat ? ['--generate-appearances', '--flatten-annotations=all'] : []),
    ...(plain ? ['--coalesce-contents', '--object-streams=disable'] : []),
    '--pages', '.', toRanges(numbers), '--', '/flat.pdf',
  ]);
  const bytes = qpdf.read('/flat.pdf');
  qpdf.remove('/form.pdf');
  qpdf.remove('/flat.pdf');
  return bytes;
}

/** A fájl jelszó és korlátozások nélkül. */
export function decrypt(qpdf, file) {
  qpdf.write('/locked.pdf', file.bytes);
  qpdf.run(['--warning-exit-0', '--decrypt', '--remove-restrictions', ...(file.password ? [`--password=${file.password}`] : []), '/locked.pdf', '/open.pdf']);
  const bytes = qpdf.read('/open.pdf');
  qpdf.remove('/locked.pdf');
  qpdf.remove('/open.pdf');
  return bytes;
}

/** Jelszóval nyitható, 256 bites titkosítású változat. */
export function encrypt(qpdf, bytes, password) {
  qpdf.write('/open.pdf', bytes);
  qpdf.run(['--warning-exit-0', '--encrypt', `--user-password=${password}`, `--owner-password=${password}`, '--bits=256', '--', '/open.pdf', '/locked.pdf']);
  const locked = qpdf.read('/locked.pdf');
  qpdf.remove('/open.pdf');
  qpdf.remove('/locked.pdf');
  return locked;
}

/** Egy réteg-PDF oldalainak ráhelyezése a megadott oldalakra. */
export function overlay(qpdf, layer, numbers) {
  qpdf.write('/layer.pdf', layer);
  qpdf.run([
    '--warning-exit-0', '/built.pdf', '--overlay', '/layer.pdf', `--to=${toRanges(numbers)}`, '--', '/layered.pdf',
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
