// BSR/FIX and Reed-Solomon through the WebAssembly build, in memory:
//   node bsr.mjs <hamdrm.mjs> <file>
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

const [modPath, filePath] = process.argv.slice(2);
const m = await (await import(pathToFileURL(modPath).href)).default();
const original = new Uint8Array(readFileSync(filePath));
const name = m.stampedFileName(basename(filePath));
const opts = { mode: 1, qam: 1, bandwidth: 1, interleave: 1, callsign: 'WASM1' };
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const same = (a, b) => a && a.length === b.length && a.every((v, i) => v === b[i]);

function play(rx, pcm, cutFrom = -1, cutTo = -1) {
  const sr = m.sampleRate;
  for (let i = 0; i < pcm.length; i += 4800) {
    const n = Math.min(4800, pcm.length - i), f = new Float32Array(n);
    for (let k = 0; k < n; k++) { const t = (i + k) / sr; f[k] = t >= cutFrom && t < cutTo ? 0 : pcm[i + k] / 32768; }
    rx.push(f);
  }
  rx.push(new Float32Array(sr * 3));
}

console.log(`BSR/FIX with ${name} (${original.length} bytes)`);
{
  const { pcm, transportId } = m.encodeTx(original, name, opts);
  const rx = new m.Receiver();
  let got = null; const bsrs = [];
  rx.setCallbacks((f) => { got = f; }, () => {});
  rx.setBsrCallback((b) => bsrs.push(b));
  const len = pcm.length / m.sampleRate;
  play(rx, pcm, len * 0.4, len * 0.55);
  check(!got, 'damaged transmission does not complete');
  const mine = rx.incompleteFiles().find((f) => f.transportId === transportId);
  check(!!mine, 'incompleteFiles() lists it');
  console.log(`       ${mine.name}: ${mine.received} of ${mine.total} segments, from ${mine.callsign}`);
  const bsr = rx.makeBsr(transportId, true);
  check(bsr && bsr.length > 0, 'makeBsr gives a bsr.bin');
  const bsrTx = m.encodeTx(bsr, 'bsr.bin', { ...mine.mode, callsign: 'WASM2' });
  play(rx, bsrTx.pcm);
  check(bsrs.length === 1 && bsrs[0].transportId === transportId && bsrs[0].segments.length === mine.total - mine.received,
    `BSR received over the air (${bsrs[0]?.segments.length} segments, from ${bsrs[0]?.callsign})`);
  const bm = bsrs[0]?.mode;
  check(bm && ['mode', 'qam', 'bandwidth', 'interleave', 'protection'].every((k) => bm[k] === mine.mode[k]),
    `BSR names the mode the file arrived in (${JSON.stringify(bm)})`);
  const fix = m.encodeTx(original, name, { ...opts, segments: Array.from(bsrs[0].segments) });
  console.log(`       FIX ${(fix.pcm.length / m.sampleRate).toFixed(1)} s vs full ${len.toFixed(1)} s; same transport: ${fix.transportId === transportId}`);
  play(rx, fix.pcm);
  check(same(got?.data, original), 'after the FIX the file is complete and byte-identical');
  rx.delete();
}

{
  // EasyPal's "BSR Mode User Select" sends the FIX in the sender's own TX mode. Segments are cut to
  // fit the mode, so the FIX must use the segment size the BSR names to send the same bytes.
  const { pcm, transportId } = m.encodeTx(original, name, opts);
  const rx = new m.Receiver();
  let got = null, req = null;
  rx.setCallbacks((f) => { got = f; }, () => {});
  rx.setBsrCallback((b) => { req = b; });
  const len = pcm.length / m.sampleRate;
  play(rx, pcm, len * 0.4, len * 0.55);
  play(rx, m.encodeTx(rx.makeBsr(transportId, true), 'bsr.bin', { ...opts, callsign: 'WASM2' }).pcm);
  check(req?.segmentSize > 0, `BSR names the segment size (${req?.segmentSize} bytes)`);
  const fix = m.encodeTx(original, name, { mode: 2, qam: 0, bandwidth: 0, interleave: 0, callsign: 'WASM1', segments: Array.from(req.segments), segmentSize: req.segmentSize });
  play(rx, fix.pcm);
  check(same(got?.data, original), `a FIX in E/4-QAM/2.3 kHz with those segments completes a file sent in B/16-QAM (${(fix.pcm.length / m.sampleRate).toFixed(1)} s)`);
  rx.delete();
}

{
  const { pcm } = m.encodeTx(original, name, { ...opts, reedSolomon: 2 });
  const rx = new m.Receiver();
  let got = null;
  rx.setCallbacks((f) => { got = f; }, () => {});
  const len = pcm.length / m.sampleRate;
  play(rx, pcm, len * 0.3, len * 0.48);
  console.log(`RS2: ${len.toFixed(1)} s, 18% silenced -> ${got?.name ?? 'nothing'}`);
  check(same(got?.data, original), 'file rebuilt byte-identical');
  rx.delete();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
