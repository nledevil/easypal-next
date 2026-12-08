// The CW mode's text helpers: no page, so test/cw.test.mjs runs them in Node. (Callsigns in
// received text are ../keyboard/text.js's, shared by the keyboard modes.)
import { prosignChars } from '../../ops.js';

// The macros. {call}: the Call field; {mycall}: your callsign.
export const MACROS = {
  cq: 'CQ CQ CQ DE {mycall} {mycall} {mycall} K',
  de: '{call} DE {mycall} ',
};
export function expandMacro(text, { call = '', mycall = '' } = {}) {
  return text.replace(/\{call\}/g, call.toUpperCase()).replace(/\{mycall\}/g, mycall.toUpperCase());
}

// What the keyer is given for typed text: prosigns as fldigi's characters (<AR> -> >), line breaks
// as word spaces, upper case.
export const keyerText = (text) => prosignChars(String(text).replace(/\r?\n/g, ' ')).toUpperCase();

// Characters fldigi's keyer has no code for are skipped as it sends; this says which, for a hint.
export function unsendable(text, morse) {
  const bad = new Set();
  for (const ch of keyerText(text)) if (ch !== ' ' && !morse[ch]) bad.add(ch);
  return [...bad];
}

// The station log entry for a CW QSO (ADIF MODE CW, RST as typed).
export function cwLogEntry({ call, rstSent = '599', rstRcvd = '599', timeOn, timeOff = Date.now(), freqHz = null, opName = '' }) {
  const callsign = String(call).trim().toUpperCase();
  return {
    dir: 'qso', kind: 'cw', adifMode: 'CW', callsign, rstSent, rstRcvd,
    time: timeOff, timeOn: timeOn || timeOff,
    name: [opName, rstSent && `sent ${rstSent}`, rstRcvd && `received ${rstRcvd}`].filter(Boolean).join(', '),
    ...(opName ? { opName } : {}),
    freqHz: freqHz || null,
  };
}

// An RST report: 3 digits (599), or 2 for phone-style (59); a T for the tone may be cut to N (5NN).
export const validRst = (s) => /^[1-5][1-9N][1-9N]?$/i.test(String(s).trim());
