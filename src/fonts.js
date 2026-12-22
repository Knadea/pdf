// A beépített betűtípusok. Méretre pontosan megfelelnek a zárójelben lévő, elterjedt betűtípusnak.
export const FAMILIES = {
  arimo: { label: 'Arimo (Arial)', file: 'Arimo', ascent: 0.905, descent: 0.212 },
  tinos: { label: 'Tinos (Times New Roman)', file: 'Tinos', ascent: 0.891, descent: 0.216 },
  carlito: { label: 'Carlito (Calibri)', file: 'Carlito', ascent: 0.952, descent: 0.269 },
  cousine: { label: 'Cousine (Courier New)', file: 'Cousine', ascent: 0.833, descent: 0.300 },
};
export const LINE = 1.2;

/** Az első alapvonal távolsága a szövegdoboz tetejétől, ugyanúgy, ahogy a böngésző számolja. */
export const baseline = (family) => LINE / 2 + (FAMILIES[family].ascent - FAMILIES[family].descent) / 2;

export const fontFile = ({ family, bold, italic }) => (
  `fonts/${FAMILIES[family].file}-${bold ? 'Bold' : 'Regular'}${italic ? 'Italic' : ''}.ttf`);

/** A PDF saját betűtípusához legközelebb álló beépített. */
export function closestFamily(name = '', generic = '') {
  if (/cour|mono|consol|typewriter|menlo/i.test(name)) return 'cousine';
  if (/calibri|carlito/i.test(name)) return 'carlito';
  if (/arial|helvet|liberation ?sans|arimo|verdana|segoe|tahoma|sans/i.test(name)) return 'arimo';
  if (/times|georgia|garamond|cambria|roman|serif|minion|palat|book|tinos/i.test(name)) return 'tinos';
  if (generic === 'monospace') return 'cousine';
  return generic === 'serif' ? 'tinos' : 'arimo';
}
