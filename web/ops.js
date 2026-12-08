// Operating aids the shell shares, as on EasyPal's main window: Tune, CW ID, "Wait TX while QRM",
// the waterfall's scale and brightness, and text in the waterfall. No browser APIs, so the tests
// run in Node. The station log's export is in log-format.js; EasyPal's own helpers (text messages,
// hybrid, BSR/FIX) are in modes/easypal/.

export const SAMPLE_RATE = 48000;

// HamDRM audio averages about -15 dBFS (RMS 0.14-0.175, peaks 13-15 dB higher; measured on the
// encoder's output in modes A, B and E). Tune and CW ID use the same average level, so the radio's
// power meter shows what a picture will go out at.
export const DRM_RMS = 0.175;
const TONE_AMP = DRM_RMS * Math.SQRT2;   // a sine with that RMS

const ramp = (n, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / n);   // raised cosine, 0..1

// A steady tone, Int16 PCM. Ramped in and out so it doesn't click.
export function tonePcm({ seconds = 10, hz = 1500, sampleRate = SAMPLE_RATE, amp = TONE_AMP } = {}) {
  const n = Math.round(seconds * sampleRate);
  const edge = Math.round(0.01 * sampleRate);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i < edge ? ramp(edge, i) : 1, n - 1 - i < edge ? ramp(edge, n - 1 - i) : 1);
    pcm[i] = Math.round(32767 * amp * env * Math.sin((2 * Math.PI * hz * i) / sampleRate));
  }
  return pcm;
}

// The Morse table: fldigi's (src/cw/morse.cxx), which the CW mode's keyer and decoder use, so the
// CW ID and the CW mode key every character alike (test/cw.test.mjs checks it against the built
// modem). Prosigns are written <AR>, <SK>, ... in text, and each also has fldigi's one-character
// shortcut: = <BT>, ~ <AA>, < <AS>, > <AR>, % <SK>, + <KN>, & <INT>, { <HM>, } <VE>.
export const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---',
  K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-',
  U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
  '"': '.-..-.', "'": '.----.', $: '...-..-', '(': '-.--.', ')': '-.--.-', ',': '--..--', '-': '-....-',
  '.': '.-.-.-', '/': '-..-.', ':': '---...', ';': '-.-.-.', '?': '..--..', _: '..--.-', '@': '.--.-.', '!': '-.-.--',
  '=': '-...-', '~': '.-.-', '<': '.-...', '>': '.-.-.', '%': '...-.-', '+': '-.--.', '&': '..-.-', '{': '....--', '}': '...-.',
};
export const PROSIGNS = { BT: '=', AA: '~', AS: '<', AR: '>', SK: '%', KN: '+', INT: '&', HM: '{', VE: '}' };
// "<AR>" -> ">" and so on: text as fldigi's keyer takes it.
export const prosignChars = (text) =>
  String(text).replace(/<(BT|AA|AS|AR|SK|KN|INT|HM|VE)>/gi, (_, p) => PROSIGNS[p.toUpperCase()]);

// Text -> on/off keying in dot units (PARIS timing: dot 1, dash 3, gap 1, letter 3, word 7).
// -> [{ on: boolean, units }]. Prosigns as <AR> or its shortcut (see MORSE). Characters Morse has
// no code for are left out.
export function morseElements(text) {
  const out = [];
  const gap = (units) => {
    const last = out[out.length - 1];
    if (!last) return;                     // no gap before the first element
    if (!last.on) last.units = Math.max(last.units, units);
    else out.push({ on: false, units });
  };
  for (const word of prosignChars(text.toUpperCase()).split(/\s+/).filter(Boolean)) {
    gap(7);
    for (const ch of word) {
      const code = MORSE[ch];
      if (!code) continue;
      gap(3);
      for (const el of code) {
        gap(1);
        out.push({ on: true, units: el === '.' ? 1 : 3 });
      }
    }
  }
  return out;
}

