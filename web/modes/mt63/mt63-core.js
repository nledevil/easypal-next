// The MT63 modem as the worker uses it, and the Node test too: fldigi's mt63.cxx (Pawel Jalocha's
// MT63) compiled to WebAssembly (../../wasm/mt63.mjs, built by modem/modes/mt63/build.sh), fed
// and read at 48 kHz. The modem resamples to fldigi's 8 kHz inside (a 241-tap filter, by 6 each
// way).
//
// MT63 sends a character a symbol on 64 carriers at once, each character spread by a Walsh code
// over all of them and interleaved over the next 32 or 64 symbols, so a burst of noise, a fade or
// a carrier lost to a heterodyne costs nothing. It is fast (MT63-1000: 10 characters a second)
// and needs no tuning: the receiver finds a signal within 8 carriers of its frequency. ARES and
// emergency nets use it for that, and for sending whole messages. The price is width (500 to
// 2000 Hz) and a delay of the interleave (3.2 s at MT63-1000S, 6.4 s at 1000L).

export const PCM_SCALE = 29000;   // peak of the transmitted audio, as FT8's
// fldigi's six modes, as its mode menu lists them: bandwidth and short (32) or long (64 symbols)
// interleave. 1000L is what most nets use.
export const SUBMODES = ['500S', '500L', '1000S', '1000L', '2000S', '2000L'];
// fldigi's start tones (its MT63 settings, with its defaults): "Transmit lower start tone", a
// steady tone on the lowest carrier; "Transmit upper start tone", one on the highest too, each at
// half the level (only with the lower one: off, there are none); "Tone Duration (secs)", 1 to 10.
// fldigi makes them in whole 512-sample blocks at 8 kHz, so "4 s" is 62 blocks, 3.968 s.
export const START_TONES = { startTones: true, upperTone: true, toneSeconds: 4 };
export function clampToneSeconds(s) {
  const n = Math.trunc(Number(s));
  return Math.max(1, Math.min(10, Number.isFinite(n) ? n : START_TONES.toneSeconds));
}
export const toneSeconds = (s = START_TONES.toneSeconds) => Math.floor(8000 * clampToneSeconds(s) / 512) * 512 / 8000;
export const TONE_SECONDS = toneSeconds(4);

export function parseSubmode(id) {
  const m = /^(500|1000|2000)([SL])$/.exec(String(id));
  return m ? { bandwidth: Number(m[1]), longInterleave: m[2] === 'L' } : { bandwidth: 1000, longInterleave: true };
}
export const submodeId = ({ bandwidth = 1000, longInterleave = true } = {}) => `${bandwidth}${longInterleave ? 'L' : 'S'}`;
// fldigi's names: MT63-500S, MT63-1000L…
export const modeName = (cfg = {}) => `MT63-${submodeId(cfg)}`;

// How fast a setting is: symbols (characters) a second, the interleave (symbols, and seconds: how
// long after it is sent a character prints), the carrier spacing, and how far off frequency the
// receiver still finds the signal (8 carriers either way, fldigi's scan margin).
export function timing({ bandwidth = 1000, longInterleave = true } = {}) {
  const baud = bandwidth / 100;
  const interleave = longInterleave ? 64 : 32;
  return { baud, cps: baud, interleave, delaySeconds: interleave / baud, spacing: bandwidth / 64, marginHz: bandwidth / 8 };
}

// Where the signal is: fldigi's frequency is the middle of the band; its 64 carriers run from
// bandwidth / 2 below it to 31/64 of the bandwidth above (fldigi's waterfall cursor marks those).
// Each carrier is a carrier spacing wide, so the signal fills [low, low + bandwidth) with low half
// a spacing under the lowest carrier: what the waterfall mark covers.
export function band(hz, { bandwidth = 1000 } = {}) {
  const spacing = bandwidth / 64;
  const first = hz - bandwidth / 2;
  return { first, last: first + 63 * spacing, low: first - spacing / 2, high: first + 63.5 * spacing };
}

