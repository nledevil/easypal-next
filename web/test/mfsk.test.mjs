// MFSK:  node web/test/mfsk.test.mjs [path/to/mfsk.mjs]
// Checks the helpers (the submodes, timing and airtime, what can be sent, received line endings
// and UTF-8, the ADIF mode and the log entry), then, if the modem has been built
// (modem/build-wasm/mfsk.mjs, or the path given), sends text through fldigi's MFSK and decodes it
// back at 48 kHz, as the worker does (modes/mfsk/mfsk-core.js, fed in 100 ms blocks): several
// submodes through noise; where the tones are (the waterfall mark); the AFC pulling a signal in
// from off frequency; a waterfall click 20-40 Hz off snapping to the signal and copying it; an over
// streamed in pieces with idle between, decoded back exactly; reverse; and the squelch on noise.
// Without a build that part is skipped: CI's web tests run before the modems are built, and its
// build job runs this file again with them.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { MfskModem, SUBMODES, DEFAULT_SUBMODE, submode, timing, airtime, varicodeBits, sendable, prepare, RxText, adifMode, qsoEntry, cqText, callDeText } from '../modes/mfsk/mfsk-core.js';
import { toAdif, loggable } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Submodes and timing');
{
  const t = timing('MFSK16');
  check(t.spacing === 15.625 && t.tones === 16 && t.width === 250 && t.bandwidth === 234.375 && t.bps === 31.25, 'MFSK16: 16 tones 15.625 Hz apart, 250 Hz wide, 31.25 data bits a second');
  check(timing('MFSK4').tones === 32 && timing('MFSK4').width === 125 && timing('MFSK31').tones === 8, 'MFSK4: 32 tones in 125 Hz; MFSK31: 8 tones');
  check(Math.abs(timing('MFSK22').spacing - 11025 / 512) < 1e-9, 'MFSK22 at fldigi\'s 11025 Hz rate');
  check(submode('junk').id === DEFAULT_SUBMODE && DEFAULT_SUBMODE === 'MFSK16', 'MFSK16 is the default');
  check(['MFSK4', 'MFSK8', 'MFSK11', 'MFSK16', 'MFSK22', 'MFSK31', 'MFSK32', 'MFSK64', 'MFSK128'].every((id) => SUBMODES.some((s) => s.id === id)), 'MFSK4, 8, 11, 16, 22, 31, 32, 64 and 128 are there');
  check(varicodeBits(32) === 3 && varicodeBits(101) === 4 && varicodeBits(0) === 11 && varicodeBits(128) === 12, 'IZ8BLY varicode lengths, the separator included (space 3 bits, e 4, NUL 11)');
  check(airtime('CQ CQ', 'MFSK16') > 6 && airtime('CQ CQ', 'MFSK16') < 9, `airtime of CQ CQ in MFSK16: ${airtime('CQ CQ', 'MFSK16').toFixed(2)} s`);
}

console.log('What can be sent');
{
  const s = sendable('Grüße 73\r\nok\x05\x07\tx\b');
  check(s.text === 'Grüße 73\nok\tx\b', `any text, CR LF as LF; ENQ (fldigi's picture start) and bell dropped: ${JSON.stringify(s.text)}`);
  check(prepare('cq\nde') === 'cq\nde', 'what the echo shows: as typed');
}

console.log('Received text');
{
  const r = new RxText();
  const enc = new TextEncoder();
  const parts = ['\r\x02\rCQ\r', '\nB\rC', '\r\n\x07D\t\b\n\r\x04\r'].map((s) => r.add(enc.encode(s)));
  check(parts.join('') === '\nCQ\nB\nC\nD\t\b\n\n', `fldigi's start and end (CR STX CR, CR EOT CR) one new line each; CR LF (split across pushes), CR and LF one new line; bell dropped: ${JSON.stringify(parts.join(''))}`);
  const u = enc.encode('Grüße');
  check(r.add(u.subarray(0, 3)) + r.add(u.subarray(3)) === 'Grüße', 'UTF-8 split across pushes');
}

