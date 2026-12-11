// IndexedDB stores:
//   received: files received, so the gallery survives a reload.
//             { id, name, callsign, time (ms), data: Blob, preview: Blob | null }
//   sent:     the last files we transmitted, so a BSR (request for missing segments) can be
//             answered with a FIX later. { transportId, name, bytes: Uint8Array, opts, time }
//   recent:   the pictures and files we sent lately, as picked (before scaling), for the Transmit
//             panel's Recent row (EasyPal's list of sent pictures). { id, name, data: Blob,
//             thumb: Blob | null, time }; the newest KEEP_RECENT, one per name and size.
//   log:      the station log, one entry per transmission or reception (see log-format.js for fields),
//             the newest KEEP_LOG kept.
const DB = 'easypal-next';
const KEEP_SENT = 20;
const KEEP_LOG = 5000;
const KEEP_RECENT = 8;

let dbPromise = null;
let blockedHandler = () => {};
// fn(true) when an upgrade waits on another tab of this app that still runs an older version,
// fn(false) once that tab has gone and the database is open.
export function onStoreBlocked(fn) { blockedHandler = fn; }

function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 4);
    // An older version of the page in another tab holds the database open; the upgrade (and every
    // read and write) waits until it closes. Say so rather than hang without a word.
    // Chrome doesn't always fire "blocked" (not when the old tab is in the background), so also
    // say so if opening takes more than a few seconds.
    let blocked = false;
    const block = () => { if (!blocked) { blocked = true; blockedHandler(true); } };
    req.onblocked = block;
    const slow = setTimeout(block, 3000);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('received')) d.createObjectStore('received', { keyPath: 'id', autoIncrement: true });
      if (!d.objectStoreNames.contains('sent')) d.createObjectStore('sent', { keyPath: 'transportId' });
      if (!d.objectStoreNames.contains('log')) d.createObjectStore('log', { keyPath: 'id', autoIncrement: true });
      if (!d.objectStoreNames.contains('recent')) d.createObjectStore('recent', { keyPath: 'id', autoIncrement: true });
    };
    req.onsuccess = () => {
      const d = req.result;
      clearTimeout(slow);
      // A newer version of the page opened in another tab: let it upgrade, and reconnect on next use.
      d.onversionchange = () => { d.close(); dbPromise = null; };
      if (blocked) blockedHandler(false);
      resolve(d);
    };
    // Not open (private mode, storage off, a broken profile): try again next time rather than keep failing.
    req.onerror = () => { clearTimeout(slow); dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

// A write the browser won't keep fails the promise, never leaves it waiting: a full disk (quota)
// aborts the transaction when it commits, with no error event, so "abort" fails it too (issue #31).
function tx(store, mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const result = fn(t.objectStore(store));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new globalThis.DOMException('The write was not kept.', 'AbortError'));
  }));
}

// The browser's storage for this site is full (the error a failed write gives).
export const isQuotaError = (err) => err?.name === 'QuotaExceededError' || err?.name === 'NS_ERROR_DOM_QUOTA_REACHED';

export const addReceived = (rec) => tx('received', 'readwrite', (s) => s.add(rec));   // -> new id
export const allReceived = () => tx('received', 'readonly', (s) => s.getAll());       // oldest first
export const deleteReceived = (id) => tx('received', 'readwrite', (s) => s.delete(id));
export const clearReceived = () => tx('received', 'readwrite', (s) => s.clear());

// Same name, same transport ID: a re-send of a file replaces the older record.
export async function addSent(rec) {
  await tx('sent', 'readwrite', (s) => s.put(rec));
  const all = await tx('sent', 'readonly', (s) => s.getAll());
  all.sort((a, b) => b.time - a.time);
  for (const old of all.slice(KEEP_SENT)) await tx('sent', 'readwrite', (s) => s.delete(old.transportId));
}

// A file sent again moves to the front instead of appearing twice. Returns the list, newest first.
export async function addRecent(rec) {
  const all = await tx('recent', 'readonly', (s) => s.getAll());
  for (const old of all.filter((r) => r.name === rec.name && r.data.size === rec.data.size)) {
    await tx('recent', 'readwrite', (s) => s.delete(old.id));
  }
  await tx('recent', 'readwrite', (s) => s.add(rec));
  return trimRecent();
}
async function trimRecent() {
  const all = (await tx('recent', 'readonly', (s) => s.getAll())).sort((a, b) => b.time - a.time);
  for (const old of all.slice(KEEP_RECENT)) await tx('recent', 'readwrite', (s) => s.delete(old.id));
  return all.slice(0, KEEP_RECENT);
}
export const allRecent = () => trimRecent();
export const deleteRecent = (id) => tx('recent', 'readwrite', (s) => s.delete(id));

export const findSent = (transportId) => tx('sent', 'readonly', (s) => s.get(transportId));

export async function addLog(entry) {
  const id = await tx('log', 'readwrite', (s) => s.add(entry));
  if (id % 100 === 0) {   // trim now and then, not on every entry
    const keys = await tx('log', 'readonly', (s) => s.getAllKeys());
    const old = keys.slice(0, Math.max(0, keys.length - KEEP_LOG));
    if (old.length) await tx('log', 'readwrite', (s) => old.forEach((k) => s.delete(k)));
  }
  return id;
}
export const allLog = () => tx('log', 'readonly', (s) => s.getAll());   // oldest first
export const clearLog = () => tx('log', 'readwrite', (s) => s.clear());
