// Free text in FT8 and FT4 (WSJT-X's Tx5 typed by hand, like "TNX 73 GL"). Pure functions, no page.
//
// A message that isn't a standard one (calls, grid, report, RRR, RR73, 73) goes out as free text:
// at most 13 characters from a 42-character set. ft8ts (vendor/ft8ts.js, packFreeText and
// packtext77 in third_party/ft8ts/src/util/pack_jt77.ts) cuts longer text to 13 characters and
// sends any character outside the set as a space, without complaint. This module says so while the
// text is typed; signal.js's onAir() is still the last word on what a message says on the air.
import { parse } from './qso.js';

export const FREE_TEXT_MAX = 13;
// ft8ts's FTALPH: the characters free text can carry (lower case goes out as upper case).
export const FREE_TEXT_CHARS = ' 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ+-./?';

// A message as it is sent: upper case, single spaces, no spaces at the ends.
export const normalize = (text) => String(text ?? '').toUpperCase().trim().replace(/\s+/g, ' ');

// A call as a standard message carries it: prefix, digit, 1-4 letters (K1ABC, 3DA0XYZ), maybe
// with a /P-style suffix or a VE3/-style prefix (one or the other, never both: PJ4/K1ABC/P is no
// call FT8 can carry), or a hashed call in <>. "TNX73" is not one. Whether a message with such a
// call really arrives as typed is for signal.js's onAir(): index.js won't send it if not.
const BASE = '[A-Z0-9]{1,3}[0-9][A-Z]{1,4}';
const CALL = new RegExp(`^(<[^<>\\s]+>|[A-Z0-9]+\\/${BASE}|${BASE}(\\/[A-Z0-9]+)?)$`);

// Standard messages (a CQ, or two calls and a grid, report, RRR, RR73 or 73) are packed by their
// parts and have no 13-character limit. Anything else is free text. (qso.parse() is lenient about
// calls, for reading what others send; here they must look like calls.)
export function isFreeText(text) {
  const t = normalize(text);
  if (t === '') return false;
  const m = parse(t);
  if (m.kind === 'cq') return !CALL.test(m.from);
  if (m.kind === 'std') return !CALL.test(m.to) || !CALL.test(m.from);
  return true;
}

// What happens to free text on the air: { free, text, length, max, tooLong, bad (the characters
// it can't carry, each once), sent (what goes out), ok }. A standard message: { free: false, ok: true }.
export function checkFreeText(text) {
  const t = normalize(text);
  if (!isFreeText(t)) return { free: false, text: t, length: t.length, max: FREE_TEXT_MAX, tooLong: false, bad: [], sent: t, ok: true };
  const bad = [...new Set([...t].filter((c) => !FREE_TEXT_CHARS.includes(c)))];
  const sent = [...t.slice(0, FREE_TEXT_MAX)].map((c) => (FREE_TEXT_CHARS.includes(c) ? c : ' ')).join('').trim();
  const tooLong = t.length > FREE_TEXT_MAX;
  return { free: true, text: t, length: t.length, max: FREE_TEXT_MAX, tooLong, bad, sent, ok: !tooLong && bad.length === 0 };
}

// A warning to show while the text is typed, or '' if it goes out as it is. name: 'FT8' or 'FT4'.
export const FREE_TEXT_HELP = 'Free text carries A–Z, 0–9, space and + - . / ?, 13 characters at most.';
export function freeTextWarning(text, name = 'FT8') {
  const c = checkFreeText(text);
  if (c.ok) return '';
  const why = [];
  if (c.tooLong) why.push(`${name} free text is at most ${FREE_TEXT_MAX} characters`);
  if (c.bad.length) why.push(`it can't carry ${c.bad.map((ch) => (ch === '"' ? `'"'` : `"${ch}"`)).join(' ')}`);
  const said = why.join(', and ');
  return `${said[0].toUpperCase()}${said.slice(1)}: it goes out as "${c.sent}".`;
}

// The live count beside the field: "9/13" for free text, "" for a standard message.
export const freeTextCount = (text) => {
  const c = checkFreeText(text);
  return c.free ? `${c.length}/${c.max}` : '';
};

// The Tx5 text to use: the one typed, or the standard "DX ME 73" if none was typed (or it is the
// standard one anyway). Returns '' when the standard message applies, else the typed text, normalized.
export function customTx5(typed, standard) {
  const t = normalize(typed);
  return t === '' || t === normalize(standard) ? '' : t;
}
