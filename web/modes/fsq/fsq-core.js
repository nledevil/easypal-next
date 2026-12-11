// FSQ and IFKP as the worker uses them, and the Node test too: fldigi's fsq.cxx and ifkp.cxx
// compiled to WebAssembly (../../wasm/fsq.mjs, built by modem/modes/fsq/build.sh), fed and read at
// 48 kHz (fldigi runs FSQ at 12000 Hz and IFKP at 16000 Hz; the modem resamples inside), and
// FSQCALL's directed protocol around fldigi's own parser.
//
// Both send 33 tones, one at a time, and carry the data in the step from one tone to the next
// (incremental frequency keying, with a varicode of one or two symbols a character), so the
// receiver needs no exact tuning: FSQ (Murray Greenman ZL1BPU's Fast Simple QSO) copies within
// about 60 Hz, IFKP (fldigi's variant, 33 % wider) within about 100.
//
// FSQCALL, FSQ's directed mode: every over starts "mycall:" and the CRC8 of mycall in two hex
// digits ("k1abc:f3"), so a receiver knows who sent it. A message for one station starts with its
// call, then a trigger: a space and text to print, '?' (what is my S/N?), '@' (where are you?),
// '#' (save this to a file), '&' '$' '^' '!' '~' '|' '*' '>' '<' ';' '%'... An over for nobody in
// particular just prints. fldigi's parser (fsq.cxx's parse_rx_text) runs in the wasm; this file
// decides what to do with what it says.
import { modeOf } from './fsq-modes.js';
import { PictureFeed } from '../keyboard/pictures-core.js';
import { holdWhileSending } from '../keyboard/stream.js';

export * from './fsq-modes.js';

export const PCM_SCALE = 29000;   // peak of the transmitted audio, as FT8's

// ---------------------------------------------------------------- the modem
export class FsqModem {
  // m: the module from createFsq(). Only one at a time: fldigi's settings are global.
  constructor(m) {
    this.m = m;
    this.r = new m.Fsq();
    this.cfg = { submode: 'fsq-4.5', squelch: true, squelchLevel: 20, myCall: '', myQth: '', lowercase: false, freqLock: true };
    this.pics = new PictureFeed(this.r);
    this.configure({});
    holdWhileSending(this);   // a transmission keeps the settings it started with
  }

  // { submode ('fsq-2' … 'fsq-6', 'ifkp-0.5' … 'ifkp-2.0'), squelch, squelchLevel (0-100), myCall,
  // myQth (FSQ's '@' answer: the grid), lowercase (FSQ: our call in lower case), freqLock (IFKP:
  // always 1500 Hz, fldigi's default) }: any of them.
  configure(cfg) {
    this.cfg = { ...this.cfg, ...cfg };
    const s = modeOf(this.cfg.submode);
    this.cfg.submode = s.id;
    const rest = { ...this.cfg };
    delete rest.submode;
    this.r.configure({ ...rest, mode: s.family, fsqBaud: s.fsqBaud ?? 4.5, ifkpBaud: s.ifkpBaud ?? 1,
      myCall: String(this.cfg.myCall || ''), myQth: String(this.cfg.myQth || '') });
  }

  // Where to listen, Hz: the middle of the tones (IFKP with freqLock stays on 1500).
  setFrequency(hz) { this.r.setFrequency(hz); }

  // The receiver's state: its frequency, the signal metric 0-100 (what the squelch compares),
  // fldigi's s/n estimate (dB) and whether its squelch is open (FSQ: during an over).
  stats() {
    return { freq: this.r.frequency(), metric: this.r.metric(), snr: this.r.snr(), open: this.r.squelchOpen() };
  }

  // fldigi's modem's numbers: { sampleRate, bandwidth, symlen } (symlen: as sent at this speed).
  info() { return { sampleRate: this.r.sampleRate(), bandwidth: this.r.bandwidth(), symlen: this.r.txSymbolLength() }; }

  // fldigi's CRC8 (crc8.h) of a string: two lower-case hex digits.
  crc(s) { return this.r.crc(String(s)); }

