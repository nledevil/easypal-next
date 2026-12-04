// Text messages (.chat, .txt) come out of the receiver as files:  node text.mjs <hamdrm.mjs>
// QSSTV only raised a "display text" event for them; the patched source decoder delivers them too.
import { pathToFileURL } from 'node:url';

const { default: createHamdrm } = await import(pathToFileURL(process.argv[2]).href);
const m = await createHamdrm();
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const same = (a, b) => a && a.length === b.length && a.every((v, i) => v === b[i]);

const cases = [
  ['Thu-03-Dec-2026-21-04-07-chat.chat', 'de N0CALL\r\nHello from EasyPal Next\r\nUR pic 5/9, 73\r\n'],
  ['notes.txt', 'de N0CALL\r\nhi\r\n'],
];
for (const [name, text] of cases) {
  const bytes = new TextEncoder().encode(text);
  const { pcm } = m.encodeTx(bytes, name, { mode: 1, qam: 1, bandwidth: 1, interleave: 1, protection: 0, callsign: 'N0CALL', reedSolomon: 0 });
  const rx = new m.Receiver();
  const got = [];
  rx.setCallbacks((f) => got.push(f), () => {});
  const f = new Float32Array(pcm.length + 48000 * 3);
  for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
  for (let i = 0; i < f.length; i += 4800) rx.push(f.slice(i, i + 4800));
  check(got.length === 1 && got[0].name === name && same(got[0].data, bytes) && got[0].callsign === 'N0CALL',
    `${name}: delivered once, byte-identical, from ${got[0]?.callsign} (${(pcm.length / m.sampleRate).toFixed(1)} s on air)`);
  rx.delete();
}
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
