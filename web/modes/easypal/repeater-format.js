// EasyPal's repeater mode, the parts with no browser APIs (tested in Node by
// web/test/repeater.test.mjs): the files that carry requests and replies over the air, callsign
// lists, which received files the repeater offers, the beacon's timing, and the rule that the
// repeater and hybrid sending are never on together.
//
// On the air everything is an ordinary HamDRM file, sent like a text message, so any HamDRM
// station can decode it and EasyPal or QSSTV shows it as text. The names end in ".txt" and start
// with EasyPal's UTC stamp (the transport ID is a hash of the name, so two requests must differ):
//
//   <stamp>-rptr-<cmd>.txt     a request to a repeater; cmd is ping (interrogate), dir, get or ctl
//   <stamp>-rptr-status.txt    a repeater's status: its answer to ping and ctl, and its beacon
//   <stamp>-repeaterdir.txt    a repeater's directory, the answer to dir
//
// The body is text, CRLF line ends: "de <call>", a line for people, then "key: value" lines that
// start with "rptr: 1" (the format's version); a directory then has a "--" line and one line per
// file, "<name> | <bytes> | <from call> | <yyyy-mm-dd hh:mmZ>". A get is answered with the file
// itself, under the name it was received with, so a station that heard part of it from the
// original sender can complete it, and a BSR for it is answered with a FIX as for any file sent.
//
// This format is EasyPal Next's own. Old EasyPal repeaters used short request files of their own,
// which we could not decode with confidence: they will not answer these requests, and ours will
// not answer theirs. A directory named "repeaterdir.txt" without our lines is still shown as text.

import { isBeaconPicture } from './repeater-card.js';

export const VERSION = 1;
export const COMMANDS = { ping: 'interrogate', dir: 'directory', get: 'file', ctl: 'remote control' };
export const CONTROLS = ['pause', 'resume', 'beacon-off', 'beacon-on'];
export const BEACON_MIN = 10, BEACON_MAX = 60;   // minutes, as EasyPal allowed

const two = (n) => String(n).padStart(2, '0');
// EasyPal's stamp: yymmddhhmmss, UTC.
export const stampOf = (date) => `${two(date.getUTCFullYear() % 100)}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}` +
  `${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}`;
const utc = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z';

const NAME = /^(?:\d{12}-)?(?:rptr-(ping|dir|get|ctl|status)|(repeaterdir))\.txt$/i;
// Is this file name one of the repeater's? (A quick test before reading the body.)
export const isRepeaterName = (name) => NAME.test(name || '');

// ---------------------------------------------------------------- callsigns
export const normCall = (c) => String(c || '').trim().toUpperCase();
// The callsign without /P, /M or a prefix: the longest part between slashes.
export const baseCall = (c) => normCall(c).split('/').reduce((a, b) => (b.length > a.length ? b : a), '');

// "K1ABC, N0XYZ  W1*" -> ['K1ABC', 'N0XYZ', 'W1*']
export const parseCallList = (text) => String(text || '').toUpperCase().split(/[\s,;]+/).filter(Boolean);

// Is call on the list? Entries match the callsign with or without /P and the like; an entry
// ending in * matches every callsign that starts with the rest.
export function callListed(call, list) {
  const c = normCall(call), b = baseCall(call);
  if (!c) return false;
  return list.some((e) => (e.endsWith('*') ? c.startsWith(e.slice(0, -1)) || b.startsWith(e.slice(0, -1)) : e === c || baseCall(e) === b));
}

// May this station use the repeater? -> null if so, else why not.
export function refusal(call, { banned = '', allowed = '' } = {}) {
  if (callListed(call, parseCallList(banned))) return 'banned';
  const allow = parseCallList(allowed);
  if (allow.length && !callListed(call, allow)) return 'not on the allowed list';
  return null;
}

// A request for us? "to" blank or "*" is for any repeater.
export const addressedTo = (to, me) => !to || to === '*' || baseCall(to) === baseCall(me);

// ---------------------------------------------------------------- the files
const crlf = (lines) => new TextEncoder().encode(lines.join('\r\n') + '\r\n');
const field = (k, v) => (v === undefined || v === null || v === '' ? null : `${k}: ${String(v).replace(/[\r\n]+/g, ' ')}`);

