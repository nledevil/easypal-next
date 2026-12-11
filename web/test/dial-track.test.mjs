// The dial per period (#29 D5): a period's decodes are reported on the dial it was heard on, and
// not at all if the dial moved during it.  node web/test/dial-track.test.mjs
import { DialTrack } from '../dial-track.js';
import { spotsFromFt8 } from '../pskreporter.js';
import { slotBodies } from '../modes/wspr/wsprnet.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('The dial over time');
{
  const d = new DialTrack();
  check(d.at(0) === 0 && !d.period(0, 15000).steady, 'nothing known: no dial, not steady');
  d.set(14074000, 1000);
  d.set(14074000, 5000);   // the same again: not a change
  check(d.at(500) === 0 && d.at(1000) === 14074000 && d.changes.length === 1, 'from when it was set, repeats ignored');
  check(!d.period(0, 15000).steady, 'a period that started before the dial was known: not steady');
  const p = d.period(15000, 30000);
  check(p.hz === 14074000 && p.steady, 'a period on one dial: that dial, steady');
  // FT8 period 30-45 s heard on 20 m; the radio tuned to 40 m at 44 s, before the decode ended.
  d.set(7074000, 44000);
  const q = d.period(30000, 45000);
  check(q.hz === 14074000 && !q.steady, 'tuned during the period: its own dial is 20 m, but it is not steady (not reported)');
  const r = d.period(45000, 60000);
  check(r.hz === 7074000 && r.steady, 'the next period: 40 m, steady');
  // Decoding finishes after a hop: the slot is still on its own dial.
  const w = new DialTrack();
  w.set(14095600, 0);
  w.set(7038600, 115500);   // WSPR's hop, 115.5 s into the slot: after its 114 s of audio
  const s = w.period(0, 114000);
  check(s.hz === 14095600 && s.steady, 'WSPR: a hop after the slot\'s audio leaves the slot on 20 m, steady');
  w.set(0, 200000);
  check(!w.period(240000, 354000).steady, 'the dial lost (0): not steady');
  const old = new DialTrack(60000);
  for (let t = 0; t < 600000; t += 10000) old.set(t % 20000 ? 7074000 : 14074000, t);
  check(old.changes.length <= 8 && old.at(590000) === 7074000, 'old changes are dropped, the one in force kept');
}

console.log('What is reported');
{
  // A CQ from W1AW at 1200 Hz audio: on the period's dial, not the one the radio moved to.
  const list = [{ snr: -5, freq: 1200, msg: 'CQ W1AW FN31', ap: false }];
  const d = new DialTrack();
  d.set(14074000, 0);
  d.set(7074000, 14500);   // retuned before the decode came in
  const p = d.period(0, 15000);
  const report = (period) => (period.steady ? spotsFromFt8(list, { mode: 'FT8', dialHz: period.hz, timeMs: 0 }) : []);
  check(report(p).length === 0, 'FT8: a period during which the dial moved is not reported');
  const steady = new DialTrack();
  steady.set(14074000, 0);
  const s = report(steady.period(0, 15000));
  check(s.length === 1 && s[0].freqHz === 14075200, `FT8: a steady period on its own dial (${s[0]?.freqHz} Hz)`);
  // WSPR: the body's rqrg and tqrg come from the slot's dial.
  const rx = { call: 'N0XYZ', grid: 'EN34', dialHz: 14095600, txHz: 1500, txPct: 0, dbm: 37, version: 'EasyPal Next dev' };
  const body = slotBodies(Date.UTC(2026, 11, 7, 18, 2), [{ snr: -20, dt: 0.5, freqMHz: 14.097100, drift: 0, msg: 'K1ABC FN42 37' }], rx)[0];
  check(/rqrg=14\.097100/.test(body) && /tqrg=14\.097100/.test(body), 'WSPR: the upload carries the slot\'s dial');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