// The frequencies the page allows: the signal between 200 and 3000 Hz (a 3 kHz SSB filter).
export function clampFreq(hz, { bandwidth = 1000 } = {}) {
  const half = bandwidth / 2;
  return Math.round(Math.min(3000 - half, Math.max(200 + half, Number(hz) || 1500)));
}

// Seconds on the air for this text (as sendable() gives it), as fldigi's transmitter works it out:
// the start tones (cfg.startTones, cfg.toneSeconds); a symbol a byte, two for a byte over 127
// (sent as 127, then the byte - 128); then the interleave flushed: nulls and a last "jamming"
// symbol, as many symbols as the interleave.
export function airtime(text, cfg = {}) {
  const t = timing(cfg);
  const bytes = new TextEncoder().encode(text);
  const high = cfg.eightBit === false ? 0 : bytes.filter((b) => b > 127).length;
  return (cfg.startTones === false ? 0 : toneSeconds(cfg.toneSeconds)) + (bytes.length + high + t.interleave) / t.baud;
}

// ---------------------------------------------------------------- what can be sent
// With 8-bit characters on (fldigi's default), any text goes, as UTF-8 (fldigi sends its bytes
// over 127 with an escape). Off, MT63 carries 7-bit ASCII only: anything else is left out and
// listed (fldigi would send each of its bytes as a '.'). A new line goes as LF alone, as fldigi
// sends it.
export function sendable(text, eightBit = true) {
  const t = String(text).replace(/\r\n?/g, '\n');
  if (eightBit) return { text: t, dropped: [] };
  let out = '';
  const dropped = [];
  for (const ch of t) {
    if (ch.codePointAt(0) < 128) out += ch;
    else if (!dropped.includes(ch)) dropped.push(ch);
  }
  return { text: out, dropped };
}
export const prepare = (text, eightBit = true) => sendable(text, eightBit).text;

// ---------------------------------------------------------------- receive
// Received bytes as text: UTF-8 (across pushes), a line ending CR, LF or CR LF as one new line,
// tab and backspace (delete the last character) kept, other control characters dropped (the
// nulls MT63 idles with, when 8-bit characters are off).
export class RxText {
  constructor() { this.decoder = new TextDecoder('utf-8'); this.cr = false; }
  add(bytes) {
    let s = this.decoder.decode(bytes, { stream: true });
    if (this.cr && s.startsWith('\n')) s = s.slice(1);
    if (s) this.cr = s.endsWith('\r');
    return s.replace(/\r\n?/g, '\n').replace(/[\x00-\x07\x0b-\x1f\x7f]/g, '');
  }
}

export class MT63Modem {
  // m: the module from createMt63(). Only one at a time: fldigi's settings are global.
  constructor(m) {
    this.m = m;
    this.r = new m.MT63();
    this.cfg = { bandwidth: 1000, longInterleave: true, eightBit: true, longIntegration: false, squelch: true, squelchLevel: 7, ...START_TONES };
    this.rx = new RxText();
    this.configure({});
  }

  // { bandwidth (500, 1000, 2000), longInterleave, eightBit, longIntegration, squelch,
  // squelchLevel, startTones, upperTone, toneSeconds }: any of them. A new bandwidth or interleave starts a new receiver on
  // the same frequency.
  configure(cfg) {
    this.cfg = { ...this.cfg, ...cfg };
    this.r.configure(this.cfg);
  }

  // Where to listen, Hz: fldigi's frequency for MT63, the middle of the band. The receiver finds a
  // signal within timing(cfg).marginHz of it.
  setFrequency(hz) { this.r.setFrequency(hz); }

  // The receiver's state: its frequency, the decoder's S/N as a ratio 0-99.9 (what the squelch
  // compares; 0 while squelched), and fldigi's status bar: s/n (dB) and the signal's offset from
  // the receiver (Hz).
  stats() {
    return { freq: this.r.frequency(), metric: this.r.metric(), snr: this.r.snr(), offset: this.r.offset() };
  }

  // 48 kHz audio in; out: the text decoded from it, and the receiver's state.
  push(samples) {
    const text = this.rx.add(this.r.push(samples));
    return { text, ...this.stats() };
  }

  // What the decoder still holds (a character prints the interleave after it was sent): call
  // before transmitting, as fldigi does.
  flush() { return this.rx.add(this.r.flush()); }

