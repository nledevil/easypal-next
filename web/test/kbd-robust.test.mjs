// Keyboard modes, issue #30:  node web/test/kbd-robust.test.mjs
// B1: a setting changed while a streamed transmission runs waits for its end (holdWhileSending,
//     ../modes/keyboard/stream.js): with each modem that has been built (modem/build-wasm), the
//     audio of a transmission with a new submode and frequency set part way is the same as without,
//     and Olivia 8/250 switched to 32/1000 mid-over still decodes, at its own length.
// B2: a worker that fails rejects every request waiting and each one after (../worker-client.js).
// B3: PSK after our own transmission: a fresh receiver on the same frequency prints no false
//     characters from what it held before.
// B4: a CR LF split across decoder blocks, then a block of LF alone, then one starting with LF:
//     the second LF is a new line of its own (Olivia, THOR and MT63 share ../modes/keyboard/text.js).
// The parts that need a modem are skipped without its build, as the modes' own tests are.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { holdWhileSending } from '../modes/keyboard/stream.js';
import { workerClient } from '../worker-client.js';
import { RxText as OliviaRxText, OliviaModem, timing as oliviaTiming } from '../modes/olivia/olivia-core.js';
import { RxText as Mt63RxText } from '../modes/mt63/mt63-core.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const here = dirname(fileURLToPath(import.meta.url));
const build = (name) => join(here, `../../modem/build-wasm/${name}.mjs`);
const load = async (name) => (existsSync(build(name)) ? (await import(pathToFileURL(build(name)).href)).default() : null);
const join16 = (parts) => {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let k = 0;
  for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
};

console.log('B4: CR LF split across blocks');
for (const [name, RxText] of [['Olivia, Contestia and THOR', OliviaRxText], ['MT63', Mt63RxText]]) {
  const r = new RxText();
  const enc = new TextEncoder();
  const out = ['A\r', '\n', '\nB'].map((s) => r.add(enc.encode(s))).join('');
  check(out === 'A\n\nB', `${name}: "A\\r", "\\n", "\\nB" is A, a new line, an empty line, B: ${JSON.stringify(out)}`);
  const r2 = new RxText();
  check(['X\r', '\x00', '\nY'].map((s) => r2.add(enc.encode(s))).join('') === 'X\nY', `${name}: an idle null between CR and LF doesn't part them`);
}
check(OliviaRxText === Mt63RxText, 'one RxText for Olivia, THOR and MT63');

console.log('B1: settings held while sending (a stand-in modem)');
{
  const calls = [];
  const fake = {
    configure: (c) => calls.push(['configure', c]),
    setFrequency: (hz) => { calls.push(['freq', hz]); return hz + 1; },
    txStart: () => calls.push(['txStart']),
    txAdd: () => calls.push(['txAdd']),
    txEnd: () => calls.push(['txEnd']),
  };
  holdWhileSending(fake);
  fake.configure({ a: 1 });
  check(fake.setFrequency(100) === 101 && !fake.sending, 'not sending: configure and setFrequency at once');
  fake.txStart();
  fake.configure({ a: 2 });
  check(fake.setFrequency(200) === 200 && fake.sending, 'sending: setFrequency held, gives the frequency asked for');
  fake.txAdd();
  fake.configure({ b: 3 });
  check(calls.map((c) => c[0]).join() === 'configure,freq,txStart,txAdd', 'nothing reaches the modem while sending');
  fake.txEnd();
  check(JSON.stringify(calls.slice(4)) === JSON.stringify([['txEnd'], ['configure', { a: 2 }], ['freq', 200], ['configure', { b: 3 }]]), 'after txEnd: each, in order');
  fake.configure({ c: 4 });
  check(calls.at(-1)[1].c === 4 && !fake.sending, 'and at once again after');
}

