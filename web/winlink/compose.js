// Writing a Winlink message (the mailbox's Compose, Reply and Forward), with no page in it: tested by
// web/test/winlink-mailbox.test.mjs. The MID comes from generateMid() with the station's callsign.
import { Message, B2fError } from './message.js';
import { generateMid } from './mid.js';

// Attachments over this many bytes in all get a warning: over HF a few kB a minute is usual, so a large file
// takes a long time on the air (Winlink's own limits differ by gateway and are not checked here).
export const ATTACHMENT_WARN_BYTES = 30 * 1024;

const CALL = /^[A-Z0-9]{1,3}[0-9][A-Z0-9]{0,4}(?:-(?:[0-9]|1[0-5]))?$/;          // a callsign, maybe with -SSID
const PREFIXED = /^(?:[A-Z0-9]{1,4}\/)?[A-Z0-9]{1,3}[0-9][A-Z0-9]{0,4}(?:\/[A-Z0-9]{1,4})?(?:-(?:[0-9]|1[0-5]))?$/;
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** Recipients typed in a box: split at commas, semicolons and spaces, empty ones dropped. */
export function splitAddresses(text) {
  return String(text || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * One recipient checked: a callsign (Winlink account, maybe -SSID or a tactical-looking prefix/suffix), a
 * callsign@winlink.org address, or an internet address (Winlink sends it on by e-mail). Returns the form kept in
 * the message (callsigns upper case) or null.
 */
export function normalizeAddress(addr) {
  const a = String(addr).trim();
  const at = a.lastIndexOf('@');
  if (at > 0 && a.slice(at + 1).toLowerCase() === 'winlink.org') {
    const call = a.slice(0, at).toUpperCase();
    return PREFIXED.test(call) ? call : null;
  }
  if (at > 0) return EMAIL.test(a) ? a : null;
  const call = a.toUpperCase();
  return CALL.test(call) || PREFIXED.test(call) ? call : null;
}

/** { ok: [...], bad: [...] } for a box of recipients. */
export function checkAddresses(text) {
  const ok = [], bad = [];
  for (const a of splitAddresses(text)) { const n = normalizeAddress(a); if (n) ok.push(n); else bad.push(a); }
  return { ok, bad };
}

export const attachmentBytes = (files) => (files || []).reduce((n, f) => n + (f.data?.length ?? f.size ?? 0), 0);
export const attachmentsLarge = (files) => attachmentBytes(files) > ATTACHMENT_WARN_BYTES;

/**
 * A new message from what the Compose form holds: { from (the station's callsign), to, cc (text or arrays),
 * subject, body, files: [{ name, data: Uint8Array }], date? }. Throws a B2fError (with .field) for anything
 * Winlink would refuse: no callsign, a bad or missing recipient, an empty subject or body.
 */
export function buildMessage({ from, to, cc, subject, body, files = [], date = new Date() }) {
  const call = String(from || '').trim().toUpperCase();
  if (!call) throw new B2fError('Set your callsign in Station setup first.', 'From');
  const list = (v) => (Array.isArray(v) ? v.join(' ') : v);
  const t = checkAddresses(list(to)), c = checkAddresses(list(cc));
  const bad = [...t.bad, ...c.bad];
  if (bad.length) throw Object.assign(new B2fError(`Not a callsign or address: ${bad.join(', ')}`, t.bad.length ? 'To' : 'Cc'), { addresses: bad });
  if (!t.ok.length) throw new B2fError('No recipient', 'To');
  const m = Message.create({ from: call, date, mid: generateMid(call, date) });
  m.addTo(...t.ok);
  if (c.ok.length) m.addCc(...c.ok);
  m.setSubject(String(subject || '').trim());
  m.setBody(String(body || '').replace(/\r\n?/g, '\n'));
  for (const f of files) m.addFile(f.name, f.data);
  m.validate();
  return m;
}

const prefixed = (prefix, subject) => (new RegExp(`^${prefix}:`, 'i').test(subject.trim()) ? subject.trim() : `${prefix}: ${subject.trim()}`);
const when = (m) => { try { const d = m.date; return d ? d.toISOString().slice(0, 16).replace('T', ' ') + 'Z' : ''; } catch { return ''; } };
const quote = (text) => text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').map((l) => `> ${l}`).join('\n');
const addr = (a) => a.addr;   // a callsign, or an internet address without its SMTP: tag

/** What Compose starts with to answer `m`: To its sender (with all: and its other recipients but me, in Cc). */
export function replyDraft(m, { all = false, mycall = '' } = {}) {
  const me = String(mycall).toUpperCase();
  const from = addr(m.from);
  const others = all ? m.receivers.map(addr).filter((a) => a.toUpperCase() !== me && a !== from) : [];
  return {
    to: from,
    cc: [...new Set(others)].join(', '),
    subject: prefixed('Re', m.subject()),
    body: `\n\n${from} wrote${when(m) ? ` (${when(m)})` : ''}:\n${quote(m.bodyText())}\n`,
    files: [],
  };
}

/** What Compose starts with to send `m` on: its text below a header block, and its attachments. */
export function forwardDraft(m) {
  const lines = [
    '----- Forwarded message -----',
    `From: ${addr(m.from)}`,
    `To: ${m.to.map(addr).join(', ')}`,
    ...(m.cc.length ? [`Cc: ${m.cc.map(addr).join(', ')}`] : []),
    ...(when(m) ? [`Date: ${when(m)}`] : []),
    `Subject: ${m.subject()}`,
    '',
  ];
  return {
    to: '',
    cc: '',
    subject: prefixed('Fwd', m.subject()),
    body: `\n\n${lines.join('\n')}\n${m.bodyText().replace(/\r\n/g, '\n')}`,
    files: m.files.map((f) => ({ name: f.name, data: f.data })),
  };
}

/** A file name for an exported message: <MID>.b2f, as Pat names its files. */
export const b2fName = (mid) => `${String(mid).replace(/[^A-Za-z0-9_-]/g, '_')}.b2f`;
