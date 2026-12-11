// PSK Reporter spots: the stations this station hears, as WSJT-X and fldigi report them to
// pskreporter.info. Pure (no page): the encoder, the batching queue and the spot extraction, so
// node web/test/pskreporter.test.mjs checks them byte by byte with a fake transport. The page's
// side (the setting, the status line, the hooks in FT8 and the keyboard modes) is pskreporter-ui.js.
//
// The protocol, from PSK Reporter's developer page (pskreporter.info/pskdev.html) as we know it
// (written from memory, not fetched: check against the page before relying on details):
// - IPFIX (RFC 7011) messages over UDP to report.pskreporter.info, port 4739 (14739 is the test
//   port, whose data is checked but not kept). Every message: a 16-byte header (version 10, length,
//   export time, sequence number, observation domain id), then sets, each padded to 4 bytes.
// - The receiver (us) is an options template set (set id 3): receiverCallsign (enterprise element
//   2), receiverLocator (4), decodingSoftware (8) and optionally antennaInformation (9), all
//   variable length, enterprise number 30351. The senders (stations heard) are a template set (set
//   id 2): senderCallsign (1, variable), frequency (5, 4 bytes, Hz), sNR (6, 1 byte, signed dB),
//   mode (10, variable), informationSource (11, 1 byte: 1 = decoded automatically), senderLocator
//   (3, variable) and the IANA element flowStartSeconds (150, 4 bytes, when it was heard).
// - A variable-length string is a length byte and the bytes (255 and a 2-byte length for longer).
// - Send no more often than every 5 minutes, and don't report the same station again and again.
// Template ids are ours to choose (256 and up); these are the ones the developer page's examples use
// (0x9992 receiver, 0x9993 sender), with two more for the variants (antenna; no SNR). The templates
// go in every message: one every 5 minutes is cheap, and a lost UDP packet then loses nothing else.
//
// Delivery: a web page can't send UDP, and we know of no HTTP endpoint at pskreporter.info that
// accepts these reports from a browser (none that we are sure of, and no CORS), so in a browser the
// queue holds the spots and says "needs the desktop app". The transport is passed in: a desktop
// wrapper (or a test) gives send(bytes) -> Promise; it is never routed through easypal.org.

import { parse, bareCall, validGrid } from './modes/ft8/qso.js';
import { isCallsign } from './modes/keyboard/text.js';
import { bandOf } from './log-format.js';

export const PSKR_HOST = 'report.pskreporter.info';
export const PSKR_PORT = 4739;
export const PSKR_TEST_PORT = 14739;
export const ENTERPRISE = 30351;
export const IPFIX_VERSION = 10;
export const SET_TEMPLATE = 2;
export const SET_OPTIONS_TEMPLATE = 3;
export const T_RECEIVER = 0x9992;            // receiverCallsign, receiverLocator, decodingSoftware
export const T_RECEIVER_ANT = 0x9994;        // ... and antennaInformation
export const T_SENDER = 0x9993;              // senderCallsign, frequency, sNR, mode, informationSource, senderLocator, flowStartSeconds
export const T_SENDER_NOSNR = 0x9995;        // the same without sNR (keyboard modes: no SNR known)
export const SOURCE_AUTO = 1;                // informationSource: extracted automatically from decodes
export const SOURCE_TEST = 0x80;             // ORed in for test data (not stored)
export const VARLEN = 0xffff;
export const INTERVAL_MS = 5 * 60000;        // a batch at most every 5 minutes
export const REPEAT_MS = 5 * 60000;          // a station (same band and mode) not reported again within this
export const RETRY_MS = 30000;               // first wait after a failed send, doubled each time ...
export const RETRY_MAX_MS = 10 * 60000;      // ... up to 10 minutes
export const MAX_BYTES = 1400;               // a message fits one UDP packet on any path
export const MAX_PENDING = 500;              // stations kept waiting (oldest dropped)
export const MAX_OUTBOX = 50;                // messages kept while they can't be sent