console.log('B1: each built modem keeps its settings for the whole transmission');
{
  // [module, class, settings it starts with, settings changed to part way, frequency]
  const modes = [
    ['olivia', () => import('../modes/olivia/olivia-core.js').then((x) => x.OliviaModem), { mode: 'olivia', tones: 8, bandwidth: 250 }, { tones: 32, bandwidth: 1000 }],
    ['thor', () => import('../modes/thor/thor-core.js').then((x) => x.ThorModem), { submode: 'thor-16' }, { submode: 'thor-4' }],
    ['mt63', () => import('../modes/mt63/mt63-core.js').then((x) => x.MT63Modem), { bandwidth: 1000 }, { bandwidth: 2000, longInterleave: false }],
    ['mfsk', () => import('../modes/mfsk/mfsk-core.js').then((x) => x.MfskModem), { submode: 'MFSK16' }, { submode: 'MFSK8' }],
    ['fsq', () => import('../modes/fsq/fsq-core.js').then((x) => x.FsqModem), { submode: 'fsq-4.5' }, { submode: 'fsq-2' }],
    ['hell', () => import('../modes/hell/hell-core.js').then((x) => x.HellModem), { submode: 'feld' }, { submode: 'x5' }],
    ['rtty', () => import('../modes/rtty/receiver.js').then((x) => x.RttyModem),
      { shift: 170, baud: 45.45, reverse: false, usos: true, afc: true, squelch: true, squelchLevel: 5 },
      { shift: 850, baud: 50, reverse: true, usos: true, afc: true, squelch: true, squelchLevel: 5 }],
  ];
  for (const [name, cls, start, change] of modes) {
    const m = await load(name);
    if (!m) { console.log(`  ${name}: skipped (no ${build(name)})`); continue; }
    const Modem = await cls();
    const send = (midway) => {
      const modem = new Modem(m);
      modem.configure(start);
      modem.setFrequency(1500);
      modem.txStart(1500);
      const parts = [modem.txAdd('CQ CQ ').pcm];
      if (midway) { modem.configure(change); modem.setFrequency(2000); }
      parts.push(modem.txAdd('DE N0XYZ ').pcm, modem.txAdd('', { finish: true }).pcm);
      modem.txEnd();
      const after = modem.cfg;
      modem.delete?.();
      return { pcm: join16(parts), after };
    };
    const a = send(false), b = send(true), a2 = send(false);
    const equal = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
    // Olivia and MT63 start each transmitter with random phases: there, the same length.
    const exact = equal(a.pcm, a2.pcm);
    const same = exact ? equal(a.pcm, b.pcm) : a.pcm.length === b.pcm.length;
    check(same, `${name}: a new setting and frequency part way change nothing sent (${exact ? 'the same audio' : 'the same length'}: ${(a.pcm.length / 48000).toFixed(1)} s and ${(b.pcm.length / 48000).toFixed(1)} s)`);
    if (b.after) check(Object.entries(change).every(([k, v]) => b.after[k] === v), `${name}:     the new setting applies after txEnd`);
  }
}

console.log('B1: Olivia 8/250 switched to 32/1000 part way through an over');
{
  const m = await load('olivia');
  if (!m) console.log('  skipped (no olivia build)');
  else {
    const base = { mode: 'olivia', tones: 8, bandwidth: 250, reverse: false, squelch: true, squelchLevel: 5 };
    const tx = new OliviaModem(m);
    tx.configure(base);
    tx.txStart(1500);
    const parts = [tx.txAdd('CQ CQ ').pcm];
    tx.configure({ tones: 32, bandwidth: 1000 });
    parts.push(tx.txAdd('DE N0XYZ K').pcm, tx.txAdd('', { finish: true }).pcm);
    tx.txEnd();
    const pcm = join16(parts);
    const rx = new OliviaModem(m);
    rx.configure(base);
    rx.setFrequency(1500);
    const pad = new Float32Array(48000 * Math.ceil(5 * oliviaTiming(base).blockSeconds + 2));
    const x = new Float32Array(48000 + pcm.length + pad.length);
    for (let i = 0; i < pcm.length; i++) x[48000 + i] = 0.25 * pcm[i] / 32768;
    let text = '';
    for (let i = 0; i < x.length; i += 4800) text += rx.push(x.subarray(i, i + 4800)).text;
    check(text.includes('CQ CQ DE N0XYZ K'), `decoded whole as 8/250: ${JSON.stringify(text)}`);
    check(pcm.length / 48000 < 30, `${(pcm.length / 48000).toFixed(1)} s on the air (the issue's run: 131 s)`);
    check(tx.cfg.tones === 32 && tx.cfg.bandwidth === 1000, 'then 32/1000, for the next over');
  }
}

