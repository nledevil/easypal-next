// Node check of the wasm build:
//   node roundtrip.mjs <hamdrm.mjs> <picture> <native-tx.wav> <out-dir>
// 1. decodes a WAV made by the native encoder, 2. encodes the picture in wasm and writes a WAV.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [modPath, picPath, nativeWav, outDir] = process.argv.slice(2);
const { default: createHamdrm } = await import(pathToFileURL(modPath).href);
const m = await createHamdrm();
mkdirSync(outDir, { recursive: true });

function readWav16(path) {
  const b = readFileSync(path);
  let pos = 12, ch = 1;
  while (pos + 8 <= b.length) {
    const id = b.toString('ascii', pos, pos + 4), len = b.readUInt32LE(pos + 4);
    if (id === 'fmt ') ch = b.readUInt16LE(pos + 10);
    if (id === 'data') {
      const n = len / 2 / ch, out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = b.readInt16LE(pos + 8 + i * 2 * ch) / 32768;
      return out;
    }
    pos += 8 + len + (len & 1);
  }
  throw new Error('no data chunk');
}

function writeWav16(path, pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length * 2, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length * 2, 40);
  writeFileSync(path, Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]));
}

// 1. Decode the native encoder's WAV in wasm.
const samples = readWav16(nativeWav);
const rx = new m.Receiver();
let got = null;
rx.setCallbacks(f => { got = f; }, s => { if (s.trim()) console.log('  status:', s); });
const t0 = performance.now();
for (let i = 0; i < samples.length; i += 4800) rx.push(samples.subarray(i, i + 4800));
rx.push(new Float32Array(m.sampleRate * 3));
const ms = performance.now() - t0;
const orig = readFileSync(picPath);
if (!got) { console.log('DECODE FAIL: no file'); process.exit(1); }
writeFileSync(join(outDir, 'wasm-rx-' + got.name), got.data);
const same = Buffer.compare(Buffer.from(got.data), orig) === 0;
console.log(`decode: ${got.name} from ${got.callsign}, ${got.data.length} bytes, ${same ? 'IDENTICAL' : 'DIFFERENT'}; ` +
            `${(samples.length / m.sampleRate).toFixed(1)} s of audio in ${(ms / 1000).toFixed(2)} s`);

// 2. Encode in wasm.
const t1 = performance.now();
const pcm = m.encode(orig, basename(picPath), { mode: 1, qam: 1, bandwidth: 1, callsign: 'WASM1' });
writeWav16(join(outDir, 'wasm-tx.wav'), pcm, m.sampleRate);
console.log(`encode: ${(pcm.length / m.sampleRate).toFixed(1)} s of audio in ${((performance.now() - t1) / 1000).toFixed(2)} s`);
process.exit(same ? 0 : 1);
