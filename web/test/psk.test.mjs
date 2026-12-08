// The PSK mode:  node web/test/psk.test.mjs [path/to/psk.mjs]
// Checks callsign spotting and the log entry, then, if fldigi's PSK modem has been built
// (modem/build-wasm/psk.mjs, or the path given), sends text through it and decodes it back at
// 48 kHz, the way psk-worker.js does (psk-core.js): clean, with noise, off frequency, and with a
// strong signal found by a waterfall click 15 Hz away. Without a build that part is skipped: CI's
// first test job runs before the modems are built, and its build job runs this file again.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PskRx, encodePsk, pcmToFloat, isCallsign, splitCalls, pskLogEntry, checkQso, cleanRx, SUBMODES } from '../modes/psk/psk-core.js';
import { toAdif } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Callsigns in received text');
{
  for (const c of ['K1ABC', 'N0XYZ', 'W1AW', 'k1abc', 'VE3/K1ABC', 'K1ABC/P', '9A1A', 'E71A', 'DL2ABC', 'G4XYZ']) check(isCallsign(c), `${c} is a callsign`);
  for (const w of ['599', 'FN42', 'FN42AB', 'de', 'pse', 'CQ', 'QTH', 'TNX', '73', 'K1', '1ABC', 'ABC']) check(!isCallsign(w), `${w} isn't`);
  const parts = splitCalls('cq cq de K1ABC k1abc pse k\nN0XYZ: 599');
  check(parts.map((p) => p.text).join('') === 'cq cq de K1ABC k1abc pse k\nN0XYZ: 599', 'split text joins back');
  check(JSON.stringify(parts.filter((p) => p.call).map((p) => p.call)) === '["K1ABC","K1ABC","N0XYZ"]', 'finds K1ABC twice and N0XYZ, in capitals');
  check(cleanRx('a\r\nb\x07c\x08\td') === 'a\nbc\x08\td', 'CR and bell dropped; new line, backspace and tab kept');
}

