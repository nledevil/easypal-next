// THOR and DominoEX:  node web/test/thor.test.mjs [path/to/thor.mjs]
// Checks the helpers (the submodes and their timing, what DominoEX's FEC can send, the ADIF mode
// and the log entry), then, if the modem has been built (modem/build-wasm/thor.mjs, or the path
// given), sends text through fldigi's THOR and DominoEX and decodes it back at 48 kHz, as the
// worker does (modes/thor/thor-core.js, fed in 100 ms blocks): the submodes' numbers against
// fldigi's modems, the airtime against the audio for every submode, round trips through noise and
// off frequency in several submodes of each, DominoEX's FEC, 8-bit text, reverse, the squelch on
// noise, and a streamed over (in pieces with idle between, our callsign as the idle text)
// decoding back exactly. Without a build that part is skipped: CI's web tests run before the
// modems are built, and its build job runs this file again with them.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ThorModem, SUBMODES, DEFAULT_SUBMODE, submodeOf, isSubmode, isDominoex, modeName, timing, airtime, sendable, prepare, adifMode, qsoEntry, cqText, callDeText } from '../modes/thor/thor-core.js';
import { toAdif, loggable } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Submodes and timing');
{
  check(SUBMODES.filter((s) => s.family === 'thor').length === 15 && SUBMODES.filter((s) => s.family === 'dominoex').length === 9, 'fldigi\'s 15 THOR and 9 DominoEX submodes');
  check(isSubmode(DEFAULT_SUBMODE) && submodeOf('junk').id === 'thor-16' && !isSubmode('thor-3'), 'the default, THOR 16, for anything unknown');
  const t = timing('thor-16');
  check(t.baud === 15.625 && t.spacing === 15.625 && t.bandwidth === 281.25, 'THOR 16: 15.625 baud, tones 15.625 Hz apart, 281.25 Hz wide');
  const d = timing('dominoex-11');
  check(Math.abs(d.baud - 10.7666) < 1e-3 && Math.abs(d.bandwidth - 193.8) < 0.1 && d.sampleRate === 11025, 'DominoEX 11: 10.77 baud at 11025 Hz, 193.8 Hz wide');
  check(timing('thor-25x4').bandwidth === 1800 && timing('thor-micro').bandwidth === 36, 'THOR 25 x4 is 1800 Hz wide (4 bins between tones), THOR Micro 36 Hz');
  check(modeName('thor-50x2') === 'THOR 50 x2' && modeName('dominoex-micro') === 'DominoEX Micro' && isDominoex('dominoex-4') && !isDominoex('thor-4'), 'names as fldigi\'s menu');
}

console.log('What can be sent');
{
  const o = sendable('Grüße\t73\r\nok', { submode: 'thor-16' });
  check(o.text === 'Grüße\t73\nok' && o.dropped.length === 0, 'THOR: any text, CR LF as LF (as fldigi sends a new line)');
  check(sendable('a\tb€', { submode: 'thor-16', fec: true }).text === 'a\tb€', 'FEC is DominoEX\'s only');
  const f = sendable('cq de n0xyz\ttest € Grüße\nok', { submode: 'dominoex-16', fec: true });
  check(f.text === 'cq de n0xyztest  Grüe\rok', `DominoEX FEC: a new line as CR (${JSON.stringify(f.text)})`);
  check(f.dropped.join('') === '\t€ß', 'DominoEX FEC: says what it would garble (tab, and characters with a byte from 127 to 159)');
  check(prepare('a\nb', { submode: 'dominoex-16', fec: true }) === 'a\nb', 'the echo shows a new line as a new line');
}