console.log('B2: a worker that fails');
{
  // A stand-in for a Worker: records what is posted, and lets the test answer or fail.
  const fakeWorker = () => {
    const w = { posted: [], terminated: false, postMessage(msg) { this.posted.push(msg); }, terminate() { this.terminated = true; } };
    w.emit = (data) => w.onmessage({ data });
    return w;
  };
  const settled = (p) => Promise.race([p.then((v) => ({ ok: v }), (e) => ({ err: e.message })), new Promise((r) => setTimeout(() => r('pending'), 50))]);

  // The modem did not load ({type:'failed'}): the requests waiting, and later ones, are refused.
  let w = fakeWorker();
  const why = [];
  const events = [];
  let c = workerClient(w, { onEvent: (m) => events.push(m), onFailed: (s) => why.push(s) });
  const ping = c.request({ type: 'ping' });
  const enc = c.request({ type: 'encode', name: 'MFSK16', hz: 1500 });
  w.emit({ type: 'result', id: w.posted[0].id, result: 'ready' });
  w.emit({ type: 'heard', name: 'MFSK16', hz: 1500 });
  check((await settled(ping)).ok === 'ready' && events.length === 1, 'answers and other messages as before');
  w.emit({ type: 'failed', message: 'no rsid.wasm' });
  check((await settled(enc)).err === 'no rsid.wasm', 'a request waiting when the modem fails is rejected with why');
  check((await settled(c.request({ type: 'encode' }))).err === 'no rsid.wasm' && w.posted.length === 2, 'a request after is rejected at once, not posted');
  c.post({ type: 'listen', on: true });
  check(w.posted.length === 2 && w.terminated && c.failed === 'no rsid.wasm', 'posts dropped, the worker terminated, failed says why');
  w.emit({ type: 'failed', message: 'again' });
  check(why.join('|') === 'no rsid.wasm', 'onFailed told once');

  // The worker crashed or did not start (an error event), part way through a transmission.
  w = fakeWorker();
  c = workerClient(w, { onFailed: (s) => why.push(s) });
  const add = c.request({ type: 'txAdd', text: 'CQ' });
  w.onerror({ message: 'RuntimeError: unreachable' });
  check((await settled(add)).err === 'RuntimeError: unreachable', 'txAdd waiting when the worker crashes is rejected (the feeder is not stranded)');
  w = fakeWorker();
  c = workerClient(w);
  w.onerror({});
  check((await settled(c.request({ type: 'ping' }))).err === 'unknown error', 'an error event without a message still fails it');

  // The keyboard panel's TxID path: the RSID's request fails, so the over doesn't start and says why.
  const { TxFeeder } = await import('../modes/keyboard/stream.js');
  w = fakeWorker();
  c = workerClient(w);
  let box = 'CQ CQ';
  const feeder = new TxFeeder({ take: () => { const t = box; box = ''; return t; }, encode: async () => {
    await c.request({ type: 'encode', name: 'MFSK16', hz: 1500 });   // rsidAhead()'s request
    return { pcm: new Int16Array(10) };
  } });
  const first = feeder.first();
  w.emit({ type: 'failed', message: 'RSID did not load' });
  const got = await settled(first);
  check(got !== 'pending' && got.err === 'RSID did not load', `the first piece fails with the message: ${JSON.stringify(got)}`);
  check(feeder.unsent() === 'CQ CQ', `    what was taken from the box goes back: ${JSON.stringify(feeder.unsent())}`);
}

console.log('B3: PSK after our own transmission');
{
  const m = await load('psk');
  if (!m) console.log('  skipped (no psk build)');
  else {
    const { PskRx, encodePsk, pcmToFloat } = await import('../modes/psk/psk-core.js');
    const feed = (rx, pcm) => {
      const f = pcmToFloat(pcm);
      let text = '';
      for (let i = 0; i < f.length; i += 4800) text += rx.push(f.subarray(i, i + 4800));
      return text;
    };
    // Someone else's signal, cut off part way (we start transmitting), then a clean one after.
    const before = encodePsk(m, 'FIRST station with a long line of text', 'psk31', 1500).pcm;
    const cut = before.subarray(0, Math.round(before.length * 0.55));
    const second = encodePsk(m, 'SECOND\n', 'psk31', 1500).pcm;
    const silence = new Int16Array(48000);
    const stale = new PskRx(m, { submode: 'psk31', hz: 1500, afc: true, squelch: false });
    feed(stale, cut);
    const without = feed(stale, join16([silence, second, silence]));
    const rx = new PskRx(m, { submode: 'psk31', hz: 1500, afc: true, squelch: false });
    feed(rx, cut);
    rx.reset();   // the worker does this when our transmission ends
    const hz = rx.stats().hz;
    const fresh = feed(rx, join16([silence, second, silence]));
    console.log(`  (without the reset it printed ${JSON.stringify(without)})`);
    check(fresh === 'SECOND\n' || fresh.trim() === 'SECOND', `after reset only the new signal prints: ${JSON.stringify(fresh)}`);
    check(Math.abs(hz - 1500) < 5 && rx.opts.submode === 'psk31' && rx.opts.afc === true, 'reset keeps the frequency and settings');
  }
}

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
