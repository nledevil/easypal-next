// RTTY:  node web/test/rtty.test.mjs [path/to/rtty.mjs]
// Checks the text helpers (what Baudot carries, callsigns in received text, the macros), then, if
// the modem has been built (modem/build-wasm/rtty.mjs, or the path given), sends text through
// fldigi's RTTY and decodes it back at 48 kHz, as the worker does (modes/rtty/receiver.js, fed in
// 100 ms blocks): letters and figures, noise, a frequency the AFC has to find, the shifts and
// speeds offered, reverse and unshift on space. Without a build that part is skipped: CI's web
// tests run before the modems are built, and its build job runs this file again with them.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { sendableText, airtime, cleanRx, cqText, callDeText, trimText, qsoEntry, qsoProblem } from '../modes/rtty/text.js';
import { isCallsign as looksLikeCall, splitCalls, callIn } from '../modes/keyboard/text.js';
import { TxFeeder } from '../modes/keyboard/stream.js';
import { toAdif, loggable } from '../log-format.js';
import { RttyModem, SHIFTS, BAUDS } from '../modes/rtty/receiver.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Text');
{
  const s = sendableText('cq de n0xyz: rst 599, "ok"? 50% @home\r\nnext');
  check(s.text === 'CQ DE N0XYZ: RST 599, "OK"? 50 HOME\nNEXT', 'capitals, CR LF as a new line, figures kept');
  check(s.dropped.join('') === '%@', 'says what Baudot cannot carry');
  for (const c of ['K1ABC', 'N0XYZ', 'W1AW', 'VK4AES', '9A1AA', 'DL1SMF/P', 'EA8/G4ABC', '2E0ABC', 'K1ABC/MM']) check(looksLikeCall(c), `${c} is a callsign`);
  for (const w of ['599', '5NN', 'RST', 'TU', '73', 'QTH', 'CQ', 'DE', 'K', 'AB1', '1ABC']) check(!looksLikeCall(w), `${w} is not`);
  const words = splitCalls('CQ DE K1ABC K1ABC,\nN0XYZ 599');
  check(words.map((w) => w.text).join('') === 'CQ DE K1ABC K1ABC,\nN0XYZ 599', 'words join back into the text');
  check(words.filter((w) => w.call).map((w) => w.text).join(' ') === 'K1ABC K1ABC N0XYZ', 'callsigns marked, without the punctuation after them');
  check(callIn('K1ABC,') === 'K1ABC' && callIn('(W1AW)') === 'W1AW' && callIn('599') === '', 'the callsign in a word clicked');
  check(cleanRx('A\r\nB\x07C') === 'A\nBC', 'CR and the bell dropped from received text');
  check(cqText('N0XYZ').includes('CQ CQ CQ DE N0XYZ N0XYZ N0XYZ K') && callDeText('K1ABC', 'N0XYZ') === 'K1ABC DE N0XYZ ', 'macros');
  const long = 'x'.repeat(30) + '\n' + 'y'.repeat(30);
  check(trimText(long, 40) === 'y'.repeat(30), 'old text trimmed at a line start');
}

