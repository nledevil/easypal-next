// The Winlink mailbox (web/winlink/store.js, compose.js):  node web/test/winlink-mailbox.test.mjs
// The store's logic on an in-memory backend (the page's is IndexedDB, same calls), and once through the real
// IndexedDB code on a small fake of it; Compose building messages that round-trip through Message.parse; Reply
// and Forward; duplicates; .b2f export and import. Test calls only (K1ABC, N0XYZ, W1AW).
import { createMailbox, memoryBackend, indexedDbBackend, FOLDERS } from '../winlink/store.js';
import { buildMessage, replyDraft, forwardDraft, checkAddresses, normalizeAddress, attachmentsLarge, ATTACHMENT_WARN_BYTES, b2fName } from '../winlink/compose.js';
import { Message, B2fError } from '../winlink/message.js';
import { generateMid } from '../winlink/mid.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const throwsField = (fn, field) => { try { fn(); return false; } catch (e) { return e instanceof B2fError && e.field === field; } };
const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const date = new Date(Date.UTC(2026, 11, 8, 12, 34, 56));

console.log('Addresses');
{
  check(normalizeAddress('k1abc') === 'K1ABC', 'a callsign, upper-cased');
  check(normalizeAddress('n0xyz-7') === 'N0XYZ-7', 'a callsign with an SSID');
  check(normalizeAddress('W1AW@winlink.org') === 'W1AW', 'callsign@winlink.org is the callsign');
  check(normalizeAddress('someone@example.org') === 'someone@example.org', 'an internet address is kept as typed');
  check(normalizeAddress('hello') === null && normalizeAddress('a@b') === null && normalizeAddress('K1ABC-99') === null, 'not a callsign or address: refused');
  const c = checkAddresses('k1abc, n0xyz;  W1AW@winlink.org bad!');
  check(eq(c.ok, ['K1ABC', 'N0XYZ', 'W1AW']) && eq(c.bad, ['bad!']), 'a box of recipients: split at commas, semicolons and spaces');
}

console.log('Compose');
let composed;
{
  const files = [{ name: 'notes.txt', data: new TextEncoder().encode('line 1\r\nline 2\r\n') }, { name: 'pic.jpg', data: Uint8Array.from({ length: 300 }, (_, i) => i & 255) }];
  composed = buildMessage({ from: 'k1abc', to: 'N0XYZ', cc: 'W1AW, someone@example.org', subject: 'Test from the mailbox', body: 'Hello\nSecond line', files, date });
  check(composed.mid === generateMid('K1ABC', date), 'MID: generateMid with the station callsign and the date');
  check(composed.header.get('From') === 'K1ABC' && composed.header.get('Mbo') === 'K1ABC', 'From and Mbo: the station');
  const back = Message.parse(composed.toBytes());
  check(back.validate() === true, 'the built message is valid');
  check(eq(back.to.map((a) => a.addr), ['N0XYZ']) && eq(back.cc.map((a) => a.addr), ['W1AW', 'someone@example.org']) && back.cc[1].proto === 'SMTP', 'To and Cc round-trip (internet address as SMTP)');
  check(back.subject() === 'Test from the mailbox' && back.bodyText() === 'Hello\r\nSecond line\r\n', 'subject and body round-trip (CRLF lines)');
  check(back.files.length === 2 && back.files[0].name === 'notes.txt' && eq([...back.files[1].data], [...files[1].data]), 'attachments round-trip byte for byte');
  check(eq([...back.toBytes()], [...composed.toBytes()]), 'parse then build: the same bytes');
  check(back.date.getTime() === Date.UTC(2026, 11, 8, 12, 34), 'date: Winlink format, to the minute');
  const latin = buildMessage({ from: 'K1ABC', to: 'N0XYZ', subject: 'Grüße', body: 'Ça va?', date });
  const lb = Message.parse(latin.toBytes());
  check(lb.subject() === 'Grüße' && lb.bodyText() === 'Ça va?\r\n', 'Latin-1 subject (Q-encoded) and body round-trip');
  check(throwsField(() => buildMessage({ from: '', to: 'N0XYZ', subject: 's', body: 'b' }), 'From'), 'no callsign: refused (From)');
  check(throwsField(() => buildMessage({ from: 'K1ABC', to: '', subject: 's', body: 'b' }), 'To'), 'no recipient: refused (To)');
  check(throwsField(() => buildMessage({ from: 'K1ABC', to: 'N0XYZ, nonsense', subject: 's', body: 'b' }), 'To'), 'a bad recipient: refused, named');
  check(throwsField(() => buildMessage({ from: 'K1ABC', to: 'N0XYZ', cc: 'x@', subject: 's', body: 'b' }), 'Cc'), 'a bad Cc: refused (Cc)');
  check(throwsField(() => buildMessage({ from: 'K1ABC', to: 'N0XYZ', subject: '  ', body: 'b' }), 'Subject'), 'empty subject: refused');
  check(throwsField(() => buildMessage({ from: 'K1ABC', to: 'N0XYZ', subject: 's', body: '' }), 'Body'), 'empty body: refused');
  check(!attachmentsLarge(files) && attachmentsLarge([{ name: 'big', data: new Uint8Array(ATTACHMENT_WARN_BYTES + 1) }]), 'size warning above the limit only');
  check(b2fName(composed.mid) === `${composed.mid}.b2f`, '.b2f file name: the MID');
}

