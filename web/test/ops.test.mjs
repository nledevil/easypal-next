// Tune, CW ID, channel monitor and the waterfall:  node web/test/ops.test.mjs
// (log export: log-format.test.mjs; EasyPal's messages, hybrid and FIX: easypal-ops.test.mjs)
import {
  SAMPLE_RATE, DRM_RMS, tonePcm, morseElements, morsePcm, joinPcm, MORSE,
  ChannelMonitor, signalPhrase, withArticle, bandPowerDb, waterfallPcm,
  waterfallTextBitmap, waterfallTextPcm, WF_TEXT_ROWS, WF_TEXT_ROW_S, WF_TEXT_FADE_S, WF_PIC_COL_HZ,
  wfHz, wfBox, wfLevels, wfIndex, spectrumFloorDb,
} from '../ops.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const rms = (pcm) => Math.sqrt(pcm.reduce((s, v) => s + (v / 32768) ** 2, 0) / pcm.length);
const near = (a, b, tol) => Math.abs(a - b) <= tol;

console.log('Tune');
{
  const pcm = tonePcm({ seconds: 2 });
  check(pcm.length === 2 * SAMPLE_RATE, '2 s at 48 kHz');
  check(near(rms(pcm.subarray(4800, 91200)), DRM_RMS, 0.002), `RMS ${rms(pcm.subarray(4800, 91200)).toFixed(4)} matches HamDRM's average level ${DRM_RMS}`);
  check(Math.abs(pcm[0]) < 50 && Math.abs(pcm[pcm.length - 1]) < 50, 'starts and ends at silence (no click)');
  // frequency: count zero crossings over the steady part
  let z = 0;
  for (let i = 4801; i < 52800; i++) if ((pcm[i - 1] < 0) !== (pcm[i] < 0)) z++;
  check(near(z / 2, 1500, 2), `1500 Hz (${z / 2} cycles in 1 s)`);
}

console.log('Morse');
{
  // PARIS is the standard word: 50 units including the 7-unit word gap that follows it.
  const units = morseElements('PARIS').reduce((s, e) => s + e.units, 0);
  check(units === 43, `PARIS is 43 units before the word gap (${units})`);
  const two = morseElements('PARIS PARIS').reduce((s, e) => s + e.units, 0);
  check(two === 43 + 50, 'word gap is 7 units');

  // Decode the keying back to text.
  const decode = (els) => {
    const rev = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));
    let out = '', cur = '';
    for (const e of els) {
      if (e.on) cur += e.units === 1 ? '.' : '-';
      else if (e.units >= 3) { out += rev[cur] ?? '#'; cur = ''; if (e.units >= 7) out += ' '; }
    }
    return out + (rev[cur] ?? '');
  };
  check(decode(morseElements('de n0call/p')) === 'DE N0CALL/P', `"de n0call/p" keys as ${decode(morseElements('de n0call/p'))}`);
  check(decode(morseElements('DE K1ÄBC')) === 'DE K1BC', 'characters without a code are skipped');
  check(morseElements('').length === 0 && morsePcm('').length === 0, 'empty text, no audio');

  // Audio: length from PARIS timing; keyed segments at the right times; clean edges.
  const wpm = 20, unit = Math.round((1.2 / wpm) * SAMPLE_RATE);
  const pcm = morsePcm('PARIS', { wpm });
  check(pcm.length === 43 * unit, `PARIS at 20 WPM is ${(pcm.length / SAMPLE_RATE).toFixed(2)} s (43 × 60 ms)`);
  const pcm2 = morsePcm('E', { wpm });
  check(pcm2.length === unit && Math.abs(pcm2[0]) < 50 && Math.abs(pcm2[unit - 1]) < 300, 'a dot is one unit with ramped edges');
  const p = morsePcm('T', { wpm: 25 });
  check(p.length === Math.round((3 * 1.2 / 25) * SAMPLE_RATE), 'dash is 3 units at 25 WPM');
  const amp = Math.max(...morsePcm('T', { wpm }).map(Math.abs)) / 32768;
  check(near(amp, DRM_RMS * Math.SQRT2, 0.003), 'key-down level has the same average power as HamDRM');
}

console.log('Joining');
{
  const a = new Int16Array(100).fill(1), b = new Int16Array(50).fill(2);
  const j = joinPcm([a, null, b], 0.001);
  check(j.length === 198 && j[99] === 1 && j[100] === 0 && j[147] === 0 && j[148] === 2, 'pieces with 48 samples of silence between');
  check(joinPcm([a]).length === 100, 'one piece, no gap');
}

