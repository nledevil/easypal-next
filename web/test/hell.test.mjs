// Hell:  node web/test/hell.test.mjs [path/to/hell.mjs]
// Checks the helpers (the modes, what can be sent, a character's columns, the raster and the echo
// painter, the busy detector, the ADIF mode and the log entry), then, if the modem has been built
// (modem/build-wasm/hell.mjs, or the path given), sends text through fldigi's Hell modem and
// receives it back at 48 kHz, as the worker does (modes/hell/hell-core.js, fed in 100 ms blocks).
// Hell is read by eye, not decoded, so the check is a picture's: the columns painted are matched
// against the text's own pixels from the font (each character's columns as fldigi sends them,
// stretched over the receive height), at the best time offset, and must match far better than a
// different text does. Every mode, through noise and off frequency; the airtime against the audio;
// the character starts; a streamed over in pieces, with and without idle between; reverse; the
// squelch; the echo painter against the receiver; blackboard and width. Without a build that part
// is skipped: CI's web tests run before the modems are built, and its build job runs this file
// again with them.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { HellModem, SUBMODES, DEFAULT_SUBMODE, submodeOf, isSubmode, isFsk, modeName, filterFor, clampFreq, FONTS, sendable, prepare,
  charColumns, airtime, BusyDetector, adifMode, qsoEntry, cqText, callDeText } from '../modes/hell/hell-core.js';
import { Raster, EchoPainter } from '../modes/hell/raster.js';
import { toAdif, loggable } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Modes');
{
  check(SUBMODES.map((s) => s.name).join(', ') === 'Feld Hell, Slow Hell, Hell X5, Hell X9, FSK Hell-245, FSK Hell-105, Hell 80', 'fldigi\'s seven Hell modes, in its order');
  check(isSubmode(DEFAULT_SUBMODE) && submodeOf('junk').id === 'feld' && !isSubmode('hell'), 'the default, Feld Hell, for anything unknown');
  check(submodeOf('feld').pixelRate === 245 && submodeOf('slow').pixelRate === 30.625 && submodeOf('x9').pixelRate === 2205 && submodeOf('hell80').pixelRate === 490, 'pixel rates: 245, 30.625, 2205, 490 a second');
  check(isFsk('fsk245') && isFsk('hell80') && !isFsk('x5') && modeName('fsk105') === 'FSK Hell-105', 'AM and FSK modes, names as fldigi\'s menu');
  check(filterFor('feld', {}) === 295 && filterFor('feld', { feld: 400 }) === 400 && filterFor('feld', { x5: 400 }) === 295 && filterFor('x9', {}) === 2400, 'the filter: kept by mode, else the mode\'s (X9 at the slider\'s 2400)');
  check(filterFor('feld', { feld: 5000 }) === 2400 && filterFor('feld', { feld: 3 }) === 295 && filterFor('feld', { feld: 302 }) === 300, 'the filter: 10-2400 in steps of 5, as fldigi\'s slider');
  check(clampFreq(100, 295) === 348 && clampFreq(2950, 295) === 2853 && clampFreq(1200, 2400) === 1400 && clampFreq(1000, 295) === 1000, 'the frequency keeps the filter within 200-3000 Hz');
  check(FONTS.length === 15 && FONTS[4] === 'hell', 'fldigi\'s 15 fonts, hell (4) its default');
}

