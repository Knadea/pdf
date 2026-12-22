// Lefotózott papír igazítása: négy húzható sarok a fotón, mellette az eredmény.
import { runJob } from './jobs.js';

const $ = (selector) => document.querySelector(selector);
const DEFAULT = [[0.04, 0.04], [0.96, 0.04], [0.96, 0.96], [0.04, 0.96]];

/** A papír sarkai a fotón, vagy null, ha nem látszik rajta egyértelműen papír. */
export const findPaper = (photo) => runJob('paper', { blob: photo }).result.catch((error) => { console.warn('A papír keresése kimaradt', error); return null; });

/** Megmutatja a fotót; az igazított képpel tér vissza, vagy null, ha marad az eredeti. */
export async function adjustPhoto(photo, found, title = 'Fotó igazítása') {
  const dialog = $('#photo-dialog');
  const stage = $('#photo-stage');
  const [url, corners] = [URL.createObjectURL(photo), (found ?? DEFAULT).map((point) => [...point])];
  let [preview, waiting, timer, job] = ['', 0, 0, null];
  dialog.querySelector('h2').textContent = title;
  $('#photo-help').textContent = found
    ? 'Megtaláltam a papírt a fotón. Ha egy sarok nem jó helyen van, húzza arrébb.'
    : 'Húzza a négy kört a papír sarkaira.';
  const image = $('#photo-image');
  image.src = url;
  $('#photo-result').removeAttribute('src');
  await image.decode();

  const look = () => dialog.querySelector('input[name=look]:checked').value;
  const draw = () => {
    stage.querySelector('polygon').setAttribute('points', corners.map(([x, y]) => `${x * 100},${y * 100}`).join(' '));
    stage.querySelectorAll('button').forEach((handle, i) => { handle.style.left = `${corners[i][0] * 100}%`; handle.style.top = `${corners[i][1] * 100}%`; });
  };
  const show = () => {
    clearTimeout(timer);
    dialog.ariaBusy = true;
    timer = setTimeout(async () => {
      const mine = ++waiting;
      job?.cancel();
      job = runJob('straighten', { blob: photo, corners, look: look(), edge: 1000 });
      const result = await job.result.catch(() => null);
      if (mine !== waiting || !result) return;
      URL.revokeObjectURL(preview);
      preview = URL.createObjectURL(result);
      $('#photo-result').src = preview;
      dialog.ariaBusy = false;
    }, 150);
  };
  const move = (i, x, y) => { corners[i] = [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))]; draw(); show(); };
  stage.querySelectorAll('button').forEach((handle, i) => {
    handle.onpointerdown = (event) => {
      event.preventDefault();
      handle.focus();
      handle.setPointerCapture(event.pointerId);
      const box = stage.getBoundingClientRect();
      handle.onpointermove = ({ clientX, clientY }) => move(i, (clientX - box.left) / box.width, (clientY - box.top) / box.height);
      handle.onpointerup = handle.onpointercancel = () => { handle.onpointermove = null; };
    };
    handle.onkeydown = (event) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!step) return;
      event.preventDefault();
      move(i, corners[i][0] + step[0] * 0.005, corners[i][1] + step[1] * 0.005);
    };
  });
  dialog.onchange = show;
  draw();
  show();
  dialog.returnValue = 'cancel';
  await new Promise((done) => { dialog.addEventListener('close', done, { once: true }); dialog.showModal(); });
  clearTimeout(timer);
  waiting++;
  job?.cancel();
  image.removeAttribute('src');
  $('#photo-result').removeAttribute('src');
  URL.revokeObjectURL(url);
  URL.revokeObjectURL(preview);
  return dialog.returnValue === 'ok' ? runJob('straighten', { blob: photo, corners, look: look() }).result : null;
}
