// A lapon már meglévő szövegsorok: hol vannak, mi áll bennük, milyen betűvel.
import { Util } from 'pdfjs-dist';
import { baseline, closestFamily, isTwin } from '../fonts.js';
import { around, toBase } from '../marks.js';
import { embedded, learnFonts, pageGlyphs } from './glyphs.js';

/** Egy sor helyi koordinátái (a sor mentén, illetve arra merőlegesen lefelé) → pont a lapon. */
const along = ([x, y], degrees, u, v) => {
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return [x + u * cos - v * sin, y + u * sin + v * cos];
};

/** A sor betűi egyenként, ha biztosan összeilleszthetők a sor szövegével; különben null. */
function charsOf(line, glyphs, styleOf) {
  const [ox, oy] = line.origin;
  const angle = (line.degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const mine = [];
  for (const glyph of glyphs) {
    if (glyph.hidden || Math.abs(((glyph.turn - line.degrees + 540) % 360) - 180) > 2) continue;
    const [dx, dy] = [glyph.x - ox, glyph.y - oy];
    const [u, v] = [dx * cos + dy * sin, dy * cos - dx * sin];
    if (Math.abs(v) < line.size * 0.45 && u > -0.05 * line.size && u < line.end - 0.02 * line.size) mine.push({ ...glyph, u, v });
  }
  if (!mine.length || mine.some((glyph) => glyph.mirrored)) return null;
  mine.sort((a, b) => a.u - b.u);
  // Ritkított szövegnél a betűk között is nagy a hely: ahhoz képest számít, mi a szóköz.
  const gaps = mine.slice(0, -1).flatMap((glyph, i) => (glyph.text.trim() && mine[i + 1].text.trim() ? mine[i + 1].u - glyph.u - glyph.advance : []));
  const usual = gaps.length > 2 ? Math.max(0, gaps.sort((a, b) => a - b)[gaps.length >> 1]) : 0;
  const loose = usual > 0.03 * line.size ? usual : 0;
  const chars = [];
  mine.forEach((glyph, i) => {
    const text = glyph.text.normalize('NFKC');
    const next = mine[i + 1]?.u ?? glyph.u + glyph.advance;
    const gap = next - glyph.u - glyph.advance;
    const spaced = text.trim() && mine[i + 1]?.text.trim() && gap > loose + 0.15 * line.size;
    const cell = { ...styleOf({ ...glyph, track: glyph.track + loose }), char: glyph.char, u: glyph.u, v: glyph.v, next: spaced ? glyph.u + glyph.advance : next, width: glyph.width };
    // Egy jel több betűt is jelenthet (például az „fi” ikerbetű).
    [...text].forEach((letter, part, all) => chars.push({ letter, cell, part, parts: all.length }));
    if (spaced) chars.push({ letter: ' ', cell: { ...cell, char: '', u: glyph.u + glyph.advance, next, width: gap / line.size }, part: 0, parts: 1 });
  });
  while (chars.length && !chars.at(-1).letter.trim()) chars.pop();
  while (chars.length && !chars[0].letter.trim()) chars.shift();
  const bare = (value) => value.normalize('NFKC').replace(/\s/g, '');
  return bare(chars.map(({ letter }) => letter).join('')) === bare(line.text) ? { chars, ops: new Set(mine.map(({ op }) => op)) } : null;
}

/** Kihagyhatók-e a sor kiírásai a lap kirajzolásából úgy, hogy más szöveg nem tűnik el velük. */
function onlyIts(ops, chars, glyphs) {
  const places = glyphs.filter((glyph) => ops.has(glyph.op) && glyph.text.trim()).length;
  const letters = new Set(chars.filter(({ letter, cell }) => letter.trim() && cell.char).map(({ cell }) => cell));
  return places === letters.size;
}

/**
 * @returns {{lines, hidden}} lines: [{text, x, y, angle, size, family, bold, italic, area, rect, vertical, origin, length, chars?, ops?}],
 *   hidden: láthatatlan szöveg van a lapon, azaz egy korábban felismert szkennelés
 */
export async function pdfLines(page, OPS) {
  const viewport = page.getViewport({ scale: 1 });
  const { items, styles } = await page.getTextContent();
  const operators = await page.getOperatorList(); // a betűtípusok adatait is ez tölti be
  const { fnArray, argsArray } = operators;
  let glyphs = [];
  try {
    glyphs = pageGlyphs(page, operators, OPS, viewport.transform);
    learnFonts(page, glyphs);
  } catch (error) {
    console.warn('A lap betűi nem olvashatók egyenként', error);
  }
  const hidden = fnArray.some((op, i) => op === OPS.setTextRenderingMode && argsArray[i][0] === 3);

  const lines = [];
  for (const item of items) {
    if (!item.str) continue;
    const [a, b, c, d, x, y] = Util.transform(viewport.transform, item.transform);
    const turn = (Math.atan2(b, a) * 180) / Math.PI;
    const degrees = (Math.round(turn / 90) * 90 + 360) % 360;
    if (Math.abs(((turn - degrees + 540) % 360) - 180) > 2) continue; // ferde szöveg, pl. vízjel
    const size = Math.hypot(c, d);
    const width = item.width * viewport.scale * viewport.userUnit;
    if (size < 2) continue;
    const last = lines.at(-1);
    if (last && last.degrees === degrees) {
      // Hol kezdődik ez a darab az előző sorhoz képest?
      const angle = (-degrees * Math.PI) / 180;
      const [dx, dy] = [x - last.origin[0], y - last.origin[1]];
      const u = dx * Math.cos(angle) - dy * Math.sin(angle);
      const v = dx * Math.sin(angle) + dy * Math.cos(angle);
      const gap = u - last.length;
      if (Math.abs(v) < last.size * 0.3 && gap > -last.size * 0.5 && gap < last.size * 1.5 && !(item.str.trim() === '' && width > last.size * 1.5)) {
        if (gap > last.size * 0.15 && !last.text.endsWith(' ') && !item.str.startsWith(' ')) last.text += ' ';
        last.text += item.str;
        last.length = Math.max(last.length, u + width);
        if (item.str.trim()) last.end = last.length;
        if (width > last.widest && item.str.trim()) Object.assign(last, { widest: width, fontName: item.fontName, size });
        continue;
      }
    }
    if (!item.str.trim()) continue;
    lines.push({ text: item.str, origin: [x, y], degrees, size, length: width, end: width, widest: width, fontName: item.fontName });
  }

  const fonts = new Map();
  /** Betűtípus neve → {family, bold, italic, weight}: a hozzá legközelebbi beépített. */
  const looks = (fontName) => {
    if (!fonts.has(fontName)) {
      const font = page.commonObjs.has(fontName) ? page.commonObjs.get(fontName) : {};
      const name = (font.name ?? '').replace(/^[A-Z]{6}\+/, '');
      const semi = /semi|demi|medium/i.test(name) && !/bold/i.test(name.replace(/(semi|demi)[ -]?bold/i, ''));
      fonts.set(fontName, {
        family: closestFamily(name, styles[fontName]?.fontFamily), twin: isTwin(name),
        bold: Boolean(font.bold || font.black) || /bold|black|heavy/i.test(name),
        italic: Boolean(font.italic) || /ital|obli/i.test(name),
        weight: semi ? (/medium/i.test(name) ? 500 : 600) : undefined,
        label: name.replace(/[,-].*|(PS)?MT$/g, '').replace(/([a-z])([A-Z])/g, '$1 $2'),
      });
    }
    return fonts.get(fontName);
  };
  const styleOf = ({ font, size, stretch, skew, color, stroke, track }) => ({
    ...looks(font), font: embedded.get(font) ? font : null, size, stretch, skew: Math.abs(skew) > 0.02 ? skew : 0, color, stroke, track,
  });

  return {
    hidden,
    lines: lines.map((line) => {
      const { text, origin, degrees, size, end, fontName } = line;
      const { family, bold, italic, weight, label } = looks(fontName);
      const [x, y] = along(origin, degrees, 0, -baseline(family) * size);
      const corners = [along(origin, degrees, -0.05 * size, -0.92 * size), along(origin, degrees, end + 0.05 * size, 0.25 * size)];
      const [p, q] = corners.map(([px, py]) => viewport.convertToPdfPoint(px, py));
      const [tail, tip] = [origin, along(origin, degrees, 10, 0)].map(([px, py]) => viewport.convertToPdfPoint(px, py));
      const letters = charsOf(line, glyphs, styleOf);
      const chars = letters?.chars;
      return {
        text: chars ? chars.map(({ letter }) => letter).join('') : text.trimEnd(),
        x, y, angle: (360 - degrees) % 360, size: Math.round(size * 10) / 10, family, bold, italic, weight,
        area: around(...corners),
        rect: [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])],
        vertical: Math.abs(tip[1] - tail[1]) > Math.abs(tip[0] - tail[0]), // álló sor a PDF saját koordinátáiban
        origin, length: end, label: chars?.some(({ cell }) => cell.font) ? label : null, chars,
        ops: chars && onlyIts(letters.ops, chars, glyphs) ? [...letters.ops] : null,
      };
    }),
  };
}

