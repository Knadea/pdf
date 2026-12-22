/** "1-3, 5" → [[1,3],[5,5]]; hibánál magyar üzenettel dob. */
export function parseRanges(text, count) {
  const parts = text.split(/[,;]/).map((part) => part.trim()).filter(Boolean);
  if (!parts.length) throw new Error('Írja be, melyik oldalak kerüljenek egy fájlba, például: 1-3, 4-7');
  return parts.map((part) => {
    const match = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(part);
    if (!match) throw new Error(`Ezt nem értem: „${part}”. Így írja: 1-3, 4-7`);
    const from = Number(match[1]);
    const to = Number(match[2] ?? match[1]);
    if (from < 1 || to > count || from > to) throw new Error(`„${part}” nem jó: 1 és ${count} közötti oldalak vannak.`);
    return [from, to];
  });
}

export function chunks(count, size) {
  const step = Math.max(1, Math.floor(size) || 1);
  return Array.from({ length: Math.ceil(count / step) }, (_, i) => [i * step + 1, Math.min(count, (i + 1) * step)]);
}

/** Kijelölt lapok áthelyezése a `target` indexű lap elé, a sorrendjük megtartásával. */
export function moveBefore(pages, ids, target) {
  const moving = pages.filter((page) => ids.has(page.id));
  const keep = (page) => !ids.has(page.id);
  return [...pages.slice(0, target).filter(keep), ...moving, ...pages.slice(target).filter(keep)];
}
