// The MFSK modem as the worker uses it, and the Node test too: fldigi's mfsk.cxx compiled to
// WebAssembly (../../wasm/mfsk.mjs, built by modem/modes/mfsk/build.sh), fed and read at 48 kHz.
// The modem resamples to fldigi's 8 kHz inside (11025 Hz for MFSK11 and MFSK22).
//
// MFSK sends one of 16 tones (8 in MFSK31, 32 in MFSK4 and MFSK8) at a time, each symbol carrying
// 4 bits (3, 5) of a rate-1/2 convolutional code, interleaved, with IZ8BLY's varicode: a strong,
// narrow keyboard mode that copies through fading and static that defeat PSK31, and is well
// below the noise you can hear. The receiver finds the symbol timing itself; it must be tuned to
// within about half a tone spacing, and the AFC holds it there.

import { PictureFeed } from '../keyboard/pictures-core.js';
import { holdWhileSending } from '../keyboard/stream.js';

export const PCM_SCALE = 29000;   // peak of the transmitted audio, as FT8's

// fldigi's submodes (mfsk::mfsk in mfsk.cxx): modem rate, tones, samples a symbol, bits a symbol,
// interleaver depth, and the zero bits of its preamble and flush. The L modes interleave 40 times
// deeper, for paths with long fades, and print about 25 s late.
export const SUBMODES = [
  { id: 'MFSK4', rate: 8000, tones: 32, symlen: 2048, symbits: 5, depth: 5, preamble: 107 },
  { id: 'MFSK8', rate: 8000, tones: 32, symlen: 1024, symbits: 5, depth: 5, preamble: 107 },
  { id: 'MFSK11', rate: 11025, tones: 16, symlen: 1024, symbits: 4, depth: 10, preamble: 107 },
  { id: 'MFSK16', rate: 8000, tones: 16, symlen: 512, symbits: 4, depth: 10, preamble: 107 },
  { id: 'MFSK22', rate: 11025, tones: 16, symlen: 512, symbits: 4, depth: 10, preamble: 107 },
  { id: 'MFSK31', rate: 8000, tones: 8, symlen: 256, symbits: 3, depth: 10, preamble: 107 },
  { id: 'MFSK32', rate: 8000, tones: 16, symlen: 256, symbits: 4, depth: 10, preamble: 107 },
  { id: 'MFSK64', rate: 8000, tones: 16, symlen: 128, symbits: 4, depth: 10, preamble: 180 },
  { id: 'MFSK128', rate: 8000, tones: 16, symlen: 64, symbits: 4, depth: 20, preamble: 214 },
  { id: 'MFSK64L', rate: 8000, tones: 16, symlen: 128, symbits: 4, depth: 400, preamble: 2500 },
  { id: 'MFSK128L', rate: 8000, tones: 16, symlen: 64, symbits: 4, depth: 800, preamble: 5000 },
];
export const DEFAULT_SUBMODE = 'MFSK16';
export const submode = (id) => SUBMODES.find((s) => s.id === id) || SUBMODES.find((s) => s.id === DEFAULT_SUBMODE);

// IZ8BLY's varicode: the bits each byte takes, its "00" separator included (mfskvaricode.cxx),
// one base-36 digit a byte.
const VARICODE_BITS = 'bbbbbbbb8bbbb8bbbbbbbbbbbbbbbbcc399aaaa999a98999889999999999a9a9a89888899899888889888999999aaaaaa57664776587675577664677777aaaacccccccccccccccccccccccccccccccccaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaabbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
export const varicodeBits = (byte) => parseInt(VARICODE_BITS[byte & 255], 36);

