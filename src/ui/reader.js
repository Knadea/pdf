// Megtekintő: a megnyitott PDF egymás alatt görgethető lapokkal, olvasáshoz. A még nem mentett módosítások is látszanak.
import { TextLayer } from 'pdfjs-dist';
import { marksToSvg, viewMatrix, viewSize } from '../marks.js';
import { kindOf, valueOf } from './forms.js';
import { createSide } from './side.js';
import { annotationsOf, linkTarget, pageSize, renderPage, textOf, viewportOf } from './sources.js';

const $ = (selector) => document.querySelector(selector);
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const POINT = 96 / 72; // 100% nagyításnál a lap valódi mérete a képernyőn
const PRINT = 200 / 72;
const MAX_PIXELS = 24e6;

/** Ékezet és kis-nagybetű nélküli alak; minden betűből egy betű lesz, hogy a helye ne változzon. */
const plain = (text) => [...text].map((char) => (
  char.length === 1 ? char.normalize('NFD')[0].toLowerCase()[0] : char)).join('').replace(/\s/g, ' ');

export function createReader({ pages, openLink, setField, typing, onForm }) {
  const box = $('#reader-scroll');
  const views = new Map(); // lapazonosító → {page, node, size, drawn, layer}
  let zoom = null; // null: a lap szélessége kitölti az ablakot
  let scale = 1;
  let run = 0;
  let open = false;
  let aim = null; // {index, top}: ide ugrottunk; a fájl végén a kért lap nem feltétlenül ér a látható rész tetejére
  const side = createSide({ go: (index) => go(index) });

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const view = views.get(target.view.page.id);
      if (view !== target.view) continue;
      view.near = isIntersecting;
      if (isIntersecting) want(view);
      else clear(view); // a messze lévő lapok ne foglalják a memóriát
    }
  }, { root: box, rootMargin: '120% 0px' });

  // ---- kirajzolás
  let busy = 0;
  const queue = new Set();
  const middle = () => box.scrollTop + box.clientHeight / 2;
  const away = ({ node }) => Math.abs(node.offsetTop + node.offsetHeight / 2 - middle());
  function want(view) {
    queue.add(view);
    pump();
  }
  function pump() {
    while (busy < 2 && queue.size) {
      const view = [...queue].reduce((a, b) => (away(b) < away(a) ? b : a));
      queue.delete(view);
      if (!view.near || view.drawn === scale) continue;
      busy++;
      draw(view).catch((error) => console.warn('Nem rajzolható oldal', error)).finally(() => { busy--; pump(); });
    }
  }
  function clear(view) {
    view.layer?.cancel();
    view.canvas.width = view.canvas.height = 0;
    Object.assign(view, { drawn: null, layer: null, divs: null });
    view.node.replaceChildren();
  }
  async function draw(view) {
    const { page, size } = view;
    const mine = scale;
    const turn = view.turn = (view.turn ?? 0) + 1; // közben indult újabb kirajzolás után ez már ne tegyen rá semmit
    view.drawn = null; // ha közben megint más méret kell, ez a félkész állapot ne számítson késznek
    const full = viewSize(page.rotation, size);
    const sharp = Math.min(mine * window.devicePixelRatio, Math.sqrt(MAX_PIXELS / (full.width * full.height)));
    const canvas = await renderPage(page, page.rotation, () => sharp);
    const gone = () => view.turn !== turn || views.get(page.id) !== view || !view.near || !open;
    if (gone()) return;
    if (mine !== scale) { want(view); return; }
    view.layer?.cancel();
    Object.assign(view, { canvas, drawn: mine, divs: null });
    if (view.node.contains(document.activeElement)) document.activeElement.blur(); // a beírt szöveg ne vesszen el
    view.node.replaceChildren(canvas);
    if (view.page !== page) repaint(view).catch((error) => console.warn('Nem rajzolható oldal', error)); // rajzolás közben töltötték ki
    if (page.marks?.length) {
      view.node.insertAdjacentHTML('beforeend', `<svg viewBox="0 0 ${full.width} ${full.height}"><g transform="matrix(${
        viewMatrix(page.rotation, size).join(' ')})">${marksToSvg(page.marks)}</g></svg>`);
    }
    await Promise.all([drawText(view, gone), drawLinks(view, gone), drawFields(view, gone)]);
  }
  /** Kitöltés után csak a lap képe cserélődik, a mezők és a fókusz megmaradnak. */
  async function repaint(view) {
    if (!view.drawn) return;
    const { page, drawn } = view;
    const canvas = await renderPage(page, page.rotation, () => view.canvas.width / viewSize(page.rotation, view.size).width);
    if (view.page !== page || view.drawn !== drawn) return;
    view.canvas.replaceWith(canvas);
    view.canvas = canvas;
    for (const input of view.node.querySelectorAll('.field')) {
      if (input !== document.activeElement) showValue(input, page);
      input.classList.remove('fresh');
    }
  }
  function showValue(input, { form }) {
    const value = valueOf(input.field, form);
    if (typeof value === 'boolean') input.checked = value;
    else if (input.multiple) for (const option of input.options) option.selected = [value].flat().includes(option.value);
    else input.value = value;
  }
  /** Kitölthető mezők a lap képe fölött; a beírt szöveget a lap képe mutatja, gépelés közben a mező. */
  async function drawFields(view, gone) {
    const { page } = view;
    if (page.marks?.some((mark) => !mark.stamp)) return; // a jelölt lapon mentéskor a mezők a lapba égnek
    const fields = (await annotationsOf(page)).filter(kindOf);
    if (!fields.length || gone()) return;
    const viewport = await viewportOf(page, page.rotation, 1);
    if (gone()) return;
    onForm();
    for (const field of fields) {
      const kind = kindOf(field);
      const input = document.createElement(kind === 'area' ? 'textarea' : kind === 'choice' ? 'select' : 'input');
      Object.assign(input, { field, className: `field ${kind}`, title: field.alternativeText || '' });
      input.setAttribute('aria-label', field.alternativeText || field.fieldName || 'Mező');
      place(input, field.rect, viewport);
      const [x1, y1, x2, y2] = field.rect;
      const [w, h] = [Math.abs(x2 - x1), Math.abs(y2 - y1)];
      const turned = viewport.rotation % 180 ? w : h;
      const given = field.defaultAppearanceData?.fontSize ?? 0;
      const size = (kind !== 'area' || given <= 24) && given || (kind === 'area' ? 12 : Math.min(12, turned * 0.7));
      input.style.fontSize = `${size * scale}px`;
      if (kind === 'check' || kind === 'radio') input.type = 'checkbox';
      else if (kind === 'choice') {
        input.multiple = field.multiSelect;
        if (!field.combo) input.size = Math.max(2, Math.floor(h / (size * 1.3)));
        const options = field.options.map(({ displayValue, exportValue }) => new Option(displayValue, exportValue));
        if (!field.multiSelect && !field.options.some(({ exportValue }) => exportValue === valueOf(field, page.form))) options.unshift(new Option('', ''));
        input.append(...options);
      } else {
        if (kind === 'text') input.type = field.password ? 'password' : 'text';
        if (field.maxLen) input.maxLength = field.maxLen;
        input.spellcheck = false;
        input.autocomplete = 'off';
        if (field.textAlignment) input.style.textAlign = ['left', 'center', 'right'][field.textAlignment];
      }
      showValue(input, view.page);
      input.oninput = () => { input.classList.add('fresh'); typing(); };
      // Ha a gépelés végén ugyanaz maradt, nincs újrarajzolás sem.
      input.onblur = () => { if (input.value === String(valueOf(field, view.page.form))) input.classList.remove('fresh'); };
      input.onchange = () => {
        const value = input.type === 'checkbox' ? input.checked : input.multiple ? [...input.selectedOptions].map((option) => option.value) : input.value;
        if (kind === 'radio' && !value) { input.checked = true; return; } // a választógomb kattintásra nem törlődik
        setField(view.page.file, field, value);
      };
      view.node.append(input);
    }
  }
  /** Egy PDF-téglalap helye a lapon százalékban, így nagyításkor is a helyén marad. */
  function place(node, rect, viewport) {
    const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1]);
    const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3]);
    Object.assign(node.style, {
      left: `${(Math.min(x1, x2) / viewport.width) * 100}%`, top: `${(Math.min(y1, y2) / viewport.height) * 100}%`,
      width: `${(Math.abs(x2 - x1) / viewport.width) * 100}%`, height: `${(Math.abs(y2 - y1) / viewport.height) * 100}%`,
    });
  }
  /** Láthatatlan szöveg a kép fölött: ettől jelölhető ki, másolható és kereshető. */
  async function drawText(view, gone) {
    const { page } = view;
    if (hidesText(page)) return;
    const [content, viewport] = [await textOf(page), await viewportOf(page, page.rotation, scale)];
    if (gone()) return;
    const container = document.createElement('div');
    container.className = 'textLayer';
    container.style.setProperty('--total-scale-factor', scale);
    const layer = new TextLayer({ textContentSource: content, container, viewport });
    view.layer = layer;
    view.node.append(container);
    await layer.render().catch((error) => { if (error?.name !== 'AbortException') throw error; });
    if (gone() || view.layer !== layer) return;
    view.divs = layer.textDivs;
    paintHits();
  }
  async function drawLinks(view, gone) {
    const { page } = view;
    const links = (await annotationsOf(page)).filter(({ subtype, url, dest }) => subtype === 'Link' && (url || dest));
    if (!links.length || gone()) return;
    const viewport = await viewportOf(page, page.rotation, 1);
    if (gone()) return;
    for (const { rect, url, dest } of links) {
      const link = document.createElement('a');
      link.href = '#';
      link.title = url ?? 'Ugrás a dokumentumon belül';
      place(link, rect, viewport);
      link.onclick = async (event) => {
        event.preventDefault();
        if (url) { openLink(url); return; }
        const number = await linkTarget(page, dest);
        const target = pages().find((other) => other.file === page.file && other.number === number);
        if (target) go(pages().indexOf(target));
      };
      view.node.append(link);
    }
  }
  // Kitakart vagy átírt lapon a régi szöveg nem jelölhető ki, mert az már nem az, ami látszik.
  const hidesText = ({ marks = [] }) => marks.some((mark) => mark.type === 'box' || mark.replaces);

  // ---- elrendezés
  function fit() {
    const widest = Math.max(1, ...[...views.values()].map(({ page, size }) => viewSize(page.rotation, size).width));
    const whole = (box.clientWidth - 48) / widest;
    scale = zoom === null ? Math.max(0.1, Math.min(whole, 1.5 * POINT)) : zoom * POINT;
  }
  /** Új méret úgy, hogy a nézett hely a helyén maradjon. */
  function layout(anchor = box.clientHeight / 3) {
    const at = [...views.values()].findLast(({ node }) => node.offsetTop <= box.scrollTop + anchor);
    const share = at ? (box.scrollTop + anchor - at.node.offsetTop) / at.node.offsetHeight : 0;
    fit();
    for (const view of views.values()) {
      const { width, height } = viewSize(view.page.rotation, view.size);
      view.node.style.width = `${width * scale}px`;
      view.node.style.height = `${height * scale}px`;
      if (view.near && view.drawn !== scale) want(view);
    }
    if (at) box.scrollTop = at.node.offsetTop + share * at.node.offsetHeight - anchor;
    status();
  }
  /** Csak a kitöltött mezők változtak-e: ilyenkor nem kell újraépíteni a nézetet. */
  const onlyForm = (a, b) => a === b || Object.keys({ ...a, ...b }).every((key) => key === 'form' || a[key] === b[key]);
  async function show(target) {
    const list = pages();
    const now = [...views.values()];
    if (target === undefined && now.length === list.length && now.every(({ page }, i) => onlyForm(page, list[i]))) {
      now.forEach((view, i) => {
        if (view.page === list[i]) return;
        view.page = list[i];
        side.refresh(i, list[i]);
        repaint(view).catch((error) => console.warn('Nem rajzolható oldal', error));
      });
      return;
    }
    const mine = ++run;
    const sizes = await Promise.all(list.map(pageSize));
    if (mine !== run || !open) return;
    const old = new Map(views);
    views.clear();
    list.forEach((page, i) => {
      let view = old.get(page.id);
      if (view?.page !== page) {
        const node = document.createElement('div');
        node.className = 'leaf';
        node.setAttribute('aria-label', `${i + 1}. oldal`);
        view = { page, node, size: sizes[i], canvas: document.createElement('canvas'), drawn: null, near: false };
        node.view = view;
      }
      views.set(page.id, view);
    });
    for (const view of old.values()) if (views.get(view.page.id) !== view) { observer.unobserve(view.node); clear(view); }
    box.replaceChildren(...[...views.values()].map(({ node }) => node));
    $('#reader-count').textContent = `/ ${list.length}`;
    $('#reader-page').max = list.length;
    aim = null;
    side.show(list, sizes);
    layout();
    if (target !== undefined) go(target);
    for (const { node } of views.values()) observer.observe(node);
    if (!$('#reader-search').hidden) search();
  }

  const currentIndex = () => {
    if (aim && Math.abs(box.scrollTop - aim.top) < 2) return aim.index;
    const line = box.scrollTop + box.clientHeight / 3;
    return Math.max(0, [...views.values()].findLastIndex(({ node }) => node.offsetTop <= line));
  };
  function status() {
    const index = currentIndex();
    side.mark(index);
    if (document.activeElement !== $('#reader-page')) $('#reader-page').value = index + 1;
    $('#reader-zoom').textContent = `${Math.round((scale / POINT) * 100)}%`;
    $('#reader-fit').setAttribute('aria-pressed', zoom === null);
  }
  function go(index) {
    const place = Math.max(0, Math.min(views.size - 1, index));
    const view = [...views.values()][place];
    if (view) {
      box.scrollTop = view.node.offsetTop - 16;
      aim = { index: place, top: box.scrollTop };
    }
    status();
  }
  function setZoom(value, anchor) {
    zoom = value === null ? null : Math.max(STEPS[0], Math.min(STEPS.at(-1), value));
    layout(anchor);
  }
  const step = (direction) => {
    const now = scale / POINT;
    setZoom(direction > 0 ? STEPS.find((value) => value > now + 0.01) ?? now : STEPS.findLast((value) => value < now - 0.01) ?? now);
  };

  // ---- keresés
  let hits = []; // {id, from, to} – helyek a lap összefűzött szövegében
  let at = -1;
  let asked = 0;
  /** A lap szövege egyben, és hogy melyik darabja hol kezdődik. */
  async function joined(page) {
    const { items } = await textOf(page);
    const parts = [];
    let text = '';
    for (const { str, hasEOL } of items.filter((item) => item.str !== undefined)) {
      parts.push([text.length, str.length]);
      text += str;
      if (hasEOL) text += ' ';
    }
    return { text: plain(text), parts };
  }
  async function search() {
    const mine = ++asked;
    const wanted = plain($('#reader-query').value).trim();
    hits = [];
    at = -1;
    paintHits();
    $('#reader-hits').textContent = '';
    if (!wanted) return;
    const start = currentIndex();
    let read = 0; // hány lapon van egyáltalán szöveg
    for (const [i, page] of pages().entries()) {
      if (hidesText(page)) continue;
      const { text } = await joined(page);
      if (mine !== asked) return;
      if (text.trim()) read++;
      for (let from = text.indexOf(wanted); from >= 0; from = text.indexOf(wanted, from + wanted.length)) hits.push({ id: page.id, i, from, to: from + wanted.length });
      if (at < 0 && i >= start && hits.at(-1)?.i >= start) jump(hits.findIndex((hit) => hit.i >= start));
    }
    if (at < 0 && hits.length) jump(0);
    paintHits();
    count();
    if (!hits.length) $('#reader-hits').textContent = read ? 'Nincs találat' : 'Ez beszkennelt fájl, a szövege még nem kereshető';
  }
  const count = () => { $('#reader-hits').textContent = hits.length ? `${at + 1} / ${hits.length}` : ''; };
  async function rangeOf({ id, from, to }) {
    const view = views.get(id);
    if (!view?.divs) return null;
    const { parts } = await joined(view.page);
    if (!view.divs) return null;
    const place = (offset, end) => {
      const k = parts.findLastIndex(([start]) => (end ? start < offset : start <= offset));
      const node = view.divs[k]?.firstChild;
      return node ? [node, Math.min(offset - parts[k][0], node.length)] : null;
    };
    const [a, b] = [place(from, false), place(to, true)];
    if (!a || !b) return null;
    const range = new Range();
    range.setStart(...a);
    range.setEnd(...b);
    return range;
  }
  let painting = 0;
  async function paintHits() {
    const mine = ++painting;
    const ranges = await Promise.all(hits.map(rangeOf));
    if (mine !== painting) return;
    CSS.highlights.set('talalat', new Highlight(...ranges.filter((range, i) => range && i !== at)));
    CSS.highlights.set('mostani', new Highlight(...(ranges[at] ? [ranges[at]] : [])));
    // Az új lap szövege csak a kirajzolása után létezik: ekkor görgetünk pontosan a találathoz.
    if (ranges[at] && jumping) {
      jumping = false;
      const place = ranges[at].getBoundingClientRect();
      const frame = box.getBoundingClientRect();
      if (place.top < frame.top + 40 || place.bottom > frame.bottom - 40) box.scrollTop += place.top - frame.top - box.clientHeight / 3;
      if (place.left < frame.left || place.right > frame.right) box.scrollLeft += place.left - frame.left - 40;
    }
  }
  let jumping = false;
  function jump(index) {
    if (!hits.length) return;
    at = (index + hits.length) % hits.length;
    count();
    jumping = true;
    const view = views.get(hits[at].id);
    if (!view?.divs) go(hits[at].i);
    paintHits();
  }
  function toggleSearch(on) {
    $('#reader-search').hidden = !on;
    if (on) { $('#reader-query').focus(); $('#reader-query').select(); if ($('#reader-query').value) search(); return; }
    asked++;
    hits = [];
    at = -1;
    paintHits();
    box.focus();
  }

  // ---- nyomtatás
  /** Minden lap képe egy-egy papírra; a nyomtató kiválasztása a rendszer ablakában történik. */
  async function print(signal, show) {
    const sheets = [];
    const urls = [];
    try {
      for (const [i, page] of pages().entries()) {
        signal.throwIfAborted();
        show('Nyomtatás előkészítése…', i / pages().length);
        const size = await pageSize(page);
        const { width, height } = viewSize(page.rotation, size);
        const rotation = (page.rotation + (width > height ? 90 : 0)) % 360; // a fekvő lap elfordítva tölti ki a papírt
        const full = viewSize(rotation, size);
        const canvas = await renderPage(page, rotation, (v) => Math.min(PRINT, 5000 / Math.max(v.width, v.height)));
        const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.92));
        canvas.width = canvas.height = 0;
        const sheet = document.createElement('div');
        const url = URL.createObjectURL(blob);
        urls.push(url);
        const image = new Image();
        image.src = url;
        await image.decode();
        const paper = document.createElement('div');
        paper.style.aspectRatio = `${full.width} / ${full.height}`;
        paper.style.width = `min(100vw, ${(full.width / full.height) * 100}vh)`;
        paper.append(image);
        if (page.marks?.length) {
          paper.insertAdjacentHTML('beforeend', `<svg viewBox="0 0 ${full.width} ${full.height}"><g transform="matrix(${
            viewMatrix(rotation, size).join(' ')})">${marksToSvg(page.marks)}</g></svg>`);
        }
        sheet.append(paper);
        sheets.push(sheet);
      }
      $('#print').replaceChildren(...sheets);
    } catch (error) {
      urls.forEach((url) => URL.revokeObjectURL(url));
      throw error;
    }
    return () => { $('#print').replaceChildren(); urls.forEach((url) => URL.revokeObjectURL(url)); };
  }

  // ---- gombok
  box.addEventListener('scroll', status, { passive: true });
  box.addEventListener('wheel', (event) => {
    if (!event.ctrlKey) return; // a két ujjas csippentés is így érkezik
    event.preventDefault();
    setZoom((scale / POINT) * Math.exp(-Math.max(-60, Math.min(60, event.deltaY)) / 200), event.clientY - box.getBoundingClientRect().top);
  }, { passive: false });
  new ResizeObserver(() => { if (open && views.size) layout(); }).observe(box);
  $('#reader-out').onclick = () => step(-1);
  $('#reader-in').onclick = () => step(1);
  $('#reader-fit').onclick = () => setZoom(null);
  $('#reader-prev').onclick = () => go(currentIndex() - 1);
  $('#reader-next').onclick = () => go(currentIndex() + 1);
  $('#reader-page').onchange = ({ target }) => { go(Number(target.value) - 1); target.blur(); status(); };
  $('#reader-find').onclick = () => toggleSearch($('#reader-search').hidden);
  $('#reader-search-close').onclick = () => toggleSearch(false);
  $('#reader-query').oninput = search;
  $('#reader-query').onkeydown = (event) => {
    if (event.key === 'Enter') jump(at + (event.shiftKey ? -1 : 1));
    else if (event.key === 'Escape') toggleSearch(false);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  $('#reader-hit-prev').onclick = () => jump(at - 1);
  $('#reader-hit-next').onclick = () => jump(at + 1);

  return {
    print,
    find: () => toggleSearch(true),
    current: () => pages()[currentIndex()]?.id,
    /** Megjelenik, vagy ha már látszik, átveszi a módosításokat; `target`: ide görget. */
    show(target) {
      if (!open) requestAnimationFrame(() => { if (!document.activeElement?.matches('input')) box.focus(); });
      open = true;
      return show(target);
    },
    hide() {
      if (!open) return;
      open = false;
      run++;
      asked++;
      hits = [];
      $('#reader-search').hidden = true;
      for (const view of views.values()) { observer.unobserve(view.node); view.near = false; clear(view); }
      views.clear();
      side.clear();
      box.replaceChildren();
    },
    key(event) {
      const key = event.key.toLowerCase();
      if (event.ctrlKey || event.metaKey) {
        const act = { f: () => toggleSearch(true), '+': () => step(1), '=': () => step(1), '-': () => step(-1), 0: () => setZoom(null) }[key];
        if (act) { event.preventDefault(); act(); }
        return Boolean(act);
      }
      if (event.target.matches('input')) return false;
      const act = {
        arrowleft: () => go(currentIndex() - 1), arrowright: () => go(currentIndex() + 1),
        home: () => go(0), end: () => { box.scrollTop = box.scrollHeight; }, escape: () => toggleSearch(false),
      }[key];
      if (act) { event.preventDefault(); act(); }
      return Boolean(act);
    },
  };
}
