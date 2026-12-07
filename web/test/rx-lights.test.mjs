// EasyPal's receive lamps:  node web/test/rx-lights.test.mjs [path/to/hamdrm.mjs]
// Checks the lamp logic on made-up receiver states, then, if the wasm modem has been built
// (modem/build-wasm, or the path given), runs a clean signal through the real receiver and checks
// that every lamp goes green. Without a build that part is skipped: CI's web tests run before the
// modem is built, and its build job runs this file again with the modem.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { InputLevel, lampStates, LAMPS } from '../modes/easypal/rx-lights.js';
import { int16ToFloat } from '../modes/easypal/rx-recorder.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const states = (stats) => Object.fromEntries(Object.entries(lampStates(stats)).map(([k, v]) => [k, v.state]));
const row = (s) => LAMPS.map((l) => s[l.id]).join(' ');

console.log('Lamp logic');
{
  check(row(states(null)) === 'idle idle idle idle idle', 'nothing heard: all grey');
  const level = { rms: 0.1, peak: 0.5, clipped: 0 };
  const rx = (timeSync, frameSync, fac, msc) => ({ timeSync, frameSync, fac, msc });
  check(row(states({ level, rx: rx(false, false, -1, 0) })) === 'good idle idle idle idle', 'audio but no signal: only IO');
  check(row(states({ level, rx: rx(true, false, -1, 0) })) === 'good good idle idle idle', 'time sync');
  check(row(states({ level, rx: rx(true, true, 0, 1) })) === 'good good good warn idle', 'FAC checksum failing: amber, and MSC waits for it');
  check(row(states({ level, rx: rx(true, true, 1, 0) })) === 'good good good good warn', 'MSC checksum failing: amber');
  check(row(states({ level, rx: rx(true, true, 1, 1) })) === 'good good good good good', 'all decoding');
  check(states({ level, rx: rx(true, true, 1, 2) }).msc === 'good', 'a repeated segment still decodes');
  check(states({ level, rx: rx(true, true, 1, -1) }).msc === 'idle', 'MSC grey while no packet has been tried');
  check(row(states({ level, rx: rx(false, true, 1, 1) })) === 'good idle idle idle idle',
    'stale FAC/MSC flags do not light without time sync');
  check(states({ level: { rms: 0.0001, peak: 0.001, clipped: 0 } }).io === 'warn', 'silent input: IO amber');
  check(states({ level: { rms: 0.3, peak: 1, clipped: 50 } }).io === 'bad', 'clipping input: IO red');
  check(states({ level: { rms: 0.3, peak: 1, clipped: 1 } }).io === 'good', 'one full-scale sample is not clipping');

  const m = new InputLevel();
  check(m.read() === null, 'level: nothing pushed, nothing to read');
  m.push(new Float32Array([0.5, -0.5, 0.5, -0.5]));
  const r = m.read();
  check(Math.abs(r.rms - 0.5) < 1e-6 && r.peak === 0.5 && r.clipped === 0, 'level: RMS and peak of a block');
  check(m.read() === null, 'level: each read starts a new window');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/hamdrm.mjs');
if (!existsSync(modPath)) {
  console.log(`Real receiver: skipped (no ${modPath}; build the modem to run it)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const sr = m.sampleRate;
  const data = new Uint8Array(2000).map((_, i) => (i * 7919 + 13) & 255);
  // The self-test's settings: mode B, 16-QAM, 2.5 kHz.
  const { pcm } = m.encodeTx(data, 'lamps.bin', { mode: 1, qam: 1, bandwidth: 1, callsign: 'LAMPS' });
  let seed = 1;
  const noise = (n) => new Float32Array(n).map(() => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 0.02);
  console.log(`Real receiver: ${(pcm.length / sr).toFixed(1)} s of clean signal between 5 s of noise`);
  const rx = new m.Receiver();
  let got = null;
  rx.setCallbacks((f) => { got = f; }, () => {});
  const level = new InputLevel();
  const seen = { before: new Set(), during: Object.fromEntries(LAMPS.map((l) => [l.id, new Set()])) };
  // As the worker does: push 100 ms blocks, and read the lamps every few of them.
  const feed = (audio, onRead) => {
    for (let i = 0; i < audio.length; i += 4800) {
      const block = audio.subarray(i, i + 4800);
      rx.push(block);
      level.push(block);
      if ((i / 4800) % 2 === 1) onRead(lampStates({ rx: rx.state(), level: level.read() }));
    }
  };
  feed(noise(sr * 5), (s) => { for (const l of LAMPS) if (l.id !== 'io') seen.before.add(s[l.id].state); });
  check(seen.before.size === 1 && seen.before.has('idle'), `noise alone: Time to MSC stay grey (${[...seen.before]})`);
  feed(int16ToFloat(pcm), (s) => { for (const l of LAMPS) seen.during[l.id].add(s[l.id].state); });
  feed(noise(sr * 5), () => {});
  for (const l of LAMPS) check(seen.during[l.id].has('good'), `${l.label} goes green on the signal (${[...seen.during[l.id]]})`);
  check(!seen.during.fac.has('warn') && !seen.during.msc.has('warn') && !seen.during.io.has('bad'),
    'a clean signal never shows a failing checksum or clipping');
  check(got && got.data.length === data.length && got.data.every((b, i) => b === data[i]), 'and the file arrives intact');
  rx.delete();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