// Morse as audio. Each element is shaped with 5 ms raised-cosine edges, so the signal stays narrow.
export function morsePcm(text, { wpm = 20, hz = 1500, sampleRate = SAMPLE_RATE, amp = TONE_AMP } = {}) {
  const unit = Math.round((1.2 / wpm) * sampleRate);   // dot length in samples
  const edge = Math.min(Math.round(0.005 * sampleRate), Math.floor(unit / 2));
  const els = morseElements(text);
  const total = els.reduce((s, e) => s + e.units * unit, 0);
  const pcm = new Int16Array(total);
  let pos = 0;
  for (const e of els) {
    const n = e.units * unit;
    if (e.on) {
      for (let i = 0; i < n; i++) {
        const env = i < edge ? ramp(edge, i) : n - 1 - i < edge ? ramp(edge, n - 1 - i) : 1;
        const t = pos + i;
        pcm[t] = Math.round(32767 * amp * env * Math.sin((2 * Math.PI * hz * t) / sampleRate));
      }
    }
    pos += n;
  }
  return pcm;
}

// Several Int16 pieces with silence between them, as one transmission.
export function joinPcm(parts, gapSeconds = 0.5, sampleRate = SAMPLE_RATE) {
  const gap = Math.round(gapSeconds * sampleRate);
  const list = parts.filter((p) => p && p.length);
  const out = new Int16Array(list.reduce((s, p) => s + p.length, 0) + gap * Math.max(0, list.length - 1));
  let pos = 0;
  list.forEach((p, i) => {
    if (i) pos += gap;
    out.set(p, pos);
    pos += p.length;
  });
  return out;
}

// "Wait TX while QRM": is someone already on the channel? Fed every ~100 ms with the in-band audio
// power (dB) and whether the active mode's decoder hears its own kind of signal (EasyPal: the
// modem has frame sync on a HamDRM signal; see signalPresent() in app.js). The noise floor is a low percentile of the last
// 2 minutes, so it follows band noise and the receiver's gain without a setting, while a station
// that has been sending for a minute still counts as a signal, not as noise.
export class ChannelMonitor {
  constructor({ windowMs = 120000, marginDb = 10, holdMs = 3000 } = {}) {
    Object.assign(this, { windowMs, marginDb, holdMs });
    this.samples = [];         // { t, db }
    this.lastBusy = -Infinity;
    this.lastSync = -Infinity;
    this.reason = '';
  }

  // db: in-band power in dB (any reference); sync: the mode's decoder hears its own signal, which
  // the status names as `signal` (signalPhrase(mode): "a HamDRM signal", "an RTTY signal").
  update(t, db, sync, signal = 'a signal of this mode') {
    if (Number.isFinite(db)) this.samples.push({ t, db });
    while (this.samples.length && this.samples[0].t < t - this.windowMs) this.samples.shift();
    if (sync) { this.lastSync = t; this.lastBusy = t; this.reason = signal; return; }
    const floor = this.floor();
    if (floor != null && Number.isFinite(db) && db > floor + this.marginDb) {
      this.lastBusy = t;
      this.reason = `a signal ${Math.round(db - floor)} dB over the noise`;
    }
  }

  floor() {
    if (this.samples.length < 20) return null;   // ~2 s of history before judging level
    const sorted = this.samples.map((s) => s.db).sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * 0.1)];
  }

  // Busy now, or within the last holdMs (a pause between words or transmissions isn't "clear").
  busy(t) { return t - this.lastBusy < this.holdMs; }

  // Forget the level history, e.g. after our own transmission, which the receiver heard too.
  reset() { this.samples = []; this.lastBusy = -Infinity; this.reason = ''; }
}

// "a" or "an" before a word as it is said: letter by letter for an abbreviation (an FT8, an RTTY,
// a CW, a PSK), as a word otherwise (an Olivia, a HamDRM).
export function withArticle(word) {
  const w = String(word).trim();
  const spelled = /^[A-Z0-9]{2,}/.test(w);
  const an = spelled ? /^[AEFHILMNORSX8]/.test(w) : /^[aeiou]/i.test(w);
  return `${an ? 'an' : 'a'} ${w}`;
}

// What "wait while busy" calls the active mode's own signal: the mode's signalName (EasyPal: "a
// HamDRM signal"), or else "a <name> signal" from its tab name ("an RTTY signal").
export const signalPhrase = (mode) => mode?.signalName || (mode?.name ? withArticle(`${mode.name} signal`) : 'a signal');

// Mean power in dB of the bins between loHz and hiHz of a dBFS spectrum (AnalyserNode output).
export function bandPowerDb(spectrumDb, hzPerBin, loHz = 300, hiHz = 2700) {
  const a = Math.max(0, Math.floor(loHz / hzPerBin)), b = Math.min(spectrumDb.length - 1, Math.ceil(hiHz / hzPerBin));
  let sum = 0, n = 0;
  for (let i = a; i <= b; i++) {
    if (Number.isFinite(spectrumDb[i])) { sum += 10 ** (spectrumDb[i] / 10); n++; }
  }
  return n ? 10 * Math.log10(sum / n) : -Infinity;
}

