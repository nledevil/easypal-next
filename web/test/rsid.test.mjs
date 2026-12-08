// RSID:  node web/test/rsid.test.mjs [path/to/rsid.mjs]
// Checks the mapping between fldigi's RSID codes and the page's modes and submodes (each code we
// name is one fldigi has; each keyboard mode's submode sends the code that names it back; the
// submodes exist in the modes), and putting the RSID ahead of an over. Then, if the modem has been
// built (modem/build-wasm/rsid.mjs, or the path given), sends every RSID the page knows with
// fldigi's encoder and hears it back with fldigi's detector at 48 kHz, as the worker does (100 ms
// blocks): at several frequencies with an offset, through noise; the lowest S/N each of a few is
// heard at; nothing heard from noise alone; RSIDs for modes the page doesn't have named only; and
// an MFSK16 over with TxID: the RSID first, heard before the over starts, and the over copied after
// tuning where the RSID said. Without a build that part is skipped (CI runs it again with them).
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { heardRsid, rsidFor, rsidPcm, withRsid, parseRtty, rttySubmode } from '../rsid-core.js';
import { SUBMODES as MFSK_SUBMODES, MfskModem } from '../modes/mfsk/mfsk-core.js';
import { isSubmode as isThor } from '../modes/thor/thor-core.js';
import { isSubmode as isHell } from '../modes/hell/hell-core.js';
import { SUBMODES as MT63_SUBMODES } from '../modes/mt63/mt63-core.js';
import { SUBMODES as PSK_SUBMODES } from '../modes/psk/psk-core.js';
import { parseSubmode as parseOlivia, submodeId as oliviaId } from '../modes/olivia/olivia-core.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

// Every RSID the page maps, by fldigi's name (the same list as rsid-core.js's, kept here by hand
// so a change there shows up).
const OURS = [
  'BPSK31', 'BPSK63', 'BPSK125', 'RTTY_45', 'RTTY_50',
  'MFSK8', 'MFSK16', 'MFSK32', 'MFSK11', 'MFSK22', 'MFSK31', 'MFSK64', 'MFSK128', 'MFSK64L', 'MFSK128L',
  ...['4_125', '4_250', '4_500', '4_1000', '4_2000', '8_125', '8_250', '8_500', '8_1000', '8_2000', '16_500', '16_1000', '16_2000', '32_1000', '32_2000', '64_2000'].map((s) => `OLIVIA_${s}`),
  ...['4_125', '4_250', '4_500', '4_1000', '4_2000', '8_125', '8_250', '8_500', '8_1000', '8_2000', '16_250', '16_500', '16_1000', '16_2000', '32_1000', '32_2000', '64_500', '64_1000', '64_2000'].map((s) => `CONTESTIA_${s}`),
  'THOR_4', 'THOR_5', 'THOR_8', 'THOR_11', 'THOR_16', 'THOR_22', 'THOR25x4', 'THOR50x1', 'THOR50x2', 'THOR100', 'THOR25', 'THOR32', 'THOR44', 'THOR56', 'THOR_MICRO',
  ...[4, 5, 8, 11, 16, 22].flatMap((n) => [`DOMINOEX_${n}`, `DOMINOEX_${n}_FEC`]), 'DOMINOEX_44', 'DOMINOEX_88', 'DOMINOEX_MICRO',
  'MT63_500_ST', 'MT63_500_LG', 'MT63_1000_ST', 'MT63_1000_LG', 'MT63_2000_ST', 'MT63_2000_LG',
  'FELD_HELL', 'HELL_80', 'FM_HELL_105', 'FM_HELL_245', 'CW', 'SSTV', 'FAX',
];
const KEYBOARD = ['psk', 'rtty', 'mfsk', 'olivia', 'thor', 'mt63', 'hell', 'cw'];

