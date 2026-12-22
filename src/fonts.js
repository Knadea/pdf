// A beépített betűtípusok. Az első négy méretre pontosan megfelel a zárójelben lévő, elterjedt betűtípusnak,
// a többi gyakori a meghívókon, plakátokon, weboldalakon: képként lévő szövegnél ezek közül keressük a hasonlót.
// ascent, descent: a betűfájl saját adatai; weights: a csomagolt vastagságok; italic: van-e dőlt változata.
const EVERY = [400, 500, 600, 700];
const PLAIN = [400, 700];
const family = (label, ascent, descent, weights = EVERY, italic = true) => (
  { label, file: label.replace(/ \(.*| /g, ''), ascent, descent, weights, italic });
export const FAMILIES = {
  arimo: family('Arimo (Arial)', 0.905, 0.212, PLAIN),
  tinos: family('Tinos (Times New Roman)', 0.891, 0.216, PLAIN),
  carlito: family('Carlito (Calibri)', 0.952, 0.269, PLAIN),
  cousine: family('Cousine (Courier New)', 0.833, 0.3, PLAIN),
  caladea: family('Caladea (Cambria)', 0.9, 0.25, PLAIN),
  gelasio: family('Gelasio (Georgia)', 0.928, 0.342),
  barlow: family('Barlow', 1, 0.2),
  'bebas-neue': family('Bebas Neue', 0.9, 0.3, [400], false),
  caveat: family('Caveat', 0.96, 0.3, EVERY, false),
  cinzel: family('Cinzel', 0.976, 0.372, EVERY, false),
  'cormorant-garamond': family('Cormorant Garamond', 0.924, 0.287),
  'crimson-pro': family('Crimson Pro', 0.896, 0.215),
  'dancing-script': family('Dancing Script', 0.92, 0.28, PLAIN, false),
  'dm-sans': family('DM Sans', 0.992, 0.31),
  'eb-garamond': family('EB Garamond', 1.007, 0.298),
  'great-vibes': family('Great Vibes', 0.851, 0.401, [400], false),
  inter: family('Inter', 0.969, 0.241),
  jost: family('Jost', 1.07, 0.375),
  'libre-franklin': family('Libre Franklin', 0.966, 0.246),
  lora: family('Lora', 1.006, 0.274, PLAIN),
  manrope: family('Manrope', 1.066, 0.3, EVERY, false),
  montserrat: family('Montserrat', 0.968, 0.251),
  'noto-serif': family('Noto Serif', 1.069, 0.293),
  nunito: family('Nunito', 1.011, 0.353),
  'open-sans': family('Open Sans', 1.069, 0.293),
  oswald: family('Oswald', 1.193, 0.289, EVERY, false),
  outfit: family('Outfit', 1, 0.26, EVERY, false),
  pacifico: family('Pacifico', 1.303, 0.453, [400], false),
  'playfair-display': family('Playfair Display', 1.082, 0.251, PLAIN),
  'plus-jakarta-sans': family('Plus Jakarta Sans', 1.038, 0.222),
  poppins: family('Poppins', 1.05, 0.35),
  raleway: family('Raleway', 0.94, 0.234, PLAIN),
  roboto: family('Roboto', 0.928, 0.244),
  'roboto-slab': family('Roboto Slab', 1.048, 0.271, EVERY, false),
  'source-serif-4': family('Source Serif 4', 1.036, 0.335),
  'work-sans': family('Work Sans', 0.93, 0.243),
};
// Ezek licence nem engedi, hogy az eredeti nevükön módosítva (kisebbre vágva) terjesszük őket; az első négy
// pedig azért marad teljes, hogy görög, cirill és más betűkkel is lehessen írni.
export const UNTOUCHED = ['arimo', 'tinos', 'carlito', 'cousine', 'dancing-script', 'lora', 'playfair-display', 'raleway'];
const SERIF = ['tinos', 'caladea', 'gelasio', 'cinzel', 'cormorant-garamond', 'crimson-pro', 'eb-garamond', 'lora', 'noto-serif', 'playfair-display', 'roboto-slab', 'source-serif-4'];
export const isSerif = (name) => SERIF.includes(name);
export const LINE = 1.2;

/** Az első alapvonal távolsága a szövegdoboz tetejétől, ugyanúgy, ahogy a böngésző számolja. */
export const baseline = (name) => LINE / 2 + (FAMILIES[name].ascent - FAMILIES[name].descent) / 2;

/** A kért stílushoz ténylegesen meglévő betűfájl adatai. */
export function faceOf({ family: name = 'arimo', bold = false, italic = false, weight = bold ? 700 : 400 }) {
  const { weights, italic: slanted } = FAMILIES[name];
  const nearest = weights.reduce((best, value) => (Math.abs(value - weight) < Math.abs(best - weight) ? value : best));
  return { family: name, weight: nearest, italic: Boolean(italic && slanted) };
}
export const faceFile = ({ family: name, weight, italic }) => `fonts/${FAMILIES[name].file}-${weight}${italic ? 'i' : ''}.ttf`;
export const fontFile = (style) => faceFile(faceOf(style));
export const FACES = Object.entries(FAMILIES).flatMap(([name, { weights, italic }]) => (
  weights.flatMap((weight) => (italic ? [false, true] : [false]).map((slant) => ({ family: name, weight, italic: slant })))));

/** Ezeknek pontos megfelelője van a beépítettek közt, a többinél a név csak tipp. */
export const isTwin = (name) => /arial|helvet|liberation|times ?new|calibri|courier ?new|cambria|georgia/i.test(name)
  || Object.values(FAMILIES).some(({ file }) => name.toLowerCase().replace(/[^a-z0-9]/g, '').startsWith(file.toLowerCase()));

/** A PDF saját betűtípusához legközelebb álló beépített. */
export function closestFamily(name = '', generic = '') {
  const plain = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const same = Object.entries(FAMILIES).find(([, { file }]) => plain.startsWith(file.toLowerCase()));
  if (same) return same[0];
  if (/cour|mono|consol|typewriter|menlo/i.test(name)) return 'cousine';
  if (/calibri/i.test(name)) return 'carlito';
  if (/cambria/i.test(name)) return 'caladea';
  if (/georgia/i.test(name)) return 'gelasio';
  if (/garamond/i.test(name)) return 'eb-garamond';
  if (/arial|helvet|liberation ?sans|verdana|segoe|tahoma|sans/i.test(name)) return 'arimo';
  if (/times|roman|serif|minion|palat|book/i.test(name)) return 'tinos';
  if (generic === 'monospace') return 'cousine';
  return generic === 'serif' ? 'tinos' : 'arimo';
}
