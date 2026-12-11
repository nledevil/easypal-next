// The keyboard modes' text helpers, shared by PSK, RTTY and CW (and any keyboard mode after them):
// callsigns in received text, the piece of the TX box to send next, and the QSO checks. No page,
// so test/keyboard.test.mjs runs them in Node.

// ---------------------------------------------------------------- callsigns
// A word that looks like an amateur callsign: a prefix (one or two letters: K, VE; a digit and
// one or two letters: 9A, 3DA; a letter, a digit and maybe a letter: E7, A6), one digit, then one
// to four letters; with an optional portable part before or after a slash (VE3/K1ABC, K1ABC/P,
// K1ABC/MM). Reports, numbers and grid squares (599, 5NN, 73, FN42, FN42AB) and the usual words
// (CQ, DE, TU, QTH, <AR>) don't match. Upper or lower case.
const CALL = /^(?:[A-Z0-9]{1,4}\/)?(?:[A-Z]{1,2}|[0-9][A-Z]{1,2}|[A-Z][0-9][A-Z]?)[0-9][A-Z]{1,4}(?:\/[A-Z0-9]{1,4})?$/;
export const isCallsign = (word) => CALL.test(String(word).toUpperCase());

// The callsign in a word (a clicked one, say), without the punctuation around it, in capitals; or ''.
export function callIn(word) {
  const w = String(word).toUpperCase().replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, '');
  return isCallsign(w) ? w : '';
}

// Received text split into words (letters, digits and /) and what is between them, each word
// marked if it is a callsign: [{ text, call: 'K1ABC' | null }]. Punctuation is never part of the
// call ("K1ABC," gives K1ABC and ","). Joined back, the pieces are the text.
export function splitCalls(text) {
  return String(text).split(/([^A-Za-z0-9/]+)/).filter((s) => s !== '')
    .map((s) => ({ text: s, call: /^[A-Za-z0-9/]+$/.test(s) && isCallsign(s) ? s.toUpperCase() : null }));
}

// ---------------------------------------------------------------- sending
// The next piece of the TX box to send while transmitting: its first word and the space after it
// (or the white space it starts with). A word still being typed goes as it is, as fldigi sends
// each character as it is typed. Returns { piece, rest }.
export function takePiece(value) {
  const m = String(value).match(/^\s*\S+\s?|^\s+/);
  return m ? { piece: m[0], rest: value.slice(m[0].length) } : { piece: '', rest: value };
}

// Where a macro's text goes in the box: at the cursor, with a space before it if it would run on
// from a word. Returns { value, caret }.
export function insertAt(value, text, start = value.length, end = start) {
  const before = value.slice(0, start);
  const sep = before && !/\s$/.test(before) && !/^\s/.test(text) ? ' ' : '';
  const v = before + sep + text + value.slice(end);
  return { value: v, caret: start + sep.length + text.length };
}

// ---------------------------------------------------------------- the QSO
// What is wrong with a QSO before logging it, or '' if nothing. rstOk: the mode's rule for a report.
export function qsoProblem({ call, rstSent, rstRcvd }, { rstOk = (r) => /^[1-5][1-9][1-9]?$/.test(r), rstHint = 'A report is RST, like 599.' } = {}) {
  const c = String(call || '').trim().toUpperCase();
  if (!c) return 'Put their callsign in the Call box first (click it in the received text, or type it).';
  if (!/^[A-Z0-9/]+$/.test(c) || !/[0-9]/.test(c) || !/[A-Z]/.test(c)) return `"${c}" isn't a callsign: letters and digits, with / for a prefix or suffix.`;
  for (const r of [rstSent, rstRcvd]) if (!rstOk(String(r ?? '').trim().toUpperCase())) return rstHint;
  return '';
}

// ---------------------------------------------------------------- receive
// Received bytes as text, for the modes that print what fldigi's decoder gives (Olivia, Contestia,
// THOR, DominoEX, MT63): UTF-8 (across pushes), a line ending CR, LF or CR LF as one new line (CR
// LF even when split across pushes: a block may end with the CR and the next start with the LF),
// tab and backspace (delete the last character) kept, other control characters dropped (the nulls
// Olivia and MT63 idle with).
export class RxText {
  constructor() { this.decoder = new TextDecoder('utf-8'); this.cr = false; }
  add(bytes) {
    // Control characters out first, so an idle null between CR and LF doesn't part them.
    let s = this.decoder.decode(bytes, { stream: true }).replace(/[\x00-\x07\x0b\x0c\x0e-\x1f\x7f]/g, '');
    if (!s) return '';
    if (this.cr && s.startsWith('\n')) s = s.slice(1);   // the LF of a CR LF split across pushes
    this.cr = s.endsWith('\r');                         // ('' after that LF: nothing pending)
    return s.replace(/\r\n?/g, '\n');
  }
}
