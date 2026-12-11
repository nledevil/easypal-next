// The Hell modem as the worker uses it, and the Node test too: fldigi's feld.cxx compiled to
// WebAssembly (../../wasm/hell.mjs, built by modem/modes/hell/build.sh), fed and read at 48 kHz
// (fldigi runs it at 8000 Hz; the modem resamples inside), and the mode's pure helpers.
//
// Hellschreiber sends text as pictures: each character is a few columns of 14 pixels, scanned
// from the bottom up, a pixel on as tone (AM modes: Feld Hell, Slow Hell, X5, X9) or as the lower
// of two tones (FSK modes: FSK Hell-245, FSK Hell-105, Hell 80). The receiver does not decode it:
// it paints the columns it hears side by side, and the eye reads them, through noise that would
// stop a decoder. A column is painted twice, one above the other (the one before below this one),
// so that text a little slanted by a timing difference still shows whole in one of the copies.
import { holdWhileSending } from '../keyboard/stream.js';

export const PCM_SCALE = 29000;   // peak of the transmitted audio, as FT8's

// fldigi's seven Hell modes (feld.cxx's restart()): columns a second (14 pixels each), the
// signal's bandwidth (AM: the pixel rate; FSK: the shift), and the receive filter fldigi starts
// with (5 x round(1.2 x bandwidth / 5) for AM, 4 x for FSK; X9's 2645 is over fldigi's slider,
// which ends at 2400). adif: ADIF's submode of MODE HELL (Feld Hell, the original, has none).
const S = (id, name, family, colRate, bandwidth, filter, adif) => ({ id, name, family, colRate, pixelRate: 14 * colRate, bandwidth, filter, adif });
export const SUBMODES = [
  S('feld', 'Feld Hell', 'am', 17.5, 245, 295, ''),
  S('slow', 'Slow Hell', 'am', 2.1875, 30.625, 35, 'SLOWHELL'),
  S('x5', 'Hell X5', 'am', 87.5, 1225, 1470, 'HELLX5'),
  S('x9', 'Hell X9', 'am', 157.5, 2205, 2400, 'HELLX9'),
  S('fsk245', 'FSK Hell-245', 'fsk', 17.5, 122.5, 490, 'FSKH245'),
  S('fsk105', 'FSK Hell-105', 'fsk', 17.5, 55, 220, 'FSKH105'),
  S('hell80', 'Hell 80', 'fsk', 35, 300, 1200, 'HELL80'),
];
const BY_ID = new Map(SUBMODES.map((s) => [s.id, s]));
export const DEFAULT_SUBMODE = 'feld';
export const submodeOf = (id) => BY_ID.get(id) || BY_ID.get(DEFAULT_SUBMODE);
export const isSubmode = (id) => BY_ID.has(id);
export const modeName = (id) => submodeOf(id).name;
export const isFsk = (id) => submodeOf(id).family === 'fsk';

// fldigi's receive filter slider: 10 to 2400 Hz in steps of 5.
export const FILTER_MIN = 10, FILTER_MAX = 2400;
export function filterFor(id, saved = {}) {
  const v = Number(saved?.[submodeOf(id).id]);
  return Number.isFinite(v) && v >= FILTER_MIN ? Math.min(FILTER_MAX, Math.round(v / 5) * 5) : submodeOf(id).filter;
}

// The frequency kept so the receive filter (the waterfall mark) stays within 200-3000 Hz.
export function clampFreq(hz, filter) {
  const half = Math.min(filter, 2600) / 2;
  return Math.round(Math.min(3000 - half, Math.max(200 + half, Number(hz) || 1500)));
}

// fldigi's transmit fonts (feldfonts.cxx's szFeldFonts, in its order: feldfontnbr is the index).
export const FONTS = ['7x7', '7x7n', 'Dx', 'fat', 'hell', 'little', 'lo8', 'low', 'modern', 'modern8', 'narr', 'real', 'style', 'vert', 'wide'];
export const DEFAULT_FONT = 4;
export const PULSES = ['Slow (4 ms)', 'Medium (2 ms)', 'Fast (1 ms)', 'Hard keying'];

// ---------------------------------------------------------------- what can be sent
// fldigi's fonts have the printable ASCII characters, space to ~; a new line goes as a space
// (feld.cxx), a tab is sent as one here. Anything else is left out and listed.
export function sendable(text) {
  const t = String(text).replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
  let out = '';
  const dropped = [];
  for (const ch of t) {
    if (ch === '\n' || (ch >= ' ' && ch <= '~')) out += ch;
    else if (!dropped.includes(ch)) dropped.push(ch);
  }
  return { text: out, dropped };
}
export const prepare = (text) => sendable(text).text;

