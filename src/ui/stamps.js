// Oldalszám és vízjel: minden lapra kerülő szövegek. A `stamp` mezőjük őrzi a beállítást, így sorrendváltáskor újraszámolhatók.
import { baseline } from '../fonts.js';
import { toBase, viewSize } from '../marks.js';

const FAMILY = 'arimo';
const MARGIN = 28; // pont, a lap szélétől
const NUMBER_SIZE = 11;
const context = new OffscreenCanvas(1, 1).getContext('2d');
const widthOf = (text, size, bold) => {
  context.font = `${bold ? 700 : 400} 100px Lap-${FAMILY}`;
  return (context.measureText(text).width * size) / 100;
};
export const ready = () => Promise.all([400, 700].map((weight) => document.fonts.load(`${weight} 100px Lap-${FAMILY}`, '0őű')));

const FORMATS = { n: (n) => `${n}`, oldal: (n) => `${n}. oldal`, 'n/N': (n, total) => `${n} / ${total}` };

const base = { type: 'text', family: FAMILY, italic: false, underline: false };

function numberMark(id, stamp, rotation, index, count) {
  const { place, format, start, skipFirst, size } = stamp;
  const view = viewSize(rotation, size);
  const text = skipFirst && index === 0 ? '' : FORMATS[format](index + start, count - 1 + start);
  const [row, column] = place.split('-');
  const width = widthOf(text, NUMBER_SIZE, false);
  const left = { left: MARGIN, center: (view.width - width) / 2, right: view.width - MARGIN - width }[column];
  const top = row === 'top' ? MARGIN - 6 : view.height - MARGIN - NUMBER_SIZE * 0.6;
  const [x, y] = toBase(rotation, size, [left, top]);
  return { ...base, id, stamp, x, y, angle: rotation, size: NUMBER_SIZE, bold: false, color: '#333333', text };
}

/** Átlós, halvány felirat a lap közepén, a lap méretéhez igazítva. */
function watermarkMark(id, stamp, rotation) {
  const { text, size } = stamp;
  const view = viewSize(rotation, size);
  const slope = Math.atan2(view.height, view.width);
  const unit = widthOf(text, 1, true) || 1;
  const letter = Math.min((Math.hypot(view.width, view.height) * 0.68) / unit, Math.min(view.width, view.height) * 0.24);
  const [w, h] = [unit * letter, letter * (2 * baseline(FAMILY) - 0.72)]; // a nagybetűk közepe essen a lap közepére
  const [cos, sin] = [Math.cos(slope), Math.sin(slope)];
  const left = view.width / 2 - (w / 2) * cos - (h / 2) * sin;
  const top = view.height / 2 + (w / 2) * sin - (h / 2) * cos;
  const [x, y] = toBase(rotation, size, [left, top]);
  return { ...base, id, stamp, x, y, angle: rotation + (slope * 180) / Math.PI, size: letter, bold: true, color: '#8a8a8a', opacity: 0.3, text };
}

const isKind = (kind) => ({ stamp }) => stamp?.kind === kind;
export const stampOf = (pages, kind) => pages.flatMap(({ marks = [] }) => marks).find(isKind(kind))?.stamp;

/** A lapok a kért oldalszámmal és vízjellel (null: ne legyen); `sizes` a lapok mérete ugyanebben a sorrendben. */
export function stamped(pages, sizes, { number, watermark }, newId) {
  return pages.map((page, i) => {
    const marks = (page.marks ?? []).filter(({ stamp }) => !stamp);
    if (watermark) marks.unshift(watermarkMark(newId(), { kind: 'watermark', ...watermark, size: sizes[i] }, page.rotation));
    if (number) marks.push(numberMark(newId(), { kind: 'number', ...number, size: sizes[i] }, page.rotation, i, pages.length));
    return { ...page, marks };
  });
}

/** Átrendezés, törlés, forgatás után az oldalszámok és vízjelek igazítása. Csak a tényleg változó lap lesz új. */
export function restamped(pages) {
  return pages.map((page, i) => {
    let changed = false;
    const marks = page.marks?.map((mark) => {
      if (!mark.stamp) return mark;
      const next = mark.stamp.kind === 'number' ? numberMark(mark.id, mark.stamp, page.rotation, i, pages.length) : watermarkMark(mark.id, mark.stamp, page.rotation);
      const turned = Math.abs(next.angle - mark.angle) > 0.01;
      if (next.text === mark.text && !turned) return mark;
      changed = true;
      return next;
    });
    return changed ? { ...page, marks } : page;
  });
}
