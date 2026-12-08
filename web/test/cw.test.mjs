// The CW mode:  node web/test/cw.test.mjs [path/to/cw.mjs]
// Checks the text helpers (prosigns, callsigns, macros, the log entry), then, if fldigi's CW modem
// has been built (modem/build-wasm/cw.mjs, or the path given), sends text with its keyer and
// decodes it back through cw-engine.js, the code the page's worker runs, at 48 kHz: 12, 20 and
// 30 WPM with noise and the signal off the receive frequency, a speed change in the middle of a
// transmission, Farnsworth spacing, the key shape, the squelch, and that the CW ID's Morse table
// (ops.js) is fldigi's. Without a build that part is skipped: CI's first test job runs before the
// modems are built, and its build job runs this file again with them.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { MORSE, PROSIGNS, prosignChars, morseElements } from '../ops.js';
import { expandMacro, MACROS, keyerText, unsendable, cwLogEntry, validRst } from '../modes/cw/text.js';
import { isCallsign as looksLikeCall, splitCalls } from '../modes/keyboard/text.js';
import { createEngine, CW_AMP } from '../modes/cw/cw-engine.js';
import { toAdif } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Text');
{
  check(prosignChars('73 <AR> <sk> <BT>') === '73 > % =', 'prosigns <AR> <SK> <BT> become fldigi\'s > % =');
  check(Object.keys(PROSIGNS).every((p) => MORSE[PROSIGNS[p]]), 'every prosign has a code');
  check(keyerText('tu 73\n<SK>') === 'TU 73 %', 'keyer text: upper case, line break as a space, prosigns');
  check(unsendable('K1ABC # ~ ^', MORSE).join('') === '#^', 'characters with no code are found');
  for (const c of ['K1ABC', 'N0XYZ', 'W1AW', 'VE3ABC', '2E0ABC', 'K1ABC/P', 'VE3/K1ABC', 'dl1abc']) check(looksLikeCall(c), `${c} looks like a callsign`);
  for (const w of ['599', '5NN', '73', 'DE', 'TEST', 'CQ', 'K', '<AR>', 'R']) check(!looksLikeCall(w), `${w} doesn't`);
  const words = splitCalls('CQ DE K1ABC  K');
  check(words.map((w) => w.text).join('') === 'CQ DE K1ABC  K' && words.filter((w) => w.call).map((w) => w.text).join() === 'K1ABC', 'received text split with the callsign marked');
  check(expandMacro(MACROS.cq, { mycall: 'n0xyz' }) === 'CQ CQ CQ DE N0XYZ N0XYZ N0XYZ K', 'CQ macro');
  check(expandMacro(MACROS.de, { call: 'k1abc', mycall: 'N0XYZ' }) === 'K1ABC DE N0XYZ ', '"call de mycall" macro');
  check(validRst('599') && validRst('5NN') && validRst('57') && !validRst('699') && !validRst('5'), 'RST reports');
  const e = cwLogEntry({ call: 'k1abc', timeOn: Date.UTC(2026, 11, 7, 18, 0, 0), timeOff: Date.UTC(2026, 11, 7, 18, 5, 30), freqHz: 14050700 });
  const adif = toAdif([e], { myCall: 'N0XYZ' });
  check(/<CALL:5>K1ABC/.test(adif) && /<MODE:2>CW/.test(adif) && /<RST_SENT:3>599/.test(adif) && /<RST_RCVD:3>599/.test(adif), 'ADIF: call, MODE CW, RST 599 both ways');
  check(/<TIME_ON:6>180000/.test(adif) && /<TIME_OFF:6>180530/.test(adif) && /<FREQ:9>14.050700/.test(adif) && /<BAND:3>20m/.test(adif), 'ADIF: times on and off, frequency, band');
  // The CW ID keys prosigns too.
  check(morseElements('<AR>').map((x) => (x.on ? (x.units === 1 ? '.' : '-') : '')).join('') === '.-.-.', 'the CW ID keys <AR> as .-.-.');
}

