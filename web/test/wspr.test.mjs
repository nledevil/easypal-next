// WSPR:  node web/test/wspr.test.mjs [path/to/wspr.mjs]
// Checks the slot timing, power levels, beacon messages, TX schedule, Maidenhead distances and the
// 48 -> 12 kHz decimator, then, if the WSPR modem has been built (modem/build-wasm/wspr.mjs, or
// the path given), encodes a beacon with it, sends it at 48 kHz through the page's own signal and
// decimator with noise at -20 dB SNR (in 2500 Hz), a frequency offset and drift, and decodes it
// with wsprd. It also checks the WSPRnet requests against what WSJT-X posts and the upload queue
// (with a fake fetch: never the network), and band hopping against WSJT-X's schedule and TX tables.
// Without a build the wsprd part is skipped: CI's web tests run before the modems are
// built, and its build job runs this file again with them.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  SLOT_MS, TX_SECONDS, slotOf, slotStart, txStartOf, utcHm, DIALS, POWERS, validDbm, nearestDbm, dbmLabel,
  standardCall, compoundCall, beaconMessages, nextTxSlot, gridLatLon, gridDistance,
} from '../modes/wspr/wspr.js';
import { wsprPcm, Decimator, decimate } from '../modes/wspr/signal.js';
import {
  WSPRNET_URL, PAUSE_MS, RETRY_MS, slotDateTime, parseMessage, spotBody, noSpotBody, slotBodies, uploadProblem, retryDelay, SpotUploader,
} from '../modes/wspr/wsprnet.js';
import { COORDINATED, coordinatedIndex, coordinatedDial, createTxSchedule, tablePlace, TxTable, BandHopper, hopGate } from '../modes/wspr/hopping.js';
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
  // Type 2's grammar (#28 D1): a prefix of 1-3 OR a suffix of one character or two digits, never both.
  const ok2 = ['PJ4/K1ABC', 'VE3/W1AW', 'K1ABC/P', 'K1ABC/7', 'K1ABC/12', 'A/K1ABC'];
  const bad2 = ['PJ4/K1ABC/P', 'K1ABC/AB', 'K1ABC/P1', 'K1ABC/123', 'ABCD/K1ABC', 'PJ4/K1ABCDEF', 'PJ4/', '/K1ABC', 'K1ABC/'];
  check(ok2.every(compoundCall), `type 2 carries ${ok2.join(', ')}`);
  check(!bad2.some(compoundCall), `type 2 can't carry ${bad2.join(', ')}`);
  check(bad2.every((c) => /can't send the callsign/.test(beaconMessages(c, 'FK52UD', 37).error)), 'so no beacon is made for them');
  check(/callsign/.test(beaconMessages('', 'FN42', 37).error) && /grid/.test(beaconMessages('K1ABC', '', 37).error) && /dBm/.test(beaconMessages('K1ABC', 'FN42', 36).error), 'says what is missing');
}

console.log('TX schedule');
{
  let seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  check(nextTxSlot(100, 0) === null, '0%: receive only');
  // The long-run share of slots that transmit, over 400 000 slots (#29 D6: it was 75% at 100%).
  // The standard error of the share is under 0.1 point here, so a 0.5-point limit is many times it.
  const share = (pct) => {
    let s = 0, n = 0, twice = 0, last = -10;
    const until = 400000;
    while (s < until) { s = nextTxSlot(s, pct, rnd); if (s < until) { n++; if (s === last + 1) twice++; last = s; } }
    return { got: (100 * n) / until, twice };
  };
  const off = [];
  for (let pct = 1; pct <= 100; pct += pct < 20 ? 1 : 3) {
    const { got, twice } = share(pct);
    if (!near(got, pct, 0.5) || (pct <= 25 && twice)) off.push(`${pct}%: ${got.toFixed(2)}%${twice && pct <= 25 ? ` (${twice} twice in a row)` : ''}`);
  }
  check(off.length === 0, `1-100%: each within half a point of the setting in the long run${off.length ? ` (not: ${off.join(', ')})` : ''}`);
  for (const pct of [10, 25, 33, 50, 75, 90, 100]) {
    const { got, twice } = share(pct);
    check(near(got, pct, 0.5) && (pct > 25 || twice === 0), `${pct}%: ${got.toFixed(2)}% of slots${pct <= 25 ? ', never two in a row' : ''}`);
  }
  let every = true;
  for (let s = 0; s < 1000; s++) every &&= nextTxSlot(s, 100, rnd) === s + 1;
  check(every && nextTxSlot(7, 150, rnd) === 8, '100%: every slot, always (and above 100 the same)');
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

console.log('WSPRnet upload (requests as WSJT-X sends them)');
{
  // What WSJT-X 2.7 (Network/wsprnet.cpp, built with Qt 6, its URL pointed at a local server)
  // posted for this wspr_spots.txt, as written by wsprd, received as N0XYZ in EN34 on 20 m
  // (dial 14.0956 MHz, so rqrg 14.097100), TX at 1600 Hz (tqrg 14.097200), TX 20%, 37 dBm:
  //   261207 1802   5 -21 -0.3  14.097090  K1ABC FN42 37           0     1    0
  //   261207 1802   3 -25  1.2  14.097152  PJ4/K1ABC 37           -1     2    0
  //   261207 1802   7  -8  0.4  14.097031  <PJ4/K1ABC> FK52UD 37   2     1    0
  //   261207 1802   2 -27  0.1  14.097180  <...> FK52UD 37         0     3    0
  //   261207 1802   6 -15  0.0   7.040100  W1AW FN31 33            0     1    0
  // three POSTs (Content-Type application/x-www-form-urlencoded), the last two lines not sent;
  // and for an empty file, one wsprstat.
  const WSJTX = [
    'function=wspr&date=261207&time=1802&sig=-21&dt=-0.3&drift=0&tqrg=14.097090&tcall=K1ABC&tgrid=FN42&dbm=37&version=EasyPal%20Next%20dev&rcall=N0XYZ&rgrid=EN34&rqrg=14.097100&mode=2',
    'function=wspr&date=261207&time=1802&sig=-25&dt=1.2&drift=-1&tqrg=14.097152&tcall=PJ4/K1ABC&tgrid=&dbm=37&version=EasyPal%20Next%20dev&rcall=N0XYZ&rgrid=EN34&rqrg=14.097100&mode=2',
    'function=wspr&date=261207&time=1802&sig=-8&dt=0.4&drift=2&tqrg=14.097031&tcall=PJ4/K1ABC&tgrid=FK52UD&dbm=37&version=EasyPal%20Next%20dev&rcall=N0XYZ&rgrid=EN34&rqrg=14.097100&mode=2',
  ];
  const WSJTX_NONE = 'function=wsprstat&rcall=N0XYZ&rgrid=EN34&rqrg=14.097100&tpct=20&tqrg=14.097200&dbm=37&version=EasyPal%20Next%20dev&mode=2';
  const slotMs = Date.UTC(2026, 11, 7, 18, 2);
  const rx = { call: 'n0xyz', grid: 'EN34', dialHz: 14095600, txHz: 1600, txPct: 20, dbm: 37, version: 'EasyPal Next dev' };
  // The same lines as wspr.mjs's decode() gives them.
  const decodes = [
    { snr: -21, dt: -0.3, freqMHz: 14.09709, drift: 0, msg: 'K1ABC FN42 37' },
    { snr: -25, dt: 1.2, freqMHz: 14.097152, drift: -1, msg: 'PJ4/K1ABC 37' },
    { snr: -8, dt: 0.4, freqMHz: 14.097031, drift: 2, msg: '<PJ4/K1ABC> FK52UD 37' },
    { snr: -27, dt: 0.1, freqMHz: 14.09718, drift: 0, msg: '<...> FK52UD 37' },
    { snr: -15, dt: 0, freqMHz: 7.0401, drift: 0, msg: 'W1AW FN31 33' },
  ];
  const d = slotDateTime(slotMs);
  check(d.date === '261207' && d.time === '1802', 'the slot as date yymmdd, time hhmm (UTC)');
  check(parseMessage('K1ABC FN42 37')?.type === 1 && parseMessage('PJ4/K1ABC 37')?.grid === '' && parseMessage('<PJ4/K1ABC> FK52UD 37')?.call === 'PJ4/K1ABC' && parseMessage('<...> FK52UD 37') === null,
    "WSJT-X's three message patterns; an unresolved hashed call isn't sent");
  const bodies = slotBodies(slotMs, decodes, rx);
  check(bodies.length === 3 && bodies.every((b, i) => b === WSJTX[i]), 'a slot\'s spots, byte for byte as WSJT-X posts them (the unresolved hash and the 40 m spot left out)');
  if (bodies.some((b, i) => b !== WSJTX[i])) console.log(bodies);
  check(spotBody(decodes[4], slotMs, rx) === null, 'a spot more than 10 kHz from our dial + 1500 Hz is not sent');
  const none = slotBodies(slotMs, [], rx);
  check(none.length === 1 && none[0] === WSJTX_NONE && noSpotBody(rx) === WSJTX_NONE, 'a slot with no decodes: one wsprstat, as WSJT-X\'s');
  check(noSpotBody({ ...rx, txPct: 0 }).includes('&tpct=0&'), 'TX off: tpct 0');
  check(uploadProblem({ call: '', grid: 'EN34', dialHz: 1 }).includes('callsign') && uploadProblem({ call: 'N0XYZ', grid: '', dialHz: 1 }).includes('grid')
    && uploadProblem({ call: 'N0XYZ', grid: 'EN34', dialHz: 0 }).includes('band') && uploadProblem(rx) === '', 'needs a callsign, a grid and a band');
  check(retryDelay(1) === RETRY_MS && retryDelay(2) === 2 * RETRY_MS && retryDelay(20) === 600000, 'retry after 30 s, doubling, at most 10 minutes');
}

console.log('WSPRnet upload queue (fake fetch, fake clock: no network)');
{
  let t = 1e12;
  const calls = [];
  let mode = 'opaque';   // what the fake fetch does: 'opaque' | 'offline' | 'added' | 'refused'
  const fakeFetch = async (url, init) => {
    calls.push({ url, init, at: t });
    if (mode === 'offline') throw new TypeError('Failed to fetch');
    if (mode === 'opaque') return { type: 'opaque', status: 0 };
    return { type: 'cors', status: 200, text: async () => (mode === 'added' ? '1 spot(s) added' : 'Error: bad call') };
  };
  const sleeps = [];
  const up = new SpotUploader({ fetch: fakeFetch, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } });
  const a = ['function=wspr&a=1', 'function=wspr&a=2'], b = ['function=wsprstat&b=1'];
  up.add(1000, a, 5000);
  up.add(2000, b, 0);
  check(!(await up.tick()) && calls.length === 0, 'waits out the random delay (0-20 s) before sending');
  t += 5000;
  check(await up.tick(), 'then sends the first slot');
  check(calls.length === 2 && calls.every((c) => c.url === WSPRNET_URL && c.url === 'https://wsprnet.org/post/'), 'one request per spot, to https://wsprnet.org/post/');
  const i0 = calls[0].init;
  check(i0.method === 'POST' && i0.mode === 'no-cors' && i0.headers['Content-Type'] === 'application/x-www-form-urlencoded' && i0.body === a[0] && calls[1].init.body === a[1] && i0.credentials === 'omit',
    'a form POST in no-cors mode (no cookies), the body as built');
  check(sleeps.length === 1 && sleeps[0] === PAUSE_MS, '200 ms between a slot\'s requests, as WSJT-X');
  check(up.state().last.result === 'sent' && up.state().last.spots === 2 && up.state().queued === 1, 'an unreadable (opaque) reply counts as "sent", not "accepted"');
  mode = 'offline';
  check(!(await up.tick()) && up.state().failures === 1 && up.state().queued === 1 && up.state().retryAt === t + RETRY_MS, 'offline: the slot stays queued, retried in 30 s');
  t += 1000;
  const n = calls.length;
  check(!(await up.tick()) && calls.length === n, 'not before then');
  t += RETRY_MS;
  await up.tick();
  check(up.state().failures === 2 && up.state().retryAt === t + 2 * RETRY_MS, 'still offline: the wait doubles');
  mode = 'opaque';
  t += 2 * RETRY_MS;
  check(await up.tick() && up.state().queued === 0 && up.state().failures === 0 && up.state().last.stat, 'back online: sent, the wsprstat counted as such');
  // A slot that half-went resumes where it stopped.
  calls.length = 0;
  let k = 0;
  const flaky = new SpotUploader({ fetch: async (u, init) => { calls.push(init.body); if (++k === 2) throw new TypeError('offline'); return { type: 'opaque' }; }, now: () => t, sleep: async () => {} });
  flaky.add(0, ['function=wspr&x=1', 'function=wspr&x=2', 'function=wspr&x=3']);
  await flaky.tick();
  t += RETRY_MS;
  await flaky.tick();
  check(calls.join() === 'function=wspr&x=1,function=wspr&x=2,function=wspr&x=2,function=wspr&x=3', 'a slot cut off part way resumes with the request that failed');
  // A readable reply is checked as WSJT-X checks it.
  mode = 'added';
  up.add(3000, a);
  await up.tick();
  check(up.state().last.result === 'accepted', 'a readable "spot(s) added": accepted');
  mode = 'refused';
  up.add(4000, a);
  up.add(5000, b);
  calls.length = 0;
  await up.tick();
  check(up.state().last.result === 'rejected' && up.state().last.reply === 'Error: bad call' && calls.length === 1 && up.state().queued === 1, 'any other reply: that slot is dropped (as WSJT-X), the next goes on');
  // Offline for long: the oldest slots go.
  const full = new SpotUploader({ fetch: fakeFetch, now: () => t, maxSlots: 3 });
  for (let i = 0; i < 5; i++) full.add(i, b);
  check(full.state().queued === 3 && full.state().dropped === 2 && full.queue[0].slotMs === 2, 'at most an hour of slots kept while offline, the oldest dropped');
  const off = new SpotUploader({ fetch: fakeFetch, now: () => t, online: () => false });
  calls.length = 0;
  off.add(0, b);
  await off.tick();
  check(calls.length === 0 && off.state().failures === 1, 'the browser says it is offline: nothing tried, retried later');
}

console.log('Band hopping (WSJT-X\'s coordinated schedule)');
{
  const at = (h, m) => Date.UTC(2026, 11, 7, h, m);
  const names = (list) => list.map((f) => bandOf(f)).join(' ');
  const seq = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18].map((m) => coordinatedDial(at(18, m)));
  check(names(seq) === '160m 80m 60m 40m 30m 20m 17m 15m 12m 10m' && names(COORDINATED) === names(seq), 'each 20 minutes: 160, 80, 60, 40, 30, 20, 17, 15, 12, 10 m, 2 minutes each');
  check(coordinatedDial(at(18, 20)) === 1836600 && coordinatedDial(at(0, 40)) === 1836600 && coordinatedDial(at(18, 30)) === 14095600 && coordinatedDial(at(23, 58)) === 28124600,
    'so 160 m at :00, :20, :40; 20 m at 18:30 (14.0956); 10 m at 23:58');
  check(coordinatedIndex(at(18, 11) + 59000) === 5, 'any time in a slot gives the slot\'s band');
  // TX tables: WSJT-X's own create_tx_schedule (WSPR/WsprTxScheduler.cpp, compiled natively) with
  // rand() replaced by this generator (seed 1), against the port.
  const WSJTX_TABLES = {
    10: '000000000001000000000010000000000100000000001000000000010000',
    20: '000000100000100000100000100000100000100001000001000001000010',
    25: '000001000010000100001000010000100010000100001000100100100010',
    30: '001010100100010010010010001010010001010000101001001000100000',
    40: '010101010101010010101001001010010001010000101001001010100101',
    50: '001010011001010010011011001101100101101101101100001100110110',
    60: '001110111011100111011101110110011101110111001100111011101011',
    80: '001110111011100111011101110110011101110111001100111011101011',
  };
  const lcg = () => { let seed = 1; return () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed & 0x7fffffff; }; };
  for (const [pct, want] of Object.entries(WSJTX_TABLES)) {
    const got = createTxSchedule(Number(pct), lcg()).join('');
    check(got === want, `${pct}%: the 2-hour TX table is WSJT-X's (${got.split('').filter((x) => x === '1').length} of 60 slots)`);
  }
  // The table's promises above 25%, over many random tables (seeded, so the test is repeatable).
  // WSJT-X aims for 3 per band at 50-59% and 4 from 60%, but tx_add_to_band gives up after 10
  // random tries, so about 1 table in 250 at 50% has a band with 2: only what always holds is checked.
  let ok = true, hseed = 12345;
  const hrand = () => { hseed = (hseed * 16807) % 2147483647; return hseed; };
  for (const [pct, lim, min] of [[30, 1, 1], [40, 1, 2], [50, 2, 2], [70, 3, 3]]) {
    for (let r = 0; r < 500; r++) {
      const tx = createTxSchedule(pct, hrand);
      let run = 0, worst = 0;
      for (const x of tx) { run = x ? run + 1 : 0; worst = Math.max(worst, run); }
      const perBand = [...Array(10)].map((_, b) => [0, 1, 2, 3, 4, 5].reduce((s, i) => s + tx[i * 10 + b], 0));
      if (worst > lim || perBand.some((n) => n < min)) ok = false;
    }
  }
  check(ok, 'above 25%: never more than 1-3 in a row; every band\'s slot transmitted at least 1-3 times in 2 hours (WSJT-X aims for 3 at 50%, 4 from 60%, and doesn\'t always get there)');
  check(tablePlace(at(18, 0)).index === 0 && tablePlace(at(19, 58)).index === 59 && tablePlace(at(19, 22)).index === 41 && tablePlace(at(20, 0)).block === tablePlace(at(18, 0)).block + 1,
    'a slot\'s place in its 2-hour table, as next_tx_state() finds it');
  const table = new TxTable(lcg());
  const want20 = WSJTX_TABLES[20];
  const slots = [...Array(60)].map((_, i) => (table.txAt(at(18, 0) + i * 120000, 20) ? '1' : '0')).join('');
  check(slots === want20, 'TxTable: the slots 18:00-19:58 follow the table');
  const s0 = slotOf(at(18, 0)), next = table.nextAfter(s0, 20);
  check(next === s0 + want20.indexOf('1'), `the next TX slot after 18:00: ${utcHm(slotStart(next))}`);
  table.txAt(at(20, 0), 20);
  check([...Array(60)].map((_, i) => (table.txAt(at(18, 0) + i * 120000, 20) ? '1' : '0')).join('') === want20, 'looking into the next 2 hours keeps this table');
  check(table.txAt(at(18, 0), 100) && !table.txAt(at(18, 2), 0), '100%: every slot; 0%: none');
  // The band: the coordinated one when it's ours, else ours in a shuffled turn.
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const hopper = new BandHopper(rnd);
  const mine = [7038600, 14095600, 28124600, 50293000];   // 40, 20, 10 and 6 m
  check(hopper.next(at(18, 6), mine).dial === 7038600 && hopper.next(at(18, 6), mine).coordinated, 'at :06 a 40 m station is on 40 m (coordinated)');
  check(hopper.next(at(18, 10), mine).dial === 14095600 && hopper.next(at(18, 18), mine).dial === 28124600, ':10 on 20 m, :18 on 10 m');
  const picks = [0, 2, 4].map((m) => hopper.next(at(19, m), mine));
  check(picks.every((p) => !p.coordinated && mine.includes(p.dial)) && new Set(picks.map((p) => p.dial)).size === 3, 'not ours (160, 80, 60 m): one of ours at random, each in turn before any again');
  check(hopper.next(at(18, 0), []) === null, 'no bands: no hop');
}

