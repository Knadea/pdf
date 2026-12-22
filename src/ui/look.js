// Képként látszó szöveg (beszkennelt lap, kép a PDF-ben): melyik beépített betűtípus hasonlít rá a legjobban,
// hol vannak a szavai, és hogyan néz ki alatta a háttér. Így az átírt sor a többihez illő marad.
import { FACES, FAMILIES, isSerif } from '../fonts.js';
import { cssFont } from './compose.js';

const EM = 48; // ekkora betűkkel hasonlítunk
const board = (w, h) => new OffscreenCanvas(Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h))).getContext('2d', { willReadFrequently: true });
const toBlob = async (context) => {
  const blob = await context.canvas.convertToBlob({ type: 'image/png' });
  return { blob, url: URL.createObjectURL(blob) };
};

/** Betűk és háttér szétválasztása; csak a sorhoz tartozó összefüggő foltok maradnak. */
function separate({ data, width: w, height: h }, { scale, size, length, left, base }) {
  const counts = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const top = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const back = [10, 5, 0].map((shift) => ((top >> shift) & 31) * 8 + 4);
  const far = new Float32Array(w * h);
  const seen = new Uint32Array(442);
  for (let i = 0; i < far.length; i++) {
    far[i] = Math.hypot(data[i * 4] - back[0], data[i * 4 + 1] - back[1], data[i * 4 + 2] - back[2]);
    const y = Math.floor(i / w);
    if (y > base - 0.55 * size * scale && y < base) seen[Math.floor(far[i])]++;
  }
  // A betűk színe: a sor magjának legjobban elütő képpontjai.
  let most = 441;
  for (let sum = 0; most > 0; most--) { sum += seen[most]; if (sum > w * size * scale * 0.55 * 0.004) break; }
  if (most < 24) return null;

  const labels = new Int32Array(w * h);
  const blobs = [null];
  const stack = [];
  for (let start = 0; start < far.length; start++) {
    if (labels[start] || far[start] < most * 0.3) continue;
    const blob = { x0: w, x1: 0, y0: h, y1: 0 };
    const id = blobs.push(blob) - 1;
    labels[start] = id;
    stack.push(start);
    while (stack.length) {
      const at = stack.pop();
      const [x, y] = [at % w, Math.floor(at / w)];
      blob.x0 = Math.min(blob.x0, x); blob.x1 = Math.max(blob.x1, x);
      blob.y0 = Math.min(blob.y0, y); blob.y1 = Math.max(blob.y1, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [x + dx, y + dy];
          const next = ny * w + nx;
          if (nx >= 0 && nx < w && ny >= 0 && ny < h && !labels[next] && far[next] >= most * 0.3) { labels[next] = id; stack.push(next); }
        }
      }
    }
  }
  let em = size * scale;
  const inside = ({ x0, x1, y0, y1 }) => x0 > 0 && y0 > 0 && x1 < w - 1 && y1 < h - 1
    && (x0 + x1) / 2 > left - 0.3 * em && (x0 + x1) / 2 < left + length * scale + 0.3 * em
    && !(x1 - x0 > 2 * em && y1 - y0 < 0.12 * em);
  const core = blobs.map((blob) => blob && inside(blob) && blob.y0 < base - 0.08 * em && blob.y1 > base - 0.55 * em && blob.y1 - blob.y0 > 0.03 * em);
  // A rejtett szöveg helye és mérete gyakran csak közelítő: a talált betűkhöz igazítjuk.
  const middle = (values) => values.sort((a, b) => a - b)[values.length >> 1];
  const sure = blobs.filter((_, id) => core[id]);
  if (!sure.length) return null;
  base = middle(sure.map(({ y1 }) => y1)) + 1;
  em = Math.max(em, middle(sure.map(({ y0, y1 }) => y1 - y0)) / 0.55);
  const mine = core.slice();
  blobs.forEach((blob, id) => {
    if (!blob || core[id] || !inside(blob)) return;
    // Vessző, pont az alapvonalnál; ékezet közvetlenül egy betű felett.
    if (blob.y0 < base - 0.02 * em && blob.y1 < base + 0.35 * em && blob.y0 > base - 0.3 * em) mine[id] = true;
    else if (blob.y1 < base && blob.y1 - blob.y0 < 0.45 * em) {
      mine[id] = blobs.some((under, k) => core[k] && under.x0 - 0.12 * em < blob.x1 && under.x1 + 0.12 * em > blob.x0
        && under.y0 - blob.y1 > -0.1 * em && under.y0 - blob.y1 < 0.35 * em);
    }
  });
  const list = blobs.map((blob, id) => ({ ...blob, id })).filter(({ id }) => mine[id]);
  if (!list.length) return null;

  const sums = [0, 0, 0, 0];
  for (let i = 0; i < far.length; i++) {
    if (!mine[labels[i]] || far[i] < most * 0.9) continue;
    for (let k = 0; k < 3; k++) sums[k] += data[i * 4 + k];
    sums[3]++;
  }
  const ink = sums.slice(0, 3).map((sum, k) => (sums[3] ? sum / sums[3] : data[k]));
  return { labels, mine, list, back, ink, w, h };
}