console.log('Channel monitor (wait TX while QRM)');
{
  const mon = new ChannelMonitor();
  let t = 0;
  const run = (ms, db, sync = false) => { for (const end = t + ms; t < end; t += 100) mon.update(t, db + (Math.random() - 0.5), sync); };
  run(500, -80);
  check(!mon.busy(t), 'too little history to judge: clear');
  run(5000, -80);
  check(!mon.busy(t), 'band noise only: clear');
  run(1000, -62);
  check(mon.busy(t) && /dB over the noise/.test(mon.reason), `a signal 18 dB up: busy (${mon.reason})`);
  run(1500, -80);
  check(mon.busy(t), 'short pause: still busy (3 s hold)');
  run(2000, -80);
  check(!mon.busy(t), 'quiet for over 3 s: clear');
  for (const end = t + 500; t < end; t += 100) mon.update(t, -80, true, 'a HamDRM signal');
  check(mon.busy(t) && mon.reason === 'a HamDRM signal', 'modem sync: busy whatever the level');
  run(4000, -80);
  check(!mon.busy(t), 'sync lost 4 s ago: clear');
  run(1000, -75);
  check(!mon.busy(t), '5 dB rise (under the 10 dB margin): clear');
  // The noise floor follows a band that gets noisier.
  const m2 = new ChannelMonitor();
  t = 0;
  for (; t < 60000; t += 100) m2.update(t, -90, false);
  for (const end = t + 60000; t < end; t += 100) m2.update(t, -70, false);
  check(m2.busy(t), 'a steady signal for a minute is still a signal, not the noise floor');
  for (const end = t + 120000; t < end; t += 100) m2.update(t, -70, false);
  check(!m2.busy(t) && near(m2.floor(), -70, 0.5), 'the floor follows a band that stays noisier for 2 minutes');
  m2.reset();
  check(m2.floor() == null && !m2.busy(t), 'reset forgets the history');
  // The mode's own signal is named as the mode says, or from its name.
  m2.update(t, -90, true, signalPhrase({ name: 'RTTY' }));
  check(m2.busy(t) && m2.reason === 'an RTTY signal', `RTTY: "${m2.reason}"`);
}

console.log('What the busy wait calls each mode\'s signal');
{
  const cases = [
    [{ name: 'EasyPal', signalName: 'a HamDRM signal' }, 'a HamDRM signal'],
    [{ name: 'FT8' }, 'an FT8 signal'], [{ name: 'FT4' }, 'an FT4 signal'], [{ name: 'WSPR' }, 'a WSPR signal'],
    [{ name: 'PSK' }, 'a PSK signal'], [{ name: 'RTTY' }, 'an RTTY signal'], [{ name: 'CW' }, 'a CW signal'],
    [{ name: 'Olivia' }, 'an Olivia signal'], [{ name: 'MFSK' }, 'an MFSK signal'], [{ name: 'Hell' }, 'a Hell signal'],
    [null, 'a signal'], [{}, 'a signal'],
  ];
  for (const [mode, want] of cases) check(signalPhrase(mode) === want, `${mode?.name ?? 'no mode'}: "${signalPhrase(mode)}"`);
  check(withArticle('8PSK') === 'an 8PSK' && withArticle('SSTV picture') === 'an SSTV picture' && withArticle('THOR') === 'a THOR', 'spelled out only when it is an abbreviation');
}

console.log('Band power');
{
  const hzPerBin = SAMPLE_RATE / 8192;
  const spec = new Float32Array(4096).fill(-100);
  check(near(bandPowerDb(spec, hzPerBin), -100, 0.01), 'flat -100 dB');
  for (let i = Math.round(1000 / hzPerBin); i < Math.round(1100 / hzPerBin); i++) spec[i] = -40;
  const p = bandPowerDb(spec, hzPerBin);
  check(p > -60 && p < -50, `a 100 Hz wide signal at -40 dB inside 300-2700 Hz raises it to ${p.toFixed(1)} dB`);
  const spec2 = new Float32Array(4096).fill(-100);
  for (let i = Math.round(3500 / hzPerBin); i < Math.round(4000 / hzPerBin); i++) spec2[i] = -20;
  check(near(bandPowerDb(spec2, hzPerBin), -100, 0.01), 'a signal outside the passband is ignored');
  check(bandPowerDb(new Float32Array(4096).fill(-Infinity), hzPerBin) === -Infinity, 'digital silence');
}

