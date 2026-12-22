import fontkit from '@cantoo/fontkit';
import {
  LineCapStyle, LineJoinStyle, PDFDocument, PDFName, TextRenderingMode, beginText, concatTransformationMatrix, endText,
  lineTo, moveTo, popGraphicsState, pushGraphicsState, rgb, setCharacterSqueeze, setFontAndSize, setLineCap, setLineJoin,
  setLineWidth, setStrokingColor, setTextMatrix, setTextRenderingMode, showText, stroke,
} from '@cantoo/pdf-lib';
import { LINE, baseline, fontFile } from '../fonts.js';
import { HIGHLIGHT, UNDERLINE, layered, viewMatrix, viewSize } from '../marks.js';

const color = (hex) => rgb(...[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255));

/** A szög irányába fordított, visszatükrözött helyi koordináta-rendszer, hogy a betűk ne álljanak fejjel lefelé. */
function turned(degrees, x, y) {
  const angle = (-degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return concatTransformationMatrix(cos, sin, sin, -cos, x, y);
}

/**
 * Laponként egy átlátszó PDF-oldal: a felismert szöveg láthatatlanul, majd az átírt sorok takarása,
 * a szövegek, kiemelések, rajzok.
 * @param pages [{size, rotation, marks, covers, words}]
 */
export async function drawMarks(pages, locate) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const fonts = new Map();
  const fontFor = async (style) => {
    const file = fontFile(style);
    if (!fonts.has(file)) {
      const bytes = await (await fetch(locate(file))).arrayBuffer();
      const font = await doc.embedFont(bytes, { subset: true, features: { liga: false, clig: false, dlig: false } });
      fonts.set(file, { font, known: new Set(font.getCharacterSet()) });
    }
    return fonts.get(file);
  };
  const printable = (text, known, missing) => (
    [...text.replace(/\t/g, '    ')].map((char) => (known.has(char.codePointAt(0)) ? char : missing)).join(''));

  for (const { size, rotation, marks = [], covers = [], words = [] } of pages) {
    const view = viewSize(rotation, size);
    const sheet = doc.addPage([view.width, view.height]);
    const [a, b, c, d, e, f] = viewMatrix(rotation, size);
    // A PDF függőleges tengelye felfelé mutat, ezért a nézetet tükrözzük.
    sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, -b, c, -d, e, view.height - f));

    if (words.length) {
      const { font, known } = await fontFor({ family: 'arimo' });
      const key = sheet.node.newFontDictionary('Ocr', font.ref);
      for (const word of words) {
        const text = printable(word.text, known, '');
        const natural = text && font.widthOfTextAtSize(text, word.size);
        if (!natural) continue;
        sheet.pushOperators(
          pushGraphicsState(), turned(word.angle, ...word.at), beginText(), setTextRenderingMode(TextRenderingMode.Invisible),
          setFontAndSize(key, word.size), setCharacterSqueeze((word.width / natural) * 100), setTextMatrix(1, 0, 0, 1, 0, 0),
          showText(font.encodeText(`${text} `)), endText(), popGraphicsState(),
        );
      }
    }
    for (const cover of covers) {
      sheet.drawRectangle({ x: cover.x, y: cover.y, width: cover.w, height: cover.h, color: color(cover.color) });
    }
    for (const mark of layered(marks)) {
      if (mark.type === 'mark') {
        sheet.drawRectangle({
          x: mark.x, y: mark.y, width: mark.w, height: mark.h, color: color(HIGHLIGHT.color), opacity: HIGHLIGHT.opacity,
        });
      } else if (mark.type === 'pen') {
        const [first, ...rest] = mark.points;
        sheet.pushOperators(
          pushGraphicsState(), setStrokingColor(color(mark.color)), setLineWidth(mark.width),
          setLineCap(LineCapStyle.Round), setLineJoin(LineJoinStyle.Round),
          moveTo(...first), ...(rest.length ? rest : [first]).map((point) => lineTo(...point)), stroke(), popGraphicsState(),
        );
      } else if (mark.type === 'text' && mark.text) {
        const { font, known } = await fontFor(mark);
        const ink = color(mark.color);
        sheet.pushOperators(pushGraphicsState(), turned(mark.angle, mark.x, mark.y));
        mark.text.split('\n').forEach((line, i) => {
          const text = printable(line, known, '?');
          if (!text) return;
          const y = -mark.size * (baseline(mark.family) + i * LINE);
          sheet.drawText(text, { x: 0, y, size: mark.size, font, color: ink });
          if (mark.underline) {
            sheet.drawRectangle({
              x: 0, y: y - mark.size * UNDERLINE.drop, height: mark.size * UNDERLINE.thickness,
              width: font.widthOfTextAtSize(text, mark.size), color: ink,
            });
          }
        });
        sheet.pushOperators(popGraphicsState());
      }
    }
    sheet.pushOperators(popGraphicsState());
  }
  return doc.save();
}

/** A kitakart oldalak képként: az eredeti szöveg és grafika így nem kerül a mentett fájlba. */
export async function rasterDocument(rasters) {
  const doc = await PDFDocument.create();
  for (const { blob, size } of rasters) {
    const image = await doc.embedJpg(await blob.arrayBuffer());
    doc.addPage([size.width, size.height]).drawImage(image, { x: 0, y: 0, width: size.width, height: size.height });
  }
  return doc.save();
}

/**
 * A qpdf a rétegeket a nyomdai vágókerethez igazítja, mi viszont a látható laphoz mérünk,
 * ezért a jelölt oldalakról az eltérő vágókeretet levesszük. null, ha nincs teendő.
 */
export async function withoutTrimBoxes(bytes, numbers) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  let changed = false;
  for (const number of numbers) {
    const { node } = doc.getPage(number - 1);
    for (const box of ['TrimBox', 'BleedBox', 'ArtBox']) changed = node.delete(PDFName.of(box)) || changed;
  }
  return changed ? doc.save({ useObjectStreams: false, updateFieldAppearances: false }) : null;
}
