import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream } from '@cantoo/pdf-lib';

export const LEVELS = {
  medium: { dpi: 150, quality: 0.72 },
  small: { dpi: 100, quality: 0.5 },
};

const name = (text) => PDFName.of(text);

/** Az oldalakon (és a beágyazott űrlapobjektumokban) használt képek → a legnagyobb oldal hosszabb éle pontban. */
function collectImages(doc) {
  const { context } = doc;
  const images = new Map();
  const visit = (resources, longEdge, seen) => {
    const xobjects = resources?.lookupMaybe?.(name('XObject'), PDFDict);
    if (!xobjects) return;
    for (const [, ref] of xobjects.entries()) {
      if (!(ref instanceof PDFRef) || seen.has(ref)) continue;
      seen.add(ref);
      const object = context.lookup(ref);
      if (!(object instanceof PDFStream)) continue;
      const subtype = object.dict.lookup(name('Subtype'));
      if (subtype === name('Image')) images.set(ref, Math.max(images.get(ref) ?? 0, longEdge));
      else if (subtype === name('Form')) visit(object.dict.lookupMaybe(name('Resources'), PDFDict), longEdge, seen);
    }
  };
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const unit = page.node.lookup(name('UserUnit'));
    visit(page.node.Resources(), Math.max(width, height) * (unit instanceof PDFNumber ? unit.asNumber() : 1), new Set());
  }
  return images;
}

/** Csak az egyszerű (szürke vagy RGB) színtereket kezeljük; a nyomdai képekhez nem nyúlunk. */
function channelsOf(dict) {
  const space = dict.lookup(name('ColorSpace'));
  if (space === name('DeviceRGB')) return 3;
  if (space === name('DeviceGray')) return 1;
  if (space instanceof PDFArray && space.lookup(0) === name('ICCBased')) {
    const count = space.lookup(1)?.dict?.lookup(name('N'))?.asNumber?.();
    return count === 1 || count === 3 ? count : 0;
  }
  return 0;
}

/** Az EXIF-et eldobjuk: a PDF figyelmen kívül hagyja a tájolást, a böngésző viszont elforgatná a képet. */
export function withoutExif(jpeg) {
  const parts = [jpeg.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= jpeg.length && jpeg[at] === 0xff && jpeg[at + 1] !== 0xda) {
    const end = at + 2 + ((jpeg[at + 2] << 8) | jpeg[at + 3]);
    if (jpeg[at + 1] !== 0xe1) parts.push(jpeg.subarray(at, end));
    at = end;
  }
  parts.push(jpeg.subarray(at));
  return new Blob(parts, { type: 'image/jpeg' });
}

function undoPredictor(data, rowBytes, pixelBytes, height, predictor) {
  if (predictor < 2) return data;
  const out = new Uint8Array(rowBytes * height);
  const png = predictor >= 10;
  const stride = rowBytes + (png ? 1 : 0);
  for (let y = 0; y < height; y++) {
    const filter = png ? data[y * stride] : 1;
    const source = y * stride + (png ? 1 : 0);
    const row = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= pixelBytes ? out[row + x - pixelBytes] : 0;
      const up = y ? out[row + x - rowBytes] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const corner = y && x >= pixelBytes ? out[row + x - rowBytes - pixelBytes] : 0;
        const p = left + up - corner;
        const a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - corner);
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[row + x] = data[source + x] + add;
    }
  }
  return out;
}

async function decodeFlate(stream, width, height, channels) {
  const inflated = new Uint8Array(await new Response(
    new Blob([stream.contents]).stream().pipeThrough(new DecompressionStream('deflate')),
  ).arrayBuffer());
  let parms = stream.dict.lookup(name('DecodeParms'));
  if (parms instanceof PDFArray) parms = parms.lookup(0);
  const number = (key, fallback) => parms?.lookup?.(name(key))?.asNumber?.() ?? fallback;
  const predictor = number('Predictor', 1);
  if (predictor > 1 && (number('Colors', 1) !== channels || number('Columns', 1) !== width)) return null;
  const raw = undoPredictor(inflated, width * channels, channels, height, predictor);
  if (raw.length < width * height * channels) return null;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, o = 0; o < pixels.length; i += channels, o += 4) {
    pixels[o] = raw[i];
    pixels[o + 1] = raw[channels === 3 ? i + 1 : i];
    pixels[o + 2] = raw[channels === 3 ? i + 2 : i];
    pixels[o + 3] = 255;
  }
  return createImageBitmap(new ImageData(pixels, width, height), { colorSpaceConversion: 'none' });
}

async function recompress(stream, longEdge, { dpi, quality }) {
  const { dict } = stream;
  const width = dict.lookup(name('Width'))?.asNumber();
  const height = dict.lookup(name('Height'))?.asNumber();
  const channels = channelsOf(dict);
  if (!channels || !width || !height || stream.contents.length < 8192) return null;
  if (dict.lookup(name('BitsPerComponent'))?.asNumber() !== 8) return null;
  if (dict.has(name('Decode')) || dict.has(name('Mask'))) return null;
  const smask = dict.lookup(name('SMask'));
  if (smask?.dict?.has(name('Matte'))) return null;

  let filter = dict.lookup(name('Filter'));
  if (filter instanceof PDFArray) filter = filter.size() === 1 ? filter.lookup(0) : null;
  let bitmap = null;
  if (filter === name('DCTDecode')) {
    bitmap = await createImageBitmap(withoutExif(stream.contents), { colorSpaceConversion: 'none' });
  } else if (filter === name('FlateDecode')) {
    bitmap = await decodeFlate(stream, width, height, channels);
  }
  if (!bitmap) return null;

  const scale = Math.min(1, ((longEdge / 72) * dpi) / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const paint = canvas.getContext('2d', { alpha: false });
  paint.imageSmoothingQuality = 'high';
  paint.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const jpeg = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality })).arrayBuffer());
  // Csak akkor cserélünk, ha érdemben kisebb lett.
  return jpeg.length < stream.contents.length * 0.85 ? { jpeg, w, h, channels } : null;
}

export async function compressImages(bytes, level, onProgress) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const images = [...collectImages(doc)];
  let changed = 0;
  for (const [index, [ref, longEdge]] of images.entries()) {
    onProgress(index / images.length);
    const stream = doc.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) continue;
    let result = null;
    // Egy hibás kép ne állítsa meg a mentést: az eredeti marad benne.
    try { result = await recompress(stream, longEdge, LEVELS[level]); } catch { /* marad az eredeti */ }
    if (!result) continue;
    const { dict } = stream;
    dict.set(name('Width'), PDFNumber.of(result.w));
    dict.set(name('Height'), PDFNumber.of(result.h));
    dict.set(name('Filter'), name('DCTDecode'));
    dict.delete(name('DecodeParms'));
    // A böngésző mindig színes JPEG-et ír, ezért a szürke képek színtere is RGB lesz.
    if (result.channels === 1) dict.set(name('ColorSpace'), name('DeviceRGB'));
    doc.context.assign(ref, PDFRawStream.of(dict, result.jpeg));
    changed++;
  }
  return changed ? doc.save({ useObjectStreams: false, updateFieldAppearances: false }) : bytes;
}
