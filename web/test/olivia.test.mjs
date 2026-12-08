// Olivia and Contestia:  node web/test/olivia.test.mjs [path/to/olivia.mjs]
// Checks the helpers (what each mode can send, timing and airtime, received line endings and
// UTF-8, the ADIF mode), then, if the modem has been built (modem/build-wasm/olivia.mjs, or the
// path given), sends text through fldigi's Olivia and Contestia and decodes it back at 48 kHz, as
// the worker does (modes/olivia/olivia-core.js, fed in 100 ms blocks): every common setting of
// both, through noise below 0 dB and off frequency within the tuning margin; how far below the
// noise 8/250 and 32/1000 still copy; 8-bit text; Contestia's capitals and new lines; reverse;
// the squelch on noise alone; and flushing the decoder. Without a build that part is skipped: CI's
// web tests run before the modems are built, and its build job runs this file again with them.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { OliviaModem, COMMON, TONES, BANDWIDTHS, timing, airtime, sendable, prepare, RxText, adifMode, modeName, qsoEntry, submodeId, parseSubmode, cqText, callDeText } from '../modes/olivia/olivia-core.js';
import { toAdif, loggable } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Settings and timing');
{
  const t = timing({ mode: 'olivia', tones: 8, bandwidth: 250 });
  check(t.baud === 31.25 && t.perBlock === 3 && t.blockSeconds === 2.048 && t.marginHz === 125, 'Olivia 8/250: 31.25 baud, 3 characters in a 2.048 s block, found within 125 Hz');
  const c = timing({ mode: 'contestia', tones: 4, bandwidth: 250 });
  check(c.baud === 62.5 && c.perBlock === 2 && c.blockSeconds === 0.512, 'Contestia 4/250: 62.5 baud, 2 characters in a 0.512 s block (32 symbols, Olivia 64)');
  check(Math.abs(timing({ tones: 32, bandwidth: 1000 }).cps - 2.44) < 0.01, 'Olivia 32/1000: 2.44 characters a second');
  check(COMMON.olivia.every(([n, b]) => TONES.includes(n) && BANDWIDTHS.includes(b)) && COMMON.contestia.length === 8, 'the common settings are in the lists');
  check(Math.abs(airtime('CQ', { tones: 8, bandwidth: 250 }) - (2.048 + 2 * 2.048 + 0.032 + 0.064)) < 1e-9, 'airtime: tones, blocks, a symbol of tail and the silence');
  check(modeName({ mode: 'contestia', tones: 4, bandwidth: 250 }) === 'Contestia 4/250' && modeName() === 'Olivia 8/250', 'mode names');
}

console.log('What can be sent');
{
  const o = sendable('Grüße 73\r\nok');
  check(o.text === 'Grüße 73\nok' && o.dropped.length === 0, 'Olivia: any text, CR LF as LF (as fldigi sends a new line)');
  const c = sendable('cq de n0xyz: 5nn {tu} ~ü\nqrz?', 'contestia');
  check(c.text === 'CQ DE N0XYZ: 5NN TU \rQRZ?', `Contestia: capitals, a new line as CR (${JSON.stringify(c.text)})`);
  check(c.dropped.join('') === '{}~Ü', 'Contestia: says what it cannot carry');
}

console.log('Received text');
{
  const r = new RxText();
  const enc = new TextEncoder();
  const parts = ['A\r', '\nB\rC', '\r\n\x07D\t\b'].map((s) => r.add(enc.encode(s)));
  check(parts.join('') === 'A\nB\nC\nD\t\b', 'CR LF (even split across pushes), CR alone and LF are one new line; bell dropped, tab and backspace kept');
  const u = enc.encode('Grüße');
  check(r.add(u.subarray(0, 3)) + r.add(u.subarray(3)) === 'Grüße', 'UTF-8 split across pushes');
}

