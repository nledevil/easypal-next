// New versions offered, not swapped in (#32):  node web/test/update.test.mjs
// update.js with a fake page and service worker container: the button shows for a waiting worker,
// Reload waits for a transmission or reception to end, and the page reloads only when it asked.
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const listeners = (o) => { const l = {}; o.addEventListener = (t, fn) => { (l[t] ||= []).push(fn); }; o.fire = (t) => (l[t] || []).forEach((fn) => fn()); return o; };
function world({ controlled = true, waiting = null } = {}) {
  const posted = [];
  const worker = (state) => listeners({ state, postMessage: (m) => posted.push(m) });
  const reg = listeners({ waiting, installing: null, update: async () => {} });
  const container = listeners({ controller: controlled ? {} : null, register: async () => reg });
  const button = { hidden: true, disabled: false, textContent: 'New version available — Reload', onclick: null };
  const page = { reloads: 0, shown: 0 };
  Object.defineProperty(globalThis, 'navigator', { value: { serviceWorker: container }, configurable: true });
  globalThis.window = { isSecureContext: true, location: { reload: () => { page.reloads++; } } };
  globalThis.document = { getElementById: (id) => (id === 'update-app' ? button : null) };
  return { posted, worker, reg, container, button, page };
}
const { initUpdates } = await import('../update.js');
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms) => (ms >= 60000 ? 0 : realSetInterval(fn, ms));   // not the hourly check

console.log('A waiting version');
{
  const w = world();
  let busy = true;
  w.reg.waiting = w.worker('installed');
  initUpdates({ busy: () => busy, onShow: () => { w.page.shown++; } });
  await tick();
  check(!w.button.hidden && w.page.shown === 1, 'a worker already waiting: the button shows');
  w.button.onclick();
  check(w.posted.length === 0 && w.button.disabled && w.page.reloads === 0, 'pressed while transmitting or receiving: nothing yet, the button says it waits');
  await tick(1100);
  check(w.posted.length === 0, '…still busy, still waiting');
  busy = false;
  await tick(1100);
  check(w.posted.length === 1 && w.posted[0].type === 'skip-waiting', 'once idle: the waiting worker is asked to take over');
  check(w.page.reloads === 0, 'no reload before it has');
  w.container.fire('controllerchange');
  check(w.page.reloads === 1, 'it took over: the page reloads');
}

console.log('A version found while running');
{
  const w = world();
  initUpdates({});
  await tick();
  check(w.button.hidden, 'nothing waiting: no button');
  const nw = w.worker('installing');
  w.reg.installing = nw;
  w.reg.fire('updatefound');
  nw.state = 'installed'; nw.fire('statechange');
  check(!w.button.hidden, 'a new worker installed: the button shows');
  check(w.page.reloads === 0 && w.posted.length === 0, 'and nothing reloads or swaps by itself');
  w.container.fire('controllerchange');   // another tab pressed Reload
  check(w.page.reloads === 0 && !w.button.hidden, 'taken over from another tab: no reload here, the button stays');
  w.button.onclick();
  check(w.page.reloads === 1, 'pressed then (idle): reloads');
}

console.log('The first visit');
{
  const w = world({ controlled: false });
  initUpdates({});
  await tick();
  w.container.fire('controllerchange');   // the first worker claiming the page
  check(w.button.hidden && w.page.reloads === 0, 'the first install taking the page: no button, no reload');
  w.reg.waiting = null;
  const nw = w.worker('installing');
  w.reg.installing = nw; w.reg.fire('updatefound');
  w.container.controller = {};
  nw.state = 'installed'; nw.fire('statechange');
  check(!w.button.hidden, 'a later version in the same visit: the button');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