let ruler = null;
/** A szöveg szélessége egységnyi betűmérettel. */
export function measure(text, font) {
  ruler ??= new OffscreenCanvas(1, 1).getContext('2d');
  ruler.font = font;
  return ruler.measureText(text).width / 100;
}

/** A Tesseract eredménye a lap koordinátáiban. `rotation`: ebben az állásban olvastuk el. */
export function ocrLines(blocks, rotation, size, scale) {
  const point = (x, y) => toBase(rotation, size, [x / scale, y / scale]);
  const all = (blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines));
  return all.flatMap((line) => {
    const words = line.words.filter((word) => word.text.trim() && word.confidence > 20);
    if (!words.length) return [];
    const text = words.map((word) => word.text).join(' ');
    const [x0, x1] = [Math.min(...words.map((word) => word.bbox.x0)), Math.max(...words.map((word) => word.bbox.x1))];
    const [y0, y1] = [Math.min(...words.map((word) => word.bbox.y0)), Math.max(...words.map((word) => word.bbox.y1))];
    // A betűméretet a sor szélessége adja meg a legpontosabban, a magasság csak ésszerű határt szab.
    const height = (y1 - y0) / scale;
    const fitted = (x1 - x0) / scale / measure(text, '100px Lap-arimo');
    const letters = Math.max(height * 0.85, Math.min(height * 1.7, fitted));
    const base = Math.min(y1, Math.max(line.baseline.y0, line.baseline.y1)) / scale;
    return [{
      text, angle: rotation, size: Math.round(letters * 10) / 10, family: 'arimo', bold: false, italic: false,
      position: toBase(rotation, size, [x0 / scale, base - baseline('arimo') * letters]),
      origin: toBase(rotation, size, [x0 / scale, base]), length: (x1 - x0) / scale,
      area: around(point(x0 - 0.06 * letters * scale, y0 - 0.08 * letters * scale), point(x1 + 0.06 * letters * scale, y1 + 0.08 * letters * scale)),
      words: words.map((word) => ({
        text: word.text, width: (word.bbox.x1 - word.bbox.x0) / scale,
        at: toBase(rotation, size, [word.bbox.x0 / scale, base]),
        area: around(point(word.bbox.x0, word.bbox.y0), point(word.bbox.x1, word.bbox.y1)),
      })),
    }].map(({ position, ...rest }) => ({ ...rest, x: position[0], y: position[1] }));
  });
}

/** A háttér és a betűk színe a sor kirajzolt képén: a leggyakoribb, illetve az attól legtávolabbi szín. */
export function colorsOf(canvas) {
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const counts = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    const entry = counts.get(key) ?? [0, 0, 0, 0];
    entry[0]++;
    for (let k = 0; k < 3; k++) entry[k + 1] += data[i + k];
    counts.set(key, entry);
  }
  const mean = ([n, ...sums]) => sums.map((sum) => sum / n);
  const back = mean([...counts.values()].reduce((best, entry) => (entry[0] > best[0] ? entry : best)));
  const far = (rgb) => Math.hypot(...rgb.map((value, k) => value - back[k]));
  const seen = [...counts.values()].filter((entry) => entry[0] > 1).map(mean);
  const most = Math.max(0, ...seen.map(far));
  const ink = most < 40 ? [17, 17, 17] : seen.reduce((best, rgb) => (far(rgb) > far(best) ? rgb : best));
  const hex = (rgb) => `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
  return { back: hex(back), ink: hex(ink) };
}
