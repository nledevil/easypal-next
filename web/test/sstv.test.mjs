// SSTV:  node web/test/sstv.test.mjs [path/to/sstv.mjs] [--sweep]
// Checks the helpers (QSSTV's mode table, airtime, picture names, holding a picture for its FSK
// ID, the log entry and its ADIF), then, if the modem has been built (modem/build-wasm/sstv.mjs, or
// the path given), sends pictures through QSSTV's SSTV transmitter and decodes them back at 48 kHz
// as the worker does (modes/sstv/sstv-core.js, fed in 100 ms blocks): every mode we send, through
// noise, with the mode found by its VIS code and the sender's FSK ID; the receiver finding the mode
// from the line syncs alone when the VIS is lost; slant from a sound card clock 10 Hz off (48010
// against 48000) corrected, and not without auto slant; two pictures back to back; noise alone.
// --sweep also finds, for the common modes, the lowest S/N each still decodes at (slow).
// Without a build the modem part is skipped: CI's web tests run before the modems are built, and
// its build job runs this file again with them.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  MODES, TX_MODES, TX_GROUPS, RX_MODES, NEW_TX_MODES, modeByShort, airtime, pictureName, cleanCall, qsoEntry, PictureCatch, SstvModem, isGrey,
} from '../modes/sstv/sstv-core.js';
import { toAdif, loggable } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const args = process.argv.slice(2);
const sweep = args.includes('--sweep');

console.log('Modes and airtime');
{
  check(MODES.length === 46 && MODES.every((m, i) => m.index === i), 'QSSTV\'s 46 modes, in its order');
  check(TX_GROUPS.flatMap(([, l]) => l).every((s) => modeByShort(s)), 'every mode offered is in the table');
  check(NEW_TX_MODES.every((s) => TX_MODES.includes(s)) && !TX_MODES.some((s) => /^MC/.test(s)) && RX_MODES.includes('MC110-N'), 'MR175, FAX480, AVT and MP-N sent; MC-N received only');
  check(modeByShort('MR175').vis === 0x4c23 && modeByShort('MR140').vis === 0x4a23, 'MR175 has its own VIS code (MMSSTV\'s 0x4C23)');
  check(Math.abs(airtime('FAX480') - (5.002 + 133.633)) < 1e-9 && Math.abs(airtime('AVT90') - (1.71 + 5.3108 + 90.0045)) < 1e-9 &&
    Math.abs(airtime('MP73-N') - (1.41 + 0.95 + 72.9665)) < 1e-9, 'airtime of FAX480 (phasing), AVT (header) and the narrow modes (their VIS)');
  const m1 = airtime('M1', 'N0XYZ');
  check(Math.abs(m1 - (1.41 + 0.3 + 114.297 + 0.522 + 8 * 0.132)) < 1e-9, `Martin 1 with an FSK ID: ${m1.toFixed(2)} s`);
  check(Math.abs(airtime('MP73') - (1.41 + 0.54 + 72.9642)) < 1e-9, 'MMSSTV modes: a 16-bit VIS');
  check(airtime('nope') === 0, 'an unknown mode: 0');
}

console.log('Names, calls, the log');
{
  check(pictureName('M1', Date.UTC(2026, 11, 8, 14, 5, 30)) === 'M1_20261208_1405Z.png', 'picture name: mode and UTC time');
  check(pictureName('SC2-60', 0) === 'SC2-60_19700101_0000Z.png', 'picture name with a dash');
  check(cleanCall(' k1abc ') === 'K1ABC' && cleanCall('W1AW/P') === 'W1AW/P' && cleanCall('ABC') === '' && cleanCall('12') === '', 'FSK IDs that are callsigns');
  const t0 = Date.UTC(2026, 11, 8, 18, 0, 15), t1 = t0 + 240000;
  const e = qsoEntry({ call: 'k1abc', rstSent: '595', rstRcvd: '575', timeOn: t0, now: t1, dialHz: 14230000, mode: 'Martin 1' });
  check(loggable(e, 'N0XYZ'), 'a QSO is a log record');
  const adif = toAdif([e], { myCall: 'N0XYZ', myGrid: 'FN42' });
  for (const f of ['<CALL:5>K1ABC', '<MODE:4>SSTV', '<RST_SENT:3>595', '<RST_RCVD:3>575', '<TIME_ON:6>180015', '<TIME_OFF:6>180415', '<FREQ:9>14.230000', '<BAND:3>20m']) check(adif.includes(f), `ADIF ${f}`);
  check(!adif.includes('SUBMODE'), 'no SUBMODE');
  check(!loggable({ dir: 'rx', kind: 'sstv', callsign: 'K1ABC' }, 'N0XYZ'), 'a received picture alone is not a log record (as in QSSTV)');
}