// bandOf lives in log-format.js; modes/ft8/index.js still imports it from here.
export { bandOf } from './log-format.js';

// ---------------------------------------------------------------- waterfall scale and marks
// The waterfall shows 0 to 3 kHz across its width. A click or hover at x of a width-pixel
// waterfall is at wfHz Hz; a mark at hz, bw Hz wide, sits at wfBox's left and width (in %).
export const WF_MAX_HZ = 3000;
export const wfHz = (x, width) => Math.max(0, Math.min(WF_MAX_HZ, (x / width) * WF_MAX_HZ));
export function wfBox(hz, bw = 0) {
  const pct = (f) => Math.max(0, Math.min(100, (f / WF_MAX_HZ) * 100));
  const left = pct(hz);
  return { left, width: Math.max(0, pct(hz + bw) - left) };
}

// ---------------------------------------------------------------- waterfall brightness
// Each waterfall pixel's colour comes from its level in dBFS, as WSJT-X's Wide Graph "Gain" and
// "Zero": Zero (dB) moves the whole picture brighter or darker, Gain (dB) widens or narrows the
// range of levels between dark and white, so weak signals stand out (more gain) or strong ones
// don't saturate (less). Gain 0 spans 70 dB; each 10 dB of gain halves the span.
// With floorDb (the noise floor from spectrumFloorDb) the bottom follows the band noise instead of
// the fixed -110 dBFS, so the picture looks alike however loud the radio's audio is.
export const WF_FLOOR_DB = -110;   // fixed bottom of the colour range (Zero 0, no auto)
export const WF_SPAN_DB = 70;      // its width at Gain 0: -110..-40 dBFS
export const WF_NOISE_ABOVE = 15;  // auto: the noise floor sits this far (at Gain 0) above the bottom, a dark blue
export function wfLevels({ gain = 0, zero = 0, floorDb = null } = {}) {
  const span = WF_SPAN_DB / 2 ** (gain / 10);
  const bottom = Number.isFinite(floorDb) ? floorDb - WF_NOISE_ABOVE * (span / WF_SPAN_DB) : WF_FLOOR_DB;
  return { lo: bottom - zero, scale: 255 / span };
}
// A level (dBFS) -> colour index 0..255 (0 the darkest), with wfLevels' { lo, scale }.
export function wfIndex(db, { lo, scale }) {
  const i = (db - lo) * scale;
  return i >= 255 ? 255 : i > 0 ? i | 0 : 0;   // -Infinity (silence) and NaN go dark
}
// The noise level of one dBFS spectrum (AnalyserNode output), per bin: a low percentile of the bins
// between loHz and hiHz. Signals only raise the bins they sit on, so with an FT8 band more than
// half full this is still the noise between them (the channel monitor's in-band power is not: a
// steady carrier raises it). null for silence.
export function spectrumFloorDb(spectrumDb, hzPerBin, loHz = 300, hiHz = 2700, pct = 0.2) {
  const a = Math.max(0, Math.floor(loHz / hzPerBin)), b = Math.min(spectrumDb.length - 1, Math.ceil(hiHz / hzPerBin));
  const v = [];
  for (let i = a; i <= b; i++) if (Number.isFinite(spectrumDb[i])) v.push(spectrumDb[i]);
  if (v.length < (b - a + 1) / 2) return null;
  v.sort((x, y) => x - y);
  return v[Math.floor(v.length * pct)];
}

