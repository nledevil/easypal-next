// The THOR and DominoEX modems as the worker uses them, and the Node test too: fldigi's thor.cxx
// and dominoex.cxx compiled to WebAssembly (../../wasm/thor.mjs, built by modem/modes/thor/build.sh),
// fed and read at 48 kHz. fldigi runs each submode at 8000, 11025 or 16000 Hz; the modem resamples
// inside.
//
// Both send 18 tones, one at a time, and carry the data in the step from one tone to the next
// (IFK+: incremental frequency keying), so a signal a little off frequency, or drifting, still
// decodes, and the receiver needs no exact tuning. DominoEX sends its varicode straight; THOR adds
// a convolutional code and an interleaver, so it copies through noise and static crashes that
// DominoEX loses, a little slower. Between characters, while the operator is not typing, both send
// fldigi's "secondary text" (usually the callsign), which the other station sees in a status line
// rather than in its received text.
import { RxText } from '../olivia/olivia-core.js';

import { PictureFeed, sizeIndex } from '../keyboard/pictures-core.js';
import { holdWhileSending } from '../keyboard/stream.js';

export const PCM_SCALE = 29000;   // peak of the transmitted audio, as FT8's

// fldigi's submodes (thor.cxx's and dominoex.cxx's constructors): sample rate, samples a symbol,
// tone spacing in bins (doublespaced), and THOR's flush (idle characters at the end of an over).
// adif: ADIF 3.1's submode, where it has one.
const S = (id, name, family, sr, symlen, ds, flush, adif) => ({ id, name, family, sr, symlen, ds, flush, adif });
export const SUBMODES = [
  S('thor-micro', 'THOR Micro', 'thor', 8000, 4000, 1, 4, 'THOR-M'),
  S('thor-4', 'THOR 4', 'thor', 8000, 2048, 2, 4, 'THOR4'),
  S('thor-5', 'THOR 5', 'thor', 11025, 2048, 2, 4, 'THOR5'),
  S('thor-8', 'THOR 8', 'thor', 8000, 1024, 2, 4, 'THOR8'),
  S('thor-11', 'THOR 11', 'thor', 11025, 1024, 1, 8, 'THOR11'),
  S('thor-16', 'THOR 16', 'thor', 8000, 512, 1, 8, 'THOR16'),
  S('thor-22', 'THOR 22', 'thor', 11025, 512, 1, 16, 'THOR22'),
  S('thor-25', 'THOR 25', 'thor', 8000, 320, 1, 20, ''),
  S('thor-32', 'THOR 32', 'thor', 8000, 256, 1, 20, ''),
  S('thor-44', 'THOR 44', 'thor', 11025, 256, 1, 4, ''),
  S('thor-56', 'THOR 56', 'thor', 16000, 290, 1, 20, ''),
  S('thor-25x4', 'THOR 25 x4', 'thor', 8000, 320, 4, 40, 'THOR25X4'),
  S('thor-50x1', 'THOR 50 x1', 'thor', 8000, 160, 1, 40, 'THOR50X1'),
  S('thor-50x2', 'THOR 50 x2', 'thor', 8000, 160, 2, 40, 'THOR50X2'),
  S('thor-100', 'THOR 100', 'thor', 8000, 80, 1, 40, 'THOR100'),
  S('dominoex-micro', 'DominoEX Micro', 'dominoex', 8000, 4000, 1, 0, 'DOM-M'),
  S('dominoex-4', 'DominoEX 4', 'dominoex', 8000, 2048, 2, 0, 'DOM4'),
  S('dominoex-5', 'DominoEX 5', 'dominoex', 11025, 2048, 2, 0, 'DOM5'),
  S('dominoex-8', 'DominoEX 8', 'dominoex', 8000, 1024, 2, 0, 'DOM8'),
  S('dominoex-11', 'DominoEX 11', 'dominoex', 11025, 1024, 1, 0, 'DOM11'),
  S('dominoex-16', 'DominoEX 16', 'dominoex', 8000, 512, 1, 0, 'DOM16'),
  S('dominoex-22', 'DominoEX 22', 'dominoex', 11025, 512, 1, 0, 'DOM22'),
  S('dominoex-44', 'DominoEX 44', 'dominoex', 11025, 256, 2, 0, 'DOM44'),
  S('dominoex-88', 'DominoEX 88', 'dominoex', 11025, 128, 1, 0, 'DOM88'),
];
const BY_ID = new Map(SUBMODES.map((s) => [s.id, s]));
export const DEFAULT_SUBMODE = 'thor-16';
export const submodeOf = (id) => BY_ID.get(id) || BY_ID.get(DEFAULT_SUBMODE);
export const isSubmode = (id) => BY_ID.has(id);
export const modeName = (id) => submodeOf(id).name;
export const isDominoex = (id) => submodeOf(id).family === 'dominoex';