const boxOf = (blobs) => ({
  x0: Math.min(...blobs.map((blob) => blob.x0)), x1: Math.max(...blobs.map((blob) => blob.x1)) + 1,
  y0: Math.min(...blobs.map((blob) => blob.y0)), y1: Math.max(...blobs.map((blob) => blob.y1)) + 1,
});

/** A háttér a betűk helyén: soronként a két legközelebbi tiszta képpont közti átmenet. */
function backdrop({ data }, { labels, mine, w, h }, reach) {
  const near = new Uint8Array(w * h); // 1: idegen folt közelében, 2: a sor betűinél
  for (let i = 0; i < labels.length; i++) {
    if (!labels[i]) continue;
    const value = mine[labels[i]] ? 2 : 1;
    const [x, y] = [i % w, Math.floor(i / w)];
    const r = value === 2 ? reach : 1;
    for (let ny = Math.max(0, y - r); ny <= Math.min(h - 1, y + r); ny++) {
      for (let nx = Math.max(0, x - r); nx <= Math.min(w - 1, x + r); nx++) near[ny * w + nx] = Math.max(near[ny * w + nx], value);
    }
  }
  const out = new ImageData(w, h);
  const clean = (y, x, step) => {
    const sum = [0, 0, 0, 0];
    for (; x >= 0 && x < w && sum[3] < 6; x += step) {
      const i = y * w + x;
      if (near[i]) { if (sum[3]) break; continue; }
      for (let k = 0; k < 3; k++) sum[k] += data[i * 4 + k];
      sum[3]++;
    }
    return sum[3] ? { x, rgb: sum.slice(0, 3).map((value) => value / sum[3]) } : null;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (near[y * w + x] !== 2) continue;
      let end = x;
      while (end < w && near[y * w + end] === 2) end++;
      const [a, b] = [clean(y, x - 1, -1), clean(y, end, 1)];
      const [from, to] = [a ?? b, b ?? a];
      for (let k = x; k < end; k++) {
        const share = (k - x + 1) / (end - x + 1);
        const at = (y * w + k) * 4;
        for (let c = 0; c < 3; c++) out.data[at + c] = from ? from.rgb[c] * (1 - share) + to.rgb[c] * share : 255;
        // Ha a betű egy másik rajzhoz ér, azt nem törölhetjük.
        out.data[at + 3] = labels[y * w + k] && !mine[labels[y * w + k]] ? 0 : 255;
      }
      x = end;
    }
  }
  return out;
}

/** Csak a betűk, átlátszó háttérrel. */
function letterPicture({ data }, found, ids, box) {
  const { labels, back, ink, w } = found;
  const [width, height] = [box.x1 - box.x0 + 4, box.y1 - box.y0 + 4];
  const context = board(width, height);
  const out = context.createImageData(width, height);
  const span = ink.map((value, k) => value - back[k]);
  const total = span.reduce((sum, value) => sum + value * value, 0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [px, py] = [x + box.x0 - 2, y + box.y0 - 2];
      if (px < 1 || py < 1 || px >= w - 1 || py >= found.h - 1) continue;
      const i = py * w + px;
      let own = ids.has(labels[i]);
      for (const step of own || labels[i] ? [] : [-1, 1, -w, w]) own ||= ids.has(labels[i + step]);
      if (!own) continue;
      const cover = Math.max(0, Math.min(1, span.reduce((sum, value, k) => sum + value * (data[i * 4 + k] - back[k]), 0) / total));
      const at = (y * width + x) * 4;
      for (let k = 0; k < 3; k++) out.data[at + k] = cover > 0.95 ? data[i * 4 + k] : ink[k];
      out.data[at + 3] = Math.round(cover * 255);
    }
  }
  context.putImageData(out, 0, 0);
  return context;
}

