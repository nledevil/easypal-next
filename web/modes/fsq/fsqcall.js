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

// Which of fldigi's answers the page sends by itself: with "Answer ? @ #" on (answer), '?' (our
// S/N report of them) and '@' (our grid as the QTH), and the "ack" to a '#' message saved for us;
// with "$" on (heard), '$': fldigi's heard list ("k1abc Heard:" and a line a station, "call,
// HH:MM, s/n", newest first, the asker among them). Never the others (fldigi would also answer
// & ^ * ! ~ ; and change speed for > <).
export function autoReply({ trigger, reply, forUs, grid, answer = true, heard = false }) {
  if (!reply) return null;
  if (trigger === '$') return heard ? reply : null;
  if (!answer) return null;
  if (trigger === '?') return reply;
  if (trigger === '@') return grid ? reply : null;
  if (trigger === '#') return forUs ? reply : null;
  return null;
}
// Whether the page could answer a trigger by itself (with its switch on).
export const answerable = (trigger) => '?@#$'.includes(trigger);

// fldigi's answer to '$' as fsq.cxx's parse_dollar makes it, from fldigi's heard list
// (fl_digi.cxx's heard_list(): "call,HH:MM,s/n" entries, newest first, joined by new lines, a
// space after each comma): the asker's call, " Heard:", a new line and the list.
export function heardAnswer(asker, list) {
  return `${asker} Heard:\n${list.join('\n').replace(/,/g, ', ')}`;
}

// ---------------------------------------------------------------- the sounder
// fldigi's FSQ sounder (fsq.cxx's sounder(), run by SOUNDER_loop while FSQ is the mode): every so
// often a short over with nothing in it but our header (fsq_xmt(" ")), so that others hear us. Its
// choice: off (fldigi's default), 1, 10, 30 or 60 minutes. Started, the first is 5 s later; when
// due, with the squelch open (an over being heard) it tries again 10 s later, while we transmit it
// skips to the next, else it sounds; the next is a whole interval after. The page looks once a
// second (fldigi every 10 ms) and only while FSQ is on (not IFKP); Stop turns it off.
//   new Sounder({ now (seconds), busy, transmitting, send }); start(seconds), stop(), tick() -> what it did
export const SOUNDER_CHOICES = [0, 60, 600, 1800, 3600];
export class Sounder {
  constructor({ now = () => Date.now() / 1000, busy = () => false, transmitting = () => false, send = () => {} } = {}) {
    Object.assign(this, { now, busy, transmitting, send });
    this.secs = 0;
    this.next = 0;
  }
  get on() { return this.secs > 0; }
  start(seconds) {
    this.secs = SOUNDER_CHOICES.includes(Number(seconds)) ? Number(seconds) : 0;
    this.next = this.secs ? this.now() + 5 : 0;
  }
  stop() { this.secs = 0; this.next = 0; }
  // '' (off, or not yet), 'busy' (the squelch is open: again in 10 s), 'tx' (transmitting: the
  // next in an interval) or 'sounded'.
  tick() {
    const t = this.now();
    if (!this.secs || t < this.next) return '';
    if (this.busy()) { this.next = t + 10; return 'busy'; }
    if (this.transmitting()) { this.next = t + this.secs; return 'tx'; }
    this.next = t + this.secs;
    this.send();
    return 'sounded';
  }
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
