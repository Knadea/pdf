// Az oldalra tett jelölések közös geometriája (felület és PDF-írás is ezt használja).
// Minden koordináta pontban értendő, a felhasználói forgatás előtti lapon, a bal felső saroktól lefelé.
//   text: {x, y, size, color, text, angle, family, bold, italic, underline} – x, y a szövegdoboz sarka
//         stamp: oldalszám vagy vízjel beállítása (ui/stamps.js); opacity: átlátszóság, ha nem teljes
//   átírt sor: még {replaces, links, runs, images, bars} – itt x, y az első alapvonal kezdőpontja
//         replaces: az eredeti sor {x, y, w, h, color, rect, vertical, scan, line, text, base, chars, words, patch?, ops?}
//         links: a szöveg betűi hányadik eredeti betűk (-1: új); runs, images, bars: kész rajz (compose.js)
//         patch: a betűk helyén a háttér képe; ops: a lap ezen szövegkiírásai maradnak ki a rajzolásból
//   box: {x, y, w, h, color}   mark: {x, y, w, h}   pen: {points: [[x, y]…], color, width}
import { LINE, baseline } from './fonts.js';

export const HIGHLIGHT = { color: '#ffd900', opacity: 0.4 };
export const UNDERLINE = { drop: 0.13, thickness: 0.07 };

/** A lap → nézet mátrix (SVG/canvas sorrendben) a felhasználói forgatáshoz. */
export function viewMatrix(rotation, { width, height }) {
  if (rotation === 90) return [0, 1, -1, 0, height, 0];
  if (rotation === 180) return [-1, 0, 0, -1, width, height];
  if (rotation === 270) return [0, -1, 1, 0, 0, width];
  return [1, 0, 0, 1, 0, 0];
}

export const viewSize = (rotation, { width, height }) => (rotation % 180 ? { width: height, height: width } : { width, height });

/** Nézetbeli pont → lap. */
export function toBase(rotation, size, [x, y]) {
  const [a, b, c, d, e, f] = viewMatrix(rotation, size);
  return [a * (x - e) + b * (y - f), c * (x - e) + d * (y - f)];
}

/** Két sarokpont köré írt téglalap. */
export function around([x1, y1], [x2, y2]) {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

export const overlaps = (a, b, gap = 0) => (
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap);

const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rect = ({ x, y, w, h }, fill, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" ${extra}/>`;

const placed = (x, y, angle, content) => `<g transform="translate(${x} ${y}) rotate(${-angle})">${content}</g>`;
const picture = ({ url, x, y, w, h }) => `<image href="${url}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none"/>`;

/** Az átírt sor kész rajza, minden betű a saját helyén. */
function rewritten({ x, y, angle, runs, images, bars }) {
  const texts = runs.filter((run) => !run.hidden).map((run) => {
    const { face, font, size, stretch, skew, stroke, color } = run;
    const letters = run.draw.map((letter, i) => [letter, run.xs[i] / stretch]).filter(([letter]) => letter.trim());
    const look = font ? `font-family="${font}"` : `font-family="Lap-${face.family}" font-weight="${face.weight}" ${face.italic ? 'font-style="italic"' : ''}`;
    return `<text transform="matrix(${stretch} 0 ${-skew} 1 0 ${run.y})" ${look} font-size="${size}" fill="${color}" ${
      stroke ? `style="stroke:${color};stroke-width:${stroke}"` : ''} x="${letters.map(([, at]) => at).join(' ')}">${escape(letters.map(([letter]) => letter).join(''))}</text>`;
  });
  return placed(x, y, angle, `<g class="letters">${images.map(picture).join('')}${texts.join('')}${bars.map((bar) => rect(bar, bar.color)).join('')}</g>`);
}

/** Az eredeti sor eltüntetése: a háttér képével, vagy ha a lap már nélküle van kirajzolva, sehogy. */
function hiding(cover) {
  if (cover.patch) return placed(cover.patch.x, cover.patch.y, cover.patch.angle, picture({ ...cover.patch, x: 0, y: 0 }));
  return cover.ops ? '' : rect(cover, cover.color);
}

function shape(mark) {
  const { x, y, color } = mark;
  if (mark.type === 'box') return rect(mark, color);
  if (mark.type === 'mark') return rect(mark, HIGHLIGHT.color, `fill-opacity="${HIGHLIGHT.opacity}"`);
  if (mark.type === 'pen') {
    return `<polyline points="${mark.points.join(' ')}" fill="none" stroke="${color}" stroke-width="${mark.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  if (mark.runs) return rewritten(mark);
  const lines = mark.text.split('\n').map((line, i) => (
    `<text xml:space="preserve" x="0" y="${mark.size * (baseline(mark.family) + i * LINE)}">${escape(line)}</text>`)).join('');
  return `<g class="letters" transform="translate(${x} ${y}) rotate(${-mark.angle})" font-family="Lap-${mark.family}" font-size="${mark.size}" ${
    mark.bold ? 'font-weight="700"' : ''} ${mark.italic ? 'font-style="italic"' : ''} ${mark.underline ? 'text-decoration="underline"' : ''} ${mark.opacity ? `fill-opacity="${mark.opacity}"` : ''} fill="${color}">${lines}</g>`;
}

/** A kitakarás mindig alul van: rá lehet írni, és a mentett fájlban is így lesz. */
export const layered = (marks) => [...marks].sort((a, b) => (b.type === 'box') - (a.type === 'box'));
/** Az átírt eredeti sorok. */
export const covers = (marks) => marks.flatMap((mark) => (mark.replaces ? [mark.replaces] : []));
/** A lap mely szövegkiírásai nem kellenek, mert át vannak írva. */
export const skipped = (marks) => covers(marks).flatMap(({ ops }) => ops ?? []).sort((a, b) => a - b);

export function marksToSvg(marks) {
  const [boxes, rest] = [marks.filter((mark) => mark.type === 'box'), marks.filter((mark) => mark.type !== 'box')];
  const draw = (mark) => `<g data-mark="${mark.id}">${shape(mark)}</g>`;
  return [...boxes.map(draw), `<g pointer-events="none">${covers(marks).map(hiding).join('')}</g>`, ...rest.map(draw)].join('');
}

export function moved(mark, dx, dy) {
  if (mark.type === 'pen') return { ...mark, points: mark.points.map(([x, y]) => [x + dx, y + dy]) };
  return { ...mark, x: mark.x + dx, y: mark.y + dy };
}
