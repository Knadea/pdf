import fontkit from '@pdf-lib/fontkit';
import {
  LineCapStyle, LineJoinStyle, PDFDocument, PDFName, concatTransformationMatrix, lineTo, moveTo,
  popGraphicsState, pushGraphicsState, rgb, setLineCap, setLineJoin, setLineWidth, setStrokingColor, stroke,
} from '@cantoo/pdf-lib';
import { ASCENT, HIGHLIGHT, LINE, layered, viewMatrix, viewSize } from '../marks.js';

const color = (hex) => rgb(...[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255));

/** Laponként egy átlátszó PDF-oldal a szövegekkel, kiemelésekkel, rajzokkal. */
export async function drawMarks(pages, fontUrl) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  let font = null;
  let known = null;
  for (const { marks, size, rotation } of pages) {
    const view = viewSize(rotation, size);
    const sheet = doc.addPage([view.width, view.height]);
    const [a, b, c, d, e, f] = viewMatrix(rotation, size);
    // A PDF függőleges tengelye felfelé mutat, ezért a nézetet tükrözzük.
    sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, -b, c, -d, e, view.height - f));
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
      } else if (mark.type === 'text') {
        if (!font) {
          // A fontkit részhalmaz-készítése ezzel a betűtípussal hibázik; a teljes is csak kb. 100 KB.
          font = await doc.embedFont(await (await fetch(fontUrl)).arrayBuffer(), { subset: false });
          known = new Set(font.getCharacterSet());
        }
        const angle = (-mark.angle * Math.PI) / 180;
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
        // Elforgatás a szöveg sarka körül, majd visszatükrözés, hogy a betűk ne álljanak fejjel lefelé.
        sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(cos, sin, sin, -cos, mark.x, mark.y));
        mark.text.split('\n').forEach((line, i) => {
          const text = [...line.replace(/\t/g, '    ')].map((char) => (known.has(char.codePointAt(0)) ? char : '?')).join('');
          if (text) sheet.drawText(text, { x: 0, y: -mark.size * (ASCENT + i * LINE), size: mark.size, font, color: color(mark.color) });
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
