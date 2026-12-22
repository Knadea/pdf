// A lap szövegének betűnkénti olvasása: melyik betű hol áll, a fájl melyik saját betűtípusával, milyen színnel.
// Ugyanazt a számítást követi, amivel a pdf.js kirajzolja a lapot, ezért a helyek pontosak.
import { Util } from 'pdfjs-dist';

const STATE = {
  font: null, name: '', size: 0, direction: 1, tm: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lineX: 0, lineY: 0, leading: 0,
  chars: 0, words: 0, stretch: 1, rise: 0, mode: 0, color: '#000000', alpha: 1, line: 1,
};

/**
 * @returns [{text, char, font, op, x, y, turn, size, stretch, skew, width, advance, track, color, stroke, hidden}]
 *   x, y: az alapvonal kezdőpontja a lapon; turn: irány fokban; char: a betű jele a beágyazott betűtípusban;
 *   op: hányadik szövegkiírás; width: a betű szélessége a méret arányában; track: ráadás betűköz pontban
 */
export function pageGlyphs(page, { fnArray, argsArray }, OPS, base) {
  const names = Object.fromEntries(Object.entries(OPS).map(([name, code]) => [code, name]));
  const glyphs = [];
  const stack = [];
  let ctm = base;
  let s = { ...STATE };
  let op = 0;
  let notes = 0; // megjegyzések, űrlapmezők belseje: nem a lap szövege
  const save = () => stack.push([ctm, s]);
  const restore = () => { if (stack.length) { [ctm, s] = stack.pop(); s = { ...s }; } };
  const move = (dx, dy) => { s.x = s.lineX += dx; s.y = s.lineY += dy; };
  const setFont = (name, size) => {
    const font = page.commonObjs.has(name) ? page.commonObjs.get(name) : null;
    Object.assign(s, { font, name, size: Math.abs(size), direction: size < 0 ? -1 : 1 });
  };
  const show = (list) => {
    const { font, size } = s;
    const mine = op++;
    if (!font || !size || font.vertical) return;
    const unit = font.fontMatrix?.[0] ?? 0.001;
    const across = s.stretch * s.direction;
    const [a, b, c, d, e, f] = Util.transform(ctm, s.tm);
    const long = Math.hypot(a, b);
    const cross = (a * d - b * c) / long; // előjele: tükrözött-e; a nézetben a függőleges tengely lefelé mutat
    const tall = Math.abs(cross) * size;
    let x = 0;
    for (const glyph of list) {
      if (typeof glyph === 'number') { x -= (glyph * size) / 1000; continue; }
      const spacing = s.chars + (glyph.isSpace ? s.words : 0);
      const advance = glyph.width * size * unit + spacing * s.direction;
      const [px, py] = [s.x + x * across, s.y + s.rise];
      if (!notes) {
        glyphs.push({
          text: glyph.unicode, char: glyph.fontChar, font: s.name, op: mine, x: a * px + c * py + e, y: b * px + d * py + f,
          turn: (Math.atan2(b * across, a * across) * 180) / Math.PI, mirrored: cross > 0, size: tall,
          stretch: (long * Math.abs(across) * size) / tall, skew: -(a * c + b * d) / (long * cross || 1),
          width: glyph.width * unit, advance: advance * Math.abs(across) * long, track: spacing * Math.abs(across) * long,
          color: s.alpha === 1 && s.mode % 4 !== 1 ? s.color : null, hidden: s.mode % 4 === 3,
          stroke: s.mode % 4 === 2 ? s.line * long : 0,
        });
      }
      x += advance;
    }
    s.x += x * across;
  };

  fnArray.forEach((code, i) => {
    const args = argsArray[i] ?? [];
    switch (names[code]) {
      case 'save': save(); break;
      case 'restore': restore(); break;
      case 'transform': ctm = Util.transform(ctm, args); break;
      case 'paintFormXObjectBegin': save(); if (args[0]) ctm = Util.transform(ctm, args[0]); break;
      case 'paintFormXObjectEnd': restore(); break;
      case 'beginAnnotation': notes++; break;
      case 'endAnnotation': notes--; break;
      case 'beginText': s.tm = STATE.tm; s.x = s.y = s.lineX = s.lineY = 0; break;
      case 'setCharSpacing': [s.chars] = args; break;
      case 'setWordSpacing': [s.words] = args; break;
      case 'setHScale': s.stretch = args[0] / 100; break;
      case 'setLeading': s.leading = -args[0]; break;
      case 'setTextRise': [s.rise] = args; break;
      case 'setTextRenderingMode': [s.mode] = args; break;
      case 'setLineWidth': [s.line] = args; break;
      case 'setFont': setFont(...args); break;
      case 'setGState':
        for (const [key, value] of args[0]) {
          if (key === 'Font') setFont(...value);
          else if (key === 'ca') s.alpha = value;
          else if (key === 'LW') s.line = value;
        }
        break;
      case 'moveText': move(...args); break;
      case 'setLeadingMoveText': s.leading = args[1]; move(...args); break;
      case 'setTextMatrix': s.tm = Array.from(args[0].length ? args[0] : Object.values(args[0])); s.x = s.y = s.lineX = s.lineY = 0; break;
      case 'nextLine': move(0, s.leading); break;
      case 'setFillRGBColor': s.color = /^#[0-9a-f]{6}$/i.test(args[0]) ? args[0] : null; break;
      case 'setFillColorN': case 'setFillTransparent': s.color = null; break;
      case 'showText': show(args[0]); break;
      default:
    }
  });
  return glyphs;
}