// ---------------------------------------------------------------- a bitmap in the waterfall
// EasyPal's "Waterfall Text" (fldigi calls it Video ID): audio whose spectrum draws a picture on
// every waterfall that tunes it. A bitmap's columns are frequencies across loHz..hiHz, its rows
// are moments in time. Waterfalls put the newest line on top, so the bottom row goes out first
// and the picture reads upright once it has scrolled in.
//   bitmap: { width, height, data: Float32Array (row-major, 0..1) }
//   noClip: scale down further if need be so no peak is clipped (a picture: many columns at
//   different levels can peak higher than Schroeder phases allow for; clipping would splatter).
//   fadeSeconds: the crossfade between rows (at most a quarter of a row).
export function waterfallPcm(bitmap, { loHz = 600, hiHz = 2400, rowSeconds = 0.12, sampleRate = SAMPLE_RATE, rms = DRM_RMS, noClip = false, fadeSeconds = 0.02 } = {}) {
  const { width, height, data } = bitmap;
  const n = Math.round(rowSeconds * sampleRate);
  const fade = Math.round(Math.min(fadeSeconds, rowSeconds / 4) * sampleRate);   // crossfade between rows
  const out = new Float32Array(n * height);
  const step = width > 1 ? (hiHz - loHz) / (width - 1) : 0;
  const freq = Array.from({ length: width }, (_, x) => loHz + x * step);
  // Schroeder phases (pi x^2 / width): with many columns on at once the sum stays close to its
  // average instead of piling up into peaks the radio would have to clip.
  const phase0 = Array.from({ length: width }, (_, x) => (Math.PI * x * x) / width);
  const level = (row, x) => (row >= 0 && row < height ? data[row * width + x] : 0);
  for (let r = 0; r < height; r++) {
    const row = height - 1 - r;                  // bottom row first
    const prev = height - r;                     // the row sent before this one (or none)
    const next = height - 2 - r;                 // the row sent after it (or none)
    for (let x = 0; x < width; x++) {
      const a = level(row, x);
      const ap = level(prev, x), an = level(next, x);
      if (!a && !ap && !an) continue;
      const w = (2 * Math.PI * freq[x]) / sampleRate;
      // The tone's phase runs on from sample 0 (so it is continuous across rows), stepped with a
      // rotating phasor instead of a sine per sample.
      const t0 = r * n, cw = Math.cos(w), sw = Math.sin(w);
      let sn = Math.sin(w * t0 + phase0[x]), cs = Math.cos(w * t0 + phase0[x]);
      for (let i = 0; i < n; i++) {
        // Amplitude eases from the previous row's level into this one's over `fade` samples,
        // so a pixel switching on or off makes no click.
        let amp = a;
        if (i < fade) amp = ap + (a - ap) * (0.5 - 0.5 * Math.cos((Math.PI * i) / fade));
        else if (i >= n - fade && next < 0) amp = a * (0.5 + 0.5 * Math.cos((Math.PI * (i - (n - fade))) / fade));
        out[t0 + i] += amp * sn;
        const s2 = sn * cw + cs * sw;
        cs = cs * cw - sn * sw;
        sn = s2;
      }
    }
  }
  // Scale to the same average power as a HamDRM signal, peaks clipped to the int16 range.
  let sum = 0;
  for (const v of out) sum += v * v;
  const now = Math.sqrt(sum / out.length) || 1;
  let k = rms / now;
  if (noClip) {
    let peak = 0;
    for (const v of out) if (Math.abs(v) > peak) peak = Math.abs(v);
    if (peak * k > 1) k = 1 / peak;
  }
  const pcm = new Int16Array(out.length);
  for (let i = 0; i < out.length; i++) pcm[i] = Math.max(-32767, Math.min(32767, Math.round(out[i] * k * 32767)));
  return pcm;
}

// ---------------------------------------------------------------- a picture in the waterfall
// EasyPal's "Show Pic in Waterfall": a small picture drawn on the waterfall with waterfallPcm,
// grey levels from its brightness. Waterfalls show levels in dB, so brightness maps to dB: white
// is full level, each step darker is a fixed number of dB down (rangeDb across the scale), and
// black is off.

// RGBA (opaque) -> a cols x rows grid of brightness 0..1, each cell the average of the pixels it
// covers (at least the nearest one). -> { width: cols, height: rows, data: Float32Array }
export function pictureGrid(rgba, width, height, cols, rows) {
  const data = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const y0 = Math.floor((r * height) / rows), y1 = Math.max(y0 + 1, Math.floor(((r + 1) * height) / rows));
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor((c * width) / cols), x1 = Math.max(x0 + 1, Math.floor(((c + 1) * width) / cols));
      let sum = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * width + x) * 4;
          sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
        }
      }
      data[r * cols + c] = sum / ((y1 - y0) * (x1 - x0) * 255);
    }
  }
  return { width: cols, height: rows, data };
}

// Brightness 0..1 -> amplitude: 1 at white, rangeDb down just above black, 0 for black.
export const WF_PIC_RANGE_DB = 30;
export function wfLevel(b, rangeDb = WF_PIC_RANGE_DB) {
  return b < 1 / 32 ? 0 : 10 ** (((Math.min(1, b) - 1) * rangeDb) / 20);
}