// ---------------------------------------------------------------- columns, as fldigi sends them
// A character's columns as feld.cxx's tx_char sends them: a blank column, the glyph's columns
// (each txWidth times), a blank column; a space is five blank columns. glyphs: the font, from the
// modem (glyphs[c - 32]: the character's columns, 14 bits each, bit 0 the bottom row).
export function charColumns(ch, glyphs, txWidth = 1) {
  if (ch === ' ' || ch === '\n') return [0, 0, 0, 0, 0];
  const g = glyphs?.[ch.charCodeAt(0) - 32] || [];
  const cols = [0];
  for (const c of g) for (let i = 0; i < txWidth; i++) cols.push(c);
  cols.push(0);
  return cols;
}

// Seconds on the air: fldigi's over is three dots, the text, three dots and a space. Without the
// font, a character is taken as 7 columns.
export function airtime(text, { submode = DEFAULT_SUBMODE, glyphs = null, txWidth = 1 } = {}) {
  const s = submodeOf(submode);
  const cols = (ch) => (glyphs ? charColumns(ch, glyphs, txWidth).length : ch === ' ' || ch === '\n' ? 5 : 2 + 5 * txWidth);
  let n = 0;
  for (const ch of `...${sendable(text).text}... `) n += cols(ch);
  return n * 14 / s.pixelRate;
}

// ---------------------------------------------------------------- the modem
export class HellModem {
  // m: the module from createHell(). Only one at a time: fldigi's settings are global.
  constructor(m) {
    this.m = m;
    this.r = new m.Hell();
    this.cfg = { submode: DEFAULT_SUBMODE, reverse: false, squelch: false, squelchLevel: 20, filterHz: 0, rxHeight: 20,
      rxWidth: 2, blackboard: false, agc: 2, font: DEFAULT_FONT, txWidth: 1, pulse: 1, idleDots: false };
    this.configure({});
    holdWhileSending(this);   // a transmission keeps the settings it started with
  }

  // { submode ('feld', 'slow', 'x5', 'x9', 'fsk245', 'fsk105', 'hell80'), reverse, squelch,
  // squelchLevel (0-100), filterHz (0: the mode's default), rxHeight (14-42), rxWidth (1-4),
  // blackboard, agc (1-3), font (0-14), txWidth (1-3), pulse (0-3), idleDots }: any of them. A new
  // submode or receive height starts a new receiver on the same frequency.
  configure(cfg) {
    this.cfg = { ...this.cfg, ...cfg };
    if (!isSubmode(this.cfg.submode)) this.cfg.submode = DEFAULT_SUBMODE;
    const { submode, ...rest } = this.cfg;
    this.r.configure({ ...rest, mode: submode });
  }

  // Where to listen, Hz: fldigi's frequency for Hell, the carrier or the middle of the FSK tones.
  setFrequency(hz) { this.r.setFrequency(hz); }

  // The mode's numbers from fldigi's modem: pixels a second sent, the signal's bandwidth, the
  // filter it starts with, and the height of a painted column (2 x rxHeight).
  info() {
    return { pixelRate: this.r.pixelRate(), bandwidth: this.r.bandwidth(), defaultFilter: this.r.defaultFilter(), height: this.r.columnHeight() };
  }

  // The font's glyphs, space to ~: each an array of columns (14 bits, bit 0 the bottom row).
  glyphs(font = this.cfg.font) {
    const out = [];
    for (let c = 32; c < 127; c++) out.push([...this.r.glyph(font, c)]);
    return out;
  }

  // 48 kHz audio in; out: the columns painted (cols: Uint8Array, height values each, grey levels
  // 0 black to 255 white, the bottom pixel first), fldigi's metric (0-100, what the squelch
  // compares), the level in the filter (the AGC, not clamped) and the receiver's frequency.
  push(samples) {
    const cols = this.r.push(samples);
    return { cols, height: this.r.columnHeight(), metric: this.r.metric(), level: this.r.level(), freq: this.r.frequency() };
  }

  // Forget what was heard (after our own transmission).
  reset() { this.r.reset(); }

  // The text as an over on hz, as fldigi sends it: { pcm: Int16Array at 48 kHz, starts: for each
  // character the sample its first column starts at, text: what was sent }.
  encode(text, hz) {
    const t = prepare(text);
    const { pcm, starts } = this.r.encode(bytesOf(t), hz);
    return { pcm: toPcm(pcm), starts: [...starts], text: t };
  }