// ---------------------------------------------------------------- the modem
const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/cw.mjs');
if (!existsSync(modPath)) {
  console.log(`\nfldigi's CW modem is not built (${modPath}): skipping the round trips. Build it with modem/modes/cw/build.sh.`);
} else {
  const { default: createCw } = await import(pathToFileURL(modPath).href);
  const m = await createCw();
  const cw = createEngine(m);
  const SR = 48000;

  console.log('One Morse table');
  {
    const differ = Object.entries(MORSE).filter(([ch, code]) => m.txLookup(ch) !== code);
    check(differ.length === 0, `ops.js MORSE (the CW ID) matches fldigi's keyer${differ.length ? ` (differ: ${differ.map(([c]) => c).join(' ')})` : ''}`);
    const missing = [];
    for (let c = 33; c < 127; c++) {
      const ch = String.fromCharCode(c);
      if (/[a-z]/.test(ch)) continue;
      if (m.txLookup(ch) && !MORSE[ch]) missing.push(ch);
    }
    check(missing.length === 0, `every character fldigi sends is in ops.js MORSE${missing.length ? ` (missing: ${missing.join(' ')})` : ''}`);
  }

  // A repeatable noise source.
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed + 0.5) / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  // White noise of this RMS gives the SNR in 2.5 kHz (the usual SSB bandwidth) for the keyer's level.
  const sigmaFor = (snrDb) => Math.sqrt(((CW_AMP ** 2 / 2) / 10 ** (snrDb / 10)) * (SR / 2) / 2500);
  // pieces of Int16 keying, one after the other, with a second of noise before and after.
  function air(pieces, sigma) {
    const len = pieces.reduce((s, p) => s + p.length, 0);
    const out = new Float32Array(SR + len + SR);
    let at = SR;
    for (const p of pieces) { for (let i = 0; i < p.length; i++) out[at + i] = p[i] / 32767; at += p.length; }
    for (let i = 0; i < out.length; i++) out[i] += sigma * gauss();
    return out;
  }
  // Fed as the sound card does: ~100 ms blocks.
  function receive(samples) {
    let text = '';
    for (let i = 0; i < samples.length; i += 4800) text += cw.push(samples.subarray(i, i + 4800));
    return text;
  }
  const words = (s) => s.trim().split(/\s+/);
  const endsWith = (got, want) => words(got).slice(-words(want).length).join(' ') === words(want).join(' ');
  // The share of the words of want that came through, in order (longest common subsequence).
  function wordScore(got, want) {
    const a = words(got), b = words(want);
    const t = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) t[i][j] = a[i - 1] === b[j - 1] ? t[i - 1][j - 1] + 1 : Math.max(t[i - 1][j], t[i][j - 1]);
    return t[a.length][b.length] / b.length;
  }
  const RX_HZ = 700, OFFSET = 40;   // the signal sits 40 Hz above the receive frequency
  const fresh = (wpm = 20) => { cw.configure({ freq: RX_HZ, bandwidth: 150, matched: false, wpm, track: true, squelchOn: false, squelch: 0 }); cw.reset(); };

  console.log('Round trips at 48 kHz, 40 Hz off frequency');
  const TEXT = 'CQ CQ DE K1ABC K1ABC PSE K <BT> THE QUICK BROWN FOX 73 <AR>';
  const AFTER = 'DE K1ABC K1ABC PSE K <BT> THE QUICK BROWN FOX 73 <AR>';
  for (const wpm of [12, 20, 30]) {
    fresh(20);   // the receiver starts at 20 WPM and has to find the speed
    const pcm = cw.encode(keyerText(TEXT), { wpm, hz: RX_HZ + OFFSET });
    // Strong (20 dB SNR in 2.5 kHz): word for word, once the speed tracking has settled (the
    // first character or two can go while it does).
    const clean = receive(air([pcm], sigmaFor(20)));
    check(endsWith(clean, AFTER), `${wpm} WPM, 20 dB SNR: "${clean.trim()}"`);
    // Weak (3 dB SNR in 2.5 kHz, 15 dB in the 150 Hz filter): nearly all of it.
    fresh(20);
    const got = receive(air([pcm], sigmaFor(3)));
    const score = wordScore(got, AFTER);
    check(score >= 0.8, `${wpm} WPM, 3 dB SNR: ${Math.round(score * 100)}% of the words, "${got.trim()}"`);
    const heard = cw.state().wpm;
    check(Math.abs(heard - wpm) <= 2, `${wpm} WPM: the speed heard is ${heard} WPM`);
  }

  console.log('Speed changes in the middle of a transmission');
  for (const [w1, w2] of [[20, 30], [30, 15]]) {
    fresh(20);
    const a = cw.encode(keyerText('VVV DE W1AW W1AW TEST ONE '), { wpm: w1, hz: RX_HZ + OFFSET });
    const b = cw.encode(keyerText('NOW N0XYZ N0XYZ TEST TWO <AR>'), { wpm: w2, hz: RX_HZ + OFFSET });
    const got = receive(air([a, b], sigmaFor(10)));
    // The first word after the change can be lost while the tracking catches up (fldigi follows
    // changes up to about 2x; a dot under half the old dot is taken as noise).
    check(/W1AW W1AW TEST ONE/.test(got) && endsWith(got, 'N0XYZ TEST TWO <AR>'), `${w1} then ${w2} WPM: "${got.trim()}"`);
    check(Math.abs(cw.state().wpm - w2) <= 2, `${w1} then ${w2} WPM: ends hearing ${cw.state().wpm} WPM`);
  }

  console.log('Farnsworth spacing');
  {
    const plain = cw.encode('PARIS PARIS PARIS', { wpm: 25, hz: 700 });
    const farns = cw.encode('PARIS PARIS PARIS', { wpm: 25, farnsworth: 12, hz: 700 });
    // PARIS is 50 units: 3 at 25 WPM take 7.2 s; at 12 WPM overall, 15 s (less the last word space).
    check(Math.abs(plain.length / SR - 3 * 50 * 0.048 + 4 * 0.048) < 0.3, `25 WPM: 3 PARIS in ${(plain.length / SR).toFixed(2)} s`);
    check(farns.length / SR > 12.5, `25 WPM characters at 12 WPM Farnsworth: ${(farns.length / SR).toFixed(2)} s`);
    // The characters keep their 25 WPM shape: the first dot (P is .--.) lasts 48 ms either way.
    const firstOn = (pcm) => { const a = pcm.findIndex((v) => Math.abs(v) > 300); let b = a; let quiet = 0; while (quiet < 200) { quiet = Math.abs(pcm[b]) > 300 ? 0 : quiet + 1; b++; } return (b - 200 - a) / SR; };
    check(Math.abs(firstOn(farns) - firstOn(plain)) < 0.002, `same element length (${(firstOn(farns) * 1000).toFixed(0)} ms)`);
    // fldigi's decoder takes Farnsworth's long letter gaps for word spaces ("P A R I S"), as
    // fldigi itself does: its decoder is not changed here.
  }

  console.log('Key shape and level');
  {
    const pcm = cw.encode('T', { wpm: 20, hz: 700 });
    let peak = 0;
    for (const v of pcm) peak = Math.max(peak, Math.abs(v));
    check(Math.abs(peak / 32767 - CW_AMP) < 0.01, `peak ${(peak / 32767).toFixed(3)}: the same average power as a HamDRM picture`);
    // fldigi's raised-cosine edges: 4 ms from nothing to full, no step.
    const start = pcm.findIndex((v) => Math.abs(v) > 30);
    let maxIn1ms = 0;
    for (let i = start; i < start + 0.001 * SR; i++) maxIn1ms = Math.max(maxIn1ms, Math.abs(pcm[i]));
    check(maxIn1ms / peak < 0.25, `rises over a few ms (1 ms in: ${(100 * maxIn1ms / peak).toFixed(0)}% of full)`);
    // Narrow: almost all the power within 100 Hz of the tone.
    const power = (f) => { let re = 0, im = 0; for (let i = 0; i < pcm.length; i++) { re += pcm[i] * Math.cos(2 * Math.PI * f * i / SR); im += pcm[i] * Math.sin(2 * Math.PI * f * i / SR); } return re * re + im * im; };
    const at = power(700), off = Math.max(power(900), power(500), power(1200));
    check(10 * Math.log10(at / off) > 40, `clicks: 200 Hz and more off the tone is ${(10 * Math.log10(at / off)).toFixed(0)} dB down`);
  }

  console.log('Squelch');
  {
    fresh(20);
    cw.configure({ squelchOn: true, squelch: 50 });
    const noise = receive(air([], sigmaFor(0)));
    check(noise.trim() === '', `noise alone, squelch 50: nothing printed ("${noise.trim()}")`);
    const got = receive(air([cw.encode('VVV TEST K1ABC', { wpm: 20, hz: RX_HZ })], sigmaFor(20)));
    check(endsWith(got, 'TEST K1ABC'), `a strong signal opens it: "${got.trim()}"`);
    cw.configure({ squelchOn: false });
  }

  console.log('While transmitting');
  {
    fresh(20);
    cw.txActive(true);
    const got = receive(air([cw.encode('TEST TEST', { wpm: 20, hz: RX_HZ })], 0.01));
    cw.txActive(false);
    check(got === '', 'our own signal is not decoded');
  }
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
