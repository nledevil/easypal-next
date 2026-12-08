// WSPR audio both ways: the transmitted signal from its 162 channel symbols (wspr.mjs encodes
// the message into them), and the 48 kHz -> 12 kHz decimator the receiver feeds wsprd through.
// Pure, tested by web/test/wspr.test.mjs.
import { BAUD, SYMBOLS } from './wspr.js';

// 4-FSK, 1.4648 baud, tones 1.4648 Hz apart, continuous phase: hz is the signal's centre (as
// WSJT-X's TX frequency and wsprd's decoded frequency), so the tones are hz -2.2, -0.7, +0.7 and
// +2.2 Hz. 110.6 s; the first and last 10 ms are ramped so keying doesn't click. 16-bit, at the
// level FT8 uses. drift (Hz over the transmission, centred) is for tests.
export function wsprPcm(symbols, hz, sampleRate = 48000, { drift = 0, amplitude = 29000 } = {}) {
  if (symbols.length !== SYMBOLS) throw new Error(`a WSPR transmission has ${SYMBOLS} symbols, not ${symbols.length}`);
  const perSymbol = Math.round(sampleRate / BAUD);   // 32768 at 48 kHz, 8192 at 12 kHz
  const n = SYMBOLS * perSymbol;
  const out = new Int16Array(n);
  const ramp = Math.round(sampleRate * 0.01);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const f = hz + (symbols[Math.floor(i / perSymbol)] - 1.5) * BAUD + drift * (i / n - 0.5);
    phase += (2 * Math.PI * f) / sampleRate;
    if (phase > Math.PI) phase -= 2 * Math.PI;
    let a = amplitude;
    if (i < ramp) a *= 0.5 - 0.5 * Math.cos((Math.PI * i) / ramp);
    else if (i >= n - ramp) a *= 0.5 - 0.5 * Math.cos((Math.PI * (n - 1 - i)) / ramp);
    out[i] = Math.round(a * Math.sin(phase));
  }
  return out;
}

// 48 kHz to 12 kHz, block by block: a 96-tap Blackman-windowed low-pass at 4.5 kHz (flat to 3 kHz,
// over 70 dB down from 6 kHz, where anything would fold back), then every 4th sample.
const FACTOR = 4;
const TAPS = (() => {
  const n = 96, fc = 4500 / 48000, h = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const m = i - (n - 1) / 2;
    const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (n - 1));
    h[i] = sinc * w;
    sum += h[i];
  }
  for (let i = 0; i < n; i++) h[i] /= sum;
  return h;
})();

export class Decimator {
  constructor() {
    this.hist = new Float32Array(TAPS.length + 4800 * 4);   // the last taps' worth, then the block
    this.keep = 0;      // samples kept from before
    this.phase = 0;     // input samples to skip before the next output
  }
  // A 48 kHz block in, the 12 kHz samples it completes out.
  push(block) {
    const need = this.keep + block.length;
    if (need > this.hist.length) { const h = new Float32Array(need * 2); h.set(this.hist.subarray(0, this.keep)); this.hist = h; }
    this.hist.set(block, this.keep);
    const len = need, nt = TAPS.length, out = [];
    let i = this.phase;
    for (; i + nt <= len; i += FACTOR) {
      let s = 0;
      for (let k = 0; k < nt; k++) s += this.hist[i + k] * TAPS[k];
      out.push(s);
    }
    const from = Math.min(i, len);
    this.hist.copyWithin(0, from, len);
    this.keep = len - from;
    this.phase = i - from;
    return Float32Array.from(out);
  }
}

// A whole recording at once.
export function decimate(samples) {
  const d = new Decimator(), out = new Float32Array(Math.ceil(samples.length / FACTOR));
  let n = 0;
  for (let i = 0; i < samples.length; i += 48000) {
    const part = d.push(samples.subarray(i, i + 48000));
    out.set(part, n);
    n += part.length;
  }
  return out.subarray(0, n);
}
