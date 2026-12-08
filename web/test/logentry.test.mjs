// FT8/FT4 log entries and the Log QSO dialog's checks:  node web/test/logentry.test.mjs
import { draftFromQso, draftFields, applyEdits, logEntry, utcText, parseUtc, bandText } from '../modes/ft8/logentry.js';
import { newQso } from '../modes/ft8/qso.js';
import { toAdif } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const ON = Date.UTC(2026, 11, 7, 18, 0, 15), OFF = Date.UTC(2026, 11, 7, 18, 1, 45);
const q = newQso({ dx: 'K1ABC', dxGrid: 'FN42ab', rptSent: -12, rptRcvd: 3, timeOn: ON, next: 4, logged: true, done: true });

console.log('A draft from a QSO');
{
  const dr = draftFromQso(q, { kind: 'ft8', freqHz: 14074000, now: OFF });
  check(dr.callsign === 'K1ABC' && dr.grid === 'FN42' && dr.rstSent === '-12' && dr.rstRcvd === '+03', `call, 4-character grid, reports (${JSON.stringify(dr)})`);
  check(dr.timeOn === ON && dr.timeOff === OFF && dr.freqHz === 14074000, 'time on from the QSO, time off now, the dial');
  const none = draftFromQso(newQso({ dx: 'W1AW' }), { kind: 'ft4', now: OFF });
  check(none.timeOn === OFF && none.freqHz === null && none.grid === '' && none.rstRcvd === '+00', 'no time on: now; no dial; no grid; no report: +00, as before');
}

console.log('The entry, as logQso made it before');
{
  const e = logEntry(draftFromQso(q, { kind: 'ft8', freqHz: 14074000, now: OFF }));
  check(e.dir === 'qso' && e.kind === 'ft8' && e.adifMode === 'FT8' && !e.adifSubmode, 'FT8: MODE FT8');
  check(e.callsign === 'K1ABC' && e.grid === 'FN42' && e.rstSent === '-12' && e.rstRcvd === '+03' && e.freqHz === 14074000, 'call, grid, reports, dial');
  check(e.time === OFF && e.timeOn === ON, 'time is the time off, timeOn the time on');
  check(e.name === 'FN42, sent -12, received +03' && !('note' in e) && !('opName' in e), `the log's summary (${e.name}), no comment or name`);
  const e4 = logEntry(draftFromQso(q, { kind: 'ft4', now: OFF }));
  check(e4.kind === 'ft4' && e4.adifMode === 'MFSK' && e4.adifSubmode === 'FT4' && e4.freqHz === null, 'FT4: MFSK / FT4, no dial');
}

console.log('UTC times');
{
  check(utcText(ON) === '2026-12-07 18:00:15', utcText(ON));
  check(parseUtc('2026-12-07 18:00:15') === ON && parseUtc('2026-12-07T18:00:15Z') === ON, 'read back, with a space or a T');
  check(parseUtc('2026-12-07 18:00') === ON - 15000, 'seconds can be left out');
  check(parseUtc('2026-12-07 18:00:60') === null && parseUtc('2026-02-30 18:00:00') === null && parseUtc('2026-12-07 25:00:00') === null && parseUtc('yesterday') === null, 'no 30 February, 25 o\'clock or words');
}