// A request. -> { name, bytes }
//   cmd: ping | dir | get | ctl; from: our call; to: the repeater, or '' / '*' for any;
//   file: the name wanted (get); control: one of CONTROLS (ctl)
export function encodeRequest({ cmd, from, to = '', file = '', control = '', date = new Date() }) {
  if (!COMMANDS[cmd]) throw new Error(`unknown repeater command ${cmd}`);
  const target = normCall(to) || '*';
  const what = cmd === 'get' ? `file ${file}` : cmd === 'ctl' ? `remote control: ${control}` : COMMANDS[cmd];
  const lines = [`de ${normCall(from)}`, `Repeater request (${what}) to ${target === '*' ? 'any repeater' : target}`,
    `rptr: ${VERSION}`, `cmd: ${cmd}`, `to: ${target}`, field('file', cmd === 'get' ? file : ''), field('control', cmd === 'ctl' ? control : '')];
  return { name: `${stampOf(date)}-rptr-${cmd}.txt`, bytes: crlf(lines.filter(Boolean)) };
}

// A repeater's status, as an answer (to: the station that asked) or a beacon (to: '*').
//   state: on | paused; files: how many it offers; beaconMin: 0 if off; mode: its TX mode;
//   snr: the request as heard; info: a note (a file not found, too long, …)
export function encodeStatus({ from, to = '*', state = 'on', files = 0, beaconMin = 0, mode = '', snr = null, info = '', date = new Date() }) {
  const target = normCall(to) || '*';
  const human = `Repeater ${normCall(from)} is ${state}: ${files} file${files === 1 ? '' : 's'}` +
    `${beaconMin ? `, beacon every ${beaconMin} min` : ''}${target !== '*' ? `. For ${target}` : ''}${snr != null ? `, heard at ${snr} dB` : ''}${info ? `. ${info}` : ''}`;
  const lines = [`de ${normCall(from)}`, human, `rptr: ${VERSION}`, 'type: status', `to: ${target}`, `state: ${state}`, `files: ${files}`,
    `beacon: ${beaconMin || 'off'}`, field('mode', mode), field('snr', snr), field('info', info)];
  return { name: `${stampOf(date)}-rptr-status.txt`, bytes: crlf(lines.filter(Boolean)) };
}

// The directory: files is [{ name, size, callsign, time }], newest first.
export function encodeDirectory({ from, to = '*', files, date = new Date() }) {
  const lines = [`de ${normCall(from)}`, `Repeater ${normCall(from)} directory, ${files.length} file${files.length === 1 ? '' : 's'}, ${utc(date.getTime())}`,
    `rptr: ${VERSION}`, 'type: dir', `to: ${normCall(to) || '*'}`, `files: ${files.length}`, '--',
    ...files.map((f) => `${f.name.replace(/[\r\n|]/g, '_')} | ${f.size} | ${normCall(f.callsign) || '?'} | ${utc(f.time)}`)];
  return { name: `${stampOf(date)}-repeaterdir.txt`, bytes: crlf(lines) };
}

const decodeText = (bytes) => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
};