// How a submode looks and how fast it is: tone spacing (Hz, also the baud rate), the width the
// tones take (tones * spacing: each tone a spacing wide), fldigi's bandwidth ((tones - 1) *
// spacing, lowest tone to highest), data bits a second (the code is rate 1/2), characters a
// second for ordinary text (about 8 bits each), and how far the AFC pulls a signal in (a quarter
// of a spacing either way; the decoder copies to about half).
export function timing(id) {
  const s = submode(id);
  const spacing = s.rate / s.symlen;
  return {
    id: s.id, tones: s.tones, spacing, baud: spacing, width: s.tones * spacing, bandwidth: (s.tones - 1) * spacing,
    bps: spacing * s.symbits / 2, cps: spacing * s.symbits / 2 / 8, afcHz: spacing / 4,
  };
}

// Seconds on the air for this text (as sendable() gives it), as fldigi's transmitter works it out:
// the preamble (a third of its zero bits; the L modes send none), CR STX CR, the text, CR EOT CR,
// a 1 bit and the flush, then the soft stop; two coded bits a data bit, symbits a symbol. (The
// interleaver is cleared first with the preamble's coded bits, whose remainder after the last
// whole symbol stays and counts towards the first symbol; what is left over when the flush ends
// is dropped.)
export function airtime(text, id) {
  const s = submode(id);
  const bytes = [...new TextEncoder().encode(text)];
  const bits = (list) => list.reduce((n, b) => n + varicodeBits(b), 0);
  const long = s.id.endsWith('L');
  const a = (long ? 0 : Math.floor(s.preamble / 3)) + bits([13, 2, 13]) + bits(bytes) + bits([13, 4, 13]) + 1 + s.preamble;
  const stop = 2 * (Math.floor(s.rate * 100 / 1000 / s.symlen) + 1);
  const symbols = Math.floor(((2 * s.preamble) % s.symbits + 2 * a) / s.symbits) + Math.floor(2 * stop / s.symbits);
  return symbols * s.symlen / s.rate;
}

// ---------------------------------------------------------------- pictures
// fldigi sends MFSK pictures in these submodes (its CAP_IMG), and receives them in any.
export const PICTURE_SUBMODES = ['MFSK16', 'MFSK32', 'MFSK64', 'MFSK128'];
export const canSendPicture = (id) => PICTURE_SUBMODES.includes(submode(id).id);

// fldigi's header before a picture: its size, C for colour, p4 or p2 for the faster speeds (fewer
// samples a pixel).
export const pictureHeader = ({ w, h, color, spp = 8 }) => `\nSending Pic:${w}x${h}${color ? 'C' : ''}${spp === 8 ? '' : `p${spp}`};`;

// Seconds on the air for a picture over, as fldigi's transmitter sends it: the over's start, the
// header, a flush (the preamble's zero bits), 44 ms of the lowest tone, the picture (spp samples at
// 8000 Hz a byte: three a pixel in colour, one in grey), another flush, and the over's end.
export function pictureAirtime({ w, h, color, spp = 8 }, id) {
  const s = submode(id);
  const flush = Math.ceil(2 * s.preamble / s.symbits) * s.symlen / s.rate;
  return airtime(pictureHeader({ w, h, color, spp }), id) + 2 * flush + 352 / 8000 + w * h * (color ? 3 : 1) * spp / 8000;
}

// ---------------------------------------------------------------- what can be sent
// MFSK's varicode carries any byte: text goes as UTF-8 and a new line as LF, as fldigi sends them.
// Control characters other than new line, tab and backspace are dropped (one of them, ENQ, would
// start an MFSK picture in fldigi).
export function sendable(text) {
  const t = String(text).replace(/\r\n?/g, '\n');
  return { text: t.replace(/[\x00-\x07\x0b-\x1f\x7f]/g, '') };
}
export const prepare = (text) => sendable(text).text;

