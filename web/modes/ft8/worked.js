// Stations worked before, from the station log, for colouring band activity as WSJT-X does: a CQ
// from a station never worked stands out, one already worked on this band is muted. Pure: the
// index is a Map built from log entries, so each decode costs one Map lookup.
//
// What counts as worked: an FT8, FT4, JT65 or JT9 QSO in the log (dir 'qso'). They count together, since
// they are the same kind of contact (WSJT-X can do either; per mode would hide a station worked on
// FT4 as "new" on FT8, which is rarely what you want). HamDRM pictures and files don't count: a
// picture received is not a two-way contact, and the call in it is often just the sender's text.
import { bareCall } from './qso.js';

export const WORKED_KINDS = ['ft8', 'ft4', 'jt65', 'jt9'];

// The station behind a call, so K1ABC/P, VE3/K1ABC and <K1ABC> are all K1ABC. Of the parts around
// a '/', the one that looks like a whole call (letters and digits, ending in a letter) wins, the
// longest if there are several; a portable prefix (VE3, KH6) or suffix (P, MM, 7) is dropped.
// '' for anything that isn't a call (an unresolved hash "<...>", free text).
const WHOLE = /^[A-Z0-9]{1,3}[0-9][A-Z]{1,4}$/;
export function baseCall(c) {
  const parts = bareCall(c).split('/').filter(Boolean);
  const pick = (list) => list.reduce((a, b) => (b.length > a.length ? b : a), '');
  const call = pick(parts.filter((p) => WHOLE.test(p))) || pick(parts);
  return /[A-Z]/.test(call) && /[0-9]/.test(call) ? call : '';
}

// Does this log entry make its station "worked"?
export const isWorkedEntry = (e, kinds = WORKED_KINDS) => e?.dir === 'qso' && kinds.includes(e.kind) && !!baseCall(e.callsign);

// The index: base call -> Set of bands it was worked on ('' for a QSO with no dial logged).
// bandOf turns a dial frequency into a band name (ops.js); passed in to keep this file pure.
export function addWorked(index, e, bandOf, kinds = WORKED_KINDS) {
  if (!isWorkedEntry(e, kinds)) return index;
  const call = baseCall(e.callsign);
  if (!index.has(call)) index.set(call, new Set());
  index.get(call).add(e.freqHz ? bandOf(e.freqHz) : '');
  return index;
}
export function workedIndex(entries, bandOf, kinds = WORKED_KINDS) {
  const index = new Map();
  for (const e of entries || []) addWorked(index, e, bandOf, kinds);
  return index;
}

// A station heard now, on band ('' if the dial isn't known):
//   'new'    never worked (in FT8 or FT4)
//   'worked' worked on this band, or worked at all when the band isn't known
//   'other'  worked, but no QSO logged on this band (another band, or one with no dial logged)
//   ''       not a call
export function workedStatus(index, call, band = '') {
  const c = baseCall(call);
  if (!c) return '';
  const bands = index.get(c);
  if (!bands) return 'new';
  return !band || bands.has(band) ? 'worked' : 'other';
}

// The row's tooltip for each status.
export function workedTitle(status, band = '') {
  // Whole sentences, with a band or without.
  if (status === 'new') return 'New: never worked in FT8 or FT4 (from your station log)';
  if (status === 'worked') return band ? `Worked before on ${band} in FT8 or FT4 (from your station log)` : 'Worked before in FT8 or FT4 (from your station log)';
  if (status === 'other') return band ? `Worked before in FT8 or FT4, but no QSO logged on ${band}: new on this band` : 'Worked before in FT8 or FT4, but no QSO logged: new on this band';
  return '';
}
