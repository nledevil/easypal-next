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

// ---------------------------------------------------------------- pictures
// fldigi's picture sizes in each mode, as its picture windows offer them, with the header letter
// for colour and for grey ('' where it has none). FSQ (fsq-pic.cxx): 160x120 and 320x240 in
// colour only, 640x480, 240x300 and 120x150 either way, no 59x74. IFKP (ifkp-pic.cxx): THOR's six,
// either way (640x480 grey is F, fldigi's "fax").
const FSQ_PICTURES = [[160, 120, 'S', ''], [320, 240, 'L', ''], [640, 480, 'V', 'F'], [240, 300, 'P', 'p'], [120, 150, 'M', 'm']];
const IFKP_PICTURES = [[59, 74, 'T', 't'], [120, 150, 'M', 'm'], [240, 300, 'P', 'p'], [160, 120, 'S', 's'], [320, 240, 'L', 'l'], [640, 480, 'V', 'F']];
const pictureTable = (id) => (isIfkp(id) ? IFKP_PICTURES : FSQ_PICTURES);
// [{ w, h, colour, grey }]: the sizes, and whether each is sent in colour and in grey.
export const pictureSizes = (id) => pictureTable(id).map(([w, h, c, g]) => ({ w, h, colour: !!c, grey: !!g }));
// The header letter for a size and colour, or '' if fldigi doesn't send it in the mode.
export function pictureLetter({ w, h, color }, id) {
  const e = pictureTable(id).find(([pw, ph]) => pw === w && ph === h);
  return e ? e[color ? 2 : 3] : '';
}
// IFKP's avatars: the other station's picture of itself, 59 x 74 in colour after "pic%A" (FSQ has none).
export const AVATAR = { w: 59, h: 74, color: true, avatar: true };
export const AVATAR_HEADER = '\npic%A';
// The text before a picture, as fldigi's Xmt buttons send it: FSQ, the over's text "to% L" (to:
// the call it is for, or allcall), which fldigi's parser answers with its picture window; IFKP,
// " pic%L" in the text.
export function pictureHeader(c, id, to = 'allcall') {
  if (c.avatar) return AVATAR_HEADER;
  const letter = pictureLetter(c, id);
  if (!letter) return '';
  return isIfkp(id) ? ` pic%${letter}` : `${to || 'allcall'}% ${letter}`;
}

// Seconds on the air for a picture over, exact to fldigi's transmitter. FSQ: the over with the
// header as its text, all at 3 baud whatever the speed (fsq.cxx sends pictures at 3), a byte of
// the lowest tone, the picture at 10 samples a byte (12000 Hz) and the flush. IFKP: two nulls, the
// header, a null, the sync tone (7 half symbols of 4096 samples), the picture at 8 samples a byte
// (16000 Hz), and two nulls; an avatar: no null after the header, and a sync of 3 half symbols.
export function pictureAirtime(c, id, { myCall = 'n0xyz', to = 'allcall' } = {}) {
  const s = modeOf(id);
  const bytes = c.w * c.h * (c.color || c.avatar ? 3 : 1);
  const header = pictureHeader(c, id, to);
  if (s.family === 'fsq') {
    const n = symbols(FSQ_SYMBOLS, ` \n${myCall}:${crc8(myCall)}${header}  \b  `) + 1;
    return (n * 4096 + 10 + bytes * 10 + 64) / s.sr;
  }
  const n = symbols(IFKP_SYMBOLS, header) + (c.avatar ? 4 : 5);
  return (n * s.symlen + (c.avatar ? 3 : 7) * 2048 + bytes * 8) / s.sr;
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
