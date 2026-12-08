// Station log records and export (ADIF, CSV):  node web/test/log-format.test.mjs
import { toAdif, toCsv, loggable, bandOf } from '../log-format.js';
import { bandOf as bandOfFromOps } from '../ops.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Log export');
{
  const t0 = Date.UTC(2026, 11, 3, 21, 34, 39);
  const entries = [
    { time: t0, dir: 'rx', kind: 'picture', callsign: 'K1ABC', name: '261203213439-photo.jp2', snr: 12.6, freqHz: 14233000, mode: 'B/16-QAM' },
    { time: t0 + 60000, dir: 'tx', kind: 'picture', callsign: '', name: 'mine.jp2', seconds: 64.2 },
    { time: t0 + 120000, dir: 'rx', kind: 'receipt', callsign: 'w2xyz', name: 'de_N0CALL-3-mine.jp2', snr: 7 },
    { time: t0 + 180000, dir: 'tx', kind: 'id', callsign: '' },
    { time: t0 + 240000, dir: 'rx', kind: 'picture', callsign: 'N0CALL', name: 'selftest.jp2' },
    { time: t0 + 300000, dir: 'rx', kind: 'bsr', callsign: 'VK4XY', name: 'mine.jp2', freqHz: 7173000 },
  ];
  check(loggable(entries[0], 'N0CALL') && !loggable(entries[1], 'N0CALL') && !loggable(entries[4], 'N0CALL'),
    'our own transmissions and our own callsign are not log records');
  check(!loggable({ ...entries[0], source: 'recording' }, 'N0CALL'), 'a file decoded from a recording is not a log record');
  const adif = toAdif(entries, { myCall: 'N0CALL' });
  const recs = adif.split('<EOH>')[1].trim().split('<EOR>').filter((s) => s.trim());
  check(recs.length === 3, `3 records (${recs.length})`);
  check(recs[0].includes('<CALL:5>K1ABC') && recs[0].includes('<QSO_DATE:8>20261203') && recs[0].includes('<TIME_ON:6>213439') &&
    recs[0].includes('<FREQ:9>14.233000') && recs[0].includes('<BAND:3>20m') && recs[0].includes('<RST_RCVD:2>13') &&
    recs[0].includes('<MODE:4>SSTV') && recs[0].includes('<STATION_CALLSIGN:6>N0CALL'), 'fields of a received picture');
  check(recs[1].includes('<CALL:5>W2XYZ') && recs[1].includes('received our picture'), 'a hybrid receipt, callsign uppercased');
  check(recs[2].includes('<BAND:3>40m') && !recs[2].includes('RST_RCVD'), 'a BSR, no SNR');
  // Every length prefix matches its value in bytes.
  const bad = [...adif.matchAll(/<(\w+):(\d+)>/g)].filter((m) => {
    const v = adif.slice(m.index + m[0].length, m.index + m[0].length + Number(m[2]));
    return adif[m.index + m[0].length + Number(m[2])] !== ' ';
  });
  check(bad.length === 0, 'every field length is right');
  const csv = toCsv([{ time: t0, dir: 'rx', kind: 'picture', callsign: 'K1ABC', name: 'a, "b".jp2', snr: 5 }]);
  check(csv.split('\n')[1] === '2026-12-03T21:34:39.000Z,rx,picture,K1ABC,"a, ""b"".jp2",5,,,,,', 'CSV quoting');
  check(bandOf(3.6e6) === '80m' && bandOf(28.68e6) === '10m' && bandOf(9e6) === '', 'band lookup');
}

console.log('FT8 QSO in ADIF');
{
  const on = Date.UTC(2026, 11, 6, 18, 0, 15), off = Date.UTC(2026, 11, 6, 18, 1, 45);
  const e = { time: off, timeOn: on, dir: 'qso', kind: 'ft8', adifMode: 'FT8', callsign: 'k1abc', grid: 'FN42', rstSent: '-12', rstRcvd: '+03', freqHz: 14074000 };
  check(loggable(e), 'an FT8 QSO is loggable');
  const adif = toAdif([e], { myCall: 'N0XYZ', myGrid: 'EN61' });
  for (const f of ['<CALL:5>K1ABC', '<GRIDSQUARE:4>FN42', '<MODE:3>FT8', '<RST_SENT:3>-12', '<RST_RCVD:3>+03', '<QSO_DATE:8>20261206',
    '<TIME_ON:6>180015', '<QSO_DATE_OFF:8>20261206', '<TIME_OFF:6>180145', '<BAND:3>20m', '<STATION_CALLSIGN:5>N0XYZ', '<MY_GRIDSQUARE:4>EN61']) {
    check(adif.includes(f), f);
  }
  const ft4 = toAdif([{ ...e, kind: 'ft4', adifMode: 'MFSK', adifSubmode: 'FT4', freqHz: 14080000 }], { myCall: 'N0XYZ' });
  check(ft4.includes('<MODE:4>MFSK <SUBMODE:3>FT4') && ft4.includes('<BAND:3>20m'), 'an FT4 QSO: MODE MFSK, SUBMODE FT4');
}

console.log('bandOf from ops.js');
check(bandOfFromOps === bandOf, 'ops.js re-exports bandOf (modes/ft8/index.js imports it from there)');

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