console.log('Reply and forward');
{
  const r = replyDraft(composed, { mycall: 'N0XYZ' });
  check(r.to === 'K1ABC' && r.cc === '' && r.subject === 'Re: Test from the mailbox', 'reply: to the sender, Re: subject');
  check(r.body.includes('K1ABC wrote (2026-12-08 12:34Z):\n> Hello\n> Second line'), 'reply: the text quoted');
  const ra = replyDraft(composed, { all: true, mycall: 'N0XYZ' });
  check(ra.cc === 'W1AW, someone@example.org', 'reply all: the other recipients in Cc, not me');
  check(replyDraft(Message.parse(buildMessage({ from: 'K1ABC', to: 'N0XYZ', subject: 'RE: x', body: 'b', date }).toBytes())).subject === 'RE: x', 'reply: no second Re:');
  const f = forwardDraft(composed);
  check(f.to === '' && f.subject === 'Fwd: Test from the mailbox' && f.files.length === 2, 'forward: Fwd: subject, attachments kept, no recipient');
  check(f.body.includes('From: K1ABC') && f.body.includes('Hello\nSecond line'), 'forward: header block and text');
  const sent = buildMessage({ from: 'N0XYZ', ...f, to: 'W1AW', date: new Date(date.getTime() + 60000) });
  check(Message.parse(sent.toBytes()).files[1].data.length === 300, 'forward: builds a valid message with the attachments');
}