// How fast a submode is: baud (symbols a second), tone spacing and bandwidth (18 tones, Hz: the
// signal fills the band from the frequency - bandwidth / 2 to + bandwidth / 2), and how far off
// frequency the receiver still copies (Hz either way: two tone spacings is safe; fldigi's receiver
// looks four beyond the signal's edges).
export function timing(id) {
  const s = submodeOf(id);
  const baud = s.sr / s.symlen;
  const spacing = baud * s.ds;
  return { baud, spacing, bandwidth: 18 * spacing, sampleRate: s.sr, symlen: s.symlen, marginHz: 2 * spacing };
}

// ---------------------------------------------------------------- airtime, exact to fldigi's transmitter
// The bits each byte takes: IZ8BLY's MFSK varicode (THOR's primary characters, and DominoEX's FEC),
// and DominoEX's varicode in symbols (nibbles) a byte, from fldigi's mfskvaricode.cxx and dominovar.cxx.
const MFSK_BITS = 'bbbbbbbb8bbbb8bbbbbbbbbbbbbbbbcc399aaaa999a98999889999999999a9a9a89888899899888889888999999aaaaaa57664776587675577664677777aaaacccccccccccccccccccccccccccccccccaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaabbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const DOMINO_NIBBLES = '3333333323333233333333333333333312333332333322232222222222333232322222222222222222222222222333333122212221222211221212222223333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333333';
const mfskBits = (b) => parseInt(MFSK_BITS[b], 36);
const domNibbles = (b) => parseInt(DOMINO_NIBBLES[b], 36);
const DOMINO_SEC_NUL = 3;   // DominoEX's idle: a secondary null, 3 nibbles

// DominoEX's FEC (MultiPSK's) sends a byte through the MFSK varicode, control characters and
// 127-159 as _, and leaves LF out (dominoex.cxx's sendMuPskEX).
const fecByte = (b) => ((b >= 1 && b <= 7) || (b >= 9 && b <= 12) || (b >= 14 && b <= 31) || (b >= 127 && b <= 159) ? 95 : b);

// The bytes of an over: what fldigi sends around the text (CR STX CR before, CR EOT CR after,
// Micro without STX and EOT).
function overBytes(s) {
  const micro = s.id.endsWith('-micro');
  return { before: micro ? [13] : [13, 2, 13], after: micro ? [13] : [13, 4, 13] };
}

// Seconds on the air for this text (what sendable() keeps of it), and the samples at 48 kHz.
export function airtime(text, { submode = DEFAULT_SUBMODE, fec = false } = {}) {
  const s = submodeOf(submode);
  const bytes = [...new TextEncoder().encode(sendable(text, { submode, fec }).text)];
  const { before, after } = overBytes(s);
  const all = [...before, ...bytes, ...after];
  // fldigi's soft stop: a tone of SoftStart (100 ms) rounded up to whole symbols, after the flush.
  const softStop = Math.floor(Math.floor(s.sr * 100 / 1000) / s.symlen) + 1;
  let symbols;
  if (s.family === 'thor') {
    // 16 symbols of preamble; then each bit, coded at rate 1/2, 4 coded bits a symbol: an idle
    // null, the over's bytes, and the flush's nulls.
    const bits = mfskBits(0) * (1 + s.flush) + all.reduce((n, b) => n + mfskBits(b), 0);
    symbols = 16 + Math.floor(bits / 2) + softStop;
  } else if (fec) {
    const bits = 5 * mfskBits(95) + all.reduce((n, b) => n + (b === 10 ? 0 : mfskBits(fecByte(b))), 0);
    symbols = Math.floor(bits / 2) + softStop;
  } else {
    symbols = 5 * DOMINO_SEC_NUL + all.reduce((n, b) => n + domNibbles(b), 0) + softStop;
  }
  const samples = symbols * s.symlen;
  return { seconds: samples / s.sr, samples48k: Math.ceil(samples * 48000 / s.sr) };
}