console.log('Waterfall scale');
{
  check(wfHz(512, 1024) === 1500 && wfHz(-5, 1024) === 0 && wfHz(2000, 1024) === 3000, 'x to Hz, 0 to 3 kHz');
  const b = wfBox(1500, 50);
  check(b.left === 50 && Math.abs(b.width - 50 / 30) < 1e-9, 'a 50 Hz mark at 1500 Hz');
  check(wfBox(2990, 50).width < 0.34 && wfBox(-10).left === 0, 'marks clipped to the waterfall');
}

console.log('Waterfall gain and zero');
{
  const fixed = wfLevels();
  check(wfIndex(-110, fixed) === 0 && wfIndex(-40, fixed) === 255 && wfIndex(-75, fixed) === 127, 'Gain 0, Zero 0: -110..-40 dBFS, as before');
  check(wfIndex(-Infinity, fixed) === 0 && wfIndex(NaN, fixed) === 0 && wfIndex(0, fixed) === 255, 'silence goes dark, overload white');
  check(wfIndex(-90, wfLevels({ zero: 10 })) === wfIndex(-80, fixed), 'Zero +10 shows a level as 10 dB stronger');
  const g10 = wfLevels({ gain: 10 });
  check(wfIndex(-110, g10) === 0 && wfIndex(-75, g10) === 255, 'Gain +10 halves the span: -110..-75');
  check(wfIndex(-40, wfLevels({ gain: -10 })) === 127, 'Gain -10 doubles it: -40 dBFS is mid-way');
  const auto = wfLevels({ floorDb: -80 });
  check(wfIndex(-95, auto) === 0 && wfIndex(-25, auto) === 255, 'auto: the noise floor is 15 dB above the bottom');
  check(wfIndex(-70, auto) === wfIndex(-100, wfLevels({ floorDb: -110 })), 'auto: the same picture at any receiver level');
  const ag = wfLevels({ floorDb: -80, gain: 10 });
  check(Math.abs(wfIndex(-80, ag) - wfIndex(-80, auto)) <= 1, `auto with Gain +10 keeps the floor at the same shade (${wfIndex(-80, ag)})`);
  check(wfIndex(-80, wfLevels({ floorDb: null })) === wfIndex(-80, fixed), 'no floor measured yet: the fixed range');
  // A noisy spectrum (-90 dBFS +-5) with 60 % of the band full of signals at -50.
  const hzPerBin = 48000 / 8192, spec = new Float32Array(4096).fill(-Infinity);
  let seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 600; i++) spec[i] = -90 + (rnd() - 0.5) * 10;
  for (let i = 60; i < 460; i++) if (i % 5 < 3) spec[i] = -50;
  const floor = spectrumFloorDb(spec, hzPerBin);
  check(floor > -96 && floor < -88, `noise floor ${floor.toFixed(1)} dB between strong signals filling 60 % of the band`);
  check(spectrumFloorDb(new Float32Array(4096).fill(-Infinity), hzPerBin) === null, 'silence: no floor');
}