  // A transmission sent a piece at a time (the keyboard panel's TxFeeder). txStart(hz): a new
  // one, with the settings configured now; fldigi's three dots go out with the first piece.
  // txAdd(text, { minSamples, finish }): the text (as prepare() gives it), then fldigi's idle
  // (blank columns, or dots) up to minSamples at 48 kHz if the text came to less; with finish,
  // the end of the over. Returns { pcm: Int16Array, starts }.
  txStart(hz) { this.r.txStart(hz); }
  txAdd(text, { minSamples = 0, finish = false } = {}) {
    const { pcm, starts } = this.r.txAdd(bytesOf(text), minSamples, finish);
    return { pcm: toPcm(pcm), starts: [...starts] };
  }
  txEnd() { this.r.txEnd(); }

  delete() { this.r.delete(); }
}

const bytesOf = (text) => Uint8Array.from([...text].map((ch) => ch.charCodeAt(0) & 0x7f));

function toPcm(f) {
  const pcm = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, f[i])) * PCM_SCALE);
  return pcm;
}

// ---------------------------------------------------------------- a Hell signal on the channel
// fldigi's metric is a level (1000 x the average amplitude in the receive filter), not a signal
// to noise, so it can't say on its own whether a Hell signal is there. This compares the level
// with the noise floor, the 20th percentile of the last 30 s of readings: a signal is there when
// the level has been over twice the floor (6 dB) for a second. Readings for 2.5 s after the
// receiver restarts (a new mode, after our transmission) are left out while its average fills.
export class BusyDetector {
  constructor({ windowMs = 30000, holdMs = 1000, settleMs = 2500, ratio = 2 } = {}) {
    Object.assign(this, { windowMs, holdMs, settleMs, ratio });
    this.reset(0);
  }

  reset(now) { this.readings = []; this.since = now; this.above = null; this.last = -Infinity; }

  // A reading of the level at time now (ms); returns whether a signal is there now.
  add(level, now) {
    if (now - this.since < this.settleMs) return false;
    this.readings.push({ t: now, level });
    while (this.readings.length && now - this.readings[0].t > this.windowMs) this.readings.shift();
    const sorted = this.readings.map((r) => r.level).sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.2)];
    const over = this.readings.length >= 10 && level > this.ratio * floor && level > 0;
    if (!over) this.above = null;
    else if (this.above === null) this.above = now;
    if (over && now - this.above >= this.holdMs) this.last = now;
    return over && now - this.above >= this.holdMs;
  }

  // A signal there within the last ms milliseconds ("wait while busy").
  heard(now, ms = 3000) { return now - this.last < ms; }
}

// ---------------------------------------------------------------- the macros and the log
// Hell has no new lines (fldigi sends one as a space), so the macros are one line each.
export function cqText(me) {
  const m = me || 'MYCALL';
  return `CQ CQ CQ de ${m} ${m} ${m} pse k `;
}
export const callDeText = (call, me) => `${call || 'CALL'} de ${me || 'MYCALL'} `;

// ADIF: MODE HELL, with fldigi's export names as SUBMODE for the six that have one: SLOWHELL,
// HELLX5, HELLX9, FSKH245, FSKH105 and HELL80 (ADIF's HELL submodes are FMHELL, FSKH105, FSKH245,
// FSKHELL, HELL80, HELLX5, HELLX9, HFSK, PSKHELL and SLOWHELL). Feld Hell is plain MODE HELL.
export function adifMode(id) {
  const s = submodeOf(id);
  return { mode: 'HELL', submode: s.adif };
}

// A QSO's station-log entry (../../log.js): ADIF MODE HELL with its SUBMODE, the mode's name also
// in the entry's mode text. freqHz: the dial plus the audio frequency (USB), as fldigi logs it, or
// null when the dial isn't known.
export function qsoEntry({ call, rstSent = '599', rstRcvd = '599', timeOn, now = Date.now(), dialHz = 0, audioHz = 0, submode = DEFAULT_SUBMODE, opName = '' }) {
  const callsign = String(call || '').trim().toUpperCase();
  const a = adifMode(submode);
  const name = modeName(submode);
  return {
    dir: 'qso', kind: 'hell', adifMode: a.mode, ...(a.submode ? { adifSubmode: a.submode } : {}),
    callsign, rstSent: String(rstSent).trim(), rstRcvd: String(rstRcvd).trim(),
    time: now, timeOn: timeOn && timeOn <= now ? timeOn : now,
    name: [opName, name, `sent ${rstSent}`, `received ${rstRcvd}`].filter(Boolean).join(', '),
    ...(opName ? { opName } : {}),
    mode: name,
    freqHz: dialHz ? Math.round(dialHz + audioHz) : null,
  };
}