console.log('What can be sent');
{
  const s = sendable('cq de k1abc\tGrüße €\r\nok');
  check(s.text === 'cq de k1abc Gre \nok', `printable ASCII, a tab as a space, CR LF as a new line (${JSON.stringify(s.text)})`);
  check(s.dropped.join('') === 'üß€', 'the rest is left out and listed');
  check(prepare('A\nB') === 'A\nB', 'a new line stays (fldigi sends it as a space)');
  const glyphs = Array.from({ length: 95 }, () => [0x1fff, 0x1001, 0x1fff]);
  check(JSON.stringify(charColumns('A', glyphs)) === JSON.stringify([0, 0x1fff, 0x1001, 0x1fff, 0]), 'a character: a blank column, its glyph, a blank column');
  check(charColumns('A', glyphs, 2).length === 8 && charColumns(' ', glyphs).length === 5 && charColumns('\n', glyphs).length === 5, 'TX width 2 sends each column twice; a space (or new line) is five blank columns');
  const t = airtime('AB', { submode: 'feld', glyphs });
  check(Math.abs(t - (8 * 5 + 5) * 14 / 245) < 1e-9, `airtime: three dots, the text, three dots and a space (${t.toFixed(3)} s)`);
  check(Math.abs(airtime('AB', { submode: 'slow', glyphs }) / t - 8) < 1e-9, 'Slow Hell takes 8 times as long');
  check(cqText('N0XYZ') === 'CQ CQ CQ de N0XYZ N0XYZ N0XYZ pse k ' && callDeText('K1ABC', 'N0XYZ') === 'K1ABC de N0XYZ ', 'macros, on one line');
}

console.log('Raster and echo');
{
  const r = new Raster({ width: 20, height: 30, columnHeight: 4 });
  check(r.rows === 5 && r.rhs === 5 && r.buf.every((v) => v === 255), 'rows of the column height and a pixel between lines (fldigi\'s Nrows), white');
  r.data(Uint8Array.of(0, 10, 20, 30));
  const at = (x, y) => r.buf[y * r.width + x];
  const bottom = (r.rows - 1) * r.rhs;   // the line columns are painted into
  check(at(0, bottom + 3) === 0 && at(0, bottom) === 30 && r.col === 1, 'a column goes in the last line, its first pixel at the bottom');
  for (let i = 1; i < 20; i++) r.data(Uint8Array.of(1, 1, 1, 1));
  check(r.col === 0 && at(0, bottom - r.rhs + 3) === 0 && at(0, bottom - r.rhs) === 30 && at(0, bottom + 3) === 255, 'a full line moves up a line, and a new one starts');
  const m = new Raster({ width: 20, height: 30, columnHeight: 4, marquee: true });
  m.data(Uint8Array.of(0, 0, 0, 0));
  const mat = (x, y) => m.buf[y * m.width + x];
  const last = (m.rows - 1) * m.rhs;
  check(mat(19, last + 3) === 0 && mat(18, last + 3) === 255, 'marquee: a column goes in at the right of the last line');
  for (let i = 0; i < 20; i++) m.data(Uint8Array.of(255, 255, 255, 255));
  check(mat(19, last + 3) === 255 && mat(19, last - m.rhs + 3) === 0 && mat(18, last - m.rhs + 3) === 255, 'marquee: it scrolls left, and on into the line above');
  const rb = new Raster({ width: 20, height: 30, columnHeight: 4, reverse: true });
  check(rb.buf.every((v) => v === 0), 'white on black starts black');

  const e = new EchoPainter();
  const cols = e.paint([0x3fff, 0, 1], { rxHeight: 14, rxWidth: 2 });
  check(cols.length === 3 * 2 * 28, 'each column painted rxWidth times, twice the height');
  check(cols.subarray(14, 28).every((v) => v === 0) && cols.subarray(0, 14).every((v) => v === 255), 'a column all on: black, over the blank one before it');
  const c3 = cols.subarray(4 * 28, 5 * 28);
  check(c3[14] === 0 && c3.subarray(15).every((v) => v === 255) && c3.subarray(0, 14).every((v) => v === 255), 'the bottom pixel first');
  const tall = new EchoPainter().paint([1], { rxHeight: 28, blackboard: true });
  check(tall[28] === 255 && tall[29] === 255 && tall[30] === 0 && tall[0] === 0, 'stretched over the receive height; white on black');
}