console.log('Waterfall text');
{
  // Goertzel power of one frequency over a stretch of samples.
  const power = (pcm, from, to, hz) => {
    const w = (2 * Math.PI * hz) / SAMPLE_RATE, c = 2 * Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = from; i < to; i++) { const s0 = pcm[i] / 32768 + c * s1 - s2; s2 = s1; s1 = s0; }
    return (s1 * s1 + s2 * s2 - c * s1 * s2) / (to - from) ** 2;
  };
  // 3 columns (600, 1500, 2400 Hz) by 2 rows: top row lights the right column, bottom row the left.
  const bmp = { width: 3, height: 2, data: new Float32Array([0, 0, 1, 1, 0, 0]) };
  const rowSeconds = 0.1, n = rowSeconds * SAMPLE_RATE;
  const pcm = waterfallPcm(bmp, { rowSeconds });
  check(pcm.length === 2 * n, `2 rows of ${rowSeconds} s`);
  const first = [600, 1500, 2400].map((hz) => power(pcm, 1000, n - 1000, hz));
  const second = [600, 1500, 2400].map((hz) => power(pcm, n + 1000, 2 * n - 1000, hz));
  check(first[0] > 100 * first[2] && first[0] > 100 * first[1], 'bottom row goes out first (600 Hz)');
  check(second[2] > 100 * second[0] && second[2] > 100 * second[1], 'then the top row (2400 Hz)');
  check(near(rms(pcm), DRM_RMS, 0.005), `average level matches HamDRM (${rms(pcm).toFixed(3)})`);
  check(Math.abs(pcm[0]) < 200 && Math.abs(pcm[pcm.length - 1]) < 200, 'fades in and out');
  // A pixel that stays on across rows is one continuous tone: no dip at the row boundary.
  const steady = waterfallPcm({ width: 1, height: 3, data: new Float32Array([1, 1, 1]) }, { rowSeconds, loHz: 1000, hiHz: 1000 });
  let maxJump = 0;
  for (let i = n - 50; i < n + 50; i++) maxJump = Math.max(maxJump, Math.abs(steady[i + 1] - steady[i]));
  const env = (from) => { let m = 0; for (let i = from; i < from + 200; i++) m = Math.max(m, Math.abs(steady[i])); return m; };
  check(maxJump < 0.15 * 32767 * DRM_RMS * Math.SQRT2 + 200 && env(n - 100) > 0.9 * env(n / 2), 'a pixel on in two rows: no click or dip between them');
  // A full row of many columns: peaks stay inside 16 bits.
  const wide = waterfallPcm({ width: 100, height: 4, data: new Float32Array(400).fill(1) }, { rowSeconds: 0.05 });
  check(Math.max(...wide.map(Math.abs)) <= 32767 && near(rms(wide), DRM_RMS, 0.02), 'many columns at once: in range, same level');
  check(waterfallPcm({ width: 4, height: 2, data: new Float32Array(8) }).every((v) => v === 0), 'blank bitmap: silence');
}


