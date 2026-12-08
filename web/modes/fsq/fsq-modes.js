// FSQ's and IFKP's submodes, their timing and airtime, the macros and the log entry: no modem
// and no page, so the panel and the Node test use them alike.
import { crc8 } from './fsqcall.js';

// fldigi's speeds: FSQ at 12000 Hz with 2048- to 6144-sample symbols (fsq.cxx's adjust_for_speed;
// "4.5 baud" is fldigi's name, 3.9 symbols a second), IFKP at 16000 Hz with 4096-sample symbols
// times 2, 1 or 0.5 (ifkp.cxx's send_tone). Tones are three FFT bins apart: 8.79 Hz in FSQ,
// 11.72 Hz in IFKP; 33 of them.
const S = (id, name, family, sr, symlen, extra) => ({ id, name, family, sr, symlen, ...extra });
export const SUBMODES = [
  S('fsq-2', 'FSQ 2', 'fsq', 12000, 6144, { fsqBaud: 2 }),
  S('fsq-3', 'FSQ 3', 'fsq', 12000, 4096, { fsqBaud: 3 }),
  S('fsq-4.5', 'FSQ 4.5', 'fsq', 12000, 3072, { fsqBaud: 4.5 }),
  S('fsq-6', 'FSQ 6', 'fsq', 12000, 2048, { fsqBaud: 6 }),
  S('ifkp-0.5', 'IFKP 0.5', 'ifkp', 16000, 8192, { ifkpBaud: 0 }),
  S('ifkp-1.0', 'IFKP 1.0', 'ifkp', 16000, 4096, { ifkpBaud: 1 }),
  S('ifkp-2.0', 'IFKP 2.0', 'ifkp', 16000, 2048, { ifkpBaud: 2 }),
];
const BY_ID = new Map(SUBMODES.map((s) => [s.id, s]));
export const DEFAULT_SUBMODE = 'fsq-4.5';   // fldigi's default FSQ speed
export const modeOf = (id) => BY_ID.get(id) || BY_ID.get(DEFAULT_SUBMODE);
export const isSubmode = (id) => BY_ID.has(id);
export const modeName = (id) => modeOf(id).name;
export const isIfkp = (id) => modeOf(id).family === 'ifkp';

// Symbols a second, tone spacing, bandwidth (fldigi's: 33 tones, 290 Hz in FSQ, 387 Hz in IFKP;
// the signal fills frequency - bandwidth / 2 to + bandwidth / 2), and how far off frequency the
// receiver still copies (Hz either way: its FFT window is 422 Hz wide in FSQ, 590 Hz in IFKP).
export function timing(id) {
  const s = modeOf(id);
  const spacing = 3 * s.sr / 4096;
  const bandwidth = Math.floor(33 * spacing);   // fldigi's, in whole Hz
  return { baud: s.sr / s.symlen, spacing, bandwidth, sampleRate: s.sr, symlen: s.symlen, marginHz: s.family === 'fsq' ? 60 : 100 };
}

// ---------------------------------------------------------------- airtime, exact to fldigi's transmitter
// Symbols each byte takes (fsq_varicode.cxx and ifkp_varicode.cxx: a second symbol when the
// code's second number is over 28).
const FSQ_SYMBOLS = '1111111121111111111111111111111112222222222222122222222222222222222222222222222222222222222222222111111111111111111111111112222211111111111111111111111111111111111211111111111122111111111111111111111111111111111111121111111111111111111111111111111211111111';
const IFKP_SYMBOLS = '1111111121211111111111111111111112222222222222122222222222222222222222222222222222222222222222222111111111111111111111111112222211111111111111111111111111111111111211111111111122111111111111111111111111111111111111121111111111111111111111111111111221111111';
const symbols = (table, text) => [...text].reduce((n, ch) => n + +table[ch.charCodeAt(0) & 0xff], 0);

// Seconds on the air for this text as one over: FSQ adds fldigi's header (" ", " \n", our call,
// ':' and the two CRC digits) and end ("  \b  ", then 64 samples of silence); IFKP sends two idle
// symbols first and one after.
export function airtime(text, { submode = DEFAULT_SUBMODE, myCall = 'n0xyz' } = {}) {
  const s = modeOf(submode);
  let n, extra = 0;
  if (s.family === 'fsq') {
    n = symbols(FSQ_SYMBOLS, ` \n${myCall}:${crc8(myCall)}${text}  \b  `) + 1;
    extra = 64;
  } else {
    n = 3 + symbols(IFKP_SYMBOLS, text);
  }
  const samples = n * s.symlen + extra;
  return { seconds: samples / s.sr, samples48k: Math.round(samples * 48000 / s.sr) };
}

// ---------------------------------------------------------------- the macros and the log
// FSQ is lower case by custom (lower case letters take one symbol, capitals two).
export function cqText(me) {
  const m = (me || 'mycall').toLowerCase();
  return `cq cq cq de ${m} ${m} k\n`;
}
export const callDeText = (call, me) => `${(call || 'call').toLowerCase()} de ${(me || 'mycall').toLowerCase()} `;

// ADIF 3.1.6: FSQ (FSQCALL) is MODE MFSK, SUBMODE FSQCALL. IFKP has no ADIF name (fldigi logs
// "IFKP", which ADIF does not know): it is logged as MODE MFSK with no submode, the family it
// belongs to (33-tone incremental MFSK), and IFKP in the entry's own mode text.
export function adifMode(id) {
  return isIfkp(id) ? { mode: 'MFSK', submode: '' } : { mode: 'MFSK', submode: 'FSQCALL' };
}

// A QSO's station-log entry (../../log.js). freqHz: the dial plus the audio frequency (USB), as
// fldigi logs it, or null when the dial isn't known.
export function qsoEntry({ call, rstSent = '599', rstRcvd = '599', timeOn, now = Date.now(), dialHz = 0, audioHz = 0, submode = DEFAULT_SUBMODE, opName = '' }) {
  const callsign = String(call || '').trim().toUpperCase();
  const a = adifMode(submode);
  const name = modeName(submode);
  return {
    dir: 'qso', kind: 'fsq', adifMode: a.mode, ...(a.submode ? { adifSubmode: a.submode } : {}),
    callsign, rstSent: String(rstSent).trim(), rstRcvd: String(rstRcvd).trim(),
    time: now, timeOn: timeOn && timeOn <= now ? timeOn : now,
    name: [opName, name, `sent ${rstSent}`, `received ${rstRcvd}`].filter(Boolean).join(', '),
    ...(opName ? { opName } : {}),
    mode: name,
    freqHz: dialHz ? Math.round(dialHz + audioHz) : null,
  };
}
