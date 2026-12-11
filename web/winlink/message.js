// Winlink (B2F) messages: parse and build them as wl2k-go v1.0.2 does (fbb/message.go, header.go, message_body.go;
// github.com/la5nta/wl2k-go commit 1d59b0a, MIT, Copyright Martin Hebnes Pedersen LA5NTA; ported to JavaScript).
//
// A message on the wire:
//   Mid: <MID>\r\n                      always first
//   <Key>: <value>\r\n ...              the rest sorted by key (Body, Cc, Content-..., Date, File, From, Mbo,
//   \r\n                                 Subject, To, Type), several values of a key in the order added
//   <body: exactly "Body" bytes>        ISO-8859-1 by default, every line ended by \r\n
//   \r\n                                 only if there are attachments
//   <file 1: exactly its size>\r\n ...  one per "File: <size> <name>" header, in that order
//
// Header values are kept as byte strings (each character one byte, 0-255), as Go keeps them, so a message parses
// and builds back byte for byte. subject(), fileName and body() give readable text.

import { generateMid, isValidMid } from './mid.js';

export class B2fError extends Error {
  constructor(message, field) { super(message); this.name = 'B2fError'; if (field) this.field = field; }
}

export const DEFAULT_CHARSET = 'ISO-8859-1';
export const DEFAULT_TRANSFER_ENCODING = '8bit';
export const MSG_TYPES = { private: 'Private', service: 'Service', inquiry: 'Inquiry', positionReport: 'Position Report', option: 'Option', system: 'System' };

// ---- bytes and charsets ---------------------------------------------------------------------------------------

/** A byte string (char codes 0-255) to bytes. Characters above 255 make the whole string UTF-8 (a Go string). */
export function byteStringToBytes(s) {
  if (/[^\x00-\xff]/.test(s)) return new TextEncoder().encode(s);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
export function bytesToByteString(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
  return s;
}
const utf8 = (s) => new TextEncoder().encode(s);
function isValidUtf8(bytes) {
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return true; } catch { return false; }
}

/** Text to ISO-8859-1 bytes; characters it can't hold become '?'. */
export function toLatin1(text) {
  const out = new Uint8Array(text.length);
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0);
    out[n++] = c <= 0xff ? c : 0x3f;
  }
  return out.slice(0, n);
}

/** Bytes in `charset` to text: ISO-8859-1 and US-ASCII exactly (not windows-1252), others through TextDecoder. */
export function decodeCharset(bytes, charset = DEFAULT_CHARSET) {
  const cs = String(charset).trim().toLowerCase();
  if (['iso-8859-1', 'iso8859-1', 'latin1', 'l1', 'us-ascii', 'ascii'].includes(cs)) return bytesToByteString(bytes);
  try { return new TextDecoder(cs).decode(bytes); } catch { return bytesToByteString(bytes); }
}

// ---- RFC 2047 encoded words (Go's mime.QEncoding and mime.WordDecoder) -----------------------------------------

const HEX = '0123456789ABCDEF';
function writeQ(bytes) {
  let s = '';
  for (const b of bytes) {
    if (b === 0x20) s += '_';
    else if (b >= 0x21 && b <= 0x7e && b !== 0x3d && b !== 0x3f && b !== 0x5f) s += String.fromCharCode(b);
    else s += `=${HEX[b >> 4]}${HEX[b & 15]}`;
  }
  return s;
}
const needsEncoding = (s) => /[^\t\x20-\x7e]/.test(s);

/**
 * Go's mime.QEncoding.Encode(charset, s). `s` is a byte string for a non-UTF-8 charset (one word, never split), or
 * text for UTF-8 (split into words of at most 75 characters, never inside a character).
 */
