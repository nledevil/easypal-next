// Weather fax and NAVTEX:  node web/test/wefax.test.mjs [path/to/wefax.mjs]
// Checks the helpers (file names, the grey PNG, NAVTEX headers and bands), then, if the modem has
// been built (modem/build-wasm/wefax.mjs, or the path given), receives through fldigi's wefax.cxx
// and navtex.cxx at 48 kHz as the worker does (modes/wefax/wefax-core.js, fed in 100 ms blocks):
//  - a weather fax as the standard sends it, made here from a test picture: the APT start tone
//    (black/white 300 times a second), phasing lines, the picture, the APT stop tone (450) and
//    black, through noise; with the sending sound card's clock off, with and without fldigi's
//    tilt correction; at IOC 288 and 60 LPM. The picture received is compared pixel by pixel;
//  - our APT check beside fldigi's (modem/modes/wefax/apt_guard.h): fldigi's Narrow filter at
//    several S/N, the picture ended at the APT stop; a fax then 3 minutes of noise, no picture
//    started on the noise; a fax, noise and a second fax, both kept; with the check off, fldigi's
//    own behaviour (the stop missed, a picture started on noise);
//  - NAVTEX: SITOR-B FEC (CCIR 476, each character sent twice, 35 bits apart) made here, a
//    ZCZC..NNNN message decoded back through noise and off frequency, and its header; plain
//    SITOR-B; and noise alone;
//  - our AFC check beside fldigi's (modem/modes/wefax/navtex_afc.h): the settled offset with and
//    without it, signals 25 to 100 Hz off caught and tuned, through noise, reversed, beside a
//    carrier, and noise alone and with a carrier: no lock, no drift.
// Without a build the modem part is skipped: CI's web tests run before the modems are built.
import { existsSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  FaxModem, NavtexModem, greyPng, faxFileName, faxWidth, faxDial, faxStateText, APT_START, APT_STOP,
  navtexHeader, navtexSubject, navtexBand, navtexDial, clampNavtexFreq, NAVTEX_FREQS, worthListing, keepFax, FAX_FILTERS,
} from '../modes/wefax/wefax-core.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Helpers');
{
  check(faxWidth(576) === 1809 && faxWidth(288) === 904, 'a line is IOC x π pixels: 1809 at IOC 576, 904 at 288');
  check(APT_START[576] === 300 && APT_START[288] === 675 && APT_STOP === 450, 'APT tones 300 / 675 / 450');
  const t = Date.UTC(2026, 11, 8, 9, 5, 7);
  check(faxFileName({ time: t, dialHz: 8678100, station: 'NMF Boston' }) === 'wefax_20261208_090507_8678100_NMF-Boston.png', 'file name as fldigi\'s, UTC, with the station');
  check(faxFileName({ time: t, dialHz: 0, extra: 'ok' }) === 'wefax_20261208_090507_0_ok.png', 'without a station: fldigi\'s reason');
  check(faxDial(8680000) === 8678100, 'the dial 1.9 kHz below the published frequency');
  check(keepFax({ extra: 'ok', height: 40 }) && keepFax({ extra: 'apt2', height: 40 }) && !keepFax({ extra: 'nocorr', height: 34 }) && keepFax({ extra: 'nocorr', height: 900 }) && keepFax({ extra: 'aptstop', height: 60 }) && !keepFax({ extra: 'aptstops', height: 60 }),
    'pictures kept: ended by an APT tone, or long enough');
  check(faxStateText('Rx  Image') === 'receiving a picture' && faxStateText('Odd  one') === 'Odd one', 'fldigi\'s states in words');
  const w = 7, h = 5, px = Uint8Array.from({ length: w * h }, (_, i) => (i * 37) & 255);
  const png = await greyPng(px, w, h, { Comment: 'Slant:0\nLPM:120' });
  const v = new DataView(png.buffer);
  let at = 8, idat = [], text = '', crcOk = true;
  const crc = (b) => { let c = 0xffffffff; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xffffffff) >>> 0; };
  let ihdr = null;
  while (at < png.length) {
    const len = v.getUint32(at), type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const body = png.subarray(at + 8, at + 8 + len);
    if (crc(png.subarray(at + 4, at + 8 + len)) !== v.getUint32(at + 8 + len)) crcOk = false;
    if (type === 'IHDR') ihdr = body;
    if (type === 'IDAT') idat.push(...body);
    if (type === 'tEXt') text = String.fromCharCode(...body);
    at += 12 + len;
  }
  const raw = inflateSync(Uint8Array.from(idat));
  const back = Uint8Array.from({ length: w * h }, (_, i) => raw[Math.floor(i / w) * (w + 1) + 1 + (i % w)]);
  check(crcOk && ihdr && new DataView(ihdr.buffer, ihdr.byteOffset).getUint32(0) === w && ihdr[8] === 8 && ihdr[9] === 0, 'PNG: chunks and CRCs, 8-bit grey');
  check(back.every((b, i) => b === px[i]) && text === 'Comment\0Slant:0\nLPM:120', 'PNG: the pixels back, and fldigi\'s notes as text');
  const hd = navtexHeader({ origin: 'G', subject: 'E', number: 7 });
  check(hd.id === 'GE07' && hd.kindName === 'Meteorological forecast' && hd.number === '07', 'header: B1 station, B2 kind, B3B4 number');
  check(navtexSubject('Q') === 'Invalid navtex subject' && navtexHeader({ origin: 'G', subject: 'A', number: -1 }).id === '', 'unknown kind; lost header');
  const b = navtexBand(1000);
  check(b.mark === 1085 && b.space === 915 && b.low === 865 && b.high === 1135, 'NAVTEX on 1000 Hz: mark 1085, space 915 (170 Hz shift)');
  check(!worthListing({ number: -1, text: '[Lost header]:SU:[Lost trailer]' }) && worthListing({ number: -1, text: '[Lost header]:GALE WARNING DOVER' }) && worthListing({ number: 3, text: '' }),
    'scraps without a header are left out of the list');
  check(navtexDial(518) === 517000 && NAVTEX_FREQS.map((f) => f.khz).join() === '518,490,4209.5' && clampNavtexFreq(50) === 300, 'NAVTEX frequencies and dial');
}

