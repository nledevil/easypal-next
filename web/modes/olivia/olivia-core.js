// The Olivia and Contestia modems as the worker uses them, and the Node test too: fldigi's
// olivia.cxx and contestia.cxx compiled to WebAssembly (../../wasm/olivia.mjs, built by
// modem/modes/olivia/build.sh), fed and read at 48 kHz. The modem resamples to fldigi's 8 kHz
// inside (a 241-tap filter, by 6 each way).
//
// Olivia sends each block of characters as 64 tones (Contestia: 32) spread by a Walsh code over
// the whole block, so a character survives noise and fading that wipe out several tones; the
// receiver finds the signal's timing and frequency itself, within 4 tone spacings either way.
// The price is speed, and a delay: the decoder prints a block about four blocks after hearing it.

export const PCM_SCALE = 29000;   // peak of the transmitted audio, as FT8's
export const TONES = [4, 8, 16, 32, 64];
export const BANDWIDTHS = [125, 250, 500, 1000, 2000];   // Hz

// The settings people use, most common first ([tones, bandwidth]). fldigi's mode menu offers
// more (up to 64 tones and 2000 Hz); any combination of TONES and BANDWIDTHS works here.
export const COMMON = {
  olivia: [[8, 250], [8, 500], [16, 500], [32, 1000], [4, 250], [8, 1000], [4, 125], [16, 1000]],
  contestia: [[4, 250], [8, 250], [4, 500], [8, 500], [16, 500], [8, 1000], [16, 1000], [32, 1000]],
};

export const modeName = ({ mode = 'olivia', tones = 8, bandwidth = 250 } = {}) =>
  `${mode === 'contestia' ? 'Contestia' : 'Olivia'} ${tones}/${bandwidth}`;

// How fast a setting is: tone spacing and symbol rate (Hz, baud: both bandwidth / tones),
// characters a block (bits a tone: log2 tones), the block's length (s), characters a second, and
// how far off frequency the receiver still finds the signal (Hz either way: 8 FFT bins of half a
// tone spacing, fldigi's tuning margin).
export function timing({ mode = 'olivia', tones = 8, bandwidth = 250 } = {}) {
  const baud = bandwidth / tones;
  const perBlock = Math.round(Math.log2(tones));
  const symbols = mode === 'contestia' ? 32 : 64;
  const blockSeconds = symbols / baud;
  return { baud, spacing: baud, perBlock, blockSeconds, cps: perBlock / blockSeconds, marginHz: 4 * baud };
}

// Seconds on the air for this text (as sendable() gives it), as fldigi's transmitter works it out:
// the start tones (1.024 s); a first block holding a null and the first byte (the text is read in
// one byte a symbol); then full blocks; one symbol of the modulator's tail; the stop tones; and
// Olivia's 64 ms of silence at the end.
export function airtime(text, cfg = {}) {
  const t = timing(cfg);
  const n = new TextEncoder().encode(text).length;
  const blocks = 1 + Math.max(0, Math.ceil((n - 1) / t.perBlock));
  return 2 * 1.024 + blocks * t.blockSeconds + 1 / t.baud + (cfg.mode === 'contestia' ? 0 : 0.064);
}

// ---------------------------------------------------------------- what can be sent
// Olivia carries any byte: text goes as UTF-8 and a new line as LF alone, as fldigi sends them.
// Contestia carries 6 bits: ! through Z (figures, capitals and most punctuation), space, CR (its
// new line) and backspace. Lower case goes as capitals; anything else is dropped and listed.
export function sendable(text, mode = 'olivia') {
  const t = String(text).replace(/\r\n?/g, '\n');
  if (mode !== 'contestia') return { text: t, dropped: [] };
  let out = '';
  const dropped = [];
  for (const ch of t.toUpperCase()) {
    if (ch === '\n') out += '\r';
    else if (ch === ' ' || ch === '\b' || (ch >= '!' && ch <= 'Z')) out += ch;
    else if (!dropped.includes(ch)) dropped.push(ch);
  }
  return { text: out, dropped };
}