console.log('Keying after a hop (#29 D4)');
{
  const slot = 1000, hopped = { slot, dial: 14095600, failed: false };
  check(hopGate(hopped, slot, 14095600) === '', 'hopped, and the radio is on the slot\'s dial: transmit');
  check(hopGate(hopped, slot, 7038600) === 'dial', 'the radio still on the band before (CAT slow, or the band not set by hand): skip');
  check(hopGate(hopped, slot, 0) === 'dial', 'the frequency not known: skip');
  check(hopGate({ ...hopped, failed: true }, slot, 14095600) === 'failed', 'the hop failed: skip, whatever the radio says');
  check(hopGate(null, slot, 14095600) === 'no-hop' && hopGate(hopped, slot + 1, 14095600) === 'no-hop', 'no hop made for this slot: skip');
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
  // The encoder decodes its own symbols and refuses what wouldn't arrive as given (#28 D1).
  for (const t of ['K1ABC FN42 0', 'K1ABC/P 30', 'K1ABC/12 30', 'VE3/W1AW 37', '<K1ABC/P> FN42AB 30']) check(m.encode(t)?.length === 162 && m.encodedAs() === t, `"${t}" encodes, and decodes back the same`);
  check(m.encode('PJ4/K1ABC/P 37') === null && m.encodedAs() === 'PJ4/000AAA 37', `"PJ4/K1ABC/P 37" refused: it would arrive as "${m.encodedAs()}"`);
  check(m.encode('K1ABC/AB 30') === null && m.encode('ABCD/K1ABC 37') === null, '"K1ABC/AB 30" and "ABCD/K1ABC 37" refused: they decode to nothing');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
