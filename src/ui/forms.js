// Kitölthető űrlapok: a beírt értékek a lapok `form` mezőjében élnek ({ mezőazonosító: { value } }), így a visszavonás is működik.
import { sources, syncForm } from './sources.js';

const EDITABLE = 1 << 18; // legördülő mező, amelybe szabadon is lehet írni

/** A fájl összes mezője azonosító szerint (egyszer kiolvasva). */
export function fieldsOf(file) {
  const source = sources[file];
  source.fields ??= source.doc.getFieldObjects().then((found) => {
    const groups = found instanceof Map ? [...found.values()] : Object.values(found ?? {});
    return new Map(groups.flat().filter(({ type, id }) => type && id).map((field) => [field.id, field]));
  }).catch((error) => { console.warn('Az űrlap nem olvasható', error); return new Map(); });
  return source.fields;
}

/** A lapon kitölthető mező típusa, vagy null. */
export function kindOf({ subtype, fieldType, readOnly, hidden, noView, checkBox, radioButton, multiLine, combo, fieldFlags }) {
  if (subtype !== 'Widget' || readOnly || hidden || noView) return null;
  if (fieldType === 'Tx') return multiLine ? 'area' : 'text';
  if (fieldType === 'Btn') return checkBox ? 'check' : radioButton ? 'radio' : null;
  if (fieldType === 'Ch') return combo && fieldFlags & EDITABLE ? 'text' : 'choice';
  return null;
}

export function valueOf(field, form) {
  if (form?.[field.id]) return form[field.id].value;
  const { fieldValue } = field;
  if (field.checkBox) return Boolean(fieldValue) && fieldValue === field.exportValue;
  if (field.radioButton) return Boolean(fieldValue) && fieldValue === field.buttonValue;
  return Array.isArray(fieldValue) && !field.multiSelect ? fieldValue[0] ?? '' : fieldValue ?? '';
}

/** A módosított űrlap: az azonos nevű mezők együtt változnak, a választógombok közül egy marad bejelölve. */
export async function withValue(file, form, field, value) {
  const next = { ...form, [field.id]: { value } };
  for (const other of (await fieldsOf(file)).values()) {
    if (other.id === field.id || other.name !== field.fieldName) continue;
    if (field.radioButton) next[other.id] = { value: false };
    else if (field.checkBox) next[other.id] = { value: value && other.exportValues === field.exportValue };
    else next[other.id] = { value };
  }
  return next;
}

/** A kitöltött fájl; a mezők utána is szerkeszthetők maradnak benne. */
export async function filled(file, form) {
  const { doc } = sources[file];
  syncForm(doc, form);
  return new Blob([await doc.saveDocument()], { type: 'application/pdf' });
}
