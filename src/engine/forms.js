import fontkit from '@cantoo/fontkit';
import { PDFBool, PDFDict, PDFDocument, PDFDropdown, PDFName, PDFOptionList, PDFTextField } from '@cantoo/pdf-lib';

const MULTILINE_SIZE = 12;
// Amit a PDF alap betűtípusai (WinAnsi) tudnak; az ő és az ű nincs köztük.
const PLAIN = /^[\t\n\r\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/;

const textOf = (field) => {
  if (field instanceof PDFTextField) return field.getText() ?? '';
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) return field.getSelected().join('\n');
  return '';
};
const drawn = (widget) => widget.dict.lookupMaybe(PDFName.of('AP'), PDFDict)?.has(PDFName.of('N'));

function resize(field, size) {
  try { field.setFontSize(size); } catch { /* nincs előírt kinézete: a kirajzolás választ */ }
}

/**
 * A kitöltött mezők magyar betűi: a mezők saját betűtípusában jellemzően nincs ő és ű, ezért más programban nem látszanának.
 * Ezek a mezők beágyazott betűtípussal rajzolódnak ki. null, ha nincs teendő.
 */
export async function drawFields(bytes, fontBytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  if (!doc.catalog.getAcroForm()) return null;
  const form = doc.getForm();
  const fields = form.getFields();
  const special = fields.filter((field) => {
    const text = textOf(field);
    return text && (!PLAIN.test(text) || !field.acroField.getWidgets().every(drawn));
  });
  if (!special.length) return null;
  doc.registerFontkit(fontkit);
  // A teljes betűkészlettel, hogy a mező később más programban is átírható legyen.
  const font = await doc.embedFont(await fontBytes(), { subset: false });
  for (const field of special) {
    const multiline = field instanceof PDFTextField && field.isMultiline();
    // Sok program a többsoros mezőbe olyan nagy betűt ír elő, amekkora egy üres mezőbe férne.
    if (multiline) resize(field, 0);
    field.updateAppearances(font);
    const sizes = [field.acroField, ...field.acroField.getWidgets()].map((owner) => Number(/([\d.]+)\s+Tf/.exec(owner.getDefaultAppearance() ?? '')?.[1] ?? 0));
    if (multiline && Math.max(...sizes) > MULTILINE_SIZE) {
      resize(field, MULTILINE_SIZE);
      field.updateAppearances(font);
    }
  }
  if (fields.every((field) => field.acroField.getWidgets().every(drawn))) form.acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.False);
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}