console.log('Log');
{
  check(adifMode('thor-16').mode === 'THOR' && adifMode('thor-16').submode === 'THOR16', 'ADIF THOR, SUBMODE THOR16');
  check(adifMode('thor-micro').submode === 'THOR-M' && adifMode('thor-25x4').submode === 'THOR25X4' && adifMode('thor-100').submode === 'THOR100', 'ADIF THOR-M, THOR25X4, THOR100');
  check(adifMode('thor-56').submode === '' && adifMode('thor-32').submode === '', 'THOR 32 and 56: no ADIF submode');
  check(adifMode('dominoex-11').mode === 'DOMINO' && adifMode('dominoex-11').submode === 'DOM11' && adifMode('dominoex-micro').submode === 'DOM-M', 'ADIF DOMINO, SUBMODE DOM11 (DOM-M for Micro)');
  const t0 = Date.UTC(2026, 11, 7, 18, 0, 15), t1 = t0 + 300000;
  const e = qsoEntry({ call: 'k1abc', rstSent: '599', rstRcvd: '579', timeOn: t0, now: t1, dialHz: 7070000, audioHz: 1500, submode: 'thor-22' });
  check(loggable(e, 'N0XYZ') && e.mode === 'THOR 22', 'a QSO is a log record, its mode text the submode');
  const adif = toAdif([e], { myCall: 'N0XYZ', myGrid: 'FN42' });
  for (const fld of ['<CALL:5>K1ABC', '<MODE:4>THOR', '<SUBMODE:6>THOR22', '<RST_RCVD:3>579', '<TIME_ON:6>180015', '<FREQ:8>7.071500']) check(adif.includes(fld), `ADIF ${fld}`);
  const dom = toAdif([qsoEntry({ call: 'W1AW', now: t1, submode: 'dominoex-16' })], { myCall: 'N0XYZ' });
  check(dom.includes('<MODE:6>DOMINO') && dom.includes('<SUBMODE:5>DOM16'), 'ADIF MODE DOMINO SUBMODE DOM16');
  const t32 = toAdif([qsoEntry({ call: 'W1AW', now: t1, submode: 'thor-32' })], { myCall: 'N0XYZ' });
  check(t32.includes('<MODE:4>THOR') && !t32.includes('SUBMODE'), 'THOR 32: MODE THOR alone');
  check(cqText('N0XYZ').includes('CQ CQ CQ de N0XYZ N0XYZ N0XYZ') && callDeText('K1ABC', 'N0XYZ') === 'K1ABC de N0XYZ ', 'macros');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/thor.mjs');
if (!existsSync(modPath)) {
  console.log(`Round trip through the modem: skipped (no ${modPath}; build it with modem/modes/thor/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const modem = new ThorModem(m);
  let seed = 7;
  const gauss = () => {   // Box-Muller on a fixed LCG, so the test is the same every run
    const u = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) + 1) / 0x80000001;
    return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  };
  // The signal at a quarter scale after 3 s of noise (a receiver just started needs a couple of
  // seconds to settle its symbol timing and noise level, as fldigi's does), then 4 s of noise (the
  // decoder's last characters come out a little after the signal), at this S/N: the signal's
  // power against the noise's in 2500 Hz (white noise at 48 kHz spreads over 24 kHz). snr null:
  // no noise. Fed to the receiver in 100 ms blocks, tuned to rxHz. metric: the highest heard.
  const LEAD = 3 * 48000;
  const receive = (pcm, { snr = null, rxHz = 1500, tail = 4 } = {}) => {
    const sig = Float32Array.from(pcm, (v) => 0.25 * v / 32768);
    let p = 0;
    for (const v of sig) p += v * v;
    p /= sig.length || 1;
    const sigma = snr === null ? 0 : Math.sqrt(p / 10 ** (snr / 10) * 24000 / 2500);
    const n = sig.length + LEAD + Math.round(48000 * tail);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = i - LEAD;
      x[i] = (k >= 0 && k < sig.length ? sig[k] : 0) + sigma * gauss();
    }
    modem.reset();
    modem.setFrequency(rxHz);
    let text = '', sec = '', last = null, metric = 0, snrRead = null;
    for (let i = 0; i < n; i += 4800) {
      last = modem.push(x.subarray(i, i + 4800));
      text += last.text;
      sec += last.sec;
      if (i >= LEAD) metric = Math.max(metric, last.metric);
      if (last.snr !== null) snrRead = last.snr;
    }
    return { ...last, text, sec, metric, snr: snrRead };
  };
  // fldigi's squelch against the signal metric, at the page's default levels: 30 in THOR (whose
  // noise alone reads up to about 27), 10 in DominoEX (whose metric is low while it finds a new
  // signal's timing).
  const level = (submode) => (isDominoex(submode) ? 10 : 30);
  const base = { submode: 'thor-16', reverse: false, squelch: true, squelchLevel: 30, fec: false, secText: 'N0XYZ ' };
  const roundTrip = (cfg, sent, { txHz = 1500, ...rx } = {}) => {
    modem.configure({ ...base, squelchLevel: level(cfg.submode), ...cfg });
    const enc = modem.encode(sent, txHz);
    return { ...receive(enc.pcm, rx), enc };
  };
  const msg = 'CQ CQ DE N0XYZ N0XYZ K';

  console.log('The submodes against fldigi\'s modems, and the airtime');
  for (const s of SUBMODES) {
    modem.configure({ ...base, submode: s.id });
    const info = modem.info(), t = timing(s.id);
    const fecs = s.family === 'dominoex' ? [false, true] : [false];
    const lengths = fecs.map((fec) => {
      modem.configure({ ...base, submode: s.id, fec });
      const enc = modem.encode('de K1ABC\nGrüße', 1500);
      return enc.pcm.length === airtime('de K1ABC\nGrüße', { submode: s.id, fec }).samples48k;
    });
    check(info.sampleRate === t.sampleRate && info.symlen === t.symlen && Math.abs(info.bandwidth - t.bandwidth) < 1e-9 && lengths.every(Boolean),
      `${s.name}: ${t.sampleRate} Hz, ${t.symlen} samples a symbol, ${t.bandwidth.toFixed(1)} Hz wide; airtime() is the audio's length${fecs.length > 1 ? ' (and with FEC)' : ''}`);
  }

  console.log('Round trips (fldigi THOR and DominoEX at 48 kHz, through noise and off frequency)');
  let sign = 1;
  for (const [submode, snr, extra] of [['thor-8', 0], ['thor-16', 0], ['thor-22', 0], ['thor-11', 0], ['thor-25x4', 3], ['thor-50x1', 3], ['thor-100', 3],
    ['dominoex-8', 6], ['dominoex-11', 6], ['dominoex-16', 6], ['dominoex-22', 6], ['dominoex-88', 10], ['dominoex-16', 6, { fec: true }]]) {
    const cfg = { submode, ...extra };
    const t = timing(submode);
    // A tone spacing off frequency, alternately above and below.
    const off = sign * t.spacing;
    sign = -sign;
    // DominoEX's receiver finds a new signal's symbol timing over its first dozen symbols or so,
    // and the over's first character or two after its short preamble can come out wrong (fldigi's
    // does the same, fed its own audio at its own sample rate): a word goes first here.
    const sent = isDominoex(submode) ? `RYRY ${msg}` : msg;
    const r = roundTrip(cfg, sent, { txHz: 1500 + off, rxHz: 1500, snr });
    const ok = r.text.includes(msg);
    check(ok, `${modeName(submode)}${extra?.fec ? ' FEC' : ''} at ${snr} dB, ${off > 0 ? '+' : ''}${off.toFixed(1)} Hz off: ${JSON.stringify(r.text.trim())}`);
    if (!ok) continue;
    check(r.enc.echo.map((e) => e.ch).join('') === sent && r.enc.echo.every((e, i) => i === 0 || e.t > r.enc.echo[i - 1].t), '    the echo lists each character sent, in order');
    check(r.metric >= 30 && r.snr !== null, `    signal metric up to ${r.metric.toFixed(0)}, s/n ${r.snr} dB`);
  }

  console.log('Characters and reverse');
  {
    const text = 'Grüße aus Köln, 73 ° ±1 €\nnext line';
    const r = roundTrip({ submode: 'thor-22' }, text, { snr: 6 });
    check(r.text.includes(text), `THOR: 8-bit characters (UTF-8) and a new line: ${JSON.stringify(r.text.trim())}`);
    const d = roundTrip({ submode: 'dominoex-11' }, `RYRY ${text}`, { snr: 10 });
    check(d.text.includes(text), `DominoEX: the same: ${JSON.stringify(d.text.trim())}`);
    const f = roundTrip({ submode: 'dominoex-16', fec: true }, 'line one\nline two', { snr: 10 });
    check(f.enc.text === 'line one\nline two' && f.text.includes('line one\nline two'), `DominoEX FEC: a new line, sent as CR: ${JSON.stringify(f.text.trim())}`);
    const rev = roundTrip({ submode: 'thor-16', reverse: true }, msg, { snr: 6 });
    check(rev.text.includes(msg), 'reverse sent and received');
    modem.configure({ ...base, reverse: true });
    const { pcm } = modem.encode(msg, 1500);
    modem.configure(base);
    check(!receive(pcm, { snr: 6 }).text.includes('N0XYZ'), 'reverse sent, normal received: no copy');
  }

  console.log('Squelch');
  for (const submode of ['thor-16', 'dominoex-16']) {
    const noise = (cfg) => {
      modem.configure({ ...base, submode, squelchLevel: level(submode), ...cfg });
      modem.reset();
      modem.setFrequency(1500);
      seed = 3;
      let text = '';
      for (let s = 0; s < 30 * 10; s++) text += modem.push(Float32Array.from({ length: 4800 }, () => 0.1 * gauss())).text;
      return text.replace(/\s/g, '');
    };
    const on = noise({}), off = noise({ squelch: false });
    check(on.length <= 8, `${modeName(submode)}: 30 s of noise, squelch on (${level(submode)}): ${on.length} characters printed (${JSON.stringify(on)})`);
    check(off.length >= 10, `    squelch off: noise prints (${off.length} characters)`);
  }

  console.log('Streamed transmission');
  for (const cfg of [{ submode: 'thor-16' }, { submode: 'thor-22' }, { submode: 'dominoex-11' }, { submode: 'dominoex-16', fec: true }]) {
    modem.configure({ ...base, squelchLevel: level(cfg.submode), ...cfg });
    modem.txStart(1510);
    const pieces = ['CQ CQ ', '', '', '', '', 'DE N0XYZ ', '', 'K1ABC\n', 'K'];
    const parts = [], starts = [];
    let at = 0, eachStart = true;
    for (const p of pieces) {
      const r = modem.txAdd(prepare(p, cfg), { minSamples: p ? 0 : 12000 });
      eachStart &&= r.starts.length === p.length && r.starts.every((x) => x >= 0 && x < r.pcm.length);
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
    const sent = prepare(pieces.join(''), cfg);
    const name = `${modeName(cfg.submode)}${cfg.fec ? ' FEC' : ''}`;
    check(eachStart, `${name}: a start for each character, within its piece`);
    const got = receive(pcm, { snr: 10, rxHz: 1500 });
    // fldigi's over: CR STX CR first and CR EOT CR last, so the text comes out between new lines.
    check(got.text.includes(`\n${sent}\n`), `    typed in ${pieces.length} pieces with idle between, decoded back exactly: ${JSON.stringify(got.text)}`);
    check(starts.every((x, i) => i === 0 || x > starts[i - 1]) && starts.at(-1) < pcm.length, '    each character\'s start in order, within the audio');
    // A click is a jump in the slope: the second difference of a 3 kHz tone at full scale is
    // under 0.16 of it; a step of half full scale would be 0.5.
    let jump = 0;
    for (let i = 2; i < pcm.length; i++) jump = Math.max(jump, Math.abs(pcm[i] - 2 * pcm[i - 1] + pcm[i - 2]));
    check(jump < 0.16 * 29000, `    no click where the pieces join (largest second difference ${(jump / 29000).toFixed(3)} of full scale)`);
    check(cfg.fec || got.sec.includes('N0XYZ'), `    the idle text heard: ${JSON.stringify(got.sec)}`);
  }
  modem.delete();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