// ---------------------------------------------------------------- receive
// Received bytes as text: UTF-8 (across pushes), a line ending CR, LF or CR LF as one new line;
// fldigi's start and end of an over (CR STX CR, CR EOT CR) as one new line each; tab and backspace
// (delete the last character) kept, other control characters dropped.
export class RxText {
  constructor() { this.decoder = new TextDecoder('utf-8'); this.cr = false; this.frame = false; }
  add(bytes) {
    let out = '';
    for (const ch of this.decoder.decode(bytes, { stream: true })) {
      if (ch === '\r') {
        this.cr = true;
        if (this.frame) { this.frame = false; continue; }
        out += '\n';
        continue;
      }
      if (ch === '\n') {
        this.frame = false;
        if (this.cr) { this.cr = false; continue; }
        out += '\n';
        continue;
      }
      this.cr = false;
      if (ch === '\x02' || ch === '\x04') { this.frame = true; continue; }
      this.frame = false;
      if (/[\x00-\x07\x0b-\x1f\x7f]/.test(ch)) continue;
      out += ch;
    }
    return out;
  }
}

const toPcm = (f) => {
  const pcm = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, f[i])) * PCM_SCALE);
  return pcm;
};

// Each character of the text as its bytes (UTF-8), and for each character the index of its first
// byte (-1 for the second half of a surrogate pair, which is no character of its own).
function bytesOf(text) {
  const enc = new TextEncoder();
  const bytes = [];
  const first = [];
  for (let i = 0; i < text.length; i++) {
    const ch = String.fromCodePoint(text.codePointAt(i));
    first.push(bytes.length);
    if (ch.length === 2) { first.push(-1); i++; }
    bytes.push(...enc.encode(ch));
  }
  return { bytes: Uint8Array.from(bytes), first };
}

export class MfskModem {
  // m: the module from createMfsk(). Only one at a time: fldigi's settings are global.
  constructor(m) {
    this.m = m;
    this.r = new m.Mfsk();
    this.cfg = { submode: DEFAULT_SUBMODE, reverse: false, afc: true, squelch: true, squelchLevel: 5 };
    this.rx = new RxText();
    this.pics = new PictureFeed(this.r);
    this.configure({});
    holdWhileSending(this);   // a transmission keeps the settings it started with
  }

  // { submode: 'MFSK16'…, reverse, afc, squelch, squelchLevel (0-100) }: any of them. A new
  // submode starts a new receiver on the same frequency.
  configure(cfg) {
    this.cfg = { ...this.cfg, ...cfg };
    this.r.configure(this.cfg);
  }

  // The modem's own numbers for the submode: { samplerate, tones, spacing, symlen, symbits, depth }.
  info() { return this.r.info(); }

  // Where to listen, Hz: fldigi's frequency for the mode, the middle of the tones. As a click on
  // fldigi's waterfall, it starts the AFC again. search (a click on the waterfall): first look for
  // a signal near hz in the last 8 s heard, and tune to its middle if there is one (fldigi's MFSK
  // has no search: MFSK16 must be clicked within about 8 Hz). Returns where the receiver is now.
  setFrequency(hz, search = false) { return this.r.setFrequency(hz, !!search); }

  // That search alone: { found, hz, level }. It looks within half the signal's width and two tone
  // spacings of hz (MFSK16: 156 Hz) for where the submode's comb of tones holds the most power in
  // an averaged spectrum; level is that power against the noise's, and over 2 it counts as found.
  search(hz) { return this.r.search(hz); }

  // The receiver's state: its frequency (the AFC moves it), the signal metric 0-100 (the
  // decoder's; the squelch compares it with the level) and fldigi's s/n (dB).
  stats() { return { freq: this.r.frequency(), metric: this.r.metric(), snr: this.r.snr() }; }

  // 48 kHz audio in; out: the text decoded from it, the receiver's state, and pic: what came of a
  // picture being received (PictureFeed's update, ../keyboard/pictures-core.js), or null.
  push(samples) {
    const text = this.rx.add(this.r.push(samples));
    return { text, ...this.stats(), pic: this.pics.update() };
  }

  // Forget what was heard (after our own transmission).
  reset() { this.r.reset(); this.rx = new RxText(); }

