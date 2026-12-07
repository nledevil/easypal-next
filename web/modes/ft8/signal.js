// FT8 audio from text, and what a message will really say on the air. ft8ts packs anything it is
// given into FT8's 77 bits without complaint, cutting what doesn't fit: free text over 13
// characters, a report after a call that isn't a standard one (N0CALL, VE3/K1ABC). So before
// sending, decode it once and show what the other station would see.
import { encodeFT8, decodeFT8 } from './vendor/ft8ts.js';

// 48 kHz 16-bit audio of a message at hz: 12.64 s.
export function encodePcm(text, hz, sampleRate = 48000) {
  const f = encodeFT8(text, { sampleRate, samplesPerSymbol: sampleRate * 0.16, baseFrequency: hz });
  const pcm = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-1, Math.min(1, f[i])) * 29000;
  return pcm;
}

// The text a receiver decodes from our message (about 50 ms), or '' if nothing decodes.
export function onAir(text) {
  const sr = 12000;
  const w = encodeFT8(text, { sampleRate: sr, baseFrequency: 1000 });
  const p = new Float32Array(sr * 15);
  p.set(w, sr / 2);
  const d = decodeFT8(p, { sampleRate: sr, depth: 1, freqLow: 950, freqHigh: 1100 });
  return d[0]?.msg.trim() ?? '';
}

// Messages compare by words: decoders print spacing and case their own way.
export const sameText = (a, b) => a.trim().toUpperCase().split(/\s+/).join(' ') === b.trim().toUpperCase().split(/\s+/).join(' ');
