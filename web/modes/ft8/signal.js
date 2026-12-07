// FT8 and FT4 audio from text, and what a message will really say on the air. ft8ts packs anything
// it is given into the 77 bits both modes carry without complaint, cutting what doesn't fit: free
// text over 13 characters, a report after a call that isn't a standard one (N0CALL, VE3/K1ABC). So
// before sending, decode it once and show what the other station would see.
import { encodeFT8, decodeFT8, encodeFT4, decodeFT4 } from './vendor/ft8ts.js';
import { PROTOCOLS } from './slots.js';

const CODEC = { ft8: { encode: encodeFT8, decode: decodeFT8 }, ft4: { encode: encodeFT4, decode: decodeFT4 } };

// Float audio of a message at hz (FT8 12.64 s, FT4 5.04 s).
export function encode(text, hz, sampleRate = 48000, proto = 'ft8') {
  return CODEC[proto].encode(text, { sampleRate, samplesPerSymbol: Math.round(sampleRate * PROTOCOLS[proto].symbolSec), baseFrequency: hz });
}

// The same as 16-bit audio, for the transmitter.
export function encodePcm(text, hz, sampleRate = 48000, proto = 'ft8') {
  const f = encode(text, hz, sampleRate, proto);
  const pcm = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-1, Math.min(1, f[i])) * 29000;
  return pcm;
}

// Decode a period (or what the decoder needs of it) of audio heard.
export function decode(samples, options, proto = 'ft8') {
  return CODEC[proto].decode(samples, options);
}

// The text a receiver decodes from our message (about 50 ms), or '' if nothing decodes. The
// message's content is the same in FT8 and FT4, so FT8 answers for both.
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