console.log('Log');
{
  const t0 = Date.UTC(2026, 11, 7, 18, 0, 15), t1 = t0 + 125000;
  const e = qsoEntry({ call: 'k1abc', rstSent: '599', rstRcvd: '579', timeOn: t0, now: t1, dialHz: 14080000, audioHz: 1500 });
  check(loggable(e, 'N0XYZ'), 'a QSO is a log record');
  const adif = toAdif([e], { myCall: 'N0XYZ', myGrid: 'FN42' });
  for (const f of ['<CALL:5>K1ABC', '<MODE:4>RTTY', '<RST_SENT:3>599', '<RST_RCVD:3>579', '<QSO_DATE:8>20261207', '<TIME_ON:6>180015', '<TIME_OFF:6>180220', '<FREQ:9>14.081500', '<BAND:3>20m', '<STATION_CALLSIGN:5>N0XYZ']) {
    check(adif.includes(f), `ADIF ${f}`);
  }
  check(qsoEntry({ call: 'W1AW', now: t1 }).freqHz === null && qsoEntry({ call: 'W1AW', now: t1 }).timeOn === t1, 'no dial: no frequency; no time on: now');
  check(qsoProblem({ call: '', rstSent: '599', rstRcvd: '599' }).includes('callsign') && qsoProblem({ call: 'K1ABC', rstSent: '59', rstRcvd: '599' }).includes('599') &&
    qsoProblem({ call: 'K1ABC', rstSent: '599', rstRcvd: '339' }) === '', 'checks before logging');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/rtty.mjs');
if (!existsSync(modPath)) {
  console.log(`Round trip through the modem: skipped (no ${modPath}; build it with modem/modes/rtty/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const modem = new RttyModem(m);
  let seed = 7;
  const gauss = () => {   // Box-Muller on a fixed LCG, so the test is the same every run
    const u = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) + 1) / 0x80000001;
    return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  };
  // The signal at half scale between 0.5 s and 1 s of silence, with Gaussian noise of this sigma
  // (0.25 is about 6 dB S/N in 3 kHz), fed to the receiver in 100 ms blocks.
  // from: keep only the text decoded after this many samples.
  const receive = (pcm, { sigma = 0.25, rxHz = 1500, from = 0 } = {}) => {
    const n = pcm.length + 72000;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = i - 24000;
      x[i] = (k >= 0 && k < pcm.length ? 0.5 * pcm[k] / 29000 : 0) + sigma * gauss();
    }
    modem.reset();
    modem.setFrequency(rxHz);
    let text = '', last = null;
    for (let i = 0; i < n; i += 4800) { last = modem.push(x.subarray(i, i + 4800)); if (i >= from) text += last.text; }
    return { ...last, text: cleanRx(text) };
  };
  const roundTrip = (label, cfg, sent, { txHz = 1500, ...rx } = {}) => {
    modem.configure(cfg);
    const { pcm, echo } = modem.encode(sent, txHz);
    const got = receive(pcm, rx);
    return { ...got, pcm, echo };
  };
  const base = { shift: 170, baud: 45.45, reverse: false, usos: true, afc: true, squelch: true, squelchLevel: 10 };
  const msg = 'CQ CQ DE N0XYZ N0XYZ K\nK1ABC DE N0XYZ: RST 599 5NN, QTH 73-12/A? (OK) TU $1.50 & "HI"';

  console.log('Round trip through the modem (fldigi RTTY at 48 kHz)');
  {
    const r = roundTrip('', base, msg, { txHz: 1530, rxHz: 1500 });
    const secs = r.pcm.length / 48000;
    const est = airtime(msg);
    check(Math.abs(secs - est) < 0.05, `45.45 baud, 7.5 bits a character: ${secs.toFixed(2)} s for ${msg.length} characters and the shifts, as airtime() works out (${est.toFixed(2)} s)`);
    modem.configure({ ...base, usos: false, baud: 50 });
    const plain = modem.encode(msg, 1500).pcm.length / 48000;
    check(Math.abs(plain - airtime(msg, { baud: 50, usos: false })) < 0.05, `50 baud without USOS: ${plain.toFixed(2)} s, as airtime() works out`);
    modem.configure(base);
    check(r.text.includes(msg), 'letters and figures decoded through noise, 30 Hz off the receiver');
    console.log(`        got: ${JSON.stringify(r.text.trim())}`);
    check(Math.abs(r.freq - 1530) < 3, `AFC found the signal: receiver at ${r.freq.toFixed(1)} Hz`);
    check(r.metric > 50 && r.snr > 0, `signal metric ${r.metric.toFixed(0)}, s/n ${r.snr.toFixed(0)} dB`);
    const echoed = r.echo.map((e) => e.ch).join('').replace(/\r/g, '');
    check(echoed.startsWith(msg), 'the echo lists each character sent, in order');
    check(r.echo.every((e, i) => i === 0 || e.t > r.echo[i - 1].t) && r.echo.at(-1).t <= secs, 'echo times rise and fall within the audio');
  }
  {
    const fox = 'RYRYRY THE QUICK BROWN FOX 1234567890';
    const off = roundTrip('', { ...base, afc: false }, fox, { txHz: 1530, rxHz: 1500 });
    check(!off.text.includes(fox), 'without AFC, 30 Hz off does not decode cleanly');
    const on = roundTrip('', base, fox, { txHz: 1530, rxHz: 1500 });
    check(on.text.includes(fox), 'with AFC it does');
  }
  for (const shift of SHIFTS) {
    for (const baud of BAUDS) {
      const r = roundTrip('', { ...base, shift, baud }, `TEST ${shift} HZ ${baud} BD 12345 K1ABC`, { txHz: 1700, rxHz: 1700 });
      check(r.text.includes(`TEST ${shift} HZ ${baud} BD 12345 K1ABC`), `${shift} Hz shift, ${baud} baud`);
    }
  }
  {
    const r = roundTrip('', { ...base, reverse: true }, 'REVERSE 123 OK', { rxHz: 1500 });
    check(r.text.includes('REVERSE 123 OK'), 'reverse sent and received');
    modem.configure({ ...base, reverse: true });
    const { pcm } = modem.encode('REVERSE 123 OK', 1500);
    modem.configure(base);
    check(!receive(pcm).text.includes('REVERSE 123 OK'), 'reverse sent, normal received: no copy');
  }
  {
    // Unshift on space: a sender without USOS sends "1 23" as FIGS 1 space 2 3, and a USOS
    // receiver, back in letters after the space, prints "1 WE". A USOS sender sends FIGS again.
    modem.configure({ ...base, usos: false });
    const plain = modem.encode('A1 23', 1500).pcm;
    check(receive(plain).text.includes('A1 23'), 'without USOS at both ends, figures carry on after a space');
    modem.configure({ ...base, usos: true });
    check(receive(plain).text.includes('A1 WE'), 'a USOS receiver unshifts on the space');
    check(receive(modem.encode('A1 23', 1500).pcm).text.includes('A1 23'), 'a USOS sender shifts to figures again after the space');
  }
  {
    modem.configure(base);
    // fldigi's metric starts high after a reset, while its noise average builds up: from 3 s on.
    const r = receive(new Int16Array(48000 * 10), { from: 48000 * 3 });
    check(r.text.replace(/\s/g, '') === '', `noise alone: the squelch keeps the text clear (metric ${r.metric.toFixed(0)}, squelch ${base.squelchLevel})`);
    modem.configure({ ...base, squelch: false });
    const r2 = receive(new Int16Array(48000 * 10), { from: 48000 * 3 });
    check(r2.text.replace(/\s/g, '').length > 5, `squelch off: noise prints (${r2.text.replace(/\s/g, '').length} characters)`);
  }
  {
    // Streaming TX (the panel's TxFeeder, as it runs during a transmission): text typed in
    // pieces, with the typist behind in between (the box empty: fldigi's LTRS idle fills the
    // gap), letters and figures across the joins, then the box empty for good: CR LF and the end.
    console.log('Streaming TX');
    for (const cfg of [base, { ...base, baud: 50, shift: 425 }]) {
      modem.configure(cfg);
      const typed = ['K1ABC ', '', '', 'DE ', 'N0X', 'YZ ', '', 'RST ', '5', '99 ', '', '', '73 ', 'TU\n'];
      let t = 0;
      modem.txStart(1500);
      const feeder = new TxFeeder({
        take: () => typed.shift() ?? '',
        encode: async (text, { finish }) => modem.txAdd(text, { minSamples: text ? 0 : 0.25 * 48000, finish }),
        idleHoldMs: 1000, now: () => t,
      });
      const pieces = [await feeder.first()];
      for (let next; (next = await feeder.more()) !== null; t += 100) pieces.push(next);
      const pcm = new Int16Array(pieces.reduce((n, p) => n + p.length, 0));
      pieces.reduce((o, p) => { pcm.set(p, o); return o + p.length; }, 0);
      const want = 'K1ABC DE N0XYZ RST 599 73 TU\n';
      const got = receive(pcm, { sigma: 0.1 });
      check(got.text.includes(want), `${cfg.baud} Bd, ${cfg.shift} Hz: ${pieces.length} pieces with idle gaps (${(pcm.length / 48000).toFixed(1)} s) decode as one transmission: ${JSON.stringify(got.text.trim())}`);
      const ats = feeder.pending.map((p) => p.at);
      check(ats.length === want.length && ats.every((a, i) => i === 0 || a > ats[i - 1]) && ats.at(-1) < pcm.length, 'each character\'s start is in order, within the audio');
      check(feeder.due(ats[6]) === 'K1ABC D' && feeder.unsent() === want.slice(7), 'the echo shows what has started; the rest is unsent');
    }
    modem.configure(base);
  }
  modem.delete();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
