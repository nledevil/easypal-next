// IndexedDB stores:
//   received: files received, so the gallery survives a reload.
//             { id, name, callsign, time (ms), data: Blob, preview: Blob | null }
//   sent:     the last files we transmitted, so a BSR (request for missing segments) can be
//             answered with a FIX later. { transportId, name, bytes: Uint8Array, opts, time }
const DB = 'easypal-next';
const KEEP_SENT = 20;

let dbPromise = null;
function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('received')) d.createObjectStore('received', { keyPath: 'id', autoIncrement: true });
      if (!d.objectStoreNames.contains('sent')) d.createObjectStore('sent', { keyPath: 'transportId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const result = fn(t.objectStore(store));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
  }));
}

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

export const findSent = (transportId) => tx('sent', 'readonly', (s) => s.get(transportId));
