// MT63:  node web/test/mt63.test.mjs [path/to/mt63.mjs]
// Checks the helpers (the settings, timing and airtime, where the signal is, what 7-bit can send,
// received line endings and UTF-8, the ADIF mode), then, if the modem has been built
// (modem/build-wasm/mt63.mjs, or the path given), sends text through fldigi's MT63 and decodes it
// back at 48 kHz, as the worker does (modes/mt63/mt63-core.js, fed in 100 ms blocks): every
// bandwidth and interleave through noise and off frequency within the receiver's reach; 8-bit and
// 7-bit text; long integration; a transmission streamed in pieces with idle between, decoded back
// exactly; the squelch on noise alone; and flushing the decoder. Without a build that part is
// skipped: CI's web tests run before the modems are built, and its build job runs this file again
// with them.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { MT63Modem, SUBMODES, TONE_SECONDS, START_TONES, toneSeconds, clampToneSeconds, parseSubmode, submodeId, modeName, timing, band, clampFreq, airtime, sendable, prepare, RxText, qsoEntry, cqText, callDeText } from '../modes/mt63/mt63-core.js';
import { toAdif, loggable } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Settings and timing');
{
  check(SUBMODES.every((s) => submodeId(parseSubmode(s)) === s) && parseSubmode('junk').bandwidth === 1000 && parseSubmode('junk').longInterleave, 'fldigi\'s six modes; 1000L by default');
  check(modeName(parseSubmode('2000S')) === 'MT63-2000S' && modeName() === 'MT63-1000L', 'mode names as fldigi\'s');
  const t = timing({ bandwidth: 1000, longInterleave: true });
  check(t.baud === 10 && t.interleave === 64 && t.delaySeconds === 6.4 && t.spacing === 15.625 && t.marginHz === 125, 'MT63-1000L: 10 characters a second, 64 symbols (6.4 s) of interleave, carriers 15.625 Hz apart, found within 125 Hz');
  check(timing({ bandwidth: 500, longInterleave: false }).delaySeconds === 6.4 && timing({ bandwidth: 2000, longInterleave: false }).delaySeconds === 1.6, 'MT63-500S and 2000S: 6.4 s and 1.6 s');
  const b = band(1500, { bandwidth: 1000 });
  check(b.first === 1000 && b.last === 1984.375 && b.low === 992.1875 && b.high - b.low === 1000, 'MT63-1000 on 1500 Hz: carriers 1000 to 1984 Hz (fldigi\'s cursor), the signal 992 to 1992 Hz');
  check(band(1500, { bandwidth: 500 }).first === 1250 && band(1500, { bandwidth: 2000 }).first === 500, 'the lowest carrier half the bandwidth below the frequency');
  check(clampFreq(100, { bandwidth: 2000 }) === 1200 && clampFreq(2900, { bandwidth: 500 }) === 2750 && clampFreq(1500) === 1500, 'the frequency keeps the signal within 200-3000 Hz');
  check(Math.abs(airtime('CQ', { bandwidth: 1000, longInterleave: false }) - (3.968 + 34 / 10)) < 1e-9, 'airtime: the start tones, a symbol a byte, the interleave flushed');
  check(Math.abs(airtime('é', { bandwidth: 1000 }) - (TONE_SECONDS + 68 / 10)) < 1e-9 && Math.abs(airtime('a', { bandwidth: 500, startTones: false }) - 65 / 5) < 1e-9, 'airtime: two symbols a byte over 127; no tones');
  check(START_TONES.startTones && START_TONES.upperTone && START_TONES.toneSeconds === 4 && TONE_SECONDS === 3.968, 'start tones as fldigi\'s defaults: lower and upper, "4 s" (62 blocks of 512 at 8 kHz, 3.968 s)');
  check(toneSeconds(1) === 0.96 && toneSeconds(10) === 9.984 && clampToneSeconds(0) === 1 && clampToneSeconds(25) === 10 && clampToneSeconds('x') === 4 && clampToneSeconds(2.7) === 2,
    'tone duration 1 to 10 s, whole seconds as fldigi\'s spinner, in whole blocks (1 s: 0.96 s)');
  check(Math.abs(airtime('CQ', { bandwidth: 1000, longInterleave: false, toneSeconds: 2 }) - (toneSeconds(2) + 3.4)) < 1e-9, 'airtime with 2 s of tones');
}

