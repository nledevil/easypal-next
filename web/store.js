// Received files, kept in IndexedDB so the gallery survives a reload.
// Record: { id, name, callsign, time (ms), data: Blob, preview: Blob | null }
const DB = 'easypal-next';
const STORE = 'received';

let dbPromise = null;
function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
  }));
}

export function addReceived(rec) {
  return tx('readwrite', (s) => s.add(rec));   // resolves to the new id
}

export function allReceived() {
  return tx('readonly', (s) => s.getAll());    // oldest first
}

export function deleteReceived(id) {
  return tx('readwrite', (s) => s.delete(id));
}

export function clearReceived() {
  return tx('readwrite', (s) => s.clear());
}
