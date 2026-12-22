// A megtekintő oldalsávja: a lapok kis képei és – ha a fájlban van – a tartalomjegyzék.
import { marksToSvg, viewMatrix, viewSize } from '../marks.js';
import { outlineOf, thumbnail } from './sources.js';

const $ = (selector) => document.querySelector(selector);
const MOST_CHAPTERS = 3000;

export function createSide({ go }) {
  const side = $('#reader-side');
  const thumbs = $('#side-pages');
  const chapters = $('#side-chapters');
  let items = []; // {page, size, node, near} a lapok sorrendjében
  let current = -1;
  let run = 0;
  let wanted = localStorage.getItem('oldalsav') !== 'nem'; // a felhasználó legutóbbi választása
  let tab = 'pages';

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      target.item.near = isIntersecting;
      if (isIntersecting) draw(target.item);
    }
  }, { root: thumbs, rootMargin: '400px 0px' });

  async function draw(item) {
    const { page, size } = item;
    if (item.drawn === page) return;
    const thumb = await thumbnail(page, () => item.near && item.page === page);
    if (!thumb || item.page !== page) return;
    item.drawn = page;
    const view = viewSize(page.rotation, size);
    const image = new Image();
    image.src = thumb.url;
    image.alt = '';
    image.style.width = `${(size.width / view.width) * 100}%`;
    image.style.transform = `translate(-50%, -50%) rotate(${page.rotation}deg)`;
    const paper = item.node.querySelector('.mini');
    paper.replaceChildren(image);
    if (page.marks?.length) {
      paper.insertAdjacentHTML('beforeend', `<svg viewBox="0 0 ${view.width} ${view.height}"><g transform="matrix(${
        viewMatrix(page.rotation, size).join(' ')})">${marksToSvg(page.marks)}</g></svg>`);
    }
  }

  /** Csak a sávot görgeti, és csak akkor, ha a jelölt sor kilógna belőle. */
  function reveal(node) {
    const list = node.parentElement;
    if (node.offsetTop < list.scrollTop + 8) list.scrollTop = node.offsetTop - 8;
    else if (node.offsetTop + node.offsetHeight > list.scrollTop + list.clientHeight - 8) list.scrollTop = node.offsetTop + node.offsetHeight - list.clientHeight + 8;
  }
  function paint() {
    const here = items[current]?.node;
    const chapter = [...chapters.children].findLast((node) => node.target <= current);
    for (const [list, node] of [[thumbs, here], [chapters, chapter]]) {
      const last = list.querySelector('[aria-current]');
      if (last !== node) {
        last?.removeAttribute('aria-current');
        node?.setAttribute('aria-current', 'true');
      }
      if (node && !list.hidden) reveal(node);
    }
  }

  function arrange() {
    const shown = wanted && items.length > 1;
    const both = chapters.childElementCount > 0;
    const now = both ? tab : 'pages';
    $('#reader-side-toggle').hidden = items.length < 2;
    $('#reader-side-toggle').setAttribute('aria-pressed', shown);
    side.hidden = !shown;
    side.classList.toggle('wide', now === 'chapters');
    $('#side-tabs').hidden = !both;
    thumbs.hidden = now !== 'pages';
    chapters.hidden = now !== 'chapters';
    for (const button of $('#side-tabs').children) button.setAttribute('aria-pressed', button.dataset.tab === now);
    if (shown) paint();
  }

  async function readChapters(list, mine) {
    const found = [];
    for (const file of new Set(list.map((page) => page.file))) {
      for (const { title, depth, number } of await outlineOf(file, MOST_CHAPTERS)) {
        const target = list.findIndex((page) => page.file === file && page.number === number);
        if (target >= 0) found.push({ title, depth, target });
      }
      if (mine !== run) return;
    }
    found.sort((a, b) => a.target - b.target); // az átrendezett lapoknál is sorban; az azonos lapon lévők sorrendje marad
    chapters.replaceChildren(...found.map(({ title, depth, target }) => {
      const node = document.createElement('button');
      const [name, number] = [document.createElement('span'), document.createElement('small')];
      name.textContent = title;
      number.textContent = target + 1;
      node.title = title;
      node.style.paddingLeft = `${10 + Math.min(depth, 5) * 14}px`;
      node.append(name, number);
      node.onclick = () => go(target);
      node.target = target;
      return node;
    }));
    arrange();
  }

  $('#reader-side-toggle').onclick = () => {
    wanted = !wanted;
    localStorage.setItem('oldalsav', wanted ? 'igen' : 'nem');
    arrange();
  };
  $('#side-tabs').onclick = ({ target }) => {
    if (!target.dataset.tab) return;
    tab = target.dataset.tab;
    arrange();
  };

  return {
    /** Új lapsorrend; a változatlan lapok kis képe megmarad. */
    show(list, sizes) {
      const mine = ++run;
      observer.disconnect();
      const old = new Map(items.map((item) => [item.page, item]));
      items = list.map((page, i) => {
        const node = document.createElement('button');
        const view = viewSize(page.rotation, sizes[i]);
        node.innerHTML = `<span class="mini"></span><small>${i + 1}</small>`;
        node.setAttribute('aria-label', `${i + 1}. oldal`);
        const paper = node.firstChild;
        paper.style.aspectRatio = `${view.width} / ${view.height}`;
        paper.style.width = `${Math.min(1, view.width / view.height) * 100}%`; // az álló és a fekvő lap is ugyanakkora helyen fér el
        const before = old.get(page);
        if (before?.drawn === page) paper.append(...before.node.firstChild.childNodes);
        const item = { page, size: sizes[i], node, near: false, drawn: before?.drawn === page ? page : null };
        node.item = item;
        node.onclick = () => go(i);
        return item;
      });
      thumbs.replaceChildren(...items.map(({ node }) => node));
      chapters.replaceChildren();
      current = -1;
      arrange();
      items.forEach(({ node }) => observer.observe(node));
      readChapters(list, mine).catch((error) => console.warn('Nem olvasható a tartalomjegyzék', error));
    },
    /** Kitöltött mező után csak az adott lap kis képe újul meg. */
    refresh(index, page) {
      const item = items[index];
      if (!item) return;
      item.page = page;
      if (item.near) draw(item);
    },
    mark(index) {
      if (index === current) return;
      current = index;
      if (!side.hidden) paint();
    },
    clear() {
      run++;
      observer.disconnect();
      items = [];
      tab = 'pages';
      thumbs.replaceChildren();
      chapters.replaceChildren();
    },
  };
}
