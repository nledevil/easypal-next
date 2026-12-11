// EasyPal receive, against hostile transmissions and overlapping work (issue #26):
//   node web/test/easypal-rx.test.mjs [path/to/hamdrm.mjs]
// The file waiters run anywhere. The rest needs the wasm modem (modem/build-wasm, or the path
// given) and is skipped without it, as in rx-lights.test.mjs.
import { existsSync } from 'node:fs';
import { register } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FileWaiters } from '../modes/easypal/file-waiters.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('Waiting for a file (A6: timed-out waiters are removed)');
{
  const w = new FileWaiters();
  const results = [];
  for (let i = 0; i < 5; i++) w.next(10).catch((e) => results.push(e.message));
  check(w.size === 5, 'five waiting');
  await sleep(30);
  check(results.length === 5 && results.every((m) => m === 'no file decoded'), 'each times out');
  check(w.size === 0, 'and is removed when it does');
  let late = 0;
  const p = w.next(1000).then(() => late++);
  w.deliver({ name: 'a.jp2', source: 'air' });
  await p;
  check(late === 1 && w.size === 0, 'a file settles a live waiter, once');
  const rec = w.next(1000, 'recording');
  let fromAir = null;
  rec.then((f) => { fromAir = f; });
  w.deliver({ name: 'b.jp2', source: 'air' });
  await sleep(0);
  check(fromAir === null && w.size === 1, 'a waiter for a recording ignores files off the air');
  w.deliver({ name: 'c.jp2', source: 'recording' });
  check((await rec).name === 'c.jp2' && w.size === 0, '...and takes the recording\'s');
  const c = w.next(1000);
  c.cancel();
  check(await c.then(() => false, (e) => e.message === 'cancelled') && w.size === 0, 'cancel() settles and removes it');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/hamdrm.mjs');
if (!existsSync(modPath)) {
  console.log(`Modem parts: skipped (no ${modPath}; build the modem to run them)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const sr = m.sampleRate;
  const opts = { mode: 1, qam: 1, bandwidth: 1, interleave: 1, callsign: 'K1ABC' };
  const toFloat = (pcm) => Float32Array.from(pcm, (v) => v / 32768);
  const play = (rx, pcm) => {
    const f = toFloat(pcm);
    for (let i = 0; i < f.length; i += 4800) rx.push(f.subarray(i, i + 4800));
    rx.push(new Float32Array(sr * 3));
  };
  const enc = (text) => new TextEncoder().encode(text);

  console.log('Received BSRs (A1: ranges are bounded)');
  {
    const receive = (text) => {
      const rx = new m.Receiver();
      const out = { bsrs: [], status: [] };
      rx.setCallbacks(() => {}, (s) => out.status.push(s));
      rx.setBsrCallback((b) => out.bsrs.push(b));
      const t0 = Date.now();
      play(rx, m.encodeTx(enc(text), 'bsr.bin', opts).pcm);
      out.ms = Date.now() - t0;
      rx.delete();
      return out;
    };
    let r = receive('4242\nH_OK\n116\n3\n-1\n7\n12\n-99\n261209120000-photo.jp2\n10110\n');
    check(r.bsrs.length === 1 && same(Array.from(r.bsrs[0].segments), [3, 4, 5, 6, 7, 12]) && r.bsrs[0].segmentSize === 116
      && r.bsrs[0].fileName === '261209120000-photo.jp2', `a normal BSR: segments ${r.bsrs[0] && Array.from(r.bsrs[0].segments)}`);
    // Codex's example: "0, -1, 2147483647" asked for two billion segments.
    r = receive('4242\nH_OK\n116\n0\n-1\n2147483647\n-99\n');
    check(r.bsrs.length === 0 && r.status.some((s) => /could not be read/.test(s)), `0..2147483647 is refused (${r.ms} ms)`);
    r = receive('4242\nH_OK\n116\n0\n-1\n40000\n-99\n');
    check(r.bsrs.length === 0, 'a segment past 32767 is refused');
    r = receive('4242\nH_OK\n116\n9\n-1\n3\n-5\n-99\n');
    check(r.bsrs.length === 0, 'a range going down, or another negative number, is refused');
    r = receive('4242\nH_OK\n116\n0\n-1\n32767\n-99\n');
    check(r.bsrs.length === 1 && r.bsrs[0].segments.length === 32768, 'the whole range 0..32767 is still allowed');
    r = receive(`4242\nH_OK\n116\n${Array.from({ length: 40 }, (_, i) => i * 2).join('\n')}\n-99\n../../evil\n`);
    check(r.bsrs.length === 1 && r.bsrs[0].fileName === 'evil', `the file name it names is a plain name (${r.bsrs[0]?.fileName})`);
  }

  console.log('Received file names (A3: a safe base name)');
  {
    const cases = [['../victim', 'victim'], ['/etc/passwd', 'passwd'], ['..\\..\\x.jp2', 'x.jp2'], ['a/../../b.txt', 'b.txt'],
      ['..', 'unnamed'], ['.', 'unnamed'], ['', 'unnamed'], ['dir/', 'unnamed'], ['C:evil.jp2', 'C_evil.jp2'],
      ['ti\u0001me\nout.jp2', 'timeout.jp2'], ['261209120000-photo.jp2', '261209120000-photo.jp2'], ['de_K1ABC-3-pic.jp2', 'de_K1ABC-3-pic.jp2'],
      ['.de_K1ABC-1-a.jpg', '.de_K1ABC-1-a.jpg']];
    for (const [from, to] of cases) check(m.safeFileName(from) === to, `${JSON.stringify(from)} -> ${JSON.stringify(m.safeFileName(from))}`);
    const long = m.safeFileName('x'.repeat(300) + '.jp2');
    check(long.length === 200 && long.endsWith('.jp2'), 'a long name is cut to 200 characters, the extension kept');
    // Over the air. The encoder keeps only the part after the last "/", but a "\" or a control
    // character goes out as it is: the receiver saves (and names) the file by its safe name.
    const rx = new m.Receiver();
    const got = [];
    rx.setCallbacks((f) => got.push(f), () => {});
    const data = enc('hello\r\n');
    play(rx, m.encodeTx(data, '..\\..\\C:esc\u0001ape.txt', opts).pcm);
    check(got.length === 1 && got[0].name === 'C_escape.txt' && same(got[0].data, data), `sent as "..\\..\\C:esc^Aape.txt", saved as ${JSON.stringify(got[0]?.name)}`);
    rx.delete();
  }

  console.log('JPEG 2000 (A4: the size a picture claims is checked before decoding)');
  {
    const w = 32, h = 24;
    const rgba = new Uint8Array(w * h * 4).map((_, i) => (i * 37) & 255);
    const jp2 = m.encodeJp2(rgba, w, h, 4000);
    const img = m.decodeJp2(jp2);
    check(img && img.width === w && img.height === h, 'a normal picture decodes');
    // Claim another size: the SIZ marker (Xsiz, Ysiz, one tile as big) and the jp2 ihdr box.
    const resize = (src, W, H) => {
      const b = src.slice();
      const v = new DataView(b.buffer);
      const siz = b.findIndex((x, i) => x === 0xff && b[i + 1] === 0x51);
      v.setUint32(siz + 6, W); v.setUint32(siz + 10, H); v.setUint32(siz + 22, W); v.setUint32(siz + 26, H);
      const ihdr = b.findIndex((x, i) => x === 0x69 && b[i + 1] === 0x68 && b[i + 2] === 0x64 && b[i + 3] === 0x72);
      v.setUint32(ihdr + 4, H); v.setUint32(ihdr + 8, W);
      return b;
    };
    for (const [W, H] of [[60000, 60000], [40000, 30000], [8193, 16], [4000, 3000]]) {
      const t0 = Date.now();
      let out;
      try { out = m.decodeJp2(resize(jp2, W, H)); } catch (e) { out = e; }
      check(out === null && Date.now() - t0 < 2000, `${W}×${H} (${((W * H) / 1e6).toFixed(0)} MP) is refused, in ${Date.now() - t0} ms`);
    }
    check(same(m.decodeJp2(jp2).data, img.data), 'and the decoder still works after');
  }

  console.log('Hybrid downloads that overlap (A2)');
  {
    const server = { host: 'ftp.example.org', user: 'hybrid', password: 'pw', directory: 'k1abc' };
    const names = [m.hybridFileName('K1ABC', 1, 'first.jp2'), m.hybridFileName('K1ABC', 2, 'second.jp2')];
    const rx = new m.Receiver();
    rx.setHybridEnabled(true);
    const reqs = [], got = [];
    rx.setCallbacks((f) => got.push(f), () => {});
    rx.setHybridCallback((r) => reqs.push(r));
    // Both announcements arrive before either download finishes.
    for (const n of names) play(rx, m.encodeHybrid(n, server, 'K1ABC').pcm);
    check(reqs.length === 2 && reqs[0].remoteName === names[0] && reqs[1].remoteName === names[1] && reqs[0].id !== reqs[1].id,
      `two requests, each with its own id (${reqs.map((r) => r.id)})`);
    const bytes = [enc('the first picture'), enc('the second picture, longer')];
    // The second download finishes first.
    rx.finishHybridDownload(reqs[1].id, bytes[1]);
    rx.finishHybridDownload(reqs[0].id, bytes[0]);
    const byName = Object.fromEntries(got.map((f) => [f.name, f.data]));
    check(got.length === 2 && same(byName[names[0]], bytes[0]) && same(byName[names[1]], bytes[1]),
      `each file saved under its own name: ${got.map((f) => `${f.name} ${f.data.length} B`).join(', ')}`);
    rx.finishHybridDownload(reqs[0].id, bytes[1]);
    check(got.length === 2, 'finishing a download twice does nothing');
    rx.delete();
    // The older call, without an id, finishes the oldest download still open.
    const rx2 = new m.Receiver();
    rx2.setHybridEnabled(true);
    const got2 = [], reqs2 = [];
    rx2.setCallbacks((f) => got2.push(f), () => {});
    rx2.setHybridCallback((r) => reqs2.push(r));
    for (const n of names) play(rx2, m.encodeHybrid(n, server, 'K1ABC').pcm);
    rx2.hybridDownloadFinished(bytes[0]);
    rx2.hybridDownloadFinished(null);   // the second failed
    check(got2.length === 1 && got2[0].name === names[0] && same(got2[0].data, bytes[0]), 'hybridDownloadFinished(bytes): oldest first');
    rx2.delete();
  }

  console.log('The worker tags each file with its source (A5)');
  {
    // Run hamdrm-worker.js here: its import of ../../wasm/hamdrm.mjs goes to the build being tested.
    register(`data:text/javascript,${encodeURIComponent(`
      export async function resolve(spec, ctx, next) {
        if (spec.endsWith('/wasm/hamdrm.mjs')) return { url: ${JSON.stringify(pathToFileURL(modPath).href)}, shortCircuit: true };
        return next(spec, ctx);
      }`)}`);
    const posted = [];
    let wake = () => {};
    globalThis.onmessage = null;
    globalThis.postMessage = (msg) => { posted.push(msg); wake(); };
    await import('../modes/easypal/hamdrm-worker.js');
    const until = async (pred, ms = 60000) => {
      const end = Date.now() + ms;
      while (!pred() && Date.now() < end) await new Promise((r) => { wake = r; setTimeout(r, 50); });
      return pred();
    };
    check(await until(() => posted.some((p) => p.type === 'ready')), 'the worker starts');
    const send = (data) => globalThis.onmessage({ data, ports: [] });
    // A recording with two transmissions in it, fed as the page does, then drained.
    const pcm = [m.encodeTx(enc('one\r\n'), 'one.txt', opts).pcm, m.encodeTx(enc('two\r\n'), 'two.txt', opts).pcm];
    send({ type: 'resetRx' });
    for (const p of pcm) {
      const f = toFloat(p);
      for (let i = 0; i < f.length; i += 4800) send({ type: 'rx', samples: f.slice(i, i + 4800), source: 'recording' });
    }
    send({ type: 'rx', samples: new Float32Array(sr * 3), pad: true, source: 'recording' });
    send({ type: 'drain', id: 7 });
    check(await until(() => posted.some((p) => p.type === 'result' && p.id === 7)), 'drain answers');
    const drainedAt = posted.findIndex((p) => p.type === 'result' && p.id === 7);
    const files = posted.filter((p) => p.type === 'file');
    check(files.length === 2 && files.every((f) => f.source === 'recording') && posted.indexOf(files[1]) < drainedAt,
      `both files of the recording are tagged "recording" and posted before the drain answer (${files.map((f) => `${f.name}:${f.source}`)})`);
    // Then a transmission off the air (no source given by the port: 'air'), via the rxPort route.
    const port = {};
    globalThis.onmessage({ data: { type: 'rxPort' }, ports: [port] });
    const f3 = toFloat(m.encodeTx(enc('three\r\n'), 'three.txt', opts).pcm);
    for (let i = 0; i < f3.length; i += 4800) port.onmessage({ data: f3.slice(i, i + 4800) });
    port.onmessage({ data: new Float32Array(sr * 3) });
    send({ type: 'drain', id: 8 });
    await until(() => posted.some((p) => p.type === 'result' && p.id === 8));
    const live = posted.filter((p) => p.type === 'file')[2];
    check(live?.name === 'three.txt' && live.source === 'air', `a file off the air is tagged "air" (${live?.source})`);
    const progress = posted.filter((p) => p.type === 'progress');
    check(progress.length > 0 && progress.every((p) => ['recording', 'air'].includes(p.source)), 'progress is tagged too');
  }
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
