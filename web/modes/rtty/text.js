// RTTY text, with no page or modem: what Baudot can carry, the macros, and a QSO's log entry.
// Tested in test/rtty.test.mjs. (Callsigns in received text are ../keyboard/text.js's.)
import { qsoProblem as problem } from '../keyboard/text.js';

// Baudot (ITA2 letters, US figures, as fldigi sends by default) has capitals, digits, space, new
// line and these. Anything else is left out when sending.
const FIGURES = "-'!:(\")#?&./;$,";
export function baudotChar(c) {
  return /^[A-Z0-9 \n]$/.test(c) || FIGURES.includes(c);
}

// The text as it will go out: capitals, CR LF as a new line, the rest dropped. Also says what was dropped.
export function sendableText(text) {
  const up = String(text).toUpperCase().replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
  let out = '';
  const dropped = new Set();
  for (const c of up) {
    if (baudotChar(c)) out += c;
    else dropped.add(c);
  }
  return { text: out, dropped: [...dropped] };
}

// How long the text takes to send, in seconds, as fldigi sends it: 2 LTRS first, LTRS or FIGS
// when the case changes, LTRS before each space with unshift on space, CR LF for a new line and
// at the end, then 6 bits of tail. Each character is 7.5 bits (start, 5 data, 1.5 stop).
export function airtime(text, { baud = 45.45, usos = true } = {}) {
  let chars = 2, figs = false;
  for (const c of sendableText(text).text) {
    if (c === '\n') { chars += 2; continue; }
    if (c === ' ') { chars += usos ? 2 : 1; if (usos) figs = false; continue; }
    const isFig = !/[A-Z]/.test(c);
    if (isFig !== figs) { chars++; figs = isFig; }
    chars++;
  }
  chars += 2;
  return (chars * 7.5 + 6) / baud;
}

// What the receiver prints: CR dropped (LF makes the new line), the bell (figures S) dropped.
export function cleanRx(text) {
  return String(text).replace(/[\r\x07\0]/g, '');
}

// The macros. A new line before and after, as is usual on RTTY so the text starts on a clean line.
export function cqText(myCall) {
  const me = myCall || 'MYCALL';
  return `\nCQ CQ CQ DE ${me} ${me} ${me}\nCQ CQ CQ DE ${me} ${me} ${me} K\n`;
}
export function callDeText(call, myCall) {
  return `${call || 'CALL'} DE ${myCall || 'MYCALL'} `;
}

// Keeps the receive text to its last max characters, cutting at a line start where it can.
export function trimText(text, max = 20000) {
  if (text.length <= max) return text;
  const cut = text.length - max;
  const nl = text.indexOf('\n', cut);
  return text.slice(nl >= 0 && nl - cut < 200 ? nl + 1 : cut);
}

// A QSO's station-log entry (../../log.js; ADIF MODE RTTY). freqHz: the signal's frequency, the dial
// plus the audio centre on USB as fldigi logs it, or null when the dial isn't known.
export function qsoEntry({ call, rstSent = '599', rstRcvd = '599', timeOn, now = Date.now(), dialHz = 0, audioHz = 0, baud = 45.45, shift = 170, opName = '' }) {
  const callsign = String(call || '').trim().toUpperCase();
  return {
    dir: 'qso', kind: 'rtty', adifMode: 'RTTY',
    callsign, rstSent: String(rstSent).trim(), rstRcvd: String(rstRcvd).trim(),
    time: now, timeOn: timeOn && timeOn <= now ? timeOn : now,
    name: [opName, `sent ${rstSent}`, `received ${rstRcvd}`].filter(Boolean).join(', '),
    ...(opName ? { opName } : {}),
    mode: `${baud} Bd, ${shift} Hz`,
    freqHz: dialHz ? Math.round(dialHz + audioHz) : null,
  };
}

// What is wrong with a QSO before logging it, or ''. A report is three digits.
export const qsoProblem = (q) => problem(q, { rstOk: (r) => /^[1-5][1-9][1-9]$/.test(r), rstHint: 'A report is three digits, like 599.' });
