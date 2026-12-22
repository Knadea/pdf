import { PDFDocument } from '@cantoo/pdf-lib';

const A4 = [595.28, 841.89];
const MAX_EDGE = 3508; // A4 hosszabb éle 300 dpi-n

/** Fénykép vagy kép → egyoldalas A4 PDF; a telefonos fotók tájolását figyelembe vesszük. */
export async function imageToPdf(blob) {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  const paint = canvas.getContext('2d', { alpha: false });
  paint.fillStyle = '#fff';
  paint.fillRect(0, 0, canvas.width, canvas.height);
  paint.imageSmoothingQuality = 'high';
  paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const jpeg = await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer();

  const doc = await PDFDocument.create();
  const image = await doc.embedJpg(jpeg);
  const size = image.width > image.height ? [A4[1], A4[0]] : A4;
  const fit = image.scaleToFit(size[0], size[1]);
  doc.addPage(size).drawImage(image, {
    x: (size[0] - fit.width) / 2, y: (size[1] - fit.height) / 2, width: fit.width, height: fit.height,
  });
  return doc.save();
}
