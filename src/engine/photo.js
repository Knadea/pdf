// Lefotózott papír: a lap sarkainak megkeresése, kiegyenesítés és kivilágosítás. Minden helyben, külső könyvtár nélkül.
const DETECT = 480; // ekkora kicsinyített képen keressük a sarkokat
const MAX_EDGE = 3508;
const A4 = Math.SQRT2;

async function pixels(blob, edge) {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const [width, height] = [bitmap.width, bitmap.height].map((n) => Math.max(1, Math.round(n * scale)));
  const paint = new OffscreenCanvas(width, height).getContext('2d', { alpha: false, willReadFrequently: true });
  paint.imageSmoothingQuality = 'high';
  paint.fillStyle = '#fff';
  paint.fillRect(0, 0, width, height);
  paint.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return paint.getImageData(0, 0, width, height);
}

/** Átlagolás k sugarú négyzettel, két irányban külön. */
function blur(source, width, height, k) {
  let from = source;
  for (const [step, length, lines, jump] of [[1, width, height, width], [width, height, width, 1]]) {
    const to = new Float32Array(from.length);
    for (let line = 0; line < lines; line++) {
      const start = line * jump;
      let sum = 0;
      const value = (i) => from[start + Math.max(0, Math.min(length - 1, i)) * step];
      for (let i = -k; i <= k; i++) sum += value(i);
      for (let i = 0; i < length; i++) {
        to[start + i * step] = sum / (2 * k + 1);
        sum += value(i + k + 1) - value(i - k);
      }
    }
    from = to;
  }
  return from;
}