// The fields: [element id with the enterprise bit, length (VARLEN: variable)]; enterprise 30351.
const F = {
  senderCallsign: [0x8001, VARLEN], receiverCallsign: [0x8002, VARLEN], senderLocator: [0x8003, VARLEN],
  receiverLocator: [0x8004, VARLEN], frequency: [0x8005, 4], sNR: [0x8006, 1], decodingSoftware: [0x8008, VARLEN],
  antennaInformation: [0x8009, VARLEN], mode: [0x800a, VARLEN], informationSource: [0x800b, 1],
  flowStartSeconds: [150, 4],   // IANA's own element: no enterprise number
};
export const TEMPLATES = {
  [T_RECEIVER]: { set: SET_OPTIONS_TEMPLATE, fields: ['receiverCallsign', 'receiverLocator', 'decodingSoftware'] },
  [T_RECEIVER_ANT]: { set: SET_OPTIONS_TEMPLATE, fields: ['receiverCallsign', 'receiverLocator', 'decodingSoftware', 'antennaInformation'] },
  [T_SENDER]: { set: SET_TEMPLATE, fields: ['senderCallsign', 'frequency', 'sNR', 'mode', 'informationSource', 'senderLocator', 'flowStartSeconds'] },
  [T_SENDER_NOSNR]: { set: SET_TEMPLATE, fields: ['senderCallsign', 'frequency', 'mode', 'informationSource', 'senderLocator', 'flowStartSeconds'] },
};

// ---------------------------------------------------------------- bytes
class Bytes {
  constructor() { this.a = []; }
  u8(v) { this.a.push(v & 0xff); return this; }
  u16(v) { return this.u8(v >>> 8).u8(v); }
  u32(v) { return this.u16(v >>> 16).u16(v & 0xffff); }
  str(s) {
    const b = new TextEncoder().encode(String(s ?? ''));
    if (b.length < 255) this.u8(b.length); else this.u8(255).u16(Math.min(b.length, 0xffff));
    for (const x of b.subarray(0, 0xffff)) this.u8(x);
    return this;
  }
  get length() { return this.a.length; }
}

// A set: id, length (with its 4-byte head and the padding), contents, zeros to a multiple of 4.
function set(id, body) {
  const pad = (4 - ((4 + body.length) % 4)) % 4;
  const out = new Bytes().u16(id).u16(4 + body.length + pad);
  out.a.push(...body.a, ...new Array(pad).fill(0));
  return out;
}

// A template set holding one template record.
export function templateSet(tid) {
  const t = TEMPLATES[tid], b = new Bytes().u16(tid).u16(t.fields.length);
  // Scope field count: 1, the first field (receiverCallsign). IPFIX (RFC 7011) doesn't allow 0 in an
  // options template, and PSK Reporter's developer page writes 00 01 here.
  if (t.set === SET_OPTIONS_TEMPLATE) b.u16(1);
  for (const name of t.fields) {
    const [el, len] = F[name];
    b.u16(el).u16(len);
    if (el & 0x8000) b.u32(ENTERPRISE);
  }
  return set(t.set, b);
}

function writeField(b, name, v) {
  const len = F[name][1];
  if (len === VARLEN) b.str(v);
  else if (len === 1) b.u8(v);
  else b.u32(v);
}

// One data set: the template's records, back to back.
export function dataSet(tid, records) {
  const b = new Bytes();
  for (const r of records) for (const name of TEMPLATES[tid].fields) writeField(b, name, r[name]);
  return set(tid, b);
}

const clean = (s, max) => String(s ?? '').trim().slice(0, max);
export function receiverRecord({ call, locator, software, antenna }) {
  return { receiverCallsign: clean(call, 20).toUpperCase(), receiverLocator: clean(locator, 6), decodingSoftware: clean(software, 64), antennaInformation: clean(antenna, 64) };
}
export function senderRecord(spot, { test = false } = {}) {
  const snr = Math.max(-128, Math.min(127, Math.round(spot.snr)));
  return {
    senderCallsign: clean(spot.call, 20).toUpperCase(), frequency: Math.max(0, Math.round(spot.freqHz)) >>> 0,
    sNR: snr & 0xff, mode: clean(spot.mode, 20), informationSource: SOURCE_AUTO | (test ? SOURCE_TEST : 0),
    senderLocator: clean(spot.locator, 6), flowStartSeconds: Math.floor(spot.timeMs / 1000) >>> 0,
  };
}
export const senderTemplate = (spot) => (Number.isFinite(spot.snr) ? T_SENDER : T_SENDER_NOSNR);
export const receiverTemplate = (rx) => (clean(rx.antenna, 64) ? T_RECEIVER_ANT : T_RECEIVER);