// ---------------------------------------------------------------- signals
const SR = 48000;
let seed = 11;
const gauss = () => {   // Box-Muller on a fixed generator, so the test is the same every run
  const u = () => {   // mulberry32
    let t = (seed = (seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) + 1) / 4294967297;
  };
  return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
};

// A weather fax at 48 kHz: level(t) 0 (black, 1500 Hz) .. 1 (white, 2300 Hz) for the sender's
// time t (s). clockErr: the sender's sound card runs this much fast (1e-4: 100 ppm). noise: the
// noise's standard deviation (the signal's amplitude is 0.5).
function faxAudio(level, seconds, { clockErr = 0, noise = 0 } = {}) {
  const n = Math.round(seconds * SR / (1 + clockErr));
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const lv = level(i * (1 + clockErr) / SR);
    phase += 2 * Math.PI * (1500 + 800 * (lv ?? 0)) / SR;
    if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
    out[i] = (lv === null ? 0 : 0.5 * Math.sin(phase)) + noise * gauss();
  }
  return out;
}

// The test picture, kept between 60 and 250 (fldigi's auto-centre takes a dark band as the margin).
const picValue = (c, r, w) => {
  const x = c / w;
  const bars = Math.floor(x * 12) % 2 ? 0.25 : 0;
  return Math.round(60 + 190 * Math.min(1, 0.15 + 0.6 * (0.5 + 0.5 * Math.sin(x * 23 + r / 13)) * (1 - bars) + 0.2 * ((r >> 4) & 1)));
};

// The schedule of a transmission: APT start, phasing, a white line, the picture, APT stop, then
// the carrier off. level(t) is null where there is no carrier.
function faxSchedule({ ioc = 576, lpm = 120, rows = 160, phasingLines = 20, tail = 4 } = {}) {
  const W = faxWidth(ioc), line = 60 / lpm, apt = APT_START[ioc];
  const parts = [
    [1, () => 0.5],
    [5, (t) => ((t * apt) % 1 < 0.5 ? 1 : 0)],
    [phasingLines * line, (t) => { const p = (t / line) % 1; return p < 0.025 || p >= 0.975 ? 1 : 0; }],
    [line, () => 1],
    [rows * line, (t) => { const r = Math.floor(t / line), c = Math.floor(((t / line) % 1) * W); return picValue(c, r, W) / 255; }],
    [5, (t) => ((t * APT_STOP) % 1 < 0.5 ? 1 : 0)],
    [tail, () => null],   // the carrier off: noise only
  ];
  const starts = [];
  let total = 0;
  for (const [d] of parts) { starts.push(total); total += d; }
  const level = (t) => {
    let k = parts.length - 1;
    while (k > 0 && t < starts[k]) k--;
    return parts[k][1](t - starts[k]);
  };
  return { level, seconds: total, W, rows };
}