/** A küszöbnél világosabb legnagyobb összefüggő folt soronkénti szélei és területe. */
function largest(map, width, height, limit) {
  const seen = new Uint8Array(map.length);
  const stack = new Int32Array(map.length);
  let best = null;
  for (let first = 0; first < map.length; first++) {
    if (seen[first] || map[first] < limit) continue;
    let [top, area] = [0, 0];
    const edges = new Map();
    stack[top++] = first;
    seen[first] = 1;
    while (top) {
      const at = stack[--top];
      const [x, y] = [at % width, Math.floor(at / width)];
      area++;
      const row = edges.get(y);
      if (!row) edges.set(y, [x, x]);
      else { if (x < row[0]) row[0] = x; if (x > row[1]) row[1] = x; }
      for (const next of [x > 0 && at - 1, x < width - 1 && at + 1, y > 0 && at - width, y < height - 1 && at + width]) {
        if (next === false || seen[next] || map[next] < limit) continue;
        seen[next] = 1;
        stack[top++] = next;
      }
    }
    if (!best || area > best.area) best = { area, edges };
  }
  return best;
}

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
function hullOf(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list) => {
    const out = [];
    for (const point of list) {
      while (out.length > 1 && cross(out.at(-2), out.at(-1), point) <= 0) out.pop();
      out.push(point);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}
const areaOf = (polygon) => Math.abs(polygon.reduce((sum, [x, y], i) => {
  const [nx, ny] = polygon[(i + 1) % polygon.length];
  return sum + x * ny - nx * y;
}, 0)) / 2;

/** A burok négyszöggé egyszerűsítve: mindig azt az oldalt hagyjuk el, amelyik a legkisebb területtel növeli. */
function quadOf(hull) {
  let shape = hull;
  while (shape.length > 4) {
    let best = null;
    for (let i = 0; i < shape.length; i++) {
      const [a, b, c, d] = [-1, 0, 1, 2].map((k) => shape[(i + k + shape.length) % shape.length]);
      const [r, s] = [[b[0] - a[0], b[1] - a[1]], [c[0] - d[0], c[1] - d[1]]];
      const bottom = r[0] * s[1] - r[1] * s[0];
      if (bottom > -1e-9) continue; // a két szomszédos oldal csak így találkozik a burkon kívül
      const t = ((c[0] - b[0]) * s[1] - (c[1] - b[1]) * s[0]) / bottom;
      if (t < 0) continue;
      const corner = [b[0] + r[0] * t, b[1] + r[1] * t];
      const extra = areaOf([b, corner, c]);
      if (!best || extra < best.extra) best = { i, corner, extra };
    }
    if (!best) return null;
    const { i, corner } = best;
    const next = (i + 1) % shape.length;
    shape = shape.map((point, k) => (k === i ? corner : point)).filter((_, k) => k !== next);
  }
  return shape.length === 4 ? shape : null;
}

/** Bal felső, jobb felső, jobb alsó, bal alsó sorrend. */
function ordered(quad) {
  const [cx, cy] = [0, 1].map((k) => quad.reduce((sum, point) => sum + point[k], 0) / 4);
  const around = [...quad].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  const first = around.reduce((best, point, i) => (point[0] + point[1] < around[best][0] + around[best][1] ? i : best), 0);
  return around.map((_, i) => around[(first + i) % 4]);
}

/** A papír négy sarka 0 és 1 közötti arányban, vagy null, ha nem látszik egyértelműen papír a képen. */
export async function findPaper(blob) {
  const { data, width, height } = await pixels(blob, DETECT);
  const map = new Float32Array(width * height);
  for (let i = 0; i < map.length; i++) {
    const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
    const high = Math.max(r, g, b);
    map[i] = high - 1.2 * (high - Math.min(r, g, b)); // a papír világos és színtelen
  }
  const smooth = blur(map, width, height, 2);
  const total = width * height;
  const levels = [...smooth].filter((_, i) => i % 7 === 0).sort((a, b) => a - b);
  const [low, high] = [levels[Math.floor(levels.length * 0.02)], levels[Math.floor(levels.length * 0.98)]];
  if (high - low < 40) return null;
  let best = null;
  for (let share = 0.3; share < 0.9; share += 0.05) {
    const blob = largest(smooth, width, height, low + (high - low) * share);
    if (!blob || blob.area < total * 0.12) continue;
    const quad = quadOf(hullOf([...blob.edges].flatMap(([y, [a, b]]) => [[a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1]])));
    if (!quad) continue;
    const area = areaOf(quad);
    const inside = quad.every(([x, y]) => x > -width * 0.06 && y > -height * 0.06 && x < width * 1.06 && y < height * 1.06);
    const touching = quad.filter(([x, y]) => (x < 2 || x > width - 2) && (y < 2 || y > height - 2)).length;
    const fill = blob.area / area; // a betűk lyukai miatt nem egészen 1
    if (!inside || fill < 0.72 || area > total * 0.97 || touching > 2) continue;
    // Egyenes szélű folt kell: a burok és a négyszög területe majdnem azonos.
    if (!best || fill > best.fill) best = { quad, fill };
  }
  if (!best) return null;
  const corners = ordered(best.quad);
  const angle = (i) => {
    const [a, b, c] = [corners[(i + 3) % 4], corners[i], corners[(i + 1) % 4]];
    const [u, v] = [[a[0] - b[0], a[1] - b[1]], [c[0] - b[0], c[1] - b[1]]];
    return (Math.acos((u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v))) * 180) / Math.PI;
  };
  if ([0, 1, 2, 3].some((i) => !(angle(i) > 50 && angle(i) < 130))) return null;
  // Egy hajszállal beljebb, hogy az asztal széle ne látszódjon sötét csíkként.
  const [cx, cy] = [0, 1].map((k) => corners.reduce((sum, point) => sum + point[k], 0) / 4);
  const inward = (value, center, size) => Math.max(0, Math.min(1, (value + (center - value) * 0.012) / size));
  return corners.map(([x, y]) => [inward(x, cx, width), inward(y, cy, height)]);
}

/** Az egységnégyzet → négyszög vetítés együtthatói. */
function projection([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
  const [dx1, dx2, dx3] = [x1 - x2, x3 - x2, x0 - x1 + x2 - x3];
  const [dy1, dy2, dy3] = [y1 - y2, y3 - y2, y0 - y1 + y2 - y3];
  const bottom = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / bottom;
  const h = (dx1 * dy3 - dx3 * dy1) / bottom;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
}

function straightened({ data, width, height }, corners) {
  const quad = corners.map(([x, y]) => [x * width, y * height]);
  const edge = (i, j) => Math.hypot(quad[i][0] - quad[j][0], quad[i][1] - quad[j][1]);
  let [w, h] = [Math.max(edge(0, 1), edge(3, 2)), Math.max(edge(0, 3), edge(1, 2))];
  // A ferde fotón a lap aránya torzul; ami közel A4-es, az legyen pontosan az.
  const ratio = Math.max(w, h) / Math.min(w, h);
  if (ratio > 1.2 && ratio < 1.65) { if (w > h) h = w / A4; else w = h / A4; }
  const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
  [w, h] = [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))];
  const [a, b, c, d, e, f, g, k] = projection(quad);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const z = g * u + k * v + 1;
      const sx = Math.max(0, Math.min(width - 1.001, (a * u + b * v + c) / z - 0.5));
      const sy = Math.max(0, Math.min(height - 1.001, (d * u + e * v + f) / z - 0.5));
      const [ix, iy] = [sx | 0, sy | 0];
      const [fx, fy] = [sx - ix, sy - iy];
      const at = (iy * width + ix) * 4;
      const below = height > 1 ? width * 4 : 0;
      const o = (y * w + x) * 4;
      for (let n = 0; n < 3; n++) {
        out[o + n] = (data[at + n] * (1 - fx) + data[at + 4 + n] * fx) * (1 - fy)
          + (data[at + below + n] * (1 - fx) + data[at + below + 4 + n] * fx) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return new ImageData(out, w, h);
}