export function qEncode(charset, s) {
  if (!needsEncoding(s)) return s;
  const open = `=?${charset}?q?`;
  if (!/^utf-?8$/i.test(charset)) return `${open}${writeQ(byteStringToBytes(s))}?=`;
  const maxContentLen = 75 - '=?'.length - charset.length - '?q?'.length - '?='.length;
  let out = open;
  let current = 0;
  for (const ch of s) {
    const b = ch.codePointAt(0);
    const bytes = utf8(ch);
    const encLen = b >= 0x20 && b <= 0x7e && b !== 0x3d && b !== 0x3f && b !== 0x5f ? 1 : 3 * bytes.length;
    if (current + encLen > maxContentLen) { out += `?= ${open}`; current = 0; }
    out += writeQ(bytes);
    current += encLen;
  }
  return `${out}?=`;
}

function decodeWord(charset, enc, text) {
  let bytes;
  if (enc === 'q' || enc === 'Q') {
    const out = [];
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '_') out.push(0x20);
      else if (c === '=') {
        const h = text.slice(i + 1, i + 3);
        if (!/^[0-9a-fA-F]{2}$/.test(h)) return null;
        out.push(parseInt(h, 16));
        i += 2;
      } else out.push(c.charCodeAt(0) & 0xff);
    }
    bytes = Uint8Array.from(out);
  } else if (enc === 'b' || enc === 'B') {
    try { bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0)); } catch { return null; }
  } else return null;
  const cs = charset.toLowerCase();
  if (cs === 'utf-8' || cs === 'utf8') return new TextDecoder().decode(bytes);
  if (cs === 'iso-8859-1' || cs === 'us-ascii') return bytesToByteString(bytes);
  try { return new TextDecoder(cs).decode(bytes); } catch { return null; }
}

/**
 * wl2k-go's WordDecoder.DecodeHeader: RFC 2047 encoded words if there are any ("=?"), otherwise the raw bytes as
 * UTF-8 if they are valid UTF-8, else as ISO-8859-1 (what RMS Express sends). `raw` is a byte string.
 */
export function decodeHeaderText(raw) {
  if (!raw.includes('=?')) {
    const bytes = byteStringToBytes(raw);
    return isValidUtf8(bytes) ? new TextDecoder().decode(bytes) : raw;
  }
  const re = /=\?([^?\s]+)\?([qQbB])\?([^?\s]*)\?=/g;
  let out = '';
  let last = 0;
  let prevWord = false;
  for (let m; (m = re.exec(raw));) {
    const gap = raw.slice(last, m.index);
    const word = decodeWord(m[1], m[2], m[3]);
    if (word === null) { out += gap + m[0]; prevWord = false; } else {
      out += prevWord && /^[ \t\r\n]*$/.test(gap) ? '' : gap; // white space between encoded words is dropped
      out += word;
      prevWord = true;
    }
    last = m.index + m[0].length;
  }
  return out + raw.slice(last);
}

// ---- headers -----------------------------------------------------------------------------------------------

/** Go's textproto.CanonicalMIMEHeaderKey: "content-type" -> "Content-Type" (left alone if it has odd characters). */
export function canonicalKey(key) {
  if (!/^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/.test(key)) return key;
  return key.toLowerCase().replace(/(^|-)([a-z])/g, (_, d, c) => d + c.toUpperCase());
}

export class Header {
  constructor() { this.map = new Map(); }
  get(key) { const v = this.map.get(canonicalKey(key)); return v && v.length ? v[0] : ''; }
  values(key) { return [...(this.map.get(canonicalKey(key)) || [])]; }
  set(key, value) { this.map.set(canonicalKey(key), [String(value)]); }
  add(key, value) {
    const k = canonicalKey(key);
    if (!this.map.has(k)) this.map.set(k, []);
    this.map.get(k).push(String(value));
  }
  del(key) { this.map.delete(canonicalKey(key)); }
  has(key) { return this.map.has(canonicalKey(key)); }
  keys() { return [...this.map.keys()]; }