/** Hol állnak a betűk az adott betűtípussal, ha a szöveg pontosan kitölti a képen látott területet. */
function fit(text, face, W, H) {
  const context = fit.context ??= board(1, 1);
  context.font = cssFont({ face }, 100);
  context.letterSpacing = '0px';
  const box = context.measureText(text);
  const [wide, tall] = [box.actualBoundingBoxLeft + box.actualBoundingBoxRight, box.actualBoundingBoxAscent + box.actualBoundingBoxDescent];
  if (!wide || !tall) return null;
  const size = (H / tall) * 100;
  const count = [...text].length;
  const track = count > 1 ? (W - (wide * size) / 100) / (count - 1) : 0;
  return { text, face, size, track, left: (box.actualBoundingBoxLeft * size) / 100, up: (box.actualBoundingBoxAscent * size) / 100 };
}

/** Mennyire tér el a képtől (0: azonos). */
function difference(option, goal, W, H) {
  const { text, face, size, track, left, up } = option;
  const context = difference.context ??= board(1, 1);
  if (context.canvas.width !== goal.width || context.canvas.height !== goal.height) Object.assign(context.canvas, { width: goal.width, height: goal.height });
  context.clearRect(0, 0, goal.width, goal.height);
  context.filter = 'blur(1px)';
  context.font = cssFont({ face }, size);
  context.letterSpacing = `${track}px`;
  context.fillText(text, 4 + left, 4 + up);
  const { data } = context.getImageData(0, 0, goal.width, goal.height);
  let [off, sum] = [0, 0];
  for (let i = 3; i < data.length; i += 4) { off += Math.abs(data[i] - goal.data[i]); sum += data[i] + goal.data[i]; }
  return off / sum + Math.max(0, Math.abs(track / size) - 0.02) * 0.25;
}

async function recognizeFace(text, picture, W, H, allowed) {
  const zoom = EM / (H * 1.1);
  const [w, h] = [W * zoom, H * zoom];
  const context = board(w + 8, h + 8);
  context.imageSmoothingQuality = 'high';
  context.filter = 'blur(1px)';
  context.drawImage(picture.canvas, 2, 2, W, H, 4, 4, w, h);
  const goal = context.getImageData(0, 0, context.canvas.width, context.canvas.height);
  // Csupa nagybetűs feliratoknál a rejtett szöveg gyakran kisbetűs.
  const spellings = [...new Set([text, text.toLocaleUpperCase('hu')])];
  const rate = async (faces) => {
    await Promise.all(faces.map((face) => document.fonts.load(cssFont({ face }, 100), text)));
    return faces.flatMap((face) => spellings.flatMap((spelling) => {
      const option = fit(spelling, face, w, h);
      return option && option.track > -0.12 * option.size ? [{ ...option, off: difference(option, goal, w, h) }] : [];
    })).sort((a, b) => a.off - b.off);
  };
  const rough = await rate(allowed.filter(({ family, weight }) => weight === 400 || (weight === 700 && FAMILIES[family].weights.length > 1)));
  const best = [...new Set(rough.map(({ face }) => face.family))].slice(0, 4);
  const fine = await rate(allowed.filter(({ family }) => best.includes(family)));
  return fine[0] && { ...fine[0], size: fine[0].size / zoom, track: fine[0].track / zoom, left: fine[0].left / zoom, up: fine[0].up / zoom };
}