console.log('Log entry and ADIF');
{
  check(checkQso({ call: '', rstSent: '599', rstRcvd: '599' }) !== '', 'a QSO needs a call');
  check(checkQso({ call: 'K1ABC', rstSent: '599', rstRcvd: '59' }) === '', 'RST 599 and 59 are fine');
  check(checkQso({ call: 'K1ABC', rstSent: '-12', rstRcvd: '599' }) !== '', 'a dB report is not an RST');
  const on = Date.UTC(2026, 11, 7, 18, 0, 0), off = Date.UTC(2026, 11, 7, 18, 9, 30);
  const e = pskLogEntry({ call: 'k1abc', rstSent: '599', rstRcvd: '579', submode: 'psk63', freqHz: 14071500, timeOn: on, time: off });
  check(e.callsign === 'K1ABC' && e.adifMode === 'PSK' && e.adifSubmode === 'PSK63' && e.dir === 'qso', 'call in capitals, MODE PSK, SUBMODE PSK63');
  const adif = toAdif([e], { myCall: 'N0XYZ', myGrid: 'FN42' });
  for (const f of ['<CALL:5>K1ABC', '<MODE:3>PSK', '<SUBMODE:5>PSK63', '<RST_SENT:3>599', '<RST_RCVD:3>579', '<QSO_DATE:8>20261207', '<TIME_ON:6>180000', '<TIME_OFF:6>180930', '<FREQ:9>14.071500', '<BAND:3>20m']) {
    check(adif.includes(f), `ADIF has ${f}`);
  }
  check(toAdif([pskLogEntry({ call: 'W1AW', submode: 'psk31' })], { myCall: 'N0XYZ' }).includes('<SUBMODE:5>PSK31'), 'PSK31 is SUBMODE PSK31');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/psk.mjs');
if (!existsSync(modPath)) {
  console.log(`Modem round trip: skipped (no ${modPath}; build it with modem/modes/psk/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const SR = m.sampleRate;
  let seed = 12345;
  const uniform = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(uniform() + 1e-12)) * Math.cos(2 * Math.PI * uniform());

  // The transmission as the sound card would hear it: 1 s of quiet before and 2 s after, white
  // noise for an SNR in 2500 Hz, at a level like a radio's audio. Pushed in 100 ms blocks, as the
  // capture worklet does. clickAt: seconds in, a waterfall click at that frequency (fldigi's search).
  function receive({ text, submode, txHz, rxHz, snr = null, click = null, afc = true }) {
    const { pcm, starts, seconds } = encodePsk(m, text, submode, txHz);
    const tx = pcmToFloat(pcm);
    let p = 0; for (const v of tx) p += v * v; p /= tx.length;
    const sigma = snr == null ? 0 : Math.sqrt((p / 10 ** (snr / 10)) * (SR / 2) / 2500);
    const audio = new Float32Array(tx.length + SR * 3);
    audio.set(tx, SR);
    for (let i = 0; i < audio.length; i++) audio[i] = 0.25 * (audio[i] + sigma * gauss());
    const rx = new PskRx(m, { submode, hz: rxHz, afc });
    let out = '';
    for (let i = 0; i < audio.length; i += SR / 10) {
      if (click && i === Math.round(click.at * SR)) rx.tune(click.hz, true);
      out += rx.push(audio.subarray(i, i + SR / 10));
    }
    const stats = rx.stats();
    rx.delete();
    return { out, stats, seconds, starts };
  }

  const text = 'CQ CQ de K1ABC K1ABC pse k\nthe quick brown fox 0123456789 /?.\n';
  console.log(`Modem round trip (${modPath})`);
  {
    const { pcm, starts, seconds } = encodePsk(m, text, 'psk31', 1500);
    let peak = 0; for (const v of pcm) peak = Math.max(peak, Math.abs(v));
    check(peak > 20000 && peak <= 29000, `PSK31 audio peaks at ${peak} (of 32767)`);
    check(seconds > 10 && seconds < 20, `PSK31: ${text.length} characters take ${seconds.toFixed(1)} s`);
    check(starts.length === text.length && starts.every((s, i) => i === 0 || s > starts[i - 1]), 'each character has a start, in order');
    check(starts[0] > 0.9 * SR && starts[0] < 1.2 * SR, `the preamble (32 reversals) takes ${(starts[0] / SR).toFixed(2)} s`);
    const r63 = encodePsk(m, text, 'psk63', 1500);
    check(Math.abs(r63.seconds / seconds - 0.5) < 0.08, `PSK63 takes about half as long (${r63.seconds.toFixed(1)} s)`);
    const u = encodePsk(m, 'Grüße\n', 'psk31', 1500);
    check(u.starts.length === 6 && u.starts.every((s) => s >= 0), 'UTF-8 text: a start for each character');
  }
  for (const id of Object.keys(SUBMODES)) {
    const r = receive({ text, submode: id, txHz: 1500, rxHz: 1500 });
    check(r.out.includes(text), `${SUBMODES[id].name} clean: decoded "${r.out.replace(/\n/g, '⏎')}"`);
  }
  for (const [id, snr] of [['psk31', -8], ['psk63', -5], ['psk125', 0]]) {
    const r = receive({ text, submode: id, txHz: 1500, rxHz: 1500, snr });
    check(r.out.includes(text), `${SUBMODES[id].name} at ${snr} dB SNR (2500 Hz): decoded "${r.out.replace(/\n/g, '⏎')}"`);
  }
  {
    const r = receive({ text, submode: 'psk31', txHz: 1504, rxHz: 1500, snr: 0 });
    check(r.out.includes(text) && Math.abs(r.stats.hz - 1504) < 1.5, `PSK31 4 Hz off, 0 dB: AFC pulls in to ${r.stats.hz} Hz and decodes`);
    const r2 = receive({ text, submode: 'psk63', txHz: 1693, rxHz: 1700, snr: 0 });
    check(r2.out.includes(text) && Math.abs(r2.stats.hz - 1693) < 1.5, `PSK63 7 Hz off, 0 dB: AFC pulls in to ${r2.stats.hz} Hz and decodes`);
    const r3 = receive({ text, submode: 'psk31', txHz: 1500, rxHz: 1500, snr: 0, afc: false });
    check(r3.out.includes(text) && r3.stats.hz === 1500, 'AFC off: the receiver stays put');
  }
  {
    // A strong signal 15 Hz from the click: fldigi's search finds it (and with AFC alone, PSK31 doesn't pull in that far).
    const r = receive({ text: 'x'.repeat(30) + text, submode: 'psk31', txHz: 1515, rxHz: 900, snr: 15, click: { at: 3, hz: 1500 } });
    check(r.out.includes(text) && Math.abs(r.stats.hz - 1515) < 1.5, `a click 15 Hz away finds the signal (${r.stats.hz} Hz) and decodes it`);
  }
  {
    const r = receive({ text, submode: 'psk31', txHz: 1500, rxHz: 1500, snr: 10 });
    check(r.stats.snr != null && r.stats.snr > 15, `fldigi's S/N reading for a 10 dB (in 2500 Hz) signal: ${r.stats.status}`);
    const quiet = receive({ text: '', submode: 'psk31', txHz: 1500, rxHz: 2200, snr: 0 });
    check(!quiet.stats.dcd, 'noise only, with the squelch on: squelch closed');
  }
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