  /** The header block in wire format (without the empty line that ends it), as a byte string. */
  toByteString() {
    const mid = this.get('Mid');
    if (!mid) throw new B2fError('Missing MID in header', 'MID');
    let s = `Mid: ${mid}\r\n`;
    const keys = this.keys().filter((k) => k.toLowerCase() !== 'mid');
    keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); // Go sorts by bytes; keys are ASCII
    for (const k of keys) for (const v of this.map.get(k)) s += `${k}: ${v.replace(/^[ \t]+|[ \t]+$/g, '')}\r\n`;
    return s;
  }
}

// ---- addresses and dates -----------------------------------------------------------------------------------

/** wl2k-go's AddressFromString: "N0XYZ", "n0xyz@winlink.org" -> {proto:'', addr:'N0XYZ'}; "a@b.c" -> SMTP. */
export function parseAddress(str) {
  let a;
  const colon = str.split(':');
  const at = str.split('@');
  if (colon.length === 2) a = { proto: colon[0], addr: colon[1] };
  else if (at.length === 1) a = { proto: '', addr: str };
  else if (at[1].toLowerCase() === 'winlink.org') a = { proto: '', addr: at[0] };
  else a = { proto: 'SMTP', addr: str };
  if (a.proto === '') a.addr = a.addr.toUpperCase();
  return a;
}
export const formatAddress = (a) => (a.proto ? `${a.proto}:${a.addr}` : a.addr);

const p2 = (v) => String(v).padStart(2, '0');
/** "YYYY/MM/DD HH:MM" in UTC, Winlink's date format. */
export function formatDate(date) {
  return `${date.getUTCFullYear()}/${p2(date.getUTCMonth() + 1)}/${p2(date.getUTCDate())} ${p2(date.getUTCHours())}:${p2(date.getUTCMinutes())}`;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function mkDate(y, mo, d, h, mi, s = 0, offsetMin = 0) {
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return null;
  const t = Date.UTC(y, mo - 1, d, h, mi, s);
  if (new Date(t).getUTCDate() !== d) return null; // e.g. 31 April
  return new Date(t - offsetMin * 60000);
}
/**
 * The date layouts wl2k-go accepts (Winlink's, two undocumented RMS Relay ones, BPQ's, and RFC 5322 forms).
 * Returns a Date, null for an empty string (allowed), or throws B2fError.
 */
export function parseDate(str) {
  if (str === '') return null;
  let m = /^(\d{4})([/.-])(\d{2})\2(\d{2}) (\d{2}):(\d{2})$/.exec(str);
  let d = null;
  if (m) d = mkDate(+m[1], +m[3], +m[4], +m[5], +m[6]);
  else if ((m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(str))) d = mkDate(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
  else if ((m = /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), )?(\d{1,2}) ([A-Z][a-z]{2}) (\d{4}|\d{2}) (\d{2}):(\d{2})(?::(\d{2}))? (?:([+-])(\d{2})(\d{2})(?: \(([A-Za-z]{3,})\))?|([A-Za-z]{3,}))$/.exec(str))) {
    const mo = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    let y = +m[3];
    if (m[3].length === 2) y += y >= 69 ? 1900 : 2000;
    const off = m[7] ? (m[7] === '-' ? -1 : 1) * (+m[8] * 60 + +m[9]) : 0; // a zone name alone counts as UTC, as in Go
    if (mo > 0) d = mkDate(y, mo, +m[1], +m[4], +m[5], m[6] ? +m[6] : 0, off);
  }
  if (!d) throw new B2fError(`Unparseable date: ${str}`, 'Date');
  return d;
}

// ---- bodies ------------------------------------------------------------------------------------------------

/**
 * wl2k-go's StringToBody: every line (split at \n, a trailing \r dropped) ends with \r\n, lines longer than 998
 * bytes are cut. Each line goes to its final ISO-8859-1 bytes first and is then cut every 998 bytes, so a cut never
 * falls inside a character (wl2k-go cuts the UTF-8 text, which can split one).
 */
