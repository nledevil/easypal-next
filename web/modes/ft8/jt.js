// JT65 (A, B and C) and JT9-1 audio both ways, around jt65.mjs (modem/modes/jt65: a C port of WSJT-X's JT65
// and JT9 decoders and encoders). The module is passed in, so the worker and the tests share this
// code: the worker loads ../../wasm/jt65.mjs, the tests modem/build-wasm/jt65.mjs. Pure otherwise.
//
// JT65A: 126 symbols of 4096/11025 s (46.8 s), 65 tones 11025/4096 = 2.69 Hz apart above the sync
// tone, which is the frequency given (and decoded); shorthand messages (RO, RRR, 73) are two tones
// 20, 30 or 40 spacings apart. JT65B and JT65C are the same tones 2 and 4 times as far apart
// (5.38 and 10.77 Hz; 355 and 711 Hz wide), WSJT-X's submodes for VHF and up. JT9-1: 85 symbols of 0.576 s (49.0 s), 9 tones 1.736 Hz apart, the
// lowest one the frequency. Both start 1 s into the minute.
import { Decimator } from '../wspr/signal.js';
import { JT65_SUBMODES } from './slots.js';

export const JT = {
  jt65: { symbols: 126, symbolSec: 4096 / 11025, encode: 'encode65', decode: 'decode65' },
  jt9: { symbols: 85, symbolSec: 6912 / 12000, encode: 'encode9', decode: 'decode9' },
};
export const isJt = (proto) => proto in JT;
// The tone spacing, Hz: JT65's submode ('A', 'B', 'C') multiplies it by 1, 2 or 4.
export const jtSpacing = (proto, submode = 'A') => (proto === 'jt65' ? JT65_SUBMODES[submode]?.mode65 ?? 1 : 1) / JT[proto].symbolSec;

// The tones of a message, and what a receiver will decode from them: { tones, sent, itype } or null.
export function jtTones(m, text, proto) {
  return m[JT[proto].encode](text);
}

// Continuous-phase FSK at hz (the lowest tone), 16-bit, the first and last 10 ms ramped so keying
// doesn't click. submode: JT65's A, B or C. For tests: drift, Hz over the transmission (linear), and
// bend, Hz peak to peak of a parabola on top of it (the frequency highest at both ends), the kind of
// wander the decoders' linear frequency fit (WSJT-X's DF and drift) can't take out.
export function jtPcm(tones, hz, proto, sampleRate = 48000, { drift = 0, bend = 0, amplitude = 29000, submode = 'A' } = {}) {
  const { symbolSec } = JT[proto], spacing = jtSpacing(proto, submode);
  const perSymbol = sampleRate * symbolSec;   // not a whole number for JT65: kept exact
  const n = Math.round(tones.length * perSymbol);
  const out = new Int16Array(n);
  const ramp = Math.round(sampleRate * 0.01);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const x = i / n - 0.5;
    const f = hz + tones[Math.min(tones.length - 1, Math.floor(i / perSymbol))] * spacing + drift * x + bend * (4 * x * x - 1 / 3);
    phase += (2 * Math.PI * f) / sampleRate;
    if (phase > Math.PI) phase -= 2 * Math.PI;
    let a = amplitude;
    if (i < ramp) a *= 0.5 - 0.5 * Math.cos((Math.PI * i) / ramp);
    else if (i >= n - ramp) a *= 0.5 - 0.5 * Math.cos((Math.PI * (n - 1 - i)) / ramp);
    out[i] = Math.round(a * Math.sin(phase));
  }
  return out;
}

// 48 kHz to the decoders' 12 kHz.
export function to12k(samples) {
  const d = new Decimator(), out = new Float32Array(Math.ceil(samples.length / 4));
  let n = 0;
  for (let i = 0; i < samples.length; i += 48000) {
    const part = d.push(samples.subarray(i, i + 48000));
    out.set(part, n);
    n += part.length;
  }
  return out.subarray(0, n);
}

// WSJT-X's flags on a decode of JT65's VHF pass (decoder.f90, jt65_decoded): 'f' a plain
// Reed-Solomon decode, 'd' the deep search with its quality (0-9, '*' for 10 and up), 'a' AP with
// its type (1-7); a last digit is how many periods were averaged (2-9, '*' for 10 and up). '' for
// the HF passes, which WSJT-X shows without flags. doubt: a deep-search decode of quality under 3,
// which WSJT-X marks with '?'.
export function jtFlags({ ft = 0, qual = 0, nsum = 0 } = {}) {
  if (!ft) return { flags: '', doubt: false };
  const digit = (n) => (n >= 10 ? '*' : String(n));
  const avg = nsum >= 2 ? digit(Math.min(nsum, 10)) : '';
  const nap = ft >> 2;
  if (nap) return { flags: `a${nap}${avg}`, doubt: false };
  if (ft === 2) return { flags: `d${digit(Math.min(qual, 10))}${avg}`, doubt: qual < 3 };
  return { flags: `f${avg}`, doubt: false };
}

// A minute of 48 kHz audio from its start: the decodes, as the band activity list wants them
// ({freq, dt, snr, msg, ap, flags, nsum}). opts: {rxHz, depth, shorthand, submode, vhf, utc,
// qsoProgress} (rxHz: the frequency we listen on, WSJT-X's RX marker: JT9 looks there first,
// harder, and JT65 looks for shorthand messages there; submode: JT65's A, B or C; vhf: JT65's VHF
// features, null or {avg, deep, ap, clear}, see jt65.mjs's api.js; utc: the period's number, for
// averaging; qsoProgress: WSJT-X's nQSOProgress, for AP). ap is 1 for decodes found with a priori
// information (AP or the deep search), as FT8's AP decodes: not used for the clock check or spots.
export function jtDecode(m, samples, proto, { rxHz = 0, depth = 3, shorthand = false, submode = 'A', vhf = null, utc = 0, qsoProgress = 0 } = {}) {
  const jt65 = proto === 'jt65';
  const list = m[JT[proto].decode](to12k(samples), {
    nfqso: Math.round(rxHz), ntol: jt65 ? 50 : 20, depth, shorthand: jt65 && shorthand,
    submode: jt65 ? JT65_SUBMODES[submode]?.nsubmode ?? 0 : 0,
    ...(jt65 && vhf ? { vhf, utc, qsoProgress } : {}),
  });
  return list.map((d) => {
    const { flags, doubt } = jtFlags(d);
    return { freq: d.freq, dt: d.dt, snr: d.snr, msg: d.msg, ap: d.ft === 2 || d.ft >> 2 ? 1 : 0, ...(flags ? { flags, doubt, nsum: d.nsum } : {}) };
  });
}