// ---------------------------------------------------------------- pictures
// fldigi sends THOR pictures in THOR 11, 16, 22, 25, 32, 44 and 56 (its CAP_IMG). Not THOR 25
// here: fldigi's receiver there decodes the header only after the picture has started.
export const PICTURE_SUBMODES = ['thor-11', 'thor-16', 'thor-22', 'thor-32', 'thor-44', 'thor-56'];
export const canSendPicture = (id) => PICTURE_SUBMODES.includes(id);

// fldigi's header before a picture: "pic%" and a letter for the size (fldigi's size choice) and
// colour; grey is lower case, but 640 x 480 grey is F.
const COLOUR = 'TMPSLV', GREY = 'tmpslF';
export function pictureHeader({ w, h, color, avatar }) {
  if (avatar) return AVATAR_HEADER;
  const i = sizeIndex(w, h);
  return i < 0 ? '' : `\npic%${(color ? COLOUR : GREY)[i]}`;
}
// An avatar: fldigi's 59 x 74 in colour after "pic%A" (thor.cxx's TX_STATE_AVATAR); the receiver
// shows it beside the Call box (fldigi's avatar box), not as a picture.
export const AVATAR_HEADER = '\npic%A';
export const AVATAR = { w: 59, h: 74, color: true, avatar: true };

// Ours, not fldigi's: idle NULs the modem (thor_core.cpp's HEADER_PADS) sends before and after a
// picture header in THOR 32, 44 and 56, so a receiver's squelch has opened before the header and
// THOR 44's short flush still lets its last characters out of the decoder. A NUL is fldigi's
// idle, which any receiver ignores.
export const HEADER_PADS = { 'thor-32': [6, 0], 'thor-44': [8, 4], 'thor-56': [10, 0] };

// Seconds on the air for a picture over, as our transmitter sends it: the over's start, the
// header (with HEADER_PADS's NULs), a flush, 20 symbols of silence and 20 of the sync tone, the picture (10 samples a byte:
// three a pixel in colour, one in grey), and the over's end.
// An avatar's is a 59 x 74 colour picture's (its header the same length).
export function pictureAirtime({ w, h, color, avatar }, id) {
  const s = submodeOf(id);
  const softStop = Math.floor(Math.floor(s.sr * 100 / 1000) / s.symlen) + 1;
  const extra = Math.floor(mfskBits(0) * s.flush / 2) + softStop + 40;
  const [before, after] = HEADER_PADS[s.id] || [0, 0];
  const header = '\0'.repeat(before) + pictureHeader({ w, h, color, avatar }) + '\0'.repeat(after);
  return airtime(header, { submode: id }).seconds + extra * s.symlen / s.sr + w * h * (color ? 3 : 1) * 10 / s.sr;
}

// ---------------------------------------------------------------- what can be sent
// THOR and DominoEX carry any byte: text goes as UTF-8 and a new line as LF, as fldigi sends them.
// DominoEX's FEC (MultiPSK's code) loses LF and bytes 1-31 and 127-159: a new line goes as CR,
// and characters it would garble (tab, €, …) are dropped and listed.
export function sendable(text, { fec = false, submode = DEFAULT_SUBMODE } = {}) {
  const t = String(text).replace(/\r\n?/g, '\n');
  if (!(fec && isDominoex(submode))) return { text: t, dropped: [] };
  let out = '';
  const dropped = [];
  const enc = new TextEncoder();
  for (const ch of t) {
    if (ch === '\n') { out += '\r'; continue; }
    const ok = [...enc.encode(ch)].every((b) => b >= 32 && fecByte(b) === b);
    if (ok) out += ch;
    else if (!dropped.includes(ch)) dropped.push(ch);
  }
  return { text: out, dropped };
}

// The text as it will go out, as the TX box's echo shows it (a new line stays a new line).
export const prepare = (text, cfg = {}) => sendable(text, cfg).text.replace(/\r/g, '\n');

