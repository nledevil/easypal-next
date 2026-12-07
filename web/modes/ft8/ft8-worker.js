// The FT8 receiver, in a worker so a deep decode (about half a second) never holds up
// the page. Decoding is ft8ts (vendor/ft8ts.js, a TypeScript port of WSJT-X's FT8; GPL-3).
//
// Messages in:
//   {type:'rxPort'} + MessagePort transfer   live audio: 48 kHz Float32Array blocks (~100 ms)
//   {type:'config', myCall, depth, clockOffset}     clockOffset: seconds added to Date.now()
//   {type:'txActive', on}                    we're transmitting: don't decode this period
//   {type:'stop'}                            the receiver is off (another mode is active)
//   {type:'ping', id}                        -> result: 'ready' (the decoder has loaded)
//   {type:'check', id, text}                 -> result: the text a receiver will decode from it
//   {type:'decodeFile', id, samples}         -> result: [{offset (s), list}] for each 15 s of a recording
// Messages out:
//   {type:'decodes', slot, list: [{freq, dt, snr, msg, ap}], ms, audioSeconds}
//   {type:'result', id, result} | {type:'error', id, message}
import { decodeFT8, HashCallBook, FT8History } from './vendor/ft8ts.js';
import { onAir } from './signal.js';
import { SLOT_MS, slotOf, slotStart } from './slots.js';

const SR = 48000;
const DECODE_AT_MS = 13900;   // into the period: signals with DT up to +0.7 s are over, and a reply can still be made for the next one
const RING = SR * 40;         // the last 40 s of audio

const book = new HashCallBook();
const history = new FT8History();
const cfg = { myCall: '', depth: 3, clockOffset: 0 };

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
  const t = now(), s = slotOf(t);
  if (txOn) txSlots.add(s);
  if (t - slotStart(s) < DECODE_AT_MS || s <= lastDecoded) return;
  lastDecoded = s;
  if (txSlots.has(s)) return;   // we were on the air: all we'd hear is ourselves
  const { out, real } = samplesFrom(slotStart(s), SLOT_MS);
  if (real < 11) return;        // started listening part way through
  const t1 = performance.now();
  let list = [];
  try {
    list = decodeFT8(out, { sampleRate: SR, depth: cfg.depth, hashCallBook: book, history, slotStart: new Date(slotStart(s)) });
  } catch (err) {
    console.warn('FT8 decode failed:', err);
  }
  postMessage({ type: 'decodes', slot: s, list: list.map(clean), ms: Math.round(performance.now() - t1), audioSeconds: real });
  if (txSlots.size > 8) txSlots = new Set([...txSlots].filter((x) => x >= s - 2));
}
setInterval(tick, 100);

const clean = (d) => ({ freq: Math.round(d.freq), dt: Math.round(d.dt * 10) / 10, snr: Math.round(d.snr), msg: d.msg.trim(), ap: d.ap || 0 });

// ---------------------------------------------------------------- requests
// A recording: decode each 15 s from its start (WSJT-X saves one file per period, so a saved
// period decodes right; a longer recording may cut signals between pieces).
function decodeFile({ samples }) {
  const per = SR * 15, out = [];
  const fileBook = new HashCallBook();
  if (cfg.myCall) fileBook.save(cfg.myCall);
  for (let o = 0; o < samples.length; o += per) {
    let piece = samples.subarray(o, o + per);
    if (piece.length < SR * 11) break;
    if (piece.length < per) { const p = new Float32Array(per); p.set(piece); piece = p; }
    const list = decodeFT8(piece, { sampleRate: SR, depth: cfg.depth, hashCallBook: fileBook });
    out.push({ offset: o / SR, list: list.map(clean) });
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
      lastDecoded = slotOf(now());   // the period under way is only part heard
      break;
    case 'stop':
      port?.close();
      port = null;
      t0 = null;
      break;
    case 'config':
      if (msg.myCall && msg.myCall !== cfg.myCall) book.save(msg.myCall);
      Object.assign(cfg, { myCall: msg.myCall ?? cfg.myCall, depth: msg.depth ?? cfg.depth, clockOffset: msg.clockOffset ?? cfg.clockOffset });
      break;
    case 'txActive':
      txOn = !!msg.on;
      txSlots.add(slotOf(now()));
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