// One IPFIX message: header, the templates, our receiver record, the spots.
//   sequence: data records sent before this one in this session (RFC 7011), domainId: this
//   session's random observation domain id, exportSec: now, in seconds.
export function encodeMessage({ receiver, spots, sequence = 0, domainId = 0, exportSec = 0, test = false }) {
  const rt = receiverTemplate(receiver);
  const groups = new Map();
  for (const s of spots) {
    const t = senderTemplate(s);
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(senderRecord(s, { test }));
  }
  const sets = [templateSet(rt), ...[...groups.keys()].map(templateSet), dataSet(rt, [receiverRecord(receiver)]),
    ...[...groups].map(([t, recs]) => dataSet(t, recs))];
  const body = sets.reduce((n, s) => n + s.length, 0);
  const out = new Bytes().u16(IPFIX_VERSION).u16(16 + body).u32(exportSec >>> 0).u32(sequence >>> 0).u32(domainId >>> 0);
  for (const s of sets) out.a.push(...s.a);
  return Uint8Array.from(out.a);
}

// Spots split into messages of at most maxBytes each: { messages: [{bytes, count}], sequence (the next) }.
export function encodeMessages({ receiver, spots, sequence = 0, domainId = 0, exportSec = 0, test = false, maxBytes = MAX_BYTES }) {
  const out = [];
  let batch = [], seq = sequence;
  const emit = () => {
    out.push({ bytes: encodeMessage({ receiver, spots: batch, sequence: seq, domainId, exportSec, test }), count: batch.length });
    seq += batch.length + 1;   // the spots and our receiver record
    batch = [];
  };
  for (const s of spots) {
    batch.push(s);
    if (batch.length > 1 && encodeMessage({ receiver, spots: batch, domainId, test }).length > maxBytes) {
      batch.pop();
      emit();
      batch.push(s);
    }
  }
  if (batch.length) emit();
  return { messages: out, sequence: seq };
}

// ---------------------------------------------------------------- what is heard
const plainCall = (c) => {
  const call = bareCall(c);
  return /^[A-Z0-9/]{3,}$/.test(call) && /[0-9]/.test(call) && /[A-Z]/.test(call) && !c.includes('<') ? call : '';
};

// FT8/FT4 decodes ({snr, freq (audio Hz), msg, ap}) of one period as spots: the sender of a CQ or a
// standard message, with its grid when the message carries one. Not: free text, hashed calls
// (<...>), a priori decodes (more often wrong), ourselves. Only FT8 and FT4: the setting the user
// turned on says so (JT65 and JT9 share the decode handler, but nothing of theirs is reported).
export const FT8_SPOT_MODES = ['FT8', 'FT4'];
export function spotsFromFt8(list, { mode, dialHz, timeMs, me = '' }) {
  const out = [];
  if (!(dialHz > 0) || !FT8_SPOT_MODES.includes(mode)) return out;
  for (const d of list) {
    if (d.ap) continue;
    const m = parse(d.msg || '');
    if (m.kind !== 'cq' && m.kind !== 'std') continue;
    const call = plainCall(m.from || '');
    if (!call || (me && call === bareCall(me))) continue;
    out.push({ call, locator: m.grid && validGrid(m.grid) ? m.grid.toUpperCase() : '', snr: d.snr, freqHz: dialHz + Math.round(d.freq), mode, timeMs });
  }
  return out;
}

// Callsigns in received keyboard-mode text, the way fldigi's automatic spotting finds them: a call
// right after CQ, DE or QRZ ("CQ CQ DE K1ABC", "de K1ABC", "QRZ K1ABC"), reported once the word
// after it has started (so it is complete). Fed text as it arrives, a character or more at a time.
export class CallSpotter {
  constructor({ me = () => '' } = {}) { this.me = me; this.prev = ''; this.word = ''; }
  // Returns the callsigns completed by this text.
  feed(text) {
    const out = [];
    for (const ch of String(text)) {
      if (ch === '\b') { this.word = this.word.slice(0, -1); continue; }
      if (/[A-Za-z0-9/]/.test(ch)) { if (this.word.length < 20) this.word += ch.toUpperCase(); continue; }
      if (!this.word) continue;
      if (/^(CQ|DE|QRZ)$/.test(this.prev) && isCallsign(this.word) && this.word !== String(this.me() || '').toUpperCase()) out.push(this.word);
      this.prev = this.word;
      this.word = '';
    }
    return out;
  }
  reset() { this.prev = ''; this.word = ''; }
}

// ---------------------------------------------------------------- the queue
// Spots in, de-duplicated, sent in one batch every 5 minutes.
//   transport: (bytes) => Promise, or null (no way to send: spots wait, the state says why).
//   receiver(): {call, locator, software, antenna}; now(): ms; random(): for the domain id.
export const retryDelay = (failures) => Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.max(0, failures - 1));
const keyOf = (s) => `${s.call}|${bandOf(s.freqHz) || Math.floor(s.freqHz / 1e6)}|${s.mode}`;

