// A lapon már meglévő szövegsorok: hol vannak, mi áll bennük, milyen betűvel.
import { Util } from 'pdfjs-dist';
import { baseline, closestFamily } from '../fonts.js';
import { around, toBase } from '../marks.js';

/** Egy sor helyi koordinátái (a sor mentén, illetve arra merőlegesen lefelé) → pont a lapon. */
const along = ([x, y], degrees, u, v) => {
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return [x + u * cos - v * sin, y + u * sin + v * cos];
};

/**
 * @returns {{lines, hidden}} lines: [{text, x, y, angle, size, family, bold, italic, area, rect, vertical}],
 *   hidden: láthatatlan szöveg van a lapon, azaz egy korábban felismert szkennelés
 */
export async function pdfLines(page, OPS) {
  const viewport = page.getViewport({ scale: 1 });
  const { items, styles } = await page.getTextContent();
  const { fnArray, argsArray } = await page.getOperatorList(); // a betűtípusok adatait is ez tölti be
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

  return {
    hidden,
    lines: lines.map(({ text, origin, degrees, size, end, fontName }) => {
      const font = page.commonObjs.has(fontName) ? page.commonObjs.get(fontName) : {};
      const name = font.name ?? '';
      const family = closestFamily(name.replace(/^[A-Z]{6}\+/, ''), styles[fontName]?.fontFamily);
      const [x, y] = along(origin, degrees, 0, -baseline(family) * size);
      const corners = [along(origin, degrees, -0.05 * size, -0.92 * size), along(origin, degrees, end + 0.05 * size, 0.25 * size)];
      const [p, q] = corners.map(([px, py]) => viewport.convertToPdfPoint(px, py));
      const [tail, tip] = [origin, along(origin, degrees, 10, 0)].map(([px, py]) => viewport.convertToPdfPoint(px, py));
      return {
        text: text.trimEnd(), x, y, angle: (360 - degrees) % 360, size: Math.round(size * 10) / 10, family,
        bold: Boolean(font.bold || font.black) || /bold|black|heavy|semibold/i.test(name),
        italic: Boolean(font.italic) || /ital|obli/i.test(name),
        area: around(...corners),
        rect: [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])],
        vertical: Math.abs(tip[1] - tail[1]) > Math.abs(tip[0] - tail[0]), // álló sor a PDF saját koordinátáiban
      };
    }),
  };
}

let ruler = null;
export function textWidth(text, { family = 'arimo', bold, italic } = {}) {
  ruler ??= new OffscreenCanvas(1, 1).getContext('2d');
  ruler.font = `${italic ? 'italic ' : ''}${bold ? '700 ' : ''}100px Lap-${family}`;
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
    const fitted = (x1 - x0) / scale / textWidth(text);
    const letters = Math.max(height * 0.85, Math.min(height * 1.7, fitted));
    const base = Math.min(y1, Math.max(line.baseline.y0, line.baseline.y1)) / scale;
    return [{
      text, angle: rotation, size: Math.round(letters * 10) / 10, family: 'arimo', bold: false, italic: false,
      position: toBase(rotation, size, [x0 / scale, base - baseline('arimo') * letters]),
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