// Feeds a FaxModem in 100 ms blocks and puts the pictures together from what push() says, as the
// page does; returns the picture (and all of them), with the states seen and the pictures
// fldigi kept.
function receiveFax(modem, audio) {
  const pictures = [];
  let cur = null;
  const states = [], saved = [];
  for (let i = 0; i < audio.length; i += 4800) {
    const r = modem.push(audio.subarray(i, i + 4800));
    if (states.at(-1) !== r.state) states.push(r.state);
    if (r.rows) {
      const { epoch, width, from, height, pixels } = r.rows;
      if (!cur || epoch !== cur.epoch || width !== cur.width) {
        cur = { epoch, width, height: 0, pic: new Uint8Array(0) };
        pictures.push(cur);
      }
      if (cur.pic.length < width * height) {
        const p = new Uint8Array(width * height).fill(255);
        p.set(cur.pic.subarray(0, Math.min(cur.pic.length, p.length)));
        cur.pic = p;
      }
      cur.pic.set(pixels, from * width);
      cur.height = height;
    }
    saved.push(...r.saved);
  }
  // fldigi starts again while phasing lines still come (a few rows each): the tallest is the fax.
  const first = pictures.reduce((a, p) => (p.height > a.height ? p : a), { width: 0, height: 0, pic: new Uint8Array(0) });
  return { ...first, pic: first.pic.subarray(0, first.width * first.height), pictures, states, saved };
}

// Where the test picture is in the picture received: the row and column offsets that fit best
// (from rows near `atRow` of the test picture), and the mean difference there.
function fit(got, W, rows, atRow = 20, span = 8, colRange = 60) {
  let best = { err: Infinity };
  for (let dr = 0; dr < Math.min(40, got.height - atRow - span); dr++) {
    for (let dc = -colRange; dc <= colRange; dc++) {
      let s = 0, n = 0;
      for (let r = atRow; r < atRow + span && r < rows; r++) {
        for (let c = 0; c < W; c += 7) {
          const gc = c + dc;
          if (gc < 0 || gc >= W) continue;
          s += Math.abs(got.pic[(r + dr) * W + gc] - picValue(c, r, W));
          n++;
        }
      }
      if (s / n < best.err) best = { err: s / n, dr, dc };
    }
  }
  return best;
}
// Mean difference over the rows from..to with the offsets found, each row's column offset allowed
// to drift by `slack`.
function compare(got, W, rows, { dr, dc }, from = 4, to = rows - 4, slack = 0) {
  let s = 0, n = 0;
  for (let r = from; r < to; r++) {
    let rowBest = Infinity;
    for (let d = dc - slack; d <= dc + slack; d++) {
      let rs = 0, rn = 0;
      for (let c = 0; c < W; c += 3) {
        const gc = c + d;
        if (gc < 0 || gc >= W || r + dr >= got.height) continue;
        rs += Math.abs(got.pic[(r + dr) * W + gc] - picValue(c, r, W));
        rn++;
      }
      if (rn) rowBest = Math.min(rowBest, rs / rn);
    }
    if (rowBest < Infinity) { s += rowBest; n++; }
  }
  return n ? s / n : Infinity;
}

// ---------------------------------------------------------------- NAVTEX signals
// CCIR 476: 7-bit codes with four 1s. Letters, and the figures (US TTY) the test uses.
const LTRS = { J: 0x17, F: 0x1b, C: 0x1d, K: 0x1e, W: 0x27, Y: 0x2b, P: 0x2d, Q: 0x2e, G: 0x35, M: 0x39, X: 0x3a, V: 0x3c,
  A: 0x47, S: 0x4b, I: 0x4d, U: 0x4e, D: 0x53, R: 0x55, E: 0x56, N: 0x59, ' ': 0x5c, Z: 0x63, L: 0x65, H: 0x69, '\n': 0x6c,
  O: 0x71, B: 0x72, T: 0x74, '\r': 0x78 };
const FIGS = { 0: 0x2d, 1: 0x2e, 2: 0x27, 3: 0x56, 4: 0x55, 5: 0x74, 6: 0x2b, 7: 0x4e, 8: 0x4d, 9: 0x71, '.': 0x39, '/': 0x3a,
  '-': 0x47, ',': 0x59, '?': 0x72, ':': 0x1d, '(': 0x1e, ')': 0x65, ' ': 0x5c, '\n': 0x6c, '\r': 0x78 };
const CODE_LTRS = 0x5a, CODE_FIGS = 0x36, ALPHA = 0x0f, REP = 0x66;

