// The FT8 and FT4 receiver, in a worker so a deep decode (about half a second) never holds up
// the page. Decoding is ft8ts (vendor/ft8ts.js, a TypeScript port of WSJT-X's FT8 and FT4; GPL-3).
// It decodes one protocol at a time, the one the config names (FT8 by default).
//
// Messages in:
//   {type:'rxPort'} + MessagePort transfer   live audio: 48 kHz Float32Array blocks (~100 ms)
//   {type:'config', proto, myCall, depth, clockOffset}   proto 'ft8' | 'ft4'; clockOffset: seconds added to Date.now()
//   {type:'txActive', on}                    we're transmitting: don't decode this period
//   {type:'stop'}                            the receiver is off (another mode is active)
//   {type:'ping', id}                        -> result: 'ready' (the decoder has loaded)
//   {type:'check', id, text}                 -> result: the text a receiver will decode from it
//   {type:'decodeFile', id, samples}         -> result: [{offset (s), list}] for each period of a recording
// Messages out:
//   {type:'decodes', proto, slot, list: [{freq, dt, snr, msg, ap}], ms, audioSeconds}
//   {type:'result', id, result} | {type:'error', id, message}
import { HashCallBook, FT8History } from './vendor/ft8ts.js';
import { onAir, decode } from './signal.js';
import { PROTOCOLS, slotOf, slotStart } from './slots.js';

const SR = 48000;
const RING = SR * 40;         // the last 40 s of audio

const book = new HashCallBook();
let history = new FT8History();   // FT8 only: last period's decodes, for a7 decoding
const cfg = { proto: 'ft8', myCall: '', depth: 3, clockOffset: 0 };
const P = () => PROTOCOLS[cfg.proto];

// ---------------------------------------------------------------- live audio, with its times
// Each block's sample count is known exactly; when it was heard is not (blocks arrive late by a
// varying amount). t0 is the wall time of sample 0: each block gives an upper bound on it, and the
// lowest recent one is the best guess; it creeps up slowly to follow the sound card's clock, and
// restarts after a gap (a suspended tab, a new input).
const ring = new Float32Array(RING);
let total = 0;            // samples received
let t0 = null;            // Date.now() of sample 0
let port = null;
let txSlots = new Set();
let lastDecoded = 0;
let txOn = false;

function onAudio(block) {
  const now = Date.now();
  for (let i = 0; i < block.length; i++) ring[(total + i) % RING] = block[i];
  total += block.length;
  const bound = now - (total / SR) * 1000;
  if (t0 === null || Math.abs(bound - t0) > 1000) t0 = bound;
  else if (bound < t0) t0 = bound;
  else t0 += (bound - t0) * 0.002;
}

// The samples heard from corrected time startMs, for ms milliseconds (zeros where we have none),
// and how many seconds of it are real audio.
function samplesFrom(startMs, ms) {
  const out = new Float32Array(Math.round((ms / 1000) * SR));
  if (t0 === null) return { out, real: 0 };
  const first = Math.round(((startMs - cfg.clockOffset * 1000 - t0) / 1000) * SR);
  let real = 0;
  for (let i = 0; i < out.length; i++) {
    const k = first + i;
    if (k < 0 || k >= total || k < total - RING) continue;
    out[i] = ring[k % RING];
    real++;
  }
  return { out, real: real / SR };
}

const now = () => Date.now() + cfg.clockOffset * 1000;

function tick() {
  if (!port || t0 === null) return;
  const p = P(), t = now(), s = slotOf(t, p.periodMs);
  if (txOn) txSlots.add(s);
  if (t - slotStart(s, p.periodMs) < p.decodeAtMs || s <= lastDecoded) return;
  lastDecoded = s;
  if (txSlots.has(s)) return;   // we were on the air: all we'd hear is ourselves
  const { out, real } = samplesFrom(slotStart(s, p.periodMs), p.windowMs);
  if (real < p.minAudioSec) return;   // started listening part way through
  const t1 = performance.now();
  let list = [];
  try {
    const opts = { sampleRate: SR, depth: cfg.depth, hashCallBook: book };
    if (cfg.proto === 'ft8') Object.assign(opts, { history, slotStart: new Date(slotStart(s, p.periodMs)) });
    list = decode(out, opts, cfg.proto);
  } catch (err) {
    console.warn(`${p.name} decode failed:`, err);
  }
  postMessage({ type: 'decodes', proto: cfg.proto, slot: s, list: list.map(clean), ms: Math.round(performance.now() - t1), audioSeconds: real });
  if (txSlots.size > 8) txSlots = new Set([...txSlots].filter((x) => x >= s - 2));
}
setInterval(tick, 100);

const clean = (d) => ({ freq: Math.round(d.freq), dt: Math.round(d.dt * 10) / 10, snr: Math.round(d.snr), msg: d.msg.trim(), ap: d.ap || 0 });

// ---------------------------------------------------------------- requests
// A recording: decode each period from its start (WSJT-X saves one file per period, so a saved
// period decodes right; a longer recording may cut signals between pieces).
function decodeFile({ samples }) {
  const p = P(), per = Math.round(SR * p.periodMs / 1000), win = Math.round(SR * p.windowMs / 1000), out = [];
  const fileBook = new HashCallBook();
  if (cfg.myCall) fileBook.save(cfg.myCall);
  for (let o = 0; o < samples.length; o += per) {
    let piece = samples.subarray(o, o + win);
    if (piece.length < SR * p.minAudioSec) break;
    if (piece.length < win) { const z = new Float32Array(win); z.set(piece); piece = z; }
    const list = decode(piece, { sampleRate: SR, depth: cfg.depth, hashCallBook: fileBook }, cfg.proto);
    out.push({ offset: Math.round((o / SR) * 10) / 10, list: list.map(clean) });
  }
  return out;
}

globalThis.onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'rxPort':
      port?.close();
      port = e.ports[0];
      port.onmessage = (p) => onAudio(p.data);
      t0 = null;
      total = 0;
      lastDecoded = slotOf(now(), P().periodMs);   // the period under way is only part heard
      break;
    case 'stop':
      port?.close();
      port = null;
      t0 = null;
      break;
    case 'config':
      if (msg.myCall && msg.myCall !== cfg.myCall) book.save(msg.myCall);
      if (msg.proto && msg.proto !== cfg.proto && PROTOCOLS[msg.proto]) {
        cfg.proto = msg.proto;
        history = new FT8History();
        txSlots = new Set();
        lastDecoded = slotOf(now(), P().periodMs);   // periods are counted differently now
      }
      Object.assign(cfg, { myCall: msg.myCall ?? cfg.myCall, depth: msg.depth ?? cfg.depth, clockOffset: msg.clockOffset ?? cfg.clockOffset });
      break;
    case 'txActive':
      txOn = !!msg.on;
      txSlots.add(slotOf(now(), P().periodMs));
      break;
    case 'ping':
      postMessage({ type: 'result', id: msg.id, result: 'ready' });
      break;
    case 'check':
    case 'decodeFile':
      try {
        const result = msg.type === 'check' ? onAir(msg.text) : decodeFile(msg);
        postMessage({ type: 'result', id: msg.id, result });
      } catch (err) {
        postMessage({ type: 'error', id: msg.id, message: err.message || String(err) });
      }
      break;
  }
};
