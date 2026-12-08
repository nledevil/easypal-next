// FSQCALL, FSQ's directed protocol, around fldigi's own parser (fsq.cxx's parse_rx_text, which
// runs in the wasm): the CRC in each over's header, reading the parser's messages, the heard
// list, and which of fldigi's answers the page sends by itself. No page, so the Node test runs it.
//
// An over: " \n" + "k1abc:" + CRC8("k1abc") in two hex digits + the text + "  \b  ". The text
// starts with the calls it is for (or "allcall", "cqcqcq"), each then a space or a trigger:
//   ' ' text: print it              '?' what is my S/N?          '@' where are you? (QTH)
//   '#' save to a file ('#[name]')  '&' send your QTC text       '$' who have you heard?
//   '^' what program?               '!' repeat this now          '~' repeat this in 15 s
//   '|' show an alert               '*' wake up (SELCAL)         '>' '<' faster, slower
//   ';' relay to another station    '%' a picture follows        '+' send me a file

// fldigi's CRC8 (crc8.h): polynomial 0x07, starting at 0, over the bytes, as two hex digits.
const TABLE = Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let j = 0; j < 8; j++) c = ((c << 1) ^ (c & 0x80 ? 0x07 : 0)) & 0xff;
  return c;
});
export function crc8(s) {
  let v = 0;
  for (const ch of String(s)) v = TABLE[v ^ (ch.charCodeAt(0) & 0xff)];
  return v.toString(16).padStart(2, '0');
}

// The header fldigi puts before our text in directed mode.
export const header = (myCall) => `${myCall}:${crc8(myCall)}`;

// Our call as FSQ sends it and listens for it: as set, or in lower case (fldigi's option).
export const fsqCall = (callsign, lowercase) => (lowercase ? String(callsign || '').toLowerCase() : String(callsign || ''));

// fldigi's test for a callsign (fsq.cxx's valid_callsign): a regular expression, 3 to 20 characters.
const CALL = /^(?=.{3,20}$)[A-Za-z0-9]?[A-Za-z/]+[0-9]+[A-Za-z0-9/]+$/;

export const TRIGGERS = " !#$%&'()*+,-.;<=>?@[\\]^_{|}~";
const NAMES = { ' ': 'message', '?': 'S/N query', '@': 'QTH query', '#': 'message to save', '&': 'QTC query', '$': 'heard-list query',
  '^': 'program query', '!': 'repeat request', '~': 'delayed repeat request', '|': 'alert', '*': 'wake-up', '>': 'speed up', '<': 'slow down',
  ';': 'relay request', '%': 'picture', '+': 'file request', '[': 'relayed message' };
export const triggerName = (t) => NAMES[t] || `'${t}'`;

// A directed message as fldigi's receive pane prints it ("k1abc:?", "k1abc: hello\n",
// "k1abc:#[notes] text") -> { from, trigger, text }.
export function readDirected(line) {
  const s = String(line).replace(/\n+$/, '');
  const p = s.indexOf(':');
  const from = p > 0 ? s.slice(0, p) : '';
  const rest = p >= 0 ? s.slice(p + 1) : s;
  const trigger = rest && TRIGGERS.includes(rest[0]) ? rest[0] : ' ';
  return { from, trigger, text: trigger === ' ' ? rest.trim() : rest.slice(1).trim() };
}

// Whether an over's text names our call as one of the calls it is for (not only allcall or
// cqcqcq): fldigi's parser answers both alike, the page answers '#' only for us.
export function addressedTo(over, myCall) {
  if (!myCall) return false;
  const p = over.indexOf(':');
  // after "caller:" and the two CRC digits, the calls, each ended by a trigger
  let rest = p >= 0 ? over.slice(p + 3) : over;
  for (;;) {
    rest = rest.replace(/^[ ]+/, '');
    let i = 0;
    while (i < rest.length && !TRIGGERS.includes(rest[i]) && rest[i] !== '\n') i++;
    const word = rest.slice(0, i);
    if (!word) return false;
    if (word === myCall) return true;
    if (word !== 'allcall' && word !== 'cqcqcq' && !CALL.test(word)) return false;   // fldigi's: the calls end at a word that isn't one
    if (i >= rest.length || rest[i] !== ' ') return false;
    rest = rest.slice(i);
  }
}

// Which of fldigi's answers the page sends by itself, with "answer queries" on: '?' (our S/N
// report of them) and '@' (our grid as the QTH), and the "ack" to a '#' message saved for us.
// Never the others (fldigi would also answer & $ ^ * ! ~ ; and change speed for > <).
export function autoReply({ trigger, reply, forUs, grid }) {
  if (!reply) return null;
  if (trigger === '?') return reply;
  if (trigger === '@') return grid ? reply : null;
  if (trigger === '#') return forUs ? reply : null;
  return null;
}

// The parser's events from one block, as messages: a directed line with the answer fldigi made
// for it (one over ends in a block, so they pair up).
export function gather(events, overText, myCall) {
  const heard = [], directed = [];
  let reply = '', delayed = '';
  for (const e of events) {
    if (e.kind === 'heard') heard.push({ call: e.a, snr: e.b });
    else if (e.kind === 'reply') reply = e.a;
    else if (e.kind === 'delayed') delayed = e.a;
    else if (e.kind === 'dir') directed.push(readDirected(e.a));
  }
  for (const d of directed) {
    const at = overText.lastIndexOf(`${d.from}:`);
    Object.assign(d, { reply, delayed, forUs: at >= 0 && addressedTo(overText.slice(at), myCall) });
  }
  // An answer with no line printed ('*' wakes fldigi up and answers "ack" without printing)
  if (!directed.length && (reply || delayed)) {
    const from = (reply || delayed).split(/[ ;]/)[0];
    directed.push({ from, trigger: '*', text: '', reply, delayed, forUs: true });
  }
  return { heard, directed };
}

// ---------------------------------------------------------------- the heard list
// fldigi's heard list: each station's call (as it sent it), when last heard, and its s/n ("-5 db"
// from fldigi). Aging: forget stations not heard for this many minutes (0: never).
export class HeardList {
  constructor() { this.map = new Map(); }
  add(call, snr, now = Date.now()) {
    if (!call) return;
    const key = call.toLowerCase();
    const old = this.map.get(key);
    this.map.set(key, { call, snr: String(snr || '').replace(/\s*db$/i, ' dB'), time: now, count: (old?.count || 0) + 1 });
  }
  age(minutes, now = Date.now()) {
    if (!minutes) return;
    for (const [k, v] of this.map) if (now - v.time > minutes * 60000) this.map.delete(k);
  }
  // The call as the station sends it, if heard (FSQ matches calls exactly, case and all).
  find(call) { return this.map.get(String(call).toLowerCase())?.call || ''; }
  list() { return [...this.map.values()].sort((a, b) => b.time - a.time); }
  clear() { this.map.clear(); }
}

// '#' messages, as fldigi saves them: appended to the file of that name ("k1abc.txt", or the
// [name] given), each with fldigi's "Received:" line.
export class SavedFiles {
  constructor() { this.map = new Map(); }
  add(name, text, now = Date.now()) {
    const old = this.map.get(name);
    this.map.set(name, { name, text: (old?.text || '') + text, time: now });
  }
  list() { return [...this.map.values()].sort((a, b) => b.time - a.time); }
  clear() { this.map.clear(); }
}
