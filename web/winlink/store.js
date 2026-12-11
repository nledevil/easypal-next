// The Winlink mailbox, kept in this browser (IndexedDB): Inbox, Outbox, Sent and Archive.
//
// Each message is kept as its B2F wire bytes (message.js), so what is exported, sent or received is exactly what
// was stored, with a few fields copied out for the folder lists. The B2F session (session.js) uses three calls:
//   outbox()            -> Promise<Message[]>   the messages waiting to go, oldest first
//   markSent(mid)       -> Promise<boolean>     one went out: it moves to Sent
//   addReceived(msg)    -> Promise<boolean>     one came in: into the Inbox, unless a message with that MID is
//                                                already kept here (in any folder), then false and nothing changes
//
// Its own database ('easypal-next-winlink'), not a store in store.js's: the mailbox can then be added and grow
// without upgrading the database the gallery and the log use. Record:
//   { mid, folder, bytes: Uint8Array, added (ms), date (ms | null), from, to: [..], cc: [..], subject, size,
//     files: number, unread: boolean }
// createMailbox(backend) takes any { get, put, add, update, delete, getAll, clear } (memoryBackend() for the tests).
// add(rec) and update(mid, fn) are each one read-write transaction, so two tabs or two calls can't race:
//   add(rec)         -> Promise<boolean>   false (nothing written) if a record with that MID exists (objectStore.add)
//   update(mid, fn)  -> Promise<rec|null>  fn(current record or undefined) returns the new record, or null for no
//                                          change; read and write happen in the same transaction
import { Message, formatAddress } from './message.js';

export const FOLDERS = ['inbox', 'outbox', 'sent', 'archive'];
const DB = 'easypal-next-winlink';
const STORE = 'messages';

/** The fields a folder list shows, from a Message (and its bytes). */
export function summarize(message, bytes, folder, extra = {}) {
  let date = null;
  try { date = message.date?.getTime() ?? null; } catch { date = null; }
  return {
    mid: message.mid,
    folder,
    bytes,
    added: Date.now(),
    date,
    from: message.header.get('From') ? formatAddress(message.from) : '',
    to: message.to.map(formatAddress),
    cc: message.cc.map(formatAddress),
    subject: message.subject(),
    size: bytes.length,
    files: message.files.length,
    unread: false,
    ...extra,
  };
}

export function memoryBackend() {
  const map = new Map();
  const copy = (r) => (r ? { ...r, bytes: r.bytes.slice() } : undefined);
  return {
    async get(mid) { return copy(map.get(mid)); },
    async put(rec) { map.set(rec.mid, copy(rec)); },
    // No await between the check and the write: each is atomic, like one IndexedDB transaction.
    async add(rec) { if (map.has(rec.mid)) return false; map.set(rec.mid, copy(rec)); return true; },
    async update(mid, fn) {
      const next = fn(copy(map.get(mid)));
      if (!next) return null;
      map.set(mid, copy(next));
      return copy(next);
    },
    async delete(mid) { map.delete(mid); },
    async getAll() { return [...map.values()].map(copy); },
    async clear() { map.clear(); },
  };
}

export function indexedDbBackend(idb = globalThis.indexedDB) {
  let dbPromise = null;
  const db = () => (dbPromise ??= new Promise((resolve, reject) => {
    const req = idb.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'mid' });
    };
    req.onsuccess = () => {
      const d = req.result;
      d.onversionchange = () => { d.close(); dbPromise = null; };
      resolve(d);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  }));
  const tx = (mode, fn) => db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
  return {
    get: (mid) => tx('readonly', (s) => s.get(mid)),
    put: (rec) => tx('readwrite', (s) => s.put(rec)),
    // objectStore.add fails with a ConstraintError for a key already there: that is our "duplicate", not an error.
    add: (rec) => tx('readwrite', (s) => {
      const out = { result: true };
      const req = s.add(rec);
      req.onerror = (e) => {
        if (req.error?.name !== 'ConstraintError') return;
        out.result = false;
        e.preventDefault(); // don't abort the transaction
        e.stopPropagation(); // nor reach the transaction's onerror
      };
      return out;
    }),
    // Read, decide and write in one read-write transaction (it stays alive while we answer the get).
    update: (mid, fn) => tx('readwrite', (s) => {
      const out = { result: null };
      const req = s.get(mid);
      req.onsuccess = () => {
        const next = fn(req.result);
        if (next) { s.put(next); out.result = next; }
      };
      return out;
    }),
    delete: (mid) => tx('readwrite', (s) => s.delete(mid)),
    getAll: () => tx('readonly', (s) => s.getAll()),
    clear: () => tx('readwrite', (s) => s.clear()),
  };
}