// ---------------------------------------------------------------- the modem
export class ThorModem {
  // m: the module from createThor(). Only one at a time: fldigi's settings are global.
  constructor(m) {
    this.m = m;
    this.r = new m.Thor();
    this.cfg = { submode: DEFAULT_SUBMODE, reverse: false, squelch: true, squelchLevel: 30, fec: false, secText: 'EasyPal Next ' };
    this.rx = new RxText();
    this.pics = new PictureFeed(this.r);
    this.configure({});
    holdWhileSending(this);   // a transmission keeps the settings it started with
  }

  // { submode ('thor-16', 'dominoex-11'…), reverse, squelch, squelchLevel (0-100), fec (DominoEX),
  // secText (sent while idle) }: any of them. A new submode or FEC starts a new receiver on the
  // same frequency.
  configure(cfg) {
    this.cfg = { ...this.cfg, ...cfg };
    if (!isSubmode(this.cfg.submode)) this.cfg.submode = DEFAULT_SUBMODE;
    const { submode, secText, ...rest } = this.cfg;
    this.r.configure({ ...rest, mode: submode, secText: String(secText || '').replace(/[^ -z]/g, '') || 'EasyPal Next ' });
  }

  // Where to listen, Hz: fldigi's frequency for the mode, the middle of the tones.
  setFrequency(hz) { this.r.setFrequency(hz); }

  // The receiver's state: its frequency, the signal metric 0-100 (what the squelch compares), and
  // fldigi's status bar: s/n (dB) and, in THOR, err (%, how much the FEC is correcting).
  stats() {
    const snr = this.r.snr(), err = this.r.err();
    return { freq: this.r.frequency(), metric: this.r.metric(), snr: snr > -99 ? snr : null, err: err >= 0 ? err : null };
  }

  // The submode's numbers from fldigi's modem: { sampleRate, symlen, bandwidth }.
  info() { return { sampleRate: this.r.sampleRate(), symlen: this.r.symbolLength(), bandwidth: this.r.bandwidth() }; }

  // 48 kHz audio in; out: the text decoded from it, the other station's idle text heard (sec), the
  // receiver's state, and pic: what came of a picture being received (PictureFeed's update,
  // ../keyboard/pictures-core.js), or null.
  push(samples) {
    const text = this.rx.add(this.r.push(samples));
    const sec = String.fromCharCode(...this.r.secondary());
    return { text, sec, ...this.stats(), pic: this.pics.update() };
  }

  // Forget what was heard (after our own transmission).
  reset() { this.r.reset(); this.rx = new RxText(); }

  // The text as an over on hz (fldigi's frequency for the mode), with the submode, reverse and FEC
  // configured: { pcm: Int16Array at 48 kHz, echo: [{t (s), ch}], text: what was sent, dropped:
  // characters DominoEX's FEC cannot carry }. Each character of the echo comes with the time its
  // first symbol starts.
  encode(text, hz) {
    const s = sendable(text, this.cfg);
    const bytes = new TextEncoder().encode(s.text);
    const { pcm: f, echo } = this.r.encode(bytes, hz);
    const dec = new TextDecoder('utf-8');
    const out = [];
    for (const e of echo) {
      const ch = dec.decode(Uint8Array.of(e.ch), { stream: true });
      if (ch) out.push({ t: e.sample / 48000, ch: ch === '\r' ? '\n' : ch });
    }
    return { pcm: toPcm(f), echo: out, text: s.text.replace(/\r/g, '\n'), dropped: s.dropped };
  }

  // A transmission sent a piece at a time, so what is typed during an over goes in the same over
  // (the keyboard panel's TxFeeder). txStart(hz): a new one, with the submode, reverse and FEC
  // configured now; fldigi's preamble goes out with the first piece. txAdd(text, { minSamples,
  // finish }): the text (as prepare() gives it), then fldigi's idle (the secondary text, which
  // prints only in the other station's status line) up to minSamples at 48 kHz if the text came to
  // less; with finish, the end of the over. Returns { pcm: Int16Array, starts }: for each character
  // of text, the sample (counted from this piece) where its first symbol starts.
  txStart(hz) { this.r.txStart(hz); }
  txAdd(text, { minSamples = 0, finish = false } = {}) {
    const enc = new TextEncoder();
    const fec = this.cfg.fec && isDominoex(this.cfg.submode);
    const bytes = [];
    const first = [];
    for (let i = 0; i < text.length; i++) {
      const ch = String.fromCodePoint(text.codePointAt(i));
      first.push(bytes.length);
      if (ch.length === 2) { first.push(-1); i++; }
      if (fec && ch === '\n') bytes.push(13);   // FEC's new line
      else bytes.push(...enc.encode(ch));
    }
    const { pcm: f, starts } = this.r.txAdd(Uint8Array.from(bytes), minSamples, finish);
    return { pcm: toPcm(f), starts: first.map((b) => (b < 0 || b >= starts.length ? -1 : starts[b])) };
  }
  txEnd() { this.r.txEnd(); }

