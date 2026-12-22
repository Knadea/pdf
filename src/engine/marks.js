import fontkit from '@cantoo/fontkit';
import {
  LineCapStyle, LineJoinStyle, PDFDocument, PDFName, PDFOperator, TextRenderingMode, beginText, concatTransformationMatrix, drawObject, endText,
  lineTo, moveTo, popGraphicsState, pushGraphicsState, rgb, setCharacterSqueeze, setFillingColor, setFontAndSize, setLineCap, setLineJoin,
  setLineWidth, setStrokingColor, setTextMatrix, setTextRenderingMode, showText, stroke,
} from '@cantoo/pdf-lib';
import { LINE, baseline, faceFile, fontFile } from '../fonts.js';
import { HIGHLIGHT, UNDERLINE, layered, viewMatrix, viewSize } from '../marks.js';

const color = (hex) => rgb(...[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255));

/** A szög irányába fordított, visszatükrözött helyi koordináta-rendszer, hogy a betűk ne álljanak fejjel lefelé. */
function turned(degrees, x, y) {
  const angle = (-degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return concatTransformationMatrix(cos, sin, sin, -cos, x, y);
}

/**
 * Átlátszó kép a PDF-be. A megjelenítők a színt és az átlátszóságot külön-külön simítják, ezért az átlátszó
 * képpontok is a szomszédjuk színét kapják, különben sötét szegély látszana a betűk körül.
 */
async function embedPicture(doc, blob) {
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  const context = new OffscreenCanvas(width, height).getContext('2d');
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, width, height);
  const [rgb, alpha, known] = [new Uint8Array(width * height * 3), new Uint8Array(width * height), new Uint8Array(width * height)];
  for (let i = 0; i < alpha.length; i++) {
    alpha[i] = data[i * 4 + 3];
    known[i] = Number(alpha[i] > 40);
    if (alpha[i]) rgb.set(data.subarray(i * 4, i * 4 + 3), i * 3);
  }
  const adopt = (i, from) => { if (!known[i] && known[from]) { rgb.copyWithin(i * 3, from * 3, from * 3 + 3); known[i] = 1; } };
  for (let i = 0; i < alpha.length; i++) if (i % width) adopt(i, i - 1);
  for (let i = alpha.length - 1; i >= 0; i--) if ((i + 1) % width) adopt(i, i + 1);
  for (let i = width; i < alpha.length; i++) adopt(i, i - width);
  for (let i = alpha.length - width - 1; i >= 0; i--) adopt(i, i + width);
  const common = { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 8 };
  const mask = doc.context.register(doc.context.flateStream(alpha, { ...common, ColorSpace: 'DeviceGray' }));
  return doc.context.register(doc.context.flateStream(rgb, { ...common, ColorSpace: 'DeviceRGB', SMask: mask }));
}

/**
 * Laponként egy átlátszó PDF-oldal: a felismert szöveg láthatatlanul, majd az átírt sorok takarása,
 * a szövegek, kiemelések, rajzok.
 * @param pages [{size, rotation, marks, covers, words}]
 */
export async function drawMarks(pages, locate, embedded = {}) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const fonts = new Map();
  const fontFor = async (style, file = fontFile(style)) => {
    if (!fonts.has(file)) {
      const bytes = await (await fetch(locate(file))).arrayBuffer();
      const font = await doc.embedFont(bytes, { subset: true, features: { liga: false, clig: false, dlig: false } });
      fonts.set(file, { font, known: new Set(font.getCharacterSet()) });
    }
    return fonts.get(file);
  };
  // A megnyitott fájlból átvett betűtípus: a betűk jele belső kód, ezért a valódi szöveget külön adjuk meg.
  const ownFont = async (name) => {
    if (!fonts.has(name)) fonts.set(name, { font: await doc.embedFont(embedded[name], { subset: true, features: { liga: false, clig: false, dlig: false } }) });
    return fonts.get(name);
  };
  const pictures = new Map();
  const drawPicture = async (sheet, { blob, x, y, w, h }) => {
    if (!pictures.has(blob)) pictures.set(blob, await embedPicture(doc, blob));
    const key = sheet.node.newXObject('Kep', pictures.get(blob));
    sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(w, 0, 0, h, x, -y - h), drawObject(key), popGraphicsState());
  };
  /** Az átírt sor egy azonos stílusú darabja, a betűk pontos helyével. */
  const drawRun = async (sheet, run) => {
    const { font } = run.font ? await ownFont(run.font) : await fontFor(run.face, faceFile(run.face));
    const { embedder } = font;
    const codes = [];
    let pen = run.xs[0];
    run.draw.forEach((letter, i) => {
      const glyph = embedder.font.glyphForCodePoint(letter.codePointAt(0));
      if (!glyph.id && !run.font) glyph.codePoints = [0x3f];
      if (run.font) glyph.codePoints = [...run.text[i]].map((char) => char.codePointAt(0));
      const adjust = ((run.xs[i] - pen) / run.stretch / run.size) * 1000;
      if (Math.abs(adjust) > 0.5) codes.push(-Math.round(adjust * 100) / 100);
      codes.push(font.encodeText(glyph.id || run.font ? letter : '?'));
      pen = run.xs[i] + ((glyph.advanceWidth * embedder.scale) / 1000) * run.size * run.stretch;
    });
    const key = sheet.node.newFontDictionary('Sor', font.ref);
    const mode = run.hidden ? TextRenderingMode.Invisible : run.stroke ? TextRenderingMode.FillAndOutline : TextRenderingMode.Fill;
    const ink = color(run.color);
    sheet.pushOperators(
      pushGraphicsState(), setFillingColor(ink), setStrokingColor(ink), setLineWidth(run.stroke),
      beginText(), setTextRenderingMode(mode), setFontAndSize(key, run.size),
      setTextMatrix(run.stretch, 0, run.skew, 1, run.xs[0], -run.y), PDFOperator.of('TJ', [doc.context.obj(codes)]),
      endText(), popGraphicsState(),
    );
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
      if (cover.patch) {
        sheet.pushOperators(pushGraphicsState(), turned(cover.patch.angle, cover.patch.x, cover.patch.y));
        await drawPicture(sheet, { ...cover.patch, x: 0, y: 0 });
        sheet.pushOperators(popGraphicsState());
      } else sheet.drawRectangle({ x: cover.x, y: cover.y, width: cover.w, height: cover.h, color: color(cover.color) });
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
      } else if (mark.runs) {
        sheet.pushOperators(pushGraphicsState(), turned(mark.angle, mark.x, mark.y));
        for (const image of mark.images) await drawPicture(sheet, image);
        for (const run of mark.runs) await drawRun(sheet, run);
        for (const bar of mark.bars) sheet.drawRectangle({ x: bar.x, y: -bar.y - bar.h, width: bar.w, height: bar.h, color: color(bar.color) });
        sheet.pushOperators(popGraphicsState());
      } else if (mark.type === 'text' && mark.text) {
        const { font, known } = await fontFor(mark);
        const ink = color(mark.color);
        sheet.pushOperators(pushGraphicsState(), turned(mark.angle, mark.x, mark.y));
        mark.text.split('\n').forEach((line, i) => {
          const text = printable(line, known, '?');
          if (!text) return;
          const y = -mark.size * (baseline(mark.family) + i * LINE);
          sheet.drawText(text, { x: 0, y, size: mark.size, font, color: ink, opacity: mark.opacity });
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