console.log('Log');
{
  check(adifMode('MFSK16').mode === 'MFSK' && adifMode('MFSK16').submode === 'MFSK16' && adifMode('MFSK128L').submode === 'MFSK128L', 'ADIF: MFSK with its submode');
  const t0 = Date.UTC(2026, 11, 7, 18, 0, 15), t1 = t0 + 300000;
  const e = qsoEntry({ call: 'k1abc', rstSent: '599', rstRcvd: '579', timeOn: t0, now: t1, dialHz: 14072000, audioHz: 1500, submode: 'MFSK16', opName: 'Ann' });
  check(loggable(e, 'N0XYZ'), 'a QSO is a log record');
  const adif = toAdif([e], { myCall: 'N0XYZ', myGrid: 'FN42' });
  for (const f of ['<CALL:5>K1ABC', '<MODE:4>MFSK', '<SUBMODE:6>MFSK16', '<RST_SENT:3>599', '<RST_RCVD:3>579', '<TIME_ON:6>180015', '<FREQ:9>14.073500', '<NAME:3>Ann']) check(adif.includes(f), `ADIF ${f}`);
  const s = toAdif([qsoEntry({ call: 'W1AW', now: t1, submode: 'MFSK32' })], { myCall: 'N0XYZ' });
  check(s.includes('<SUBMODE:6>MFSK32') && !s.includes('<FREQ'), 'ADIF SUBMODE MFSK32, no frequency without the dial');
  check(cqText('N0XYZ').includes('CQ CQ CQ de N0XYZ N0XYZ N0XYZ') && callDeText('K1ABC', 'N0XYZ') === 'K1ABC de N0XYZ ', 'macros');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/mfsk.mjs');
if (!existsSync(modPath)) {
  console.log(`Round trip through the modem: skipped (no ${modPath}; build it with modem/modes/mfsk/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const modem = new MfskModem(m);
  let seed = 7;
  const gauss = () => {   // Box-Muller on a fixed LCG, so the test is the same every run
    const u = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) + 1) / 0x80000001;
    return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  };
  // The signal at a quarter scale after 1 s of noise, then 2 s more, at this S/N: the signal's
  // power against the noise's in 2500 Hz (white noise at 48 kHz spreads over 24 kHz). snr null:
  // no noise. Fed to the receiver in 100 ms blocks, tuned to rxHz.
  const receive = (pcm, { snr = null, rxHz = 1500, tail = 2 } = {}) => {
    const sig = Float32Array.from(pcm, (v) => 0.25 * v / 32768);
    let p = 0;
    for (const v of sig) p += v * v;
    p /= sig.length || 1;
    const sigma = snr === null ? 0 : Math.sqrt(p / 10 ** (snr / 10) * 24000 / 2500);
    const n = sig.length + 48000 + Math.round(48000 * tail);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = i - 48000;
      x[i] = (k >= 0 && k < sig.length ? sig[k] : 0) + sigma * gauss();
    }
    modem.reset();
    modem.setFrequency(rxHz);
    let text = '', last = null;
    const freqs = [];
    for (let i = 0; i < n; i += 4800) { last = modem.push(x.subarray(i, i + 4800)); text += last.text; freqs.push(last.freq); }
    return { ...last, text, freqs };
  };
  const base = { submode: 'MFSK16', reverse: false, afc: true, squelch: true, squelchLevel: 20 };
  const roundTrip = (cfg, sent, { txHz = 1500, ...rx } = {}) => {
    modem.configure({ ...base, ...cfg });
    const enc = modem.encode(sent, txHz);
    return { ...receive(enc.pcm, rx), enc };
  };
  const msg = 'CQ CQ DE N0XYZ N0XYZ K';

  console.log('The modem');
  {
    modem.configure(base);
    const i = modem.info();
    check(i.samplerate === 8000 && i.tones === 16 && i.spacing === 15.625 && i.symbits === 4, `fldigi's MFSK16: ${JSON.stringify(i)}`);
    for (const s of SUBMODES) {
      modem.configure({ submode: s.id });
      const j = modem.info();
      if (j.samplerate !== s.rate || j.tones !== s.tones || j.symlen !== s.symlen || j.symbits !== s.symbits || j.depth !== s.depth) check(false, `${s.id}: the page's numbers match the modem's`);
    }
    check(true, 'every submode: the page\'s numbers match the modem\'s');
  }

  console.log('Round trip through the modem (fldigi MFSK at 48 kHz, through noise)');
  // S/N in 2500 Hz: the wide fast modes spread their power over more of it.
  for (const [id, snr] of [['MFSK4', -12], ['MFSK8', -9], ['MFSK11', -9], ['MFSK16', -6], ['MFSK22', -6], ['MFSK31', 0], ['MFSK32', -3], ['MFSK64', 3], ['MFSK128', 9], ['MFSK64L', 6]]) {
    const r = roundTrip({ submode: id, squelchLevel: id.endsWith('L') ? 5 : 20 }, msg, { snr, tail: id.endsWith('L') ? 3 : 2 });
    const secs = r.enc.pcm.length / 48000;
    const ok = r.text.includes(msg);
    check(ok, `${id} at ${snr} dB: ${JSON.stringify(r.text)}`);
    if (!ok) continue;
    check(Math.abs(secs - airtime(msg, id)) < 0.01, `    ${secs.toFixed(2)} s on the air, as airtime() works out (${airtime(msg, id).toFixed(2)})`);
    check(r.enc.echo.map((e) => e.ch).join('') === msg && r.enc.echo.every((e, k) => k === 0 || e.t > r.enc.echo[k - 1].t) && r.enc.echo.at(-1).t < secs,
      '    the echo lists each character sent, in order, within the audio');
  }

  console.log('Where the tones are (the waterfall mark)');
  for (const [id, hz] of [['MFSK16', 1500], ['MFSK31', 1200], ['MFSK11', 1000]]) {
    // A long run of one byte sends every tone; the spectrum's peaks must fall on the tone grid
    // of the mark: tones spacings, the lowest half the bandwidth below hz.
    modem.configure({ ...base, submode: id });
    const t = timing(id);
    const { pcm } = modem.encode('e'.repeat(120) + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', hz);
    const power = (f) => {   // a DFT bin over the middle of the signal
      let re = 0, im = 0;
      const a = Math.floor(pcm.length * 0.2), b = Math.floor(pcm.length * 0.9);
      for (let i = a; i < b; i++) { const ph = 2 * Math.PI * f * i / 48000; re += pcm[i] * Math.cos(ph); im += pcm[i] * Math.sin(ph); }
      return re * re + im * im;
    };
    const low = hz - t.bandwidth / 2, high = hz + t.bandwidth / 2;
    const on = Math.min(power(low), power(high));
    const edge = Math.max(power(low - t.spacing / 2), power(high + t.spacing / 2));
    const outside = Math.max(power(low - t.spacing), power(high + t.spacing));
    check(on > 4 * edge && on > 100 * outside, `${id} on ${hz} Hz: tones from ${low.toFixed(1)} to ${high.toFixed(1)} Hz; at the mark's edges (${(low - t.spacing / 2).toFixed(1)} Hz, ${t.width.toFixed(1)} wide) ${(10 * Math.log10(on / edge)).toFixed(0)} dB down, a spacing outside ${(10 * Math.log10(on / outside)).toFixed(0)} dB`);
  }

  console.log('AFC');
  // Tuned off by more than an eighth of a tone spacing, at 6 dB S/N: over the last quarter of a
  // longer over the receiver sits, on average, within an eighth of a spacing of the signal (fldigi's
  // AFC overshoots and wanders a little: it steers by the phase of repeated tones).
  for (const [id, off] of [['MFSK16', 3], ['MFSK16', -3.5], ['MFSK32', 7], ['MFSK128', -25]]) {
    const long = (msg + ' ').repeat(6);
    const r = roundTrip({ submode: id }, long, { txHz: 1500 + off, rxHz: 1500, snr: 6 });
    const blocks = Math.floor(r.enc.pcm.length / 4800);
    const q = r.freqs.slice(10 + Math.floor(blocks * 0.75), 10 + blocks);
    const at = q.reduce((a, b) => a + b, 0) / q.length;
    check(r.text.includes(msg) && Math.abs(off) > timing(id).spacing / 8 && Math.abs(at - (1500 + off)) < timing(id).spacing / 8,
      `${id} ${off > 0 ? '+' : ''}${off} Hz off: the receiver moves from 1500 to ${at.toFixed(2)} Hz and copies`);
  }
  {
    const r = roundTrip({ submode: 'MFSK16', afc: false }, msg, { txHz: 1503, rxHz: 1500, snr: 6 });
    check(r.freq === 1500 && r.text.includes(msg), `AFC off: the receiver stays at ${r.freq} Hz (and copies 3 Hz off)`);
    const far = roundTrip({ submode: 'MFSK16' }, msg, { txHz: 1500 + 15.625, rxHz: 1500, snr: 6 });
    check(!far.text.includes('N0XYZ'), `a whole tone spacing off: no copy (${JSON.stringify(far.text)})`);
  }

  console.log('A click on the waterfall snaps to the signal (our search: fldigi\'s MFSK has none)');
  {
    // Noise from a 32-bit LCG (Math.imul): the generator above loses bits to floating point and
    // has spectral lines, which a long FFT sees.
    let s32 = 99;
    const rnd = () => { s32 = (Math.imul(s32, 1664525) + 1013904223) >>> 0; return (s32 + 1) / 4294967297; };
    const g = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
    // The signal on txHz (or several), the receiver on clickHz, clicked (searched) clickAt seconds
    // in; the text before and after the click.
    const clicked = (sigs, { clickHz = 1500, clickAt = 4, snr = null, secs = null } = {}) => {
      const parts = sigs.map((p) => Float32Array.from(p, (v) => 0.25 * v / 32768));
      let pw = 0;
      for (const v of parts[0]) pw += v * v;
      pw /= parts[0].length;
      const sigma = snr === null ? 0 : Math.sqrt(pw / 10 ** (snr / 10) * 24000 / 2500);
      const n = secs ? Math.round(secs * 48000) : Math.max(...parts.map((p) => p.length)) + 96000;
      modem.reset();
      modem.setFrequency(clickHz);
      let before = '', after = '', snapped = null;
      for (let i = 0; i < n; i += 4800) {
        if (snapped === null && i >= clickAt * 48000) snapped = modem.setFrequency(clickHz, true);
        const x = new Float32Array(4800);
        for (let j = 0; j < 4800; j++) {
          let v = sigma * g();
          for (const p of parts) v += i + j < p.length ? p[i + j] : 0;
          x[j] = v;
        }
        const r = modem.push(x);
        if (snapped === null) before += r.text; else after += r.text;
      }
      return { snapped, before, after };
    };
    const long = (msg + ' ').repeat(5);
    for (const [id, off, snr, at] of [['MFSK16', 20, 0, 4], ['MFSK16', -27, 0, 4], ['MFSK16', 40, -6, 4], ['MFSK16', -38, 3, 3], ['MFSK32', 33, 3, 3], ['MFSK31', -40, 3, 3], ['MFSK8', 25, 0, 10], ['MFSK22', -30, 0, 4]]) {
      modem.configure({ ...base, submode: id });
      const { pcm } = modem.encode(long, 1500 + off);
      const r = clicked([pcm], { snr, clickAt: at });
      const err = r.snapped - (1500 + off);
      check(!r.before.includes('N0XYZ') && Math.abs(err) < timing(id).spacing / 4 && r.after.includes(msg),
        `${id} ${off > 0 ? '+' : ''}${off} Hz from the click, ${snr} dB: no copy at the click; ${at} s in, a click snaps to ${r.snapped.toFixed(1)} Hz (${err >= 0 ? '+' : ''}${err.toFixed(1)}) and it copies`);
    }
    {
      // Without the search, the same click 20 Hz off copies nothing (MFSK16 needs about 8 Hz).
      modem.configure(base);
      const { pcm } = modem.encode(long, 1520);
      const r = receive(pcm, { snr: 0, rxHz: 1500 });
      check(!r.text.includes('N0XYZ'), 'without it, 20 Hz off copies nothing');
      // Nothing there: the receiver stays on the click.
      const q = clicked([new Int16Array(48000)], { snr: null, secs: 6 });
      modem.reset();
      for (let i = 0; i < 6 * 10; i++) modem.push(Float32Array.from({ length: 4800 }, () => 0.05 * g()));
      const noise = modem.search(1500);
      check(q.snapped === 1500 && !noise.found && modem.setFrequency(1500, true) === 1500, `noise alone: no signal (level ${noise.level.toFixed(2)}, found over 2); the receiver stays on the click`);
      // Two signals 400 Hz apart: each click finds its own; one out of reach is left alone.
      const a = modem.encode(long, 1310).pcm, b = modem.encode('RST 599 QTH NEAR BOSTON '.repeat(4), 1730).pcm;
      const ra = clicked([a, b], { clickHz: 1340, snr: 3 }), rb = clicked([a, b], { clickHz: 1700, snr: 3 });
      check(Math.abs(ra.snapped - 1310) < 4 && ra.after.includes(msg) && Math.abs(rb.snapped - 1730) < 4 && rb.after.includes('QTH NEAR BOSTON'),
        `two signals (1310, 1730 Hz): a click at 1340 snaps to ${ra.snapped.toFixed(1)}, at 1700 to ${rb.snapped.toFixed(1)}, each copied`);
      const far = clicked([b], { clickHz: 1500, snr: 3 });
      check(far.snapped === 1500, `a signal 230 Hz away (beyond half its width and two spacings, 156 Hz) is left alone: ${far.snapped}`);
    }
    modem.configure(base);
  }

  console.log('Reverse');
  {
    const r = roundTrip({ reverse: true }, msg, { snr: 0 });
    check(r.text.includes(msg), 'reverse sent and received');
    modem.configure({ ...base, reverse: true });
    const { pcm } = modem.encode(msg, 1500);
    modem.configure(base);
    check(!receive(pcm, { snr: 0 }).text.includes('N0XYZ'), 'reverse sent, normal received: no copy');
  }

  console.log('Characters');
  {
    const text = 'Grüße aus Köln, 73 ° ±1 €\nnext line';
    const r = roundTrip({}, text, { snr: 0 });
    check(r.text.includes(text), `8-bit characters (UTF-8) and a new line: ${JSON.stringify(r.text)}`);
  }

  console.log('Streamed transmission');
  for (const id of ['MFSK16', 'MFSK31', 'MFSK22', 'MFSK4']) {
    modem.configure({ ...base, submode: id });
    modem.txStart(1520);
    const pieces = ['CQ CQ ', '', '', '', 'DE N0XYZ ', '', 'K1ABC\n', 'K'];
    const parts = [], starts = [];
    let at = 0;
    for (const p of pieces) {
      const r = modem.txAdd(prepare(p), { minSamples: p ? 0 : 12000 });
      check(r.starts.length === p.length && (p || r.pcm.length >= 12000), `    ${id} ${JSON.stringify(p)}: ${p ? 'a start for each character' : 'idle'}, ${(r.pcm.length / 48000).toFixed(2)} s`);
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
    const sent = prepare(pieces.join(''));
    const got = receive(pcm, { rxHz: 1520, tail: 1 });
    // The idle (a null and zero bits) prints nothing: what comes out is exactly what was typed,
    // between fldigi's start and end of the over.
    check(got.text === '\n' + sent + '\n', `${id}: typed in ${pieces.length} pieces with idle between, decoded back exactly: ${JSON.stringify(got.text)}`);
    check(receive(pcm, { snr: 3, rxHz: 1520 }).text.includes(sent), '    and through noise at 3 dB');
    check(starts.every((x, i) => i === 0 || x > starts[i - 1]) && starts.at(-1) < pcm.length, '    each character\'s start in order, within the audio');
    let jump = 0;
    for (let i = 1; i < pcm.length; i++) jump = Math.max(jump, Math.abs(pcm[i] - pcm[i - 1]));
    check(jump < 0.3 * 32768, `    the pieces join without a click (largest step ${(jump / 32768).toFixed(3)})`);
  }

  console.log('Squelch');
  {
    const noise = (cfg) => {
      modem.configure({ ...base, ...cfg });
      modem.reset();
      modem.setFrequency(1500);
      seed = 3;
      let text = '';
      for (let s = 0; s < 30 * 10; s++) text += modem.push(Float32Array.from({ length: 4800 }, () => 0.1 * gauss())).text;
      return text.replace(/\s/g, '');
    };
    const on = noise({}), off = noise({ squelch: false });
    check(on.length === 0, `30 s of noise, squelch on at 20: ${on.length} characters printed`);
    check(off.length >= 10, `squelch off: noise prints (${off.length} characters)`);
  }
  modem.delete();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
