/** Egy feladat külön háttérszálon; `cancel` azonnal leállítja. */
export function runJob(type, job, onProgress = () => {}) {
  const worker = new Worker('engine.js', { type: 'module' });
  let fail;
  const result = new Promise((resolve, reject) => {
    fail = reject;
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') onProgress(data.label, data.value);
      else if (data.type === 'done') resolve(data.result);
      else reject(new Error(data.message));
    };
    worker.onerror = (event) => reject(new Error(event.message));
    worker.postMessage({ type, job });
  }).finally(() => worker.terminate());
  return { result, cancel: () => fail(new DOMException('Megszakítva', 'AbortError')) };
}