  // 48 kHz audio in; out: the text decoded (FSQ: everything heard, as fldigi's monitor pane),
  // what fldigi's FSQCALL parser said meanwhile (events: dir, heard, reply, delayed; see
  // fsq_core.h), the '#' messages it saved (files: [{ name, text }]), the receiver's state, and
  // pic: what came of a picture being received (PictureFeed's update,
  // ../keyboard/pictures-core.js), or null.
  push(samples) {
    const text = this.r.push(samples);
    return { text, events: this.r.events(), files: this.r.files(), ...this.stats(), pic: this.pics.update() };
  }

  // A picture over, as fldigi's Xmt button sends it: rgb (three bytes a pixel) at one of fldigi's
  // sizes for the mode (pictureSizes()), colour or grey, on hz; FSQ's is for `to` (a call, or
  // allcall). avatar (IFKP): our 59 x 74 avatar after "pic%A". pictureStart returns its length
  // at 48 kHz (0: not a size or colour fldigi sends in the mode); picturePull(max) its next piece,
  // Int16Array at 48 kHz, empty at the end; pictureEnd drops it.
  pictureStart({ rgb, w, h, color = true, hz = 1500, to = 'allcall', avatar = false }) {
    if (avatar) return w === 59 && h === 74 ? this.r.avatarStart(rgb, hz) : 0;
    return this.r.pictureStart(rgb, w, h, !!color, hz, String(to || 'allcall'));
  }
  picturePull(max) { return toPcm(this.r.picturePull(max)); }
  pictureEnd() { this.r.pictureEnd(); }

  // fldigi's heard list (FSQ's, or IFKP's), as its '$' answer lists it: ["k1abc,12:34,-5 db", …],
  // newest first. clearHeard() empties both; setClock(seconds since 1970) fixes the clock fldigi
  // reads (0: the real one), for tests.
  heardList(ifkp = false) { return Array.from(this.r.heard(!!ifkp)); }
  clearHeard() { this.r.clearHeard(); }
  setClock(seconds) { this.r.setClock(seconds || 0); }

  // Forget what was heard (after our own transmission).
  reset() { this.r.reset(); }

  // The text as an over on hz: { pcm: Int16Array at 48 kHz, echo: [{ t (s), ch }], text: what was
  // sent, dropped: characters FSQ can't send }. FSQ adds fldigi's header (" \n", our call, ':' and
  // its CRC) and end ("  \b  "); IFKP, idle symbols.
  encode(text, hz) {
    const s = sendable(text);
    const { pcm: f, echo } = this.r.encode(toBytes(s.text), hz);
    return { pcm: toPcm(f), echo: echo.map((e) => ({ t: e.sample / 48000, ch: String.fromCharCode(e.ch) })), text: s.text, dropped: s.dropped };
  }

  // A transmission sent a piece at a time (the keyboard panel's TxFeeder), as thor-core.js's:
  // txStart(hz); txAdd(text, { minSamples, finish }) -> { pcm, starts }, the idle being the
  // modem's own (no text: FSQ's idle symbol pair, IFKP's null); txEnd().
  txStart(hz) { this.r.txStart(hz); }
  txAdd(text, { minSamples = 0, finish = false } = {}) {
    const t = sendable(text).text;
    const { pcm: f, starts } = this.r.txAdd(toBytes(t), minSamples, finish);
    return { pcm: toPcm(f), starts: Array.from(starts) };
  }
  txEnd() { this.r.txEnd(); }

  delete() { this.r.delete(); }
}

function toPcm(f) {
  const pcm = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, f[i])) * PCM_SCALE);
  return pcm;
}

// ---------------------------------------------------------------- what can be sent
// FSQ's and IFKP's alphabet: printable ASCII, a new line, and £ ° ± × ÷ (sent as their ISO 8859-1
// bytes). A tab goes as a space; anything else is left out and listed.
const EXTRA = '£°±×÷';
export function sendable(text) {
  let out = '';
  const dropped = [];
  for (const ch of String(text).replace(/\r\n?/g, '\n').replace(/\t/g, ' ')) {
    if (ch === '\n' || (ch >= ' ' && ch <= '~') || EXTRA.includes(ch)) out += ch;
    else if (!dropped.includes(ch)) dropped.push(ch);
  }
  return { text: out, dropped };
}
export const prepare = (text) => sendable(text).text;
export const toBytes = (text) => Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);