console.log('Log');
{
  check(adifMode({ tones: 8, bandwidth: 250 }).submode === 'OLIVIA 8/250' && adifMode({ tones: 8, bandwidth: 1000 }).submode === '', 'ADIF: OLIVIA with its submodes');
  check(adifMode({ mode: 'contestia', tones: 4, bandwidth: 250 }).mode === 'CONTESTI', 'ADIF: CONTESTI');
  const t0 = Date.UTC(2026, 11, 7, 18, 0, 15), t1 = t0 + 300000;
  const e = qsoEntry({ call: 'k1abc', rstSent: '599', rstRcvd: '579', timeOn: t0, now: t1, dialHz: 14072000, audioHz: 1500, cfg: { mode: 'olivia', tones: 8, bandwidth: 250 } });
  check(loggable(e, 'N0XYZ'), 'a QSO is a log record');
  const adif = toAdif([e], { myCall: 'N0XYZ', myGrid: 'FN42' });
  for (const f of ['<CALL:5>K1ABC', '<MODE:6>OLIVIA', '<SUBMODE:12>OLIVIA 8/250', '<RST_RCVD:3>579', '<TIME_ON:6>180015', '<FREQ:9>14.073500']) check(adif.includes(f), `ADIF ${f}`);
  const c = toAdif([qsoEntry({ call: 'K1ABC', now: t1, cfg: { mode: 'contestia', tones: 4, bandwidth: 250 } })], { myCall: 'N0XYZ' });
  check(c.includes('<MODE:8>CONTESTI') && !c.includes('SUBMODE'), 'ADIF MODE CONTESTI');
  check(parseSubmode(submodeId({ mode: 'contestia', tones: 16, bandwidth: 1000 })).tones === 16 && parseSubmode('junk').tones === 8, 'the drop-down\'s values');
  check(prepare('cq\nde', 'contestia') === 'CQ\nDE' && prepare('cq\nde') === 'cq\nde', 'what the echo shows: Contestia in capitals, new lines as typed');
  check(cqText('N0XYZ').includes('CQ CQ CQ de N0XYZ N0XYZ N0XYZ') && callDeText('K1ABC', 'N0XYZ') === 'K1ABC de N0XYZ ', 'macros');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/olivia.mjs');
if (!existsSync(modPath)) {
  console.log(`Round trip through the modem: skipped (no ${modPath}; build it with modem/modes/olivia/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const modem = new OliviaModem(m);
  let seed = 7;
  const gauss = () => {   // Box-Muller on a fixed LCG, so the test is the same every run
    const u = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) + 1) / 0x80000001;
    return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  };
  // The signal at a quarter scale after 1 s of noise, then enough noise for the decoder to print
  // the last block (it prints a block about four blocks after hearing it), at this S/N: the
  // signal's power against the noise's in 2500 Hz (white noise at 48 kHz spreads over 24 kHz).
  // snr null: no noise. Fed to the receiver in 100 ms blocks, tuned to rxHz.
  const receive = (pcm, { snr = null, rxHz = 1500, tail = null, flush = false } = {}) => {
    const sig = Float32Array.from(pcm, (v) => 0.25 * v / 32768);
    let p = 0;
    for (const v of sig) p += v * v;
    p /= sig.length || 1;
    const sigma = snr === null ? 0 : Math.sqrt(p / 10 ** (snr / 10) * 24000 / 2500);
    const after = tail ?? 5 * timing(modem.cfg).blockSeconds + 1;
    const n = sig.length + 48000 + Math.round(48000 * after);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = i - 48000;
      x[i] = (k >= 0 && k < sig.length ? sig[k] : 0) + sigma * gauss();
    }
    modem.reset();
    modem.setFrequency(rxHz);
    let text = '', last = null;
    for (let i = 0; i < n; i += 4800) { last = modem.push(x.subarray(i, i + 4800)); text += last.text; }
    if (flush) text += modem.flush();
    return { ...last, text };
  };
  const roundTrip = (cfg, sent, { txHz = 1500, ...rx } = {}) => {
    modem.configure(cfg);
    const enc = modem.encode(sent, txHz);
    return { ...receive(enc.pcm, rx), enc };
  };
  const base = { mode: 'olivia', tones: 8, bandwidth: 250, reverse: false, squelch: true, squelchLevel: 5 };
  const msg = 'CQ CQ DE N0XYZ K';

  console.log('Round trip through the modem (fldigi Olivia and Contestia at 48 kHz)');
  let sign = 1;
  for (const mode of ['olivia', 'contestia']) {
    for (const [tones, bandwidth] of COMMON[mode]) {
      const cfg = { ...base, mode, tones, bandwidth };
      const t = timing(cfg);
      // Off frequency by 60% of the tuning margin, alternately above and below.
      const off = sign * 0.6 * t.marginHz;
      sign = -sign;
      const snr = -3;
      const r = roundTrip(cfg, msg, { txHz: 1500 + off, rxHz: 1500, snr });
      const secs = r.enc.pcm.length / 48000;
      const ok = r.text.includes(msg);
      check(ok, `${modeName(cfg)} at ${snr} dB, ${off > 0 ? '+' : ''}${off.toFixed(0)} Hz off: ${JSON.stringify(r.text)}`);
      if (!ok) continue;
      check(Math.abs(r.offset - off) <= t.spacing / 2 + 0.01, `    the receiver puts the signal ${r.offset.toFixed(1)} Hz off (sent ${off.toFixed(1)})`);
      check(Math.abs(secs - airtime(msg, cfg)) < 0.002, `    ${secs.toFixed(2)} s on the air, as airtime() works out`);
      check(r.enc.echo.map((e) => e.ch).join('') === msg, '    the echo lists each character sent, in order');
    }
  }

  console.log('Below the noise');
  // The lowest S/N, in 1 dB steps, where this run copies the whole line, squelch on (level 5).
  // With other noise the threshold moves by a dB or so; over six runs each, the whole line came
  // through in at least five at -16 dB (8/250) and -17 dB (32/1000), 75 Hz off frequency.
  for (const [tones, bandwidth, need] of [[8, 250, -14], [32, 1000, -14]]) {
    const cfg = { ...base, tones, bandwidth };
    modem.configure(cfg);
    const { pcm } = modem.encode(msg, 1575);
    let lowest = null;
    for (let snr = -10; snr >= -24; snr--) {
      seed = 11;
      if (!receive(pcm, { snr, rxHz: 1500 }).text.includes(msg)) break;
      lowest = snr;
    }
    check(lowest !== null && lowest <= need, `${modeName(cfg)} copies down to ${lowest} dB S/N in 2500 Hz (at least ${need})`);
  }

  console.log('Characters');
  {
    const text = 'Grüße aus Köln, 73 ° ±1 €\nnext line';
    const r = roundTrip(base, text, { snr: 0 });
    check(r.text.includes(text), `Olivia: 8-bit characters (UTF-8) and a new line: ${JSON.stringify(r.text)}`);
    const c = roundTrip({ ...base, mode: 'contestia' }, 'cq test\nde n0xyz', { snr: 0 });
    check(c.enc.text === 'CQ TEST\nDE N0XYZ' && c.text.includes('CQ TEST\nDE N0XYZ'), `Contestia: capitals, and a new line (sent as CR): ${JSON.stringify(c.text)}`);
  }

  console.log('Reverse');
  {
    const r = roundTrip({ ...base, reverse: true }, msg, { snr: 0 });
    check(r.text.includes(msg), 'reverse sent and received');
    modem.configure({ ...base, reverse: true });
    const { pcm } = modem.encode(msg, 1500);
    modem.configure(base);
    check(!receive(pcm, { snr: 0 }).text.includes('N0XYZ'), 'reverse sent, normal received: no copy');
  }

  console.log('Streamed transmission');
  for (const cfg of [base, { ...base, mode: 'contestia', tones: 8, bandwidth: 500 }, { ...base, tones: 32, bandwidth: 1000 }]) {
    modem.configure(cfg);
    modem.txStart(1520);
    const pieces = ['CQ CQ ', '', '', '', '', 'DE N0XYZ ', '', 'K1ABC\n', 'K'];
    const parts = [], starts = [];
    let at = 0;
    for (const p of pieces) {
      const r = modem.txAdd(prepare(p, cfg.mode), { minSamples: p ? 0 : 12000 });
      check(r.starts.length === p.length, `    ${JSON.stringify(p)}: a start for each character`);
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
    const sent = prepare(pieces.join(''), cfg.mode);
    const got = receive(pcm, { snr: 0, rxHz: 1500 });
    check(got.text.includes(sent), `${modeName(cfg)}: typed in ${pieces.length} pieces with idle between, decoded whole: ${JSON.stringify(got.text)}`);
    check(starts.every((x, i) => i === 0 || x >= starts[i - 1]) && starts.at(-1) < pcm.length, '    each character\'s start in order, within the audio');
    check(pcm.length / 48000 < airtime(sent, cfg) + 6, `    ${(pcm.length / 48000).toFixed(1)} s: the text's airtime and the idle`);
  }

  console.log('Squelch and flush');
  {
    modem.configure(base);
    const quiet = receive(new Int16Array(48000 * 30), { snr: null, tail: 0 }).text;
    // receive() sets the noise from the signal's power: give it a reference of its own here.
    const noise = (cfg) => {
      modem.configure(cfg);
      modem.reset();
      modem.setFrequency(1500);
      seed = 3;
      let text = '';
      for (let s = 0; s < 30 * 10; s++) text += modem.push(Float32Array.from({ length: 4800 }, () => 0.1 * gauss())).text;
      return text.replace(/\s/g, '');
    };
    const on = noise(base), off = noise({ ...base, squelch: false });
    check(quiet === '' && on.length < 6, `30 s of noise, squelch on: ${on.length} characters printed (${JSON.stringify(on)})`);
    // (Not much: the decoder only prints when its timing search settles, which noise rarely does.)
    check(off.length >= 3, `squelch off: noise prints (${off.length} characters)`);
    modem.configure(base);
    const { pcm } = modem.encode(msg, 1500);
    const short = receive(pcm, { snr: 0, tail: 0.5 });
    check(!short.text.includes('N0XYZ K'), `the last blocks are still in the decoder half a second after the signal: ${JSON.stringify(short.text)}`);
    const flushed = receive(pcm, { snr: 0, tail: 0.5, flush: true });
    check(flushed.text.includes(msg), `flush() prints them: ${JSON.stringify(flushed.text)}`);
  }
  modem.delete();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
