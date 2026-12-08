// WSPR:  node web/test/wspr.test.mjs [path/to/wspr.mjs]
// Checks the slot timing, power levels, beacon messages, TX schedule, Maidenhead distances and the
// 48 -> 12 kHz decimator, then, if the WSPR modem has been built (modem/build-wasm/wspr.mjs, or
// the path given), encodes a beacon with it, sends it at 48 kHz through the page's own signal and
// decimator with noise at -20 dB SNR (in 2500 Hz), a frequency offset and drift, and decodes it
// with wsprd. Without a build that part is skipped: CI's web tests run before the modems are
// built, and its build job runs this file again with them.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  SLOT_MS, TX_SECONDS, slotOf, slotStart, txStartOf, utcHm, DIALS, POWERS, validDbm, nearestDbm, dbmLabel,
  standardCall, beaconMessages, nextTxSlot, gridLatLon, gridDistance,
} from '../modes/wspr/wspr.js';
import { wsprPcm, Decimator, decimate } from '../modes/wspr/signal.js';
import { bandOf } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

console.log('Slots');
{
  const t = Date.UTC(2026, 11, 7, 18, 3, 30);   // 18:03:30, in the slot that began 18:02
  check(slotStart(slotOf(t)) === Date.UTC(2026, 11, 7, 18, 2), 'a slot starts on the even minute');
  check(slotOf(Date.UTC(2026, 11, 7, 18, 4)) === slotOf(t) + 1 && slotOf(Date.UTC(2026, 11, 7, 18, 3, 59, 999)) === slotOf(t), 'and lasts 2 minutes');
  check(txStartOf(slotOf(t)) === Date.UTC(2026, 11, 7, 18, 2, 1), 'transmissions start 1 s in');
  check(near(TX_SECONDS, 110.592, 1e-9) && 1 + TX_SECONDS < 114, '162 symbols at 1.4648 baud: 110.6 s, over before the 114 s decoded');
  check(utcHm(t) === '18:03' && SLOT_MS === 120000, 'UTC hh:mm');
}

console.log('Power');
{
  check(POWERS.length === 19 && POWERS.every((p) => p % 10 === 0 || p % 10 === 3 || p % 10 === 7) && POWERS[0] === 0 && POWERS.at(-1) === 60, '0-60 dBm ending in 0, 3 or 7');
  check(validDbm(37) && !validDbm(36) && !validDbm(63) && !validDbm(-3), 'only those are valid');
  check(nearestDbm(36) === 37 && nearestDbm(1) === 0 && nearestDbm(99) === 60, 'nearest valid power');
  check(dbmLabel(37) === '5 W' && dbmLabel(30) === '1 W' && dbmLabel(23) === '200 mW' && dbmLabel(60) === '1 kW' && dbmLabel(0) === '1 mW', 'as watts: 37 dBm 5 W, 23 dBm 200 mW, 60 dBm 1 kW');
}

console.log('Beacon messages');
{
  check(standardCall('K1ABC') && standardCall('W1AW') && standardCall('N0XYZ') && standardCall('9A1A') && !standardCall('PJ4/K1ABC') && !standardCall('K1ABCDE'), 'standard calls');
  check(beaconMessages('k1abc', 'fn42', 37).messages.join('|') === 'K1ABC FN42 37', 'type 1');
  check(beaconMessages('K1ABC', 'FN42hn', 37).messages.join('|') === 'K1ABC FN42 37', 'a 6-character grid sends its first 4 in type 1');
  check(beaconMessages('PJ4/K1ABC', 'FK52UD', 37).messages.join('|') === 'PJ4/K1ABC 37|<PJ4/K1ABC> FK52UD 37', 'a compound call: type 2 and type 3 in turn');
  check(beaconMessages('K1ABC/P', 'FN42', 30).messages.join('|') === 'K1ABC/P 30', 'a compound call with a 4-character grid: type 2 only');
  check(/callsign/.test(beaconMessages('', 'FN42', 37).error) && /grid/.test(beaconMessages('K1ABC', '', 37).error) && /dBm/.test(beaconMessages('K1ABC', 'FN42', 36).error), 'says what is missing');
}