/** Unicode-kódok, amelyekhez tényleg van betű a (pdf.js által átalakított) betűfájlban. */
function characterSet(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const codes = new Set();
  const count = view.getUint16(4);
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    if (view.getUint32(at) !== 0x636d6170) continue; // 'cmap'
    const table = view.getUint32(at + 8);
    for (let k = 0; k < view.getUint16(table + 2); k++) {
      const sub = table + view.getUint32(table + 8 + k * 8);
      const format = view.getUint16(sub);
      if (format === 4) {
        const segments = view.getUint16(sub + 6) / 2;
        for (let n = 0; n < segments; n++) {
          const end = view.getUint16(sub + 14 + n * 2);
          const start = view.getUint16(sub + 16 + segments * 2 + n * 2);
          for (let code = start; code <= end && code < 0xffff; code++) codes.add(code);
        }
      } else if (format === 12) {
        for (let n = 0; n < view.getUint32(sub + 12); n++) {
          const [start, end] = [view.getUint32(sub + 16 + n * 12), view.getUint32(sub + 20 + n * 12)];
          for (let code = start; code <= end; code++) codes.add(code);
        }
      }
    }
  }
  return codes;
}

/** A fájlok saját, újra felhasználható betűtípusai: név → {data, codes, known: Map(betű → {char, width})}. */
export const embedded = new Map();

/** Felveszi a lapon látott betűket. Csak a fájlba ágyazott, betöltött betűtípus használható tovább. */
export function learnFonts(page, glyphs) {
  for (const { font: name, text, char, width, hidden } of glyphs) {
    if (hidden) continue;
    if (!embedded.has(name)) {
      const font = page.commonObjs.get(name);
      const usable = font.data && !font.missingFile && !font.isType3Font && !font.isInvalidPDFjsFont && !font.disableFontFace;
      let codes = null;
      try { codes = usable ? characterSet(font.data) : null; } catch { /* hibás betűfájl: marad a beépített */ }
      embedded.set(name, codes && { data: font.data, codes, known: new Map() });
    }
    const entry = embedded.get(name);
    if (entry && char && entry.codes.has(char.codePointAt(0)) && !entry.known.has(text)) entry.known.set(text, { char, width });
  }
}
