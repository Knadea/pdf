// Az oldalra tett jelölések közös geometriája (felület és PDF-írás is ezt használja).
// Minden koordináta pontban értendő, a felhasználói forgatás előtti lapon, a bal felső saroktól lefelé.
//   text: {x, y, size, color, text, angle}   box: {x, y, w, h, color}
//   mark: {x, y, w, h}                       pen: {points: [[x, y]…], color, width}

export const ASCENT = 0.905; // Liberation Sans
export const LINE = 1.2;
export const HIGHLIGHT = { color: '#ffd900', opacity: 0.4 };

/** A lap → nézet mátrix (SVG/canvas sorrendben) a felhasználói forgatáshoz. */
export function viewMatrix(rotation, { width, height }) {
  if (rotation === 90) return [0, 1, -1, 0, height, 0];
  if (rotation === 180) return [-1, 0, 0, -1, width, height];
  if (rotation === 270) return [0, -1, 1, 0, 0, width];
  return [1, 0, 0, 1, 0, 0];
}

export const viewSize = (rotation, { width, height }) => (rotation % 180 ? { width: height, height: width } : { width, height });

const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function shape(mark) {
  const { x, y, w, h, color } = mark;
  if (mark.type === 'box') return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}"/>`;
  if (mark.type === 'mark') {
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${HIGHLIGHT.color}" fill-opacity="${HIGHLIGHT.opacity}"/>`;
  }
  if (mark.type === 'pen') {
    return `<polyline points="${mark.points.join(' ')}" fill="none" stroke="${color}" stroke-width="${mark.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  const lines = mark.text.split('\n').map((line, i) => (
    `<text xml:space="preserve" x="0" y="${mark.size * (ASCENT + i * LINE)}">${escape(line)}</text>`)).join('');
  return `<g transform="translate(${x} ${y}) rotate(${-mark.angle})" font-family="Lap" font-size="${mark.size}" fill="${color}">${lines}</g>`;
}

/** A kitakarás mindig alul van: rá lehet írni, és a mentett fájlban is így lesz. */
export const layered = (marks) => [...marks].sort((a, b) => (b.type === 'box') - (a.type === 'box'));

export function marksToSvg(marks) {
  return layered(marks).map((mark) => `<g data-mark="${mark.id}">${shape(mark)}</g>`).join('');
}

export function moved(mark, dx, dy) {
  if (mark.type === 'pen') return { ...mark, points: mark.points.map(([x, y]) => [x + dx, y + dy]) };
  return { ...mark, x: mark.x + dx, y: mark.y + dy };
}
