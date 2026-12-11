// Saved data (issue #31):  node web/test/saved-data.test.mjs
//   C6 the log's CSV export never makes a live spreadsheet formula out of received text (filenames,
//      callsigns, messages), while our own numbers (a negative SNR) stay numbers;
//   C7 a write the browser won't keep (QuotaExceededError, IndexedDB failing) is never silent:
//      store.js fails the promise instead of waiting forever, the gallery card says "not saved" with
//      Download and Retry (and a retry that works keeps it), and the counts don't call it kept.
// Runs store.js, gallery.js and log.js in Node on a pretend IndexedDB whose writes can be made to
// fail as a full disk does (the transaction aborts at commit, with no error event) and a page with
// just the elements they touch.
import { toCsv } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms = 1000) => Promise.race([p.then((v) => ({ v }), (e) => ({ e })), sleep(ms).then(() => 'timeout')]);

// ---------------------------------------------------------------- C6: CSV
console.log('CSV export (C6)');
{
  const t0 = Date.UTC(2026, 11, 3, 21, 34, 39);
  const rows = toCsv([
    { time: t0, dir: 'rx', kind: 'file', callsign: '@K1ABC', name: '=HYPERLINK("http://example.invalid","x")', snr: -12, freqHz: 14233000, seconds: 64.2 },
    { time: t0, dir: 'rx', kind: 'message', callsign: 'N0XYZ', text: '+1+1', note: '-2+3', mode: '\tx' },
    { time: t0, dir: 'rx', kind: 'message', callsign: 'W1AW', text: '\r=1', name: '  =cmd|x' },
    { time: t0, dir: 'rx', kind: 'picture', callsign: 'K1ABC', name: 'photo-1.jpg', snr: '=1+1', freqHz: '-3' },
  ]).split('\n');
  const cells = (line) => line.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, ''));
  const r1 = cells(rows[1]), r2 = cells(rows[2]), r3 = cells(rows[3]), r4 = cells(rows[4]);
  check(r1[4] === '"\'=HYPERLINK(""http://example.invalid"",""x"")"', `an over-the-air =HYPERLINK filename is text (${r1[4]})`);
  check(r1[3] === "'@K1ABC", `a callsign starting with @ is text (${r1[3]})`);
  check(r1[5] === '-12' && r1[6] === '14233000' && r1[8] === '64.2', 'a negative SNR, the frequency and the seconds stay numbers');
  check(r2[10] === "'+1+1" && r2[9] === "'-2+3" && r2[7] === "'\tx", 'a message, a note and a mode starting with + - or tab are text');
  check(r3[10] === '"\'\r=1"' && r3[4] === "'  =cmd|x", 'CR first, and = after spaces, are text too');
  check(r4[5] === "'=1+1" && r4[6] === '-3', 'a number column with a formula in it is text; a plain negative number is not');
  check(r4[4] === 'photo-1.jpg' && r4[3] === 'K1ABC' && r4[2] === 'picture', 'ordinary cells are as before');
}