export class PskReporter {
  constructor({ transport = null, receiver = () => ({}), now = Date.now, random = Math.random, interval = INTERVAL_MS, repeatMs = REPEAT_MS, test = false, onChange = () => {} } = {}) {
    Object.assign(this, { transport, receiver, now, interval, repeatMs, test, onChange });
    this.domainId = Math.floor(random() * 0xffffffff) >>> 0;
    this.sequence = 0;
    this.pending = new Map();     // key -> spot
    this.lastSent = new Map();    // key -> ms the station was last put in a message
    this.outbox = [];             // messages built but not yet sent
    this.nextFlush = now() + interval;
    this.failures = 0;
    this.retryAt = 0;
    this.busy = false;
    this.error = '';
    this.sent = 0;                // spots sent (handed to the transport) this session
    this.lastSentAt = 0;
    this.dropped = 0;
  }

  // A spot: {call, locator, snr (or undefined), freqHz, mode, timeMs}. false if it repeats one.
  add(spot) {
    if (!spot?.call || !(spot.freqHz > 0) || !spot.mode) return false;
    const key = keyOf(spot), t = this.now();
    if (t - (this.lastSent.get(key) ?? -Infinity) < this.repeatMs) return false;
    const old = this.pending.get(key);
    if (old) {   // already waiting: keep it once, with the grid and the best SNR heard
      old.locator ||= spot.locator;
      if (Number.isFinite(spot.snr) && !(old.snr >= spot.snr)) old.snr = spot.snr;
      return false;
    }
    this.pending.set(key, { ...spot });
    while (this.pending.size > MAX_PENDING) { this.pending.delete(this.pending.keys().next().value); this.dropped++; }
    this.onChange(this.state());
    return true;
  }

  clear() {
    this.pending.clear(); this.outbox = []; this.failures = 0; this.retryAt = 0; this.error = '';
    this.nextFlush = this.now() + this.interval;
    this.onChange(this.state());
  }

  state() {
    return {
      pending: this.pending.size, outbox: this.outbox.length, sent: this.sent, lastSentAt: this.lastSentAt,
      failures: this.failures, retryAt: this.failures ? this.retryAt : 0, error: this.error, dropped: this.dropped,
      canSend: !!this.transport, nextFlush: this.nextFlush, busy: this.busy,
    };
  }

  // The batch, when it is due: pending spots become messages in the outbox.
  flush() {
    const t = this.now();
    this.nextFlush = t + this.interval;
    if (!this.pending.size) return 0;
    const spots = [...this.pending.values()];
    const { messages, sequence } = encodeMessages({ receiver: this.receiver(), spots, sequence: this.sequence, domainId: this.domainId, exportSec: Math.floor(t / 1000), test: this.test });
    this.sequence = sequence >>> 0;
    for (const [k] of this.pending) this.lastSent.set(k, t);
    for (const [k, at] of this.lastSent) if (t - at >= this.repeatMs) this.lastSent.delete(k);
    this.pending.clear();
    for (const m of messages) this.outbox.push({ bytes: m.bytes, spots: m.count });
    while (this.outbox.length > MAX_OUTBOX) { this.outbox.shift(); this.dropped++; }
    return messages.length;
  }

  // Called often (every second or so): batches when due, sends what is waiting.
  async tick() {
    if (this.busy || !this.transport) return false;
    const t = this.now();
    if (t >= this.nextFlush) this.flush();
    if (!this.outbox.length || t < this.retryAt) return false;
    this.busy = true;
    try {
      while (this.outbox.length) {
        const head = this.outbox[0];
        await this.transport(head.bytes);
        this.outbox.shift();
        this.sent += head.spots;
      }
    } catch (err) {
      this.busy = false;
      this.failures++;
      this.retryAt = this.now() + retryDelay(this.failures);
      this.error = err?.message || String(err);
      this.onChange(this.state());
      return false;
    }
    this.busy = false;
    this.failures = 0; this.retryAt = 0; this.error = '';
    this.lastSentAt = this.now();
    this.onChange(this.state());
    return true;
  }
}

// Whether reporting can work, or why not, in words for the page ('' when it can).
export function reportProblem({ call, grid, canSend }) {
  if (!String(call || '').trim()) return 'set your callsign';
  if (!validGrid(String(grid || '').trim())) return 'set your grid square';
  if (!canSend) return 'PSK Reporter needs the desktop app (UDP)';
  return '';
}

export const mapUrl = (call) => `https://pskreporter.info/pskmap.html?callsign=${encodeURIComponent(String(call || '').trim().toUpperCase())}`;
