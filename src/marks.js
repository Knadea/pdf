// Az oldalra tett jelölések közös geometriája (felület és PDF-írás is ezt használja).
// Minden koordináta pontban értendő, a felhasználói forgatás előtti lapon, a bal felső saroktól lefelé.
//   text: {x, y, size, color, text, angle, family, bold, italic, underline, replaces?}
//         replaces: az átírt eredeti sor {x, y, w, h, color, rect, vertical, scan, line?}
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

function shape(mark) {
  const { x, y, color } = mark;
  if (mark.type === 'box') return rect(mark, color);
  if (mark.type === 'mark') return rect(mark, HIGHLIGHT.color, `fill-opacity="${HIGHLIGHT.opacity}"`);
  if (mark.type === 'pen') {
    return `<polyline points="${mark.points.join(' ')}" fill="none" stroke="${color}" stroke-width="${mark.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  const lines = mark.text.split('\n').map((line, i) => (
    `<text xml:space="preserve" x="0" y="${mark.size * (baseline(mark.family) + i * LINE)}">${escape(line)}</text>`)).join('');
  return `<g class="letters" transform="translate(${x} ${y}) rotate(${-mark.angle})" font-family="Lap-${mark.family}" font-size="${mark.size}" ${
    mark.bold ? 'font-weight="700"' : ''} ${mark.italic ? 'font-style="italic"' : ''} ${mark.underline ? 'text-decoration="underline"' : ''} fill="${color}">${lines}</g>`;
}

/** A kitakarás mindig alul van: rá lehet írni, és a mentett fájlban is így lesz. */
export const layered = (marks) => [...marks].sort((a, b) => (b.type === 'box') - (a.type === 'box'));
/** Az átírt sorok helye, amit a háttér színével kell befedni. */
export const covers = (marks) => marks.flatMap((mark) => (mark.replaces ? [mark.replaces] : []));

export function marksToSvg(marks) {
  const [boxes, rest] = [marks.filter((mark) => mark.type === 'box'), marks.filter((mark) => mark.type !== 'box')];
  const draw = (mark) => `<g data-mark="${mark.id}">${shape(mark)}</g>`;
  return [...boxes.map(draw), ...covers(marks).map((cover) => rect(cover, cover.color)), ...rest.map(draw)].join('');
}

export function moved(mark, dx, dy) {
  if (mark.type === 'pen') return { ...mark, points: mark.points.map(([x, y]) => [x + dx, y + dy]) };
  return { ...mark, x: mark.x + dx, y: mark.y + dy };
}
