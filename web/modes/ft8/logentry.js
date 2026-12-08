// A QSO's log entry, and the Log QSO dialog's fields: built from a QSO, edited, checked, and turned
// into a station log entry (../../log.js). Pure functions, no page; tested in test/logentry.test.mjs.
//
// A draft holds the values: { kind: 'ft8' | 'ft4' | 'jt65' | 'jt9', submode (JT65: 'A', 'B', 'C'), callsign, grid, timeOn, timeOff (ms, UTC),
// freqHz (or null), rstSent, rstRcvd ('-12', '+03'), opName, comment }. The dialog shows it as
// text (draftFields) and reads it back (applyEdits), which also says what is wrong.
import { fmtReport, grid4, validGrid } from './qso.js';
import { bandOf } from '../../log-format.js';

// The QSO as it stands, with time off now.
export function draftFromQso(q, { kind = 'ft8', submode = 'A', freqHz = null, now = Date.now() } = {}) {
  return {
    kind,
    ...(kind === 'jt65' && ['B', 'C'].includes(submode) ? { submode } : {}),
    callsign: (q?.dx || '').toUpperCase(),
    grid: grid4(q?.dxGrid),
    timeOn: q?.timeOn || now,
    timeOff: now,
    freqHz: freqHz || null,
    rstSent: fmtReport(q?.rptSent ?? 0),
    rstRcvd: q?.rptRcvd === 'O' ? 'O' : fmtReport(q?.rptRcvd ?? 0),   // 'O': a JT65 shorthand QSO's OOO
    opName: '',
    comment: '',
  };
}

// 2026-12-07 18:00:15, in UTC.
export const utcText = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
export function parseUtc(text) {
  const m = String(text).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?Z?$/i);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((x) => Number(x || 0));
  if (s > 59) return null;
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(ms);   // 2026-02-30 or 25:00 comes back different
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || back.getUTCHours() !== h || back.getUTCMinutes() !== mi) return null;
  return ms;
}

// The dialog's text for each field.
export function draftFields(dr) {
  return {
    callsign: dr.callsign, grid: dr.grid, timeOn: utcText(dr.timeOn), timeOff: utcText(dr.timeOff),
    freq: dr.freqHz ? (dr.freqHz / 1e6).toFixed(6) : '', rstSent: dr.rstSent, rstRcvd: dr.rstRcvd,
    opName: dr.opName, comment: dr.comment,
  };
}

// A report as typed: -12, +3, 5 (taken as +05). Empty is allowed (left out of the ADIF).
function report(text) {
  const t = String(text ?? '').trim();
  if (t === '') return '';
  if (/^o$/i.test(t)) return 'O';
  return /^[+-]?\d{1,2}$/.test(t) ? fmtReport(Number(t)) : null;
}

// The dialog's text back into a draft. Returns { draft, errors }: errors maps a field to what is
// wrong with it, and is empty when the draft can be logged.
export function applyEdits(dr, f) {
  const errors = {};
  const callsign = String(f.callsign ?? '').trim().toUpperCase();
  if (!callsign) errors.callsign = 'Enter their callsign.';
  else if (!/^[A-Z0-9/]+$/.test(callsign) || !/[0-9]/.test(callsign)) errors.callsign = 'A callsign is letters and digits, with / for a prefix or suffix.';
  const grid = String(f.grid ?? '').trim().toUpperCase();
  if (grid && !validGrid(grid)) errors.grid = 'A grid square is like FN42 or FN42AB.';
  const timeOn = parseUtc(f.timeOn), timeOff = parseUtc(f.timeOff);
  if (timeOn == null) errors.timeOn = 'Write the time as 2026-12-07 18:00:15 (UTC).';
  if (timeOff == null) errors.timeOff = 'Write the time as 2026-12-07 18:01:45 (UTC).';
  else if (timeOn != null && timeOff < timeOn) errors.timeOff = 'Time off is before time on.';
  const freqText = String(f.freq ?? '').trim();
  const mhz = Number(freqText);
  let freqHz = null;
  if (freqText && (!Number.isFinite(mhz) || mhz <= 0 || mhz > 1e5)) errors.freq = 'The dial frequency in MHz, like 14.074.';
  else if (freqText) freqHz = Math.round(mhz * 1e6);
  const rstSent = report(f.rstSent), rstRcvd = report(f.rstRcvd);
  if (rstSent == null) errors.rstSent = 'A report in dB, like -12 or +03.';
  if (rstRcvd == null) errors.rstRcvd = 'A report in dB, like -12 or +03.';
  const draft = {
    ...dr, callsign, grid, timeOn: timeOn ?? dr.timeOn, timeOff: timeOff ?? dr.timeOff, freqHz,
    rstSent: rstSent ?? dr.rstSent, rstRcvd: rstRcvd ?? dr.rstRcvd,
    opName: String(f.opName ?? '').trim(), comment: String(f.comment ?? '').trim(),
  };
  return { draft, errors };
}

// What the dialog shows beside the frequency.
export const bandText = (freqHz) => (freqHz ? bandOf(freqHz) || 'not a ham band' : '');

// The station log entry. ADIF files FT8, JT65 and JT9 as modes of their own and FT4 as a submode of
// MFSK, as WSJT-X does, JT65B and JT65C as submodes of JT65 (ADIF 3.1; JT65A as plain JT65, as
// WSJT-X logs it); the entry's time is the time off (ops.js toAdif: TIME_OFF), timeOn the time on.
export function logEntry(dr) {
  const kind = ['ft4', 'jt65', 'jt9'].includes(dr.kind) ? dr.kind : 'ft8';
  return {
    dir: 'qso', kind, ...(kind === 'ft4' ? { adifMode: 'MFSK', adifSubmode: 'FT4' } : { adifMode: kind.toUpperCase() }),
    ...(kind === 'jt65' && dr.submode ? { adifSubmode: `JT65${dr.submode}` } : {}),
    callsign: dr.callsign, grid: dr.grid, rstSent: dr.rstSent, rstRcvd: dr.rstRcvd,
    time: dr.timeOff, timeOn: dr.timeOn,
    name: [dr.opName, dr.grid || 'no grid', dr.rstSent && `sent ${dr.rstSent}`, dr.rstRcvd && `received ${dr.rstRcvd}`].filter(Boolean).join(', '),
    ...(dr.opName ? { opName: dr.opName } : {}),
    ...(dr.comment ? { note: dr.comment } : {}),
    freqHz: dr.freqHz || null,
  };
}
