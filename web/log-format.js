// The station log's records and export (ADIF, CSV), and the band of a frequency. No browser APIs,
// so the tests run in Node; log.js keeps the log and puts it on the page.

// Entries: { time (ms), dir: 'rx' | 'tx', kind, callsign, name, snr, freqHz, mode, seconds, note,
//            source: 'recording' for a file decoded from a recording rather than off the air }
//   kind: picture | file | hybrid | bsr | fix | receipt | tune | id | message (text: the message)
// ADIF has no HamDRM mode; QSSTV and most loggers file digital SSTV under SSTV.

const adifField = (tag, value) => {
  if (value == null || value === '') return '';
  const s = String(value);
  return `<${tag}:${new TextEncoder().encode(s).length}>${s} `;
};

export function bandOf(hz) {
  const mhz = hz / 1e6;
  const bands = [[1.8, 2, '160m'], [3.5, 4, '80m'], [5.06, 5.45, '60m'], [7, 7.3, '40m'], [10.1, 10.15, '30m'],
    [14, 14.35, '20m'], [18.068, 18.168, '17m'], [21, 21.45, '15m'], [24.89, 24.99, '12m'], [28, 29.7, '10m'],
    [50, 54, '6m'], [144, 148, '2m'], [420, 450, '70cm']];
  return bands.find(([lo, hi]) => mhz >= lo && mhz <= hi)?.[2] || '';
}

// Only entries that name another station make a log record: pictures and files received from it,
// BSRs it sent, and hybrid receipts (it fetched our picture). Not files decoded from a recording.
// A completed QSO (FT8, FT4: dir 'qso') is a log record too.
export function loggable(e, myCall = '') {
  return !!e.callsign && e.callsign.toUpperCase() !== myCall.toUpperCase() && e.source !== 'recording' &&
    (e.dir === 'qso' || ['picture', 'file', 'hybrid', 'bsr', 'receipt', 'message', 'form'].includes(e.kind));
}

export function toAdif(entries, { myCall = '', myGrid = '', program = 'EasyPal Next', version = '0.1' } = {}) {
  const head = `Station log exported by ${program}\n` + adifField('ADIF_VER', '3.1.4') + adifField('PROGRAMID', program) +
    adifField('PROGRAMVERSION', version) + '<EOH>\n';
  const recs = entries.filter((e) => loggable(e, myCall)).map((e) => {
    const d = new Date(e.time).toISOString();
    if (e.dir === 'qso') return adifQso(e, myCall, myGrid);
    const what = { picture: 'received picture', file: 'received file', hybrid: 'received hybrid picture', bsr: 'BSR for', receipt: 'received our picture', message: 'text message' }[e.kind];
    return adifField('CALL', e.callsign.toUpperCase()) +
      adifField('QSO_DATE', d.slice(0, 10).replace(/-/g, '')) + adifField('TIME_ON', d.slice(11, 19).replace(/:/g, '')) +
      adifField('MODE', 'SSTV') +
      (e.freqHz ? adifField('FREQ', (e.freqHz / 1e6).toFixed(6)) + adifField('BAND', bandOf(e.freqHz)) : '') +
      (e.snr != null && Number.isFinite(e.snr) ? adifField('RST_RCVD', `${Math.round(e.snr)}`) : '') +
      adifField('STATION_CALLSIGN', myCall.toUpperCase()) +
      adifField('COMMENT', (e.kind === 'message' ? `HamDRM ${what}` : `HamDRM ${what} ${e.name || ''}`.trim()) + (e.mode ? `, ${e.mode}` : '')) + '<EOR>\n';
  });
  return head + recs.join('');
}

// A QSO with reports both ways, as WSJT-X logs it: MODE FT8 (FT4: MODE MFSK, SUBMODE FT4),
// RST_SENT/RCVD in dB, the grids, the date and time on and off (e.time is the time off), and the
// name and comment from the Log QSO dialog.
function adifQso(e, myCall, myGrid) {
  const date = (t) => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
  const time = (t) => new Date(t).toISOString().slice(11, 19).replace(/:/g, '');
  const on = e.timeOn || e.time;
  return adifField('CALL', e.callsign.toUpperCase()) +
    (e.grid ? adifField('GRIDSQUARE', e.grid) : '') +
    adifField('MODE', e.adifMode || e.kind.toUpperCase()) + (e.adifSubmode ? adifField('SUBMODE', e.adifSubmode) : '') +
    (e.rstSent ? adifField('RST_SENT', e.rstSent) : '') + (e.rstRcvd ? adifField('RST_RCVD', e.rstRcvd) : '') +
    adifField('QSO_DATE', date(on)) + adifField('TIME_ON', time(on)) + adifField('QSO_DATE_OFF', date(e.time)) + adifField('TIME_OFF', time(e.time)) +
    (e.freqHz ? adifField('FREQ', (e.freqHz / 1e6).toFixed(6)) + adifField('BAND', bandOf(e.freqHz)) : '') +
    (e.opName ? adifField('NAME', e.opName) : '') + (e.note ? adifField('COMMENT', e.note) : '') +
    adifField('STATION_CALLSIGN', myCall.toUpperCase()) + (myGrid ? adifField('MY_GRIDSQUARE', myGrid) : '') + '<EOR>\n';
}

// CSV that a spreadsheet opens as text, never as formulas (CSV injection, issue #31). Filenames,
// callsigns and messages come off the air: a cell starting with = + - @ (or a tab or CR, or those
// after leading spaces) would be a live formula in Excel or LibreOffice (=HYPERLINK(...), =cmd|...),
// so it gets a ' in front, as OWASP advises: the cell is then text (some spreadsheets show the ').
// The number columns (snr, freqHz, seconds) are ours, measured here, and a negative SNR must stay a
// number: a cell there is left alone only if it is a plain number, anything else is made text too.
const FORMULA = /^[=+\-@\t\r]|^\s+[=+\-@]/;
const NUMBER = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;
export const NUMBER_COLUMNS = new Set(['snr', 'freqHz', 'seconds']);

export function csvCell(v, numeric = false) {
  let s = v == null ? '' : String(v);
  if (FORMULA.test(s) && !(numeric && NUMBER.test(s))) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(entries) {
  const cols = ['time', 'dir', 'kind', 'callsign', 'name', 'snr', 'freqHz', 'mode', 'seconds', 'note', 'text'];
  const cell = (e, c) => csvCell(c === 'time' ? new Date(e.time).toISOString() : e[c], NUMBER_COLUMNS.has(c));
  return cols.join(',') + '\n' + entries.map((e) => cols.map((c) => cell(e, c)).join(',')).join('\n') + '\n';
}