console.log('Busy detector');
{
  const b = new BusyDetector();
  let t = 0, busyAt = null;
  for (; t < 20000; t += 100) b.add(0.01 * (1 + 0.05 * Math.sin(t)), t);   // noise
  check(!b.heard(t), 'noise alone: not busy');
  for (; t < 23000; t += 100) if (b.add(0.05, t) && busyAt === null) busyAt = t;
  check(busyAt !== null && busyAt - 20000 >= 1000 && busyAt - 20000 <= 1200 && b.heard(t), `a signal 14 dB over the noise: busy after a second (${busyAt - 20000} ms)`);
  for (; t < 27000; t += 100) b.add(0.01, t);
  check(!b.heard(t), 'and not 3 s after it stops');
  b.reset(t);
  check(!b.add(1, t + 1000) && !b.heard(t + 1000), 'readings are left out while a new receiver settles');
}

console.log('Log');
{
  check(adifMode('feld').mode === 'HELL' && adifMode('feld').submode === '', 'Feld Hell: ADIF HELL, no submode');
  const subs = SUBMODES.slice(1).map((s) => adifMode(s.id).submode).join(' ');
  check(subs === 'SLOWHELL HELLX5 HELLX9 FSKH245 FSKH105 HELL80', `the others' SUBMODE, as fldigi exports them: ${subs}`);
  const t0 = Date.UTC(2026, 11, 8, 18, 0, 15), t1 = t0 + 300000;
  const e = qsoEntry({ call: 'k1abc', rstSent: '599', rstRcvd: '579', timeOn: t0, now: t1, dialHz: 3580000, audioHz: 1500, submode: 'x5' });
  check(loggable(e, 'N0XYZ') && e.mode === 'Hell X5', 'a QSO is a log record, its mode text the mode');
  const adif = toAdif([e], { myCall: 'N0XYZ', myGrid: 'FN42' });
  for (const fld of ['<CALL:5>K1ABC', '<MODE:4>HELL', '<SUBMODE:6>HELLX5', '<RST_RCVD:3>579', '<TIME_ON:6>180015', '<FREQ:8>3.581500']) check(adif.includes(fld), `ADIF ${fld}`);
  const feld = toAdif([qsoEntry({ call: 'W1AW', now: t1, submode: 'feld' })], { myCall: 'N0XYZ' });
  check(feld.includes('<MODE:4>HELL') && !feld.includes('SUBMODE'), 'Feld Hell: MODE HELL alone');
}