  // The text as MFSK on hz (fldigi's frequency for the mode), with the submode and reverse
  // configured: { pcm: Int16Array at 48 kHz, echo: [{t (s), ch}], text: what was sent }. Each
  // character of the echo comes with the time it starts going out.
  encode(text, hz) {
    const t = sendable(text).text;
    const { bytes, first } = bytesOf(t);
    const { pcm: f, echo } = this.r.encode(bytes, hz);
    const chars = [...t];
    const out = [];
    let k = 0;
    for (const b of first) {
      if (b < 0) continue;
      out.push({ t: echo[b] / 48000, ch: chars[k++] });
    }
    return { pcm: toPcm(f), echo: out, text: t };
  }

  // A transmission sent a piece at a time, so what is typed during an over goes in the same over
  // (the keyboard panel's TxFeeder). txStart(hz): a new one, with the submode and reverse
  // configured now; fldigi's preamble goes out with the first piece. txAdd(text, { minSamples,
  // finish }): the text (as prepare() gives it), then fldigi's idle (a null character and zero
  // bits, which print nothing) up to minSamples at 48 kHz if the text came to less; with finish,
  // fldigi's end (CR EOT CR and the flush). Returns { pcm: Int16Array, starts }: for each
  // character of text, the sample (counted from this piece) where it starts going out.
  txStart(hz) { this.r.txStart(hz); }
  txAdd(text, { minSamples = 0, finish = false } = {}) {
    const { bytes, first } = bytesOf(text);
    const { pcm: f, starts } = this.r.txAdd(bytes, minSamples, finish);
    return { pcm: toPcm(f), starts: first.map((b) => (b < 0 ? -1 : starts[b])) };
  }
  txEnd() { this.r.txEnd(); }

  // A picture over (fldigi's "Send image"): rgb, three bytes a pixel, w x h; color or grey; spp 8,
  // 4 or 2 (X1, X2, X4); on hz. pictureStart makes it and returns its length at 48 kHz (0: the
  // submode sends no pictures); picturePull(max) gives its next piece, Int16Array at 48 kHz,
  // empty at the end; pictureEnd drops it.
  canPicture() { return this.r.canPicture(); }
  pictureStart({ rgb, w, h, color = true, spp = 8, hz = 1500 }) { return this.r.pictureStart(rgb, w, h, !!color, spp, hz); }
  picturePull(max) { return toPcm(this.r.picturePull(max)); }
  pictureEnd() { this.r.pictureEnd(); }

  delete() { this.r.delete(); }
}

// ---------------------------------------------------------------- the macros and the log
// A new line before and after, as on RTTY, so the text starts on a clean line.
export function cqText(me) {
  const m = me || 'MYCALL';
  return `\nCQ CQ CQ de ${m} ${m} ${m}\nCQ CQ CQ de ${m} ${m} ${m} pse k\n`;
}
export const callDeText = (call, me) => `${call || 'CALL'} de ${me || 'MYCALL'} `;

// ADIF has MFSK as a mode with these submodes (FT4 and JS8 are MFSK submodes too).
export const adifMode = (id) => ({ mode: 'MFSK', submode: submode(id).id });

// A QSO's station-log entry (../../log.js): ADIF MODE MFSK with its SUBMODE (MFSK16 and so on),
// the submode also in the entry's mode text. freqHz: the dial plus the audio frequency (USB), as
// fldigi logs it, or null when the dial isn't known.
export function qsoEntry({ call, rstSent = '599', rstRcvd = '599', timeOn, now = Date.now(), dialHz = 0, audioHz = 0, submode: id = DEFAULT_SUBMODE, opName = '' }) {
  const callsign = String(call || '').trim().toUpperCase();
  const a = adifMode(id);
  return {
    dir: 'qso', kind: 'mfsk', adifMode: a.mode, adifSubmode: a.submode,
    callsign, rstSent: String(rstSent).trim(), rstRcvd: String(rstRcvd).trim(),
    time: now, timeOn: timeOn && timeOn <= now ? timeOn : now,
    name: [opName, a.submode, `sent ${rstSent}`, `received ${rstRcvd}`].filter(Boolean).join(', '),
    ...(opName ? { opName } : {}),
    mode: a.submode,
    freqHz: dialHz ? Math.round(dialHz + audioHz) : null,
  };
}