console.log('Waterfall text: the font, and no stripes (an FFT of the audio, and our waterfall\'s view of it)');
{
  const show = (b) => Array.from({ length: b.height }, (_, r) => Array.from({ length: b.width }, (_, x) => (b.data[r * b.width + x] ? '#' : '.')).join('')).join('/');
  const call = waterfallTextBitmap('n0xyz');
  check(call.height === WF_TEXT_ROWS && call.width === 29 && show(waterfallTextBitmap('H')) === '#...#/#...#/#...#/#####/#...#/#...#/#...#',
    `a 5x7 dot-matrix font, a column between characters: N0XYZ is ${call.width} columns (${(call.width - 1) * WF_PIC_COL_HZ} Hz)`);
  check(waterfallTextBitmap('I1').width === 7 && waterfallTextBitmap('A B').width === 15, 'narrow characters take fewer columns (I and 1: 3), a space 3 more');
  check(show(waterfallTextBitmap('é~')) === show(waterfallTextBitmap('E?')), 'accents dropped, characters the font hasn\'t got drawn as ?');
  check(waterfallTextBitmap('W'.repeat(16)).width === 95 && waterfallTextBitmap('W'.repeat(40)).width <= 121, 'the 16 characters the setting takes fit (95 columns, 1880 Hz); longer text stops at 300-2700 Hz');
  const pcm = waterfallTextPcm('N0XYZ');
  check(near(pcm.length / SAMPLE_RATE, 3.15, 1e-9) && near(WF_TEXT_ROW_S * WF_TEXT_ROWS, 3.15, 1e-9), `a callsign: ${(pcm.length / SAMPLE_RATE).toFixed(2)} s on the air, 7 rows of ${WF_TEXT_ROW_S} s (it was 3.2 s)`);
  let peak = 0;
  for (const v of pcm) peak = Math.max(peak, Math.abs(v));
  check(peak < 32767 && rms(pcm) <= DRM_RMS + 0.005, `no peak clipped (${peak}), at most HamDRM's average level (${rms(pcm).toFixed(3)})`);

  // Goertzel power of hz over pcm[from, from + n) with a window.
  const power = (x, from, n, hz, win) => {
    const w = (2 * Math.PI * hz) / SAMPLE_RATE;
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) { const v = x[from + i] * win(i, n); re += v * Math.cos(w * i); im += v * Math.sin(w * i); }
    return re * re + im * im;
  };
  const hann = (i, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  const blackman = (i, n) => 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / n) + 0.08 * Math.cos((4 * Math.PI * i) / n);
  const dB = (p) => 10 * Math.log10(p + 1e-30);
  // 'HE': H's crossbar (row 3) is 5 columns side by side, sent 4th of 7 rows (the bottom row goes
  // first): after its dots have faded in, an FFT over the rest of the row has tones on the 20 Hz
  // columns only.
  const he = waterfallTextPcm('HE');
  const b = waterfallTextBitmap('HE'), lo = 1500 - ((b.width - 1) * WF_PIC_COL_HZ) / 2;
  const rowStart = (r) => Math.round((WF_TEXT_ROWS - 1 - r) * WF_TEXT_ROW_S * SAMPLE_RATE);
  const faded = Math.round(WF_TEXT_FADE_S * SAMPLE_RATE);
  const n = Math.round((WF_TEXT_ROW_S - WF_TEXT_FADE_S) * SAMPLE_RATE), from = rowStart(3) + faded;
  const cols = [0, 1, 2, 3, 4].map((x) => dB(power(he, from, n, lo + x * WF_PIC_COL_HZ, hann)));
  const mids = [0, 1, 2, 3].map((x) => dB(power(he, from, n, lo + x * WF_PIC_COL_HZ + 10, hann)));
  check(Math.min(...cols) - Math.max(...mids) > 30, `the audio's FFT: tones 20 Hz apart, nothing 10 Hz from them (${Math.min(100, Math.min(...cols) - Math.max(...mids)).toFixed(0)}+ dB down), so nothing can beat at 10 Hz`);
  // Our waterfall (8192 points, Blackman, a row each animation frame) across that crossbar, where
  // its window lies inside the row: the level at each column holds steady. The same bitmap with
  // 10 Hz columns (as before) draws stripes 0.1 s apart.
  const swing = (x, hz) => {
    const levels = [];
    for (let s = rowStart(3) + faded; s + 8192 <= rowStart(3) + WF_TEXT_ROW_S * SAMPLE_RATE; s += 200) levels.push(dB(power(x, s, 8192, hz, blackman)));
    return Math.max(...levels) - Math.min(...levels);
  };
  const ours = Math.max(...[1, 2, 3].map((x) => swing(he, lo + x * WF_PIC_COL_HZ)));
  const old = waterfallPcm(b, { loHz: 1500 - (b.width - 1) * 5, hiHz: 1500 + (b.width - 1) * 5, rowSeconds: WF_TEXT_ROW_S, fadeSeconds: WF_TEXT_FADE_S });
  const before = Math.max(...[1, 2, 3].map((x) => swing(old, 1500 - (b.width - 1) * 5 + x * 10)));
  check(ours < 1 && before > 3, `on our waterfall the crossbar holds steady: ${ours.toFixed(2)} dB swing (10 Hz columns: ${before.toFixed(1)} dB, the stripes)`);
  // And fldigi's or WSJT-X's (bins of 1-3 Hz: here 16384 points at 48 kHz): each column its own line.
  const fine = [0, 1, 2, 3, 4].map((x) => dB(power(he, rowStart(3) + faded, 16384, lo + x * WF_PIC_COL_HZ, hann)));
  const gaps = [0, 1, 2, 3].map((x) => dB(power(he, rowStart(3) + faded, 16384, lo + x * WF_PIC_COL_HZ + 10, hann)));
  check(Math.min(...fine) - Math.max(...gaps) > 20, `on a fine waterfall (2.9 Hz bins) the columns stand apart: ${(Math.min(...fine) - Math.max(...gaps)).toFixed(0)} dB between them`);
  // Changes of row don't splatter across the letters: 60 Hz to the side of the text, our
  // waterfall stays far below the dots all the way through (with 20 ms fades it doesn't).
  const side = (x, fade) => {
    const quick = fade !== WF_TEXT_FADE_S ? waterfallPcm(b, { loHz: lo, hiHz: lo + (b.width - 1) * WF_PIC_COL_HZ, rowSeconds: WF_TEXT_ROW_S, noClip: true, fadeSeconds: fade }) : x;
    let top = -Infinity, dot = -Infinity;
    for (let s = 0; s + 8192 <= quick.length; s += 400) {
      top = Math.max(top, dB(power(quick, s, 8192, lo - 60, blackman)));
      dot = Math.max(dot, dB(power(quick, s, 8192, lo, blackman)));
    }
    return dot - top;
  };
  const clean = side(he, WF_TEXT_FADE_S), splat = side(he, 0.02);
  check(clean > 50 && splat < clean - 15, `rows change without splatter: 60 Hz beside the text, ${clean.toFixed(0)} dB below the dots (20 ms fades: ${splat.toFixed(0)} dB)`);
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