console.log('Holding a picture for its FSK ID');
{
  const c = new PictureCatch({ holdMs: 4000 });
  c.add({ mode: 'M1' }, 1000);
  check(c.take(2000).length === 0, 'held while the FSK ID may still come');
  c.call('w1aw', 2500);
  const got = c.take(2600);
  check(got.length === 1 && got[0].call === 'W1AW', 'saved with the call as soon as it comes');
  c.add({ mode: 'S1' }, 10000);
  c.call('n0xyz', 15000);
  const late = c.take(15000);
  check(late.length === 1 && late[0].call === '', 'a call after the hold is not given to it');
  c.add({ mode: 'R36' }, 20000);
  check(c.take(20001, true).length === 1, 'flushed when a new picture starts');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = args.find((a) => !a.startsWith('--')) || join(here, '../../modem/build-wasm/sstv.mjs');
if (!existsSync(modPath)) {
  console.log(`Round trip through the modem: skipped (no ${modPath}; build it with modem/modes/sstv/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const modem = new SstvModem(m);

  console.log('The modem\'s table');
  {
    const t = modem.modes();
    check(t.length === MODES.length && t.every((x, i) => x.shortName === MODES[i].short && x.name === MODES[i].name && x.width === MODES[i].width &&
      x.height === MODES[i].height && x.vis === MODES[i].vis && Math.abs(x.seconds - MODES[i].seconds) < 1e-6), 'sstv-core.js has QSSTV\'s table');
    check(TX_MODES.every((s) => Math.abs(m.airtime(modeByShort(s).index, 'N0XYZ') - airtime(s, 'N0XYZ')) < 1e-6), 'airtime() as the modem works it out');
  }

  let seed = 11;
  const gauss = () => {   // Box-Muller on a fixed LCG, so the test is the same every run
    const u = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) + 1) / 0x80000001;
    return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  };
  // A test picture: colour ramps across and down, a checkerboard in blue, white and black bars at
  // the left and right edges (where a slant shows most).
  const picture = (w, h) => {
    const p = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const bar = x < w / 16 ? 255 : x >= w - w / 16 ? 0 : -1;
      p[i] = bar >= 0 ? bar : Math.round((x * 255) / w);
      p[i + 1] = bar >= 0 ? bar : Math.round((y * 255) / h);
      p[i + 2] = bar >= 0 ? bar : (Math.floor(x / (w / 8)) + Math.floor(y / (h / 8))) % 2 ? 230 : 25;
      p[i + 3] = 255;
    }
    return p;
  };
  // Mean difference per colour channel (luminance for black and white modes), 0..255.
  const meanError = (a, b, w, h, grey) => {
    let e = 0;
    const lum = (p, i) => 0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2];
    for (let i = 0; i < w * h * 4; i += 4) {
      if (grey) e += Math.abs(lum(a, i) - lum(b, i));
      else for (let c = 0; c < 3; c++) e += Math.abs(a[i + c] - b[i + c]) / 3;
    }
    return e / (w * h);
  };
  // pcm (Int16, 48 kHz at the sender's clock) as a receiver whose clock runs at rxRate hears it,
  // after 1 s of noise and with 4 s after it, at this S/N (the signal's power against the noise's
  // in 2500 Hz: white noise at 48 kHz spreads over 24 kHz), fed in 100 ms blocks.
  const receive = (pcms, { snr = null, rxRate = 48000, gapS = 1 } = {}) => {
    const parts = [];
    for (const pcm of pcms) {
      const step = 48000 / rxRate;
      const n = Math.floor((pcm.length - 1) / step);
      const sig = new Float32Array(n);
      for (let i = 0; i < n; i++) { const t = i * step, k = Math.floor(t), f = t - k; sig[i] = ((1 - f) * pcm[k] + f * pcm[k + 1]) / 32768; }
      parts.push(new Float32Array(Math.round(48000 * gapS)), sig);
    }
    parts.push(new Float32Array(48000 * 4));
    const total = parts.reduce((s, p) => s + p.length, 0);
    const x = new Float32Array(total);
    let at = 0;
    for (const p of parts) { x.set(p, at); at += p.length; }
    const amp = 0.247;   // the modem's peak
    const sigma = snr === null ? 0 : Math.sqrt((amp * amp / 2) / 10 ** (snr / 10) * 24000 / 2500);
    if (sigma) for (let i = 0; i < x.length; i++) x[i] += sigma * gauss();
    modem.reset();
    const catcher = new PictureCatch();
    const pictures = [];
    const vis = [];
    let t = 0;
    for (let i = 0; i < x.length; i += 4800) {
      const r = modem.push(x.subarray(i, i + 4800));
      t += 100;
      if (r.started) pictures.push(...catcher.take(t, true));
      for (const d of r.done) catcher.add(d, t);
      if (r.call) catcher.call(r.call, t);
      if (r.vis) vis.push(r.vis);
      pictures.push(...catcher.take(t));
    }
    pictures.push(...catcher.take(t, true));
    return { pictures, vis };
  };
  const sent = new Map();
  const encode = (short, call = 'N0XYZ') => {
    const key = `${short} ${call}`;
    if (!sent.has(key)) {
      const md = modeByShort(short);
      const img = picture(md.width, md.height);
      const t0 = performance.now();
      const pcm = modem.encode(short, img, md.width, md.height, call);
      sent.set(key, { img, pcm, ms: performance.now() - t0 });
    }
    return sent.get(key);
  };
  const decodes = (short, r, { maxErr = 40 } = {}) => {
    const md = modeByShort(short);
    const p = r.pictures.find((q) => q.mode === short);
    if (!p || p.lines < md.height) return { ok: false, p };
    const err = meanError(encode(short).img, p.rgba, md.width, md.height, isGrey(short));
    return { ok: err <= maxErr, p, err };
  };

  console.log('Every mode we send, at 15 dB S/N (in 2500 Hz)');
  let rxMs = 0, rxSeconds = 0;
  for (const short of TX_MODES.filter((s) => !NEW_TX_MODES.includes(s) && (!process.env.SSTV_ONLY || process.env.SSTV_ONLY.split(',').includes(s)))) {
    const { pcm, ms } = encode(short);
    const secs = pcm.length / 48000;
    const t0 = performance.now();
    const r = receive([pcm], { snr: 15 });
    rxMs += performance.now() - t0;
    rxSeconds += secs + 5;
    const d = decodes(short, r);
    check(d.ok, `${short}: ${d.p ? `${d.p.width}x${d.p.height}, ${d.p.lines} lines, mean error ${d.err?.toFixed(1)}` : `nothing (got ${r.pictures.map((p) => p.mode).join(', ') || 'none'})`}`);
    check(Math.abs(secs - airtime(short, 'N0XYZ')) < 0.01, `    ${secs.toFixed(2)} s on the air (encoded in ${ms.toFixed(0)} ms), as airtime() works out`);
    if (d.p) check(d.p.call === 'N0XYZ', `    FSK ID: ${JSON.stringify(d.p.call)}`);
  }
  console.log(`  (receiving ran ${(rxSeconds / (rxMs / 1000)).toFixed(0)}x faster than real time)`);

  console.log('Modes sent since 2026-12-08: mode found and PSNR, at 15 dB S/N (the narrow ones at 20)');
  // PSNR in dB over the picture's colour channels (luminance for FAX480). Detected: the picture
  // comes out in the mode sent, and for AVT and MP-N their VIS was heard (the modem's own VIS
  // finder: AVT has no line syncs, and QSSTV misses the narrow VIS); MR175's VIS is checked below,
  // at 30 dB (QSSTV's own VIS decoder loses it at 15 dB, and the line syncs then find MR175).
  const psnr = (a, b, w, h, grey) => {
    let se = 0, n = 0;
    const lum = (p, i) => 0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2];
    for (let i = 0; i < w * h * 4; i += 4) {
      if (grey) { se += (lum(a, i) - lum(b, i)) ** 2; n++; } else for (let c = 0; c < 3; c++) { se += (a[i + c] - b[i + c]) ** 2; n++; }
    }
    return 10 * Math.log10((255 * 255) / (se / n));
  };
  // The least PSNR each must reach (dB), a few dB under what it gets with this noise. The narrow
  // modes swing 256 Hz (2044-2300) where the others swing 800, so they are noisier at the same S/N.
  // (With this noise, 2026-12-08: MR175 21.4, MP-N 15.4-15.6, AVT 17.6-21.7, FAX480 21.7.)
  const minPsnr = { MR175: 18, FAX480: 18, AVT24: 15, AVT90: 18, AVT94: 18, 'MP73-N': 13, 'MP110-N': 13, 'MP140-N': 13 };
  for (const short of NEW_TX_MODES.filter((s) => !process.env.SSTV_ONLY || process.env.SSTV_ONLY.split(',').includes(s))) {
    const md = modeByShort(short);
    const { img, pcm } = encode(short);
    const snr = /-N$/.test(short) ? 20 : 15;
    seed = 21;
    const r = receive([pcm], { snr });
    const p = r.pictures.find((q) => q.mode === short);
    const db = p && p.lines >= md.height ? psnr(img, p.rgba, md.width, md.height, isGrey(short)) : null;
    const found = !!p && (/^AVT|-N$/.test(short) ? r.vis.includes(short) : true);
    check(found && db !== null && db >= minPsnr[short] && p.call === 'N0XYZ',
      `${short} at ${snr} dB: ${p ? `${p.lines} lines, PSNR ${db?.toFixed(1)} dB (at least ${minPsnr[short]})` : `nothing (got ${r.pictures.map((q) => q.mode).join(', ') || 'none'})`}, VIS ${r.vis.join(', ') || 'none'}, FSK ID ${JSON.stringify(p?.call)}`);
    check(Math.abs(pcm.length / 48000 - airtime(short, 'N0XYZ')) < 0.01, `    ${(pcm.length / 48000).toFixed(2)} s on the air, as airtime() works out`);
  }
  {
    // MR175 was taken for MR140 (QSSTV gave it MR140's VIS); now each is named by its own.
    const a = receive([encode('MR175').pcm], { snr: 30 });
    check(a.vis.includes('MR175') && !a.vis.includes('MR140') && decodes('MR175', a).ok, `MR175 by its VIS code (VIS ${a.vis.join(', ')})`);
    const r = receive([encode('MR140').pcm], { snr: 30 });
    check(r.vis.includes('MR140') && !r.vis.includes('MR175') && decodes('MR140', r).ok, `MR140 still MR140 (VIS ${r.vis.join(', ')})`);
  }
  {
    // AVT has no line syncs: after a picture in another mode (which leaves QSSTV's sync position
    // where it ended), its VIS still starts the picture at its header.
    const r = receive([encode('R36').pcm, encode('AVT24').pcm], { snr: 25, gapS: 2 });
    check(decodes('R36', r).ok && decodes('AVT24', r, { maxErr: 40 }).ok, `Robot 36 then AVT24: ${r.pictures.map((p) => `${p.mode} ${p.lines} lines`).join('; ')}`);
  }
  {
    // A narrow picture found from its own VIS without the receiver set to it, and with its clock off.
    const r = receive([encode('MP73-N').pcm], { snr: 25, rxRate: 48010 });
    check(r.vis.includes('MP73-N') && decodes('MP73-N', r, { maxErr: 40 }).ok, `MP73-N at 48010 Hz: ${r.pictures.map((p) => `${p.mode} ${p.lines} lines`).join('; ') || 'nothing'}`);
  }

  console.log('VIS code');
  for (const short of ['M1', 'S1', 'R36', 'PD90', 'MP73', 'P3']) {
    const r = receive([encode(short).pcm], { snr: 25 });
    check(r.vis.includes(short) && decodes(short, r).ok, `${short}: VIS heard (${r.vis.join(', ') || 'none'}), picture decoded`);
  }
  {
    // No VIS (the start of the picture missed): the receiver finds the mode from the sync pulses.
    const { pcm } = encode('S2');
    const cut = pcm.subarray(Math.round(48000 * 3.5));
    const r = receive([cut], { snr: 25 });
    const p = r.pictures.find((q) => q.mode === 'S2');
    check(!r.vis.length && p && p.lines >= 240, `S2 without its leader and VIS: found from the line syncs (${p ? `${p.lines} lines` : r.pictures.map((q) => q.mode).join(', ') || 'nothing'})`);
  }

  {
    // A VIS read wrong ties QSSTV's receiver to the wrong mode: here a B/W 8 leader and VIS, then
    // a PD160 picture. The core starts the receiver again on the audio since the VIS, ignoring it.
    const head = encode('BW8').pcm.subarray(0, Math.round(48000 * 1.71));
    const body = encode('PD160').pcm.subarray(Math.round(48000 * 1.71));
    const pcm = new Int16Array(head.length + body.length);
    pcm.set(head); pcm.set(body, head.length);
    const r = receive([pcm], { snr: 25 });
    check(r.vis.includes('BW8') && decodes('PD160', r).ok, `a wrong VIS (BW8) before a PD160 picture: ${r.pictures.map((q) => `${q.mode} ${q.lines} lines`).join(', ') || 'nothing'}`);
  }

  console.log('Slant: the sender\'s sound card at 48000 Hz, ours at 48010 Hz (208 ppm)');
  for (const short of ['M1', 'S1', 'R36', 'PD120']) {
    modem.configure({ autoSlant: true });
    const on = decodes(short, receive([encode(short).pcm], { snr: 25, rxRate: 48010 }), { maxErr: 40 });
    modem.configure({ autoSlant: false });
    const off = decodes(short, receive([encode(short).pcm], { snr: 25, rxRate: 48010 }), { maxErr: 1e9 });
    modem.configure({ autoSlant: true });
    // Without it the receiver loses the line syncs part way (no whole picture), or the picture is skewed.
    const without = off.ok ? `mean error ${off.err.toFixed(1)}` : off.p ? `${off.p.lines} of ${modeByShort(short).height} lines` : 'no picture';
    check(on.ok && (!off.ok || off.err > on.err + 5), `${short}: auto slant mean error ${on.err?.toFixed(1)}; without, ${without}`);
  }
  {
    const r = receive([encode('M2').pcm], { snr: 25, rxRate: 47990 });
    check(decodes('M2', r).ok, 'M2 with our clock 10 Hz slow (47990 Hz)');
  }

  console.log('Two pictures back to back');
  {
    const r = receive([encode('R36').pcm, encode('M2', 'K1ABC').pcm], { snr: 20, gapS: 2 });
    const a = r.pictures.find((p) => p.mode === 'R36'), b = r.pictures.find((p) => p.mode === 'M2');
    check(a && b && a.lines === 240 && b.lines === 256 && a.call === 'N0XYZ' && b.call === 'K1ABC', `Robot 36 then Martin 2, each with its FSK ID: ${r.pictures.map((p) => `${p.mode} ${p.lines} lines de ${p.call}`).join('; ')}`);
  }

  console.log('Noise alone');
  {
    modem.reset();
    let n = 0, busy = 0;
    for (let i = 0; i < 1200; i++) {
      const x = new Float32Array(4800);
      for (let k = 0; k < x.length; k++) x[k] = 0.05 * gauss();
      const r = modem.push(x);
      n += r.done.length;
      busy += r.busy ? 1 : 0;
    }
    check(n === 0, `2 minutes of noise: no picture (busy ${(busy / 10).toFixed(1)} s of it)`);
  }

  console.log('Lower S/N');
  // Each with three noise seeds (the same whatever ran before). Near the limit a picture is lost now
  // and then, with one seed and not another, and not always at the lower level first (Robot 36 lost
  // one at 5 dB and none at 4): these levels pass with all three. SSTV_LOW='[["M1",3]]' tries others.
  for (const [short, snr] of (process.env.SSTV_LOW ? JSON.parse(process.env.SSTV_LOW) : [['M1', 4], ['S1', 4], ['R36', 6], ['PD90', 5]])) {
    const got = [11, 12, 13].map((s) => {
      seed = s;
      const d = decodes(short, receive([encode(short).pcm], { snr }), { maxErr: 60 });
      return d.ok ? d.err.toFixed(1) : d.p ? `${d.p.lines} lines` : 'nothing';
    });
    check(got.every((g) => /^\d+\.\d$/.test(g)), `${short} at ${snr} dB: mean error ${got.join(', ')}`);
  }
  if (sweep) {
    console.log('Sweep: the lowest S/N each mode decodes at (all lines, mean error under 60)');
    for (const short of ['M1', 'M2', 'S1', 'S2', 'SDX', 'R36', 'R72', 'PD50', 'PD90', 'PD120', 'PD180', 'MP73']) {
      let lowest = null;
      for (let snr = 9; snr >= -9; snr -= 1) {
        seed = 11;
        if (decodes(short, receive([encode(short).pcm], { snr }), { maxErr: 60 }).ok) lowest = snr; else break;
      }
      console.log(`  ${short.padEnd(6)} ${lowest ?? 'above 9'} dB`);
    }
  }
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exitCode = failures ? 1 : 0;