export function textToBody(text) {
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop(); // bufio.Scanner: no empty token after a final \n
  const parts = [];
  let total = 0;
  for (let line of lines) {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    let bytes = toLatin1(line);
    do {
      const n = Math.min(bytes.length, 998);
      parts.push(bytes.subarray(0, n), CRLF);
      total += n + 2;
      bytes = bytes.subarray(n);
    } while (bytes.length);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const CRLF = Uint8Array.of(13, 10);

// ---- the message -------------------------------------------------------------------------------------------

export class Message {
  constructor() {
    this.header = new Header();
    this.body = new Uint8Array(0);
    this.files = []; // [{ name, data: Uint8Array }]
  }

  /** wl2k-go's NewMessage: a new MID, the date now, From and Mbo set to `mycall`, type Private. */
  static create({ from, type = MSG_TYPES.private, date = new Date(), mid } = {}) {
    const m = new Message();
    m.header.set('Mid', mid || generateMid(from, date));
    m.setDate(date);
    m.setFrom(from);
    m.header.set('Mbo', from);
    m.header.set('Type', type || MSG_TYPES.private);
    return m;
  }

  get mid() { return this.header.get('Mid'); }
  get type() { return this.header.get('Type'); }
  get mbo() { return this.header.get('Mbo'); }
  get from() { return parseAddress(this.header.get('From')); }
  get to() { return this.header.values('To').map(parseAddress); }
  get cc() { return this.header.values('Cc').map(parseAddress); }
  get receivers() { return [...this.to, ...this.cc]; }
  get date() { return parseDate(this.header.get('Date')); }
  get bodySize() { const n = parseInt(this.header.get('Body'), 10); return Number.isFinite(n) ? n : 0; }
  get charset() {
    const ct = this.header.get('Content-Type');
    const m = /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(ct);
    return m ? m[1] : DEFAULT_CHARSET;
  }

  setFrom(addr) { this.header.set('From', formatAddress(parseAddress(addr))); }
  setDate(date) { this.header.set('Date', formatDate(date)); }
  addTo(...addrs) { for (const a of addrs) this.header.add('To', formatAddress(parseAddress(a))); }
  addCc(...addrs) { for (const a of addrs) this.header.add('Cc', formatAddress(parseAddress(a))); }

  /** The subject, Q-encoded in ISO-8859-1 if it isn't plain ASCII (wl2k-go's SetSubject). */
  setSubject(text) { this.header.set('Subject', qEncode(DEFAULT_CHARSET, bytesToByteString(toLatin1(text)))); }
  subject() { return decodeHeaderText(this.header.get('Subject')); }

  /** Sets the body from text (wl2k-go's SetBody: ISO-8859-1, CRLF lines, with the Body and Content-* headers). */
  setBody(text) {
    this.header.set('Content-Transfer-Encoding', DEFAULT_TRANSFER_ENCODING);
    this.header.set('Content-Type', `text/plain; charset=${DEFAULT_CHARSET}`);
    this.body = textToBody(text);
    this.header.set('Body', String(this.body.length));
  }
  bodyText() { return decodeCharset(this.body, this.charset); }

  addFile(name, data) {
    if (!name) throw new B2fError('Empty filename is not allowed', 'Files');
    data = data instanceof Uint8Array ? data : new Uint8Array(data || 0);
    this.files.push({ name, data });
    this.header.add('File', `${data.length} ${qEncode(DEFAULT_CHARSET, bytesToByteString(toLatin1(name)))}`);
  }

  /** wl2k-go's Validate: throws B2fError naming the field, or returns true. */
  validate() {
    const subject = this.header.get('Subject');
    if (this.mid === '') throw new B2fError('Empty MID', 'MID');
    if (this.mid.length > 12) throw new B2fError('MID too long', 'MID');
    if (!isValidMid(this.mid)) throw new B2fError('MID has spaces or control characters', 'MID');
    if (this.receivers.length === 0) throw new B2fError('No recipient', 'To/Cc');
    if (this.header.get('From') === '') throw new B2fError('Empty From field', 'From');
    if (this.bodySize === 0) throw new B2fError('Empty body', 'Body');
    if (subject.length === 0) throw new B2fError('Empty subject', 'Subject');
    if (subject.length > 128) throw new B2fError('Subject too long', 'Subject');
    for (const f of this.files) if (f.name.length > 255) throw new B2fError(`Attachment file name too long: ${f.name}`, 'Files');
    return true;
  }

  /** The message in wire format (wl2k-go's Message.Write). */
  toBytes() {
    parseDate(this.header.get('Date')); // Go refuses to write a message whose date it can't read
    const parts = [byteStringToBytes(this.header.toByteString() + '\r\n'), this.body];
    const crlf = Uint8Array.of(13, 10);
    if (this.files.length) parts.push(crlf);
    for (const f of this.files) parts.push(f.data, crlf);
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }

  /** Parses a message in wire format (wl2k-go's ReadFrom). Throws B2fError on anything malformed. */
  static parse(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('expected bytes');
    const m = new Message();
    let at = 0;
    while (at < bytes.length && [9, 10, 11, 12, 13, 32].includes(bytes[at])) at++; // white space before the header

    // Header (textproto.ReadMIMEHeader): lines up to an empty one; continuation lines start with space or tab.
    const readLine = () => {
      const nl = bytes.indexOf(10, at);
      if (nl < 0) throw new B2fError('Message ends inside the header', 'Header');
      let end = nl;
      if (end > at && bytes[end - 1] === 13) end--;
      const line = bytesToByteString(bytes.subarray(at, end));
      at = nl + 1;
      return line;
    };
    let line = readLine();
    if (line === '') throw new B2fError('Message has no header', 'Header');
    if (/^[ \t]/.test(line)) throw new B2fError(`Malformed header line: ${line}`, 'Header');
    while (line !== '') {
      let next = readLine();
      while (/^[ \t]/.test(next)) { line = `${line.replace(/[ \t]+$/, '')} ${next.replace(/^[ \t]+/, '')}`; next = readLine(); }
      const colon = line.indexOf(':');
      if (colon <= 0 || /[ \t]/.test(line.slice(0, colon))) throw new B2fError(`Malformed header line: ${line}`, 'Header');
      m.header.add(line.slice(0, colon), line.slice(colon + 1).replace(/^[ \t]+|[ \t]+$/g, ''));
      line = next;
    }

    // Each section is exactly its stated size, then \r\n (or the end of the data).
    const section = (n, what) => {
      if (n > bytes.length - at) throw new B2fError(`${what} cut short`, what);
      const data = bytes.slice(at, at + n);
      at += n;
      if (at < bytes.length) {
        const nl = bytes.indexOf(10, at);
        if (nl < 0) at = bytes.length; // at EOF without \n, Go accepts whatever is left
        else {
          if (nl !== at + 1 || bytes[at] !== 13) throw new B2fError(`Unexpected end of ${what}`, what);
          at = nl + 1;
        }
      }
      return data;
    };
    const bodyHeader = m.header.get('Body');
    if (bodyHeader !== '' && !/^\d+$/.test(bodyHeader)) throw new B2fError(`Bad Body header: ${bodyHeader}`, 'Body');
    m.body = section(m.bodySize, 'Body');
    for (const value of m.header.values('File')) {
      const sp = value.indexOf(' ');
      if (sp < 0 || !/^\d+$/.test(value.slice(0, sp))) throw new B2fError(`Failed to parse file header. Got: ${value}`, 'Files');
      const name = decodeHeaderText(value.slice(sp + 1));
      m.files.push({ name, data: section(parseInt(value.slice(0, sp), 10), 'File') });
    }
    parseDate(m.header.get('Date'));
    return m;
  }
}