async function storeChecks(mb, label) {
  console.log(`Store (${label})`);
  const a = buildMessage({ from: 'K1ABC', to: 'N0XYZ', subject: 'First', body: 'one', date });
  const b = buildMessage({ from: 'K1ABC', to: 'W1AW', subject: 'Second', body: 'two', date: new Date(date.getTime() + 120000) });
  let changes = 0;
  mb.onChange(() => changes++);
  await mb.addOutgoing(a);
  await mb.addOutgoing(b);
  check(eq(FOLDERS, ['inbox', 'outbox', 'sent', 'archive']), 'folders: Inbox, Outbox, Sent, Archive');
  let out = await mb.outbox();
  check(out.length === 2 && out[0] instanceof Message && out[0].mid === a.mid && out[1].mid === b.mid, 'outbox(): Messages, oldest first');
  check(eq([...out[0].toBytes()], [...a.toBytes()]), 'outbox(): the message as composed, byte for byte');
  let dup = false;
  try { await mb.addOutgoing(a); } catch { dup = true; }
  check(dup, 'the same MID twice in the Outbox: refused');
  let invalid = false;
  try { await mb.addOutgoing(Message.create({ from: 'K1ABC', date })); } catch (e) { invalid = e instanceof B2fError; }
  check(invalid, 'an invalid message: refused (validate)');
  check(await mb.markSent(a.mid) === true, 'markSent(mid): true');
  out = await mb.outbox();
  check(out.length === 1 && out[0].mid === b.mid, 'markSent: out of the Outbox');
  const sent = await mb.list('sent');
  check(sent.length === 1 && sent[0].mid === a.mid && sent[0].subject === 'First' && sent[0].to[0] === 'N0XYZ', 'markSent: into Sent, with its summary');
  check(await mb.markSent(a.mid) === false && await mb.markSent('NOSUCHMID') === false, 'markSent of a message not in the Outbox: false');

  const inc = buildMessage({ from: 'N0XYZ', to: 'K1ABC', cc: 'W1AW', subject: 'Incoming', body: 'Hi there', files: [{ name: 'a.bin', data: Uint8Array.of(1, 2, 3) }], date });
  check(await mb.addReceived(inc) === true, 'addReceived(message): true');
  check(await mb.addReceived(Message.parse(inc.toBytes())) === false, 'addReceived: the same MID again is skipped (false)');
  check(await mb.addReceived(a) === false, 'addReceived: a MID already in Sent is skipped');
  let inbox = await mb.list('inbox');
  check(inbox.length === 1 && inbox[0].unread && inbox[0].from === 'N0XYZ' && inbox[0].files === 1, 'Inbox: one message, unread, with its sender and attachment count');
  check((await mb.counts()).unread === 1 && (await mb.counts()).inbox === 1, 'counts(): per folder and unread');
  await mb.markRead(inc.mid);
  check((await mb.list('inbox'))[0].unread === false, 'markRead');
  const read = await mb.message(inc.mid);
  check(read.bodyText() === 'Hi there\r\n' && read.files[0].name === 'a.bin', 'message(mid): the Message back');

  const bytes = await mb.exportB2f(inc.mid);
  check(eq([...bytes], [...inc.toBytes()]), 'exportB2f: the wire format');
  check(await mb.move(inc.mid, 'archive') === true && (await mb.list('inbox')).length === 0 && (await mb.list('archive')).length === 1, 'move to Archive');
  const again = await mb.importB2f(bytes);
  check(again.added === false && again.mid === inc.mid, 'importB2f of a MID already here: not added');
  await mb.remove(inc.mid);
  check(!(await mb.has(inc.mid)), 'remove: gone for good');
  const imp = await mb.importB2f(bytes);
  check(imp.added === true && (await mb.list('inbox'))[0].mid === inc.mid, 'importB2f: into the Inbox');
  check(eq([...(await mb.exportB2f(inc.mid))], [...bytes]), 'import then export: the same bytes');
  let bad = false;
  try { await mb.importB2f(new TextEncoder().encode('not a message at all')); } catch (e) { bad = e instanceof B2fError; }
  check(bad, 'importB2f of something else: a B2fError');
  check(changes >= 8, `onChange: called on each change (${changes})`);
  await mb.clear();
  check((await mb.list('sent')).length === 0 && (await mb.outbox()).length === 0, 'clear(): empty');
}

// A small IndexedDB fake: one database, object stores with keyPath, requests and transactions that complete
// asynchronously. Enough for indexedDbBackend's calls.
function fakeIndexedDb() {
  const dbs = new Map();
  const later = (fn) => setTimeout(fn, 0);
  const request = (fn, t) => {
    const req = {};
    t.pending++;
    later(() => { req.result = fn(); req.onsuccess?.(); t.pending--; t.maybeDone(); });
    return req;
  };
  const clone = (v) => structuredClone(v);
  return {
    open(name, version) {
      const req = {};
      later(() => {
        let db = dbs.get(name);
        const upgrade = !db;
        if (!db) {
          const stores = new Map();
          db = { stores, version, objectStoreNames: { contains: (n) => stores.has(n) },
            createObjectStore(n, { keyPath }) { stores.set(n, { keyPath, map: new Map() }); },
            close() {},
            transaction(n) {
              const store = stores.get(n);
              const t = { pending: 0, done: false, maybeDone() { if (!t.pending && !t.done) { t.done = true; later(() => t.oncomplete?.()); } } };
              t.objectStore = () => ({
                get: (k) => request(() => clone(store.map.get(k)), t),
                put: (v) => request(() => { store.map.set(v[store.keyPath], clone(v)); return v[store.keyPath]; }, t),
                delete: (k) => request(() => { store.map.delete(k); }, t),
                getAll: () => request(() => [...store.map.values()].map(clone), t),
                clear: () => request(() => store.map.clear(), t),
              });
              return t;
            } };
          dbs.set(name, db);
        }
        req.result = db;
        if (upgrade) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

await storeChecks(createMailbox(memoryBackend()), 'in memory');
await storeChecks(createMailbox(indexedDbBackend(fakeIndexedDb())), 'IndexedDB code, on a fake');

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
