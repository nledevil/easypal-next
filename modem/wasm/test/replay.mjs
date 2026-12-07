// Replay RX through the WebAssembly build, in memory:  node replay.mjs <hamdrm.mjs>
// Plays noise, a transmission and more noise into a receiver as live audio, with the page's
// recorder keeping the reception (web/modes/easypal/rx-recorder.js), then decodes the recording again with a
// fresh receiver, as the worker's Replay RX does.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const [modPath] = process.argv.slice(2);
const m = await (await import(pathToFileURL(modPath).href)).default();
const { RxRecorder, int16ToFloat } = await import(
  pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '../../../web/modes/easypal/rx-recorder.js')).href);
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const same = (a, b) => a && a.length === b.length && a.every((v, i) => v === b[i]);

const sr = m.sampleRate;
const original = new Uint8Array(3000).map((_, i) => (i * 7919 + 13) & 255);
const name = m.stampedFileName('replay.bin');
const { pcm } = m.encodeTx(original, name, { mode: 1, qam: 1, bandwidth: 1, callsign: 'REPLAY' });
let seed = 1;
const noise = (n) => new Float32Array(n).map(() => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 0.02);
const live = new Float32Array(sr * 20 + pcm.length);
live.set(noise(sr * 10), 0);
live.set(int16ToFloat(pcm).map((v, i) => v + ((i * 2654435761) % 1000 - 500) * 0.00002), sr * 10);
live.set(noise(sr * 10), sr * 10 + pcm.length);

console.log(`Replay RX with ${name}: ${(pcm.length / sr).toFixed(1)} s on air, 10 s of noise either side`);
{
  const recorder = new RxRecorder({ sampleRate: sr });
  let rx = new m.Receiver();
  let got = null;
  rx.setCallbacks((f) => { got = f; }, () => {});
  for (let i = 0; i < live.length; i += 4800) {   // the worklet's block size
    const block = live.subarray(i, i + 4800);
    rx.push(block);
    recorder.push(block, rx.frameSync());
  }
  check(same(got?.data, original), 'received live');
  check(!recorder.active && recorder.last, 'the recording ended after the transmission');
  const secs = recorder.lastSeconds, onAir = pcm.length / sr;
  console.log(`       kept ${secs.toFixed(1)} s for ${onAir.toFixed(1)} s on air`);
  check(secs > onAir && secs < onAir + 15, 'it holds the transmission and not much else');

  rx.delete();   // QSSTV's receiver keeps global state: one at a time
  rx = new m.Receiver();
  got = null;
  rx.setCallbacks((f) => { got = f; }, () => {});
  const rec = recorder.last;
  for (let i = 0; i < rec.length; i += 4800) rx.push(int16ToFloat(rec.subarray(i, i + 4800)));
  rx.push(new Float32Array(sr * 3));
  check(same(got?.data, original) && got.name === name && got.callsign === 'REPLAY', 'the replay decodes the same file');
  rx.delete();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