function ccir476(text) {
  const out = [CODE_LTRS];
  let figs = false;
  for (const ch of text.toUpperCase()) {
    if (figs ? ch in FIGS : ch in LTRS) out.push(figs ? FIGS[ch] : LTRS[ch]);
    else if (ch in LTRS) { figs = false; out.push(CODE_LTRS, LTRS[ch]); }
    else if (ch in FIGS) { figs = true; out.push(CODE_FIGS, FIGS[ch]); }
  }
  return out;
}
// SITOR-B FEC: each character sent twice, the second copy 5 characters (35 bits) after the first:
// phasing (rep, alpha pairs), then the characters interleaved, then alpha idle.
function fec(codes, phasingPairs = 60, idle = 20) {
  const out = [];
  for (let i = 0; i < phasingPairs; i++) out.push(REP, ALPHA);
  for (let i = 0; i < codes.length + 2; i++) {
    out.push(i < codes.length ? codes[i] : ALPHA);
    out.push(i >= 2 ? codes[i - 2] : ALPHA);
  }
  for (let i = 0; i < idle; i++) out.push(ALPHA);
  return out;
}
// 100 baud FSK, 7 bits a character, least significant first; mark (1) 85 Hz above the centre.
function fskAudio(codes, centre, { noise = 0, lead = 1, reverse = false } = {}) {
  const spb = SR / 100;
  const bits = [];
  for (const c of codes) for (let j = 0; j < 7; j++) bits.push((c >> j) & 1);
  const out = new Float32Array(Math.round(lead * SR) + bits.length * spb + SR);
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const k = Math.floor((i - lead * SR) / spb);
    let s = 0;
    if (k >= 0 && k < bits.length) {
      const mark = bits[k] ^ (reverse ? 1 : 0);
      phase += 2 * Math.PI * (centre + (mark ? 85 : -85)) / SR;
      if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
      s = 0.5 * Math.sin(phase);
    }
    out[i] = s + noise * gauss();
  }
  return out;
}
// The noise's standard deviation for this S/N in 2500 Hz with a signal of amplitude 0.5 (white
// noise at 48 kHz spreads over 24 kHz).
const noiseFor = (snrDb) => Math.sqrt((0.125 / 10 ** (snrDb / 10)) * (24000 / 2500));