// ---------------------------------------------------------------- receive
// Received bytes as text: UTF-8 (across pushes), a line ending CR, LF or CR LF as one new line
// (fldigi sends LF, Contestia can only send CR, other programs CR LF), tab and backspace (delete
// the last character) kept, other control characters dropped.
export class RxText {
  constructor() { this.decoder = new TextDecoder('utf-8'); this.cr = false; }
  add(bytes) {
    let s = this.decoder.decode(bytes, { stream: true });
    if (this.cr && s.startsWith('\n')) s = s.slice(1);
    if (s) this.cr = s.endsWith('\r');
    return s.replace(/\r\n?/g, '\n').replace(/[\x00-\x07\x0b-\x1f\x7f]/g, '');
  }
}

export class OliviaModem {
  // m: the module from createOlivia(). Only one at a time: fldigi's settings are global.
  constructor(m) {
    this.m = m;
    this.r = new m.Olivia();
    this.cfg = { mode: 'olivia', tones: 8, bandwidth: 250, reverse: false, squelch: true, squelchLevel: 5 };
    this.rx = new RxText();
    this.configure({});
  }

  // { mode: 'olivia' | 'contestia', tones, bandwidth (Hz), reverse, squelch, squelchLevel (0-100) }:
  // any of them. A new mode, tones or bandwidth starts a new receiver on the same frequency.
  configure(cfg) {
    this.cfg = { ...this.cfg, ...cfg };
    const { mode, ...rest } = this.cfg;
    this.r.configure({ ...rest, contestia: mode === 'contestia' });
  }

  // Where to listen, Hz: fldigi's frequency for the mode, about the middle of the tones. The
  // receiver finds a signal within timing(cfg).marginHz of it.
  setFrequency(hz) { this.r.setFrequency(hz); }

  // The receiver's state: its frequency, the signal metric 0-100 (the decoder's S/N; the squelch
  // compares it, as level / 5 + 3, with the S/N itself), and fldigi's status bar: s/n (dB) and the
  // signal's offset from the receiver (Hz), both updated as characters print.
  stats() {
    return { freq: this.r.frequency(), metric: this.r.metric(), snr: this.r.snr(), offset: this.r.offset() };
  }

  // 48 kHz audio in; out: the text decoded from it, and the receiver's state.
  push(samples) {
    const text = this.rx.add(this.r.push(samples));
    return { text, ...this.stats() };
  }

  // What the decoder still holds (it prints a block about four blocks after hearing it): call
  // before transmitting, as fldigi does.
  flush() { return this.rx.add(this.r.flush()); }

  // Forget what was heard (after our own transmission).
  reset() { this.r.reset(); this.rx = new RxText(); }

  // The text as Olivia or Contestia on hz (fldigi's frequency for the mode), with the mode,
  // tones, bandwidth and reverse configured: { pcm: Int16Array at 48 kHz, echo: [{t (s), ch}],
  // text: what was sent, dropped: characters Contestia cannot carry }. Each character of the
  // echo comes with the time the encoder took it in (it goes out over the next block or two).
  encode(text, hz) {
    const s = sendable(text, this.cfg.mode);
    const bytes = new TextEncoder().encode(s.text);
    const { pcm: f, echo } = this.r.encode(bytes, hz);
    const pcm = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, f[i])) * PCM_SCALE);
    // The echo is the bytes sent (Contestia's also lists the null the transmitter starts with):
    // back to characters, each at its last byte.
    const dec = new TextDecoder('utf-8');
    const out = [];
    for (const e of echo) {
      if (e.ch === 0) continue;
      const ch = dec.decode(Uint8Array.of(e.ch), { stream: true });
      if (ch) out.push({ t: e.sample / 48000, ch: ch === '\r' ? '\n' : ch });
    }
    return { pcm, echo: out, text: s.text.replace(/\r/g, '\n'), dropped: s.dropped };
  }

  // A transmission sent a piece at a time, so what is typed during an over goes in the same over
  // (the keyboard panel's TxFeeder). txStart(hz): a new one, with the mode, tones, bandwidth and
  // reverse configured now; fldigi's start tones go out with the first piece. txAdd(text,
  // { minSamples, finish }): the text (as prepare() gives it), then fldigi's idle (null
  // characters, which print nothing) up to minSamples at 48 kHz if the text came to less; with
  // finish, the rest, the stop tones and the end. Returns { pcm: Int16Array, starts }: for each
  // character of text, the sample (counted from this piece, maybe past its end) where the block
  // carrying it starts going out. A character is taken in, and its block starts, up to a block
  // after it is typed: Olivia sends a few characters at a time.
  txStart(hz) { this.r.txStart(hz); }
  txAdd(text, { minSamples = 0, finish = false } = {}) {
    const enc = new TextEncoder();
    const bytes = [];
    const first = [];
    for (let i = 0; i < text.length; i++) {
      const code = text.codePointAt(i);
      const ch = String.fromCodePoint(code);
      first.push(bytes.length);
      if (ch.length === 2) { first.push(-1); i++; }
      if (this.cfg.mode === 'contestia' && ch === '\n') bytes.push(13);   // Contestia's new line
      else bytes.push(...enc.encode(ch));
    }
    const { pcm: f, starts } = this.r.txAdd(Uint8Array.from(bytes), minSamples, finish);
    const pcm = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, f[i])) * PCM_SCALE);
    return { pcm, starts: first.map((b) => (b < 0 ? -1 : starts[b])) };
  }
  txEnd() { this.r.txEnd(); }

  delete() { this.r.delete(); }
}