// A received file -> what it says, or null if it isn't one of the repeater's.
//   { type: 'request', cmd, from, to, file, control }
//   { type: 'status', from, to, state, files, beaconMin, mode, snr, info, text }
//   { type: 'dir', from, to, files: [{ name, size, callsign, time }], text }
//   { type: 'dir', foreign: true, from, text }: a directory in another format (an old EasyPal's)
// from: the "de" line's call, else the HamDRM callsign (callsign).
export function parseRepeaterFile(name, bytes, callsign = '') {
  const m = NAME.exec(name || '');
  if (!m) return null;
  const text = decodeText(bytes).replace(/\0+$/, '');
  const lines = text.split(/\r?\n/);
  const de = /^de\s+(\S+)/i.exec(lines[0] || '');
  const from = normCall(de ? de[1] : callsign);
  const kv = {};
  let i = 0;
  for (; i < lines.length && lines[i].trim() !== '--'; i++) {
    const f = /^([a-z]+):\s*(.*)$/.exec(lines[i].trim());
    if (f && !(f[1] in kv)) kv[f[1]] = f[2].trim();
  }
  if (!kv.rptr) {
    // Not ours: only an old EasyPal repeater's directory is worth showing, as text.
    return m[2] ? { type: 'dir', foreign: true, from, to: '', files: [], text: text.trim() } : null;
  }
  const to = normCall(kv.to) === '*' ? '*' : normCall(kv.to);
  const kind = m[1] ? m[1].toLowerCase() : 'dir';   // the request's command, status, or dir (a directory)
  if (m[1] && kind !== 'status') {
    const cmd = (kv.cmd || kind).toLowerCase();
    if (!COMMANDS[cmd]) return null;
    return { type: 'request', cmd, from, to, file: kv.file || '', control: (kv.control || '').toLowerCase() };
  }
  const human = lines.slice(1).find((l) => l.trim() && !/^[a-z]+:/.test(l.trim())) || '';
  if (kind === 'status') {
    const num = (v) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
    return {
      type: 'status', from, to, state: kv.state || 'on', files: num(kv.files) ?? 0, beaconMin: num(kv.beacon) ?? 0,
      mode: kv.mode || '', snr: num(kv.snr), info: kv.info || '', text: human.trim(),
    };
  }
  const files = [];
  for (const line of lines.slice(i + 1)) {
    const parts = line.split(' | ');
    if (parts.length < 4) continue;
    const [size, call, when] = parts.slice(-3);
    const t = Date.parse(when.trim().replace(' ', 'T').replace(/Z$/, ':00Z'));
    files.push({ name: parts.slice(0, -3).join(' | ').trim(), size: Number(size) || 0, callsign: call.trim() === '?' ? '' : call.trim(), time: Number.isNaN(t) ? null : t });
  }
  return { type: 'dir', from, to, files, text: human.trim() };
}

// ---------------------------------------------------------------- what the repeater offers
// Received records ({ name, callsign, time, data: Blob | Uint8Array, repeater }) -> the files it
// offers, newest first: kept for the repeater, younger than maxAgeDays, and as many of the newest
// as fit in maxFiles and maxMB. Older ones stay in the gallery; they are just no longer offered.
const sizeOf = (r) => r.size ?? r.data?.size ?? r.data?.length ?? 0;
export function offeredFiles(records, { maxAgeDays = 7, maxMB = 10, maxFiles = 30, now = Date.now() } = {}) {
  const out = [];
  let total = 0;
  const newest = records.filter((r) => r.repeater && now - r.time <= maxAgeDays * 86400000).sort((a, b) => b.time - a.time);
  for (const r of newest) {
    const size = sizeOf(r);
    if (out.length >= maxFiles || total + size > maxMB * 1048576) break;
    total += size;
    out.push({ ...r, size });
  }
  return out;
}

// Should a file just received be kept for the repeater? Not its own traffic (a repeater's beacon
// picture included), text messages or BSRs, nor files from a station that may not use it.
export const keepForRepeater = (name, callsign, opts) =>
  !isRepeaterName(name) && !isBeaconPicture(name) && !/\.chat$/i.test(name || '') && !/^x?bsr\.bin$/i.test(name || '') && !refusal(callsign, opts);

// ---------------------------------------------------------------- beacon and hybrid
export const beaconMinutes = (m) => Math.min(BEACON_MAX, Math.max(BEACON_MIN, Math.round(Number(m) || 30)));

// Time for a beacon? lastAt: when the last went (or the repeater was turned on); busy: the
// channel is in use or we are sending, so wait for the next look.
export const beaconDue = ({ now, lastAt, minutes, busy }) => !busy && now - lastAt >= beaconMinutes(minutes) * 60000;

// EasyPal does not allow the repeater and hybrid sending together: turning one on turns the other
// off. changes: what was just saved; s: the settings after it. -> { off: changes to save, note } or null.
export function exclusive(changes, s) {
  if (changes.rptrOn && s.txHybrid) return { off: { txHybrid: false }, note: 'Hybrid sending is off: the repeater and hybrid mode don\'t work together (as in EasyPal).' };
  if (changes.txHybrid && s.rptrOn) return { off: { rptrOn: false }, note: 'The repeater is off: hybrid mode and the repeater don\'t work together (as in EasyPal).' };
  return null;
}