console.log('Edits');
{
  const dr = draftFromQso(q, { kind: 'ft8', freqHz: 14074000, now: OFF });
  const f = draftFields(dr);
  check(f.timeOn === '2026-12-07 18:00:15' && f.timeOff === '2026-12-07 18:01:45' && f.freq === '14.074000', 'the dialog shows UTC times and MHz');
  const same = applyEdits(dr, f);
  check(Object.keys(same.errors).length === 0 && JSON.stringify(same.draft) === JSON.stringify(dr), 'unchanged fields give the same draft');
  const ed = applyEdits(dr, { ...f, callsign: ' n0xyz ', grid: 'en61', timeOff: '2026-12-07 18:02:00', freq: '7.074', rstSent: '-5', rstRcvd: '7', opName: ' Pat ', comment: 'first QSO on 40 m' });
  check(Object.keys(ed.errors).length === 0, `corrections accepted (${JSON.stringify(ed.errors)})`);
  const d2 = ed.draft;
  check(d2.callsign === 'N0XYZ' && d2.grid === 'EN61' && d2.freqHz === 7074000 && d2.timeOff === Date.UTC(2026, 11, 7, 18, 2, 0), 'call and grid upper case, MHz to Hz, time off');
  check(d2.rstSent === '-05' && d2.rstRcvd === '+07', 'reports written as FT8 does: -05, +07');
  const e = logEntry(d2);
  check(e.opName === 'Pat' && e.note === 'first QSO on 40 m' && e.name === 'Pat, EN61, sent -05, received +07', `name and comment in the entry (${e.name})`);
  const blank = applyEdits(dr, { ...f, grid: '', freq: '', rstSent: '', rstRcvd: '' });
  check(Object.keys(blank.errors).length === 0 && blank.draft.grid === '' && blank.draft.freqHz === null && blank.draft.rstSent === '', 'grid, frequency and reports may be blank');
  check(logEntry(blank.draft).name === 'no grid', 'blank: the summary says no grid');
  check(bandText(14074000) === '20m' && bandText(14.5e6) === 'not a ham band' && bandText(null) === '', 'the band beside the frequency');
}

console.log('Checks');
{
  const dr = draftFromQso(q, { kind: 'ft8', freqHz: 14074000, now: OFF });
  const f = draftFields(dr);
  const errs = (more) => Object.keys(applyEdits(dr, { ...f, ...more }).errors);
  check(errs({ callsign: '' }).join() === 'callsign', 'a call is required');
  check(errs({ callsign: 'K1 ABC' }).join() === 'callsign' && errs({ callsign: 'ABCDEF' }).join() === 'callsign', 'a call is letters and digits, with a digit');
  check(errs({ callsign: 'VE3/K1ABC' }).length === 0 && errs({ callsign: 'K1ABC/P' }).length === 0, 'portable calls are fine');
  check(errs({ grid: 'FN4' }).join() === 'grid' && errs({ grid: 'ZZ99' }).join() === 'grid' && errs({ grid: 'FN42AB' }).length === 0, 'a grid if given must be valid');
  check(errs({ rstSent: '-123' }).join() === 'rstSent' && errs({ rstRcvd: 'S9' }).join() === 'rstRcvd' && errs({ rstRcvd: '+05' }).length === 0, 'reports look like -NN or +NN');
  check(errs({ timeOn: '18:00' }).join() === 'timeOn' && errs({ timeOff: '2026-12-07 17:59:00' }).join() === 'timeOff', 'times must read, and time off not be before time on');
  check(errs({ freq: 'abc' }).join() === 'freq' && errs({ freq: '-1' }).join() === 'freq', 'a frequency must be a number of MHz');
  const bad = applyEdits(dr, { ...f, timeOn: 'x', rstSent: 'x' }).draft;
  check(bad.timeOn === ON && bad.rstSent === '-12', 'a field that does not read keeps its old value in the draft');
}

console.log('ADIF from an edited entry');
{
  const dr = applyEdits(draftFromQso(q, { kind: 'ft8', freqHz: 14074000, now: OFF }), {
    ...draftFields(draftFromQso(q, { kind: 'ft8', freqHz: 14074000, now: OFF })),
    timeOn: '2026-12-07 23:59:30', timeOff: '2026-12-08 00:00:45', opName: 'Pat', comment: 'nice signal',
  }).draft;
  const adif = toAdif([logEntry(dr)], { myCall: 'W1AW' });
  for (const f of ['<QSO_DATE:8>20261207', '<TIME_ON:6>235930', '<QSO_DATE_OFF:8>20261208', '<TIME_OFF:6>000045', '<NAME:3>Pat', '<COMMENT:11>nice signal']) {
    check(adif.includes(f), f);
  }
}

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