console.log('The mapping to our modes');
{
  const mapped = OURS.map((name) => heardRsid({ name, hz: 1500.4 }));
  check(mapped.every((h) => h.mode), `all ${OURS.length} map to a mode of ours`);
  const h = heardRsid({ name: 'MFSK16', hz: 1520.3 });
  check(h.mode === 'mfsk' && h.submode === 'MFSK16' && h.hz === 1520 && h.label === 'MFSK16', `MFSK16 at 1520.3 Hz: ${JSON.stringify(h)}`);
  const d = heardRsid({ name: 'DOMINOEX_8_FEC', hz: 1000 });
  check(d.mode === 'thor' && d.submode === 'dominoex-8' && d.fec === true && heardRsid({ name: 'DOMINOEX_8', hz: 1 }).fec === false, 'DominoEX 8 with FEC and without: thor, dominoex-8, fec as named');
  check(heardRsid({ name: 'RTTY_45', hz: 915 }).submode === '45.45/170' && parseRtty('45.45/170').baud === 45.45 && rttySubmode(50, 170) === '50/170', 'RTTY 45.45/170 and 50/170');
  const u = heardRsid({ name: 'MT63_500_VST', hz: 1500 });
  check(u.mode === null && u.label === 'MT63 500 VST' && u.hz === 1500, `a mode we don't have: named only (${u.label})`);
  check(heardRsid({ name: 'PACTOR1_FEC', hz: null }).hz === null && heardRsid({ name: 'SSTV', hz: NaN }).mode === 'sstv', 'no frequency: null (fldigi gives none for a mode it lacks); SSTV switches to SSTV');

  // Each keyboard mode's submode sends the RSID that names it again (fldigi's assigned()).
  let back = 0;
  for (const name of OURS) {
    const k = heardRsid({ name, hz: 1500 });
    if (!KEYBOARD.includes(k.mode)) continue;
    const sent = rsidFor(k.mode, { submode: k.submode, hz: 1500, fec: k.fec });
    if (sent !== name) check(false, `${name}: ${k.mode} ${k.submode} sends ${sent}`); else back++;
  }
  check(back === OURS.length - 2, `every keyboard-mode RSID (${back}) comes back from its mode and submode`);
  check(rsidFor('rtty', { submode: '45.45/85' }) === null && rsidFor('mfsk', { submode: 'MFSK4' }) === null && rsidFor('hell', { submode: 'x5' }) === null && rsidFor('olivia', { submode: 'olivia-16-250' }) === null,
    'none for RTTY at 85 Hz shift, MFSK4, Hell X5, Olivia 16/250 (fldigi has no code)');
  check(rsidFor('thor', { submode: 'dominoex-44', fec: true }) === 'DOMINOEX_44' && rsidFor('sstv', {}) === null && rsidFor('easypal', {}) === null, 'DominoEX 44 with FEC: its one code; nothing for SSTV or EasyPal');

  check(rsidFor('fsq', { submode: 'ifkp-2.0' }) === 'IFKP' && rsidFor('fsq', { submode: 'fsq-3' }) === null && heardRsid({ name: 'IFKP', hz: 1500 }).mode === 'fsq',
    'IFKP: one code for every speed, heard as the FSQ tab; FSQ has none');
  // The submodes named are ones the modes have.
  const subs = { psk: (s) => s in PSK_SUBMODES, mfsk: (s) => MFSK_SUBMODES.some((x) => x.id === s), thor: isThor, hell: isHell, mt63: (s) => MT63_SUBMODES.includes(s),
    olivia: (s) => oliviaId(parseOlivia(s)) === s, rtty: (s) => { const r = parseRtty(s); return [45.45, 50].includes(r.baud) && [85, 170, 425, 850].includes(r.shift); } };
  const bad = mapped.filter((h) => subs[h.mode] && !subs[h.mode](h.submode));
  check(!bad.length, `each submode is one its mode has${bad.length ? `: not ${bad.map((h) => h.submode)}` : ''}`);
}