// ---------------------------------------------------------------- a pretend IndexedDB
const quotaError = () => new DOMException('The quota has been exceeded.', 'QuotaExceededError');
const idb = { failWrites: null, failOpens: 0 };   // failWrites: () => the error a read-write transaction aborts with
const stores = new Map();
let nextId = 1;
const database = {
  objectStoreNames: { contains: (n) => stores.has(n) },
  createObjectStore(n) { stores.set(n, new Map()); },
  transaction(name, mode) {
    const map = stores.get(name);
    const ops = [];
    const t = { error: null };
    const op = (fn) => { const req = {}; ops.push(() => { req.result = fn(); }); return req; };
    t.objectStore = () => ({
      add: (rec) => op(() => { const id = nextId++; map.set(id, { ...rec, id }); return id; }),
      put: (rec) => op(() => { map.set(rec.transportId ?? rec.id, { ...rec }); return rec.id; }),
      get: (k) => op(() => map.get(k)),
      getAll: () => op(() => [...map.values()]),
      getAllKeys: () => op(() => [...map.keys()]),
      delete: (k) => op(() => { map.delete(k); }),
      clear: () => op(() => { map.clear(); }),
    });
    setTimeout(() => {
      // A full disk: the transaction aborts when it commits, and only "abort" fires (as in browsers).
      if (mode === 'readwrite' && idb.failWrites) { t.error = idb.failWrites(); t.onabort?.(); return; }
      ops.forEach((f) => f());
      t.oncomplete?.();
    });
    return t;
  },
};
globalThis.indexedDB = {
  open() {
    const req = {};
    setTimeout(() => {
      if (idb.failOpens > 0) { idb.failOpens--; req.error = new DOMException('Storage is off.', 'UnknownError'); req.onerror?.(); return; }
      req.result = database;
      req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  },
};

// ---------------------------------------------------------------- a page, just enough
class El {
  constructor(tag = 'div', id = '') {
    this.tagName = tag.toUpperCase(); this.id = id; this.className = ''; this.dataset = {}; this.style = {};
    this.children = []; this.parent = null; this._text = ''; this._html = ''; this._q = new Map(); this.attrs = {};
    this.classList = {
      contains: (c) => this.className.split(/\s+/).includes(c),
      add: (c) => { if (!this.classList.contains(c)) this.className = (this.className + ' ' + c).trim(); },
      remove: (c) => { this.className = this.className.split(/\s+/).filter((x) => x && x !== c).join(' '); },
      toggle: (c, on) => ((on ?? !this.classList.contains(c)) ? this.classList.add(c) : this.classList.remove(c)),
    };
  }
  get textContent() { return this.children.length ? this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('') : this._text; }
  set textContent(v) { this.children = []; this._text = String(v); }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = v; this.children = []; this._q.clear(); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener() {}
  append(...n) { for (const c of n) { if (typeof c === 'object') c.parent = this; this.children.push(c); } }
  prepend(...n) { for (const c of n) { c.parent = this; this.children.unshift(c); } }
  replaceChildren(...n) { this.children = []; this.append(...n); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  before() {} after() {}
  *all() { for (const c of this.children) if (typeof c === 'object') { yield c; yield* c.all?.() ?? []; } }
  // ".class": a child made with createElement; anything else: the innerHTML template's element, one per selector.
  querySelector(sel) {
    if (sel.startsWith('.')) return [...this.all()].find((c) => c.classList?.contains(sel.slice(1))) ?? null;
    if (!this._q.has(sel)) this._q.set(sel, new El(sel.split('.')[0]));
    return this._q.get(sel);
  }
  querySelectorAll(sel) { return this.children.filter((c) => typeof c === 'object' && c.tagName === sel.toUpperCase()); }
}
const els = new Map();
const $ = (id) => els.get(id) || els.set(id, new El('div', id)).get(id);
$('log').tBodies = [{ innerHTML: '', insertRow: () => ({ insertCell: () => ({}) }) }];
globalThis.document = {
  getElementById: $, createElement: (tag) => new El(tag), createTextNode: (text) => ({ textContent: text }),
  querySelectorAll: () => [], querySelector: () => null, documentElement: new El('html'), body: new El('body'), addEventListener() {},
};
globalThis.window = globalThis;
const ls = new Map();
globalThis.localStorage = { getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k) };
console.warn = () => {};   // the modules' own warnings, expected here

const store = await import('../store.js');
const { addToGallery } = await import('../gallery.js');
const { log, logEntries } = await import('../log.js');

// ---------------------------------------------------------------- C7: store.js
console.log('Writes the browser will not keep (C7): store.js');
{
  idb.failWrites = quotaError;
  const r = await within(store.addReceived({ name: 'a.jpg', data: new Blob(['x']) }));
  check(r !== 'timeout' && r.e?.name === 'QuotaExceededError', `a write that aborts on quota fails the promise (${r === 'timeout' ? 'waited forever' : r.e?.name ?? 'resolved'})`);
  check(store.isQuotaError?.(r.e) === true, 'and is told apart as "storage full"');
  const l = await within(store.addLog({ time: 1, dir: 'rx', kind: 'picture' }));
  check(l !== 'timeout' && l.e?.name === 'QuotaExceededError', 'so does a log entry');
  idb.failWrites = null;
}
{
  // A database that wouldn't open is tried again on next use, not failed forever.
  // (A fresh copy of store.js, so it opens again.)
  const fresh = await import('../store.js?reopen');
  idb.failOpens = 1;
  const first = await within(fresh.allReceived());
  const second = await within(fresh.allReceived());
  check(first.e && Array.isArray(second.v), `after a failed open, the next use opens it (${first.e ? 'failed' : 'opened'}, then ${second.v ? 'opened' : second === 'timeout' ? 'waited' : 'failed'})`);
}

// ---------------------------------------------------------------- C7: the gallery
console.log('Writes the browser will not keep (C7): the gallery');
{
  idb.failWrites = quotaError;
  const r = await within(addToGallery({ name: 'photo.jpg', callsign: 'K1ABC', time: Date.UTC(2026, 11, 3), freqHz: 14233000, data: new Blob(['jpeg']), preview: null }));
  check(r !== 'timeout', 'a file the browser would not keep is still shown');
  const fig = $('gallery').querySelectorAll('figure')[0];
  const note = fig?.querySelector('.unsaved-note');
  check(fig?.classList.contains('unsaved') && note, 'its card is marked not saved');
  check(/storage for this site is full/.test(note?.textContent ?? ''), `with the reason: storage full ("${note?.textContent}")`);
  check(note?.getAttribute('role') === 'alert', 'said aloud to a screen reader');
  const dl = note && [...note.all()].find((c) => c.tagName === 'A');
  const retry = note && [...note.all()].find((c) => c.tagName === 'BUTTON');
  check(dl?.download === 'photo.jpg' && /^blob:/.test(dl?.href ?? ''), 'it has a Download link for the file');
  check(!/kept/.test($('gallery-count').textContent) && /1 file not saved/.test($('gallery-count').textContent) && $('gallery-count').classList.contains('bad'),
    `the count doesn't call it kept ("${$('gallery-count').textContent}")`);

  // Retry, still full: still marked; then with room: kept.
  await retry?.onclick?.();
  check(fig?.classList.contains('unsaved') && fig?.querySelector('.unsaved-note'), 'a retry that fails leaves it marked');
  idb.failWrites = null;
  const retry2 = [...(fig?.querySelector('.unsaved-note')?.all() ?? [])].find((c) => c.tagName === 'BUTTON');
  await retry2?.onclick?.();
  check(fig && !fig.classList.contains('unsaved') && !fig.querySelector('.unsaved-note') && r.v?.id != null, 'a retry that works keeps it, and the mark goes');
  check($('gallery-count').textContent === '1 file, kept in this browser' && !$('gallery-count').classList.contains('bad'), `the count says kept ("${$('gallery-count').textContent}")`);
  check((await store.allReceived()).some((x) => x.name === 'photo.jpg' && !('saveError' in x)), 'and it is in the store (without the error)');

  // Any other failure: a plainer reason.
  idb.failWrites = () => new DOMException('Broken.', 'UnknownError');
  await within(addToGallery({ name: 'b.bin', callsign: 'N0XYZ', time: 0, data: new Blob(['b']), preview: null }));
  const fig2 = $('gallery').querySelectorAll('figure')[0];
  check(/Not saved in this browser/.test(fig2?.querySelector('.unsaved-note')?.textContent ?? ''), 'another failure says "not saved" too');
  check(/1 file, kept in this browser · 1 file not saved/.test($('gallery-count').textContent), `count of kept and not ("${$('gallery-count').textContent}")`);
  idb.failWrites = null;
}

// ---------------------------------------------------------------- C7: the log
console.log('Writes the browser will not keep (C7): the station log');
{
  idb.failWrites = quotaError;
  log({ dir: 'rx', kind: 'picture', callsign: 'K1ABC', name: 'a.jp2' });
  await sleep(50);
  check(logEntries.length === 1 && /not saved in this browser/.test($('log-count').textContent) && $('log-count').classList.contains('bad'),
    `the log's count says an entry wasn't kept ("${$('log-count').textContent}")`);
  idb.failWrites = null;
}

if (failures) { console.log(`${failures} failed`); process.exit(1); }
console.log('all ok');
process.exit(0);