async function sample(line, render, allowed = FACES) {
  const { size, length } = line;
  const scale = Math.max(3, Math.min(8, 90 / size));
  const area = { u: -1.2 * size, v: -2 * size, w: length + 2.4 * size, h: 3.2 * size };
  const source = await render(area, scale);
  const image = source.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, source.width, source.height);
  const found = separate(image, { scale, size, length, left: -area.u * scale, base: -area.v * scale });
  if (!found) return null;
  const box = boxOf(found.list);
  const whole = letterPicture(image, found, new Set(found.list.map(({ id }) => id)), box);
  const best = await recognizeFace(line.text, whole, box.x1 - box.x0, box.y1 - box.y0, allowed);
  return best && { scale, area, image, found, box, best };
}

/** A fájl saját betűtípusához hasonló beépített, a hiányzó betűk pótlásához. */
export async function similarFace(line, { family, italic }, render) {
  // Hogy talpas és dőlt-e, azt a PDF megmondja.
  const allowed = FACES.filter((face) => isSerif(face.family) === isSerif(family) && (face.italic === Boolean(italic)));
  return (await sample(line, render, allowed))?.best.face ?? null;
}

/**
 * @param line {text, origin, length, size, angle}
 * @param render (view → vászon) a lap egy részlete, a sor irányába forgatva; origin a részleten: (left, base) képpont
 * @returns null, ha nem különíthető el a szöveg, különben {text, chars, words, patch, color, shift}
 *   shift: az alapvonal valódi kezdőpontja a sor irányában mérve, pontban
 */
export async function studyLine(line, render) {
  const seen = await sample(line, render);
  if (!seen) return null;
  const { scale, area, image, found, box, best } = seen;

  // Innentől pontban, az alapvonal valódi kezdőpontjától.
  const shift = [area.u + (box.x0 + best.left) / scale, area.v + (box.y0 + best.up) / scale];
  const unit = best.size / scale;
  const track = best.track / scale;
  const context = fit.context;
  context.font = cssFont({ face: best.face }, 100);
  context.letterSpacing = '0px';
  const wide = (value) => (context.measureText(value).width / 100) * unit;
  const hex = (rgb) => `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
  const letters = [...best.text];
  const places = letters.map((_, i) => wide(letters.slice(0, i).join('')) + track * i);
  places.push(wide(best.text) + track * letters.length);
  const style = { ...best.face, bold: best.face.weight >= 600, font: null, size: unit, stretch: 1, skew: 0, stroke: 0, track, color: hex(found.ink) };
  const chars = letters.map((letter, i) => ({
    letter, part: 0, parts: 1, cell: { ...style, char: letter, u: places[i], v: 0, next: places[i + 1], width: wide(letter) / unit },
  }));

  const spans = [];
  letters.forEach((letter, i) => {
    if (!letter.trim()) return;
    if (i && letters[i - 1].trim()) spans.at(-1).to = i + 1;
    else spans.push({ from: i, to: i + 1, blobs: [] });
  });
  const pixel = (u) => (u + shift[0] - area.u) * scale;
  for (const blob of found.list) {
    const middle = (blob.x0 + blob.x1) / 2;
    const gap = ({ from, to }) => Math.max(pixel(places[from]) - middle, middle - pixel(places[to]), 0);
    spans.reduce((a, b) => (gap(b) < gap(a) ? b : a)).blobs.push(blob);
  }
  const words = await Promise.all(spans.filter(({ blobs }) => blobs.length).map(async ({ from, to, blobs }) => {
    const own = boxOf(blobs);
    const picture = letterPicture(image, found, new Set(blobs.map(({ id }) => id)), own);
    return {
      from, to,
      image: {
        ...await toBlob(picture), w: picture.canvas.width / scale, h: picture.canvas.height / scale,
        x: area.u + (own.x0 - 2) / scale - shift[0], y: area.v + (own.y0 - 2) / scale - shift[1],
      },
    };
  }));

  const reach = Math.max(2, Math.round(scale * 0.6));
  const cover = board(found.w, found.h);
  cover.putImageData(backdrop(image, found, reach), 0, 0);
  return {
    text: best.text, chars, words, shift, off: best.off, color: hex(found.ink),
    patch: { ...await toBlob(cover), u: area.u, v: area.v, w: found.w / scale, h: found.h / scale },
  };
}