  // A picture over (fldigi's "Send image"): rgb, three bytes a pixel, at one of fldigi's sizes
  // (../keyboard/pictures-core.js PICTURE_SIZES); color or grey; on hz. pictureStart makes it and
  // returns its length at 48 kHz (0: the submode sends no pictures, or not that size);
  // picturePull(max) gives its next piece, Int16Array at 48 kHz, empty at the end; pictureEnd
  // drops it.
  canPicture() { return this.r.canPicture(); }
  // avatar: our avatar (59 x 74, colour) as fldigi sends it, after "pic%A". fldigiHeader: without
  // our NULs around the header (HEADER_PADS), as fldigi sends it (the tests use it).
  pictureStart({ rgb, w, h, color = true, hz = 1500, avatar = false, fldigiHeader = false }) {
    this.r.headerPads(!fldigiHeader);
    if (avatar) return w === 59 && h === 74 ? this.r.avatarStart(rgb, hz) : 0;
    const i = sizeIndex(w, h);
    return i < 0 ? 0 : this.r.pictureStart(rgb, i, !!color, hz);
  }
  picturePull(max) { return toPcm(this.r.picturePull(max)); }
  pictureEnd() { this.r.pictureEnd(); }

  delete() { this.r.delete(); }
}

function toPcm(f) {
  const pcm = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, f[i])) * PCM_SCALE);
  return pcm;
}

// ---------------------------------------------------------------- the macros and the log
// A new line before and after, as on RTTY and Olivia, so the text starts on a clean line.
export function cqText(me) {
  const m = me || 'MYCALL';
  return `\nCQ CQ CQ de ${m} ${m} ${m}\nCQ CQ CQ de ${m} ${m} ${m} pse k\n`;
}
export const callDeText = (call, me) => `${call || 'CALL'} de ${me || 'MYCALL'} `;

// ADIF 3.1: THOR is a mode, with the submodes THOR-M, THOR4, THOR5, THOR8, THOR11, THOR16,
// THOR22, THOR25X4, THOR50X1, THOR50X2 and THOR100 (THOR 25, 32, 44 and 56 have none); DominoEX
// is MODE DOMINO with its speed as SUBMODE: DOM-M, DOM4, DOM5, DOM8, DOM11, DOM16, DOM22, DOM44 or
// DOM88 (ADIF 3.1.6; it also has DOMINOEX and DOMINOF, without the speed).
export function adifMode(id) {
  const s = submodeOf(id);
  return { mode: s.family === 'thor' ? 'THOR' : 'DOMINO', submode: s.adif };
}

// A QSO's station-log entry (../../log.js): ADIF MODE THOR with its SUBMODE (THOR16), or MODE
// DOMINO with its speed (DOM11); the submode's name also in the entry's mode text. freqHz: the dial plus
// the audio frequency (USB), as fldigi logs it, or null when the dial isn't known.
export function qsoEntry({ call, rstSent = '599', rstRcvd = '599', timeOn, now = Date.now(), dialHz = 0, audioHz = 0, submode = DEFAULT_SUBMODE, opName = '' }) {
  const callsign = String(call || '').trim().toUpperCase();
  const a = adifMode(submode);
  const name = modeName(submode);
  return {
    dir: 'qso', kind: 'thor', adifMode: a.mode, ...(a.submode ? { adifSubmode: a.submode } : {}),
    callsign, rstSent: String(rstSent).trim(), rstRcvd: String(rstRcvd).trim(),
    time: now, timeOn: timeOn && timeOn <= now ? timeOn : now,
    name: [opName, name, `sent ${rstSent}`, `received ${rstRcvd}`].filter(Boolean).join(', '),
    ...(opName ? { opName } : {}),
    mode: name,
    freqHz: dialHz ? Math.round(dialHz + audioHz) : null,
  };
}