  // Forget what was heard (after our own transmission).
  reset() { this.r.reset(); this.rx = new RxText(); }

  // The text as MT63 on hz (fldigi's frequency for the mode), with the settings configured:
  // { pcm: Int16Array at 48 kHz, echo: [{t (s), ch}], text: what was sent, dropped: what 7-bit
  // can't carry }. Each character of the echo comes with the time its first symbol starts.
  encode(text, hz) {
    const s = sendable(text, this.cfg.eightBit);
    const bytes = new TextEncoder().encode(s.text);
    const { pcm: f, echo } = this.r.encode(bytes, hz);
    const pcm = toInt16(f);
    // The echo is the bytes sent: back to characters, each at its first byte.
    const dec = new TextDecoder('utf-8');
    const out = [];
    let first = null;
    for (const e of echo) {
      first ??= e.sample;
      const ch = dec.decode(Uint8Array.of(e.ch), { stream: true });
      if (ch) { out.push({ t: first / 48000, ch }); first = null; }
    }
    return { pcm, echo: out, text: s.text, dropped: s.dropped };
  }

  // A transmission sent a piece at a time, so what is typed during an over goes in the same over
  // (the keyboard panel's TxFeeder). txStart(hz): a new one, with the settings configured now;
  // fldigi's start tones go out with the first piece. txAdd(text, { minSamples, finish }): the
  // text (as prepare() gives it), a character a symbol, then fldigi's idle (nulls, which print
  // nothing) up to minSamples at 48 kHz if the text came to less; with finish, the interleave
  // flushed and the end. Returns { pcm: Int16Array, starts }: for each character of text, the
  // sample (counted from this piece) where its first symbol starts going out.
  txStart(hz) { this.r.txStart(hz); }
  txAdd(text, { minSamples = 0, finish = false } = {}) {
    const enc = new TextEncoder();
    const bytes = [];
    const first = [];
    for (let i = 0; i < text.length; i++) {
      const ch = String.fromCodePoint(text.codePointAt(i));
      first.push(bytes.length);
      if (ch.length === 2) { first.push(-1); i++; }
      bytes.push(...enc.encode(ch));
    }
    const { pcm: f, starts } = this.r.txAdd(Uint8Array.from(bytes), minSamples, finish);
    return { pcm: toInt16(f), starts: first.map((b) => (b < 0 ? -1 : starts[b])) };
  }
  txEnd() { this.r.txEnd(); }

  delete() { this.r.delete(); }
}

function toInt16(f) {
  const pcm = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, f[i])) * PCM_SCALE);
  return pcm;
}

// ---------------------------------------------------------------- the macros and the log
// A new line before and after, as on RTTY, so the text starts on a clean line.
export function cqText(me) {
  const m = me || 'MYCALL';
  return `\nCQ CQ CQ de ${m} ${m} ${m}\nCQ CQ CQ de ${m} ${m} ${m} pse k\n`;
}
export const callDeText = (call, me) => `${call || 'CALL'} de ${me || 'MYCALL'} `;

// A QSO's station-log entry (../../log.js): ADIF MODE MT63 (ADIF has no submodes for it), the
// setting in the entry's mode text. freqHz: the dial plus the audio frequency (USB), as fldigi
// logs it, or null when the dial isn't known.
export function qsoEntry({ call, rstSent = '599', rstRcvd = '599', timeOn, now = Date.now(), dialHz = 0, audioHz = 0, cfg = {}, opName = '' }) {
  const callsign = String(call || '').trim().toUpperCase();
  return {
    dir: 'qso', kind: 'mt63', adifMode: 'MT63',
    callsign, rstSent: String(rstSent).trim(), rstRcvd: String(rstRcvd).trim(),
    time: now, timeOn: timeOn && timeOn <= now ? timeOn : now,
    name: [opName, modeName(cfg), `sent ${rstSent}`, `received ${rstRcvd}`].filter(Boolean).join(', '),
    ...(opName ? { opName } : {}),
    mode: modeName(cfg),
    freqHz: dialHz ? Math.round(dialHz + audioHz) : null,
  };
}