// Where the picture goes: widthHz centred on centreHz, a column each 20 Hz or so (8 to 126
// columns), lines rows over seconds. -> { cols, loHz, hiHz, rowSeconds }
// Why 20 Hz: a waterfall whose bins are wider than the spacing (ours: an 8192-point Blackman
// window at 48 kHz, a main lobe about 35 Hz wide) mixes neighbouring columns, and they beat at
// the spacing: 10 Hz columns draw dark stripes every 0.1 s through the picture. At 20 Hz the
// beat is faster than our window (0.17 s) and averages out; fldigi and WSJT-X, with bins of 1-3
// Hz, show each column as its own line. The waterfall text below uses the same spacing.
export const WF_PIC_COL_HZ = 20;
export function wfPicturePlan({ widthHz = 1000, lines = 32, seconds = 3, centreHz = 1500 } = {}) {
  const w = Math.max(100, Math.min(2800, widthHz));
  const cols = Math.max(8, Math.min(126, Math.round(w / WF_PIC_COL_HZ) + 1));
  const lo = Math.max(100, centreHz - w / 2);
  return { cols, loHz: lo, hiHz: lo + w, rowSeconds: seconds / lines };
}

// The whole thing: RGBA picture -> Int16 audio at the HamDRM average level, no peak clipped.
export function waterfallPicturePcm(rgba, width, height, { widthHz, lines, seconds, centreHz, rangeDb } = {}) {
  const plan = wfPicturePlan({ widthHz, lines, seconds, centreHz });
  const grid = pictureGrid(rgba, width, height, plan.cols, Math.max(1, Math.round(lines || 32)));
  grid.data = grid.data.map((b) => wfLevel(b, rangeDb));
  return waterfallPcm(grid, { loHz: plan.loHz, hiHz: plan.hiHz, rowSeconds: plan.rowSeconds, noClip: true });
}

// ---------------------------------------------------------------- text in the waterfall
// EasyPal's Waterfall Text (fldigi's Video ID): the text in a 5x7 dot-matrix font of our own,
// a dot a column 20 Hz wide (WF_PIC_COL_HZ: 10 Hz columns beat into stripes on our waterfall) and
// a row 0.45 s long, so a callsign is about 600 Hz wide and 3.15 s tall, as before, and reads on
// our waterfall, fldigi's and WSJT-X's alike. A font drawn dot by dot stays sharp at this size,
// where a scaled system font smears. Narrow characters (I, 1, punctuation) take fewer columns.
// Glyphs: 7 rows each, '#' a dot.
const WF_FONT = {
  ' ': '.../.../.../.../.../.../...',
  A: '.###./#...#/#...#/#####/#...#/#...#/#...#', B: '####./#...#/#...#/####./#...#/#...#/####.',
  C: '.###./#...#/#..../#..../#..../#...#/.###.', D: '####./#...#/#...#/#...#/#...#/#...#/####.',
  E: '#####/#..../#..../####./#..../#..../#####', F: '#####/#..../#..../####./#..../#..../#....',
  G: '.###./#...#/#..../#.###/#...#/#...#/.####', H: '#...#/#...#/#...#/#####/#...#/#...#/#...#',
  I: '###/.#./.#./.#./.#./.#./###', J: '..###/...#./...#./...#./...#./#..#./.##..',
  K: '#...#/#..#./#.#../##.../#.#../#..#./#...#', L: '#..../#..../#..../#..../#..../#..../#####',
  M: '#...#/##.##/#.#.#/#.#.#/#...#/#...#/#...#', N: '#...#/#...#/##..#/#.#.#/#..##/#...#/#...#',
  O: '.###./#...#/#...#/#...#/#...#/#...#/.###.', P: '####./#...#/#...#/####./#..../#..../#....',
  Q: '.###./#...#/#...#/#...#/#.#.#/#..#./.##.#', R: '####./#...#/#...#/####./#.#../#..#./#...#',
  S: '.####/#..../#..../.###./....#/....#/####.', T: '#####/..#../..#../..#../..#../..#../..#..',
  U: '#...#/#...#/#...#/#...#/#...#/#...#/.###.', V: '#...#/#...#/#...#/#...#/#...#/.#.#./..#..',
  W: '#...#/#...#/#...#/#.#.#/#.#.#/#.#.#/.#.#.', X: '#...#/#...#/.#.#./..#../.#.#./#...#/#...#',
  Y: '#...#/#...#/.#.#./..#../..#../..#../..#..', Z: '#####/....#/...#./..#../.#.../#..../#####',
  0: '.###./#...#/#..##/#.#.#/##..#/#...#/.###.', 1: '.#./##./.#./.#./.#./.#./###',
  2: '.###./#...#/....#/...#./..#../.#.../#####', 3: '#####/...#./..#../...#./....#/#...#/.###.',
  4: '...#./..##./.#.#./#..#./#####/...#./...#.', 5: '#####/#..../####./....#/....#/#...#/.###.',
  6: '..##./.#.../#..../####./#...#/#...#/.###.', 7: '#####/....#/...#./..#../.#.../.#.../.#...',
  8: '.###./#...#/#...#/.###./#...#/#...#/.###.', 9: '.###./#...#/#...#/.####/....#/...#./.##..',
  '.': '././././././#', ',': '../../../../../.#/#.', '?': '.###./#...#/....#/...#./..#../...../..#..',
  '!': '#/#/#/#/#/./#', '/': '....#/....#/...#./..#../.#.../#..../#....', '-': '...../...../...../#####/...../...../.....',
  '+': '...../..#../..#../#####/..#../..#../.....', '=': '...../...../#####/...../#####/...../.....',
  ':': './#/./././#/.', ';': '../.#/../../.#/.#/#.', "'": '#/#/././././.', '"': '#.#/#.#/.../.../.../.../...',
  '(': '..#/.#./#../#../#../.#./..#', ')': '#../.#./..#/..#/..#/.#./#..',
  '@': '.###./#...#/#.###/#.#.#/#.###/#..../.####', '#': '.#.#./.#.#./#####/.#.#./#####/.#.#./.#.#.',
  '&': '.##../#..#./#.#../.#.../#.#.#/#..#./.##.#', '*': '...../#.#.#/.###./#####/.###./#.#.#/.....',
  _: '...../...../...../...../...../...../#####', '<': '...#/..#./.#../#.../.#../..#./...#',
  '>': '#.../.#../..#./...#/..#./.#../#...', '%': '##..#/##..#/...#./..#../.#.../#..##/#..##',
  $: '..#../.####/#.#../.###./..#.#/####./..#..',
};
export const WF_TEXT_ROWS = 7;
export const WF_TEXT_ROW_S = 0.45;
export const WF_TEXT_MAX_HZ = 2400;   // at most 300-2700 Hz (120 columns); text beyond is left off

