// A lap sorai → olvasási sorrendbe tett bekezdések, hogy a Wordben folyamatosan szerkeszthető legyen a szöveg.
const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

/** Egy magasságban lévő darabok egy sorba, balról jobbra. */
function rowsOf(pieces) {
  const rows = [];
  for (const piece of [...pieces].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    const same = row && Math.abs(piece.y - row.y) < 0.4 * Math.min(piece.size, row.size)
      && row.pieces.every((other) => piece.x >= other.right - 0.3 * piece.size || piece.right <= other.x + 0.3 * piece.size);
    if (same) row.pieces.push(piece);
    else rows.push({ y: piece.y, size: piece.size, pieces: [piece] });
  }
  for (const row of rows) {
    row.pieces.sort((a, b) => a.x - b.x);
    row.size = Math.max(...row.pieces.map(({ size }) => size));
    row.x = row.pieces[0].x;
    row.right = Math.max(...row.pieces.map(({ right }) => right));
  }
  return rows;
}

const COLUMN_ROWS = 4;
/** Hasábos rész keresése: hosszabb sorok egymás mellett, köztük végig üres sávval. Táblázat nem ilyen, ott rövidek a darabok. */
function columnsIn(rows) {
  let best = null;
  const gaps = new Set(rows.flatMap(({ pieces }) => pieces.slice(1).map(({ x }) => Math.round(x))));
  for (const x of gaps) {
    let run = [];
    const close = () => {
      const sides = [run.flatMap(({ pieces }) => pieces.filter((piece) => piece.right <= x + 1)), run.flatMap(({ pieces }) => pieces.filter((piece) => piece.x >= x - 2))];
      const long = sides.every((side) => side.length >= COLUMN_ROWS && middle(side.map(({ text }) => text.length)) >= 20);
      if (long && (!best || run.length > best.count)) best = { from: rows.indexOf(run[0]), count: run.length, sides };
      run = [];
    };
    for (const row of rows) {
      if (row.pieces.some((piece) => piece.x < x - 2 && piece.right > x + 1)) close();
      else run.push(row);
    }
    close();
  }
  return best;
}

/** @returns {Array<Array>} egymás után olvasandó részek, bennük a sorok */
function regionsOf(pieces) {
  const rows = rowsOf(pieces);
  const columns = columnsIn(rows);
  if (!columns) return rows.length ? [{ rows }] : [];
  const { from, count, sides } = columns;
  const rest = (part) => regionsOf(part.flatMap((row) => row.pieces));
  return [...rest(rows.slice(0, from)), ...sides.flatMap((side) => regionsOf(side).map((region) => ({ ...region, column: true }))), ...rest(rows.slice(from + count))];
}

