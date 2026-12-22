// Az átírt sor összeállítása: ami nem változott, az betűre pontosan az eredeti marad, az új betűk pedig
// a mellettük álló betű stílusát kapják. Az eredmény (runs) kész helyekkel megy a képernyőre és a PDF-be is.
import { LINE, faceOf } from '../fonts.js';
import { UNDERLINE } from '../marks.js';
import { embedded } from './glyphs.js';
import { measure } from './lines.js';

export const cssFont = ({ font, face }, size) => (
  font ? `${size}px ${font}` : `${face.italic ? 'italic ' : ''}${face.weight} ${size}px Lap-${face.family}`);

/** A sor saját stílusa: ezt mutatja az eszköztár, és ehhez képest számít valami módosításnak. */
export function baseStyle(line, color) {
  const cells = line.chars.filter(({ letter }) => letter.trim()).map(({ cell }) => cell);
  const count = new Map();
  for (const cell of cells) {
    const key = [cell.font, cell.family, cell.bold, cell.italic, cell.size.toFixed(1), cell.color].join();
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  const top = [...count].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const main = cells.find((cell) => [cell.font, cell.family, cell.bold, cell.italic, cell.size.toFixed(1), cell.color].join() === top);
  return {
    family: main.font ? 'eredeti' : main.family, bold: main.bold, italic: main.italic, underline: false,
    color: main.color ?? color, size: Math.round(main.size * 10) / 10,
  };
}

/** Egy kattintásnyi módosítás a szövegben: mely betűk maradtak meg az előzőből. */
export function follow(before, links, after) {
  const [old, now] = [[...before], [...after]];
  let head = 0;
  while (head < old.length && head < now.length && old[head] === now[head]) head++;
  let tail = 0;
  while (tail < old.length - head && tail < now.length - head && old.at(-1 - tail) === now.at(-1 - tail)) tail++;
  return [...links.slice(0, head), ...Array(now.length - head - tail).fill(-1), ...(tail ? links.slice(-tail) : [])];
}

/** Egy cella tényleges kinézete a sorra kért változtatásokkal. */
function looker({ replaces: { base }, ...mark }) {
  const sameFace = mark.family === base.family && mark.bold === base.bold && mark.italic === base.italic;
  const ratio = mark.size / base.size;
  return {
    untouched: sameFace && mark.color === base.color,
    ratio,
    look: (cell) => ({
      font: sameFace ? cell.font : null,
      face: faceOf(sameFace ? cell : {
        family: mark.family === base.family ? cell.family : mark.family,
        bold: mark.bold === base.bold ? cell.bold : mark.bold,
        italic: mark.italic === base.italic ? cell.italic : mark.italic,
        weight: mark.bold === base.bold ? cell.weight : undefined,
      }),
      color: mark.color === base.color ? cell.color ?? base.color : mark.color,
      size: cell.size * ratio, stretch: cell.stretch ?? 1, skew: cell.skew ?? 0, stroke: (cell.stroke ?? 0) * ratio, track: (cell.track ?? 0) * ratio,
    }),
  };
}

/** Egy új betű: a fájl saját betűje, ha van benne ilyen, különben a hasonló beépített. */
function fresh(letter, look) {
  const entry = look.font && embedded.get(look.font);
  const known = entry?.known.get(letter);
  if (known) return { draw: known.char, width: known.width, look };
  if (entry?.codes.has(letter.codePointAt(0))) return { draw: letter, width: measure(letter, cssFont(look, 100)), look };
  const other = { ...look, font: null };
  return { draw: letter, width: measure(letter, cssFont(other, 100)), look: other };
}

const same = (a, b) => ['font', 'color', 'size', 'stretch', 'skew', 'stroke'].every((key) => a[key] === b[key])
  && ['family', 'weight', 'italic'].every((key) => a.face[key] === b.face[key]);

/** Az aktuális szöveg betűi stílusukkal: [{letter, link, cell, whole}] – whole: az eredeti jel egészben megvan. */
export function letters(mark) {
  const { chars } = mark.replaces;
  const text = [...mark.text];
  const list = text.map((letter, i) => {
    const link = mark.links[i];
    if (link < 0) return { letter, link, cell: null, whole: false };
    const { cell, part, parts } = chars[link];
    const whole = Array.from({ length: parts }, (_, k) => mark.links[i - part + k] === link - part + k).every(Boolean);
    return { letter, link, cell, part, parts, whole };
  });
  let last = list.find(({ cell }) => cell)?.cell ?? chars[0].cell;
  for (const item of list) {
    if (item.cell) last = item.cell;
    else item.cell = last;
  }
  return list;
}

/** Van-e a sor saját betűtípusában ilyen betű. */
function missing(letter, { font }) {
  const entry = font && embedded.get(font);
  return Boolean(entry && letter.trim() && !entry.known.has(letter) && !entry.codes.has(letter.codePointAt(0)));
}

/** Ha egy szó valamelyik új betűje hiányzik a fájl betűtípusából, az egész szó a hasonlóval készül, ne legyen vegyes. */
function replacedWords(list, look) {
  const gone = new Set();
  for (let from = 0; from < list.length; from++) {
    if (!list[from].letter.trim()) continue;
    let to = from;
    while (to < list.length && list[to].letter.trim()) to++;
    const word = list.slice(from, to);
    if (word.some(({ letter, whole, cell }) => !whole && missing(letter, look(cell)))) word.forEach((_, k) => gone.add(from + k));
    from = to;
  }
  return gone;
}

/** @returns {{runs, images, bars}} minden a sor alapvonalának kezdőpontjához képest, pontban */
export function compose(mark) {
  const { chars, words = [], base } = mark.replaces;
  const { look, ratio, untouched } = looker(mark);
  const list = letters(mark);
  const spaces = chars.filter(({ letter, cell }) => letter === ' ' && cell.next > cell.u).map(({ cell }) => cell.next - cell.u).sort((a, b) => a - b);
  const space = spaces.length ? spaces[spaces.length >> 1] : null;
  const foreign = replacedWords(list, look);
  const left = chars[0].cell.u;
  const [runs, images, bars] = [[], [], []];
  let [pen, row, before] = [left, 0, null];
  let widest = left;

  const put = (draw, text, x, y, style, hidden) => {
    const last = runs.at(-1);
    if (last && last.y === y && last.hidden === hidden && same(last, style)) { last.draw.push(draw); last.text.push(text); last.xs.push(x); }
    else runs.push({ ...style, hidden, y, draw: [draw], text: [text], xs: [x] });
  };
  const endRow = () => {
    if (mark.underline && widest > left) {
      const size = mark.size;
      bars.push({ x: left, y: row * LINE * mark.size + size * (UNDERLINE.drop - UNDERLINE.thickness), w: widest - left, h: size * UNDERLINE.thickness, color: mark.color });
    }
  };
  let picture = -1; // eddig a betűig az eredeti kép látszik
  for (const [i, { letter, link, cell, part = 0, parts = 1, whole }] of list.entries()) {
    if (letter === '\n') { endRow(); row++; pen = left; widest = left; before = null; continue; }
    const y = row * LINE * mark.size;
    const style = foreign.has(i) ? { ...look(cell), font: null } : look(cell);
    const word = untouched && whole && words.find(({ from, to }) => from === link
      && Array.from({ length: to - from }, (_, k) => mark.links[i + k] === from + k).every(Boolean));
    if (word) {
      const { x, y: top, w, h, blob, url } = word.image;
      images.push({ blob, url, x: pen + (x - cell.u) * ratio, y: y + top * ratio, w: w * ratio, h: h * ratio });
      picture = i + word.to - word.from;
    }
    if (whole) {
      if (part > 0) continue; // az ikerbetű többi része az elsővel együtt kerül a lapra
      const follows = mark.links[i + parts] === link + parts;
      const track = style.track;
      const own = style.font || !cell.font ? cell.width * cell.size * (cell.stretch ?? 1) * ratio + track : null;
      let advance = follows || (!letter.trim() && cell.next > cell.u) ? (cell.next - cell.u) * ratio : own;
      const text = list.slice(i, i + parts).map((item) => item.letter);
      if (cell.font && !style.font) {
        // Az eredeti betűtípus helyett másik: a szélesség is azé.
        text.forEach((value) => { const wide = step(value, style, before); if (value.trim()) put(value, value, pen + wide.kern, y, style, false); pen += wide.advance; before = { letter: value, style }; });
        if (letter.trim()) widest = pen;
        continue;
      }
      if (letter.trim() || !style.font) {
        if (style.font) put(cell.char, text.join(''), pen, y + (cell.v ?? 0) * ratio, style, i < picture);
        else {
          if (!untouched && !cell.font) advance = text.reduce((sum, value, k) => sum + step(value, style, k ? { letter: text[k - 1], style } : before).advance, 0);
          text.forEach((value, k) => put(value, value, pen + (advance * k) / parts, y + (cell.v ?? 0) * ratio, style, i < picture));
        }
      }
      pen += advance;
      before = { letter: text.at(-1), style };
    } else if (letter === ' ' && space !== null) {
      if (!style.font) put(' ', ' ', pen, y, style, false);
      pen += space * ratio;
      before = null;
    } else {
      const wide = step(letter, style, before);
      if (letter.trim() || !wide.look.font) put(wide.draw, letter, pen + wide.kern, y, wide.look, false);
      pen += wide.advance;
      before = { letter, style: wide.look };
    }
    if (letter.trim()) widest = pen;
  }
  endRow();
  return { runs, images, bars };

  function step(letter, style, previous) {
    const { draw, width, look: used } = fresh(letter === '\t' ? ' ' : letter, style);
    // Alávágás csak a beépített betűknél: ott a két betű együtt is megmérhető.
    const pair = previous && !used.font && !previous.style.font && same(previous.style, used) && previous.letter.trim() && letter.trim();
    const css = cssFont(used, 100);
    const kern = pair ? (measure(previous.letter + letter, css) - measure(previous.letter, css) - width) * used.size * used.stretch : 0;
    return { draw, look: used, kern, advance: kern + width * used.size * used.stretch + used.track };
  }
}