console.log('The RSID ahead of an over');
{
  const rsid = Int16Array.from({ length: 100 }, (_, i) => i + 1);
  const piece = { pcm: Int16Array.from({ length: 50 }, () => -7), starts: [0, 10], lead: 5 };
  const r = withRsid(rsid, piece);
  check(r.pcm.length === 150 && r.pcm[0] === 1 && r.pcm[99] === 100 && r.pcm[100] === -7 && r.lead === 105 && r.starts === piece.starts, 'the RSID first, the over straight after it; the text\'s start moves on by the RSID\'s length');
  check(withRsid(null, piece) === piece && withRsid(new Int16Array(0), piece) === piece, 'no RSID: the over as it was');
  check(rsidPcm(Float32Array.of(1, -1, 0.5, 2))[3] === 29000 && rsidPcm(Float32Array.of(-1))[0] === -29000, 'audio scaled to the modes\' peak (29000)');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/rsid.mjs');
if (!existsSync(modPath)) {
  console.log(`Through fldigi's RSID: skipped (no ${modPath}; build it with modem/modes/rsid/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const table = m.table();
  const byName = new Map(table.map((t) => [t.name, t]));
  let seed = 11;
  const rand = () => {   // mulberry32, so the test is the same every run (an LCG's period shows as tones)
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) + 1) / 4294967297;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());
  const encode = (name, hz) => (byName.get(name).fldigi ? m.encode(name, hz) : m.encodeCode(byName.get(name).code, hz));
  // The signal at a quarter scale after `before` s of noise, then 1 s more, at this S/N: its power
  // (over the tones, not the silence) against the noise's in 2500 Hz. Heard in 100 ms blocks;
  // returns [{ name, hz, at }], at: the sample after which it was reported.
  const det = new m.Detector();
  const hear = (audio, { snr = null, before = 1, after = 1 } = {}) => {
    let p = 0, k = 0;
    for (const v of audio) if (v) { p += (0.25 * v) ** 2; k++; }
    p /= k || 1;
    const sigma = snr === null ? 0 : Math.sqrt(p / 10 ** (snr / 10) * 24000 / 2500);
    const off = Math.round(before * 48000), n = audio.length + off + Math.round(after * 48000);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = (i >= off && i < off + audio.length ? 0.25 * audio[i - off] : 0) + sigma * gauss();
    det.reset();
    const out = [];
    for (let i = 0; i < n; i += 4800) for (const h of det.push(x.subarray(i, i + 4800))) out.push({ name: h.name, hz: Number.isFinite(h.hz) ? h.hz : null, at: Math.min(n, i + 4800) - off });
    return out;
  };

  console.log(`fldigi's RSID table (${table.length} codes)`);
  {
    const missing = OURS.filter((n) => !byName.has(n));
    check(!missing.length, `every RSID the page maps is fldigi's${missing.length ? `: not ${missing}` : ''}`);
    check(byName.get('MFSK16').code === 57 && byName.get('BPSK31').code === 1 && byName.get('MFSK64').code === 620 && byName.get('MFSK64').extended, 'codes: MFSK16 57, BPSK31 1, MFSK64 620 (second set)');
    check(!byName.get('SSTV').fldigi && !byName.get('FAX').fldigi && byName.get('CW').fldigi, 'SSTV and FAX: codes without a mode in fldigi; CW has one');
  }

  console.log('Every RSID, sent and heard (S/N -6 dB in 2500 Hz, three frequencies, offsets up to 4 Hz)');
  {
    let ok = 0, worst = 0;
    const freqs = [600, 1500, 2400];
    OURS.forEach((name, i) => {
      const f = freqs[i % 3] + ((i * 37) % 9 - 4) * 0.97;   // an offset of up to 4 Hz either way
      const a = encode(name, f);
      const h = hear(a, { snr: -6 });
      const got = h.length === 1 && h[0].name === name && (byName.get(name).fldigi ? Math.abs(h[0].hz - f) <= 6 : h[0].hz == null);
      if (got) { ok++; if (h[0].hz != null) worst = Math.max(worst, Math.abs(h[0].hz - f)); } else check(false, `${name} at ${f.toFixed(1)} Hz: ${JSON.stringify(h)}`);
    });
    check(ok === OURS.length, `${ok} of ${OURS.length} heard once, as themselves; the frequency within ${worst.toFixed(1)} Hz (fldigi's resolution is 5.4 Hz)`);
    const t1 = encode('MFSK16', 1500).length / 48000, t2 = encode('MFSK64', 1500).length / 48000;
    check(Math.abs(t1 - 25 * 1024 / 11025) < 0.01 && Math.abs(t2 - 50 * 1024 / 11025) < 0.01, `${t1.toFixed(2)} s (silence, 15 tones, silence), ${t2.toFixed(2)} s with ESCAPE and the second code`);
  }

  console.log('Through noise: how often each is heard (20 tries a step), and the lowest S/N heard 9 times in 10');
  for (const name of ['MFSK16', 'BPSK31', 'THOR_22', 'MFSK64']) {
    let lowest = null;
    const rates = [];
    for (let snr = -4; snr >= -20; snr -= 2) {
      let n = 0;
      for (let t = 0; t < 20; t++) {
        const f = 700 + 80 * t + 1.3;
        const h = hear(encode(name, f), { snr, before: 0.5, after: 0.5 });
        if (h.length && h[0].name === name && Math.abs(h[0].hz - f) <= 6) n++;
      }
      rates.push(`${snr} dB ${n * 5}%`);
      if (n >= 18 && lowest === snr + 2 || n >= 18 && lowest === null) lowest = snr;
      if (n === 0) break;
    }
    check(lowest !== null && lowest <= -8, `${name}: down to ${lowest} dB (${rates.join(', ')})`);
  }

  console.log('Noise alone, and what isn\'t ours');
  {
    const h = hear(new Float32Array(48000 * 60), { snr: 0 });   // noise alone, at the level an RSID at 0 dB would have
    check(h.length === 0, `60 s of noise: nothing heard${h.length ? ` (${JSON.stringify(h)})` : ''}`);
    const b = hear(m.encode('BPSK250', 1800), { snr: -3 });
    const bh = b[0] && heardRsid(b[0]);
    check(bh && bh.name === 'BPSK250' && bh.mode === null && Math.abs(bh.hz - 1800) <= 6, `BPSK250 (fldigi has it, we don't): ${bh?.label} at ${bh?.hz} Hz, named only`);
    const s = hear(m.encodeCode(byName.get('PACTOR1_FEC').code, 1200), { snr: -3 });
    check(s.length === 1 && s[0].name === 'PACTOR1_FEC' && s[0].hz == null && heardRsid(s[0]).mode === null, 'PACTOR1_FEC (fldigi lacks it too): the name, no frequency');
    check(m.encode('SSTV', 1500).length === 0 && m.encode('nonsense', 1500).length === 0, 'fldigi sends nothing for SSTV (no mode) or an unknown name');
  }

  console.log('TxID: an MFSK16 over with its RSID, heard and copied');
  {
    const mf = join(here, '../../modem/build-wasm/mfsk.mjs');
    if (!existsSync(mf)) {
      check(true, 'skipped (no mfsk.mjs)');
    } else {
      const modem = new MfskModem(await (await import(pathToFileURL(mf).href)).default());
      modem.configure({ submode: 'MFSK16', reverse: false, afc: true, squelch: true, squelchLevel: 20 });
      const hz = 1520, msg = 'CQ CQ DE K1ABC K1ABC K';
      const over = modem.encode(msg, hz);
      const rsid = rsidPcm(encode('MFSK16', hz));
      const first = withRsid(rsid, { pcm: over.pcm, lead: 0 });
      check(first.lead === rsid.length && first.pcm.length === rsid.length + over.pcm.length, `the over's first piece: ${(rsid.length / 48000).toFixed(2)} s of RSID, then ${(over.pcm.length / 48000).toFixed(1)} s of MFSK16`);
      // The station hearing it: the RSID detector on everything; the MFSK receiver tuned where
      // the RSID said, from then on (as Switch does).
      const audio = Float32Array.from(first.pcm, (v) => v / 32768);
      const h = hear(audio, { snr: -3, after: 3 });
      check(h.length === 1 && h[0].name === 'MFSK16' && Math.abs(h[0].hz - hz) <= 6, `heard ${h[0]?.name} at ${h[0]?.hz?.toFixed(1)} Hz`);
      check(h[0] && h[0].at <= rsid.length + 4800, `reported ${(h[0]?.at / 48000).toFixed(2)} s in, before the over starts at ${(rsid.length / 48000).toFixed(2)} s`);
      if (h[0]) {
        modem.reset();
        modem.setFrequency(Math.round(h[0].hz));
        let text = '';
        const tail = new Float32Array(audio.length - h[0].at + 2 * 48000);
        tail.set(audio.subarray(h[0].at).map((v) => 0.25 * v));
        for (let i = 0; i < tail.length; i += 4800) text += modem.push(tail.subarray(i, i + 4800)).text;
        check(text.includes(msg), `MFSK16 copied after tuning to ${Math.round(h[0].hz)} Hz: ${JSON.stringify(text.trim())}`);
      }
    }
  }
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