/** A papír eredeti fehérje helyenként, az árnyékokkal együtt: ezzel elosztva a lap egyenletesen fehér lesz. */
function brighten({ data, width, height }, gray) {
  const tile = Math.max(8, Math.round(Math.max(width, height) / 60));
  const [cols, rows] = [Math.ceil(width / tile), Math.ceil(height / tile)];
  const papers = [0, 1, 2].map((n) => {
    const grid = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const counts = new Uint32Array(256);
        let count = 0;
        for (let y = r * tile; y < Math.min(height, (r + 1) * tile); y += 2) {
          for (let x = c * tile; x < Math.min(width, (c + 1) * tile); x += 2) { counts[data[(y * width + x) * 4 + n]]++; count++; }
        }
        let [value, above] = [255, 0];
        while (value > 0 && (above += counts[value]) < count * 0.2) value--;
        grid[r * cols + c] = value;
      }
    }
    // A sötét ábrák közepén a környező papír fehérje számít.
    const wide = new Float32Array(grid.length);
    const reach = 3;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let top = 0;
        for (let y = Math.max(0, r - reach); y <= Math.min(rows - 1, r + reach); y++) {
          for (let x = Math.max(0, c - reach); x <= Math.min(cols - 1, c + reach); x++) top = Math.max(top, grid[y * cols + x]);
        }
        wide[r * cols + c] = grid[r * cols + c] > top * 0.75 ? grid[r * cols + c] : top;
      }
    }
    return blur(wide, cols, rows, 1);
  });
  const [black, white] = gray ? [0.28, 0.86] : [0.12, 0.93];
  for (let y = 0; y < height; y++) {
    const gy = Math.max(0, Math.min(rows - 1.001, (y + 0.5) / tile - 0.5));
    const r = Math.min(Math.max(0, rows - 2), gy | 0);
    const fy = rows > 1 ? gy - r : 0;
    for (let x = 0; x < width; x++) {
      const gx = Math.max(0, Math.min(cols - 1.001, (x + 0.5) / tile - 0.5));
      const c = Math.min(Math.max(0, cols - 2), gx | 0);
      const fx = cols > 1 ? gx - c : 0;
      const at = r * cols + c;
      const [right, down] = [cols > 1 ? 1 : 0, rows > 1 ? cols : 0];
      const o = (y * width + x) * 4;
      let sum = 0;
      for (let n = 0; n < 3; n++) {
        const paper = (papers[n][at] * (1 - fx) + papers[n][at + right] * fx) * (1 - fy) + (papers[n][at + down] * (1 - fx) + papers[n][at + down + right] * fx) * fy;
        const value = ((data[o + n] / Math.max(40, paper)) - black) / (white - black);
        data[o + n] = value * 255;
        sum += data[o + n];
      }
      if (gray) data[o] = data[o + 1] = data[o + 2] = sum / 3;
    }
  }
}

/** look: "szines", "fekete" vagy "eredeti"; edge: legnagyobb oldal (az előnézethez kisebb). */
export async function straighten(blob, corners, look, edge = MAX_EDGE * 1.4) {
  const image = straightened(await pixels(blob, edge), corners);
  if (look !== 'eredeti') brighten(image, look === 'fekete');
  const canvas = new OffscreenCanvas(image.width, image.height);
  canvas.getContext('2d').putImageData(image, 0, 0);
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
}
