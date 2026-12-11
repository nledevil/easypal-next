// Requests to a modem worker, and what happens when it fails: for the keyboard modes' panel
// (modes/keyboard/panel.js), SSTV and RSID (rsid.js). No page, so test/worker-client.test.mjs runs
// it in Node with a stand-in worker.
//
//   const c = workerClient(new Worker(url, { type: 'module' }), { onEvent, onFailed });
//   c.post(msg, transfer)              a message that wants no answer
//   await c.request(msg, transfer)     sent with an id; the worker answers {type:'result', id, result}
//                                      or {type:'error', id, message}
//   c.failed                           '' while the worker works, else why it stopped
//
// The worker's {type:'failed', message} (its modem did not load) and the worker's error event (it
// did not start, or crashed) both mark it dead, once: every request still waiting is rejected
// (otherwise a modem that never loads would leave a transmission waiting for ever), later ones are
// rejected at once, posts are dropped, the worker is terminated, and onFailed(why) is told. Its
// other messages go to onEvent(m).
export function workerClient(w, { onEvent = () => {}, onFailed = () => {} } = {}) {
  const pending = new Map();
  let nextId = 1;
  let failed = '';

  function fail(why) {
    if (failed) return;
    failed = String(why || 'unknown error');
    const err = new Error(failed);
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    try { w.terminate?.(); } catch { /* already gone */ }
    onFailed(failed);
  }

  w.onmessage = (e) => {
    const m = e.data;
    if (failed) return;
    if (m?.type === 'failed') { fail(m.message); return; }
    if ((m?.type === 'result' || m?.type === 'error') && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.result);
      return;
    }
    onEvent(m);
  };
  w.onerror = (e) => fail(e?.message || 'unknown error');

  return {
    post(msg, transfer = []) { if (!failed) w.postMessage(msg, transfer); },
    request(msg, transfer = []) {
      if (failed) return Promise.reject(new Error(failed));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try { w.postMessage({ ...msg, id }, transfer); } catch (err) { pending.delete(id); reject(err); }
      });
    },
    get failed() { return failed; },
  };
}