// The text's own pixels, from the font, matched against the columns painted: the columns' upper
// copies (the latest column) one after another are the pixel stream the receiver sampled, L a
// column for 14 sent; the text's pixels, stretched the same way, are slid along it and the best
// match (Pearson's correlation of darkness) is taken. 1 is a perfect copy; a different text of
// the same length scores about 0.35 (its dots and spaces still line up).
function match(cols, height, text, glyphs, txWidth = 1) {
  const L = height / 2;
  const r = [];
  for (let j = 0; j + height <= cols.length; j += height) for (let i = 0; i < L; i++) r.push(1 - cols[j + L + i] / 255);
  const px = [];
  for (const ch of text) for (const b of charColumns(ch, glyphs, txWidth)) for (let row = 0; row < 14; row++) px.push((b >> row) & 1);
  const M = Math.floor(px.length * L / 14);
  const e = new Float64Array(M);
  for (let k = 0; k < M; k++) e[k] = px[Math.floor(k * 14 / L)];
  let em = 0;
  for (const v of e) em += v;
  em /= M;
  let ev = 0;
  for (const v of e) ev += (v - em) ** 2;
  let best = -1, at = -1;
  for (let o = 0; o + M <= r.length; o++) {
    let rm = 0;
    for (let k = 0; k < M; k++) rm += r[o + k];
    rm /= M;
    let c = 0, rv = 0;
    for (let k = 0; k < M; k++) { const d = r[o + k] - rm; c += d * (e[k] - em); rv += d * d; }
    const v = c / Math.sqrt(ev * rv || 1);
    if (v > best) { best = v; at = o; }
  }
  return { best, at: at / L };   // at: the column it starts in
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/hell.mjs');
if (!existsSync(modPath)) {
  console.log(`Round trip through the modem: skipped (no ${modPath}; build it with modem/modes/hell/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const modem = new HellModem(m);
  let seed = 7;
  const gauss = () => {   // Box-Muller on a fixed LCG, so the test is the same every run
    const u = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) + 1) / 0x80000001;
    return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  };
  // The signal at a quarter scale between a second of noise before and after, at this S/N: the
  // signal's average power against the noise's in 3000 Hz (white noise at 48 kHz spreads over
  // 24 kHz). snr null: no noise. Fed to a fresh receiver in 100 ms blocks, tuned to rxHz.
  const receive = (pcm, { snr = null, rxHz = 1500, noise = null } = {}) => {
    const sig = Float32Array.from(pcm, (v) => 0.25 * v / 32768);
    let p = 0;
    for (const v of sig) p += v * v;
    p /= sig.length || 1;
    const sigma = noise ?? (snr === null ? 0 : Math.sqrt(p / 10 ** (snr / 10) * 24000 / 3000));
    const lead = 48000, total = lead + sig.length + 48000;
    const x = new Float32Array(total);
    for (let i = 0; i < total; i++) x[i] = (i >= lead && i < lead + sig.length ? sig[i - lead] : 0) + sigma * gauss();
    modem.setFrequency(rxHz);
    modem.reset();
    const parts = [];
    let height = 0, metric = 0, level = 0;
    for (let i = 0; i < total; i += 4800) {
      const r = modem.push(x.subarray(i, i + 4800));
      parts.push(r.cols);
      height = r.height;
      metric = Math.max(metric, r.metric);
      level = Math.max(level, r.level);
    }
    const cols = new Uint8Array(parts.reduce((n, c) => n + c.length, 0));
    let o = 0;
    for (const c of parts) { cols.set(c, o); o += c.length; }
    return { cols, height, metric, level };
  };
  const over = (t) => `...${t}... `;

  console.log('The modem\'s numbers');
  {
    let ok = true;
    for (const s of SUBMODES) {
      modem.configure({ submode: s.id });
      const i = modem.info();
      const want = s.id === 'x9' ? 2645 : s.filter;
      if (i.pixelRate !== s.pixelRate || i.bandwidth !== s.bandwidth || i.defaultFilter !== want || i.height !== 40) { ok = false; console.log('   ', s.id, i); }
    }
    check(ok, 'pixel rate, bandwidth, default filter and column height as hell-core.js has them, for every mode');
    modem.configure({ submode: 'feld', font: 4, rxWidth: 1 });
    const g = modem.glyphs();
    check(g.length === 95 && g[0].length === 0 && g['A'.charCodeAt(0) - 32].length >= 4 && g.every((c) => c.every((b) => b >= 0 && b < 1 << 14)), 'the font: 95 glyphs, space empty, columns of 14 bits');
    const g7 = modem.glyphs(0);
    check(JSON.stringify(g7) !== JSON.stringify(g), 'another font has other glyphs');
  }

  console.log('Round trips through noise, off frequency');
  {
    // The S/N each copies at with room to spare (in 3000 Hz: Feld Hell's 245 Hz holds 11 dB more).
    const snrs = { feld: -5, slow: -5, x5: 0, x9: 0, fsk245: 0, fsk105: -5, hell80: 0 };
    const text = 'CQ DE K1ABC';
    for (const s of SUBMODES) {
      modem.configure({ submode: s.id, rxWidth: 1, reverse: false, squelch: false, txWidth: 1, font: 4, filterHz: 0 });
      const glyphs = modem.glyphs();
      const off = s.id === 'slow' ? 5 : s.family === 'fsk' ? 10 : 20;
      const { pcm, starts } = modem.encode(text, 1500 + off);
      const secs = airtime(text, { submode: s.id, glyphs });
      const okTime = Math.abs(pcm.length / 48000 - secs) < 0.005;
      const colSamples = 14 * 48000 / s.pixelRate;
      let okStarts = starts.length === text.length;
      for (let i = 1; i < text.length; i++) {
        const want = charColumns(text[i - 1], glyphs).length * colSamples;
        if (Math.abs(starts[i] - starts[i - 1] - want) > 8) okStarts = false;   // a sample at 8 kHz, and rounding
      }
      const clean = receive(pcm, { rxHz: 1500 });
      const noisy = receive(pcm, { snr: snrs[s.id], rxHz: 1500 });
      const right = match(noisy.cols, noisy.height, over(text), glyphs);
      const wrong = match(noisy.cols, noisy.height, over('N0XYZ W1AW!'), glyphs);
      const c = match(clean.cols, clean.height, over(text), glyphs);
      check(okTime && okStarts && c.best > 0.85 && right.best > 0.6 && right.best - wrong.best > 0.25,
        `${s.name} ${off} Hz off: clean ${c.best.toFixed(2)}, at ${snrs[s.id]} dB ${right.best.toFixed(2)} (another text ${wrong.best.toFixed(2)}); ${secs.toFixed(2)} s on the air as airtime() says, starts a character's columns apart`);
    }
  }

  console.log('Streaming');
  {
    // In pieces with no idle between: the same audio as the whole over at once.
    modem.configure({ submode: 'feld', rxWidth: 1 });
    const text = 'K1ABC DE N0XYZ';
    const whole = modem.encode(text, 1500).pcm;
    modem.txStart(1500);
    const pieces = [];
    for (const p of ['K1A', 'BC DE', ' N0XYZ']) pieces.push(modem.txAdd(p).pcm);
    pieces.push(modem.txAdd('', { finish: true }).pcm);
    modem.txEnd();
    const joined = new Int16Array(pieces.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of pieces) { joined.set(p, o); o += p.length; }
    let maxDiff = 0;
    for (let i = 0; i < Math.min(joined.length, whole.length); i++) maxDiff = Math.max(maxDiff, Math.abs(joined[i] - whole[i]));
    check(joined.length === whole.length && maxDiff <= 1, `three pieces join seamlessly: the same audio as one over (${joined.length} samples, differing by ${maxDiff} at most)`);

    // With idle between (blank columns while the typist is behind), in FSK Hell-245: each piece reads.
    modem.configure({ submode: 'fsk245', rxWidth: 1 });
    const glyphs = modem.glyphs();
    modem.txStart(1500);
    const parts = [modem.txAdd('W1AW').pcm, modem.txAdd('', { minSamples: 12000 }).pcm, modem.txAdd('DE K1ABC').pcm,
      modem.txAdd('', { finish: true }).pcm];
    modem.txEnd();
    const idleCols = parts[1].length / (14 * 48000 / 245);
    const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
    o = 0;
    for (const p of parts) { all.set(p, o); o += p.length; }
    const rx = receive(all, { snr: 5 });
    const a = match(rx.cols, rx.height, '...W1AW', glyphs), b = match(rx.cols, rx.height, 'DE K1ABC... ', glyphs);
    check(Math.abs(idleCols - Math.round(idleCols)) < 0.05 && idleCols >= 4, `idle is whole blank columns (${idleCols.toFixed(2)}, two a call)`);
    check(a.best > 0.7 && b.best > 0.7 && b.at - a.at > 0, `both pieces read, in order, through 5 dB of noise (${a.best.toFixed(2)}, ${b.best.toFixed(2)})`);
  }

  console.log('Settings');
  {
    modem.configure({ submode: 'fsk245', rxWidth: 1, reverse: false });
    const glyphs = modem.glyphs();
    const text = 'TEST DE N0XYZ';
    modem.configure({ reverse: true });
    const rev = modem.encode(text, 1500).pcm;
    const both = receive(rev, { snr: 10 });
    const normal = (modem.configure({ reverse: false }), receive(rev, { snr: 10 }));
    const inverted = (cols) => cols.map((v) => 255 - v);
    const mb = match(both.cols, both.height, over(text), glyphs).best, mn = match(normal.cols, normal.height, over(text), glyphs).best;
    const mi = match(inverted(normal.cols), normal.height, over(text), glyphs).best;
    check(mb > 0.8 && mi > 0.8 && mn < 0.5, `reverse: sent and received reversed reads (${mb.toFixed(2)}); received the other way it reads only as white on black (${mi.toFixed(2)}, ${mn.toFixed(2)} as black on white)`);

    modem.configure({ submode: 'feld', blackboard: true, rxWidth: 1 });
    const pcm = modem.encode(text, 1500).pcm;
    const bb = receive(pcm, { snr: 10 });
    const vb = match(bb.cols, bb.height, over(text), glyphs).best, vi = match(inverted(bb.cols), bb.height, over(text), glyphs).best;
    check(vi > 0.8 && vb < 0.5, `blackboard: white letters on black (${vi.toFixed(2)}; ${vb.toFixed(2)} as black on white)`);

    modem.configure({ blackboard: false, rxWidth: 3 });
    const w3 = receive(pcm);
    const w1 = (modem.configure({ rxWidth: 1 }), receive(pcm));
    let same = w3.cols.length === 3 * w1.cols.length;
    for (let i = 0; same && i < w1.cols.length / w1.height; i++) {
      const c = w1.cols.subarray(i * 40, i * 40 + 40);
      for (let k = 0; k < 3; k++) if (w3.cols.subarray((3 * i + k) * 40, (3 * i + k + 1) * 40).some((v, j) => v !== c[j])) same = false;
    }
    check(same, 'width 3: each column painted three times');

    modem.configure({ rxHeight: 28 });
    const h28 = receive(pcm, { snr: 10 });
    check(h28.height === 56 && match(h28.cols, h28.height, over(text), glyphs).best > 0.8, 'height 28: columns of 56, the text still reads');
    modem.configure({ rxHeight: 20, txWidth: 2 });
    const wide = modem.encode(text, 1500).pcm;
    const ww = receive(wide, { snr: 10 });
    check(Math.abs(wide.length / 48000 - airtime(text, { submode: 'feld', glyphs, txWidth: 2 })) < 0.005 && match(ww.cols, ww.height, over(text), glyphs, 2).best > 0.8, 'TX width 2: twice the columns, and reads');
    modem.configure({ txWidth: 1 });

    // The squelch: noise only, its level read, then the squelch over it paints nothing.
    const quiet = new Int16Array(48000);
    const n = receive(quiet, { noise: 0.05 });
    modem.configure({ squelch: true, squelchLevel: Math.min(100, n.metric + 10) });
    const q = receive(quiet, { noise: 0.05 });
    const loud = receive(pcm, { noise: 0.01 });
    modem.configure({ squelch: false });
    check(q.cols.length === 0 && loud.cols.length > 0, `squelch at ${Math.min(100, n.metric + 10).toFixed(0)}: noise (metric ${n.metric.toFixed(0)}) paints nothing, a stronger signal paints (metric ${loud.metric.toFixed(0)})`);

    // The echo: the columns the page paints for what we send match what the receiver paints of it.
    const echo = new EchoPainter().paint([...over(text)].flatMap((ch) => charColumns(ch, glyphs)), { rxHeight: 20, rxWidth: 1 });
    const rxe = receive(pcm);
    const em = match(echo, 40, over(text), glyphs).best, rm = match(rxe.cols, 40, over(text), glyphs).best;
    check(em > 0.99 && rm > 0.85, `the echo painter paints the text exactly (${em.toFixed(3)}), as the receiver does (${rm.toFixed(2)})`);
  }
  modem.delete();
}

console.log(failures ? `\n${failures} FAILED` : '\nall ok');
process.exit(failures ? 1 : 0);