// The text as the font draws it: capitals, accents dropped (é -> E), a character the font hasn't
// got as '?'; a column of space between characters. -> { width, height, data } for waterfallPcm.
export function waterfallTextBitmap(text) {
  const plain = String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim().replace(/\s+/g, ' ');
  const maxCols = Math.floor(WF_TEXT_MAX_HZ / WF_PIC_COL_HZ) + 1;
  const glyphs = [];
  let width = 0;
  for (const ch of plain) {
    const rows = (WF_FONT[ch] ?? WF_FONT['?']).split('/');
    const w = rows[0].length + (glyphs.length ? 1 : 0);
    if (width + w > maxCols) break;
    glyphs.push(rows);
    width += w;
  }
  const data = new Float32Array(Math.max(1, width) * WF_TEXT_ROWS);
  let x = 0;
  for (const rows of glyphs) {
    for (let r = 0; r < WF_TEXT_ROWS; r++) {
      for (let c = 0; c < rows[r].length; c++) if (rows[r][c] === '#') data[r * width + x + c] = 1;
    }
    x += rows[0].length + 1;
  }
  return { width: Math.max(1, width), height: WF_TEXT_ROWS, data };
}

// The text as audio centred on centreHz: columns WF_PIC_COL_HZ apart, rows WF_TEXT_ROW_S long, at
// the HamDRM average level with no peak clipped. -> Int16Array at 48 kHz
//
// Dots fade in and out over 0.1 s: with waterfallPcm's usual 20 ms, each change of row splatters
// a bright line 50 Hz either way across the letters.
export const WF_TEXT_FADE_S = 0.1;
export function waterfallTextPcm(text, { centreHz = 1500 } = {}) {
  const bmp = waterfallTextBitmap(text);
  const half = ((bmp.width - 1) * WF_PIC_COL_HZ) / 2;
  return waterfallPcm(bmp, { loHz: centreHz - half, hiHz: centreHz + half, rowSeconds: WF_TEXT_ROW_S, noClip: true, fadeSeconds: WF_TEXT_FADE_S });
}