export function createMailbox(backend = indexedDbBackend()) {
  const listeners = new Set();
  const changed = () => { for (const fn of listeners) { try { fn(); } catch (err) { console.warn(err); } } };
  const toMessage = (rec) => Message.parse(rec.bytes);

  // bytes: the wire format as it came (an import keeps the file byte for byte), else built from the message.
  // Added only if no record has that MID yet (one transaction); null if one does.
  async function add(message, folder, extra, bytes = message.toBytes()) {
    const rec = summarize(Message.parse(bytes), bytes, folder, extra);
    if (!(await backend.add(rec))) return null;
    changed();
    return rec;
  }
  // A conditional change in one transaction: fn(rec) returns the new record or null. The new record, or null.
  async function update(mid, fn) {
    const rec = await backend.update(mid, (r) => (r ? fn(r) : null));
    if (rec) changed();
    return rec;
  }

  const mailbox = {
    FOLDERS,
    /** fn() after anything changes (the dialog redraws its list). */
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** A folder's records, newest first (by the message's date, then when it was added). */
    async list(folder) {
      const all = (await backend.getAll()).filter((r) => r.folder === folder);
      return all.sort((a, b) => (b.date ?? b.added) - (a.date ?? a.added) || b.added - a.added);
    },
    /** { inbox: n, ... } and the inbox's unread count. */
    async counts() {
      const out = Object.fromEntries(FOLDERS.map((f) => [f, 0]));
      let unread = 0;
      for (const r of await backend.getAll()) { out[r.folder] = (out[r.folder] || 0) + 1; if (r.folder === 'inbox' && r.unread) unread++; }
      return { ...out, unread };
    },
    get: (mid) => backend.get(mid),
    async message(mid) { const rec = await backend.get(mid); return rec ? toMessage(rec) : null; },
    async has(mid) { return !!(await backend.get(mid)); },

    /** A message written here: checked (validate() throws a B2fError naming the field), then into the Outbox. */
    async addOutgoing(message) {
      message.validate();
      const rec = await add(message, 'outbox');
      if (!rec) throw new Error(`A message with MID ${message.mid} is already in the mailbox`);
      return rec;
    },

    /** For the session: the messages waiting in the Outbox, oldest first. */
    async outbox() {
      const recs = (await mailbox.list('outbox')).reverse();
      const out = [];
      for (const r of recs) {
        try { out.push(toMessage(r)); } catch (err) { console.warn(`outbox: ${r.mid} not readable:`, err); }
      }
      return out;
    },

    /** For the session: a message from the Outbox went out; it moves to Sent. False if it isn't in the Outbox. */
    async markSent(mid) {
      return !!(await update(mid, (r) => (r.folder === 'outbox' ? { ...r, folder: 'sent', sentAt: Date.now() } : null)));
    },

    /** For the session: a message came in. Into the Inbox, unread; false (and nothing kept) for a MID already here. */
    async addReceived(message, folder = 'inbox') {
      const raw = message instanceof Uint8Array ? message : undefined;
      const msg = raw ? Message.parse(raw) : message;
      if (!msg?.mid) throw new Error('A received message without a MID');
      return !!(await add(msg, folder, { unread: folder === 'inbox' }, raw));
    },

    async markRead(mid, read = true) {
      await update(mid, (r) => (r.unread === !read ? null : { ...r, unread: !read }));
    },

    /** To another folder (Archive). */
    async move(mid, folder) {
      if (!FOLDERS.includes(folder)) throw new Error(`No folder ${folder}`);
      return !!(await update(mid, (r) => ({ ...r, folder })));
    },

    /** Gone for good. */
    async remove(mid) { await backend.delete(mid); changed(); },
    async clear() { await backend.clear(); changed(); },

    /** The message as a .b2f file's bytes: exactly its wire format. */
    async exportB2f(mid) {
      const rec = await backend.get(mid);
      if (!rec) throw new Error(`No message ${mid}`);
      return rec.bytes.slice();
    },

    /**
     * A .b2f file read back: parsed (a B2fError if it isn't one), then kept in `folder` (the Inbox by default).
     * { mid, added: false } for a MID already here.
     */
    async importB2f(bytes, folder = 'inbox') {
      const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const msg = Message.parse(raw);
      if (!msg.mid) throw new Error('Not a Winlink message: it has no MID');
      return { mid: msg.mid, added: await mailbox.addReceived(raw, folder) };
    },
  };
  return mailbox;
}