console.log('What can be sent');
{
  const e = sendable('Grüße 73\r\nok');
  check(e.text === 'Grüße 73\nok' && e.dropped.length === 0, '8-bit: any text, CR LF as LF');
  const s = sendable('Grüße 73 €\nok', false);
  check(s.text === 'Gre 73 \nok' && s.dropped.join('') === 'üß€', `7-bit: ASCII only, says what it leaves out (${JSON.stringify(s.text)})`);
  check(prepare('a\r\nb') === 'a\nb' && prepare('é', false) === '', 'what the echo shows');
}

console.log('Received text');
{
  const r = new RxText();
  const enc = new TextEncoder();
  const parts = ['\0A\r', '\nB\rC', '\r\n\x07D\t\b'].map((s) => r.add(enc.encode(s)));
  check(parts.join('') === 'A\nB\nC\nD\t\b', 'nulls and bell dropped; CR LF (even split), CR and LF one new line; tab and backspace kept');
  const u = enc.encode('Grüße');
  check(r.add(u.subarray(0, 3)) + r.add(u.subarray(3)) === 'Grüße', 'UTF-8 split across pushes');
}

console.log('Log');
{
  const t0 = Date.UTC(2026, 11, 7, 18, 0, 15), t1 = t0 + 300000;
  const e = qsoEntry({ call: 'k1abc', rstSent: '599', rstRcvd: '579', timeOn: t0, now: t1, dialHz: 7036000, audioHz: 1500, cfg: parseSubmode('1000L'), opName: 'Al' });
  check(loggable(e, 'N0XYZ') && e.mode === 'MT63-1000L' && e.kind === 'mt63', 'a QSO is a log record');
  const adif = toAdif([e], { myCall: 'N0XYZ', myGrid: 'FN42' });
  for (const f of ['<CALL:5>K1ABC', '<MODE:4>MT63', '<RST_SENT:3>599', '<RST_RCVD:3>579', '<TIME_ON:6>180015', '<FREQ:8>7.037500']) check(adif.includes(f), `ADIF ${f}`);
  check(!adif.includes('SUBMODE'), 'ADIF: no SUBMODE (ADIF has none for MT63)');
  check(cqText('N0XYZ').includes('CQ CQ CQ de N0XYZ N0XYZ N0XYZ') && callDeText('K1ABC', 'N0XYZ') === 'K1ABC de N0XYZ ', 'macros');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/mt63.mjs');
if (!existsSync(modPath)) {
  console.log(`Round trip through the modem: skipped (no ${modPath}; build it with modem/modes/mt63/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const modem = new MT63Modem(m);
  let seed = 7;
  const gauss = () => {   // Box-Muller on a fixed LCG, so the test is the same every run
    const u = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) + 1) / 0x80000001;
    return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  };
  // The signal at a quarter scale after 1 s of noise, then enough noise for the decoder to print
  // the last characters (a character prints the interleave after it is sent), at this S/N: the
  // power of the text's part of the signal (after the start tones) against the noise's in
  // 2500 Hz (white noise at 48 kHz spreads over 24 kHz). snr null: no noise. Fed to the receiver
  // in 100 ms blocks, tuned to rxHz.
  const receive = (pcm, { snr = null, rxHz = 1500, tail = null, flush = false, skip = TONE_SECONDS } = {}) => {
    const sig = Float32Array.from(pcm, (v) => 0.25 * v / 32768);
    let p = 0;
    const from = Math.min(sig.length - 1, Math.round(skip * 48000));
    for (let i = from; i < sig.length; i++) p += sig[i] * sig[i];
    p /= sig.length - from || 1;
    const sigma = snr === null ? 0 : Math.sqrt(p / 10 ** (snr / 10) * 24000 / 2500);
    const after = tail ?? timing(modem.cfg).delaySeconds + 2;
    const n = sig.length + 48000 + Math.round(48000 * after);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = i - 48000;
      x[i] = (k >= 0 && k < sig.length ? sig[k] : 0) + sigma * gauss();
    }
    modem.reset();
    modem.setFrequency(rxHz);
    let text = '', best = null, last = null;
    for (let i = 0; i < n; i += 4800) {
      last = modem.push(x.subarray(i, i + 4800));
      text += last.text;
      if (last.metric > 0 && (!best || last.metric >= best.metric)) best = last;   // the readings while the signal is strongest
    }
    if (flush) text += modem.flush();
    return { ...last, best, text };
  };
  const roundTrip = (cfg, sent, { txHz = 1500, ...rx } = {}) => {
    modem.configure(cfg);
    const enc = modem.encode(sent, txHz);
    return { ...receive(enc.pcm, rx), enc };
  };
  const base = { bandwidth: 1000, longInterleave: true, eightBit: true, longIntegration: false, squelch: true, squelchLevel: 7, ...START_TONES };
  const msg = 'CQ CQ DE N0XYZ N0XYZ K';

  console.log('Round trip through the modem (fldigi MT63 at 48 kHz)');
  let sign = 1;
  for (const id of SUBMODES) {
    const cfg = { ...base, ...parseSubmode(id) };
    const t = timing(cfg);
    // Off frequency by half the receiver's reach, alternately above and below.
    const off = sign * 0.5 * t.marginHz;
    sign = -sign;
    const snr = cfg.bandwidth === 2000 ? 0 : -3;   // 2000 Hz is 20 characters a second: less energy each
    const r = roundTrip(cfg, msg, { txHz: 1500 + off, rxHz: 1500, snr });
    const secs = r.enc.pcm.length / 48000;
    const ok = r.text.includes(msg);
    check(ok, `${modeName(cfg)} at ${snr} dB, ${off > 0 ? '+' : ''}${off.toFixed(1)} Hz off: ${JSON.stringify(r.text)}`);
    if (!ok) continue;
    check(r.best && Math.abs(r.best.offset - off) <= t.spacing / 2, `    the receiver puts the signal ${r.best?.offset.toFixed(1)} Hz off (sent ${off.toFixed(1)})`);
    check(Math.abs(secs - airtime(msg, cfg)) < 0.001, `    ${secs.toFixed(2)} s on the air, as airtime() works out`);
    check(r.enc.echo.map((e) => e.ch).join('') === msg && r.enc.echo.every((e, i) => i === 0 || Math.abs(e.t - r.enc.echo[i - 1].t - 1 / t.baud) < 1e-9), '    the echo lists each character, a symbol apart');
    let peak = 0;
    for (const v of r.enc.pcm) peak = Math.max(peak, Math.abs(v));
    check(peak === 29000, '    peak at full scale');
  }

  console.log('Below the noise');
  // The lowest S/N, in 1 dB steps, where this run still copies the whole line, squelch at the
  // page's level 7. In this run: 1000L to -5 dB, 500L to -8, 2000L to -2 (2000 Hz is twice as
  // fast as 1000 and spreads the same power over twice the band).
  for (const [id, need] of [['1000L', -4], ['500L', -6], ['2000L', -1]]) {
    const cfg = { ...base, ...parseSubmode(id) };
    modem.configure(cfg);
    const { pcm } = modem.encode(msg, 1500);
    let lowest = null;
    for (let snr = 1; snr >= -16; snr--) {
      seed = 11;
      if (!receive(pcm, { snr }).text.includes(msg)) break;
      lowest = snr;
    }
    check(lowest !== null && lowest <= need, `${modeName(cfg)} copies down to ${lowest} dB S/N in 2500 Hz (at least ${need})`);
  }

  console.log('Characters');
  {
    const text = 'Grüße aus Köln, 73 ° ±1 €\nnext line';
    const r = roundTrip(base, text, { snr: 3 });
    check(r.text.includes(text), `8-bit characters (UTF-8) and a new line: ${JSON.stringify(r.text)}`);
    const s = roundTrip({ ...base, eightBit: false }, 'cq test\nde n0xyz ~{|}', { snr: 3 });
    check(s.text.includes('cq test\nde n0xyz ~{|}'), `7-bit: lower case, punctuation and a new line: ${JSON.stringify(s.text)}`);
    const l = roundTrip({ ...base, longIntegration: true }, msg, { snr: 0 });
    check(l.text.includes(msg), `long receive integration: ${JSON.stringify(l.text)}`);
    const q = roundTrip({ ...base, startTones: false }, msg, { snr: 0, skip: 0 });
    check(q.text.includes(msg) && Math.abs(q.enc.pcm.length / 48000 - airtime(msg, { ...base, startTones: false })) < 0.001, 'without the start tones');
  }

  console.log('Start tones (fldigi\'s lower and upper tone and their duration)');
  {
    // How much of the audio between a and b seconds is a steady tone at f: 1 for a pure tone, 0.5
    // for each of two at the same level, about 1/64 or less for MT63's data at one carrier.
    const share = (pcm, f, a, b) => {
      const from = Math.round(a * 48000), to = Math.round(b * 48000);
      const w = (2 * Math.PI * f) / 48000, c = 2 * Math.cos(w);
      let s1 = 0, s2 = 0, sq = 0;
      for (let i = from; i < to; i++) { const x = pcm[i] / 32768; sq += x * x; const s0 = x + c * s1 - s2; s2 = s1; s1 = s0; }
      const n = to - from;
      return (2 * (s1 * s1 + s2 * s2 - c * s1 * s2) / (n * n)) / (sq / n);
    };
    const b = band(1500, base);   // the tones: fldigi's lowest carrier, and the highest
    const enc = (cfg) => { modem.configure({ ...base, ...cfg }); return modem.encode(msg, 1500).pcm; };
    const tones = (pcm, a = 0.5, z = 1.5) => [share(pcm, b.first, a, z), share(pcm, b.last, a, z)].map((v) => v.toFixed(2));
    const both = enc({});
    const [l2, u2] = tones(both);
    check(l2 > 0.4 && u2 > 0.4, `lower and upper (fldigi's default): ${b.first} Hz and ${b.last} Hz at half the level each (${l2}, ${u2} of the audio)`);
    const lower = enc({ upperTone: false });
    const [l1, u1] = tones(lower);
    check(l1 > 0.9 && u1 < 0.01, `upper off: only the lower tone, at full level (${l1}, ${u1})`);
    check(lower.length === both.length, '    the same length');
    for (const cfg of [{ startTones: false }, { startTones: false, upperTone: true }]) {
      const none = enc(cfg);
      const [l0, u0] = tones(none, 0.3, 1.3);
      check(l0 < 0.1 && u0 < 0.1 && Math.abs(none.length / 48000 - airtime(msg, { ...base, ...cfg })) < 0.001,
        `lower off${cfg.upperTone ? ' (upper on)' : ''}: no tones (as fldigi, the upper needs the lower): data from the start (${l0}, ${u0}), ${(none.length / 48000).toFixed(2)} s`);
    }
    const four = both.length / 48000;
    for (const d of [1, 2, 7, 10]) {
      const pcm = enc({ toneSeconds: d });
      const secs = pcm.length / 48000, ts = toneSeconds(d);
      const before = share(pcm, b.first, ts - 0.4, ts - 0.05), after = share(pcm, b.first, ts + 0.1, ts + 0.5);
      check(Math.abs(secs - airtime(msg, { ...base, toneSeconds: d })) < 0.001 && Math.abs(secs - four - (ts - TONE_SECONDS)) < 0.001 && before > 0.4 && after < 0.1,
        `${d} s of tones: ${ts} s (whole blocks), the over ${secs.toFixed(3)} s (${(secs - four).toFixed(3)} s against 4 s); the tone until then (${before.toFixed(2)}), data after (${after.toFixed(2)})`);
    }
    // A streamed over has them too, at its start.
    modem.configure({ ...base, toneSeconds: 2, upperTone: false });
    modem.txStart(1500);
    const first = modem.txAdd('CQ', {});
    modem.txEnd();
    check(first.pcm.length / 48000 > toneSeconds(2) && share(first.pcm, b.first, 0.5, 1.5) > 0.9 && first.starts[0] >= toneSeconds(2) * 48000,
      `a streamed over: 2 s of the lower tone first, its first character after them (${(first.starts[0] / 48000).toFixed(2)} s)`);
    modem.configure(base);
  }

  console.log('Streamed transmission');
  for (const id of ['1000L', '500S', '2000L']) {
    const cfg = { ...base, ...parseSubmode(id) };
    modem.configure(cfg);
    modem.txStart(1520);
    const pieces = ['CQ CQ ', '', '', '', 'DE N0XYZ ', '', 'K1ABC Grüße\n', 'K'];
    const parts = [], starts = [];
    let at = 0;
    for (const p of pieces) {
      const r = modem.txAdd(prepare(p), { minSamples: p ? 0 : 12000 });
      check(r.starts.length === p.length && (p.length || r.pcm.length >= 12000), `    ${JSON.stringify(p)}: a start for each character${p ? '' : ', a quarter second of idle'}`);
      r.starts.forEach((x) => starts.push(at + x));
      parts.push(r.pcm);
      at += r.pcm.length;
    }
    const end = modem.txAdd('', { finish: true });
    parts.push(end.pcm);
    modem.txEnd();
    const pcm = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
    let k = 0;
    for (const p of parts) { pcm.set(p, k); k += p.length; }
    let peak = 0;
    for (const v of pcm) peak = Math.max(peak, Math.abs(v));
    const sent = prepare(pieces.join(''));
    const got = receive(pcm, { snr: 10, rxHz: 1500 });
    check(got.text === sent, `${modeName(cfg)}: typed in ${pieces.length} pieces with idle between, decoded back exactly: ${JSON.stringify(got.text)}`);
    const sym = timing(cfg).baud;
    check(starts.every((x, i) => i === 0 || x > starts[i - 1]) && starts.at(-1) < pcm.length && Math.abs(starts[1] - starts[0] - 48000 / sym) < 1, '    each character\'s start in order, a symbol apart, within the audio');
    check(peak <= 29000 && peak > 20000, `    peak ${peak} (no clipping)`);
  }

  console.log('Squelch and flush');
  {
    modem.configure(base);
    const quiet = receive(new Int16Array(48000 * 10), { snr: null, tail: 0 }).text;
    // receive() sets the noise from the signal's power: give it a reference of its own here.
    const noise = (cfg) => {
      modem.configure(cfg);
      modem.reset();
      modem.setFrequency(1500);
      seed = 3;
      let text = '', top = 0;
      for (let s = 0; s < 30 * 10; s++) {
        const r = modem.push(Float32Array.from({ length: 4800 }, () => 0.1 * gauss()));
        text += r.text;
        top = Math.max(top, r.metric);
      }
      return { text: text.replace(/\s/g, ''), top };
    };
    const on = noise(base), off = noise({ ...base, squelch: false });
    check(quiet === '' && on.text.length < 3, `30 s of noise, squelch on: ${on.text.length} characters printed (${JSON.stringify(on.text)})`);
    check(off.text.length >= 10, `squelch off: noise prints (${off.text.length} characters; the S/N on noise peaks at ${off.top.toFixed(1)})`);
    modem.configure(base);
    const { pcm } = modem.encode(msg, 1500);
    const short = receive(pcm, { snr: 0, tail: 0.5 });
    check(!short.text.includes(msg), `the last characters are still in the decoder half a second after the signal: ${JSON.stringify(short.text)}`);
    const flushed = receive(pcm, { snr: 0, tail: 0.5, flush: true });
    check(flushed.text.includes(msg), `flush() prints them: ${JSON.stringify(flushed.text)}`);
  }
  modem.delete();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