function receiveNavtex(modem, audio) {
  let text = '';
  const messages = [];
  for (let i = 0; i < audio.length; i += 4800) {
    const r = modem.push(audio.subarray(i, i + 4800));
    text += r.text;
    messages.push(...r.messages);
  }
  return { text, messages, ...modem.stats() };
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/wefax.mjs');
if (!existsSync(modPath)) {
  console.log(`Through the modem: skipped (no ${modPath}; build it with modem/modes/wefax/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const t0 = Date.now();

  console.log('Weather fax');
  {
    // IOC 576, 120 LPM, through noise (S/N 15 dB in 2500 Hz), the sender's clock right.
    const s = faxSchedule({ rows: 160 });
    const audio = faxAudio(s.level, s.seconds, { noise: noiseFor(15) });
    const modem = new FaxModem(m);
    modem.configure({ ioc: 576, lpm: 120, filter: 1, afc: true, autoCenter: true, slant: 0 });
    modem.setDial(8678100);
    const got = receiveFax(modem, audio);
    check(got.states.join(' > ') === 'APT start > Rx  Phasing > Rx  Image > APT start' || got.states.slice(0, 4).join(' > ') === 'APT start > Rx  Phasing > Rx  Image > APT start',
      `started by the APT tone and phasing, stopped by the APT stop (${got.states.join(' > ')})`);
    check(got.width === 1809, `1809 pixels a line (${got.width})`);
    const f = fit(got, s.W, s.rows);
    const err = compare(got, s.W, s.rows, f);
    check(f.dr >= 1 && f.dr <= 12 && Math.abs(f.dc) <= 30, `the picture starts after the phasing (row ${f.dr}, ${f.dc} pixels across)`);
    check(err < 12, `the pixels match the picture sent: mean difference ${err.toFixed(1)} of 255`);
    check(got.saved.length >= 1 && got.saved[0].extra === 'ok', `kept at the APT stop as fldigi does ("${got.saved[0]?.extra}"), ${got.saved[0]?.height} rows`);
    const sv = got.saved[0];
    if (sv) {
      let same = 0;
      const rowsBoth = Math.min(sv.height, got.height);
      for (let i = 0; i < rowsBoth * sv.width; i++) if (sv.pixels[i] === got.pic[i]) same++;
      check(sv.width === 1809 && same / (rowsBoth * sv.width) > 0.99 && sv.height >= s.rows,
        `the picture kept is the one shown (${(100 * same / (rowsBoth * sv.width)).toFixed(1)}% the same, ${sv.height} rows)`);
      check(/LPM:120/.test(sv.comments) && /Slant:0/.test(sv.comments) && /Auto-Center:On/.test(sv.comments), 'with fldigi\'s notes (LPM, slant, auto-centre)');
      const png = await greyPng(sv.pixels, sv.width, sv.height, { Comment: sv.comments });
      check(png.length > 1000 && png.length < sv.pixels.length, `a PNG of ${(png.length / 1024).toFixed(0)} kB`);
    }
    modem.delete();
  }
  {
    // The sender's sound card 150 ppm fast: the picture leans; fldigi's tilt puts it straight.
    const s = faxSchedule({ rows: 160 });
    const clockErr = 150e-6;
    const audio = faxAudio(s.level, s.seconds, { clockErr, noise: noiseFor(20) });
    const drift = (slant) => {
      const modem = new FaxModem(m);
      modem.configure({ ioc: 576, lpm: 120, filter: 1, autoCenter: false, slant });
      const got = receiveFax(modem, audio);
      modem.delete();
      const a = fit(got, s.W, s.rows, 10, 6, 120), b = fit(got, s.W, s.rows, 140, 6, 120);
      return { lean: b.dc - a.dc, err: compare(got, s.W, s.rows, a, 10, 150, 3) };
    };
    // fldigi measures the line rate from the phasing lines and so takes up part of the error; the
    // tilt (fldigi's "Tilt", percent) the rest. Find it from two tries, as one would by eye.
    const off = drift(0), probe = drift(-0.01);
    const slant = Math.round((-0.01 * off.lean / (off.lean - probe.lean)) * 1e4) / 1e4;   // fldigi's 0.0001 steps
    const on = drift(slant);
    check(Math.abs(off.lean) >= 8, `without tilt the picture leans: ${off.lean} pixels over 130 rows`);
    check(slant < 0 && Math.abs(on.lean) <= 2, `tilt ${slant.toFixed(4)}% puts it straight: ${on.lean} pixels (at -0.0100%: ${probe.lean})`);
    check(on.err < 15, `and the pixels match: mean difference ${on.err.toFixed(1)}`);
  }
  {
    // IOC 288 at 60 LPM: 904 pixels a line, APT start at 675 Hz.
    const s = faxSchedule({ ioc: 288, lpm: 60, rows: 60, phasingLines: 12 });
    const audio = faxAudio(s.level, s.seconds, { noise: noiseFor(20) });
    const modem = new FaxModem(m);
    modem.configure({ ioc: 288, lpm: 60, filter: 1, slant: 0, autoCenter: true });
    const got = receiveFax(modem, audio);
    const f = fit(got, s.W, s.rows, 10, 6, 40);
    const err = compare(got, s.W, s.rows, f, 4, s.rows - 4);
    check(got.width === 904 && got.states.includes('Rx  Image'), `IOC 288: 904 pixels a line, started by the 675 Hz APT tone (${got.states.join(' > ')})`);
    check(err < 12, `IOC 288 at 60 LPM: mean difference ${err.toFixed(1)}`);
    modem.delete();
  }
  {
    // Non-stop (fldigi's manual mode): rows from the press on, no APT needed; Abort ends it.
    const modem = new FaxModem(m);
    modem.configure({ ioc: 576, lpm: 120, slant: 0 });
    modem.setManual(true);
    const audio = faxAudio(() => 0.7, 3);
    const got = receiveFax(modem, audio);
    check(got.height >= 5 && got.states.includes('Rx  Image'), `non-stop: ${got.height} rows without APT`);
    modem.abort();
    const after = modem.push(faxAudio(() => 0.5, 0.2));
    check(!modem.stats().manual && after.state !== 'Rx  Image', `abort: back to waiting (${after.state})`);
    modem.delete();
  }
  {
    // Noise alone: no picture.
    const modem = new FaxModem(m);
    modem.configure({ ioc: 576, lpm: 120, slant: 0 });
    const noise = Float32Array.from({ length: SR * 20 }, () => 0.3 * gauss());
    const got = receiveFax(modem, noise);
    check(!got.states.includes('Rx  Image') && got.saved.length === 0, `noise alone: no picture (${got.states.join(' > ')})`);
    modem.delete();
  }

  console.log('Weather fax: the APT check beside fldigi\'s (apt_guard.h)');
  // The saved picture as receiveFax's, for fit() and compare().
  const asGot = (sv) => ({ pic: sv.pixels, width: sv.width, height: sv.height });
  // Where (s) the picture ended in the audio (the APT stop starts at stopAt).
  const endedAt = (modem, audio) => {
    const out = { saved: [], states: [], imageAfter: [], guard: null };
    for (let i = 0; i < audio.length; i += 4800) {
      const r = modem.push(audio.subarray(i, i + 4800));
      const t = (i + 4800) / SR;
      if (out.states.at(-1)?.state !== r.state) out.states.push({ state: r.state, t });
      for (const sv of r.saved) out.saved.push({ ...sv, t });
      out.guard = r.guard;
    }
    return out;
  };
  {
    // fldigi's Narrow filter (its default) through noise: fldigi alone misses the APT stop tone and
    // the picture runs on into the noise until the correlation drops; the APT check ends it at the
    // stop, and the picture is the same.
    const s = faxSchedule({ rows: 160, tail: 40 });
    const stopAt = s.seconds - 40 - 5;
    for (const snr of [20, 10, 5, 0]) {
      const audio = faxAudio(s.level, s.seconds, { noise: noiseFor(snr) });
      const modem = new FaxModem(m);
      modem.configure({ ioc: 576, lpm: 120, filter: 0, afc: true, autoCenter: true, slant: 0, guard: true });
      const r = endedAt(modem, audio);
      const sv = r.saved[0];
      const f = sv ? fit(asGot(sv), s.W, s.rows) : { dr: 0, dc: 0 };
      const err = sv ? compare(asGot(sv), s.W, s.rows, f, 4, s.rows - 4) : Infinity;
      check(r.saved.length === 1 && sv.t > stopAt && sv.t < stopAt + 4 && /^(ok2?|aptstop)$/.test(sv.extra) && sv.height >= 160 && sv.height <= 172,
        `Narrow at ${snr} dB S/N: ended at the APT stop (${sv?.extra}, ${(sv?.t - stopAt).toFixed(1)} s into it, ${sv?.height} rows)`);
      // (At 0 dB Narrow's pixels are mostly noise: the stop is what is checked there.)
      if (snr >= 5) check(err < (snr >= 10 ? 12 : 25), `Narrow at ${snr} dB S/N: the picture matches, mean difference ${err.toFixed(1)}`);
      modem.delete();
    }
    // With the check off, fldigi's own behaviour: at 10 dB it misses the stop.
    const audio = faxAudio(s.level, s.seconds, { noise: noiseFor(10) });
    const modem = new FaxModem(m);
    modem.configure({ ioc: 576, lpm: 120, filter: 0, afc: true, autoCenter: true, slant: 0, guard: false });
    const r = endedAt(modem, audio);
    check(!r.saved.some((sv) => sv.t < stopAt + 4) && r.guard.stopsAdded === 0,
      `APT check off (fldigi alone), Narrow at 10 dB: the stop is missed (${r.saved.map((sv) => `${sv.extra} at ${sv.t.toFixed(0)} s, ${sv.height} rows`).join('; ') || 'still receiving'})`);
    modem.delete();
  }
  {
    // A fax, then three minutes of noise: fldigi's line-to-line correlation, averaged over many
    // lines and kept in a static, still says "picture" for a while, and fldigi starts one on the
    // noise. The check turns it back: no picture after the fax.
    const s = faxSchedule({ rows: 160, tail: 180 });
    const stopAt = s.seconds - 180 - 5;
    for (const [filter, snr] of [[1, 15], [0, 10]]) {
      const audio = faxAudio(s.level, s.seconds, { noise: noiseFor(snr) });
      const modem = new FaxModem(m);
      modem.configure({ ioc: 576, lpm: 120, filter, afc: true, autoCenter: true, slant: 0, guard: true });
      const r = endedAt(modem, audio);
      const after = r.states.filter((x) => x.t > stopAt + 5 && x.state === 'Rx  Image');
      check(r.saved.length === 1 && r.saved[0].t < stopAt + 4 && after.length === 0,
        `${FAX_FILTERS[filter]} at ${snr} dB, then 3 minutes of noise: one picture, none after (${r.saved.map((sv) => sv.extra).join()}; ${r.guard.blocked} turned back)`);
      modem.delete();
    }
    const audio = faxAudio(s.level, s.seconds, { noise: noiseFor(15) });
    const modem = new FaxModem(m);
    modem.configure({ ioc: 576, lpm: 120, filter: 1, afc: true, autoCenter: true, slant: 0, guard: false });
    const r = endedAt(modem, audio);
    check(r.states.some((x) => x.t > stopAt + 5 && x.state === 'Rx  Image'),
      `APT check off (fldigi alone): fldigi starts a picture on the noise after the fax (${r.states.filter((x) => x.t > stopAt).map((x) => `${x.state.replace(/\s+/g, ' ')} ${x.t.toFixed(0)} s`).join(' > ')})`);
    modem.delete();
  }
  {
    // A fax, 30 s of noise, then another: both received, whole.
    for (const [filter, snr] of [[1, 15], [0, 5]]) {
      const s1 = faxSchedule({ rows: 160, tail: 30 }), s2 = faxSchedule({ rows: 120, tail: 10 });
      const a1 = faxAudio(s1.level, s1.seconds, { noise: noiseFor(snr) }), a2 = faxAudio(s2.level, s2.seconds, { noise: noiseFor(snr) });
      const audio = new Float32Array(a1.length + a2.length);
      audio.set(a1);
      audio.set(a2, a1.length);
      const modem = new FaxModem(m);
      modem.configure({ ioc: 576, lpm: 120, filter, afc: true, autoCenter: true, slant: 0, guard: true });
      const r = endedAt(modem, audio);
      const errs = r.saved.map((sv, k) => { const rows = k ? 120 : 160; const g = asGot(sv); return compare(g, s1.W, rows, fit(g, s1.W, rows), 4, rows - 4); });
      check(r.saved.length === 2 && r.saved[0].height >= 160 && r.saved[1].height >= 120 && r.saved[1].height <= 132 && errs.every((e) => e < (snr >= 10 ? 12 : 25)),
        `${FAX_FILTERS[filter]} at ${snr} dB: a fax, 30 s of noise and a second fax: both kept (${r.saved.map((sv, k) => `${sv.extra}, ${sv.height} rows, mean difference ${errs[k].toFixed(1)}`).join('; ')})`);
      modem.delete();
    }
  }

  console.log('NAVTEX');
  const body = 'ZCZC GE07\r\nWZ 1234\r\nGALE WARNING DOVER\r\nSW 8 VEERING NW 6 LATER.\r\nNNNN\r\n';
  {
    const modem = new NavtexModem(m);
    modem.configure({ sitorB: false, afc: true });
    modem.setFrequency(1000);
    const audio = fskAudio(fec(ccir476(body)), 1000 + 8, { noise: noiseFor(6) });
    const r = receiveNavtex(modem, audio);
    const printed = r.text.replace(/\r/g, '');
    check(printed.includes('GALE WARNING DOVER') && printed.includes('SW 8 VEERING NW 6 LATER.'), `the text through noise (S/N 6 dB) and 8 Hz off: ${JSON.stringify(printed.slice(0, 80))}`);
    check(printed.includes('ZCZC GE07'), 'the header printed as fldigi prints it');
    const msg = r.messages[0];
    check(r.messages.length === 1 && msg.origin === 'G' && msg.subject === 'E' && msg.number === 7, `one message, header G E 07 (${JSON.stringify(r.messages.map(({ text, ...h }) => h))})`);
    check(msg && msg.text.includes('GALE WARNING DOVER') && navtexHeader(msg).kindName === 'Meteorological forecast', 'its text, a meteorological forecast');
    // Our AFC check (navtex_afc.h, on by default) puts it on the middle of the two tones.
    check(Math.abs(r.freq - 1008) < 3 && r.guard && r.guard.locked, `AFC follows the signal: ${r.freq.toFixed(1)} Hz (sent on 1008)`);
    modem.delete();
  }
  {
    // Tuned by a click on the waterfall: the signal at 1500 Hz, the receiver put there.
    const modem = new NavtexModem(m);
    modem.configure({ sitorB: false, afc: false });
    modem.setFrequency(1500);
    const r = receiveNavtex(modem, fskAudio(fec(ccir476(body)), 1500, { noise: noiseFor(10) }));
    check(r.messages.length === 1 && r.text.includes('GALE WARNING'), 'at 1500 Hz, AFC off');
    modem.delete();
  }
  {
    // Mark and space swapped (LSB): Reverse.
    const modem = new NavtexModem(m);
    modem.configure({ sitorB: false, afc: true, reverse: true });
    modem.setFrequency(1000);
    const r = receiveNavtex(modem, fskAudio(fec(ccir476(body)), 1000, { noise: noiseFor(10), reverse: true }));
    check(r.messages.length === 1, 'reversed signal with Reverse on');
    modem.delete();
  }
  {
    // Plain SITOR-B: the text, no messages.
    const modem = new NavtexModem(m);
    modem.configure({ sitorB: true, afc: true });
    modem.setFrequency(1000);
    const r = receiveNavtex(modem, fskAudio(fec(ccir476('CQ DE TEST 73\r\nRYRY 123\r\n')), 1000, { noise: noiseFor(10) }));
    check(r.text.includes('CQ DE TEST 73') && r.text.includes('123') && r.messages.length === 0, `SITOR-B text: ${JSON.stringify(r.text.trim().slice(0, 40))}`);
    modem.delete();
  }
  {
    const modem = new NavtexModem(m);
    modem.configure({ sitorB: false, afc: true });
    modem.setFrequency(1000);
    const r = receiveNavtex(modem, Float32Array.from({ length: SR * 10 }, () => 0.3 * gauss()));
    check(r.messages.length === 0 && r.text.replace(/\s/g, '').length < 10, `noise alone: ${r.text.length} characters, no message`);
    modem.delete();
  }

  console.log('NAVTEX: our AFC check beside fldigi\'s');
  // A NAVTEX message as above (about 30 s) and where the receiver ends up.
  const navRun = ({ off = 0, snr = 6, reverse = false, guard = true, carrier = null, audio = null }) => {
    const modem = new NavtexModem(m);
    modem.configure({ sitorB: false, afc: true, reverse, guard });
    modem.setFrequency(1000);
    const a = audio || fskAudio(fec(ccir476(body)), 1000 + off, { noise: noiseFor(snr), reverse });
    if (carrier) for (let i = 0; i < a.length; i++) a[i] += carrier.amp * Math.sin(2 * Math.PI * carrier.hz * i / SR);
    const r = receiveNavtex(modem, a);
    modem.delete();
    return { ...r, copied: r.text.includes('GALE WARNING DOVER') && r.text.includes('SW 8 VEERING NW 6 LATER.') && r.messages.length === 1 };
  };
  {
    // fldigi's own AFC weighs mark against space, and SITOR-B sends 4 marks to 3 spaces: it settles
    // 10-20 Hz above the signal. The check off is fldigi's own.
    const off = navRun({ guard: false }), on = navRun({});
    check(off.copied && off.freq - 1000 > 5 && on.copied && Math.abs(on.freq - 1000) < 2,
      `settled offset: fldigi's own ${(off.freq - 1000).toFixed(1)} Hz, with the check ${(on.freq - 1000).toFixed(1)} Hz`);
  }
  {
    // Caught 25, 50 and 100 Hz off (fldigi's own AFC sees about ±10 Hz) and put on the signal.
    const res = [-100, -50, 25, 100].map((off) => ({ off, ...navRun({ off }) }));
    check(res.every((r) => r.copied && Math.abs(r.freq - 1000 - r.off) < 3),
      `caught and tuned: ${res.map((r) => `${r.off} Hz off → ${(r.freq - 1000 - r.off).toFixed(1)}${r.copied ? '' : ' (not copied)'}`).join(', ')}`);
  }
  {
    const r = navRun({ off: 0, snr: -3 }), rv = navRun({ off: 40, snr: 3, reverse: true });
    check(r.copied && Math.abs(r.freq - 1000) < 3, `through noise at -3 dB S/N: copied, ${(r.freq - 1000).toFixed(1)} Hz off`);
    check(rv.copied && Math.abs(rv.freq - 1040) < 3, `reversed, 40 Hz off: copied, ${(rv.freq - 1040).toFixed(1)} Hz off`);
  }
  {
    // A carrier 175 Hz above the mark tone looks like a mark/space pair with it; it is a line, not a
    // keyed tone, so it is not taken.
    const r = navRun({ carrier: { hz: 1260, amp: 0.5 } });
    check(r.copied && Math.abs(r.freq - 1000) < 3, `a carrier at 1260 Hz beside the signal: ${(r.freq - 1000).toFixed(1)} Hz off, copied`);
  }
  {
    // Noise, and noise with a carrier: the receiver stays where it was put (fldigi's own AFC follows
    // the noise away).
    const noise = () => Float32Array.from({ length: SR * 60 }, () => noiseFor(6) * gauss());
    const on = navRun({ audio: noise() }), off = navRun({ audio: noise(), guard: false });
    const c = navRun({ audio: noise(), carrier: { hz: 1120, amp: 0.5 } }), c2 = navRun({ audio: noise(), carrier: { hz: 1085, amp: 0.3 } });
    check(on.freq === 1000 && c.freq === 1000 && c2.freq === 1000 && !on.guard.locked && !c.guard.locked,
      `60 s of noise: stays on 1000 Hz (fldigi's own AFC: ${off.freq.toFixed(0)} Hz); with a carrier at 1120 or 1085 Hz: ${c.freq.toFixed(0)}, ${c2.freq.toFixed(0)} Hz`);
  }
  console.log(`  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}

if (failures) { console.log(`${failures} failed`); process.exit(1); }
console.log('All passed');