console.log('TX schedule');
{
  let seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  check(nextTxSlot(100, 0) === null, '0%: receive only');
  for (const pct of [10, 20, 25, 50]) {
    let s = 0, n = 0, twice = 0;
    const until = 100000;
    let last = -10;
    while (s < until) { s = nextTxSlot(s, pct, rnd); if (s < until) { n++; if (s === last + 1) twice++; last = s; } }
    const got = (100 * n) / until;
    check(near(got, pct, pct * 0.12) && (pct > 25 || twice === 0), `${pct}%: ${got.toFixed(1)}% of slots${pct <= 25 ? ', never two in a row' : ''}`);
  }
  check(nextTxSlot(7, 100, rnd) === 8, '100%: every slot');
}

console.log('Maidenhead');
{
  const fn42 = gridLatLon('FN42');
  check(near(fn42.lat, 42.5, 1e-9) && near(fn42.lon, -71, 1e-9), 'FN42 is centred on 42.5 N 71 W');
  const io91wm = gridLatLon('IO91wm');
  check(near(io91wm.lat, 51.521, 0.001) && near(io91wm.lon, -0.125, 0.001), 'IO91WM (London) to the subsquare');
  check(gridLatLon('ZZ99') === null && gridDistance('FN42', '') === null, 'not a grid: null');
  const a = gridDistance('FN42', 'IO91');   // Boston area to London area
  check(a.km === 5194 && a.az === 53, `FN42 to IO91: ${a.km} km at ${a.az}°`);
  const b = gridDistance('IO91', 'FN42');
  check(b.km === a.km && b.az === 288, `and back: ${b.km} km at ${b.az}° (not the reverse of 53°: a great circle)`);
  const c = gridDistance('FN42', 'FN42');
  check(c.km === 0, 'same square: 0 km');
  const d = gridDistance('JJ00', 'RJ00');   // 160 degrees apart at 0.5 N: the short way bends north
  check(d.km === 17788 && d.az === 87, `160° apart at 0.5° N: ${d.km} km at ${d.az}°`);
}

console.log('Bands');
check(DIALS.includes(14095600) && DIALS.includes(7038600) && DIALS.includes(10138700) && DIALS.includes(50293000), 'WSJT-X\'s WSPR dials');
check(DIALS.every((f) => bandOf(f + 1500) !== ''), 'each in a band the log knows');

console.log('Signal and decimator');
{
  const sym = Uint8Array.from({ length: 162 }, (_, i) => (i * 7) % 4);
  const pcm = wsprPcm(sym, 1500, 12000);
  check(pcm.length === 162 * 8192, '12 kHz: 8192 samples a symbol');
  check(wsprPcm(sym, 1500, 48000).length === 162 * 32768, '48 kHz: 32768 samples a symbol, 110.6 s');
  check(Math.abs(pcm[0]) < 50 && Math.abs(pcm.at(-1)) < 50, 'ramped in and out');
  // The tone of a symbol from zero crossings: symbol 3 is tone 1 (1500 - 0.5 * 1.4648 Hz), symbol 4 tone 0.
  const toneOf = (k) => { let z = 0; for (let i = k * 8192 + 1; i < (k + 1) * 8192; i++) if ((pcm[i - 1] < 0) !== (pcm[i] < 0)) z++; return (z / 2) / (8192 / 12000); };
  check(sym[3] === 1 && sym[4] === 0 && near(toneOf(3), 1500 - 0.5 * 12000 / 8192, 0.8) && near(toneOf(4), 1500 - 1.5 * 12000 / 8192, 0.8), `tones 1.4648 Hz apart around the centre (${toneOf(3).toFixed(1)}, ${toneOf(4).toFixed(1)} Hz)`);
  // The decimator: a 1500 Hz tone passes, 10.5 kHz (which would fold onto 1500) is stopped.
  const sine = (hz, n) => Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 48000));
  const rms = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
  const pass = decimate(sine(1500, 48000)).subarray(100), stop = decimate(sine(10500, 48000)).subarray(100);
  check(near(rms(pass), Math.SQRT1_2, 0.01) && rms(stop) < 0.001, `decimator: 1500 Hz passes (${rms(pass).toFixed(3)}), 10.5 kHz stopped (${(20 * Math.log10(rms(stop) / Math.SQRT1_2)).toFixed(0)} dB)`);
  const x = sine(1234, 48000 * 3), whole = decimate(x), dec = new Decimator(), parts = [];
  for (let i = 0; i < x.length; i += 4800 + (i % 7)) parts.push(...dec.push(x.subarray(i, i + 4800 + (i % 7))));
  check(parts.length === whole.length && parts.every((v, i) => Math.abs(v - whole[i]) < 1e-6), 'block by block gives the same as all at once');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/wspr.mjs');