// The text as it will go out, as the TX box's echo shows it: Contestia's capitals (a new line
// stays a new line here: txAdd() sends it as CR).
export const prepare = (text, mode = 'olivia') => sendable(text, mode).text.replace(/\r/g, '\n');

// ---------------------------------------------------------------- the macros and the log
// A new line before and after, as on RTTY, so the text starts on a clean line.
export function cqText(me) {
  const m = me || 'MYCALL';
  return `\nCQ CQ CQ de ${m} ${m} ${m}\nCQ CQ CQ de ${m} ${m} ${m} pse k\n`;
}
export const callDeText = (call, me) => `${call || 'CALL'} de ${me || 'MYCALL'} `;

// ADIF 3.1 has OLIVIA as a mode with the submodes OLIVIA 4/125, 4/250, 8/250, 8/500, 16/500,
// 16/1000 and 32/1000, and CONTESTI as a mode of its own.
const ADIF_OLIVIA = ['4/125', '4/250', '8/250', '8/500', '16/500', '16/1000', '32/1000'];
export function adifMode({ mode = 'olivia', tones = 8, bandwidth = 250 } = {}) {
  if (mode === 'contestia') return { mode: 'CONTESTI', submode: '' };
  const sub = `${tones}/${bandwidth}`;
  return { mode: 'OLIVIA', submode: ADIF_OLIVIA.includes(sub) ? `OLIVIA ${sub}` : '' };
}

// A QSO's station-log entry (../../log.js): ADIF MODE OLIVIA with its SUBMODE (OLIVIA 8/250), or
// CONTESTI; the setting also in the entry's mode text. freqHz: the dial plus the audio frequency
// (USB), as fldigi logs it, or null when the dial isn't known.
export function qsoEntry({ call, rstSent = '599', rstRcvd = '599', timeOn, now = Date.now(), dialHz = 0, audioHz = 0, cfg = {}, opName = '' }) {
  const callsign = String(call || '').trim().toUpperCase();
  const a = adifMode(cfg);
  return {
    dir: 'qso', kind: 'olivia', adifMode: a.mode, ...(a.submode ? { adifSubmode: a.submode } : {}),
    callsign, rstSent: String(rstSent).trim(), rstRcvd: String(rstRcvd).trim(),
    time: now, timeOn: timeOn && timeOn <= now ? timeOn : now,
    name: [opName, modeName(cfg), `sent ${rstSent}`, `received ${rstRcvd}`].filter(Boolean).join(', '),
    ...(opName ? { opName } : {}),
    mode: modeName(cfg),
    freqHz: dialHz ? Math.round(dialHz + audioHz) : null,
  };
}

// The drop-down's settings: 'olivia-8-250' and so on.
export const submodeId = ({ mode, tones, bandwidth }) => `${mode}-${tones}-${bandwidth}`;
export function parseSubmode(id) {
  const m = /^(olivia|contestia)-(\d+)-(\d+)$/.exec(String(id));
  return m ? { mode: m[1], tones: Number(m[2]), bandwidth: Number(m[3]) } : { mode: 'olivia', tones: 8, bandwidth: 250 };
}