const BULLET = /^([•◦▪●○■–—*-]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s/i;
/** Egy sor szövegdarabjai, a távolabbi részek között tabulátorral. */
function inline({ pieces }) {
  const runs = [];
  const tabs = [];
  pieces.forEach((piece, i) => {
    if (i) {
      const wide = piece.x - pieces[i - 1].right > 0.7 * piece.size;
      if (wide) tabs.push(piece.x);
      runs.push({ ...piece.runs[0], text: wide ? '\t' : ' ' });
    }
    runs.push(...piece.runs);
  });
  return { runs, tabs };
}

function paragraphsIn({ rows, column }, page) {
  const left = Math.min(...rows.map(({ x }) => x));
  const right = Math.max(...rows.map((row) => row.right));
  const width = right - left;
  const tolerance = Math.max(3, width * 0.015);
  const centered = (row) => row.x - left > 2 * tolerance && (Math.abs((row.x - left) - (right - row.right)) < tolerance
    || (!column && Math.abs(row.x + row.right - page) < 2 * tolerance)); // a szöveghez vagy a laphoz képest középen
  const groups = [];
  for (const row of rows) {
    const group = groups.at(-1);
    const last = group?.at(-1);
    const { text } = row.pieces[0];
    const first = (row.right - row.x) * ((text.split(/\s/)[0].length + 1) / Math.max(1, text.length));
    const joins = last && row.pieces.length === 1 && last.pieces.length === 1 && !BULLET.test(text)
      && Math.abs(row.size - last.size) < 0.12 * row.size
      && row.y - last.y < 1.9 * row.size
      && (group.length < 2 || row.y - last.y < 1.25 * (last.y - group.at(-2).y))
      && Math.abs(row.x - last.x) < (group.length < 2 ? 4 * row.size : 0.6 * row.size)
      && !(centered(row) && centered(last))
      && last.right + first > right - 0.5 * row.size; // a következő szó már nem fért volna ki
    if (joins) group.push(row);
    else groups.push([row]);
  }
  return groups.map((group) => {
    const [head, second] = group;
    const base = second ? Math.min(...group.slice(1).map(({ x }) => x)) : head.x;
    let runs = [];
    let tabs = [];
    group.forEach((row, i) => {
      const line = inline(row);
      if (i) {
        const end = runs.at(-1);
        // Sorvégi elválasztás: a szótag visszakerül a szóhoz.
        if (/\p{L}[-\u00ad]$/u.test(end.text) && /^\p{Ll}/u.test(line.runs[0].text)) runs[runs.length - 1] = { ...end, text: end.text.slice(0, -1) };
        else if (!end.text.endsWith(' ')) runs[runs.length - 1] = { ...end, text: `${end.text} ` };
      } else ({ tabs } = line);
      runs = [...runs, ...line.runs];
    });
    const single = head.pieces.length === 1;
    const full = group.length > 2 && group.slice(0, -1).every((row) => right - row.right < tolerance);
    let align = 'left';
    if (full) align = 'both';
    else if (single && group.every(centered)) align = 'center';
    else if (single && !second && head.x - left > width * 0.45 && right - head.right < tolerance) align = 'right';
    const pitch = second ? (group.at(-1).y - head.y) / (group.length - 1) : head.size * 1.17;
    return {
      runs, tabs, align, size: head.size, pitch, top: head.y + head.size * 0.22 - pitch, bottom: group.at(-1).y + head.size * 0.22,
      left: column || align === 'center' || align === 'right' ? 0 : base, column, right,
      first: align === 'center' || align === 'right' ? 0 : head.x - base, single: !second, center: (head.x + head.right) / 2,
    };
  });
}

/** Meghívó, jegy, plakát: a feliratok nem sorokba rendezettek, egymás mellett más-más magasságban vannak. */
const isFree = (rows) => rows.filter((row, i) => {
  const last = rows[i - 1];
  return last && row.y - last.y < 1.1 * row.size && (row.x >= last.right || row.right <= last.x);
}).length > 1;
/** Ilyenkor minden felirat a saját helyére kerül; az egymás alatti, összetartozó sorok együtt. */
function framesOf(pieces) {
  const groups = [];
  for (const piece of [...pieces].sort((a, b) => a.y - b.y)) {
    const group = groups.find((other) => {
      const last = other.at(-1);
      const together = Math.abs(piece.x - last.x) < 2 || Math.abs(piece.x + piece.right - last.x - last.right) < 5;
      return together && Math.abs(piece.size - last.size) < 0.12 * piece.size && piece.y - last.y > 0.8 * piece.size && piece.y - last.y < 1.7 * piece.size;
    });
    if (group) group.push(piece);
    else groups.push([piece]);
  }
  return groups.map((group) => {
    const [head] = group;
    const pitch = group.length > 1 ? (group.at(-1).y - head.y) / (group.length - 1) : head.size * 1.17;
    const [left, right] = [Math.min(...group.map(({ x }) => x)), Math.max(...group.map((piece) => piece.right))];
    return {
      runs: group.flatMap(({ runs }, i) => (i ? [{ ...runs[0], text: '\n' }, ...runs] : runs)), tabs: [], frame: true, size: head.size, pitch,
      align: group.length > 1 && group.some(({ x }) => x - left > 2) ? 'center' : 'left', left, right, first: 0, top: head.y + head.size * 0.22 - pitch, bottom: group.at(-1).y + head.size * 0.22,
    };
  });
}

/**
 * @param lines [{text, x, y, right, size, runs}] vízszintes sorok; y az alapvonal
 * @param page a lap szélessége
 * @returns bekezdések olvasási sorrendben; a méretek pontban, `left` a lap szélétől
 */
export function paragraphsOf(lines, page) {
  const regions = regionsOf(lines);
  return regions.some(({ rows }) => isFree(rows)) ? framesOf(lines) : regions.flatMap((region) => paragraphsIn(region, page));
}