if (!existsSync(modPath)) {
  console.log(`wsprd round trip: skipped (no ${modPath}; build it with modem/modes/wspr/build.sh)`);
} else {
  console.log('wsprd round trip');
  const m = await (await import(pathToFileURL(modPath).href)).default({ print: () => {} });
  check(m.encode('') === null, 'the encoder refuses an empty message (the page checks calls and grids first: beaconMessages)');
  const msg = beaconMessages('K1ABC', 'FN42', 37).messages[0];
  const sym = m.encode(msg);
  check(sym?.length === 162 && sym.every((s) => s <= 3), `"${msg}": 162 symbols 0-3`);
  // At 48 kHz as the page sends it, starting 1.5 s into the slot (DT +0.5), at 1537.3 Hz with
  // 2 Hz of drift, in white noise 20 dB above it in 2500 Hz.
  const sr = 48000, hz = 1537.3;
  const tx = wsprPcm(sym, hz, sr, { drift: 2 });
  const audio = new Float32Array(sr * 116);
  let st = 2026;
  const rnd = () => { st = (st + 0x6D2B79F5) | 0; let t = Math.imul(st ^ (st >>> 15), 1 | st); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const amp = 0.05;   // signal power amp²/2; noise over 24 kHz so that 2500 Hz of it is 100 times that
  const sigma = Math.sqrt((amp * amp / 2) * 100 * (24000 / 2500));
  const start = Math.round(1.5 * sr);
  for (let i = 0; i < audio.length; i++) audio[i] = sigma * gauss() + (i >= start && i - start < tx.length ? (tx[i - start] / 29000) * amp : 0);
  const dialHz = 14095600;
  const t1 = performance.now();
  const list = m.decode(decimate(audio), { dialHz, depth: 3, time: Date.UTC(2026, 11, 7, 18, 2) });
  const ms = Math.round(performance.now() - t1);
  const d = list[0];
  check(list.length === 1, `one decode in ${ms} ms (${list.map((x) => x.msg).join(', ')})`);
  if (d) {
    check(d.call === 'K1ABC' && d.grid === 'FN42' && d.dbm === 37 && d.utc === '1802', 'call, grid, power and time');
    check(d.freqMHz.toFixed(6) === ((dialHz + hz) / 1e6).toFixed(6) || near(d.freqMHz * 1e6, dialHz + hz, 1), `frequency ${d.freqMHz.toFixed(6)} MHz (sent ${((dialHz + hz) / 1e6).toFixed(6)})`);
    check(near(d.audioHz, hz, 1), `audio ${d.audioHz} Hz`);
    check(near(d.snr, -20, 2), `SNR ${d.snr} dB (sent at -20)`);
    check(near(d.dt, 0.5, 0.3), `DT ${d.dt} s (sent at +0.5)`);
    check(near(d.drift, 2, 1), `drift ${d.drift} Hz (sent 2)`);
  }
  // A compound call: the type 2 puts it in wsprd's hash table, then the type 3 decodes in full.
  const [t2, t3] = beaconMessages('PJ4/K1ABC', 'FK52UD', 37).messages;
  const one = (text, at) => {
    const a = new Float32Array(12000 * 114), s = wsprPcm(m.encode(text), 1450, 12000);
    for (let i = 0; i < s.length; i++) a[12000 + i] = s[i] / 29000;
    return m.decode(a, { dialHz, depth: 2, time: at });
  };
  const r2 = one(t2, Date.UTC(2026, 11, 7, 18, 4)), r3 = one(t3, Date.UTC(2026, 11, 7, 18, 6));
  check(r2[0]?.call === 'PJ4/K1ABC' && r2[0]?.grid === '' && r2[0]?.dbm === 37, `type 2: ${r2[0]?.msg}`);
  check(r3[0]?.call === '<PJ4/K1ABC>' && r3[0]?.grid === 'FK52UD' && r3[0]?.dbm === 37, `type 3: ${r3[0]?.msg}`);
  check(m.decode(new Float32Array(12000 * 114), { depth: 1 }).length === 0, 'silence: nothing');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
